// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RETRY_FALLBACK_MS, RETRY_MAX_MS, RETRY_MIN_MS, retryAfterMs, settleAction } from '../src/stale-view-logic.js';

test('Retry-After in seconds and as a date, bounded on both sides', () => {
  assert.equal(retryAfterMs('5'), 5000);
  assert.equal(retryAfterMs('0'), RETRY_MIN_MS);
  assert.equal(retryAfterMs('3600'), RETRY_MAX_MS);
  const now = Date.parse('2026-12-23T12:00:00Z');
  assert.equal(retryAfterMs('Wed, 23 Dec 2026 12:00:07 GMT', now), 7000);
  assert.equal(retryAfterMs('Wed, 23 Dec 2026 11:00:00 GMT', now), RETRY_MIN_MS);
});

test('control: a missing or malformed Retry-After falls back, it is never instant and never NaN', () => {
  for (const value of [null, undefined, '', '  ', 'soon', '-3', '1.5']) assert.equal(retryAfterMs(value), RETRY_FALLBACK_MS, String(value));
});

test('an action is done, stale or failed; stale waits for the longest Retry-After', () => {
  assert.deepEqual(settleAction({ actionFailed: false, failedReads: [] }), { kind: 'done', retryInMs: null });
  assert.deepEqual(settleAction({ actionFailed: true, failedReads: [{ retryAfter: '5' }] }), { kind: 'error', retryInMs: null });
  assert.deepEqual(settleAction({ actionFailed: false, failedReads: [{ retryAfter: '2' }, { retryAfter: '9' }, {}] }), { kind: 'stale', retryInMs: 9000 });
  assert.equal(settleAction({ actionFailed: false, failedReads: [{}] }).retryInMs, RETRY_FALLBACK_MS);
});
