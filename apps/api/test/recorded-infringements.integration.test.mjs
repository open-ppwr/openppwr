// A shortfall of an ended year recorded as a stated infringement (Article 7, decision D-AI-113; migration 125; src/recorded-infringements.mjs).
//
// The rules are synthetic: the duty of Article 7(1) starts in 2030, and no year from then on has ended on the clock of the database. The check "the duty
// of 7(1) is reached" is FAIL for any ended year before 2030, which gives a plant and year with a real FAIL today without a figure or a threshold.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/recorded-infringements.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { tokenHash, withTenantTransaction } from '@openppwr/database';
import { compareWithDatabase } from '../../../packages/dossier/src/v2/database-compare.mjs';
import { dossierPdfLines2 } from '../../../packages/dossier/src/v2/build.mjs';
import { createAssessmentRuns } from '../src/assessment-run-service.mjs';
import { drive, getRun, request, startRunHarness } from './assessment-runs-harness.mjs';

const legal = (article) => ({ act: 'Regulation (EU) 2025/40', article, paragraph: '1', url: 'https://eur-lex.europa.eu/eli/reg/2025/40/oj' });
const rule = (ruleId, { article = 'Article 7', version = '1.0.0', input = 'subject.recycledContentDutyReached71' } = {}) => ({
  ruleId, version, subjectKind: 'plant_year', sourceReference: 'Synthetic rule for a test; not a statement of law.', legalBasis: legal(article), publicationDate: '2025-01-22',
  effectiveFrom: '2026-08-12', lifecycleStatus: 'draft', reviewerStatus: 'requires_human_regulatory_review', requiredEvidence: [], requiredInputs: [input], applicability: { countries: [] },
  checks: [{ id: 'check', input, operator: 'eq', value: true, explanationKey: 'assessment.recycled_content.minimum' }], explanationKeys: ['assessment.recycled_content.minimum'],
});
const SHORTFALL = 'TEST-A7-SHORTFALL';
const OTHER_ARTICLE = 'TEST-A44-PLANT';
const NOT_ESTABLISHED = 'TEST-A7-UNKNOWN';
const packageOf = (rules, version) => ({ schemaVersion: 'rule-package-2', packageId: 'infringement-test', packageVersion: version, issuer: 'test', issuedAt: '2026-12-23T00:00:00.000Z', jurisdiction: 'EU', rules });

let h;
let operatorId;
before(async () => {
  h = await startRunHarness('api-recorded-infringements', { fixtureRule: false });
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: packageOf([
    rule(SHORTFALL), rule(OTHER_ARTICLE, { article: 'Article 44' }), rule(NOT_ESTABLISHED, { input: 'subject.recycledContentAverage71A' }),
  ], '1') });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  operatorId = h.operators.producer;
  await h.admin(`INSERT INTO manufacturing_plants (tenant_id,id,operator_id,plant_code,country_code,recorded_by) VALUES ($1,gen_random_uuid(),$2,'P-1','DE',$3)`, [h.tenantId, operatorId, h.actorId]);
  await h.admin(`INSERT INTO packaging_plant_production (tenant_id,id,packaging_id,plant_code,calendar_year,units_produced,recorded_by) SELECT $1,gen_random_uuid(),id,'P-1',2025,1000,$2 FROM packaging WHERE tenant_id=$1`, [h.tenantId, h.actorId]);
});
after(async () => { await h?.stop(); });

const assess = async () => {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  assert.equal((await getRun(h, created.body.id)).status, 'succeeded');
};
const freeze = async () => {
  const created = await h.json('/v2/review-freeze-runs', { method: 'POST', body: {} });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  return (await h.json(`/v2/review-freeze-runs/${created.body.id}`)).body;
};
const record = (ruleId, extra = {}, as = 'compliance_manager') => h.json('/v2/recorded-infringements', { method: 'POST', as,
  body: { operatorId, plantCode: 'P-1', year: 2025, ruleId, note: 'The minimum was not reached in the year.', actions: 'A second source of recyclate is contracted.', ...extra } });
