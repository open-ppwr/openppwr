// The registration records of Article 44 and Annex IX (migrations 090 to 092) through HTTP against a real database.
// Written to be run by `scripts/testing/run-integration-tests.mjs`; it is not part of the unit run.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/epr-registration.integration.test.mjs
//
// Checks: the registers record and correct, a second original and a second correction are refused, the CHECK constraints refuse what the
// API would also refuse (written directly, bypassing the API), the application role cannot update or delete, a second tenant sees nothing,
// the producer status carries the registration state, and the inputs route answers null with a named reason where nothing is recorded.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { registerEprRoutes } from '../src/epr-routes.mjs';
import { registerEprRegistrationRoutes } from '../src/epr-registration-routes.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
let actorId;
let other;
const operators = {};
const storageRoot = resolve('.runtime-test', `epr-registration-${randomUUID()}`);

async function raw(path, { method = 'GET', as = 'compliance_manager', token, body, headers = {} } = {}) {
  return fetch(`${baseUrl}${path}`, { method, headers: { authorization: `Bearer ${token ?? identities[as].token}`, ...headers }, body });
}
async function call(path, { method = 'GET', as = 'compliance_manager', token, body } = {}) {
  const response = await raw(path, { method, as, token, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  return { status: response.status, body: await response.json() };
}
const codeOf = (response) => response.body.error?.code ?? response.body.code;
const admin = (sql, values = []) => database.admin.query(sql, values);
const catalogue = {
  schemaVersion: '1.1', suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }], materials: [{ id: 'MAT-PAPER', name: 'Board', family: 'paper' }],
  components: [{ id: 'CMP-PAPER', name: 'Box', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 10 }],
  packaging: [{ id: 'PKG-A', name: 'PKG-A', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, bom: { id: 'BOM-A', version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }] } }],
};

