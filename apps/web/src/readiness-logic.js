// SPDX-License-Identifier: Apache-2.0
//
// What the freeze answers when the tenant is not ready for a frozen review (`review-readiness.mjs` in the API): exact counts and
// short lists of identifiers. This module reads that answer into what the screen shows; it decides nothing. The API decides
// readiness, the screen says what is missing and where to go.

const list = (value) => ({
  count: Number.isInteger(value?.count) ? value.count : 0,
  items: Array.isArray(value?.items) ? value.items : [],
  truncated: value?.truncated === true,
});

// The readiness object of a refused freeze, or null when the error carries none.
export function readinessOf(error) {
  const detail = error?.error ?? error;
  const raw = detail?.readiness;
  if (!raw || typeof raw !== 'object') return null;
  const missing = list(raw.missingAssessments);
  const blocking = list(raw.blockingOutcomes);
  const gaps = list(raw.openGaps);
  const stale = list(raw.staleAssessments);
  return {
    code: typeof detail.code === 'string' ? detail.code : null,
    packagingCount: Number.isInteger(raw.packagingCount) ? raw.packagingCount : 0,
    rulesInForce: Array.isArray(raw.rulesInForce) ? raw.rulesInForce : [],
    noRulesInForce: raw.noRulesInForce === true,
    expectedAssessments: Number.isInteger(raw.expectedAssessments) ? raw.expectedAssessments : 0,
    missing, blocking, gaps, stale,
    total: missing.count + blocking.count + gaps.count + stale.count,
  };
}

// The section a line jumps to, and the element it prefers when that element is on the page.
export const JUMPS = Object.freeze({ gap: 'gaps', missing: 'assessment', blocking: 'results' });

export const gapAnchor = (id) => `gap-${String(id).replace(/[^A-Za-z0-9_-]/gu, '')}`;
