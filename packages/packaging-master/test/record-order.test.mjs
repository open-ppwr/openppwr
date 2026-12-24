import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeEnvironmentalClaims, instantMicros, recordInstant } from '../src/index.mjs';

// One review and one claim, 1 microsecond apart, in both orders; the Dates the driver would hand over are equal.
const review = (text) => ({ reviewed_at: new Date(text.slice(0, 23) + 'Z'), reviewed_at_us: String(instantMicros(text)) });
const claim = (text) => ({ created_at: new Date(text.slice(0, 23) + 'Z'), created_at_us: String(instantMicros(text)), declared_beyond_minimum: true, minimum_requirement_reference: 'x', criterion_or_method_reference: 'y', scope: 'packaging_unit' });

test('instantMicros reads microseconds from every form the database and the driver give', () => {
  assert.equal(instantMicros('2026-12-23T04:00:00.123456Z'), instantMicros('2026-12-23 05:00:00.123456+01'));
  assert.equal(instantMicros('2026-12-23T04:00:00.123457Z') - instantMicros('2026-12-23T04:00:00.123456Z'), 1n);
  assert.equal(instantMicros(new Date('2026-12-23T04:00:00.123Z')), instantMicros('2026-12-23T04:00:00.123Z'));
  assert.equal(instantMicros(String(instantMicros('2026-12-23T04:00:00.000001Z'))), instantMicros('2026-12-23T04:00:00.000001Z'));
  assert.equal(instantMicros('not a date'), null);
  assert.equal(instantMicros(undefined), null);
  assert.equal(recordInstant({ created_at_us: '1766462400123456', created_at: new Date(5) }, 'createdAt', 'created_at'), 1766462400123456n, 'the figure from the database wins over the Date');
});

test('a claim one microsecond after the review makes it stale, one microsecond before it does not, a tie is UNKNOWN (both orders)', () => {
  const base = '2026-12-23T04:00:00.123456Z';
  const after = '2026-12-23T04:00:00.123457Z';
  const before = '2026-12-23T04:00:00.123455Z';
  // Control that the test can fail: as Dates the three instants are the same millisecond, so the comparison the code used to make cannot tell them apart.
  assert.equal(new Date(base).valueOf(), new Date(after).valueOf());
  assert.equal(new Date(base).valueOf(), new Date(before).valueOf());
  const figures = (reviewAt, claimAt) => computeEnvironmentalClaims({ claims: [claim(claimAt)], reviews: [review(reviewAt)] });
  assert.equal(figures(base, after).status, 'REVIEW_STALE', 'recorded after the review: the review does not cover it');
  assert.equal(figures(base, after).reviewed, null);
  assert.notEqual(figures(base, before).status, 'REVIEW_STALE', 'recorded before the review: the review covers it');
  assert.equal(figures(base, before).claimCount, 1);
  assert.equal(figures(base, base).status, 'REVIEW_STALE', 'recorded in the same microsecond: not shown to be earlier, so UNKNOWN');
  // The other order: the claim first, the review a microsecond later, and the reverse.
  assert.notEqual(figures(after, base).status, 'REVIEW_STALE');
  assert.equal(figures(before, base).status, 'REVIEW_STALE');
});

test('a withdrawal in the microsecond after the review makes it stale, one before does not', () => {
  const base = '2026-12-23T04:00:00.123456Z';
  const change = (text) => ({ changed_at: new Date(text.slice(0, 23) + 'Z'), changed_at_us: String(instantMicros(text)) });
  assert.equal(computeEnvironmentalClaims({ claims: [], reviews: [review(base)], changes: [change('2026-12-23T04:00:00.123457Z')] }).status, 'REVIEW_STALE');
  assert.notEqual(computeEnvironmentalClaims({ claims: [], reviews: [review(base)], changes: [change('2026-12-23T04:00:00.123455Z')] }).status, 'REVIEW_STALE');
});
