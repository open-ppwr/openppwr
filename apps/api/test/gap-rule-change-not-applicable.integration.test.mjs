// A rule whose subject changes with a new rule package supersedes the gaps of the old subject, also when some packagings have a result "does not apply" with a reason
// (a market outside the Union, a market that is not the first one). Such a result is about the packaging but says only that the packaging has no subject to be judged
// as; it does not count as the rule still judging packagings. Control: a packaging that is judged keeps the gap of its kind (the guard still refuses it).
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/gap-rule-change-not-applicable.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ageInputChanges, drive, request } from './assessment-runs-harness.mjs';
import { freezeReview } from './v2-client.mjs';
import { RULES, rulePackage, startSubjectHarness } from './assessment-subjects-harness.mjs';

const RULE = 'SUBJ-PACKAGING-RECYCLED';
let h;
before(async () => { h = await startSubjectHarness('api-gap-rule-change', { count: 3 }); });
after(async () => { await h?.stop(); });

const run = async () => {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  const done = (await h.json(`/v2/assessment-runs/${created.body.id}`)).body;
  assert.equal(done.status, 'succeeded', JSON.stringify(done));
  return done;
};
const addPackaging = async (id, country, role) => {
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct) VALUES ($1,$2,$2,'sales',NULL,'SUP-1',40)`, [h.tenantId, id]);
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,origin,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4,DATE '2026-09-01','recorded',$5)`, [h.tenantId, id, country, role, h.actorId]);
};
const resultCodes = async (packagingId) => (await h.admin(
  `SELECT r.explanation -> 0 ->> 'code' AS code FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
    WHERE a.tenant_id = $1 AND a.subject_kind = 'packaging' AND a.packaging_id = $2 AND a.rule_id = '${RULE}' AND a.status = 'completed' ORDER BY a.evaluated_at DESC, a.id DESC LIMIT 1`, [h.tenantId, packagingId])).rows[0]?.code;

test('1. package 2 judges the producer: the gaps of package 1 are superseded, the run succeeds, the review is not held by them', async () => {
  await h.admin('UPDATE packaging SET recycled_content_pct = 10 WHERE tenant_id = $1 AND id = $2', [h.tenantId, 'PS-001']);
  await addPackaging('PS-CH', 'CH', 'first_market');
  await addPackaging('PS-NEXT', 'DE', 'subsequent_market');
  await ageInputChanges(h);
  await run();
  const oldGap = (await h.admin("SELECT id, status FROM gaps WHERE tenant_id = $1 AND packaging_id = 'PS-001' AND rule_id = $2 AND subject_kind = 'packaging'", [h.tenantId, RULE])).rows[0];
  assert.ok(oldGap && oldGap.status === 'open', 'control: package 1 left an open gap');
  const successor = { ...RULES.operatorMarket, ruleId: RULE, version: '2.0.0' };
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: rulePackage([successor], '2') });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  await ageInputChanges(h);
  await run();
  // the packagings with a reason are in the data (control: the test would not catch the defect without them)
  assert.equal(await resultCodes('PS-CH'), 'market_outside_union');
  assert.ok(['not_a_first_market', 'subject_unassigned'].includes(await resultCodes('PS-NEXT')), 'the packaging on a later market has no producer to be judged with');
  const after = (await h.admin('SELECT status FROM gaps WHERE id = $1', [oldGap.id])).rows[0];
  assert.equal(after.status, 'superseded');
  const readiness = await freezeReview(h.client, h.assessor(), { locale: 'en' });
  assert.ok(!JSON.stringify(readiness.body).includes(oldGap.id), 'the superseded gap does not block the review');
});
