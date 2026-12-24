// Review R1b and the second measurement: the rules that had only a package test, proven end to end on a real database.
// Articles 6(10), 15(2), 17(2) points (a), (b), (c) and (e), 18(6), 19(5), 55(2), and the new rules of Articles 29(2) and 29(3).
// The registers are filled with plain SQL, `runAssessments` reads them back, and each rule is shown PASS, UNKNOWN and FAIL where the
// text allows a failure; a duty that does not arise gives NOT_APPLICABLE. The assessment date is after 1 January 2030.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/k1-round2-rules-e2e.integration.test.mjs


import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { staleAgainstRecomputation } from '../src/dossier-service.mjs';
import { runAssessments } from '../src/assessment-service.mjs';
import { ROUTE_MODULES } from '../src/route-modules.mjs';
import { requiredPoints } from '../../../packages/packaging-master/src/reuse-systems.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database; let pool; let server; let baseUrl; let identity; let tenantId; let results;
const storageRoot = resolve('.runtime-test', `k1round2-${randomUUID()}`);
const recordedBy = randomUUID();
const sql = (text, params = []) => database.admin.query(text, params);
let tokensByRole;
const tokens = async () => tokensByRole;
const row = (id, over = {}) => ({
  id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, reusable: false,
  bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }] }, ...over,
});
const IDS = [
  'I610-PASS', 'I610-FAIL', 'I610-UNK', 'D152-PASS', 'D152-FAIL',
  'REP-PASS', 'REP-FAIL', 'REP-UNK', 'REP-NOREQ', 'REP-NONE',
  'M18-PASS', 'M18-UNK', 'M19-PASS', 'M19-UNK',
  'S55-PASS', 'S55-FAIL', 'S55-UNK', 'S55-ORG',
  'T-PASS', 'T-FAIL', 'T-NOSYSTEM', 'T-NOCLASS', 'T-EXCL', 'T-MICRO', 'T-MICRO-OPEN', 'T-MICRO-OLD', 'T-DECISION', 'T-SALES', 'T3-PASS', 'T3-FAIL', 'T-SHARE',
];
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }, { id: 'SUP-2', name: 'Fictional supplier two' }],
  materials: [{ id: 'MAT-PAPER', name: 'Fictional board', family: 'paper', isPlastic: false }],
  components: [{ id: 'CMP-PAPER', name: 'Board body', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 100 }, { id: 'CMP-PAPER-S2', name: 'Board body, second supplier', materialId: 'MAT-PAPER', supplierId: 'SUP-2', massG: 100 }],
  packaging: IDS.map((id) => (/^T/u.test(id) && id !== 'T-SALES' ? row(id, { packagingType: 'transport', reusable: /^T3?-(PASS|NOSYSTEM)$/u.test(id) }) : row(id))),
};

