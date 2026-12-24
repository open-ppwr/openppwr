// Review R1b points 3 to 5: Articles 15(12), 18(7), 22(1)(b), 47(1) and 47(4) end to end on a real database. Each rule has a PASS, a FAIL
// and an UNKNOWN case and a case where the duty does not arise (NOT_APPLICABLE); the registers behind them are exercised through the
// API and the retention period of Article 18(7) is enforced by the database itself.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/obligation-records.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { runAssessments } from '../src/assessment-service.mjs';
import { ROUTE_MODULES } from '../src/route-modules.mjs';
import { requiredPoints } from '../../../packages/packaging-master/src/reuse-systems.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database; let pool; let server; let baseUrl; let identity; let tenantId; let results;
const storageRoot = resolve('.runtime-test', `obligations-${randomUUID()}`);
const recordedBy = randomUUID();
const sql = (text, params = []) => database.admin.query(text, params);
let tokensByRole;
const tokens = async () => tokensByRole;
const row = (id, over = {}) => ({
  id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, reusable: false,
  bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }] }, ...over,
});
const IDS = [
  'A12-PASS', 'A12-FAIL', 'A12-UNK', 'A12-NONMICRO', 'A12-NONEU', 'A12-NONE', 'A12-NOMANUF',
  'A18-PASS', 'A18-FAIL', 'A18-UNK', 'A18-NONE',
  'A22-PASS', 'A22-FAIL', 'A22-UNK', 'A22-NONE', 'A22-DENY-NOTRANSFER', 'A22-DENY-OTHER',
  'A47-PASS', 'A47-FAIL', 'A47-UNK', 'A47-ORG', 'A47-NONE', 'A47-MIX-NOMODE', 'A47-MIX-NOPRODUCER',
  'C47-PASS', 'C47-FAIL', 'C47-PENDING', 'C47-NONE',
];
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }, { id: 'SUP-2', name: 'Fictional supplier two' }],
  materials: [{ id: 'MAT-PAPER', name: 'Fictional board', family: 'paper', isPlastic: false }],
  components: [{ id: 'CMP-PAPER', name: 'Board body', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 100 }, { id: 'CMP-PAPER-S2', name: 'Board body, second supplier', materialId: 'MAT-PAPER', supplierId: 'SUP-2', massG: 100 }],
  packaging: IDS.map((id) => row(id)),
};

