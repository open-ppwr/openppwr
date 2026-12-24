// The items of the lists of results and gaps and the search text: pure, no database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessmentItem, gapItem, likePattern, readResultFilters, readSearch } from '../src/assessments-v2-routes.mjs';

const base = { id: '11111111-1111-4111-8111-111111111111', subject_kind: 'packaging', subject: { packagingId: 'P1' }, packaging_id: 'P1', packaging_name: 'Box', rule_id: 'PPWR-ART18-6-X', rule_version: '1',
  status: 'completed', outcome: 'FAIL', evaluated_at: new Date('2026-12-01T00:00:00Z'), explanation: [{ code: 'x', message: 'm' }], missing_inputs: ['derived.heavyMetalsLimitSatisfied'], missing_evidence: [], evidence_ids: [] };

test('the days since identified and the explanation are in the item of a result and of a gap', () => {
  assert.equal(assessmentItem({ ...base, days_since_identified: 12 }, 'en').daysSinceIdentified, 12);
  assert.equal(assessmentItem(base, 'en').daysSinceIdentified, null, 'no count is null, not zero');
  assert.deepEqual(JSON.parse(assessmentItem(base, 'en').explanationJson), base.explanation);
  const gap = gapItem({ ...base, id: 'GAP-000000000000000000000000', deduplication_key: 'k', current_assessment_id: base.id, owner_id: null, remediation_notes: null, remediation_evidence_ids: [], history: [], created_at: new Date(), days_since_identified: 3 }, 'en');
  assert.equal(gap.daysSinceIdentified, 3);
  assert.deepEqual(JSON.parse(gap.explanationJson), base.explanation);
  assert.equal(gapItem({ ...base, id: 'GAP-000000000000000000000000', deduplication_key: 'k', current_assessment_id: null, remediation_evidence_ids: [], history: [], created_at: new Date() }, 'en').daysSinceIdentified, null);
});

test('the sum of heavy metals over the limit reaches the label of the missing input', () => {
  const plain = assessmentItem(base, 'en').missingInputs;
  const over = assessmentItem({ ...base, metals_sum_exceeds_limit: true }, 'en').missingInputs;
  assert.equal(plain[0].note, undefined, 'control: without the flag there is no note');
  assert.equal(typeof over[0].note, 'string', 'the note says the sum is over the limit');
});

test('search text: trimmed, 1 to 100 characters; LIKE characters are escaped', () => {
  assert.equal(readSearch(undefined), null);
  assert.equal(readSearch('  box '), 'box');
  assert.throws(() => readSearch(''), (error) => error.status === 400);
  assert.throws(() => readSearch('   '), (error) => error.status === 400);
  assert.throws(() => readSearch('x'.repeat(101)), (error) => error.status === 400);
  assert.throws(() => readSearch(['a', 'b']), (error) => error.status === 400);
  assert.equal(readSearch('x'.repeat(100)).length, 100);
  assert.equal(likePattern('50%_\\'), '%50\\%\\_\\\\%');
  assert.equal(likePattern('box'), '%box%', 'control: a plain word is only wrapped');
});

test('the filters read q and supplierId', () => {
  const filters = readResultFilters({ q: 'abc', supplierId: 'SUP-1' });
  assert.equal(filters.q, 'abc');
  assert.equal(filters.supplierId, 'SUP-1');
  assert.throws(() => readResultFilters({ supplierId: 'bad value!' }), (error) => error.status === 400);
});
