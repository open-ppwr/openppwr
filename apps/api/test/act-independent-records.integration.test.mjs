// SPDX-License-Identifier: Apache-2.0
// Migrations 130 to 132 through the HTTP API and the database: component separability (Article 6(9)), labels and data carriers
// (Article 12) and exempted sales areas (Article 29(11)). Each write has a negative control; the database refuses what the API refuses.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/act-independent-records.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { registerActIndependentRecordRoutes } from '../src/act-independent-records-service.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
let actorId;
let operatorId;
const foreign = {};
const storageRoot = resolve('.runtime-test', `act-independent-${randomUUID()}`);

async function call(path, { method = 'GET', as = 'compliance_manager', body, raw } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': raw ? 'text/csv' : 'application/json' },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  return { status: response.status, body: await response.json() };
}
const codeOf = (response) => response.body.code ?? response.body.error?.code;
const admin = (sql, values = []) => database.admin.query(sql, values);
const asApp = async (sql, values = []) => pool.query(sql, values);

const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: ['CMP-A', 'CMP-B', 'CMP-OUT'].map((id) => ({ id, name: id, materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 })),
  packaging: ['PKG-A', 'PKG-B'].map((id) => ({ id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, bom: { id: `BOM-${id}`, version: 1, lines: ['CMP-A', 'CMP-B'].map((componentId) => ({ componentId, quantity: 1, unit: 'piece' })) } })),
};

