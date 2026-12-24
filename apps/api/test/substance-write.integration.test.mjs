// Write and read paths for the substance and claim data of migration 047 and the single point of contact of
// migration 048.
//
// What this file has to show, in the order a reviewer would ask:
//
//   * the routes exist and the data they store is the data the K1 inputs are computed from;
//   * a result is append-only through every door: no PUT, no DELETE, no UPDATE for the runtime role, and a
//     correction is a new row that must describe the same packaging and the same subject;
//   * every refusal is a refusal of the right input: another tenant's identifier, a `tenantId` in the body, a unit
//     the conversion does not know, a negative number, a measurement dated tomorrow, a role without the permission;
//   * the audit chain records each act (the registry of migration 048 is what lets it), and records no free text;
//   * the error codes the service raises have EN, PL and DE text that states what is missing and nothing about
//     compliance.
//
// Every refusal below has its positive twin in the same test: a rejected request means nothing unless the same
// request, correctly formed, is accepted.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import { computeEnvironmentalClaims, computeHeavyMetals, computeIdentification, computeManufacturerDetails, computePfas } from '@openppwr/packaging-domain';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { errorMessage, errorMessageTemplate } from '../src/error-messages.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let tenantId;
let identities;
let other;
const storageRoot = resolve('.runtime-test', `substance-write-${randomUUID()}`);
const ids = {};

async function call(path, { method = 'GET', as = 'packaging_editor', token, body, raw, headers = {} } = {}) {
  const bearer = token ?? identities[as].token;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', ...headers },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: response.status, body: parsed, headers: response.headers };
}

const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional glass', family: 'glass' }],
  components: [
    { id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 },
    { id: 'CMP-B', name: 'Closure', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 5 },
    { id: 'CMP-LOOSE', name: 'In no packaging', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 1 },
  ],
  packaging: [
    { id: 'PKG-A', name: 'Packaging A', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, bom: { id: 'BOM-A', version: 1, lines: [{ componentId: 'CMP-A', quantity: 1, unit: 'piece' }, { componentId: 'CMP-B', quantity: 1, unit: 'piece' }] } },
    { id: 'PKG-B', name: 'Packaging B', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, bom: { id: 'BOM-B', version: 1, lines: [{ componentId: 'CMP-A', quantity: 1, unit: 'piece' }] } },
  ],
};

const metal = (overrides = {}) => ({ componentId: 'CMP-A', metal: 'lead', value: 12.5, valueUnit: 'mg/kg', valueQualifier: 'measured', measuredOn: '2026-12-01', ...overrides });
const pfas = (overrides = {}) => ({ sampleId: 'S-1', analysisType: 'single_pfas', substanceName: 'PFOA', value: 4, valueUnit: 'ppb', valueQualifier: 'measured', measuredOn: '2026-12-01', ...overrides });

before(async () => {
  database = await startTestDatabase('api-substance-write');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  // The real limiter on the real rule names, with the write budget raised: this file performs well over sixty
  // writes in a few seconds, which is the intended behaviour of the 60-a-minute interactive limit.
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `bootstrap-${randomUUID()}-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  tenantId = bootstrapped.tenantId;
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'substance-write-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));

  // A second tenant, seeded directly: one tenant per deployment is the product's shape, so isolation is a
  // database property to prove here. It holds a packaging, a component, a result and an operator of its own.
  other = { tenantId: randomUUID(), actorId: randomUUID(), token: `other-tenant-${randomUUID()}` };
  await database.admin.query('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [other.tenantId, `other-${randomUUID().slice(0, 8)}`, 'Other tenant (fictional)', 'Synthetic.']);
  await database.admin.query(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'other admin','tenant_admin',NULL,$3)`, [other.tenantId, other.actorId, tokenHash(other.token)]);
  await database.admin.query(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'OTHER-SUP','Other supplier')`, [other.tenantId]);
  await database.admin.query(`INSERT INTO materials (tenant_id,id,name,family) VALUES ($1,'OTHER-MAT','Other material','glass')`, [other.tenantId]);
  await database.admin.query(`INSERT INTO components (tenant_id,id,name,material_id,supplier_id,mass_g) VALUES ($1,'OTHER-CMP','Other body','OTHER-MAT','OTHER-SUP',10)`, [other.tenantId]);
  await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'OTHER-PKG','Other packaging','sales','DE','OTHER-SUP')`, [other.tenantId]);
  other.resultId = randomUUID();
  await database.admin.query(
    `INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,recorded_by)
     VALUES ($1,$2,'OTHER-PKG','OTHER-CMP','lead',1,'mg/kg','measured',$3)`, [other.tenantId, other.resultId, other.actorId]);
  other.operatorId = randomUUID();
  await database.admin.query(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,city,country_code,created_by) VALUES ($1,$2,'Other Maker','Street 1','Berlin','DE',$3)`, [other.tenantId, other.operatorId, other.actorId]);
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const auditCount = async (action) => (await database.admin.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = $2', [tenantId, action])).rows[0].n;

// ---------------------------------------------------------------------------------------------------
// The schema

test('migration 048: the new table forces row-level security, is append-only, and the view runs as the caller', async () => {
  const flags = (await database.admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'economic_operator_contact_points'`)).rows[0];
  assert.deepEqual(flags, { relrowsecurity: true, relforcerowsecurity: true });
  assert.equal((await database.admin.query(`SELECT 1 FROM pg_policies WHERE tablename = 'economic_operator_contact_points' AND policyname = 'tenant_isolation'`)).rowCount, 1);
  const grants = (await database.admin.query(
    `SELECT has_table_privilege('openppwr_app', 'economic_operator_contact_points', 'SELECT') AS s, has_table_privilege('openppwr_app', 'economic_operator_contact_points', 'INSERT') AS i,
            has_table_privilege('openppwr_app', 'economic_operator_contact_points', 'UPDATE') AS u, has_table_privilege('openppwr_app', 'economic_operator_contact_points', 'DELETE') AS d,
            has_table_privilege('public', 'economic_operator_contact_points', 'SELECT') AS pub, has_table_privilege('openppwr_worker', 'economic_operator_contact_points', 'SELECT') AS worker`)).rows[0];
  assert.deepEqual(grants, { s: true, i: true, u: false, d: false, pub: false, worker: false });
  const tenantColumn = await database.admin.query(
    `SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
      WHERE i.indrelid = 'economic_operator_contact_points'::regclass AND i.indisprimary AND a.attname = 'tenant_id'`);
  assert.equal(tenantColumn.rowCount, 1, 'tenant_id is part of the primary key');
  const view = (await database.admin.query(`SELECT reloptions FROM pg_class WHERE relname = 'economic_operator_contact_point_current'`)).rows[0];
  assert.ok(view.reloptions.includes('security_invoker=true'), 'a view without security_invoker would bypass row-level security');
  // The demonstration reset (migration 046) needs to know a table only when it references packaging without a cascade.
  const toPackaging = await database.admin.query(
    `SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_class r ON r.oid = c.confrelid
      WHERE c.contype = 'f' AND r.relname = 'packaging' AND t.relname = 'economic_operator_contact_points'`);
  assert.equal(toPackaging.rowCount, 0);
});

