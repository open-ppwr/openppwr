import assert from 'node:assert/strict';
import test from 'node:test';
import { computeEnvironmentalClaims } from '../src/index.mjs';

const claim = (declaredBeyondMinimum) => ({ declaredBeyondMinimum, createdAt: '2026-01-01T00:00:00Z' });

test('Article 14: a claim with no statement beyond the minimum is not known; none recorded as not beyond is zero only when every claim states', () => {
  assert.equal(computeEnvironmentalClaims({ claims: [claim(null)] }).declaredNotBeyondMinimumCount, null);
  assert.equal(computeEnvironmentalClaims({ claims: [claim(true), claim(undefined)] }).declaredNotBeyondMinimumCount, null);
  assert.equal(computeEnvironmentalClaims({ claims: [claim(true)] }).declaredNotBeyondMinimumCount, 0);
  // A recorded statement of "not beyond" is the violation, beside an empty field and without any review.
  assert.equal(computeEnvironmentalClaims({ claims: [claim(false), claim(null)] }).declaredNotBeyondMinimumCount, 1);
  assert.equal(computeEnvironmentalClaims({ claims: [claim(false)], reviews: [] }).declaredNotBeyondMinimumCount, 1);
});
