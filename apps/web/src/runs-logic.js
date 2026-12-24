// SPDX-License-Identifier: Apache-2.0
//
// Assessment runs and review-freeze runs are background jobs: the request is answered at once with a run, and the screen follows the
// run until it ends. This module holds what is decided from a run object; it performs no request and decides nothing about
// conformity. The statuses are the ones the API sends.

export const ASSESSMENT_ACTIVE = Object.freeze(['queued', 'running', 'verifying']);
export const ASSESSMENT_FINAL = Object.freeze(['succeeded', 'incomplete', 'failed', 'cancelled']);
export const FREEZE_ACTIVE = Object.freeze(['queued', 'running']);
export const FREEZE_FINAL = Object.freeze(['succeeded', 'refused', 'failed', 'cancelled']);

// A freeze can be cancelled only while it waits: one that is running ends by itself (the API answers 409).
export const canCancelFreeze = (run) => run?.status === 'queued';

// Seconds between two reads of a run that has not ended.
export const POLL_MS = 1500;

export const isActive = (run, kind = 'assessment') => Boolean(run) && (kind === 'freeze' ? FREEZE_ACTIVE : ASSESSMENT_ACTIVE).includes(run.status);

// Done and total pairs as whole numbers, and the share as a whole percent. The total is unknown (null) until the run has counted its
// work; then the share is null and the screen shows the count alone, not an invented percent.
export function runProgress(run) {
  const done = Number.isInteger(run?.donePairs) && run.donePairs >= 0 ? run.donePairs : 0;
  const total = Number.isInteger(run?.totalPairs) && run.totalPairs >= 0 ? run.totalPairs : null;
  const percent = total === null ? null : total === 0 ? (['succeeded', 'incomplete'].includes(run?.status) ? 100 : 0) : Math.min(100, Math.floor((done * 100) / total));
  return { done, total, percent };
}

// Cancel is offered while the run is active and has not been asked to stop.
export const canCancel = (run) => isActive(run) && run.cancelRequested !== true;

// The request a person's choice becomes. A full run takes no lists; a selection takes the packagings and rules the person typed.
export function assessmentRunRequest({ kind = 'full', packagingIds = '', ruleIds = '' } = {}) {
  const split = (text) => String(text ?? '').split(/[\s,;]+/u).map((item) => item.trim()).filter(Boolean);
  if (kind !== 'selection') return { kind: kind === 'incremental' ? 'incremental' : 'full' };
  const body = { kind: 'selection' };
  const packagings = split(packagingIds);
  const rules = split(ruleIds);
  if (packagings.length) body.packagingIds = packagings;
  if (rules.length) body.ruleIds = rules;
  return body;
}

// The outcome counts of a run as `[outcome, count]` pairs in a fixed order, so the screen does not reorder between two reads.
const OUTCOME_ORDER = ['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE'];
export function outcomeEntries(run) {
  const counts = run?.outcomeCounts && typeof run.outcomeCounts === 'object' ? run.outcomeCounts : {};
  const known = OUTCOME_ORDER.filter((key) => Number.isInteger(counts[key])).map((key) => [key, counts[key]]);
  const other = Object.keys(counts).filter((key) => !OUTCOME_ORDER.includes(key) && Number.isInteger(counts[key])).sort().map((key) => [key, counts[key]]);
  return [...known, ...other];
}

// A refused freeze carries the readiness report as a JSON string. `readinessOf` (readiness-logic.js) reads the shape
// `{ code, readiness }`; this builds it, and returns null when the run was not refused or the report cannot be read.
export function refusalAsError(run) {
  const refusal = run?.refusal;
  if (!refusal || typeof refusal !== 'object') return null;
  let readiness = null;
  if (typeof refusal.readinessJson === 'string' && refusal.readinessJson) {
    try { readiness = JSON.parse(refusal.readinessJson); } catch { readiness = null; }
  }
  return { code: typeof refusal.code === 'string' ? refusal.code : 'REVIEW_REFUSED', message: typeof refusal.message === 'string' ? refusal.message : '', ...(readiness && typeof readiness === 'object' ? { readiness } : {}) };
}

// Why a run that ended shows no verdict. Three causes read differently to a person and are never one sentence:
//   noRules          no rule was in force (the run was refused, or failed at its start with NO_RULES_IN_FORCE);
//   noPackaging      a rule was in force, but the tenant holds no packaging to judge;
//   noApplicableRule packagings exist and a rule was in force, but no rule applies to any of them (no pair to judge);
//   noResults        the run judged nothing and the screen cannot tell why (the number of packagings is not known).
// `packagingCount` is the number of packagings the tenant holds, or null when it was not read. Returns null when there is nothing to explain.
export function emptyRunReason(run, packagingCount = null) {
  if (!run) return null;
  if (run.status === 'failed' && run.lastErrorCode === 'NO_RULES_IN_FORCE') return 'noRules';
  if (run.status !== 'succeeded' || outcomeEntries(run).some(([, value]) => value > 0)) return null;
  if (Number.isInteger(run.totalPairs) && run.totalPairs > 0) return null;
  if (packagingCount === 0) return 'noPackaging';
  if (Number.isInteger(packagingCount) && packagingCount > 0) return 'noApplicableRule';
  return 'noResults';
}