test('migration 048 registers exactly seven acts for the runtime principal, and every one of them is recorded by a route', async () => {
  const wanted = ['packaging.substance_facts_recorded', 'packaging.heavy_metal_result_recorded', 'packaging.pfas_result_recorded',
    'packaging.environmental_claim_recorded', 'packaging.claims_review_recorded', 'packaging.identification_recorded', 'economic_operator.contact_point_recorded'];
  const registered = (await database.admin.query(
    `SELECT count(*)::int AS n FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern = ANY($1::text[])`, [wanted])).rows[0].n;
  assert.equal(registered, 7);
  // Control: an act that is not registered is refused by the chain, so the count above is what makes the writes possible.
  await assert.rejects(
    withTenantTransaction(pool, { tenantId, actorId: identities.tenant_admin.id }, async (client) => {
      const { appendAudit } = await import('@openppwr/database');
      await appendAudit(client, { action: 'packaging.not_registered_probe', entityType: 'packaging', entityId: 'PKG-A', payload: {} });
    }),
  );
  ids.wantedActions = wanted;
});

// ---------------------------------------------------------------------------------------------------
// Heavy metals

test('a heavy-metal result is recorded, read back, and is the data the K1 input is computed from', async () => {
  const created = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal() });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.value, 12.5);
  assert.equal(created.body.valueUnit, 'mg/kg');
  assert.equal(created.body.recordedBy, identities.packaging_editor.id);
  assert.equal(created.body.superseded, false);
  ids.lead = created.body.id;

  // Units are converted by the data layer, never assumed: 0.005 percent of the mass is 50 mg/kg.
  const cadmium = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ metal: 'cadmium', value: 0.005, valueUnit: 'percent_mass' }) });
  assert.equal(cadmium.status, 201, JSON.stringify(cadmium.body));
  const below = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: { componentId: 'CMP-A', metal: 'mercury', valueUnit: 'ppm', valueQualifier: 'below_detection_limit', detectionLimit: 2 } });
  assert.equal(below.status, 201, JSON.stringify(below.body));
  assert.equal(below.body.value, null, 'a result below the detection limit has a limit and no value');
  const chromium = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ metal: 'hexavalent_chromium', value: 0 }) });
  assert.equal(chromium.status, 201, 'a reported zero is a value, not an absence');
  assert.equal(chromium.body.value, 0);

  const listed = await call('/v2/packaging/PKG-A/heavy-metal-results');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.items.length, 4);
  // /v2 pages by cursor: 1.4.0 `hasMore` is a `nextCursor` that is not null.
  assert.equal(listed.body.nextCursor, null);
  assert.ok((await call('/v2/packaging/PKG-A/heavy-metal-results?limit=2')).body.nextCursor);

  const computed = computeHeavyMetals({ componentIds: ['CMP-A'], results: listed.body.items.map((item) => ({ ...item, componentId: item.componentId })), at: new Date('2026-12-21T12:00:00.000Z') });
  assert.ok(computed, 'the stored shape is the shape the data layer reads');
  assert.equal(await auditCount('packaging.heavy_metal_result_recorded'), 4);
});

test('a heavy-metal result is refused for the right reason: unit, number, date, shape, subject', async () => {
  const cases = [
    [metal({ valueUnit: 'lb/ton' }), 'SUBSTANCE_UNIT_UNSUPPORTED', 'a unit convertConcentration does not know'],
    [metal({ valueUnit: 'MG/KG' }), 'SUBSTANCE_UNIT_UNSUPPORTED', 'unit spelling is exact'],
    [{ ...metal(), valueUnit: undefined }, 'SUBSTANCE_FIELD_REQUIRED', 'a number without a unit'],
    [metal({ value: -1 }), 'SUBSTANCE_VALUE_INVALID', 'negative'],
    [metal({ value: '12.5' }), 'SUBSTANCE_VALUE_INVALID', 'a string is not a number'],
    [metal({ value: 0.0000001 }), 'SUBSTANCE_VALUE_INVALID', 'more precision than the record keeps would be rounded silently'],
    [metal({ value: 200, valueUnit: 'percent_mass' }), 'SUBSTANCE_VALUE_INVALID', 'more than the whole mass'],
    [metal({ measuredOn: '2099-01-01' }), 'SUBSTANCE_DATE_IN_FUTURE', 'a measurement date in the future'],
    [metal({ measuredOn: '2026-02-30' }), 'SUBSTANCE_DATE_INVALID', 'a day the calendar does not have'],
    [metal({ measuredOn: '2026-12-01', expiresOn: '2026-11-01' }), 'SUBSTANCE_PERIOD_INVALID', 'expiry before measurement'],
    [{ componentId: 'CMP-A', metal: 'lead', valueUnit: 'mg/kg', valueQualifier: 'below_detection_limit', value: 3, detectionLimit: 5 }, 'SUBSTANCE_RESULT_SHAPE_INVALID', 'below the limit with a value'],
    [{ componentId: 'CMP-A', metal: 'lead', valueUnit: 'mg/kg', valueQualifier: 'below_detection_limit' }, 'SUBSTANCE_FIELD_REQUIRED', 'below the limit without a limit'],
    [{ componentId: 'CMP-A', metal: 'lead', valueUnit: 'mg/kg', valueQualifier: 'measured' }, 'SUBSTANCE_FIELD_REQUIRED', 'measured without a value'],
    [metal({ metal: 'zinc' }), 'SUBSTANCE_FIELD_INVALID', 'a metal outside the four'],
    [metal({ valueQualifier: 'estimated' }), 'SUBSTANCE_FIELD_INVALID', 'a qualifier outside the list'],
    [metal({ componentId: 'CMP-LOOSE' }), 'SUBSTANCE_COMPONENT_NOT_IN_PACKAGING', 'a component in no bill of materials of the packaging'],
    [metal({ componentId: 'OTHER-CMP' }), 'SUBSTANCE_COMPONENT_NOT_IN_PACKAGING', "another tenant's component"],
    [metal({ surprise: 1 }), 'SUBSTANCE_FIELD_UNKNOWN', 'a misspelt field is refused, not dropped'],
    [metal({ tenantId: other.tenantId }), 'SUBSTANCE_FIELD_UNKNOWN', 'the tenant is never read from the body'],
    [metal({ tenant_id: other.tenantId }), 'SUBSTANCE_FIELD_UNKNOWN', 'the tenant is never read from the body, in either spelling'],
    [metal({ evidenceId: randomUUID() }), 'RESOURCE_NOT_FOUND', 'evidence that does not exist'],
    [metal({ evidenceId: 'not-an-id' }), 'SUBSTANCE_FIELD_INVALID', 'a malformed identifier'],
  ];
  for (const [body, code, why] of cases) {
    const result = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body });
    assert.equal(result.body?.error?.code, code, `${why}: ${JSON.stringify(body)} -> ${JSON.stringify(result.body)}`);
    assert.ok(result.status >= 400 && result.status < 500, `${why} answered ${result.status}`);
  }
  // Positive twin: the same request without its defect is accepted, so the refusals above are about the defect.
  assert.equal((await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ measuredOn: '2026-12-21', expiresOn: '2027-12-21' }) })).status, 201);
  // Nothing from a refused request was stored: 4 from the first test, plus this one.
  assert.equal((await call('/v2/packaging/PKG-A/heavy-metal-results')).body.items.length, 5);
  const notAnObject = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', raw: '[1,2]' });
  assert.equal(notAnObject.status, 400);
  assert.equal(notAnObject.body.error.code, 'REQUEST_BODY_INVALID');
});