before(async () => {
  database = await startTestDatabase('api-act-independent');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], import: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `bootstrap-${randomUUID()}-${randomUUID()}`;
  const app = createApp({
    pool, bootstrapToken: secret, storageRoot, rateLimiterFactory,
    routeModules: [registerActIndependentRecordRoutes],
  });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'act-independent-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  tenantId = (await admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  actorId = identities.compliance_manager.id;
  operatorId = randomUUID();
  await admin(`INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     VALUES ($1,$2,'Fictional Manufacturer GmbH','Musterstrasse 1','10115','Berlin','DE',$3)`, [tenantId, operatorId, actorId]);
  foreign.tenantId = randomUUID();
  await admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [foreign.tenantId, `foreign-${randomUUID().slice(0, 8)}`, 'Foreign (fictional)', 'Synthetic.']);
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const TABLES = ['packaging_component_separability_statements', 'packaging_label_statements', 'packaging_data_carriers', 'sales_area_exemption_statements'];
const post = (path, body, options = {}) => call(path, { ...options, method: 'POST', body });
const created = async (path, body, options) => {
  const answer = await post(path, body, options);
  assert.equal(answer.status, 201, `${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
};
const refused = async (path, body, code, options) => assert.equal(codeOf(await post(path, body, options)), code, `${path} ${JSON.stringify(body)}`);
const statedOn = '2026-06-01';
const sqlRefuses = (table, columns, values) => assert.rejects(
  admin(`INSERT INTO ${table} (tenant_id, id, recorded_by, ${columns}) VALUES ($1,$2,$3,${values})`, [tenantId, randomUUID(), actorId]),
  (error) => error.code === '23514', `${table}: ${values}`,
);

test('every new tenant table forces RLS, is append-only for the application and is closed to the assessor and the verifier', async () => {
  for (const table of TABLES) {
    const flags = (await admin('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1', [table])).rows[0];
    assert.deepEqual(flags, { relrowsecurity: true, relforcerowsecurity: true }, table);
    const held = async (role, privilege) => (await admin('SELECT has_table_privilege($1, $2, $3) AS held', [role, table, privilege])).rows[0].held;
    assert.equal(await held('openppwr_app', 'INSERT'), true, `${table}: positive control`);
    for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) assert.equal(await held('openppwr_app', privilege), false, `${table} ${privilege}`);
    for (const role of ['openppwr_assessor', 'openppwr_verifier']) assert.equal(await held(role, 'SELECT'), false, `${table} ${role}`);
  }
});

test('Article 6(9): separability is stated of components of the packaging; stages only of a component that can separate', async () => {
  const route = '/v2/packaging/PKG-A/component-separability-statements';
  const base = { componentId: 'CMP-A', separableUnderStress: true, separableInSorting: true, separatesFromComponentId: 'CMP-B', statedOn };
  await refused(route, { ...base, separableUnderStress: false }, 'COMPONENT_SEPARABILITY_FIELD_NOT_APPLICABLE');
  await refused(route, { ...base, separableInSorting: false, separableInTransport: false }, 'COMPONENT_SEPARABILITY_FIELD_INVALID');
  await refused(route, { ...base, separatesFromComponentId: 'CMP-A' }, 'COMPONENT_SEPARABILITY_FIELD_INVALID');
  await refused(route, { ...base, componentId: 'CMP-OUT' }, 'COMPONENT_SEPARABILITY_REFERENCE_NOT_FOUND');
  await refused(route, { ...base, separatesFromComponentId: 'CMP-OUT' }, 'COMPONENT_SEPARABILITY_REFERENCE_NOT_FOUND');
  const first = await created(route, base);
  assert.equal(first.separableInTransport, null, 'not stated stays null');
  await refused(route, base, 'COMPONENT_SEPARABILITY_ALREADY_RECORDED');
  await created(route, { componentId: 'CMP-A', separableUnderStress: false, statedOn, supersedesId: first.id });
  assert.equal((await call(`${route}?current=true`)).body.items.length, 1);
  await sqlRefuses('packaging_component_separability_statements', 'packaging_id, component_id, separable_under_stress, separable_in_sorting, stated_on', "'PKG-B','CMP-A',false,true,'2026-06-01'");
});

test('Article 12: placement belongs to a label that is there; the point of sale belongs to the reusability label', async () => {
  const route = '/v2/packaging/PKG-A/label-statements';
  const label = { labelKind: 'reusable', present: true, placement: 'grouped_packaging', placementReason: 'Too small', languageCodes: 'pl,de', distinguishedAtPointOfSale: true, statedOn };
  await refused(route, { ...label, placement: 'packaging' }, 'LABEL_STATEMENT_FIELD_NOT_APPLICABLE');
  await refused(route, { ...label, present: false }, 'LABEL_STATEMENT_FIELD_NOT_APPLICABLE');
  await refused(route, { ...label, labelKind: 'material_composition' }, 'LABEL_STATEMENT_FIELD_NOT_APPLICABLE');
  await refused(route, { ...label, languageCodes: 'Polish' }, 'LABEL_STATEMENT_FIELD_INVALID');
  await created(route, label);
  await created(route, { labelKind: 'material_composition', present: false, statedOn });
  assert.equal((await call(`${route}?labelKind=reusable`)).body.items.length, 1);
  await sqlRefuses('packaging_label_statements', 'packaging_id, label_kind, present, placement_reason, stated_on', "'PKG-B','reusable',true,'x','2026-06-01'");

  const carriers = '/v2/packaging/PKG-A/data-carriers';
  const carrier = { carrierReference: 'QR-1', carrierType: 'qr_code', present: true, placement: 'packaging', reuseSystemInformation: true, tripTracking: true, tripCalculation: 'average_estimation', statedOn };
  await refused(carriers, { ...carrier, easilyDistinguishable: true }, 'DATA_CARRIER_FIELD_NOT_APPLICABLE');
  await refused(carriers, { ...carrier, present: false }, 'DATA_CARRIER_FIELD_NOT_APPLICABLE');
  await refused(carriers, { ...carrier, carrierType: 'barcode' }, 'DATA_CARRIER_FIELD_INVALID');
  const stored = await created(carriers, { ...carrier, encodedAddress: 'https://example.test/marker-4711' });
  assert.equal(stored.collectionPointInformation, null);
  await refused(carriers, carrier, 'DATA_CARRIER_ALREADY_RECORDED');
  await sqlRefuses('packaging_data_carriers', 'packaging_id, carrier_reference, carrier_type, present, easily_distinguishable, stated_on', "'PKG-B','x','qr_code',true,true,'2026-06-01'");
  const payloads = JSON.stringify((await admin("SELECT payload FROM audit_events WHERE action = 'packaging.data_carrier_recorded'")).rows);
  assert.match(payloads, /qr_code/u, 'positive control: the event is there');
  assert.doesNotMatch(payloads, /marker-4711/u);
});

test('Article 29(11): the take-back is stated of an exempted area that sells in reusable packaging; nothing is decided from the figures', async () => {
  const route = `/v2/economic-operators/${operatorId}/sales-area-exemption-statements`;
  const base = { countryCode: 'DE', calendarYear: 2030, salesAreaReference: 'ISLAND-1', onIsland: true, islandPopulation: 5000, statedOn };
  await refused(route, { countryCode: 'DE', calendarYear: 2030, salesAreaReference: 'X', statedOn }, 'SALES_AREA_EXEMPTION_FIELD_REQUIRED');
  await refused(route, { ...base, onIsland: false }, 'SALES_AREA_EXEMPTION_FIELD_NOT_APPLICABLE');
  await refused(route, { ...base, reusableBeveragesSold: true }, 'SALES_AREA_EXEMPTION_FIELD_NOT_APPLICABLE');
  await refused(route, { ...base, exemptedByMemberState: true, takeBackArranged: true }, 'SALES_AREA_EXEMPTION_FIELD_NOT_APPLICABLE');
  // An island above the figure of the text is accepted as stated: the product compares nothing.
  const stored = await created(route, { ...base, exemptedByMemberState: true, reusableBeveragesSold: true, takeBackArranged: false, municipalityPopulationDensity: 53.5 });
  assert.equal(stored.municipalityPopulationDensity, 53.5);
  await sqlRefuses('sales_area_exemption_statements', 'operator_id, country_code, calendar_year, sales_area_reference, reusable_beverages_sold, stated_on', `'${operatorId}','DE',2030,'Y',true,'2026-06-01'`);
  assert.equal((await call(`/v2/economic-operators/${randomUUID()}/sales-area-exemption-statements`)).status, 404);
});

const registers = () => [
  ['packaging_component_separability_statements', '/v2/packaging/PKG-B/component-separability-statements', { componentId: 'CMP-B', separableUnderStress: false, statedOn }],
  ['packaging_label_statements', '/v2/packaging/PKG-B/label-statements', { labelKind: 'material_composition', present: false, statedOn }],
  ['packaging_data_carriers', '/v2/packaging/PKG-B/data-carriers', { carrierReference: 'QR-R', carrierType: 'qr_code', present: false, statedOn }],
  ['sales_area_exemption_statements', `/v2/economic-operators/${operatorId}/sales-area-exemption-statements`, { countryCode: 'FR', calendarYear: 2030, salesAreaReference: 'A-1', exemptedByMemberState: false, statedOn }],
];

test('roles: the auditor reads and cannot write, the supplier can do neither, on all four registers', async () => {
  const all = registers();
  assert.equal(all.length, TABLES.length);
  for (const [table, route, body] of all) {
    for (const role of ['read_only_auditor', 'supplier_user']) {
      assert.ok([403, 404].includes((await post(route, body, { as: role })).status), `${role} must not write ${table}`);
    }
    assert.ok([403, 404].includes((await call(route, { as: 'supplier_user' })).status), `supplier must not read ${table}`);
    assert.equal((await call(route, { as: 'read_only_auditor' })).status, 200, `auditor reads ${table}`);
    // positive control: the same body is accepted from a role that holds the permission
    await created(route, body);
    for (const method of ['PUT', 'DELETE']) assert.equal((await call(route, { method, body })).status, 404, `/v2 has no ${method} on an append-only register: ${table}`);
  }
});

test('row-level security: the application role sees the rows of its own tenant only, and cannot write a row of another one', async () => {
  for (const [table] of registers()) {
    const seen = async (id) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('openppwr.tenant_id', $1, true)", [id]);
        return (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
      } finally { await client.query('ROLLBACK'); client.release(); }
    };
    assert.ok(await seen(tenantId) > 0, `${table}: positive control, the owner sees its rows`);
    assert.equal(await seen(foreign.tenantId), 0, `${table}: another tenant`);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('openppwr.tenant_id', $1, true)", [foreign.tenantId]);
      await assert.rejects(client.query(`INSERT INTO ${table} SELECT * FROM ${table}`).then((result) => { if (result.rowCount === 0) throw Object.assign(new Error('nothing visible to copy'), { code: 'EMPTY' }); }), (error) => error.code === 'EMPTY' || error.code === '428C9', table);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query("SELECT set_config('openppwr.tenant_id', $1, true)", [foreign.tenantId]);
      const columns = (await admin("SELECT string_agg(column_name, ', ' ORDER BY ordinal_position) AS names FROM information_schema.columns WHERE table_name = $1 AND column_name <> 'seq'", [table])).rows[0].names;
      const row = (await admin(`SELECT ${columns} FROM ${table} WHERE tenant_id = $1 LIMIT 1`, [tenantId])).rows[0];
      const values = Object.values({ ...row, id: randomUUID(), supersedes_id: null });
      await assert.rejects(client.query(`INSERT INTO ${table} (${columns}) VALUES (${values.map((_, index) => `$${index + 1}`).join(',')})`, values),
        (error) => error.code === '42501', `${table}: a row of another tenant is refused`);
    } finally { await client.query('ROLLBACK'); client.release(); }
  }
});