before(async () => {
  database = await startTestDatabase('api-obligations');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const secret = `bootstrap-${randomUUID()}-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, routeModules: ROUTE_MODULES });
  await new Promise((done) => { server = app.listen(0, '127.0.0.1', done); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const body = await created.json();
  assert.equal(created.status, 201, JSON.stringify(body));
  tenantId = body.tenantId;
  tokensByRole = Object.fromEntries(Object.entries(body.identities).map(([role, value]) => [role, value.token]));
  identity = { tenantId, actorId: body.identities.compliance_manager.id, credentialHash: tokenHash(body.identities.compliance_manager.token) };
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, { method: 'POST', headers: { authorization: `Bearer ${body.identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'obligations-catalogue' }, body: JSON.stringify(catalogueV2(catalogue)) });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  const k1 = JSON.parse(await readFile(fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url)), 'utf8'));
  const loaded = await fetch(`${baseUrl}/v2/rule-packages`, { method: 'POST', headers: { authorization: `Bearer ${body.identities.tenant_admin.token}`, 'content-type': 'application/json' }, body: JSON.stringify(k1) });
  assert.equal(loaded.status, 201, JSON.stringify(await loaded.json()));
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((done) => server?.close(done));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const R = {
  A1512: 'PPWR-ART15-12-SUPPLIER-DEEMED-MANUFACTURER', A187: 'PPWR-ART18-7-IMPORTER-RETENTION-RECORDED', A221B: 'PPWR-ART22-1B-RECIPIENTS-COMPLETE',
  A471: 'PPWR-EPR-A47-1-AUTHORISATION-APPLIED-FOR', A474: 'PPWR-EPR-A47-4-AUTHORISATION-CHANGES-NOTIFIED',
};
const ops = {};
const operator = async (key, country, roles = []) => {
  const id = randomUUID(); ops[key] = id;
  await sql(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,postal_code,city,country_code,created_by) VALUES ($1,$2,$3,'Street 1','10115','Berlin',$4,$5)`, [tenantId, id, `Fictional ${key}`, country, recordedBy]);
  for (const role of roles) await sql('INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,$3,$4)', [tenantId, id, role, recordedBy]);
  return id;
};
const link = (packagingId, key, role) => sql(
  `INSERT INTO packaging_operators (tenant_id,id,packaging_id,operator_id,role,valid_from,created_by) VALUES ($1,gen_random_uuid(),$2,$3,$4,DATE '2030-01-01',$5)`,
  [tenantId, packagingId, ops[key], role, recordedBy],
);
const micro = (key, value) => sql(
  `INSERT INTO operator_micro_enterprise_statements (tenant_id,id,operator_id,is_micro_enterprise,valid_from,valid_to,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,DATE '2030-01-01',DATE '2030-12-31',$4)`,
  [tenantId, ops[key], value, recordedBy],
);
const arrangement = (packagingId, brand, supplier) => sql(
  `INSERT INTO packaging_own_name_arrangements (tenant_id,id,packaging_id,brand_owner_operator_id,supplier_operator_id,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4,DATE '2030-02-01',$5)`,
  [tenantId, packagingId, ops[brand], ops[supplier], recordedBy],
);
const retention = (packagingId, { copy, access, keptUntil = '2036-01-01' }) => sql(
  `INSERT INTO importer_retention_records (tenant_id,id,packaging_id,importer_operator_id,reusability,placed_on_market_on,declaration_copy_held,documentation_access_ensured,kept_until,stated_on,recorded_by)
   VALUES ($1,gen_random_uuid(),$2,$3,'single_use',DATE '2030-03-01',$4,$5,$6,DATE '2030-04-01',$7)`,
  [tenantId, packagingId, ops.IMPORTER, copy, access, keptUntil, recordedBy],
);
const transfer = (packagingId) => sql(
  `INSERT INTO packaging_chain_of_custody (tenant_id,id,packaging_id,from_operator_id,to_operator_id,transferred_on,created_by) VALUES ($1,gen_random_uuid(),$2,$3,$4,DATE '2030-03-01',$5)`,
  [tenantId, packagingId, ops.SENDER, ops.RECEIVER, recordedBy],
);
const completeness = (packagingId, value, key = 'SENDER') => sql(
  `INSERT INTO chain_recipient_completeness_statements (tenant_id,id,packaging_id,operator_id,recipients_complete,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4,DATE '2030-04-01',$5)`,
  [tenantId, packagingId, ops[key], value, recordedBy],
);
// A packaging made available in France by a producer that fulfils individually (or through an organisation).
async function eprPackaging(packagingId, producerKey, mode) {
  const marketId = randomUUID();
  await sql(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,recorded_by) VALUES ($1,$2,$3,'FR','first_market',$4)`, [tenantId, marketId, packagingId, recordedBy]);
  await sql(`INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,registration_reference,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'FR',$4,'FR-REG-1',$5)`, [tenantId, packagingId, marketId, ops[producerKey], recordedBy]);
  if (mode) {
    await sql(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,fulfilment_mode,pro_name,pro_agreement_valid_from,recorded_by) SELECT $1,gen_random_uuid(),$2,'FR','art_3_1_15_a',$3,$4,$5,$6
                WHERE NOT EXISTS (SELECT 1 FROM producer_epr_status WHERE tenant_id=$1 AND operator_id=$2 AND country_code='FR')`,
      [tenantId, ops[producerKey], mode, mode === 'individual' ? null : 'Fictional PRO', mode === 'individual' ? null : '2030-01-01', recordedBy]);
  }
}
// A second Member State (Germany) on the market of a packaging: with a producer that has no mode of fulfilment recorded, or with no producer linked.
async function secondMarket(packagingId, producerKey) {
  const marketId = randomUUID();
  await sql(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,recorded_by) VALUES ($1,$2,$3,'DE','subsequent_market',$4)`, [tenantId, marketId, packagingId, recordedBy]);
  if (producerKey) await sql(`INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,registration_reference,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'DE',$4,'DE-REG-1',$5)`, [tenantId, packagingId, marketId, ops[producerKey], recordedBy]);
}
const authorisation = (producerKey, status) => sql(
  `INSERT INTO epr_authorisations (tenant_id,id,operator_id,country_code,authorisation_status,applied_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR',$3,$4,$5)`,
  [tenantId, ops[producerKey], status, status === 'applied' ? '2030-02-01' : null, recordedBy],
);
const change = (producerKey, state) => sql(
  `INSERT INTO epr_authorisation_change_notifications (tenant_id,id,operator_id,country_code,change_kind,changed_on,notification_state,notified_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR','authorisation_terms',DATE '2030-05-01',$3,$4,$5)`,
  [tenantId, ops[producerKey], state, state === 'notified' ? '2030-05-03' : null, recordedBy],
);