test('a result cannot be recorded for another tenant, and another tenant is not readable', async () => {
  const write = await call('/v2/packaging/OTHER-PKG/heavy-metal-results', { method: 'POST', body: metal({ componentId: 'OTHER-CMP' }) });
  assert.equal(write.status, 404);
  assert.equal(write.body.error.code, 'RESOURCE_NOT_FOUND');
  const read = await call('/v2/packaging/OTHER-PKG/heavy-metal-results');
  assert.equal(read.status, 404);
  // The same attempt against an id that does not exist at all answers the same: a refusal that cannot tell "yours" from "absent".
  const absent = await call('/v2/packaging/NO-SUCH-PKG/heavy-metal-results');
  assert.deepEqual(absent.body, read.body);
  // And the other tenant's row is still there, untouched, and invisible to this tenant through the database itself.
  const seen = await withTenantTransaction(pool, { tenantId, actorId: identities.tenant_admin.id }, (client) => client.query('SELECT count(*)::int AS n FROM packaging_heavy_metal_results WHERE id = $1', [other.resultId]));
  assert.equal(seen.rows[0].n, 0);
  // Positive twin: the other tenant's own token reaches its own packaging.
  const own = await call('/v2/packaging/OTHER-PKG/heavy-metal-results', { token: other.token });
  assert.equal(own.status, 200);
  assert.equal(own.body.items.length, 1);
  assert.equal((await call('/v2/packaging/PKG-A/heavy-metal-results', { token: other.token })).status, 404);
});

test('without the permission a result is refused, and without a token it is refused earlier', async () => {
  for (const role of ['read_only_auditor', 'evidence_contributor', 'evidence_reviewer']) {
    const result = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', as: role, body: metal() });
    assert.equal(result.status, 404, `${role} holds no packaging:write`);
  }
  assert.equal((await call('/v2/packaging/PKG-A/heavy-metal-results', { as: 'read_only_auditor' })).status, 200, 'the same role can read');
  assert.equal((await call('/v2/packaging/PKG-A/heavy-metal-results', { as: 'supplier_user' })).status, 404, 'a supplier holds read-own only: who tested what is not its business');
  const anonymous = await fetch(`${baseUrl}/v2/packaging/PKG-A/heavy-metal-results`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(metal()) });
  assert.equal(anonymous.status, 401);
  // Positive twins: the three roles that enter packaging data.
  for (const role of ['packaging_editor', 'compliance_manager', 'tenant_admin']) {
    assert.equal((await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', as: role, body: metal({ metal: 'lead', value: 1 }) })).status, 201, role);
  }
});

test('a result is append-only: no PUT, no DELETE, no UPDATE, and a correction is a new row about the same subject', async () => {
  for (const method of ['PUT', 'DELETE']) {
    for (const route of ['heavy-metal-results', 'pfas-results']) {
      const result = await call(`/v2/packaging/PKG-A/${route}`, { method, body: metal() });
      // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
      assert.equal(result.status, 404, `${method} ${route}`);
      assert.equal(result.body.error.code, 'RESOURCE_NOT_FOUND');
      // The refusal comes after the permission check: a caller without it learns nothing about the route.
      assert.equal((await call(`/v2/packaging/PKG-A/${route}`, { method, as: 'read_only_auditor', body: metal() })).status, 404);
    }
  }
  // There is no route that addresses one result, so changing or removing it by identifier has nothing to match.
  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    const result = await call(`/v2/packaging/PKG-A/heavy-metal-results/${ids.lead}`, { method, body: { value: 0 } });
    assert.equal(result.status, 404, `${method} on a single result`);
  }
  // The runtime role cannot do it directly either, even in its own tenant: this is the boundary, not the route.
  for (const statement of [
    'UPDATE packaging_heavy_metal_results SET value = 0 WHERE id = $1', 'DELETE FROM packaging_heavy_metal_results WHERE id = $1',
    'UPDATE packaging_pfas_results SET value = 0 WHERE id = $1', 'DELETE FROM packaging_pfas_results WHERE id = $1',
    'UPDATE packaging_environmental_claims SET claim_text = $1::text WHERE false', 'DELETE FROM packaging_claims_reviews WHERE id = $1',
    'UPDATE packaging_identification SET element = $1::text WHERE false',
  ]) {
    await assert.rejects(
      withTenantTransaction(pool, { tenantId, actorId: identities.tenant_admin.id }, (client) => client.query(statement, [ids.lead])),
      (error) => error.code === '42501', `expected permission denied for: ${statement}`,
    );
  }
  const stored = await call('/v2/packaging/PKG-A/heavy-metal-results');
  assert.equal(stored.body.items.find((item) => item.id === ids.lead).value, 12.5, 'the original value is unchanged after every attempt');

  // The correction: a new row that names the one it replaces.
  const correction = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ value: 13.1, supersedesId: ids.lead }) });
  assert.equal(correction.status, 201, JSON.stringify(correction.body));
  assert.equal(correction.body.supersedesId, ids.lead);
  const after = await call('/v2/packaging/PKG-A/heavy-metal-results');
  assert.equal(after.body.items.find((item) => item.id === ids.lead).superseded, true, 'the old row stays and says it was replaced');
  assert.equal(after.body.items.find((item) => item.id === ids.lead).value, 12.5);
  const current = await call('/v2/packaging/PKG-A/heavy-metal-results?current=true');
  assert.ok(!current.body.items.some((item) => item.id === ids.lead), 'the replaced result is not current');
  assert.ok(current.body.items.some((item) => item.id === correction.body.id));

  // A result is replaced once, and only by a row about the same packaging, component and metal.
  const twice = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ value: 14, supersedesId: ids.lead }) });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'SUBSTANCE_ALREADY_SUPERSEDED');
  const wrongMetal = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ metal: 'cadmium', supersedesId: correction.body.id }) });
  assert.equal(wrongMetal.body.error.code, 'SUBSTANCE_SUPERSEDES_MISMATCH');
  const wrongComponent = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ componentId: 'CMP-B', supersedesId: correction.body.id }) });
  assert.equal(wrongComponent.body.error.code, 'SUBSTANCE_SUPERSEDES_MISMATCH');
  const wrongPackaging = await call('/v2/packaging/PKG-B/heavy-metal-results', { method: 'POST', body: metal({ supersedesId: correction.body.id }) });
  assert.equal(wrongPackaging.body.error.code, 'SUBSTANCE_SUPERSEDES_MISMATCH');
  const foreign = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ supersedesId: other.resultId }) });
  assert.equal(foreign.body.error.code, 'SUBSTANCE_SUPERSEDES_MISMATCH', "another tenant's result cannot be replaced, and its existence is not disclosed");
  const unknown = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ supersedesId: randomUUID() }) });
  assert.equal(unknown.body.error.code, 'SUBSTANCE_SUPERSEDES_MISMATCH');
});

// ---------------------------------------------------------------------------------------------------
// PFAS

