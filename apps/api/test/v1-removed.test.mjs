// The removed `/v1`: every route of the last release that had it answers 410 with the name of its replacement, and nothing else.
// No database is reachable (`v2-mirror-harness.mjs`), which is part of the proof: the answer is built from the method and the path.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { SAMPLE_ID, SUPPLIER_ID, startApp } from './v2-mirror-harness.mjs';

const ROUTES = JSON.parse(readFileSync(new URL('../../../docs/api/routes-v1.json', import.meta.url), 'utf8')).routes;
const TABLE = JSON.parse(readFileSync(new URL('../../../docs/api/v1-to-v2.json', import.meta.url), 'utf8')).routes;
const replacementOf = (entry) => (entry.fate === 'same' ? `${entry.method} ${entry.v2}` : entry.fate === 'replaced' ? entry.replacedBy : undefined);
const fill = (path, id) => path.replace(/:[A-Za-z][A-Za-z0-9]*/gu, id);

let running;
before(async () => { running = await startApp(); });
after(async () => { await running.close(); });

test('every route of routes-v1.json answers 410, with the replacement of the table and no credential read', async () => {
  assert.ok(ROUTES.length > 300);
  for (const route of ROUTES) {
    running.pool.buckets.clear();
    const entry = TABLE.find((candidate) => candidate.method === route.method && candidate.v1 === route.path);
    const answer = await running.request(route.method, fill(route.path, SAMPLE_ID));
    assert.equal(answer.status, 410, `${route.method} ${route.path}`);
    assert.equal(answer.body.error.code, 'API_VERSION_REMOVED');
    assert.equal(answer.body.error.replacement, replacementOf(entry), `${route.method} ${route.path}`);
    assert.deepEqual(Object.keys(answer.body), ['error']);
  }
  assert.equal(running.pool.calls.database, 0, 'a 410 reads no record');
});

test('the answer does not depend on the record, on the credential or on the role', async () => {
  const withRecord = await running.request('get', `/v1/evidence/${SAMPLE_ID}/download`, { role: 'compliance_manager' });
  const withoutRecord = await running.request('get', '/v1/evidence/00000000-0000-4000-8000-000000000000/download');
  const supplier = await running.request('get', `/v1/evidence/${SAMPLE_ID}/download`, { role: 'supplier_user' });
  const badToken = await running.request('get', `/v1/evidence/${SAMPLE_ID}/download`, { token: 'not-a-token' });
  for (const answer of [withoutRecord, supplier, badToken]) assert.deepEqual(answer.body, withRecord.body);
  for (const answer of [withRecord, withoutRecord, supplier, badToken]) assert.equal(answer.status, 410);
  assert.ok(SUPPLIER_ID);
});

test('a path under /v1 that the table does not know is 410 with no replacement; so is a wrong method and the bare prefix', async () => {
  for (const [method, path] of [['get', '/v1/nothing-here'], ['get', '/v1'], ['get', '/v1/'], ['delete', '/v1/login'], ['patch', '/v1/packaging/x/y/z/w']]) {
    running.pool.buckets.clear();
    const answer = await running.request(method, path);
    assert.equal(answer.status, 410, `${method} ${path}`);
    assert.equal(answer.body.error.code, 'API_VERSION_REMOVED');
    assert.equal('replacement' in answer.body.error, false, `${method} ${path}`);
  }
});

test('the security headers and the correlation id of every answer are on the 410 as well', async () => {
  const answer = await running.request('get', '/v1/packaging');
  assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(answer.headers.get('content-security-policy'));
  assert.ok(answer.headers.get('x-correlation-id'));
});

test('the 410 has its own limit per address: 120 a minute, then 429', async () => {
  running.pool.buckets.clear();
  let last;
  for (let count = 0; count < 121; count += 1) last = await running.request('get', '/v1/packaging');
  assert.equal(last.status, 429);
  assert.equal(last.body.error.code, 'RATE_LIMITED');
  running.pool.buckets.clear();
  assert.equal((await running.request('get', '/v1/packaging')).status, 410);
});

test('/v2 is unaffected: the same app serves a /v2 route and refuses one without a credential', async () => {
  running.pool.buckets.clear();
  assert.equal((await running.request('get', '/v2/packaging')).status, 401);
  assert.equal((await running.request('get', '/health/live')).status, 200);
});