async function build() {
  if (results) return;
  await operator('BRAND', 'DE'); await operator('BRAND-UNKNOWN', 'DE'); await operator('BRAND-BIG', 'DE');
  await operator('SUPPLIER-EU', 'DE', ['manufacturer']); await operator('SUPPLIER-NON-EU', 'CN', ['manufacturer']); await operator('BRAND-MANUFACTURER', 'DE', ['manufacturer']);
  await micro('BRAND', true); await micro('BRAND-BIG', false);
  // Article 15(12)
  await arrangement('A12-PASS', 'BRAND', 'SUPPLIER-EU'); await link('A12-PASS', 'SUPPLIER-EU', 'manufacturer');
  await arrangement('A12-FAIL', 'BRAND', 'SUPPLIER-EU'); await link('A12-FAIL', 'BRAND-MANUFACTURER', 'manufacturer');
  await arrangement('A12-UNK', 'BRAND-UNKNOWN', 'SUPPLIER-EU');
  await arrangement('A12-NONMICRO', 'BRAND-BIG', 'SUPPLIER-EU');
  await arrangement('A12-NONEU', 'BRAND', 'SUPPLIER-NON-EU');
  await arrangement('A12-NOMANUF', 'BRAND', 'SUPPLIER-EU'); // review R1c B4: no manufacturer recorded on the packaging
  // Article 18(7)
  await operator('IMPORTER', 'DE', ['importer']);
  for (const id of ['A18-PASS', 'A18-FAIL', 'A18-UNK']) await link(id, 'IMPORTER', 'importer');
  await retention('A18-PASS', { copy: true, access: true });
  await retention('A18-FAIL', { copy: false, access: true });
  // Article 22(1)(b)
  await operator('SENDER', 'DE'); await operator('RECEIVER', 'DE');
  for (const id of ['A22-PASS', 'A22-FAIL', 'A22-UNK']) await transfer(id);
  await completeness('A22-PASS', true); await completeness('A22-FAIL', false);
  // review R1c B2: a recorded "not complete" of an operator that holds no transfer, whether or not another operator supplied onward
  await completeness('A22-DENY-NOTRANSFER', false);
  await transfer('A22-DENY-OTHER'); await completeness('A22-DENY-OTHER', true); await completeness('A22-DENY-OTHER', false, 'RECEIVER');
  // Article 47
  for (const key of ['PROD-APPLIED', 'PROD-NOT-APPLIED', 'PROD-SILENT', 'PROD-ORG', 'PROD-C-PASS', 'PROD-C-FAIL', 'PROD-C-PENDING', 'PROD-MIX']) await operator(key, 'FR');
  await eprPackaging('A47-PASS', 'PROD-APPLIED', 'individual'); await authorisation('PROD-APPLIED', 'applied');
  await eprPackaging('A47-FAIL', 'PROD-NOT-APPLIED', 'individual'); await authorisation('PROD-NOT-APPLIED', 'not_applied');
  await eprPackaging('A47-UNK', 'PROD-SILENT', 'individual');
  await eprPackaging('A47-ORG', 'PROD-ORG', 'producer_responsibility_organisation');
  await eprPackaging('C47-PASS', 'PROD-C-PASS', 'individual'); await authorisation('PROD-C-PASS', 'applied'); await change('PROD-C-PASS', 'notified');
  await eprPackaging('C47-FAIL', 'PROD-C-FAIL', 'individual'); await authorisation('PROD-C-FAIL', 'applied'); await change('PROD-C-FAIL', 'not_made');
  await eprPackaging('C47-PENDING', 'PROD-C-PENDING', 'individual'); await authorisation('PROD-C-PENDING', 'applied'); await change('PROD-C-PENDING', 'pending');
  // review R1c B3: France in order, a second Member State not determined
  await operator('PROD-DE-NOMODE', 'DE');
  await eprPackaging('A47-MIX-NOMODE', 'PROD-MIX', 'individual'); await authorisation('PROD-MIX', 'applied'); await secondMarket('A47-MIX-NOMODE', 'PROD-DE-NOMODE');
  await eprPackaging('A47-MIX-NOPRODUCER', 'PROD-MIX', 'individual'); await secondMarket('A47-MIX-NOPRODUCER', null);
  const out = await runAssessments(pool, identity, { packagingIds: IDS, at: new Date('2030-06-01T12:00:00.000Z') });
  results = new Map(out.results.map((item) => [`${item.packagingId}|${item.ruleId}`, item]));
}
const outcome = (packagingId, ruleId) => {
  const found = results.get(`${packagingId}|${ruleId}`);
  assert.ok(found, `no result for ${packagingId} under ${ruleId}`);
  return found.outcome;
};
const expectAll = (ruleId, table) => { for (const [id, expected] of Object.entries(table)) assert.equal(outcome(id, ruleId), expected, `${ruleId} ${id}: ${JSON.stringify(results.get(`${id}|${ruleId}`)).slice(0, 700)}`); };