test('a PFAS result is recorded per sample, and its correction must describe the same sample and analysis type', async () => {
  const single = await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', body: pfas({ componentId: 'CMP-A', laboratoryAccredited: true, includesPolymericPfas: false, expandedUncertainty: 0.8 }) });
  assert.equal(single.status, 201, JSON.stringify(single.body));
  assert.equal(single.body.analysisType, 'single_pfas');
  assert.equal(single.body.laboratoryAccredited, true);
  assert.equal(single.body.expandedUncertainty, 0.8);
  const sum = await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', body: pfas({ analysisType: 'targeted_sum', substanceName: undefined, value: 40 }) });
  assert.equal(sum.status, 201, JSON.stringify(sum.body));
  const organic = await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', body: pfas({ analysisType: 'organic_fluorine', substanceName: undefined, value: 12, valueUnit: 'mg/kg' }) });
  assert.equal(organic.status, 201, JSON.stringify(organic.body));
  const total = await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', body: pfas({ analysisType: 'total_fluorine', substanceName: undefined, valueQualifier: 'below_detection_limit', value: undefined, detectionLimit: 10, valueUnit: 'mg/kg' }) });
  assert.equal(total.status, 201, JSON.stringify(total.body));

  const refused = [
    [pfas({ substanceName: undefined }), 'SUBSTANCE_FIELD_REQUIRED', 'a single PFAS result without a substance'],
    [pfas({ analysisType: 'targeted_sum' }), 'SUBSTANCE_FIELD_NOT_APPLICABLE', 'a sum that names one substance'],
    [pfas({ analysisType: 'targeted_sum', substanceName: undefined, casNumber: '335-67-1' }), 'SUBSTANCE_FIELD_NOT_APPLICABLE', 'a sum with a CAS number'],
    [pfas({ analysisType: 'fluorine' }), 'SUBSTANCE_FIELD_INVALID', 'an analysis type outside the four'],
    [pfas({ sampleId: undefined }), 'SUBSTANCE_FIELD_REQUIRED', 'no sample'],
    [pfas({ valueUnit: 'ppq' }), 'SUBSTANCE_UNIT_UNSUPPORTED', 'a unit the conversion does not know'],
    [pfas({ value: -0.1 }), 'SUBSTANCE_VALUE_INVALID', 'negative'],
    [pfas({ measuredOn: '2099-12-31' }), 'SUBSTANCE_DATE_IN_FUTURE', 'a measurement date in the future'],
    [pfas({ includesPolymericPfas: 'yes' }), 'SUBSTANCE_FIELD_INVALID', 'a flag that is not a boolean'],
    [pfas({ componentId: 'CMP-LOOSE' }), 'SUBSTANCE_COMPONENT_NOT_IN_PACKAGING', 'a component the packaging does not contain'],
    [pfas({ tenantId: other.tenantId }), 'SUBSTANCE_FIELD_UNKNOWN', 'the tenant in the body'],
  ];
  for (const [body, code, why] of refused) {
    const result = await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', body });
    assert.equal(result.body?.error?.code, code, `${why}: ${JSON.stringify(result.body)}`);
  }
  assert.equal((await call('/v2/packaging/PKG-A/pfas-results')).body.items.length, 4, 'a refused request stores nothing');
  assert.equal((await call('/v2/packaging/OTHER-PKG/pfas-results', { method: 'POST', body: pfas() })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', as: 'read_only_auditor', body: pfas() })).status, 404);

  const fix = await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', body: pfas({ value: 5, supersedesId: single.body.id }) });
  assert.equal(fix.status, 201, JSON.stringify(fix.body));
  const otherSample = await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', body: pfas({ sampleId: 'S-2', supersedesId: fix.body.id }) });
  assert.equal(otherSample.body.error.code, 'SUBSTANCE_SUPERSEDES_MISMATCH');
  const otherType = await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', body: pfas({ analysisType: 'targeted_sum', substanceName: undefined, supersedesId: fix.body.id }) });
  assert.equal(otherType.body.error.code, 'SUBSTANCE_SUPERSEDES_MISMATCH');
  const again = await call('/v2/packaging/PKG-A/pfas-results', { method: 'POST', body: pfas({ value: 6, supersedesId: single.body.id }) });
  assert.equal(again.body.error.code, 'SUBSTANCE_ALREADY_SUPERSEDED');

  const listed = await call('/v2/packaging/PKG-A/pfas-results?current=true');
  const computed = computePfas({ foodContact: true, results: listed.body.items, at: new Date('2026-12-21T12:00:00.000Z') });
  assert.ok(computed, 'the stored shape is the shape the data layer reads');
  assert.equal(await auditCount('packaging.pfas_result_recorded'), 5);
});

// ---------------------------------------------------------------------------------------------------
// Environmental claims and the review

test('a claim is recorded, and the review of the register needs the managerial permission, not the one that enters claims', async () => {
  const claim = await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body: {
    claimText: 'Made with 30 % less glass', characteristic: 'mass', scope: 'packaging_unit', declaredBeyondMinimum: true,
    minimumRequirementReference: 'Art. 10', criterionOrMethodReference: 'ISO 14021',
  } });
  assert.equal(claim.status, 201, JSON.stringify(claim.body));
  assert.equal(claim.body.scope, 'packaging_unit');
  const loose = await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body: { claimText: 'Green' } });
  assert.equal(loose.status, 201, 'a claim that states nothing else is recorded: the rule, not the record, finds it wanting');
  assert.equal(loose.body.scope, null);
  assert.equal(loose.body.declaredBeyondMinimum, null);

  const refused = [
    [{}, 'SUBSTANCE_FIELD_REQUIRED'],
    [{ claimText: '   ' }, 'SUBSTANCE_FIELD_REQUIRED'],
    [{ claimText: 'x'.repeat(2001) }, 'SUBSTANCE_FIELD_INVALID'],
    [{ claimText: 'x', scope: 'whole_world' }, 'SUBSTANCE_FIELD_INVALID'],
    [{ claimText: 'x', partReference: 'the lid' }, 'SUBSTANCE_CLAIM_PART_NEEDS_SCOPE'],
    [{ claimText: 'x', scope: 'packaging_unit', partReference: 'the lid' }, 'SUBSTANCE_CLAIM_PART_NEEDS_SCOPE'],
    [{ claimText: 'x', declaredBeyondMinimum: 'true' }, 'SUBSTANCE_FIELD_INVALID'],
    [{ claimText: 'x', tenantId: other.tenantId }, 'SUBSTANCE_FIELD_UNKNOWN'],
  ];
  for (const [body, code] of refused) {
    const result = await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body });
    assert.equal(result.body?.error?.code, code, JSON.stringify(body));
  }
  assert.equal((await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body: { claimText: 'x', scope: 'part_of_packaging_unit', partReference: 'the lid' } })).status, 201);
  assert.equal((await call('/v2/packaging/OTHER-PKG/environmental-claims', { method: 'POST', body: { claimText: 'x' } })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', as: 'read_only_auditor', body: { claimText: 'x' } })).status, 404);

  // The review: an attestation, so `gap:manage`. The editor who enters claims does not hold it.
  assert.equal((await call('/v2/packaging/PKG-A/claims-reviews', { method: 'POST', as: 'packaging_editor', body: {} })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-A/claims-reviews', { method: 'POST', as: 'read_only_auditor', body: {} })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-A/claims-reviews', { method: 'POST', as: 'compliance_manager', body: { reviewedBy: randomUUID() } })).body.error.code, 'SUBSTANCE_FIELD_UNKNOWN', 'who reviewed comes from the identity');
  const review = await call('/v2/packaging/PKG-A/claims-reviews', { method: 'POST', as: 'compliance_manager', body: {} });
  assert.equal(review.status, 201, JSON.stringify(review.body));
  assert.equal(review.body.reviewedBy, identities.compliance_manager.id);
  assert.equal(review.body.claimCountAtReview, 3);
  assert.equal((await call('/v2/packaging/PKG-A/claims-reviews', { method: 'POST', as: 'tenant_admin' })).status, 201, 'an empty body is the attestation');
  assert.equal((await call('/v2/packaging/OTHER-PKG/claims-reviews', { method: 'POST', as: 'compliance_manager', body: {} })).status, 404);

  const claims = await call('/v2/packaging/PKG-A/environmental-claims');
  const reviews = await call('/v2/packaging/PKG-A/claims-reviews');
  assert.equal(claims.body.items.length, 3);
  assert.equal(reviews.body.items.length, 2);
  const computed = computeEnvironmentalClaims({ claims: claims.body.items, reviews: reviews.body.items });
  assert.equal(computed.reviewed, true, 'a register that was reviewed after its last claim is reviewed');
  assert.equal(computed.missingScopeCount, 1, 'the claim with no scope is found by the rule input, not refused by the record');
  // A claim recorded after the review makes the review stale: the attestation does not cover it.
  await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body: { claimText: 'Recorded after the review' } });
  const stale = computeEnvironmentalClaims({ claims: (await call('/v2/packaging/PKG-A/environmental-claims')).body.items, reviews: (await call('/v2/packaging/PKG-A/claims-reviews')).body.items });
  assert.equal(stale.reviewed, null);
  assert.equal(stale.status, 'REVIEW_STALE');
  assert.equal(await auditCount('packaging.claims_review_recorded'), 2);
});

