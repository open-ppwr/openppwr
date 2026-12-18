// Counting what went in against what came out.
//
// This package is not imported by any running service — the release contract and the product's own
// documentation both say so, and this file does not pretend otherwise. It is kept because the arithmetic is the shape a reconciliation
// report needs, and it is corrected here because an unused module is exactly where a defect survives
// longest: nothing exercises it, so nothing objects.
//
// What was wrong: the status and the message were **Polish string literals**. Every other user-visible
// string in this product goes through the EN/PL/DE catalogues, and a module that hard-codes one language
// would have carried untranslated text onto a screen the moment anything wired it in — the same defect the
// dossier had until its explanation keys were separated from its engine codes. A code is returned instead,
// and the caller localises it, which is the rule the rest of the product already follows.
//
// The second correction is arithmetic. `reconciled` was `accepted - rejected - dlq`, which subtracts
// records that were never accepted from the ones that were: a run with 10 accepted and 3 rejected reported
// 7 reconciled, describing neither the accepted rows nor the total. Reconciled means "arrived and was
// taken", so it is `accepted`, and the discrepancy is stated separately.

export const RECONCILIATION_STATUSES = Object.freeze(['RECONCILED', 'VARIANCE', 'INDETERMINATE']);

// Every count is a whole number of records. A fractional or negative count is a defect in whatever
// produced it, and reporting a total derived from one would hide that defect behind a plausible number.
function count(value, name) {
  const number = Number(value ?? 0);
  if (!Number.isInteger(number) || number < 0) {
    throw Object.assign(new Error(`${name} must be a whole, non-negative count of records.`), { code: 'RECONCILIATION_COUNT_INVALID', field: name });
  }
  return number;
}

export function reconcile({
  sourceCount = 0, accepted = 0, rejected = 0, duplicate = 0, pending = 0, dlq = 0,
  sourceTotal = null, targetTotal = null,
} = {}) {
  const counts = {
    sourceCount: count(sourceCount, 'sourceCount'),
    accepted: count(accepted, 'accepted'),
    rejected: count(rejected, 'rejected'),
    duplicate: count(duplicate, 'duplicate'),
    pending: count(pending, 'pending'),
    dlq: count(dlq, 'dlq'),
  };
  const accountedFor = counts.accepted + counts.rejected + counts.duplicate + counts.pending + counts.dlq;
  // A record the source sent that appears in none of the outcome buckets is unaccounted for, and that is
  // the number a reconciliation exists to surface. Signed deliberately: more outcomes than source records
  // is a different fault from fewer, and one verdict covering both would not say which.
  const unaccounted = counts.sourceCount - accountedFor;

  // Totals are optional and are a different question from the per-record outcome: they compare what the
  // two systems hold now, not what this run moved. Absent means the comparison was not made, and null is
  // how that is reported — never zero, which would read as "the two agree".
  const totalsKnown = sourceTotal !== null && sourceTotal !== undefined && targetTotal !== null && targetTotal !== undefined;
  const variance = totalsKnown ? Number((count(targetTotal, 'targetTotal') - count(sourceTotal, 'sourceTotal')).toFixed(6)) : null;

  const balanced = unaccounted === 0 && (variance === null || variance === 0);
  return Object.freeze({
    ...counts,
    // Reconciled is what arrived and was taken. It is not "accepted minus the failures", which subtracts
    // records from a bucket they were never in.
    reconciled: counts.accepted,
    unaccounted,
    accountedFor,
    sourceTotal: totalsKnown ? count(sourceTotal, 'sourceTotal') : null,
    targetTotal: totalsKnown ? count(targetTotal, 'targetTotal') : null,
    variance,
    // A status, not a sentence. The caller owns the wording, in the reader's language.
    status: balanced ? 'RECONCILED' : (totalsKnown || unaccounted !== 0 ? 'VARIANCE' : 'INDETERMINATE'),
    explanationKey: balanced ? 'reconciliation.balanced' : 'reconciliation.variance',
  });
}