test('Article 15(12): the supplier of a micro-enterprise brand owner in the Union must hold the manufacturer role', async () => {
  await build();
  expectAll(R.A1512, { 'A12-PASS': 'PASS', 'A12-FAIL': 'FAIL', 'A12-UNK': 'UNKNOWN', 'A12-NONMICRO': 'NOT_APPLICABLE', 'A12-NONEU': 'NOT_APPLICABLE', 'A12-NONE': 'NOT_APPLICABLE', 'A12-NOMANUF': 'UNKNOWN' });
});

test('Article 18(7): importer retention - a recorded yes passes, a recorded no fails, no record is UNKNOWN, no importer is not applicable', async () => {
  await build();
  expectAll(R.A187, { 'A18-PASS': 'PASS', 'A18-FAIL': 'FAIL', 'A18-UNK': 'UNKNOWN', 'A18-NONE': 'NOT_APPLICABLE' });
});

test('Article 18(7): the database computes the period (5 and 10 years) and refuses a shorter keeping date', async () => {
  await build();
  const periods = (await sql(`SELECT reusability, retain_until::text AS retain_until, placed_on_market_on::text AS placed FROM importer_retention_records WHERE packaging_id = 'A18-PASS'`)).rows[0];
  assert.deepEqual(periods, { reusability: 'single_use', retain_until: '2035-03-01', placed: '2030-03-01' });
  const insert = (reusability, keptUntil) => sql(
    `INSERT INTO importer_retention_records (tenant_id,id,packaging_id,importer_operator_id,reusability,placed_on_market_on,declaration_copy_held,documentation_access_ensured,kept_until,stated_on,recorded_by)
     VALUES ($1,gen_random_uuid(),'A18-NONE',$2,$3,DATE '2030-03-01',true,true,$4,DATE '2030-04-01',$5) RETURNING retain_until::text AS retain_until`,
    [tenantId, ops.IMPORTER, reusability, keptUntil, recordedBy],
  );
  await assert.rejects(insert('single_use', '2035-02-28'), /importer_retention_records_period_kept/u, 'one day short of 5 years');
  await assert.rejects(insert('reusable', '2035-03-01'), /importer_retention_records_period_kept/u, 'a reusable packaging needs 10 years, not 5');
  assert.equal((await insert('reusable', '2040-03-01')).rows[0].retain_until, '2040-03-01', 'exactly 10 years is accepted (positive control)');
  await sql(`DELETE FROM importer_retention_records WHERE packaging_id = 'A18-NONE'`).catch(() => {});
});