// ---------------------------------------------------------------------------------------------------
// Identification

test('an identification element is recorded with its medium; a reason belongs to an accompanying document only', async () => {
  const onPackaging = await call('/v2/packaging/PKG-A/identification', { method: 'POST', body: { element: 'LOT-2026-12', elementKind: 'batch_number', medium: 'on_packaging' } });
  assert.equal(onPackaging.status, 201, JSON.stringify(onPackaging.body));
  const carrier = await call('/v2/packaging/PKG-B/identification', { method: 'POST', body: { element: 'https://x.example/q', elementKind: 'type_number', medium: 'data_carrier' } });
  assert.equal(carrier.status, 201);
  const document = await call('/v2/packaging/PKG-B/identification', { method: 'POST', body: { element: 'T-77', elementKind: 'type_number', medium: 'accompanying_document', accompanyingDocumentReason: 'The packaging is too small to bear a marking.' } });
  assert.equal(document.status, 201, JSON.stringify(document.body));
  const refused = [
    [{ element: 'X', elementKind: 'batch_number', medium: 'on_packaging', accompanyingDocumentReason: 'why' }, 'SUBSTANCE_REASON_NEEDS_DOCUMENT'],
    [{ element: 'X', elementKind: 'batch_number', medium: 'qr' }, 'SUBSTANCE_FIELD_INVALID'],
    [{ element: 'X', elementKind: 'colour', medium: 'on_packaging' }, 'SUBSTANCE_FIELD_INVALID'],
    [{ elementKind: 'batch_number', medium: 'on_packaging' }, 'SUBSTANCE_FIELD_REQUIRED'],
    [{ element: 'X', elementKind: 'batch_number', medium: 'on_packaging', tenantId: other.tenantId }, 'SUBSTANCE_FIELD_UNKNOWN'],
  ];
  for (const [body, code] of refused) {
    assert.equal((await call('/v2/packaging/PKG-A/identification', { method: 'POST', body })).body?.error?.code, code, JSON.stringify(body));
  }
  assert.equal((await call('/v2/packaging/OTHER-PKG/identification', { method: 'POST', body: { element: 'X', elementKind: 'batch_number', medium: 'on_packaging' } })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-A/identification', { method: 'POST', as: 'read_only_auditor', body: { element: 'X', elementKind: 'batch_number', medium: 'on_packaging' } })).status, 404);
  // The medium is data: a data carrier does not satisfy Article 15(5), and the stored record says which it was.
  assert.equal(computeIdentification({ elements: (await call('/v2/packaging/PKG-B/identification')).body.items }).declared, true, 'the accompanying document with its reason satisfies it');
  assert.equal(computeIdentification({ elements: [(await call('/v2/packaging/PKG-B/identification')).body.items.find((item) => item.medium === 'data_carrier')] }).declared, false);
  assert.equal(computeIdentification({ elements: (await call('/v2/packaging/PKG-A/identification')).body.items }).declared, true);
  assert.equal(await auditCount('packaging.identification_recorded'), 3);
});

// ---------------------------------------------------------------------------------------------------
// Food contact and crystal glass

test('the facts about a packaging are patched; null is "not established", a basis needs a statement, and nothing is defaulted', async () => {
  const initial = await call('/v2/packaging/PKG-A/substance-facts');
  assert.equal(initial.status, 200);
  assert.deepEqual([initial.body.foodContact, initial.body.crystalGlass, initial.body.crystalGlassConditionsMet], [null, null, null], 'nothing is false until somebody says so');
  const set = await call('/v2/packaging/PKG-A/substance-facts', { method: 'PATCH', body: { foodContact: true, foodContactBasis: 'supplier_declaration' } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.foodContact, true);
  assert.equal(set.body.foodContactBasis, 'supplier_declaration');
  assert.equal(set.body.crystalGlass, null, 'a key that was not sent is not touched');
  const crystal = await call('/v2/packaging/PKG-A/substance-facts', { method: 'PATCH', body: { crystalGlass: 'entire', crystalGlassConditionsMet: true, crystalGlassManufacturedOn: '2026-05-04' } });
  assert.equal(crystal.status, 200, JSON.stringify(crystal.body));
  assert.equal(crystal.body.crystalGlassManufacturedOn, '2026-05-04');
  assert.equal(crystal.body.foodContact, true);

  const refused = [
    [{}, 'SUBSTANCE_FIELD_REQUIRED'],
    [{ foodContact: 'false' }, 'SUBSTANCE_FIELD_INVALID'],
    [{ foodContact: 0 }, 'SUBSTANCE_FIELD_INVALID'],
    [{ foodContactBasis: 'hearsay' }, 'SUBSTANCE_FIELD_INVALID'],
    [{ crystalGlass: 'glass' }, 'SUBSTANCE_FIELD_INVALID'],
    [{ crystalGlassManufacturedOn: '2026-13-01' }, 'SUBSTANCE_DATE_INVALID'],
    [{ foodContact: false, tenantId: other.tenantId }, 'SUBSTANCE_FIELD_UNKNOWN'],
    [{ id: 'PKG-B', foodContact: false }, 'SUBSTANCE_FIELD_UNKNOWN'],
    [{ foodContact: null }, 'SUBSTANCE_FACT_COMBINATION_INVALID'],
    [{ crystalGlass: 'none' }, 'SUBSTANCE_FACT_COMBINATION_INVALID'],
    [{ crystalGlass: null }, 'SUBSTANCE_FACT_COMBINATION_INVALID'],
  ];
  for (const [body, code] of refused) {
    assert.equal((await call('/v2/packaging/PKG-A/substance-facts', { method: 'PATCH', body })).body?.error?.code, code, JSON.stringify(body));
  }
  // A refused patch changed nothing.
  const unchanged = await call('/v2/packaging/PKG-A/substance-facts');
  assert.deepEqual([unchanged.body.foodContact, unchanged.body.crystalGlass, unchanged.body.crystalGlassConditionsMet], [true, 'entire', true]);
  // Both together clear the statement: sent as null, it is "not established" again.
  const cleared = await call('/v2/packaging/PKG-A/substance-facts', { method: 'PATCH', body: { foodContact: null, foodContactBasis: null } });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.deepEqual([cleared.body.foodContact, cleared.body.foodContactBasis], [null, null]);
  // Another packaging was not touched by any of it, and another tenant's cannot be reached.
  assert.equal((await call('/v2/packaging/PKG-B/substance-facts')).body.foodContact, null);
  assert.equal((await call('/v2/packaging/OTHER-PKG/substance-facts', { method: 'PATCH', body: { foodContact: true } })).status, 404);
  assert.equal((await call('/v2/packaging/OTHER-PKG/substance-facts')).status, 404);
  assert.equal((await call('/v2/packaging/PKG-A/substance-facts', { method: 'PATCH', as: 'read_only_auditor', body: { foodContact: true } })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-A/substance-facts', { method: 'PATCH', as: 'supplier_user', body: { foodContact: true } })).status, 404);
  const otherRow = await database.admin.query(`SELECT food_contact FROM packaging WHERE tenant_id = $1 AND id = 'OTHER-PKG'`, [other.tenantId]);
  assert.equal(otherRow.rows[0].food_contact, null);
  assert.equal(await auditCount('packaging.substance_facts_recorded'), 3);
});

// ---------------------------------------------------------------------------------------------------
// Article 15(6): the single point of contact

test('the single point of contact is a statement per operator; not stated is not false, and it changes the K1 input', async () => {
  const operator = await call('/v2/economic-operators', { method: 'POST', body: { legalName: 'Fictional Maker GmbH', address: { line: 'Musterstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE' } } });
  assert.equal(operator.status, 201, JSON.stringify(operator.body));
  ids.operator = operator.body.id;
  const bare = await call('/v2/economic-operators', { method: 'POST', body: { legalName: 'No Address Ltd' } });
  assert.equal(bare.status, 201);

  const none = await call(`/v2/economic-operators/${ids.operator}/contact-point`);
  assert.equal(none.status, 200);
  assert.equal(none.body.current, null, 'nothing stated: current is null, which is not false');
  const link = { legalName: 'Fictional Maker GmbH', addressLine: 'Musterstrasse 1', city: 'Berlin', countryCode: 'DE', detailsLocation: 'on_packaging' };
  assert.equal(computeManufacturerDetails({ links: [{ ...link, singlePointOfContact: null }] }).complete, null);
  assert.equal(computeManufacturerDetails({ links: [{ ...link }] }).complete, null, 'a link that carries no statement at all is the same as not stated');

  const yes = await call(`/v2/economic-operators/${ids.operator}/contact-point`, { method: 'POST', body: { singlePointOfContact: true } });
  assert.equal(yes.status, 201, JSON.stringify(yes.body));
  assert.equal(yes.body.singlePointOfContact, true);
  assert.equal(yes.body.recordedBy, identities.packaging_editor.id);
  const view = await withTenantTransaction(pool, { tenantId, actorId: identities.tenant_admin.id }, (client) => client.query(
    'SELECT single_point_of_contact FROM economic_operator_contact_point_current WHERE operator_id = $1', [ids.operator]));
  assert.deepEqual(view.rows, [{ single_point_of_contact: true }]);
  assert.equal(computeManufacturerDetails({ links: [{ ...link, singlePointOfContact: view.rows[0].single_point_of_contact }] }).complete, true);

  // A later statement replaces the current one and the earlier one stays in the history.
  const no = await call(`/v2/economic-operators/${ids.operator}/contact-point`, { method: 'POST', body: { singlePointOfContact: false } });
  assert.equal(no.status, 201);
  const history = await call(`/v2/economic-operators/${ids.operator}/contact-point`);
  assert.equal(history.body.current.singlePointOfContact, false);
  assert.deepEqual(history.body.history.map((item) => item.singlePointOfContact), [true, false]);
  const viewAfter = await withTenantTransaction(pool, { tenantId, actorId: identities.tenant_admin.id }, (client) => client.query(
    'SELECT single_point_of_contact FROM economic_operator_contact_point_current WHERE operator_id = $1', [ids.operator]));
  assert.deepEqual(viewAfter.rows, [{ single_point_of_contact: false }], 'one row per operator, the latest');
  const stated = computeManufacturerDetails({ links: [{ ...link, singlePointOfContact: false }] });
  assert.equal(stated.complete, false);
  assert.equal(stated.status, 'NOT_SINGLE_POINT_OF_CONTACT');
  // Mixed links: a manufacturer with a stated single point still counts, whatever another link says.
  assert.equal(computeManufacturerDetails({ links: [{ ...link, singlePointOfContact: false }, { ...link, singlePointOfContact: true }] }).complete, true);
  assert.equal(computeManufacturerDetails({ links: [{ ...link, singlePointOfContact: false }, { ...link }] }).complete, null);
  assert.equal(computeManufacturerDetails({ links: [{ ...link, addressLine: '', singlePointOfContact: true }] }).complete, false, 'an incomplete address is still false whatever is stated');

  const refused = [
    [{}, 'SUBSTANCE_FIELD_REQUIRED'],
    [{ singlePointOfContact: 'true' }, 'SUBSTANCE_FIELD_INVALID'],
    [{ singlePointOfContact: 1 }, 'SUBSTANCE_FIELD_INVALID'],
    [{ singlePointOfContact: true, tenantId: other.tenantId }, 'SUBSTANCE_FIELD_UNKNOWN'],
  ];
  for (const [body, code] of refused) {
    assert.equal((await call(`/v2/economic-operators/${ids.operator}/contact-point`, { method: 'POST', body })).body?.error?.code, code, JSON.stringify(body));
  }
  const noAddress = await call(`/v2/economic-operators/${bare.body.id}/contact-point`, { method: 'POST', body: { singlePointOfContact: true } });
  assert.equal(noAddress.body.error.code, 'SUBSTANCE_CONTACT_POINT_NEEDS_ADDRESS');
  assert.equal((await call(`/v2/economic-operators/${bare.body.id}/contact-point`, { method: 'POST', body: { singlePointOfContact: false } })).status, 201, 'saying it is not the single point needs no address');
  // Identifier and tenant handling.
  assert.equal((await call(`/v2/economic-operators/${other.operatorId}/contact-point`, { method: 'POST', body: { singlePointOfContact: true } })).status, 404);
  assert.equal((await call(`/v2/economic-operators/${other.operatorId}/contact-point`)).status, 404);
  assert.equal((await call('/v2/economic-operators/not-a-uuid/contact-point')).status, 404);
  assert.equal((await call(`/v2/economic-operators/${ids.operator}/contact-point`, { method: 'POST', as: 'read_only_auditor', body: { singlePointOfContact: true } })).status, 404);
  await assert.rejects(
    withTenantTransaction(pool, { tenantId, actorId: identities.tenant_admin.id }, (client) => client.query('UPDATE economic_operator_contact_points SET single_point_of_contact = true WHERE operator_id = $1', [ids.operator])),
    (error) => error.code === '42501',
  );
  assert.equal(await auditCount('economic_operator.contact_point_recorded'), 3);
});

// ---------------------------------------------------------------------------------------------------
// The audit chain

test('every act is in the audit chain, the chain verifies, and it carries no wording of a claim and no name', async () => {
  for (const action of ids.wantedActions) assert.ok(await auditCount(action) > 0, `${action} was never recorded by a route`);
  const payloads = (await database.admin.query(
    `SELECT payload::text AS text FROM audit_events WHERE tenant_id = $1 AND (action LIKE 'packaging.%' OR action LIKE 'economic_operator.%')`, [tenantId])).rows.map((row) => row.text).join('\n');
  assert.ok(!payloads.includes('Made with 30 % less glass'), 'the wording of a claim is free text and the chain cannot be erased');
  assert.ok(!payloads.includes('Fictional Maker GmbH'), 'a name is personal data when the operator is a sole trader');
  const verified = await call('/v2/audit/verify', { as: 'compliance_manager' });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.equal(verified.body.valid, true);
});

// ---------------------------------------------------------------------------------------------------
// Error text

const LOCALES = ['en', 'pl', 'de'];

async function serviceCodes() {
  const source = await readFile(new URL('../src/substance-service.mjs', import.meta.url), 'utf8');
  return [...new Set([...source.matchAll(/'((?:SUBSTANCE)(?:_[A-Z0-9]+)+)'/gu)].map((match) => match[1]))];
}

test('every error code the substance service raises has EN, PL and DE text that makes no claim about compliance', async () => {
  const codes = await serviceCodes();
  assert.ok(codes.length >= 18, `expected the codes to be found, got ${codes.length}`);
  const forbidden = /(complian|conform|zgodn|niezgodn|konform|rechtswidrig|illegal|unlawful|must comply)/iu;
  for (const code of codes) {
    for (const locale of LOCALES) {
      const text = errorMessageTemplate(locale, code);
      assert.equal(typeof text, 'string', `${code} has no ${locale} text`);
      assert.ok(text.trim().length > 20, `${code} ${locale} text is too short`);
      assert.doesNotMatch(text, forbidden, `${code} ${locale}`);
    }
    for (const locale of ['pl', 'de']) assert.notEqual(errorMessageTemplate(locale, code), errorMessageTemplate('en', code), `${code} ${locale} is the English text`);
  }
  // The field name is carried into the text and is not translated.
  assert.match(errorMessage('pl', 'SUBSTANCE_FIELD_REQUIRED', 'Field "detectionLimit" is required.'), /detectionLimit/u);
  assert.match(errorMessage('de', 'SUBSTANCE_FIELD_UNKNOWN', 'Field "tenantId" is not accepted by this endpoint.'), /tenantId/u);
  // Negative control: the completeness check has to be able to fail.
  assert.equal(errorMessageTemplate('de', 'SUBSTANCE_NO_SUCH_CODE'), undefined);
});

test('a refusal is localised end to end, from the Accept-Language header', async () => {
  const pl = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ valueUnit: 'lb/ton' }), headers: { 'accept-language': 'pl' } });
  assert.equal(pl.body.error.code, 'SUBSTANCE_UNIT_UNSUPPORTED');
  assert.match(pl.body.error.message, /jednostek/u);
  const de = await call('/v2/packaging/PKG-A/heavy-metal-results', { method: 'POST', body: metal({ tenantId: other.tenantId }), headers: { 'accept-language': 'de' } });
  assert.equal(de.body.error.code, 'SUBSTANCE_FIELD_UNKNOWN');
  assert.match(de.body.error.message, /tenantId/u);
  assert.match(de.body.error.message, /Endpunkt/u);
});

// ---------------------------------------------------------------------------------------------------
// Corrections and withdrawals of environmental claims (migration 050)
//
// Before this migration a claim was immutable with no way back: the table had no supersede column and the
// runtime role holds no UPDATE or DELETE, so a wrong figure or a typo stayed, and an administrator writing to
// the database by hand was the only remedy. Owner decision of 2026-12-21, taken with the trade-off stated:
// the record of a statement made on a market keeps its evidentiary value if the earlier statement remains
// readable and marked as replaced or withdrawn, so corrections and withdrawals are new rows and nothing is
// ever deleted.
//
// Correction and withdrawal are separate on purpose. A correction says what is claimed instead; a withdrawal
// says nothing is claimed. Collapsing them would need a claim with no text, and `claim_text` is NOT NULL with
// a minimum length because a claim with no text is not a claim.

test('a claim is corrected by a new claim naming it, and the correction is what the assessment counts', async () => {
  const original = await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body: {
    claimText: 'Made of 40% recycled plastic', characteristic: 'recycled content', scope: 'packaging_unit',
    declaredBeyondMinimum: true, minimumRequirementReference: 'Article 7', criterionOrMethodReference: 'EN 15343',
  } });
  assert.equal(original.status, 201);
  assert.equal(original.body.supersedesId, null, 'an original claim supersedes nothing');
  assert.equal(original.body.superseded, false);

  const corrected = await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body: {
    claimText: 'Made of 30% recycled plastic', characteristic: 'recycled content', scope: 'packaging_unit',
    declaredBeyondMinimum: true, minimumRequirementReference: 'Article 7', criterionOrMethodReference: 'EN 15343',
    supersedesId: original.body.id,
  } });
  assert.equal(corrected.status, 201);
  assert.equal(corrected.body.supersedesId, original.body.id);

  // The original is kept and reads as replaced. Nothing was deleted, which is the whole basis on which the
  // table was allowed to become correctable.
  const all = await call('/v2/packaging/PKG-A/environmental-claims');
  const originalNow = all.body.items.find((item) => item.id === original.body.id);
  assert.ok(originalNow, 'the superseded claim is still readable');
  assert.equal(originalNow.superseded, true);
  assert.equal(originalNow.claimText, 'Made of 40% recycled plastic', 'the words of the original are unchanged');

  // And the current reading holds the correction and not the claim it replaced. This is the assertion that
  // matters for the operator: the Article 14 rules count claims, so a correction counted alongside its
  // predecessor would read as two findings where the operator made one statement.
  const current = await call('/v2/packaging/PKG-A/environmental-claims?current=true');
  const currentIds = current.body.items.map((item) => item.id);
  assert.ok(currentIds.includes(corrected.body.id), 'the correction stands');
  assert.ok(!currentIds.includes(original.body.id), 'the claim it replaced does not');

  // NEGATIVE: a claim is corrected once. Two corrections of the same claim would both read as current and the
  // operator would be counted as making two statements where it withdrew one and made another.
  const twice = await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body: {
    claimText: 'Made of 20% recycled plastic', supersedesId: original.body.id,
  } });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'SUBSTANCE_ALREADY_SUPERSEDED');

  // NEGATIVE: the claim corrected must belong to this packaging, and must exist at all.
  const foreign = await call('/v2/packaging/PKG-B/environmental-claims', { method: 'POST', body: {
    claimText: 'x', supersedesId: corrected.body.id,
  } });
  assert.equal(foreign.body.error.code, 'SUBSTANCE_SUPERSEDES_MISMATCH', 'a claim of another packaging was accepted');
  const absent = await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body: {
    claimText: 'x', supersedesId: randomUUID(),
  } });
  assert.equal(absent.body.error.code, 'SUBSTANCE_SUPERSEDES_MISMATCH');

  // POSITIVE TWIN: correcting the correction is allowed, which is what makes the chain usable rather than a
  // single second chance.
  const again = await call('/v2/packaging/PKG-A/environmental-claims', { method: 'POST', body: {
    claimText: 'Made of 35% recycled plastic', supersedesId: corrected.body.id,
  } });
  assert.equal(again.status, 201);
});