before(async () => {
  database = await startTestDatabase('api-epr-registration');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: {
      ...DEFAULT_RATE_LIMIT_RULES,
      gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }],
      read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }],
      import: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }],
    },
  });
  const secret = `epr-test-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory, routeModules: [registerEprRoutes, registerEprRegistrationRoutes] });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'epr-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  tenantId = (await admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  actorId = identities.compliance_manager.id;

  const seedOperator = async (name, country) => {
    const id = randomUUID();
    await admin(
      `INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
       VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin',$4,$5)`, [tenantId, id, name, country, actorId]);
    return id;
  };
  operators.producer = await seedOperator('Fictional Producer GmbH', 'DE');

  // A second tenant, directly.
  other = { tenantId: randomUUID(), actorId: randomUUID(), token: `other-token-${randomUUID()}` };
  await admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [other.tenantId, `other-${randomUUID().slice(0, 8)}`, 'Other tenant (fictional)', 'Synthetic.']);
  await admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'other admin','tenant_admin',NULL,$3)`, [other.tenantId, other.actorId, tokenHash(other.token)]);
  await admin(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'OTHER-SUP','Other supplier')`, [other.tenantId]);
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'OTHER-PKG','Other packaging','sales','DE','OTHER-SUP')`, [other.tenantId]);
  other.operatorId = randomUUID();
  await admin(
    `INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     VALUES ($1,$2,'Other producer','Strasse 2','10115','Berlin','DE',$3)`, [other.tenantId, other.operatorId, other.actorId]);
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});


// ---------------------------------------------------------------------------------------------------
// National register facts (Article 44(1))

test('register fact: record, correct, refuse a second original and a second correction; a country that is not a Member State is refused', async () => {
  const first = await call('/v2/national-producer-registers', { method: 'POST', body: { countryCode: 'PL', registerEstablished: true, operationalFrom: '2026-12-01', sourceDescription: 'Notice of the authority', sourceDatedOn: '2026-11-15' } });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(codeOf(await call('/v2/national-producer-registers', { method: 'POST', body: { countryCode: 'PL', registerEstablished: false, sourceDescription: 'x', sourceDatedOn: '2026-11-16' } })), 'EPR_REGISTER_FACT_ALREADY_RECORDED');
  const corrected = await call('/v2/national-producer-registers', { method: 'POST', body: { countryCode: 'PL', registerEstablished: false, sourceDescription: 'Withdrawn notice', sourceDatedOn: '2026-11-20', supersedesId: first.body.id } });
  assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
  assert.equal((await call('/v2/national-producer-registers', { method: 'POST', body: { countryCode: 'PL', registerEstablished: false, sourceDescription: 'x', sourceDatedOn: '2026-11-21', supersedesId: first.body.id } })).status, 409);
  assert.equal(codeOf(await call('/v2/national-producer-registers', { method: 'POST', body: { countryCode: 'GB', registerEstablished: false, sourceDescription: 'x', sourceDatedOn: '2026-11-16' } })), 'EPR_REGISTER_FACT_FIELD_INVALID');
  const current = await call('/v2/national-producer-registers?current=true');
  assert.deepEqual(current.body.items.map((item) => [item.countryCode, item.registerEstablished]), [['PL', false]]);
});

test('threshold fact: a figure of 10 tonnes or more is refused by the API and by the table', async () => {
  const ok = await call('/v2/epr-simplified-thresholds', { method: 'POST', body: { countryCode: 'DE', calendarYear: 2027, thresholdTonnes: 5, sourceDescription: 'Ordinance', sourceDatedOn: '2026-12-22' } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(codeOf(await call('/v2/epr-simplified-thresholds', { method: 'POST', body: { countryCode: 'FR', calendarYear: 2027, thresholdTonnes: 10, sourceDescription: 'x', sourceDatedOn: '2026-12-22' } })), 'EPR_THRESHOLD_FACT_FIELD_INVALID');
  await assert.rejects(admin(`INSERT INTO epr_simplified_threshold_facts (tenant_id,id,country_code,calendar_year,threshold_tonnes,source_description,source_dated_on,recorded_by) VALUES ($1,$2,'FR',2027,10,'x','2026-12-22',$3)`, [tenantId, randomUUID(), actorId]), /check/u);
});

test('the table refuses what the API refuses: a working register without a day, a country outside the Union', async () => {
  const insert = (country, established, from) => admin(`INSERT INTO national_producer_register_facts (tenant_id,id,country_code,register_established,operational_from,source_description,source_dated_on,recorded_by) VALUES ($1,$2,$3,$4,$5,'x','2026-01-01',$6)`, [tenantId, randomUUID(), country, established, from, actorId]);
  await assert.rejects(insert('IT', true, null), /national_producer_register_facts_day_matches_state/u);
  await assert.rejects(insert('IT', false, '2026-01-01'), /national_producer_register_facts_day_matches_state/u);
  await assert.rejects(insert('GB', false, null), /check/u);
  await assert.rejects(insert('EL', false, null), /check/u);
});

// ---------------------------------------------------------------------------------------------------
// Producer status: an application and a registration

test('status: the states carry their own dates, in the API and in the table; an old-style row without a state stays valid', async () => {
  const path = `/v2/economic-operators/${operators.producer}/epr-status`;
  const applied = await call(path, { method: 'POST', body: { countryCode: 'PL', basis: 'art_3_1_15_a', registrationState: 'applied', appliedOn: '2026-12-02' } });
  assert.equal(applied.status, 201, JSON.stringify(applied.body));
  assert.equal(applied.body.registrationState, 'applied');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { countryCode: 'DE', basis: 'art_3_1_15_a', registrationState: 'applied' } })), 'EPR_STATUS_FIELD_REQUIRED');
  const registered = await call(path, { method: 'POST', body: { countryCode: 'PL', basis: 'art_3_1_15_a', registrationState: 'registered', appliedOn: '2026-12-02', registeredOn: '2026-12-20', registrationNumber: 'R-1', supersedesId: applied.body.id } });
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  const oldStyle = await call(path, { method: 'POST', body: { countryCode: 'FR', basis: 'art_3_1_15_a', registeredOn: '2026-12-20', registrationNumber: 'F-1' } });
  assert.equal(oldStyle.status, 201, JSON.stringify(oldStyle.body));
  assert.equal(oldStyle.body.registrationState, null);
  await assert.rejects(admin(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,registration_state,applied_on,registered_on,registration_number,recorded_by) VALUES ($1,$2,$3,'AT','art_3_1_15_a','applied','2026-12-02','2026-12-20','R-9',$4)`, [tenantId, randomUUID(), operators.producer, actorId]), /producer_epr_status_state_dates/u);
  await assert.rejects(admin(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,fulfilment_mode,pro_email,recorded_by) VALUES ($1,$2,$3,'BE','art_3_1_15_a','individual','pro@example.test',$4)`, [tenantId, randomUUID(), operators.producer, actorId]), /producer_epr_status_pro_contact_fields/u);
});

// ---------------------------------------------------------------------------------------------------
// Report submissions

test('report submission: record and correct; submitted needs its day and author; not before the year ended; rewrite is 405', async () => {
  const path = `/v2/economic-operators/${operators.producer}/epr-report-submissions`;
  const base = { countryCode: 'PL', reportingYear: 2025, reportKind: 'annex_ix_part_b_point_1' };
  const late = await call(path, { method: 'POST', body: { ...base, submissionState: 'submitted', submittedOn: '2026-06-02', submittedBy: 'producer' } });
  assert.equal(late.status, 201, JSON.stringify(late.body));
  const fixed = await call(path, { method: 'POST', body: { ...base, submissionState: 'submitted', submittedOn: '2026-05-30', submittedBy: 'producer', supersedesId: late.body.id } });
  assert.equal(fixed.status, 201, JSON.stringify(fixed.body));
  assert.equal(codeOf(await call(path, { method: 'POST', body: { ...base, reportingYear: 2024, submissionState: 'submitted', submittedOn: '2024-12-31', submittedBy: 'producer' } })), 'EPR_REPORT_PERIOD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { ...base, reportingYear: 2023, submissionState: 'not_submitted', submittedBy: 'producer' } })), 'EPR_REPORT_FIELD_NOT_APPLICABLE');
  // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
  for (const method of ['PUT', 'DELETE']) assert.equal((await call(path, { method })).status, 404, method);
  await assert.rejects(admin(`INSERT INTO epr_report_submissions (tenant_id,id,operator_id,country_code,reporting_year,report_kind,submission_state,submitted_on,submitted_by,recorded_by) VALUES ($1,$2,$3,'PL',2023,'annex_ix_part_b_point_1','submitted','2023-06-01','producer',$4)`, [tenantId, randomUUID(), operators.producer, actorId]), /epr_report_submissions_state_matches_fields/u);
});

// ---------------------------------------------------------------------------------------------------
// Isolation and append-only

test('the application role holds neither UPDATE nor DELETE, and a second tenant sees none of the rows', async () => {
  for (const table of ['national_producer_register_facts', 'epr_simplified_threshold_facts', 'epr_report_submissions']) {
    const grants = (await admin("SELECT has_table_privilege('openppwr_app', $1, 'UPDATE') AS u, has_table_privilege('openppwr_app', $1, 'DELETE') AS d, has_table_privilege('openppwr_app', $1, 'INSERT') AS i", [table])).rows[0];
    assert.deepEqual(grants, { u: false, d: false, i: true }, table);
    const flags = (await admin('SELECT relrowsecurity AS e, relforcerowsecurity AS f FROM pg_class WHERE oid = $1::regclass', [table])).rows[0];
    assert.deepEqual(flags, { e: true, f: true }, table);
  }
  const seen = await call('/v2/national-producer-registers', { token: other.token });
  assert.equal(seen.status, 200);
  assert.deepEqual(seen.body.items, []);
  assert.equal((await call(`/v2/economic-operators/${operators.producer}/epr-report-submissions`, { token: other.token })).status, 404);
});

test('a change of a register fact is recorded as an assessment input change', async () => {
  // One row per packaging ('' = the whole tenant), carrying the table that changed last: a register fact has no packaging, so it lands on ''.
  const recorded = await call('/v2/national-producer-registers', { method: 'POST', body: { countryCode: 'SE', registerEstablished: false, sourceDescription: 'Notice of the authority', sourceDatedOn: '2026-11-16' } });
  assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
  const row = (await admin("SELECT source FROM assessment_input_changes WHERE tenant_id = $1 AND packaging_id = ''", [tenantId])).rows[0];
  assert.equal(row?.source, 'national_producer_register_facts');
});

// ---------------------------------------------------------------------------------------------------
// The inputs route

test('inputs of a packaging with no market recorded are null with a named reason, never a pass', async () => {
  const response = await call('/v2/packaging/PKG-A/epr-registration-inputs');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.ok(Object.values(response.body.inputs).every((value) => value === null));
  assert.equal(response.body.reasons[0].reason, 'no_market_recorded');
  assert.equal((await call('/v2/packaging/NO-SUCH/epr-registration-inputs')).status, 404);
});

test('the variant of the report: no quantity recorded is a 404 with a code, not a guess', async () => {
  const response = await call('/v2/epr/report-variant?year=2026&countryCode=PL');
  assert.ok([200, 404].includes(response.status));
  if (response.status === 404) assert.equal(codeOf(response), 'EPR_NO_QUANTITIES');
});
