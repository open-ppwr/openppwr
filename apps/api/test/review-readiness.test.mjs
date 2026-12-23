import assert from 'node:assert/strict';
import test from 'node:test';
import { READINESS_LIST_LIMIT, labelHistoricalRules, readinessError, readinessRefusal } from '../src/review-readiness.mjs';

const base = { packagingCount: 100, inForce: [{ ruleId: 'R', version: '1.0.0' }], noRulesInForce: false, required: [{ ruleId: 'R', version: '1.0.0' }], expectedAssessments: 100, missing: [], blockingOutcomes: [], openGaps: [] };

test('a ready tenant raises nothing; each failing condition names its code', () => {
  assert.equal(readinessError(base), null);
  assert.equal(readinessError({ ...base, openGaps: [{ id: 'G' }] }), 'READY_FOR_REVIEW_BLOCKED');
  assert.equal(readinessError({ ...base, missing: [{}] }), 'READY_FOR_REVIEW_INCOMPLETE');
  assert.equal(readinessError({ ...base, blockingOutcomes: [{}] }), 'READY_FOR_REVIEW_INCOMPLETE');
  assert.equal(readinessError({ ...base, stale: [{ packagingId: 'P-1' }] }), 'READY_FOR_REVIEW_STALE', 'a result older than a change to its data does not freeze');
  assert.equal(readinessError({ ...base, stale: [{ packagingId: 'P-1' }], openGaps: [{ id: 'G' }] }), 'READY_FOR_REVIEW_BLOCKED', 'the gap is named first');
  assert.equal(readinessError({ ...base, stale: undefined }), null, 'a readiness that carries no staleness list is not stale');
  assert.equal(readinessRefusal({ ...base, stale: [{ packagingId: 'P-1' }] }).staleAssessments.count, 1);
  assert.equal(readinessRefusal(base).staleAssessments.count, 0);
  assert.equal(readinessError({ ...base, packagingCount: 0 }), 'READY_FOR_REVIEW_INCOMPLETE');
  assert.equal(readinessError({ ...base, required: [], noRulesInForce: true }), 'READY_FOR_REVIEW_INCOMPLETE', 'silence is not a complete review');
});

test('the refusal keeps exact counts and cuts each list to a readable length', () => {
  const missing = Array.from({ length: 500 }, (_, index) => ({ packagingId: `P-${index}`, ruleId: 'R', ruleVersion: '1.0.0' }));
  const refusal = readinessRefusal({ ...base, missing });
  assert.equal(refusal.missingAssessments.count, 500);
  assert.equal(refusal.missingAssessments.items.length, READINESS_LIST_LIMIT);
  assert.equal(refusal.missingAssessments.truncated, true);
  assert.equal(readinessRefusal({ ...base, missing: missing.slice(0, 3) }).missingAssessments.truncated, false);
});

test('historical labelling keeps every entry, counts per rule version and is language specific', () => {
  const standingOf = (ruleId, version) => (ruleId === 'OLD' ? { standing: 'historical', reason: 'superseded', supersededBy: '2.0.0' } : { standing: 'in_force', reason: null, supersededBy: null });
  const assessments = [{ ruleId: 'OLD', ruleVersion: '1.0.0', outcome: 'FAIL' }, { ruleId: 'NEW', ruleVersion: '1.0.0', outcome: 'PASS' }];
  const gaps = [{ rule_id: 'OLD', rule_version: '1.0.0', status: 'open' }, { rule_id: 'OLD', rule_version: '1.0.0', status: 'closed' }];
  const out = {};
  for (const locale of ['en', 'pl', 'de']) {
    const labelled = labelHistoricalRules({ readiness: { standingOf }, assessments, gaps, locale });
    assert.equal(labelled.assessments.length, 2);
    assert.equal(labelled.gaps.length, 2, 'nothing is dropped');
    assert.deepEqual(labelled.warnings.map((item) => [item.ruleId, item.reason, item.supersededByVersion, item.assessmentCount, item.gapCount, item.openGapCount]), [['OLD', 'superseded', '2.0.0', 1, 2, 1]]);
    assert.match(labelled.warnings[0].message, /2\.0\.0/u);
    out[locale] = labelled.warnings[0].message;
  }
  assert.equal(new Set(Object.values(out)).size, 3, 'three different languages');
  assert.deepEqual(assessments[0], { ruleId: 'OLD', ruleVersion: '1.0.0', outcome: 'FAIL' }, 'inputs are not mutated');
});