test('a claim is withdrawn without being deleted, and a withdrawal is not a correction', async () => {
  const claim = await call('/v2/packaging/PKG-B/environmental-claims', { method: 'POST', body: {
    claimText: 'Compostable in a home composter', scope: 'packaging_unit',
  } });
  assert.equal(claim.status, 201);

  // NEGATIVE: a withdrawal states why. A withdrawal with no reason tells a later reader that somebody changed
  // their mind and nothing else, and this record is written to be read years afterwards.
  const noReason = await call(`/v2/packaging/PKG-B/environmental-claims/${claim.body.id}/withdrawal`, { method: 'POST', body: {} });
  assert.equal(noReason.status, 422);
  assert.equal(noReason.body.error.code, 'SUBSTANCE_FIELD_REQUIRED');

  const withdrawn = await call(`/v2/packaging/PKG-B/environmental-claims/${claim.body.id}/withdrawal`, { method: 'POST', body: {
    reason: 'The home-composting test was performed on a different material.',
  } });
  assert.equal(withdrawn.status, 201);
  assert.equal(withdrawn.body.withdrawn, true);
  assert.equal(withdrawn.body.claimText, 'Compostable in a home composter', 'the withdrawn claim keeps its words');
  assert.ok(withdrawn.body.withdrawnAt, 'the time of the withdrawal is recorded');
  assert.match(withdrawn.body.withdrawalReason, /different material/u);

  // Kept, and absent from the current reading.
  const all = await call('/v2/packaging/PKG-B/environmental-claims');
  assert.ok(all.body.items.some((item) => item.id === claim.body.id), 'the withdrawn claim is still readable');
  const current = await call('/v2/packaging/PKG-B/environmental-claims?current=true');
  assert.ok(!current.body.items.some((item) => item.id === claim.body.id), 'a withdrawn claim does not stand');

  // NEGATIVE: withdrawn once, and a withdrawn claim is not corrected afterwards — correcting something the
  // operator no longer claims would put a statement back on the market by the back door.
  const twice = await call(`/v2/packaging/PKG-B/environmental-claims/${claim.body.id}/withdrawal`, { method: 'POST', body: { reason: 'again' } });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'SUBSTANCE_CLAIM_WITHDRAWN');
  const correctWithdrawn = await call('/v2/packaging/PKG-B/environmental-claims', { method: 'POST', body: {
    claimText: 'Compostable in an industrial composter', supersedesId: claim.body.id,
  } });
  assert.equal(correctWithdrawn.body.error.code, 'SUBSTANCE_CLAIM_WITHDRAWN');

  // POSITIVE TWIN: recording a fresh claim after a withdrawal is the supported path and works.
  const fresh = await call('/v2/packaging/PKG-B/environmental-claims', { method: 'POST', body: {
    claimText: 'Compostable in an industrial composter', scope: 'packaging_unit',
  } });
  assert.equal(fresh.status, 201);

  // NEGATIVE: another tenant cannot withdraw, and the refusal is an ordinary not-found rather than a
  // permission error, so the existence of the claim is not disclosed.
  assert.equal((await call(`/v2/packaging/PKG-B/environmental-claims/${fresh.body.id}/withdrawal`, {
    method: 'POST', token: other.token, body: { reason: 'x' },
  })).status, 404);
  assert.equal((await call(`/v2/packaging/PKG-B/environmental-claims/${fresh.body.id}/withdrawal`, {
    method: 'POST', as: 'read_only_auditor', body: { reason: 'x' },
  })).status, 404);
  // And a malformed claim identifier refuses the same way a missing one does.
  assert.equal((await call('/v2/packaging/PKG-B/environmental-claims/not-a-uuid/withdrawal', { method: 'POST', body: { reason: 'x' } })).status, 404);
});