before(async () => {
  database = await startTestDatabase('api-k1round2');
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
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, { method: 'POST', headers: { authorization: `Bearer ${body.identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'k1round2-catalogue' }, body: JSON.stringify(catalogueV2(catalogue)) });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  // Version 2 does not take `country`; the country the 1.4.0 file stated is set the way a tenant updated from 1.4.0 holds it (the legacy country is a market).
  await database.admin.query(`UPDATE packaging SET country = 'DE'`);
  for (const packaging of catalogue.packaging) await database.admin.query('UPDATE packaging SET packaging_type = $2, recycled_content_pct = $3 WHERE id = $1', [packaging.id, packaging.packagingType, packaging.recycledContentPct]);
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
  INNOV_PERIOD: 'PPWR-ART6-10-INNOVATIVE-WITHIN-FIVE-YEARS', INNOV_TIMELINE: 'PPWR-ART6-10-INNOVATIVE-TIMELINE-INCLUDED',
  SIGNED: 'PPWR-ART15-2-EU-DECLARATION-SIGNED',
  REP_A: 'PPWR-ART17-2-REPRESENTATIVE-TASKS-PERFORMED', REP_B: 'PPWR-ART17-2B-REPRESENTATIVE-COOPERATES',
  REP_C: 'PPWR-ART17-2C-REPRESENTATIVE-PROVIDES-INFORMATION', REP_E: 'PPWR-ART17-2E-REPRESENTATIVE-TERMINATES-MANDATE',
  IMP_MEASURE: 'PPWR-ART18-6-IMPORTER-MEASURE-TAKEN', DIST_MEASURE: 'PPWR-ART19-5-DISTRIBUTOR-MEASURE-TAKEN',
  INFO_UP_TO_DATE: 'PPWR-ART55-2-INFORMATION-UP-TO-DATE',
  OWN_SITES: 'PPWR-ART29-2-OWN-SITES-REUSABLE', B2B: 'PPWR-ART29-3-B2B-SAME-MEMBER-STATE-REUSABLE',
};
const AT = new Date('2030-06-01T12:00:00.000Z');
let early;
const ops = {};

const statement = (id, kind, value) => sql(
  `INSERT INTO packaging_statements (tenant_id,id,packaging_id,statement_kind,statement_value,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4,DATE '2030-03-01',$5)`,
  [tenantId, id, kind, value, recordedBy],
);
async function operator(key, roles, country = 'DE') {
  const id = randomUUID(); ops[key] = id;
  await sql(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,postal_code,city,country_code,created_by) VALUES ($1,$2,$3,'Street 1','10115','Berlin',$4,$5)`, [tenantId, id, `Fictional ${key}`, country, recordedBy]);
  for (const role of roles) await sql('INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,$3,$4)', [tenantId, id, role, recordedBy]);
  return id;
}
const link = (packagingId, operatorId, role) => sql(
  `INSERT INTO packaging_operators (tenant_id,id,packaging_id,operator_id,role,valid_from,created_by) VALUES ($1,gen_random_uuid(),$2,$3,$4,DATE '2026-01-01',$5)`,
  [tenantId, packagingId, operatorId, role, recordedBy],
);
async function authorityRequest(id, role) {
  await sql(
    `INSERT INTO authority_requests (tenant_id,id,packaging_id,received_on,authority_name,authority_member_state,subject_description,acting_role,recorded_by)
     VALUES ($1,gen_random_uuid(),$2,DATE '2030-05-01','Fictional authority','DE','Request for information.',$3,$4)`,
    [tenantId, id, role, recordedBy],
  );
}
async function measure(id, role, takenOn) {
  await sql(
    `INSERT INTO corrective_measures (tenant_id,id,packaging_id,nonconformity_description,nonconformity_identified_on,measure_kind,measure_taken_on,acting_role,recorded_by)
     VALUES ($1,gen_random_uuid(),$2,'A doubt about conformity was found.',DATE '2030-04-01','bring_into_conformity',$3,$4,$5)`,
    [tenantId, id, takenOn, role, recordedBy],
  );
}
async function representative(id) {
  const rep = randomUUID();
  await link(id, ops.MANUFACTURER, 'manufacturer');
  // The role row and the mandate reference each other and the database checks the pair at commit: one transaction.
  const client = await database.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,city,country_code,created_by) VALUES ($1,$2,$3,'Musterstrasse 2','Berlin','DE',$4)`, [tenantId, rep, `Representative of ${id}`, recordedBy]);
    await client.query(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,'authorised_representative',$3)`, [tenantId, rep, recordedBy]);
    await client.query(
      `INSERT INTO authorised_representative_mandates (tenant_id,id,represented_operator_id,representative_operator_id,scope,written_mandate_reference,valid_from,valid_to,created_by,excludes_reserved_tasks)
       VALUES ($1,gen_random_uuid(),$2,$3,'Keeps the declaration at the disposal of the market surveillance authorities and cooperates with them.','MANDATE-2026-001','2026-01-01',NULL,$4,false)`,
      [tenantId, ops.MANUFACTURER, rep, recordedBy],
    );
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  await link(id, rep, 'authorised_representative');
}
async function declaration(id, { signed }) {
  const documentationId = randomUUID(); const declarationId = randomUUID();
  await sql(
    `INSERT INTO technical_documentation (tenant_id,id,packaging_id,version,manufacturer_operator_id,reusability,placed_on_market_on,recorded_by) VALUES ($1,$2,$3,1,$4,'single_use',DATE '2030-01-10',$5)`,
    [tenantId, documentationId, id, ops.MANUFACTURER, recordedBy],
  );
  await sql(`INSERT INTO eu_declarations_of_conformity (tenant_id,id,packaging_id,version,documentation_id,manufacturer_operator_id,recorded_by) VALUES ($1,$2,$3,1,$4,$5,$6)`, [tenantId, declarationId, id, documentationId, ops.MANUFACTURER, recordedBy]);
  if (signed) {
    await sql(
      `INSERT INTO eu_declaration_signatures (tenant_id,id,declaration_id,signed_on_behalf_of,place_of_issue,date_of_issue,signatory_name,signatory_function,signature_method,content_sha256,recorded_by)
       VALUES ($1,gen_random_uuid(),$2,'Fictional Manufacturer GmbH','Berlin','2030-01-12','A. Signatory','Managing director','handwritten_on_printout',$3,$4)`,
      [tenantId, declarationId, 'c'.repeat(64), recordedBy],
    );
  }
}
const innovative = (id, { placed, timeline }) => sql(
  `INSERT INTO innovative_packaging_notifications (tenant_id,id,packaging_id,placed_on_market_on,notified_on,timeline_included,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4,$5,DATE '2030-03-01',$6)`,
  [tenantId, id, placed, placed ? '2000-01-02' : null, timeline, recordedBy],
);
async function eprDuty(id, mode) {
  const producer = mode === 'individual' ? ops.PRODUCER : ops.PRODUCER_ORG;
  const marketId = randomUUID();
  await sql(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,recorded_by) VALUES ($1,$2,$3,'FR','first_market',$4)`, [tenantId, marketId, id, recordedBy]);
  await sql(`INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,registration_reference,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'FR',$4,'FR-REG-1',$5)`, [tenantId, id, marketId, producer, recordedBy]);
  await sql(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,fulfilment_mode,pro_name,pro_agreement_valid_from,recorded_by) SELECT $1,gen_random_uuid(),$2,'FR','art_3_1_15_a',$3,$4,$5,$6
              WHERE NOT EXISTS (SELECT 1 FROM producer_epr_status WHERE tenant_id=$1 AND operator_id=$2 AND country_code='FR')`,
    [tenantId, producer, mode, mode === 'individual' ? null : 'Fictional PRO', mode === 'individual' ? null : '2030-01-01', recordedBy]);
}
async function reuseSystem(id) {
  const systemId = randomUUID();
  await sql(`INSERT INTO reuse_systems (tenant_id,id,system_name,loop_type,recorded_by) VALUES ($1,$2,'Fictional system','closed_loop',$3)`, [tenantId, systemId, recordedBy]);
  await sql(`INSERT INTO packaging_reuse_declarations (tenant_id,id,packaging_id,reuse_system_id,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4)`, [tenantId, id, systemId, recordedBy]);
}
// A classification row of the register of Article 29 (migration 073, with the two Article 29(13) columns of migration 088).
const classification = (id, { flow = 'between_own_sites', format = 'plastic_crate', stabilisation = null, dangerous = false, micro = false, light = false, statedOn = '2030-02-01' } = {}) => sql(
  `INSERT INTO transport_packaging_classifications (tenant_id,id,packaging_id,flow_kind,transport_format,transport_use,pallet_stabilisation_use,dangerous_goods,custom_designed_machinery,micro_enterprise,at_most_one_thousand_kg,stated_on,recorded_by)
   VALUES ($1,gen_random_uuid(),$2,$3,$4,true,$5,$6,false,$7,$8,$9,$10)`,
  [tenantId, id, flow, format, stabilisation, dangerous, micro, light, statedOn, recordedBy],
);

