// The real /v2 modules mounted on the real application: authentication, security headers, the page shape and the
// response contract of a live route.
//
// Requires the embedded test database; not run in the session that wrote it (the database was reserved). The unit
// version with a stub module is apps/api/test/api-version.test.mjs; the static inventory is scripts/validation/api-contract-gate.mjs.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { contractEntries } from '../src/api-version.mjs';
import { buildV2Modules } from '../src/route-modules.mjs';
import { makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let packagingCount;
let assessor;
const storageRoot = resolve('.runtime-test', `api-v2-wiring-${randomUUID()}`);

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  const text = await response.text();
  return { response, status: response.status, body: text ? JSON.parse(text) : null };
}

const jsonRequest = async (path, options) => { const answered = await request(path, options); return { response: answered.response, body: answered.body }; };

function auth(role) {
  return { authorization: `Bearer ${identities[role].token}`, 'content-type': 'application/json' };
}

const route = (method, path) => contractEntries(buildV2Modules({})).find((entry) => entry.method === method && entry.path === path);

before(async () => {
  database = await startTestDatabase('api-v2-wiring');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const bootstrapSecret = randomUUID();
  const app = createApp({ pool, v2Modules: buildV2Modules({}), bootstrapToken: bootstrapSecret, storageRoot });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await jsonRequest('/v2/bootstrap', { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  identities = created.body.identities;
  const imported = await jsonRequest('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers: { ...auth('packaging_editor'), 'idempotency-key': 'rule-package-catalog' }, body: JSON.stringify(createAcmeValidJsonImportV2()) });
  assert.equal(imported.response.status, 200);
  // The run of the assessment is a job the assessor service executes (`POST /v2/assessment-runs`, 202); the helper drives it and reads the results.
  assessor = startTestAssessor(database);
  const baseline = await runAssessment(makeClient({ baseUrl, tokenOf: (role) => identities[role].token }), assessor);
  assert.equal(baseline.status, 201, JSON.stringify(baseline.body));
  packagingCount = baseline.body.results.length;
  assert.ok(packagingCount > 0);
});


after(async () => {
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('every /v2 route refuses a caller without a credential, with the security headers of /v2', async () => {
  const v1 = await request('/v2/rules');
  assert.equal(v1.status, 401);
  for (const entry of contractEntries(buildV2Modules({}))) {
    const path = entry.path.replace(/\{[^}]+\}/gu, randomUUID());
    const answered = await request(path, { method: entry.method.toUpperCase(), headers: { 'content-type': 'application/json' }, body: entry.method === 'get' ? undefined : '{}' });
    assert.equal(answered.status, 401, `${entry.method} ${entry.path}`);
    for (const name of ['x-content-type-options', 'cache-control']) {
      assert.equal(answered.response.headers.get(name), v1.response.headers.get(name), `${name} on ${entry.path}`);
    }
  }
});

test('a live list route answers in the page shape and matches its contract', async () => {
  const entry = route('get', '/v2/survey-templates');
  const page = await request('/v2/survey-templates', { headers: auth('tenant_admin') });
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.deepEqual(Object.keys(page.body).sort(), ['items', 'limit', 'nextCursor']);
  await assertMatchesContract(entry, { status: page.status, body: page.body });
});

test('a page request out of range and a cursor that is not ours are refused with their codes', async () => {
  const tooBig = await request('/v2/survey-templates?limit=501', { headers: auth('tenant_admin') });
  assert.equal(tooBig.status, 400);
  assert.equal(tooBig.body.error.code, 'PAGINATION_INVALID');
  const forged = await request('/v2/survey-templates?cursor=not-a-cursor', { headers: auth('tenant_admin') });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, 'CURSOR_INVALID');
});

test('a role without the permission gets 404, not 403, and the account routes answer 404 without the staff access principal', async () => {
  const denied = await request('/v2/survey-templates', { method: 'POST', headers: auth('read_only_auditor'), body: '{}' });
  assert.equal(denied.status, 404);
  const accounts = await request('/v2/accounts', { headers: auth('tenant_admin') });
  assert.equal(accounts.status, 404, 'the module is mounted with no database principal of its own and must refuse, not guess');
});