test('the runtime role cannot alter or remove a claim or a withdrawal, whatever the route does', async () => {
  // The routes are one layer. This is the other: a correction mechanism is worth nothing if the role that
  // serves requests can still rewrite the row it is meant to supersede.
  await withTenantTransaction(pool, { tenantId, actorId: identities.tenant_admin.id }, async (client) => {
    for (const statement of [
      "UPDATE packaging_environmental_claims SET claim_text = 'rewritten'",
      'DELETE FROM packaging_environmental_claims',
      "UPDATE packaging_environmental_claim_withdrawals SET reason = 'rewritten'",
      'DELETE FROM packaging_environmental_claim_withdrawals',
    ]) {
      // One savepoint per probe. The first refusal aborts the transaction, so without this every later
      // statement fails with 25P02 (`current transaction is aborted`) instead of 42501, and a test that only
      // asked "did it throw" would report a refused statement as a permitted one. This version distinguishes
      // the two codes, because only 42501 says the privilege is the reason.
      await client.query('SAVEPOINT probe');
      let code = null;
      try {
        await client.query(statement);
      } catch (error) {
        code = error.code;
      }
      await client.query('ROLLBACK TO SAVEPOINT probe');
      assert.notEqual(code, null, `the runtime role was permitted: ${statement}`);
      assert.equal(code, '42501', `${statement} was refused for the wrong reason (${code}); only 42501 is a privilege refusal`);
    }
    // POSITIVE CONTROL: the same role reads and inserts, so the refusals above are about the privilege and
    // not about the connection, the tenant setting or a typo in the statements.
    const read = await client.query('SELECT count(*)::int AS n FROM packaging_environmental_claims');
    assert.ok(read.rows[0].n > 0, 'the control read nothing, so the refusals prove nothing');
  });
});