async function build() {
  if (results) return;
  await operator('MANUFACTURER', ['manufacturer']); await operator('PRODUCER', ['manufacturer'], 'FR'); await operator('PRODUCER_ORG', ['manufacturer'], 'FR');
  // Article 6(10)
  await innovative('I610-PASS', { placed: '2028-05-01', timeline: true });
  await innovative('I610-FAIL', { placed: '2020-05-01', timeline: false });
  await innovative('I610-UNK', { placed: null, timeline: null });
  // Article 15(2)
  await declaration('D152-PASS', { signed: true }); await declaration('D152-FAIL', { signed: false });
  // Article 17(2)
  for (const id of ['REP-PASS', 'REP-FAIL', 'REP-UNK', 'REP-NOREQ']) await representative(id);
  await link('REP-NONE', ops.MANUFACTURER, 'manufacturer');
  for (const id of ['REP-PASS', 'REP-FAIL', 'REP-UNK']) await authorityRequest(id, 'authorised_representative');
  const kinds = { a: 'art_17_2_a_representative_keeps_declaration_and_documentation_available', b: 'art_17_2_b_representative_cooperates_on_non_compliance', c: 'art_17_2_c_representative_provides_information_on_reasoned_request', e: 'art_17_2_e_representative_terminates_mandate_if_manufacturer_acts_contrary' };
  for (const [id, value] of [['REP-PASS', true], ['REP-FAIL', false]]) for (const kind of Object.values(kinds)) await statement(id, kind, value);
  await statement('REP-PASS', 'art_17_2_e_manufacturer_acts_contrary', true); await statement('REP-FAIL', 'art_17_2_e_manufacturer_acts_contrary', true);
  await statement('REP-UNK', 'art_17_2_e_manufacturer_acts_contrary', true);
  await statement('REP-NOREQ', kinds.a, true);
  // Articles 18(6) and 19(5)
  for (const [id, role] of [['M18', 'importer'], ['M19', 'distributor']]) {
    await measure(`${id}-PASS`, role, '2030-04-02');
    await measure(`${id}-UNK`, role, null);
  }
  // Article 55(2)
  await eprDuty('S55-PASS', 'individual'); await eprDuty('S55-FAIL', 'individual'); await eprDuty('S55-UNK', 'individual'); await eprDuty('S55-ORG', 'producer_responsibility_organisation');
  await statement('S55-PASS', 'art_55_2_information_up_to_date_and_by_listed_means', true);
  await statement('S55-FAIL', 'art_55_2_information_up_to_date_and_by_listed_means', false);
  // Articles 29(2) and 29(3): the classification and the packaging's own re-use flag decide.
  await classification('T-PASS'); await reuseSystem('T-PASS');
  await classification('T-FAIL');
  await classification('T-NOSYSTEM');
  await classification('T-EXCL', { dangerous: true });
  await classification('T-MICRO', { micro: true, light: true });
  await classification('T-MICRO-OPEN', { micro: true, light: null });
  await classification('T-MICRO-OLD', { micro: true, light: true, statedOn: '2029-06-01' });
  await classification('T-DECISION', { format: 'pallet_wrapping_or_strap', stabilisation: true });
  await classification('T3-PASS', { flow: 'to_other_operator_same_member_state' }); await reuseSystem('T3-PASS');
  await classification('T3-FAIL', { flow: 'to_other_operator_same_member_state' });
  await classification('T-SHARE', { flow: 'other_flow' });
  const run = (at) => runAssessments(pool, identity, { packagingIds: IDS, at });
  const out = await run(AT);
  results = new Map(out.results.map((item) => [`${item.packagingId}|${item.ruleId}`, item]));
  const before2030 = await run(new Date('2029-12-31T12:00:00.000Z'));
  early = new Map(before2030.results.map((item) => [`${item.packagingId}|${item.ruleId}`, item]));
}
const outcome = (id, ruleId) => {
  const found = results.get(`${id}|${ruleId}`);
  assert.ok(found, `no result for ${id} under ${ruleId}`);
  return found.outcome;
};
const expectAll = (ruleId, table) => { for (const [id, expected] of Object.entries(table)) assert.equal(outcome(id, ruleId), expected, `${ruleId} ${id}: ${JSON.stringify(results.get(`${id}|${ruleId}`)).slice(0, 500)}`); };

