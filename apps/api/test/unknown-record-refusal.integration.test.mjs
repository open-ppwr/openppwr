// Every read route that names a record answers "not found" for a record the tenant does not have, never an empty 200 and never a
// complaint about a parameter. The rule is one for all routes, so it is read from the mounted application: a route added later is
// covered without being listed here. The same probe runs against a deployed image with two real tenants
// (scripts/security/two-tenant-api-matrix.mjs); this one needs no deployment and is part of the gate.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/unknown-record-refusal.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { ROUTE_MODULES } from '../src/route-modules.mjs';
import { createSupplierAccessRoutes } from '../src/supplier-access-service.mjs';

// The negative control: a route broken on purpose, mounted beside the real ones. The probe has to name it and nothing else.
const BROKEN = '/v1/packaging/:id/broken-on-purpose';
const brokenRoute = (application, { rateLimit, requirePermission }) => {
  application.get(BROKEN, rateLimit('read'), (request, response) => { requirePermission(request.identity, 'read'); response.json({ items: [] }); });
};

let database; let pool; let supplierAccessPool; let app; let server; let baseUrl; let identities;
const storageRoot = resolve('.runtime-test', `unknown-record-${randomUUID()}`);

before(async () => {
  database = await startTestDatabase('api-unknown-record');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  supplierAccessPool = createPool(database.supplierAccessUrl);
  const bootstrapToken = ['unknown-record', randomUUID(), randomUUID()].join('-');
  const wide = [{ dimension: 'subject', windowMs: 60_000, max: 1_000_000 }];
  const rules = Object.fromEntries(Object.keys(DEFAULT_RATE_LIMIT_RULES).map((kind) => [kind, wide]));
  app = createApp({
    pool, bootstrapToken, storageRoot,
    routeModules: [...ROUTE_MODULES, createSupplierAccessRoutes({ credentialPool: supplierAccessPool }), brokenRoute],
    rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules }),
  });
  await new Promise((listening) => { server = app.listen(0, '127.0.0.1', listening); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v1/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapToken }, body: '{}' });
  assert.equal(created.status, 201);
  identities = (await created.json()).identities;
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((closed) => (server ? server.close(closed) : closed()));
  await pool?.end();
  await supplierAccessPool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const readRoutes = () => {
  const routes = [];
  for (const layer of (app.router || app._router).stack) {
    if (layer.route?.methods?.get && String(layer.route.path).startsWith('/v1/') && String(layer.route.path).includes(':')) routes.push(layer.route.path);
  }
  return [...new Set(routes)];
};

// A parameter that names a kind of thing, not a record of the tenant.
const NOT_A_RECORD = Object.freeze({
  '/v1/catalog/:resource': 'the resource is one of five fixed names',
});

test('a record the tenant does not have is not found on every read route; a route broken on purpose is named', async () => {
  const routes = readRoutes();
  assert.ok(routes.length >= 60, `expected the routes of the whole application, found ${routes.length}`);
  const wrong = [];
  for (const path of routes) {
    if (NOT_A_RECORD[path]) continue;
    const packaging = path.startsWith('/v1/packaging/:id');
    const url = path.replace(/:id\b/gu, packaging ? 'PKG-NONE-1' : randomUUID()).replace(/:\w+/gu, randomUUID());
    for (const role of ['tenant_admin', 'read_only_auditor']) {
      const response = await fetch(`${baseUrl}${url}`, { headers: { authorization: `Bearer ${identities[role].token}` } });
      if (![403, 404].includes(response.status)) wrong.push(`${path} as ${role}: ${response.status}`);
    }
  }
  assert.deepEqual(wrong, [`${BROKEN} as tenant_admin: 200`, `${BROKEN} as read_only_auditor: 200`]);
});
