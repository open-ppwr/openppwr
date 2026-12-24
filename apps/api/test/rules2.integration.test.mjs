// The second-round K1 rules (package 2026.12.10) end to end on a real database: statements, authority-ordered measures (Articles 58
// and 60), the acting role in authority requests (Articles 17(2)(d), 18(8), 19(6)), and an evidence requirement of a supplier that no
// longer supplies (status `superseded`), which must not count as accepted evidence of the assessment.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/rules2.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { createAssessmentRuns } from '../src/assessment-run-service.mjs';
import { requiredPoints } from '../../../packages/packaging-master/src/reuse-systems.mjs';
import { drive } from './assessment-runs-harness.mjs';
import { catalogueV2, makeClient, startTestAssessor } from './v2-client.mjs';

let database; let pool; let server; let baseUrl; let identity; let tenantId; let results; let assessor; let client; let runs;
const storageRoot = resolve('.runtime-test', `rules2-${randomUUID()}`);
const recordedBy = randomUUID();
const sql = (text, params = []) => database.admin.query(text, params);
const R = {
  MARKS: 'PPWR-ART12-8-MARKS-NOT-MISLEADING', ORDER58: 'PPWR-ART58-4-ORDERED-MEASURE-IN-TIME', ORDER60: 'PPWR-ART60-3-ORDERED-MEASURE-IN-TIME',
  IMPORTER_REQ: 'PPWR-ART18-8-IMPORTER-REQUEST-ANSWERED-IN-TIME', REP_REQ: 'PPWR-ART17-2D-REPRESENTATIVE-REQUEST-ANSWERED-IN-TIME',
  DIST_REQ: 'PPWR-ART19-6-DISTRIBUTOR-REQUEST-ANSWERED', SUPPLIER: 'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED',
  TRADE_FAIR: 'PPWR-ART4-4-TRADE-FAIR-SHOWING', FLUORINE: 'PPWR-K1-A5-5C-FLUORINE-PROOF-ON-REQUEST',
};
const row = (id, over = {}) => ({
  id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, reusable: false,
  bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }] }, ...over,
});
const IDS = ['DOUBT-NO-OP', 'ST-PASS', 'ST-FAIL', 'ST-NONE', 'O58-OK', 'O58-LATE', 'O58-OPEN', 'O58-FUTURE', 'O60-OK', 'NO-ORDER', 'RQ-IMP', 'RQ-DIST', 'RQ-DIST-OPEN', 'SUP-LIVE', 'SUP-OLD', 'TF-FAIR', 'TF-NOSIGN', 'RQ-DIST-PARTIAL', 'RQ-DIST-MIXED', 'CS-MEDICAL', 'CS-NONE', 'DEP-OK', 'DEP-NO', 'DEP-BROAD', ...[...'12'].flatMap((n) => [`DOC-MIN-${n}`, `DOC-RC-${n}`, `DOC-CL-${n}`, `DOC-SYS-${n}`]), 'DOC-MIN-0', 'DOC-RC-0', 'DOC-SYS-0'];
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }, { id: 'SUP-2', name: 'Fictional supplier two' }],
  materials: [{ id: 'MAT-PAPER', name: 'Fictional board', family: 'paper', isPlastic: false }],
  components: [{ id: 'CMP-PAPER', name: 'Board body', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 100 }, { id: 'CMP-PAPER-S2', name: 'Board body, second supplier', materialId: 'MAT-PAPER', supplierId: 'SUP-2', massG: 100 }],
  packaging: IDS.map((id) => (id === 'CS-MEDICAL' ? row(id, { contactSensitivity: 'contact-sensitive', foodContact: false }) : /^DOC-(RC|SYS)-/u.test(id) ? row(id, { reusable: true }) : id === 'SUP-OLD' ? row(id, { supplierId: 'SUP-2', bom: { id: 'BOM-SUP-OLD', version: 1, lines: [{ componentId: 'CMP-PAPER-S2', quantity: 1, unit: 'piece' }] } }) : row(id))),
};