test('Article 6(10): the five-year period and the timeline of an innovative packaging', async () => {
  await build();
  expectAll(R.INNOV_PERIOD, { 'I610-PASS': 'PASS', 'I610-FAIL': 'FAIL', 'I610-UNK': 'UNKNOWN', 'T-SHARE': 'NOT_APPLICABLE' });
  expectAll(R.INNOV_TIMELINE, { 'I610-PASS': 'PASS', 'I610-FAIL': 'FAIL', 'I610-UNK': 'UNKNOWN', 'T-SHARE': 'NOT_APPLICABLE' });
});

test('Article 15(2): a declaration with a signature passes, one without fails, none is UNKNOWN', async () => {
  await build();
  expectAll(R.SIGNED, { 'D152-PASS': 'PASS', 'D152-FAIL': 'FAIL', 'T-SHARE': 'UNKNOWN' });
});

test('Article 17(2) points (a), (b), (c) and (e): the representative statements, read where a representative is linked', async () => {
  await build();
  expectAll(R.REP_A, { 'REP-PASS': 'PASS', 'REP-FAIL': 'FAIL', 'REP-UNK': 'UNKNOWN', 'REP-NOREQ': 'PASS', 'REP-NONE': 'NOT_APPLICABLE' });
  expectAll(R.REP_B, { 'REP-PASS': 'PASS', 'REP-FAIL': 'FAIL', 'REP-UNK': 'UNKNOWN', 'REP-NOREQ': 'NOT_APPLICABLE', 'REP-NONE': 'NOT_APPLICABLE' });
  expectAll(R.REP_C, { 'REP-PASS': 'PASS', 'REP-FAIL': 'FAIL', 'REP-UNK': 'UNKNOWN', 'REP-NOREQ': 'NOT_APPLICABLE', 'REP-NONE': 'NOT_APPLICABLE' });
  expectAll(R.REP_E, { 'REP-PASS': 'PASS', 'REP-FAIL': 'FAIL', 'REP-UNK': 'UNKNOWN', 'REP-NOREQ': 'NOT_APPLICABLE', 'REP-NONE': 'NOT_APPLICABLE' });
});

