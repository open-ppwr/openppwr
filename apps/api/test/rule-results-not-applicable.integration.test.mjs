// A rule that does not apply to a packaging leaves a NOT_APPLICABLE result about the packaging with the reason; a packaging with no market recorded at all stays UNKNOWN.
//
// The packaging PKG-A is recorded on one market (Germany) and has withdrawn from it: it is not "a packaging without a market". PKG-B has no market at all (control).
// PKG-C is on a market outside the Union with no producer. The review must be completable for the first and the last.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/rule-results-not-applicable.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { withTenantTransaction } from '@openppwr/database';
import { reviewReadiness } from '../src/review-readiness.mjs';
import { drive, getRun, request } from './assessment-runs-harness.mjs';
import { RULES, startSubjectHarness } from './assessment-subjects-harness.mjs';

const MARKET_RULE = 'SUBJ-PACKAGING-MARKET-RECYCLED';
const OPERATOR_RULE = 'SUBJ-OPERATOR-MARKET-REGISTERED';
let h;
before(async () => {
  h = await startSubjectHarness('api-rule-results-na', { rules: [RULES.operatorMarket, RULES.packagingMarket, RULES.packaging, RULES.fixtureSuccessor], status: 'registered', count: 1 });
  await h.admin("UPDATE packaging SET packaging_type = 'sales', recycled_content_pct = 40, country = NULL WHERE tenant_id = $1 AND id IN ('PKG-A','PKG-B','PKG-C')", [h.tenantId]);
  const insert = (id, country, withdrawn) => h.admin(
    `INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,withdrawn_on,origin,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'first_market',DATE '2026-09-01',$4,'recorded',$5)`,
    [h.tenantId, id, country, withdrawn, h.actorId]);
  await insert('PKG-A', 'DE', '2026-10-01');
  await insert('PKG-C', 'CH', null);
});
after(async () => { await h?.stop(); });

const run = async () => {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  assert.equal((await getRun(h, created.body.id)).status, 'succeeded');
};
const aboutPackaging = async (packagingId, ruleId) => (await h.admin(
  `SELECT r.outcome, r.explanation, r.missing_inputs FROM assessments a JOIN assessment_results r ON r.tenant_id=a.tenant_id AND r.assessment_id=a.id
    WHERE a.tenant_id=$1 AND a.subject_kind='packaging' AND a.packaging_id=$2 AND a.rule_id=$3 AND a.status='completed' ORDER BY a.evaluated_at DESC, a.id DESC LIMIT 1`, [h.tenantId, packagingId, ruleId])).rows[0] ?? null;

test('withdrawn from every market: NOT_APPLICABLE with the reason; never recorded on a market: UNKNOWN naming the market', async () => {
  await run();
  const left = await aboutPackaging('PKG-A', MARKET_RULE);
  assert.equal(left.outcome, 'NOT_APPLICABLE');
  assert.equal(left.explanation[0].code, 'market_withdrawn');
  assert.deepEqual(left.missing_inputs, []);
  const never = await aboutPackaging('PKG-B', MARKET_RULE);
  assert.equal(never.outcome, 'UNKNOWN', 'control');
  assert.deepEqual(never.missing_inputs, ['market']);
});

test('a producer rule: outside the Union and withdrawn give a result about the packaging with the reason, a Union market without a producer stays UNKNOWN', async () => {
  const outside = await aboutPackaging('PKG-C', OPERATOR_RULE);
  assert.equal(outside.outcome, 'NOT_APPLICABLE');
  assert.equal(outside.explanation[0].code, 'market_outside_union');
  const left = await aboutPackaging('PKG-A', OPERATOR_RULE);
  assert.equal(left.outcome, 'NOT_APPLICABLE');
  assert.equal(left.explanation[0].code, 'market_withdrawn');
  const none = await aboutPackaging('PKG-B', OPERATOR_RULE);
  assert.equal(none.outcome, 'UNKNOWN', 'control: no market at all');
});

test('the review does not wait for a packaging that has left all markets or is outside the Union', async () => {
  const readiness = await withTenantTransaction(h.pool, { tenantId: h.tenantId, actorId: h.actorId }, (client) => reviewReadiness(client));
  const waitingFor = new Set(readiness.missing.map((item) => item.packagingId));
  assert.equal(waitingFor.has('PKG-A'), false);
  assert.equal(waitingFor.has('PKG-C'), false);
});
