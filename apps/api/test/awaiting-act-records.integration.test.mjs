// SPDX-License-Identifier: Apache-2.0
// Migrations 126 to 129 through the HTTP API and the database: the records of duties that wait for a Commission act. Each write has a
// negative control; the database refuses what the API refuses.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/awaiting-act-records.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { registerAwaitingActRecordRoutes } from '../src/awaiting-act-records-service.mjs';
import { registerDerogationFactsRoutes } from '../src/derogation-facts-service.mjs';
import { registerEprRoutes } from '../src/epr-routes.mjs';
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
const storageRoot = resolve('.runtime-test', `awaiting-acts-${randomUUID()}`);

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
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
  packaging: ['PKG-A', 'PKG-B'].map((id) => ({ id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-A', quantity: 1, unit: 'piece' }] } })),
};

before(async () => {
  database = await startTestDatabase('api-awaiting-acts');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], import: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `bootstrap-${randomUUID()}-${randomUUID()}`;
  const app = createApp({
    pool, bootstrapToken: secret, storageRoot, rateLimiterFactory,
    routeModules: [registerAwaitingActRecordRoutes, registerDerogationFactsRoutes, registerEprRoutes],
  });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'awaiting-acts-catalogue' },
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

const TABLES = ['packaging_recycling_design_statements', 'packaging_recycling_process_statements', 'beverage_sales_part_annual', 'distributor_pools',
  'distributor_pool_members', 'reuse_report_submissions', 'producer_draft_particulars', 'packaging_draft_report_categories'];
const post = (path, body, options = {}) => call(path, { ...options, method: 'POST', body });
const created = async (path, body, options) => {
  const answer = await post(path, body, options);
  assert.equal(answer.status, 201, `${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
};
const refused = async (path, body, code, options) => assert.equal(codeOf(await post(path, body, options)), code, `${path} ${JSON.stringify(body)}`);
const statedOn = '2026-06-01';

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

test('Annex II, Table 4: a fact is accepted only under its parameter and for a component of the packaging', async () => {
  const route = '/v2/packaging/PKG-A/recycling-design-statements';
  const label = { parameter: 'labels', itemReference: 'front', present: true, componentId: 'CMP-A', materialDescription: 'PP film', adhesiveType: 'acrylic', coveragePercent: 62.5, statedOn };
  const first = await created(route, label);
  assert.equal(first.coveragePercent, 62.5);
  assert.equal(first.washableAdhesive, null, 'not stated stays null');
  await refused(route, { ...label, itemReference: 'back', washableAdhesive: true }, 'RECYCLING_DESIGN_FIELD_NOT_APPLICABLE');
  await refused(route, { ...label, itemReference: 'back', coveragePercent: 101 }, 'RECYCLING_DESIGN_FIELD_INVALID');
  await refused(route, { ...label, itemReference: 'back', componentId: 'CMP-404' }, 'RECYCLING_DESIGN_REFERENCE_NOT_FOUND');
  await refused(route, label, 'RECYCLING_DESIGN_ALREADY_RECORDED');
  await created(route, { ...label, coveragePercent: 40, supersedesId: first.id });
  assert.equal((await call(`${route}?current=true`)).body.items.length, 1);
  assert.ok([403, 404].includes((await post(route, { ...label, itemReference: 'side' }, { as: 'read_only_auditor' })).status), 'a read-only role cannot write');
  await assert.rejects(admin(`INSERT INTO packaging_recycling_design_statements (tenant_id, id, packaging_id, parameter, item_reference, present, washable_adhesive, stated_on, recorded_by)
    VALUES ($1,$2,'PKG-A','labels','x',true,true,'2026-06-01',$3)`, [tenantId, randomUUID(), actorId]), (error) => error.code === '23514');
});

test('Article 7(3): the equivalence statements follow the place of the installation', async () => {
  const route = '/v2/packaging/PKG-A/recycling-process-statements';
  const base = { componentId: 'CMP-A', statedOn };
  await refused(route, base, 'RECYCLING_PROCESS_FIELD_REQUIRED');
  await refused(route, { ...base, installationCountry: 'DE', thirdCountryEmissionRulesEquivalent: true }, 'RECYCLING_PROCESS_FIELD_NOT_APPLICABLE');
  await refused(route, { ...base, installationCountry: 'CH', industrialEmissionsDirectiveApplies: true }, 'RECYCLING_PROCESS_FIELD_NOT_APPLICABLE');
  await refused(route, { ...base, componentId: 'CMP-404', postConsumer: true }, 'RECYCLING_PROCESS_REFERENCE_NOT_FOUND');
  const stored = await created(route, { ...base, installationCountry: 'CH', thirdCountryEmissionRulesEquivalent: false, recyclingTechnology: 'mechanical' });
  assert.equal(stored.thirdCountryEmissionRulesEquivalent, false);
});

test('Articles 29(6), 29(7), 29(12) and 31(1): parts of the sales, pools and submitted reports; another tenant sees nothing', async () => {
  const operator = `/v2/economic-operators/${operatorId}`;
  const part = { countryCode: 'DE', calendarYear: 2026, part: 'art_29_7_e', measure: 'volume_litres', reusableInSystemQuantity: 1.5, otherQuantity: 10 };
  await created(`${operator}/beverage-sales-parts`, part);
  await refused(`${operator}/beverage-sales-parts`, { ...part, part: 'art_29_7_f' }, 'BEVERAGE_SALES_PART_FIELD_INVALID');
  assert.equal((await admin('SELECT count(*)::int AS n FROM beverage_sales_annual')).rows[0].n, 0, 'the sales register is not touched');

  const member = { poolCode: 'POOL-1', countryCode: 'DE', calendarYear: 2026, memberOperatorId: operatorId, included: true, statedOn };
  await refused(`${operator}/distributor-pool-members`, member, 'DISTRIBUTOR_POOL_MEMBER_REFERENCE_NOT_FOUND');
  await created(`${operator}/distributor-pools`, { poolCode: 'POOL-1', countryCode: 'DE', calendarYear: 2026, beverageCategory: 'mineral water', marketSharePercent: 41, statedOn });
  await created(`${operator}/distributor-pool-members`, member);
  await refused(`${operator}/distributor-pool-members`, { ...member, memberOperatorId: randomUUID() }, 'DISTRIBUTOR_POOL_MEMBER_REFERENCE_NOT_FOUND');

  const report = { countryCode: 'DE', reportingYear: 2025, submissionState: 'submitted', submittedOn: '2026-03-01', competentAuthority: 'Fictional authority' };
  await refused(`${operator}/reuse-report-submissions`, { ...report, submittedOn: '2025-12-31' }, 'REUSE_REPORT_PERIOD_INVALID');
  await refused(`${operator}/reuse-report-submissions`, { ...report, submissionState: 'not_submitted' }, 'REUSE_REPORT_FIELD_NOT_APPLICABLE');
  await created(`${operator}/reuse-report-submissions`, report);

  assert.equal((await call(`/v2/economic-operators/${randomUUID()}/distributor-pools`)).status, 404);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('openppwr.tenant_id', $1, true)", [foreign.tenantId]);
    for (const table of ['distributor_pools', 'reuse_report_submissions']) assert.equal((await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, `${table}: foreign tenant`);
    await client.query('ROLLBACK');
  } finally { client.release(); }
});

test('Article 44, DRAFT fields: marked with the draft they come from; personal data stays out of the audit chain', async () => {
  const route = `/v2/economic-operators/${operatorId}/producer-draft-particulars`;
  const body = { countryCode: 'DE', personType: 'natural_person', firstName: 'Fictitia', lastName: 'Persona', contactPersonEmail: 'contact@example.test', statedOn };
  const stored = await created(route, body);
  assert.equal(stored.draftReference, 'Ares(2026)7688068');
  await refused(route, { ...body, countryCode: 'FR', personType: 'legal_person' }, 'PRODUCER_DRAFT_PARTICULARS_FIELD_NOT_APPLICABLE');
  await refused(route, { ...body, countryCode: 'FR', draftReference: 'adopted' }, 'PRODUCER_DRAFT_PARTICULARS_FIELD_UNKNOWN');
  const payloads = JSON.stringify((await admin("SELECT payload FROM audit_events WHERE action = 'operator.producer_draft_particulars_recorded'")).rows);
  assert.match(payloads, /countryCode/u, 'positive control: the event is there');
  assert.doesNotMatch(payloads, /Fictitia|Persona|example\.test/u);

  const category = await created('/v2/packaging/PKG-A/draft-report-categories', { categoryCode: '23', statedOn });
  assert.equal(category.draftReference, 'Ares(2026)7688068');
  await refused('/v2/packaging/PKG-A/draft-report-categories', { componentId: 'CMP-A', categoryCode: '7.0', statedOn }, 'DRAFT_REPORT_CATEGORY_FIELD_INVALID');

  const notification = `/v2/economic-operators/${operatorId}/registration-change-notifications`;
  const change = await created(notification, { countryCode: 'DE', changedOn: '2026-05-01', notificationKind: 'permanent_cessation' });
  assert.equal(change.notificationKind, 'permanent_cessation');
  await refused(notification, { countryCode: 'DE', changedOn: '2026-05-02', notificationKind: 'other' }, 'EPR_CHANGE_NOTIFICATION_FIELD_INVALID');
});

// One entry per register: the route, and a body that the register accepts (a subject no test above has recorded).
const registers = () => {
  const operator = `/v2/economic-operators/${operatorId}`;
  return [
    ['packaging_recycling_design_statements', '/v2/packaging/PKG-B/recycling-design-statements', { parameter: 'colours', itemReference: 'body', present: true, statedOn }],
    ['packaging_recycling_process_statements', '/v2/packaging/PKG-B/recycling-process-statements', { componentId: 'CMP-A', postConsumer: true, statedOn }],
    ['beverage_sales_part_annual', `${operator}/beverage-sales-parts`, { countryCode: 'FR', calendarYear: 2026, part: 'own_brand', measure: 'sales_units', reusableInSystemQuantity: 1, otherQuantity: 2 }],
    ['distributor_pools', `${operator}/distributor-pools`, { poolCode: 'POOL-R', countryCode: 'FR', calendarYear: 2026, beverageCategory: 'juice', statedOn }],
    ['distributor_pool_members', `${operator}/distributor-pool-members`, { poolCode: 'POOL-R', countryCode: 'FR', calendarYear: 2026, memberOperatorId: operatorId, included: true, statedOn }],
    ['reuse_report_submissions', `${operator}/reuse-report-submissions`, { countryCode: 'FR', reportingYear: 2025, submissionState: 'not_submitted' }],
    ['producer_draft_particulars', `${operator}/producer-draft-particulars`, { countryCode: 'PL', personType: 'legal_person', statedOn }],
    ['packaging_draft_report_categories', '/v2/packaging/PKG-B/draft-report-categories', { categoryCode: '4.1', statedOn }],
  ];
};

test('roles: the auditor reads and cannot write, the supplier can do neither, on all eight registers', async () => {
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
