// The `/v2` mirror: the routes carried over from 1.x, whose handlers live in the registry the mirror reads. No database: see `v2-mirror-harness.mjs`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { contractEntries } from '../src/api-version.mjs';
import { SUPPORTED_ROLES, permissionsFor } from '../src/permissions.mjs';
import { contractFindings } from '../../../scripts/validation/api-contract-gate.mjs';
import { collectRoutes } from '../../../scripts/validation/api-inventory.mjs';
import { buildV1Modules, buildV2Modules } from '../src/route-modules.mjs';
import { compareRoleMatrix, fillPath, outcomeOf, startApp, tokenOf } from './v2-mirror-harness.mjs';

// Routes whose handler answers 404 by a rule of its own for a role the contract admits: a supplier account is bound to its own supplier or record,
// the demonstration reset is not available on a database without the maintenance principal, and the supplier-account actions need the credential pool.
const AFTER_DATA = ['/v2/evidence/:id/download', '/v2/packaging/:id/documents', '/v2/economic-operators/:id/documents', '/v2/demo/reset',
  '/v2/supplier-accounts/:id/block', '/v2/supplier-accounts/:id/renew', '/v2/suppliers/:supplierId/evidence-requests',
  '/v2/suppliers/:supplierId/evidence-requests.csv', '/v2/suppliers/:supplierId/evidence-requests.txt'];
const mirrorEntries = (running) => contractEntries(running.app.get('v2Modules')).filter((entry) => entry.module === 'mirror');
const pairsOf = (entries) => entries.map((entry) => ({ method: entry.method, v2: entry.path, ...(entry.request.body === undefined ? {} : { body: {} }) }));

test('the mirror mounts routes, each with a permission, a limit class and a body limit', async () => {
  const running = await startApp();
  try {
    const entries = mirrorEntries(running);
    assert.ok(entries.length >= 80, `the mirror holds ${entries.length} routes`);
    for (const entry of entries) {
      assert.match(entry.limitClass, /^[A-Za-z]+$/u, entry.path);
      if (entry.request.body !== undefined) assert.match(entry.bodyLimit, /^[1-9][0-9]*(b|kb|mb)$/u, entry.path);
    }
  } finally { await running.close(); }
});

test('every mirrored route refuses exactly the roles its contract does not admit, at the guard, and does not refuse the others', async () => {
  const running = await startApp();
  try {
    const differences = await compareRoleMatrix(running, pairsOf(mirrorEntries(running)), SUPPORTED_ROLES, { permissionAfterData: AFTER_DATA });
    assert.deepEqual(differences, []);
    // The routes excluded above: a role that holds none of the permissions the contract names is refused.
    for (const path of AFTER_DATA) {
      const entry = mirrorEntries(running).find((candidate) => candidate.path === path);
      const names = [entry.permission, ...(entry.alternativePermissions ?? [])];
      for (const role of SUPPORTED_ROLES) {
        const answer = await running.request(entry.method, fillPath(path), { role });
        running.pool.buckets.clear();
        if (!names.some((name) => permissionsFor(role).includes(name))) assert.equal(answer.status, 404, `${path} ${role}`);
      }
    }
  } finally { await running.close(); }
});

test('a /v2 route without a credential is 401 and a role the contract does not name is 404, before the handler runs', async () => {
  const running = await startApp();
  try {
    const entry = mirrorEntries(running).find((candidate) => candidate.method === 'post' && candidate.permission === 'packaging:write');
    const path = fillPath(entry.path);
    assert.equal((await running.request('post', path, { body: {} })).status, 401);
    const databaseBefore = running.pool.calls.database;
    const refused = await running.request('post', path, { role: 'read_only_auditor', body: {} });
    assert.equal(outcomeOf(refused), '404 RESOURCE_NOT_FOUND');
    assert.equal(running.pool.calls.database, databaseBefore, 'the refusal came before any database access');
  } finally { await running.close(); }
});

test('control: a mirror whose contract names another permission than the handler is caught by the contract gate', async () => {
  const probe = (app, deps) => {
    const handler = deps.asyncRoute(async (request, response) => { deps.requirePermission(request.identity, 'read'); response.json({ ok: true }); });
    handler.mirror = { summary: 'A probe whose descriptor names the wrong permission', permission: 'packaging:write', response: { status: 200, schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } } };
    app.get('/v2/probe-permission', deps.rateLimit('read'), handler);
  };
  const running = await startApp({ routeModules: [...buildV1Modules({}), probe], v2Modules: buildV2Modules({}) });
  try {
    const findings = contractFindings({ routes: collectRoutes(running.app), entries: contractEntries(running.app.get('v2Modules')) });
    assert.ok(findings.some((finding) => /GET \/v2\/probe-permission declares permission packaging:write and its handler checks read/u.test(finding)), JSON.stringify(findings));
    assert.equal(findings.length, 1, 'only the probe is reported');
  } finally { await running.close(); }
});