test('correcting or withdrawing a claim makes the review stale, so Article 14 answers UNKNOWN again', () => {
  // Measured on the computation rather than through the API, because what matters is the rule the engine
  // applies. A review attests to what was claimed when it was made; restating a claim or dropping it changes
  // what was claimed, so the attestation no longer describes the packaging.
  const reviewed = new Date('2026-12-01T10:00:00Z');
  const before = { createdAt: new Date('2026-11-01T10:00:00Z'), scope: 'packaging_unit', declaredBeyondMinimum: true, minimumRequirementReference: 'Article 7', criterionOrMethodReference: 'EN 15343' };

  const settled = computeEnvironmentalClaims({ claims: [before], reviews: [{ reviewedAt: reviewed }], changes: [] });
  assert.equal(settled.reviewed, true, 'the control: an unchanged register reads as reviewed');
  assert.equal(settled.notBeyondMinimumCount, 0);

  // A correction is a claim created after the review, which the existing staleness test already catches.
  const corrected = computeEnvironmentalClaims({
    claims: [{ ...before, createdAt: new Date('2026-12-05T10:00:00Z') }],
    reviews: [{ reviewedAt: reviewed }],
    changes: [],
  });
  assert.equal(corrected.reviewed, null);
  assert.equal(corrected.status, 'REVIEW_STALE');

  // A withdrawal is the case that needed the second input. The withdrawn claim is not current, so its
  // timestamp appears nowhere in `claims`; a packaging whose only claim was withdrawn would otherwise go on
  // reporting the review that examined a claim it no longer makes.
  const afterWithdrawal = computeEnvironmentalClaims({
    claims: [],
    reviews: [{ reviewedAt: reviewed }],
    changes: [{ changedAt: new Date('2026-12-05T10:00:00Z') }],
  });
  assert.equal(afterWithdrawal.reviewed, null, 'a withdrawal after the review left the review standing');
  assert.equal(afterWithdrawal.status, 'REVIEW_STALE');

  // And a withdrawal that happened before the review does not make it stale: the reviewer saw the register
  // as it now stands. Without this the rule would never return to a settled answer.
  const withdrawalBefore = computeEnvironmentalClaims({
    claims: [],
    reviews: [{ reviewedAt: reviewed }],
    changes: [{ changedAt: new Date('2026-11-05T10:00:00Z') }],
  });
  assert.equal(withdrawalBefore.reviewed, true);
  assert.equal(withdrawalBefore.notBeyondMinimumCount, 0);
});

test('the correction and withdrawal error codes read in three languages and claim nothing about compliance', () => {
  for (const code of ['SUBSTANCE_CLAIM_NOT_FOUND', 'SUBSTANCE_CLAIM_WITHDRAWN', 'SUBSTANCE_WITHDRAWAL_NEEDS_REASON']) {
    const texts = ['en', 'pl', 'de'].map((locale) => errorMessage(locale, code));
    for (const [index, text] of texts.entries()) {
      assert.equal(typeof text, 'string', `${code} has no text for ${['en', 'pl', 'de'][index]}`);
      assert.ok(text.length > 0);
      assert.doesNotMatch(text, /conform|compliant|zgodn|konform/iu, `${code} states something about compliance`);
    }
    assert.equal(new Set(texts).size, 3, `${code} is not translated: at least two locales share one text`);
  }
});