const blockers = async () => (await h.admin(`SELECT kind, rule_id FROM openppwr_review_blockers($1, now()) ORDER BY 1, 2`, [h.tenantId])).rows.map((row) => `${row.kind}:${row.rule_id}`);
const outcomes = async () => Object.fromEntries((await h.admin(`SELECT a.rule_id, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id=a.tenant_id AND r.assessment_id=a.id WHERE a.tenant_id=$1 AND a.status='completed' AND a.subject_kind='plant_year'`, [h.tenantId])).rows.map((row) => [row.rule_id, row.outcome]));

test('1. control: an ended year with a FAIL blocks the review by its result and its gap', async () => {
  await assess();
  assert.deepEqual(await outcomes(), { [SHORTFALL]: 'FAIL', [OTHER_ARTICLE]: 'FAIL', [NOT_ESTABLISHED]: 'UNKNOWN' });
  const before = await blockers();
  for (const expected of [`outcome:${SHORTFALL}`, `gap:${SHORTFALL}`]) assert.ok(before.includes(expected), before.join());
  assert.equal((await freeze()).status, 'refused');
});

test('2. who and what: roles without the permission, another article, an UNKNOWN, a missing result and malformed requests are refused', async () => {
  for (const as of ['packaging_editor', 'read_only_auditor', 'evidence_reviewer']) assert.equal((await record(SHORTFALL, {}, as)).status, 404, as);
  assert.equal((await record(SHORTFALL, {}, 'supplier_user')).status, 404);
  const refused = async (response, code) => { assert.equal(response.status, 422, JSON.stringify(response.body)); assert.equal(response.body.error.code, code); };
  await refused(await record(OTHER_ARTICLE), 'RECORDED_INFRINGEMENT_RULE_NOT_ELIGIBLE');
  await refused(await record(NOT_ESTABLISHED), 'RECORDED_INFRINGEMENT_RESULT_NOT_FAIL');
  await refused(await record(SHORTFALL, { year: 2024 }), 'RECORDED_INFRINGEMENT_NO_RESULT');
  await refused(await record(SHORTFALL, { note: '   ' }), 'RECORDED_INFRINGEMENT_FIELD_INVALID');
  await refused(await record(SHORTFALL, { assessmentId: operatorId }), 'RECORDED_INFRINGEMENT_FIELD_INVALID');
  assert.equal((await h.admin('SELECT count(*)::int AS n FROM recorded_infringements WHERE tenant_id=$1', [h.tenantId])).rows[0].n, 0);
});

test('3. neither service can write a record, the application cannot change one, and the database judges a direct insert', async () => {
  const insert = `INSERT INTO recorded_infringements (tenant_id,id,subject_kind,subject,subject_key,rule_id,rule_version,assessment_id,input_snapshot,note,actions,recorded_by)
    VALUES ($1,gen_random_uuid(),'plant_year','{}',$2,$3,'',gen_random_uuid(),'{}','n','a',$4)`;
  const parameters = (ruleId) => [h.tenantId, [operatorId, 'P-1', 2025].join('\u001f'), ruleId, h.actorId];
  const as = (pool, sql, values) => withTenantTransaction(pool, { tenantId: h.tenantId, actorId: h.actorId }, (client) => client.query(sql, values));
  for (const pool of [h.verifierPool, h.assessorPool]) await assert.rejects(as(pool, insert, parameters(SHORTFALL)), { code: '42501' });
  await assert.rejects(as(h.pool, insert, parameters(NOT_ESTABLISHED)), /RESULT_NOT_FAIL/u);
  await assert.rejects(as(h.pool, insert, parameters(OTHER_ARTICLE)), /RULE_NOT_ELIGIBLE/u);
  await assert.rejects(as(h.pool, 'UPDATE recorded_infringements SET note = $1', ['x']), { code: '42501' });
  await assert.rejects(as(h.pool, 'DELETE FROM recorded_infringements', []), { code: '42501' });
});

test('4. the record takes only its own FAIL and gap out of what blocks; the result stays FAIL and every other blocker stays', async () => {
  const before = await blockers();
  const response = await record(SHORTFALL);
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(response.body.effective, true);
  const after = await blockers();
  assert.deepEqual(after, before.filter((entry) => !entry.endsWith(`:${SHORTFALL}`)));
  assert.ok(after.includes(`outcome:${OTHER_ARTICLE}`) && after.includes(`outcome:${NOT_ESTABLISHED}`), after.join());
  assert.equal((await outcomes())[SHORTFALL], 'FAIL');
  assert.equal((await freeze()).status, 'refused', 'the other findings still block');
  const audit = (await h.admin(`SELECT payload FROM audit_events WHERE tenant_id=$1 AND action='recorded_infringement.recorded'`, [h.tenantId])).rows;
  assert.equal(audit.length, 1);
  assert.doesNotMatch(JSON.stringify(audit[0].payload), /recyclate|minimum/u, 'free text is not copied into the audit chain');
});