test('Article 22(1)(b): recipients complete is a statement; no statement is UNKNOWN, never complete', async () => {
  await build();
  expectAll(R.A221B, { 'A22-PASS': 'PASS', 'A22-FAIL': 'FAIL', 'A22-UNK': 'UNKNOWN', 'A22-NONE': 'NOT_APPLICABLE', 'A22-DENY-NOTRANSFER': 'FAIL', 'A22-DENY-OTHER': 'FAIL' });
  // R1c C5: the result names the missing input in the language of the request, not only by its code.
  const token = (await tokens()).compliance_manager;
  const listed = await fetch(`${baseUrl}/v2/assessments?packagingId=A22-UNK&ruleId=${R.A221B}`, { headers: { authorization: `Bearer ${token}`, 'accept-language': 'pl' } });
  const item = (await listed.json()).items.find((entry) => entry.ruleId === R.A221B);
  // /v2 lists camelCase and carries the localized missing inputs in `missingInputs` itself ([{ name, label }]); /v1 had `missing_inputs` (codes) beside `localized_missing_inputs`.
  assert.deepEqual(item.missingInputs.map((entry) => entry.name), ['derived.recipientsCompleteStated']);
  assert.match(item.missingInputs[0].label, /art\. 22 ust\. 1 lit\. b/u);
  assert.equal(item.missingInputs[0].name, 'derived.recipientsCompleteStated');
});

test('Article 47(1): individual fulfilment needs an application; an organisation is not applicable; no statement is UNKNOWN', async () => {
  await build();
  expectAll(R.A471, { 'A47-PASS': 'PASS', 'A47-FAIL': 'FAIL', 'A47-UNK': 'UNKNOWN', 'A47-ORG': 'NOT_APPLICABLE', 'A47-MIX-NOMODE': 'UNKNOWN', 'A47-MIX-NOPRODUCER': 'UNKNOWN' });
});

test('Article 47(4): a notified change passes, a change the producer will not notify fails, a pending one is UNKNOWN, no change is not applicable', async () => {
  await build();
  expectAll(R.A474, { 'C47-PASS': 'PASS', 'C47-FAIL': 'FAIL', 'C47-PENDING': 'UNKNOWN', 'A47-PASS': 'NOT_APPLICABLE', 'A12-NONE': 'NOT_APPLICABLE' });
});

test('Article 47(1): no failure before the Regulation applies (12 August 2026), even on a recorded "not applied"', async () => {
  await build();
  const early = await runAssessments(pool, identity, { packagingIds: ['A47-FAIL'], at: new Date('2026-08-11T12:00:00.000Z') });
  assert.equal(early.results.filter((item) => item.ruleId === R.A471).length, 0, 'the rule is not in force before the Regulation applies');
});

// ---- the registers through the API ---------------------------------------------------------------------
const call = async (path, token, body) => {
  const response = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await response.text();
  try { return { status: response.status, body: JSON.parse(text) }; } catch { throw new Error(`${path}: ${response.status} ${text.slice(0, 200)}`); }
};

