// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONSENT_KEY, loadTracker, readConsent, writeConsent } from '../src/analytics-logic.js';
import { injectRuntimeConfig, runtimeConfig } from '../src/surfaces.mjs';

const ID = '11111111-2222-3333-4444-555555555555';
const memory = () => { const data = new Map(); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) }; };
const page = () => { const scripts = []; return { scripts, querySelector: () => scripts[0] || null, createElement: () => ({ attributes: {}, setAttribute(k, v) { this.attributes[k] = v; } }), head: { appendChild: (s) => scripts.push(s) } }; };

test('no identifier, or one that is not a UUID, switches visit counting off', () => {
  for (const analyticsSiteId of ['', 'abc', '"><script>']) assert.equal('analytics' in runtimeConfig(null, 'all', { analyticsSiteId }), false);
  assert.equal('analytics' in runtimeConfig(null, 'all'), false);
});

test('only the public pages receive the identifier', () => {
  for (const surface of ['all', 'marketing']) assert.equal(runtimeConfig(null, surface, { analyticsSiteId: ID }).analytics, ID);
  for (const surface of ['app', 'demo', 'api', 'docs', 'status', 'community']) assert.equal('analytics' in runtimeConfig(null, surface, { analyticsSiteId: ID }), false);
  assert.match(injectRuntimeConfig('<head></head>', runtimeConfig(null, 'all', { analyticsSiteId: ID })), /analytics/u);
});

test('consent is only a stored yes or no; anything else asks again', () => {
  const storage = memory();
  assert.equal(readConsent(storage), null);
  storage.setItem(CONSENT_KEY, 'maybe');
  assert.equal(readConsent(storage), null);
  for (const value of ['yes', 'no']) { writeConsent(storage, value); assert.equal(readConsent(storage), value); }
  assert.equal(readConsent({ getItem() { throw new Error('refused'); } }), null);
});

test('the tracker is same-origin, is added once and sends neither query nor fragment', () => {
  const doc = page();
  assert.equal(loadTracker(doc, ''), false);
  assert.equal(loadTracker(doc, ID), true);
  assert.equal(loadTracker(doc, ID), false);
  assert.equal(doc.scripts.length, 1);
  assert.equal(doc.scripts[0].src, '/stats/script.js');
  assert.deepEqual(doc.scripts[0].attributes, { 'data-website-id': ID, 'data-exclude-search': 'true', 'data-exclude-hash': 'true' });
});
