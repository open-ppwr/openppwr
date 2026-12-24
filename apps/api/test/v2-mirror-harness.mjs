// A running application with no database, for the tests of the `/v2` mirror: authentication answers from a table of tokens (one per
// role), the rate limiter counts in memory, and every other query or connection fails with a recognisable error, so a request
// that gets past the permission and the validation ends in 500 STUB_NO_DATABASE. That is enough to check what `/v2` answers for every
// role against its contract: the refusals come before the database, and a request that is allowed reaches it.

import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { tokenHash } from '@openppwr/database';
import { createApp } from '../src/app.mjs';
import { contractEntries } from '../src/api-version.mjs';
import { SUPPORTED_ROLES, permissionsFor } from '../src/permissions.mjs';
import { buildV1Modules, buildV2Modules } from '../src/route-modules.mjs';

export const TENANT_ID = '11111111-1111-4111-8111-111111111111';
export const SUPPLIER_ID = '22222222-2222-4222-8222-222222222222';
export const SAMPLE_ID = '33333333-3333-4333-8333-333333333333';
export const tokenOf = (role) => `token-of-${role}`;
export const actorOf = (role) => `aaaaaaaa-0000-4000-8000-${String(SUPPORTED_ROLES.indexOf(role)).padStart(12, '0')}`;

export function stubPool() {
  const identities = new Map(SUPPORTED_ROLES.map((role) => [tokenHash(tokenOf(role)), role]));
  const buckets = new Map();
  const calls = { database: 0 };
  return {
    buckets,
    calls,
    async query(sql, parameters = []) {
      if (/authenticate_openppwr_token/u.test(sql)) {
        const role = identities.get(parameters[0]);
        if (role === undefined) return { rows: [], rowCount: 0 };
        return { rows: [{ tenant_id: TENANT_ID, actor_id: actorOf(role), actor_role: role, supplier_id: role === 'supplier_user' ? SUPPLIER_ID : null, session_id: null, session_expires_at: null }], rowCount: 1 };
      }
      if (/INSERT INTO rate_limit_buckets/u.test(sql)) {
        const key = parameters[0];
        buckets.set(key, (buckets.get(key) ?? 0) + 1);
        return { rows: [{ count: buckets.get(key) }], rowCount: 1 };
      }
      if (/DELETE FROM rate_limit_buckets/u.test(sql)) return { rows: [], rowCount: 0 };
      calls.database += 1;
      throw Object.assign(new Error('The test pool has no database.'), { code: 'STUB_NO_DATABASE' });
    },
    async connect() {
      calls.database += 1;
      throw Object.assign(new Error('The test pool has no database.'), { code: 'STUB_NO_DATABASE' });
    },
  };
}

export async function startApp({ routeModules = buildV1Modules({}), v2Modules = buildV2Modules({}), pool = stubPool() } = {}) {
  const app = createApp({ pool, bootstrapToken: randomBytes(32).toString('hex'), routeModules, v2Modules });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    app,
    pool,
    base,
    async request(method, path, { role = null, token = role ? tokenOf(role) : null, body, headers = {} } = {}) {
      const response = await fetch(`${base}${path}`, {
        method: method.toUpperCase(),
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let parsed = text;
      try { parsed = text ? JSON.parse(text) : null; } catch { /* left as text */ }
      return { status: response.status, body: parsed, headers: response.headers };
    },
    async close() { await new Promise((resolve) => server.close(resolve)); },
  };
}

// The path of a route with every parameter filled with an identifier both `requireUuid` and `requirePkgId` accept.
export const fillPath = (path) => path.replace(/:[A-Za-z][A-Za-z0-9]*/gu, SAMPLE_ID);

// What a route answers, reduced to what a test compares: the status and the code of an error.
export const outcomeOf = ({ status, body }) => `${status}${body?.error?.code ? ` ${body.error.code}` : ''}`;

// For every route in `pairs` ({ method, v2, body }) and every role: the answer against the permission the contract of the route names. A role
// that holds none of the permissions of the entry must be refused 404 before any database access; a role that holds one must not be.
// Returns the list of routes and roles where the answer is not the one the contract says, which is empty when the guard and the contract agree.
// A route whose permission is null (public, or checked by the handler itself) has no matrix here. `permissionAfterData` names the routes whose
// handler reads the record before it checks the permission (the evidence download needs the supplier of the file); with no database that
// handler cannot reach its check, so only the roles the contract admits are required not to be refused at the guard.
export async function compareRoleMatrix(running, pairs, roles = SUPPORTED_ROLES, { permissionAfterData = [] } = {}) {
  const entries = contractEntries(running.app.get('v2Modules'));
  const differences = [];
  for (const pair of pairs) {
    const entry = entries.find((candidate) => candidate.method === pair.method.toLowerCase() && candidate.path === pair.v2);
    if (!entry) { differences.push({ route: `${pair.method.toUpperCase()} ${pair.v2}`, role: null, expected: 'a contract entry', actual: 'none' }); continue; }
    if (entry.permission === null) continue;
    const names = [entry.permission, ...(entry.alternativePermissions ?? [])];
    for (const role of roles) {
      // A fresh budget for each request: the matrix compares answers, and a 429 would hide what it compares.
      running.pool.buckets.clear();
      const answer = await running.request(pair.method, fillPath(pair.v2), { role, body: pair.body });
      const allowed = names.some((name) => permissionsFor(role).includes(name));
      const outcome = outcomeOf(answer);
      if (!allowed && outcome !== '404 RESOURCE_NOT_FOUND') differences.push({ route: `${pair.method.toUpperCase()} ${pair.v2}`, role, expected: '404 RESOURCE_NOT_FOUND', actual: outcome });
      if (allowed && outcome === '404 RESOURCE_NOT_FOUND' && !permissionAfterData.includes(pair.v2)) differences.push({ route: `${pair.method.toUpperCase()} ${pair.v2}`, role, expected: 'not refused at the guard', actual: outcome });
    }
  }
  return differences;
}
