// SPDX-License-Identifier: Apache-2.0
//
// An action that was saved while the read that follows it failed (typically 429 or a dropped connection) must not look like a plain success: the
// screen still shows the old table. The logic here is the part that can be tested without a browser: how long to wait before the one automatic
// second attempt, and what an action's outcome is when some of its follow-up reads failed.

export const RETRY_FALLBACK_MS = 3000;
export const RETRY_MIN_MS = 1000;
export const RETRY_MAX_MS = 30000;

// `Retry-After` is either a number of seconds or an HTTP date. A missing, malformed or past value falls back to a short fixed wait; the wait is
// bounded so that a hostile or mistaken header can neither make the retry instant nor park it for minutes.
export function retryAfterMs(value, now = Date.now()) {
  if (value === null || value === undefined || String(value).trim() === '') return RETRY_FALLBACK_MS;
  const text = String(value).trim();
  let ms;
  if (/^\d+$/u.test(text)) ms = Number(text) * 1000;
  else if (!/[A-Za-z]{3}/u.test(text)) return RETRY_FALLBACK_MS;
  else {
    const at = Date.parse(text);
    if (Number.isNaN(at)) return RETRY_FALLBACK_MS;
    ms = at - now;
  }
  return Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, ms));
}

// What the activity panel shows after an action: `done` (saved and the view read again), `stale` (saved, but at least one follow-up read failed;
// the longest wait asked for decides when the single automatic retry runs) or `error` (the action itself failed: nothing was saved).
export function settleAction({ actionFailed, failedReads = [] }) {
  if (actionFailed) return { kind: 'error', retryInMs: null };
  if (failedReads.length === 0) return { kind: 'done', retryInMs: null };
  return { kind: 'stale', retryInMs: Math.max(...failedReads.map((read) => retryAfterMs(read.retryAfter))) };
}