test('the rate limit of a mirrored route is the class its contract names, counted per subject in one bucket', async () => {
  const running = await startApp();
  try {
    const entry = mirrorEntries(running).find((candidate) => candidate.method === 'get' && candidate.limitClass === 'read' && candidate.permission !== null && candidate.module === 'mirror');
    await running.request('get', fillPath(entry.path), { role: 'tenant_admin' });
    await running.request('get', fillPath(entry.path), { role: 'tenant_admin' });
    const buckets = [...running.pool.buckets.entries()].filter(([key]) => key.startsWith('read:subject:'));
    assert.equal(buckets.length, 1, 'both requests landed in the bucket of the class');
    assert.equal(buckets[0][1], 2);
  } finally { await running.close(); }
});

test('a query parameter the contract does not name is refused with its name', async () => {
  const running = await startApp();
  try {
    const entry = mirrorEntries(running).find((candidate) => candidate.method === 'get' && candidate.permission === 'read');
    const answer = await running.request('get', `${fillPath(entry.path)}?surprise=1`, { role: 'tenant_admin' });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.error.code, 'QUERY_PARAMETER_UNKNOWN');
    assert.match(answer.body.error.message, /surprise/u);
    const polish = await running.request("get", `${fillPath(entry.path)}?surprise=1`, { role: "tenant_admin", headers: { "accept-language": "pl" } });
    assert.match(polish.body.error.message, /„surprise”/u);
    await assertMatchesContract(entry, answer);
  } finally { await running.close(); }
});

test('a list is paged with a cursor over the limit and offset of the handler', async () => {
  const rows = Array.from({ length: 7 }, (_, index) => ({ n: index }));
  const probe = (app, deps) => {
    const handler = deps.asyncRoute(async (request, response) => {
      deps.requirePermission(request.identity, 'read');
      const { limit, offset } = deps.parsePagination(request.query);
      const page = rows.slice(offset, offset + limit + 1);
      response.json({ items: page.slice(0, limit), limit, offset, hasMore: page.length > limit });
    });
    handler.mirror = {
      summary: 'A probe list that pages over an array',
      permission: 'read',
      paged: { item: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'], additionalProperties: false } },
      response: { status: 200 },
    };
    app.get('/v2/probe-list', deps.rateLimit('read'), handler);
  };
  const running = await startApp({ routeModules: [probe], v2Modules: [] });
  try {
    const entry = mirrorEntries(running).find((candidate) => candidate.path === '/v2/probe-list');
    const seen = [];
    let cursor = null;
    for (let pages = 0; pages < 10; pages += 1) {
      const answer = await running.request('get', `/v2/probe-list?limit=3${cursor ? `&cursor=${cursor}` : ''}`, { role: 'tenant_admin' });
      await assertMatchesContract(entry, answer);
      seen.push(...answer.body.items.map((item) => item.n));
      cursor = answer.body.nextCursor;
      if (cursor === null) break;
    }
    assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 6]);
    for (const bad of ['!!', 'e30', Buffer.from(JSON.stringify({ offset: -1 })).toString('base64url'), Buffer.from(JSON.stringify({ offset: 1, extra: 1 })).toString('base64url')]) {
      const answer = await running.request('get', `/v2/probe-list?cursor=${bad}`, { role: 'tenant_admin' });
      assert.equal(answer.body.error.code, 'CURSOR_INVALID', bad);
    }
    assert.equal((await running.request('get', '/v2/probe-list?limit=501', { role: 'tenant_admin' })).body.error.code, 'PAGINATION_INVALID');
    assert.equal((await running.request('get', '/v2/probe-list?offset=1', { role: 'tenant_admin' })).body.error.code, 'QUERY_PARAMETER_UNKNOWN');
  } finally { await running.close(); }
});

test('the roles of the stub are the roles of the registry', () => {
  assert.ok(SUPPORTED_ROLES.length >= 9);
  assert.match(tokenOf('worker'), /worker/u);
});

test('the hand-described routes answer as their contract says: version and permissions without a credential, session with one', async () => {
  const running = await startApp();
  try {
    const entries = contractEntries(running.app.get('v2Modules'));
    const entryOf = (path) => entries.find((entry) => entry.path === path);
    for (const path of ['/v2/version', '/v2/permissions']) {
      const answer = await running.request('get', path);
      assert.equal(answer.status, 200, path);
      await assertMatchesContract(entryOf(path), answer);
    }
    const session = await running.request('get', '/v2/session', { role: 'tenant_admin' });
    assert.equal(session.status, 200);
    await assertMatchesContract(entryOf('/v2/session'), session);
    assert.equal((await running.request('get', '/v2/session')).status, 401);
    // The contract refuses what the answer does not name: a field added to the answer would fail it.
    await assert.rejects(() => assertMatchesContract(entryOf('/v2/session'), { ...session, body: { ...session.body, extra: 1 } }));
  } finally { await running.close(); }
});
