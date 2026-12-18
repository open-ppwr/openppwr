// The one test this package had asserted a Polish string literal as the status, which is how the locale
// defect below survived: the test agreed with the defect by construction.

import assert from 'node:assert/strict';
import test from 'node:test';
import { RECONCILIATION_STATUSES, reconcile } from '../src/index.mjs';

test('a run whose outcomes account for every source record is reconciled', () => {
  const result = reconcile({ sourceCount: 10, accepted: 7, rejected: 2, duplicate: 1 });
  assert.equal(result.status, 'RECONCILED');
  assert.equal(result.unaccounted, 0);
  assert.equal(result.reconciled, 7, 'reconciled is what arrived and was taken');
});

test('reconciled is not accepted minus the failures', () => {
  // The previous arithmetic returned `accepted - rejected - dlq`, subtracting records from a bucket they
  // were never in: 10 accepted with 3 rejected reported 7, describing neither the accepted rows nor the
  // total.
  assert.equal(reconcile({ sourceCount: 13, accepted: 10, rejected: 3 }).reconciled, 10);
});

test('a record the source sent and no bucket holds is reported, with its direction', () => {
  const missing = reconcile({ sourceCount: 10, accepted: 7 });
  assert.equal(missing.unaccounted, 3, 'three records went in and came out nowhere');
  assert.equal(missing.status, 'VARIANCE');

  const surplus = reconcile({ sourceCount: 5, accepted: 7 });
  assert.equal(surplus.unaccounted, -2, 'more outcomes than source records is a different fault');
  assert.equal(surplus.status, 'VARIANCE');
});

test('the status is a code, never a sentence in one language', () => {
  // Every user-visible string in this product goes through the EN/PL/DE catalogues. A module that
  // hard-coded Polish would have put untranslated text on a screen the moment anything wired it in.
  for (const result of [reconcile({ sourceCount: 1, accepted: 1 }), reconcile({ sourceCount: 2, accepted: 1 })]) {
    assert.ok(RECONCILIATION_STATUSES.includes(result.status), result.status);
    assert.match(result.status, /^[A-Z_]+$/u);
    assert.match(result.explanationKey, /^reconciliation\./u);
    assert.equal(Object.values(result).some((value) => typeof value === 'string' && /[ąćęłńóśźż]/iu.test(value)), false);
  }
});

test('totals are a separate question, and absent means absent rather than equal', () => {
  const withoutTotals = reconcile({ sourceCount: 1, accepted: 1 });
  assert.equal(withoutTotals.variance, null, 'zero would read as "the two systems agree"');
  assert.equal(withoutTotals.sourceTotal, null);
  assert.equal(withoutTotals.status, 'RECONCILED');

  const agreeing = reconcile({ sourceCount: 1, accepted: 1, sourceTotal: 40, targetTotal: 40 });
  assert.equal(agreeing.variance, 0);
  assert.equal(agreeing.status, 'RECONCILED');

  const disagreeing = reconcile({ sourceCount: 1, accepted: 1, sourceTotal: 41, targetTotal: 40 });
  assert.equal(disagreeing.variance, -1);
  assert.equal(disagreeing.status, 'VARIANCE');
});

test('a count that is not a whole number of records is refused, not averaged over', () => {
  for (const [field, value] of [['accepted', 1.5], ['rejected', -1], ['sourceCount', 'many'], ['dlq', Number.NaN]]) {
    assert.throws(
      () => reconcile({ [field]: value }),
      (error) => error.code === 'RECONCILIATION_COUNT_INVALID' && error.field === field,
      `${field}=${value}`,
    );
  }
});

test('the result cannot be edited after the fact', () => {
  assert.equal(Object.isFrozen(reconcile({ sourceCount: 1, accepted: 1 })), true);
});