test('the registers refuse what the Articles contradict and take what they allow, with a code that names the problem', async () => {
  await build();
  const token = (await tokens()).compliance_manager;
  const importer = await call('/v2/packaging/A18-NONE/importer-retention-records', token, {
    importerOperatorId: ops.IMPORTER, reusability: 'single_use', placedOnMarketOn: '2026-09-01', declarationCopyHeld: true, documentationAccessEnsured: true, keptUntil: '2031-08-31', statedOn: '2026-10-01',
  });
  assert.equal(importer.status, 422, JSON.stringify(importer.body));
  assert.equal(importer.body.error.code, 'IMPORTER_RETENTION_KEPT_UNTIL_BEFORE_PERIOD_END');
  const accepted = await call('/v2/packaging/A18-NONE/importer-retention-records', token, {
    importerOperatorId: ops.IMPORTER, reusability: 'single_use', placedOnMarketOn: '2026-09-01', declarationCopyHeld: true, documentationAccessEnsured: true, keptUntil: '2031-09-01', statedOn: '2026-10-01',
  });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  const notImporter = await call('/v2/packaging/A18-NONE/importer-retention-records', token, {
    importerOperatorId: ops.BRAND, reusability: 'single_use', placedOnMarketOn: '2026-09-01', declarationCopyHeld: true, documentationAccessEnsured: true, keptUntil: '2031-09-01', statedOn: '2026-10-01',
  });
  assert.equal(notImporter.body.error.code, 'IMPORTER_RETENTION_ROLE_NOT_HELD');
  const same = await call('/v2/packaging/A12-NONE/own-name-arrangements', token, { brandOwnerOperatorId: ops.BRAND, supplierOperatorId: ops.BRAND, statedOn: '2026-10-01' });
  assert.equal(same.body.error.code, 'OWN_NAME_ARRANGEMENT_PARTIES_NOT_DISTINCT');
  const arrangementOk = await call('/v2/packaging/A12-NONE/own-name-arrangements', token, { brandOwnerOperatorId: ops.BRAND, supplierOperatorId: ops['SUPPLIER-EU'], statedOn: '2026-10-01' });
  assert.equal(arrangementOk.status, 201, JSON.stringify(arrangementOk.body));
  const completenessOk = await call('/v2/packaging/A22-NONE/recipient-completeness-statements', token, { operatorId: ops.SENDER, recipientsComplete: true, statedOn: '2026-10-01' });
  assert.equal(completenessOk.status, 201, JSON.stringify(completenessOk.body));
  const badDates = await call(`/v2/economic-operators/${ops['PROD-SILENT']}/epr-authorisations`, token, { countryCode: 'DE', authorisationStatus: 'not_applied', appliedOn: '2026-09-01' });
  assert.equal(badDates.body.error.code, 'EPR_AUTHORISATION_DATES_DO_NOT_MATCH_STATUS');
  const authorisationOk = await call(`/v2/economic-operators/${ops['PROD-SILENT']}/epr-authorisations`, token, { countryCode: 'DE', authorisationStatus: 'granted', grantedOn: '2026-10-01', authorisationReference: 'AUTH-1' });
  assert.equal(authorisationOk.status, 201, JSON.stringify(authorisationOk.body));
  const badNotification = await call(`/v2/economic-operators/${ops['PROD-SILENT']}/epr-authorisation-changes`, token, { countryCode: 'DE', changeKind: 'permanent_cessation', changedOn: '2026-11-01', notificationState: 'pending', notifiedOn: '2026-11-02' });
  assert.equal(badNotification.body.error.code, 'EPR_AUTHORISATION_CHANGE_NOTIFICATION_DATE_DOES_NOT_MATCH_STATE');
  // PUT and DELETE are refused: an append-only register.
  const put = await fetch(`${baseUrl}/v2/packaging/A12-NONE/own-name-arrangements`, { method: 'PUT', headers: { authorization: `Bearer ${token}` } });
  // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
  assert.equal(put.status, 404);
});