test('5. with the other findings gone the review is frozen and the dossier shows the record openly; a review without it is refused', async () => {
  // The two other rules are withdrawn: what is left is the recorded year.
  await h.admin(`UPDATE rule_versions SET lifecycle_status='withdrawn' WHERE tenant_id=$1 AND rule_id = ANY($2)`, [h.tenantId, [OTHER_ARTICLE, NOT_ESTABLISHED, 'OPENPPWR-DEMO-RC']]);
  await assess();
  assert.deepEqual(await blockers(), [], 'the record still has effect after the year was assessed again with the same figures');
  const done = await freeze();
  assert.equal(done.status, 'succeeded', JSON.stringify(done));
  const snapshot = (await h.admin('SELECT snapshot FROM review_snapshots WHERE tenant_id=$1 AND id=$2', [h.tenantId, done.snapshotId])).rows[0].snapshot;
  assert.equal(snapshot.recordedInfringements.length, 1);
  assert.equal(snapshot.recordedInfringements[0].note, 'The minimum was not reached in the year.');
  assert.equal(snapshot.assessments.find((item) => item.ruleId === SHORTFALL).outcome, 'FAIL');
  const lines = dossierPdfLines2(snapshot).join('\n');
  assert.match(lines, /Stated infringements \(recycled content, Article 7\)/u);
  assert.match(lines, /FAIL \| stated infringement/u);
  assert.match(lines, /A second source of recyclate is contracted\./u);
  const dossier = await h.json(`/v2/review-snapshots/${done.snapshotId}/dossier`, { method: 'POST', body: {} });
  assert.equal(dossier.status, 201, JSON.stringify(dossier.body));
  const sections = { recordedInfringements: 'digest of the record of the freeze' };
  const left = { ...snapshot };
  delete left.recordedInfringements;
  assert.ok(compareWithDatabase(left, { sections }).some((item) => item.id === 'recordedInfringements'), 'a review that leaves the record out differs from the freeze');
});

test('6. a new version of the rule ends the effect of the record', async () => {
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: packageOf([rule(SHORTFALL, { version: '1.1.0' })], '2') });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  await assess();
  assert.ok((await blockers()).includes(`outcome:${SHORTFALL}`));
  const list = await h.json('/v2/recorded-infringements', { as: 'read_only_auditor' });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items.map((item) => item.effective), [false]);
  assert.equal((await record(SHORTFALL)).status, 201, 'it is recorded again for the new result');
  assert.ok(!(await blockers()).includes(`outcome:${SHORTFALL}`));
});

test('7. a year that has not ended on the clock of the database cannot be recorded, whatever instant a run was assessed for', async () => {
  await h.admin(`INSERT INTO packaging_plant_production (tenant_id,id,packaging_id,plant_code,calendar_year,units_produced,recorded_by) SELECT $1,gen_random_uuid(),id,'P-1',$3,10,$2 FROM packaging WHERE tenant_id=$1 LIMIT 1`, [h.tenantId, h.actorId, new Date().getUTCFullYear()]);
  const runs = createAssessmentRuns({ pool: h.pool, withTenantTransaction });
  const identity = { tenantId: h.tenantId, actorId: h.actorId, credentialHash: tokenHash(h.identities.compliance_manager.token) };
  const created = await runs.create(identity, { kind: 'full' }, { basisAt: new Date(Date.UTC(new Date().getUTCFullYear() + 1, 5, 1)).toISOString() });
  await drive(h.assessor());
  assert.equal((await getRun(h, created.id)).status, 'succeeded');
  const refused = await record(SHORTFALL, { year: new Date().getUTCFullYear() });
  assert.equal(refused.body.error.code, 'RECORDED_INFRINGEMENT_YEAR_NOT_ENDED', JSON.stringify(refused.body));
});