before(async () => {
  database = await startTestDatabase('api-rules2');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const secret = `bootstrap-${randomUUID()}-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot });
  await new Promise((done) => { server = app.listen(0, '127.0.0.1', done); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const body = await created.json();
  assert.equal(created.status, 201, JSON.stringify(body));
  tenantId = body.tenantId;
  client = makeClient({ baseUrl, tokenOf: (role) => body.identities[role].token });
  assessor = startTestAssessor(database);
  runs = createAssessmentRuns({ pool, withTenantTransaction });
  identity = { tenantId, actorId: body.identities.compliance_manager.id, credentialHash: tokenHash(body.identities.compliance_manager.token) };
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, { method: 'POST', headers: { authorization: `Bearer ${body.identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'rules2-catalogue' }, body: JSON.stringify(catalogueV2(catalogue)) });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  const k1 = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  const loaded = await fetch(`${baseUrl}/v2/rule-packages`, { method: 'POST', headers: { authorization: `Bearer ${body.identities.tenant_admin.token}`, 'content-type': 'application/json' }, body: JSON.stringify(k1) });
  assert.equal(loaded.status, 201, JSON.stringify(await loaded.json()));
});

after(async () => {
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((done) => server?.close(done));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const statement = (id, kind, value) => sql(
  `INSERT INTO packaging_statements (tenant_id,id,packaging_id,statement_kind,statement_value,stated_on,recorded_by) VALUES ($1,$2,$3,$4,$5,DATE '2030-03-01',$6)`,
  [tenantId, randomUUID(), id, kind, value, recordedBy],
);
const measure = (id, { basis, deadline, taken }) => sql(
  `INSERT INTO corrective_measures (tenant_id,id,packaging_id,nonconformity_description,nonconformity_identified_on,measure_kind,measure_taken_on,authority_order_basis,authority_deadline_on,recorded_by)
   VALUES ($1,$2,$3,'Ordered by the authority.','2030-03-01','bring_into_conformity',$4,$5,$6,$7)`,
  [tenantId, randomUUID(), id, taken, basis, deadline, recordedBy],
);
async function request(id, role, response) {
  const requestId = randomUUID();
  await sql(
    `INSERT INTO authority_requests (tenant_id,id,packaging_id,received_on,authority_name,authority_member_state,subject_description,acting_role,recorded_by)
     VALUES ($1,$2,$3,DATE '2030-05-01','Fictional authority','DE','Request for information.',$4,$5)`,
    [tenantId, requestId, id, role, recordedBy],
  );
  if (response) {
    await sql(
      `INSERT INTO authority_request_responses (tenant_id,id,request_id,packaging_id,request_received_on,responded_on,completeness,delivery_form,description,recorded_by)
       VALUES ($1,$2,$3,$4,DATE '2030-05-01',$5,$6,'electronic','Sent.',$7)`,
      [tenantId, randomUUID(), requestId, id, response.on, response.completeness, recordedBy],
    );
  }
}

async function evidenceFor(packagingId, requirementStatus, supplier = 'SUP-1') {
  const version = (await sql(`SELECT version FROM rule_versions WHERE tenant_id=$1 AND rule_id=$2 ORDER BY effective_from DESC, version DESC LIMIT 1`, [tenantId, R.SUPPLIER])).rows[0].version;
  const raised = await sql(`SELECT id FROM evidence_requirements WHERE tenant_id=$1 AND packaging_id=$2 AND rule_id=$3 AND rule_version=$4 AND supplier_id=$5 LIMIT 1`, [tenantId, packagingId, R.SUPPLIER, version, supplier]);
  const requirementId = raised.rows[0]?.id ?? randomUUID();
  if (!raised.rowCount) {
    await sql(`INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,$6,'SUPPLIER_ART16_INFORMATION',$4,$5)`, [tenantId, requirementId, packagingId, R.SUPPLIER, version, supplier]);
  }
  const fileId = randomUUID();
  await sql(
    `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,uploaded_by)
     VALUES ($1,$2,$3,$7,'SUPPLIER_ART16_INFORMATION','f.pdf','f.pdf','application/pdf','application/pdf',100,$4,$5,'clean','accepted',$6)`,
    [tenantId, fileId, requirementId, 'a'.repeat(64), `fixture/${fileId}`, recordedBy, supplier],
  );
  if (requirementStatus) await sql(`UPDATE evidence_requirements SET status=$3 WHERE tenant_id=$1 AND id=$2`, [tenantId, requirementId, requirementStatus]);
}

// Review R1b point 2: the sections of the technical documentation (Articles 10(4), 11(3), 14 second paragraph, 26(2)).
async function usableFile(packagingId) {
  const version = (await sql(`SELECT version FROM rule_versions WHERE tenant_id=$1 AND rule_id=$2 ORDER BY effective_from DESC, version DESC LIMIT 1`, [tenantId, R.SUPPLIER])).rows[0].version;
  const requirementId = randomUUID(); const fileId = randomUUID();
  await sql(`INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,'SUP-1','DOCUMENTATION',$4,$5)`, [tenantId, requirementId, packagingId, R.SUPPLIER, version]);
  await sql(`INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,uploaded_by)
     VALUES ($1,$2,$3,'SUP-1','DOCUMENTATION','f.pdf','f.pdf','application/pdf','application/pdf',100,$4,$5,'clean','accepted',$6)`, [tenantId, fileId, requirementId, 'b'.repeat(64), `fixture/${fileId}`, recordedBy]);
  return fileId;
}
const CRITERIA = ['product_protection', 'manufacturing_processes', 'logistics', 'packaging_functionality', 'information_requirements', 'hygiene_and_safety', 'legal_requirements', 'recycled_content_recyclability_reuse'];
async function minimisationRecord(id, { method = 'Annex IV method', results = 'Compression test', criteria = CRITERIA } = {}) {
  await sql(`INSERT INTO minimisation_assessments (tenant_id,id,packaging_id,assessed_on,assessment_method_description,test_results_description,recorded_by) VALUES ($1,gen_random_uuid(),$2,DATE '2030-02-01',$3,$4,$5)`, [tenantId, id, method, results, recordedBy]);
  for (const criterion of criteria) await sql(`INSERT INTO minimisation_assessment_criteria (tenant_id,id,packaging_id,criterion,design_requirement_description,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'Design requirement.',DATE '2030-02-01',$4)`, [tenantId, id, criterion, recordedBy]);
}
const CONDITIONS = ['art_11_1_a_reuse_objective', 'art_11_1_b_rotations_designed', 'art_11_1_c_health_safety_hygiene', 'art_11_1_d_emptied_without_damage', 'art_11_1_e_refill_keeps_quality_and_safety', 'art_11_1_f_reconditioning_annex_vi_part_b', 'art_11_1_g_labels_and_information', 'art_11_1_h_handling_without_risk', 'art_11_1_i_recyclable_art_6'];
async function reuseConditions(id, { withFile = true, skipFileFor = null } = {}) {
  const file = await usableFile(id);
  for (const kind of CONDITIONS) await sql(`INSERT INTO packaging_reuse_conditions (tenant_id,id,packaging_id,condition_kind,condition_met,stated_on,evidence_id,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,true,DATE '2030-02-01',$4,$5)`, [tenantId, id, kind, withFile && kind !== skipFileFor ? file : null, recordedBy]);
}
async function claim(id, { method = 'EN 13430', file = true } = {}) {
  await sql(`INSERT INTO packaging_environmental_claims (tenant_id,id,packaging_id,claim_text,scope,declared_beyond_minimum,minimum_requirement_reference,criterion_or_method_reference,evidence_id,recorded_by) VALUES ($1,gen_random_uuid(),$2,'Better than required','packaging_unit',true,'Article 7',$3,$4,$5)`, [tenantId, id, method, file ? await usableFile(id) : null, recordedBy]);
}
async function reuseSystem(id, { basis = 'Governance by contract' } = {}) {
  const systemId = randomUUID();
  await sql(`INSERT INTO reuse_systems (tenant_id,id,system_name,loop_type,recorded_by) VALUES ($1,$2,'Fictional system','closed_loop',$3)`, [tenantId, systemId, recordedBy]);
  await sql(`INSERT INTO packaging_reuse_declarations (tenant_id,id,packaging_id,reuse_system_id,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4)`, [tenantId, id, systemId, recordedBy]);
  const wanted = requiredPoints('closed_loop');
  for (const [index, point] of [...wanted.partA, ...wanted.partB].entries()) {
    await sql(`INSERT INTO reuse_system_requirements (tenant_id,id,reuse_system_id,requirement_point,is_met,basis_description,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,true,$4,DATE '2030-02-01',$5)`, [tenantId, systemId, point, index === 0 ? basis : 'Stated basis', recordedBy]);
  }
}

async function build() {
  await minimisationRecord('DOC-MIN-1');
  await minimisationRecord('DOC-MIN-2', { method: null });
  await reuseConditions('DOC-RC-1');
  await reuseConditions('DOC-RC-2', { skipFileFor: 'art_11_1_c_health_safety_hygiene' });
  await claim('DOC-CL-1');
  await claim('DOC-CL-2', { method: null });
  await reuseSystem('DOC-SYS-1');
  await reuseSystem('DOC-SYS-2', { basis: null });
  await statement('ST-PASS', 'art_12_8_marks_reviewed_not_misleading', true);
  await statement('ST-FAIL', 'art_12_8_marks_reviewed_not_misleading', false);
  await statement('DEP-OK', 'art_12_1_deposit_system_art_50_1', true);
  await statement('DEP-OK', 'art_12_1_deposit_label_placed', true);
  await statement('DEP-NO', 'art_12_1_deposit_system_art_50_1', true);
  await statement('DEP-NO', 'art_12_1_deposit_label_placed', false);
  // Review R1b N3: the broad deposit fact (any system) does not start the rule; only the system of Article 50(1) does.
  await statement('DEP-BROAD', 'art_12_1_deposit_system_packaging', true);
  await statement('DEP-BROAD', 'art_12_1_deposit_label_placed', false);
  // Handover item 3: a recorded doubt with no linked importer or distributor is a missing operator, not a duty that does not apply.
  await statement('DOUBT-NO-OP', 'art_18_2_importer_doubts_conformity_before_placing', true);
  await statement('DOUBT-NO-OP', 'art_19_3_distributor_doubts_conformity_before_making_available', true);
  await statement('TF-FAIR', 'art_4_4_shown_at_trade_fair_or_similar_event', true);
  await statement('TF-FAIR', 'art_4_4_visible_sign_and_not_for_sale_until_conformity', true);
  await statement('TF-NOSIGN', 'art_4_4_shown_at_trade_fair_or_similar_event', true);
  await statement('TF-NOSIGN', 'art_4_4_visible_sign_and_not_for_sale_until_conformity', false);
  const A58 = 'article_58_non_compliance'; const A60 = 'article_60_risk_although_compliant';
  await measure('O58-OK', { basis: A58, deadline: '2030-05-15', taken: '2030-05-10' });
  await measure('O58-LATE', { basis: A58, deadline: '2030-05-15', taken: '2030-05-20' });
  await measure('O58-OPEN', { basis: A58, deadline: '2030-05-15', taken: null });
  await measure('O58-FUTURE', { basis: A58, deadline: '2030-12-31', taken: null });
  await measure('O60-OK', { basis: A60, deadline: '2030-05-15', taken: '2030-05-01' });
  await measure('NO-ORDER', { basis: null, deadline: null, taken: '2030-05-01' });
  await request('RQ-IMP', 'importer', { on: '2030-05-05', completeness: 'complete' });
  await request('RQ-DIST', 'distributor', { on: '2030-06-20', completeness: 'complete' }); // later than 10 days: not a failure for a distributor
  await request('RQ-DIST-OPEN', 'distributor', null);
  await request('RQ-DIST-PARTIAL', 'distributor', { on: '2030-05-05', completeness: 'partial' }); // review R1 W1: a partial answer is not an overdue one
  await request('RQ-DIST-MIXED', 'distributor', null);
  await request('RQ-DIST-MIXED', 'distributor', { on: '2030-05-05', completeness: 'partial' });
  await evidenceFor('SUP-LIVE', null);
  await evidenceFor('SUP-OLD', 'superseded', 'SUP-2');
  // The run is a job of the assessor in v2. Its basis date (the instant the deadlines of this file are judged at) cannot be named in a request, so the job is
  // created through the service, as the equivalence test of the runs does, and its results are read from the route.
  const created = await runs.create(identity, { kind: 'selection', packagingIds: IDS }, { basisAt: '2030-06-01T12:00:00.000Z' });
  await drive(assessor);
  const done = await client.send(`/v2/assessment-runs/${created.id}`, { as: 'compliance_manager' });
  assert.equal(done.body.status, 'succeeded', JSON.stringify(done.body));
  const items = [];
  let cursor = null;
  do {
    const page = await client.send(`/v2/assessment-runs/${created.id}/results?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { as: 'compliance_manager' });
    assert.equal(page.status, 200, JSON.stringify(page.body).slice(0, 200));
    items.push(...page.body.items);
    cursor = page.body.nextCursor ?? null;
  } while (cursor);
  const out = { results: items };
  results = new Map(out.results.map((item) => [`${item.packagingId}|${item.ruleId}`, item]));
}

const outcome = (packagingId, ruleId) => {
  const found = results.get(`${packagingId}|${ruleId}`);
  assert.ok(found, `no result for ${packagingId} under ${ruleId}`);
  return found.outcome;
};

test('the whole package assesses every packaging without an error', async () => {
  await build();
  assert.ok(results.size >= IDS.length * 40, `results: ${results.size}`);
});

test('Article 12(8) statement: true PASS, false FAIL, none UNKNOWN', () => {
  assert.equal(outcome('ST-PASS', R.MARKS), 'PASS');
  assert.equal(outcome('ST-FAIL', R.MARKS), 'FAIL');
  assert.equal(outcome('ST-NONE', R.MARKS), 'UNKNOWN');
});

test('Articles 18(2) and 19(3): a recorded doubt with no linked importer or distributor is UNKNOWN, never NOT_APPLICABLE; no doubt stays NOT_APPLICABLE', () => {
  for (const rule of ['PPWR-ART18-2-IMPORTER-WITHHOLDS-UNTIL-CONFORMITY', 'PPWR-ART19-3-DISTRIBUTOR-WITHHOLDS-UNTIL-CONFORMITY']) {
    assert.equal(outcome('DOUBT-NO-OP', rule), 'UNKNOWN', rule);
    assert.equal(outcome('ST-NONE', rule), 'NOT_APPLICABLE', `${rule}: no doubt recorded, no operator: the duty does not arise`);
  }
});

test('Article 4(4): applies only where the showing at an event is recorded; the sign decides', () => {
  assert.equal(outcome('TF-FAIR', R.TRADE_FAIR), 'PASS');
  assert.equal(outcome('TF-NOSIGN', R.TRADE_FAIR), 'FAIL');
  assert.equal(outcome('ST-NONE', R.TRADE_FAIR), 'NOT_APPLICABLE');
});

test('Article 58(4) and 60(3): a measure ordered by the authority is judged against its deadline; no order is NOT_APPLICABLE', () => {
  assert.equal(outcome('O58-OK', R.ORDER58), 'PASS');
  assert.equal(outcome('O58-LATE', R.ORDER58), 'FAIL');
  assert.equal(outcome('O58-OPEN', R.ORDER58), 'FAIL', 'not taken and the deadline has passed');
  assert.equal(outcome('O58-FUTURE', R.ORDER58), 'UNKNOWN', 'not taken but not yet due');
  assert.equal(outcome('NO-ORDER', R.ORDER58), 'NOT_APPLICABLE');
  assert.equal(outcome('O60-OK', R.ORDER60), 'PASS');
  assert.equal(outcome('O60-OK', R.ORDER58), 'NOT_APPLICABLE', 'an Article 60 order is not read by the Article 58 rule');
});

test('acting role: the importer rule reads importer requests only; the distributor has no period', () => {
  assert.equal(outcome('RQ-IMP', R.IMPORTER_REQ), 'PASS');
  assert.equal(outcome('RQ-IMP', R.DIST_REQ), 'NOT_APPLICABLE');
  assert.equal(outcome('RQ-IMP', R.REP_REQ), 'NOT_APPLICABLE');
  assert.equal(outcome('RQ-DIST', R.DIST_REQ), 'PASS', 'answered after 10 days: the text sets no period for a distributor');
  assert.equal(outcome('RQ-DIST', R.IMPORTER_REQ), 'NOT_APPLICABLE');
  assert.equal(outcome('RQ-DIST-OPEN', R.DIST_REQ), 'UNKNOWN', 'unanswered is not a failure without a period');
});

test('a superseded evidence requirement (a supplier that no longer supplies) does not count as accepted evidence', async () => {
  const live = outcome('SUP-LIVE', R.SUPPLIER);
  const old = outcome('SUP-OLD', R.SUPPLIER);
  assert.notEqual(live, 'UNKNOWN', 'control: the current supplier\'s accepted file is read');
  assert.equal(old, 'UNKNOWN', 'the superseded requirement\'s file is not read');
});

test('review R1 W1: a distributor\'s partial answer, alone or beside an unanswered request, is UNKNOWN and never FAIL (no 10 days for a distributor)', () => {
  assert.equal(outcome('RQ-DIST-PARTIAL', R.DIST_REQ), 'UNKNOWN');
  assert.equal(outcome('RQ-DIST-MIXED', R.DIST_REQ), 'UNKNOWN');
});

test('review R1 W13: a packaging recorded as contact-sensitive without food contact is within Article 16(2); an unstated one is UNKNOWN, not NOT_APPLICABLE', () => {
  const rule = 'PPWR-ART16-2-CONTACT-SENSITIVE-DOCUMENTATION';
  assert.equal(outcome('CS-MEDICAL', rule), 'UNKNOWN', 'applies: no statement of the documentation is recorded');
  assert.notEqual(outcome('CS-MEDICAL', rule), 'NOT_APPLICABLE');
  assert.equal(outcome('ST-NONE', rule), 'UNKNOWN', 'neither food contact nor sensitivity is recorded: unknown, not "no"');
});

test('Article 12(1), fourth subparagraph (migration 080): the deposit label statement decides only for packaging stated as under a deposit system', () => {
  const rule = 'PPWR-ART12-1-DEPOSIT-LABEL-PLACED';
  assert.equal(outcome('DEP-OK', rule), 'PASS');
  assert.equal(outcome('DEP-NO', rule), 'FAIL');
  assert.equal(outcome('ST-NONE', rule), 'NOT_APPLICABLE');
  assert.equal(outcome('DEP-BROAD', rule), 'NOT_APPLICABLE', 'a deposit system that is not the system of Article 50(1) is outside the subparagraph (N3)');
});

test('review R1b point 2: Articles 10(4), 11(3), 14 and 26(2) - complete is PASS, an element not recorded is UNKNOWN with the gap named, never FAIL (R1c B1), no record is UNKNOWN', () => {
  const cases = [
    ['PPWR-ART10-4-MINIMISATION-DOCUMENTED', 'DOC-MIN-1', 'DOC-MIN-2', 'DOC-MIN-0'],
    ['PPWR-ART11-3-REUSE-COMPLIANCE-DEMONSTRATED', 'DOC-RC-1', 'DOC-RC-2', 'DOC-RC-0'],
    ['PPWR-ART14-2-CLAIMS-DEMONSTRATED-IN-DOCUMENTATION', 'DOC-CL-1', 'DOC-CL-2', null],
    ['PPWR-ART26-2-SYSTEM-DESCRIPTION-IN-DOCUMENTATION', 'DOC-SYS-1', 'DOC-SYS-2', 'DOC-SYS-0'],
  ];
  for (const [rule, pass, fail, none] of cases) {
    assert.equal(outcome(pass, rule), 'PASS', `${rule} ${pass}`);
    assert.equal(outcome(fail, rule), 'UNKNOWN', `${rule} ${fail}: a gap in the record is not a finding`);
    if (none) assert.equal(outcome(none, rule), 'UNKNOWN', `${rule} ${none}: no record is not a finding`);
  }
  assert.equal(outcome('DOC-MIN-1', 'PPWR-ART14-2-CLAIMS-DEMONSTRATED-IN-DOCUMENTATION'), 'NOT_APPLICABLE', 'no claim stands');
  assert.equal(outcome('ST-NONE', 'PPWR-ART11-3-REUSE-COMPLIANCE-DEMONSTRATED'), 'NOT_APPLICABLE', 'not reusable');
});

test('review R1b point 2: the technical document names the same gaps the rules find', async () => {
  const { generateTechnicalDocumentation } = await import('@openppwr/dossier/technical-documentation');
  const operator = randomUUID();
  await sql(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,postal_code,city,country_code,created_by) VALUES ($1,$2,'Fictional Maker','Street 1','10115','Berlin','DE',$3)`, [tenantId, operator, recordedBy]);
  await sql(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,'manufacturer',$3)`, [tenantId, operator, recordedBy]);
  for (const id of ['DOC-MIN-1', 'DOC-MIN-2', 'DOC-MIN-0']) {
    await sql(`INSERT INTO technical_documentation (tenant_id,id,packaging_id,version,manufacturer_operator_id,general_description,recorded_by) VALUES ($1,gen_random_uuid(),$2,1,$3,'General',$4)`, [tenantId, id, operator, recordedBy]);
  }
  await withTenantTransaction(pool, { tenantId, actorId: recordedBy }, async (client) => {
    const docOf = async (id, locale) => generateTechnicalDocumentation(client, { packagingId: id, locale, generatedAt: '2030-06-01T12:00:00.000Z' });
    const refs = (doc) => doc.gaps.map((gap) => gap.ref).filter((ref) => ref.startsWith('Article 10(4)'));
    assert.deepEqual(refs(await docOf('DOC-MIN-1', 'en')), [], 'complete: no Article 10(4) gap');
    assert.deepEqual(refs(await docOf('DOC-MIN-2', 'en')), ['Article 10(4), point (a)'], 'point (a) is named as a gap');
    assert.deepEqual(refs(await docOf('DOC-MIN-0', 'en')), [], 'no record: shown, not a gap');
    for (const locale of ['pl', 'de']) assert.ok((await docOf('DOC-MIN-2', locale)).items.some((item) => item.ref === 'Article 10(4), point (a)' && item.status === 'MISSING' && item.label.length > 30), locale);
  });
});
