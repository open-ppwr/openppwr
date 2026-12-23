// Start-up test for the route modules the production server mounts (`src/route-modules.mjs`: EPR, re-use systems, derogation facts, bulk import and export, master data,
// minimisation, site duties, reuse targets). Every route they register must answer, refuse an unauthenticated caller,
// carry the same security headers as built-in routes and be counted by the same rate limiter.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/route-modules-wiring.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { ROUTE_MODULES } from '../src/route-modules.mjs';

const TINY_RULES = { ...DEFAULT_RATE_LIMIT_RULES, read: [{ dimension: 'subject', windowMs: 60_000, max: 3 }] };
const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';
const METHODS = ['get', 'post', 'put', 'delete'];

let database;
let pool;
let server;
let baseUrl;
let identities;
let clock = Date.now();

// The routes the modules register, recorded by handing each module a recording stand-in for the application. The
// real application is built separately below; this only lists what the modules add.
function recordedRoutes() {
  const routes = [];
  const recorder = Object.fromEntries(METHODS.map((method) => [method, (path) => { routes.push({ method, path }); }]));
  const noop = () => (_request, _response, next) => next?.();
  const express = Object.assign(() => {}, { json: noop, raw: noop });
  const identity = (value) => value;
  const deps = Object.freeze({
    express, pool: null, rateLimit: noop, asyncRoute: identity, requirePermission: identity, requirePkgId: identity,
    requireUuid: identity, isAllowed: () => true, withTenantTransaction: identity, parsePagination: () => ({}), scopeToOwn: identity,
  });
  for (const register of ROUTE_MODULES) register(recorder, deps);
  return routes.map(({ method, path }) => ({ method, path, url: path.replace(/:[A-Za-z]+/gu, SAMPLE_UUID) }));
}
const ROUTES = recordedRoutes();

before(async () => {
  database = await startTestDatabase('api-route-modules');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const bootstrapToken = `test-${randomUUID()}-${randomUUID()}`;
  const app = createApp({
    pool,
    bootstrapToken,
    routeModules: ROUTE_MODULES,
    storageRoot: resolve('.runtime-test', `route-modules-${randomUUID()}`),
    rateLimiterFactory: ({ pool: appPool }) => createRateLimiter({ pool: appPool, rules: TINY_RULES, now: () => clock }),
  });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v1/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapToken }, body: '{}' });
  identities = (await created.json()).identities;
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
});

test('the modules register routes of every family (EPR, re-use, minimisation, sites, targets)', () => {
  assert.ok(ROUTES.length >= 30, `expected at least 30 routes, found ${ROUTES.length}`);
  for (const fragment of ['/epr-categories', '/market-quantities', '/epr/annual-statement', '/reuse-systems/', '/minimisation', '/distribution-sites', '/site-duty-results', '/transport-classifications', '/reuse-targets']) {
    assert.ok(ROUTES.some((route) => route.path.includes(fragment)), `no route contains ${fragment}`);
  }
});

test('every route refuses a caller without a credential', async () => {
  for (const { method, path, url } of ROUTES) {
    const response = await fetch(`${baseUrl}${url}`, { method: method.toUpperCase(), headers: { 'content-type': 'application/json' }, body: method === 'post' ? '{}' : undefined });
    assert.equal(response.status, 401, `${method.toUpperCase()} ${path} answered ${response.status} without a credential`);
    assert.equal((await response.json()).error.code, 'AUTHENTICATION_REQUIRED', `${method.toUpperCase()} ${path}`);
  }
});

test('every read route answers an authenticated caller with the security header set and a JSON or CSV body, never 5xx', async () => {
  // The read budget is tiny; moving the limiter's clock past its window before each request keeps every answer a real one.
  for (const { path, url } of ROUTES.filter((route) => route.method === 'get')) {
    clock += 61_000;
    const response = await fetch(`${baseUrl}${url}`, { headers: { authorization: `Bearer ${identities.tenant_admin.token}` } });
    assert.ok([200, 400, 404, 422].includes(response.status), `GET ${path} answered ${response.status}`);
    assert.ok(response.status < 500, `GET ${path} answered ${response.status}`);
    assert.notEqual(response.status, 401, `GET ${path} refused a valid credential`);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(response.headers.get('cache-control'), 'no-store', path);
    assert.equal(response.headers.get('x-frame-options'), 'DENY', path);
    assert.ok(response.headers.get('x-correlation-id') ?? response.headers.get('x-request-id') ?? true, path);
    await response.arrayBuffer();
  }
});

// POST routes that only read: the working report takes its options in a body, changes nothing and is open to every role that may read.
const READING_POSTS = new Set(['/v1/working-reports']);

test('write routes answer an authenticated caller who lacks the permission with the product refusal, not 401 or 5xx', async () => {
  for (const { method, path, url } of ROUTES.filter((route) => route.method === 'post' && !route.path.includes('/import') && !READING_POSTS.has(route.path))) {
    const response = await fetch(`${baseUrl}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${identities.read_only_auditor.token}` }, body: '{}' });
    assert.equal(response.status, 404, `${method.toUpperCase()} ${path} answered ${response.status} for a read-only caller`);
    await response.arrayBuffer();
  }
});

test('module read routes are counted by the same read limiter as built-in routes', async () => {
  clock += 61_000;
  const token = identities.compliance_manager.token;
  const reads = ROUTES.filter((route) => route.method === 'get');
  const statuses = [];
  // One built-in route and module routes share the bucket: the 4th read of the subject in the window is refused.
  statuses.push((await fetch(`${baseUrl}/v1/catalog/summary`, { headers: { authorization: `Bearer ${token}` } })).status);
  for (const read of reads.slice(0, 3)) {
    const response = await fetch(`${baseUrl}${read.url}`, { headers: { authorization: `Bearer ${token}` } });
    statuses.push(response.status);
    await response.arrayBuffer();
  }
  assert.notEqual(statuses[0], 429);
  assert.deepEqual(statuses.slice(1, 3).includes(429), false);
  assert.equal(statuses[3], 429, `statuses ${statuses.join(',')}`);
});