test('Articles 18(6) and 19(5): a measure with the day it was taken passes, one without is UNKNOWN (never a failure), no measure is not applicable', async () => {
  await build();
  expectAll(R.IMP_MEASURE, { 'M18-PASS': 'PASS', 'M18-UNK': 'UNKNOWN', 'M19-PASS': 'NOT_APPLICABLE', 'T-SHARE': 'NOT_APPLICABLE' });
  expectAll(R.DIST_MEASURE, { 'M19-PASS': 'PASS', 'M19-UNK': 'UNKNOWN', 'M18-PASS': 'NOT_APPLICABLE', 'T-SHARE': 'NOT_APPLICABLE' });
});

test('Articles 18(6) and 19(5): the days since the non-conformity was identified are in the inputs of the result, and decide nothing', async () => {
  await build();
  const days = async (id, name) => (await sql(`SELECT input_snapshot->>$3 AS days FROM assessments WHERE packaging_id = $1 AND rule_id = $2 ORDER BY evaluated_at DESC LIMIT 1`, [id, R.IMP_MEASURE, name])).rows[0]?.days;
  const expected = String(Math.round((Date.parse(`${AT.toISOString().slice(0, 10)}T00:00:00Z`) - Date.parse('2030-04-01T00:00:00Z')) / 86400000));
  assert.equal(await days('M18-UNK', 'derived.importerCorrectiveMeasureDaysSinceIdentified'), expected, 'the measure with no day taken: days since 2030-04-01');
  assert.equal(await days('M18-PASS', 'derived.importerCorrectiveMeasureDaysSinceIdentified') ?? null, null, 'a measure taken needs no count');
  assert.equal(outcome('M18-UNK', R.IMP_MEASURE), 'UNKNOWN', 'no verdict from the count');
  const token = (await tokens()).compliance_manager;
  // The run for the time before 2030 comes last in this file and supersedes the one at AT, so the row is chosen by its date.
  const listed = await (await fetch(`${baseUrl}/v2/assessments?packagingId=M18-UNK&ruleId=${R.IMP_MEASURE}&current=false&limit=100`, { headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(listed.items.find((item) => item.evaluatedAt === AT.toISOString())?.daysSinceIdentified, Number(expected), 'the assessment list sends the count to the screen');
  const gaps = await (await fetch(`${baseUrl}/v2/gaps?packagingId=M18-UNK&ruleId=${R.IMP_MEASURE}`, { headers: { authorization: `Bearer ${token}` } })).json();
  const current = (await sql("SELECT (input_snapshot->>'derived.importerCorrectiveMeasureDaysSinceIdentified')::int AS days FROM assessments WHERE id = $1", [gaps.items[0].currentAssessmentId])).rows[0].days;
  assert.ok('daysSinceIdentified' in gaps.items[0], 'the gap list has the field');
  assert.equal(gaps.items[0].daysSinceIdentified, current, 'and it is the count of the assessment the gap points to');
  const other = await (await fetch(`${baseUrl}/v2/assessments?packagingId=M18-UNK&limit=100`, { headers: { authorization: `Bearer ${token}` } })).json();
  assert.ok(other.items.some((item) => !item.ruleId.startsWith('PPWR-ART18-6-')), 'premise: other rules are listed');
  for (const item of other.items) if (!/^PPWR-ART(18-6|19-5)-/u.test(item.ruleId)) assert.equal(item.daysSinceIdentified, null, item.ruleId);
  // The count grows with the calendar. A review on the next day is not refused for that alone.
  await runAssessments(pool, identity, { packagingIds: IDS, at: AT });
  const nextDay = new Date(AT.getTime() + 86400000);
  const stale = await withTenantTransaction(pool, identity, (client) => staleAgainstRecomputation(client, identity, { at: nextDay }), { deadline: 'extended' });
  assert.equal(stale.some((item) => item.packagingId === 'M18-UNK'), false, JSON.stringify(stale));
});

test('Article 55(2): information up to date is a statement; none is UNKNOWN; an organisation takes the duty away', async () => {
  await build();
  expectAll(R.INFO_UP_TO_DATE, { 'S55-PASS': 'PASS', 'S55-FAIL': 'FAIL', 'S55-UNK': 'UNKNOWN', 'S55-ORG': 'NOT_APPLICABLE' });
});

test('Article 29(2): own sites and linked enterprises must use reusable packaging in a re-use system; no share is read', async () => {
  await build();
  expectAll(R.OWN_SITES, {
    'T-PASS': 'PASS', 'T-FAIL': 'FAIL', 'T-NOSYSTEM': 'UNKNOWN',
    'T-EXCL': 'NOT_APPLICABLE', 'T-MICRO': 'NOT_APPLICABLE', 'T-DECISION': 'NOT_APPLICABLE',
    'T-MICRO-OPEN': 'UNKNOWN', 'T-MICRO-OLD': 'UNKNOWN',
    'T-NOCLASS': 'UNKNOWN', 'T-SALES': 'NOT_APPLICABLE', 'T3-PASS': 'NOT_APPLICABLE', 'T-SHARE': 'NOT_APPLICABLE',
  });
  // Negative control: the 40 % flow of Article 29(1) is a share target and no verdict of these two rules.
  assert.equal(results.has(`T-SHARE|${R.B2B}`), true);
});

test('Article 29(3): delivery to another operator in the same Member State; the same reading', async () => {
  await build();
  expectAll(R.B2B, { 'T3-PASS': 'PASS', 'T3-FAIL': 'FAIL', 'T-PASS': 'NOT_APPLICABLE', 'T-NOCLASS': 'UNKNOWN', 'T-SALES': 'NOT_APPLICABLE' });
});

test('Articles 29(2) and 29(3) are not in force before 1 January 2030', async () => {
  await build();
  for (const id of ['T-PASS', 'T-FAIL', 'T3-FAIL']) for (const rule of [R.OWN_SITES, R.B2B]) assert.equal(early.has(`${id}|${rule}`), false, `${id} ${rule}`);
});

test('the register takes the two statements of Article 29(13) through the API and the informational route shows the exemption', async () => {
  await build();
  const token = (await tokens()).compliance_manager;
  const post = await fetch(`${baseUrl}/v2/packaging/T-SALES/transport-classifications`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ flowKind: 'between_own_sites', transportFormat: 'plastic_crate', transportUse: true, dangerousGoods: false, customDesignedMachinery: false, microEnterprise: true, atMostOneThousandKg: true, statedOn: '2026-12-01' }),
  });
  assert.equal(post.status, 201, await post.text());
  const view = await fetch(`${baseUrl}/v2/packaging/T-SALES/reuse-targets?at=2026-12-22`, { headers: { authorization: `Bearer ${token}` } });
  const body = await view.json();
  assert.equal(view.status, 200, JSON.stringify(body));
  assert.equal(body.results[0].scope, 'exempt_art_29_13');
  assert.equal(body.shares.art_29_1_forty_percent, null, 'no share is computed');
});
