// A running application whose database is a list of answers the test writes, for the contract tests of the `/v2` routes mirrored from
// hand-written `/v1` routes. The handler is the real `/v1` handler; only the rows it reads are made up. See `v2-mirror-harness.mjs`
// for the application without any database.

import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.mjs';
import { contractEntries } from '../src/api-version.mjs';
import { buildMirror } from '../src/v2-mirror.mjs';
import { buildV1Modules, buildV2Modules } from '../src/route-modules.mjs';
import { startApp, stubPool, TENANT_ID } from './v2-mirror-harness.mjs';

export const PACKAGING = 'PKG-0001';
export const ID_A = '44444444-4444-4444-8444-444444444444';
export const ID_B = '55555555-5555-4555-8555-555555555555';
export const ID_C = '66666666-6666-4666-8666-666666666666';
export const CREATED = new Date('2026-12-01T10:00:00.000Z');
export { TENANT_ID };

const AUDIT_ROW = { event_id: ID_C, event_hash: 'a'.repeat(64), previous_hash: null };

// `responders` is a list of `[pattern, rows]` or `[pattern, (parameters, sql) => rows]`; the first pattern that matches the SQL text
// answers. `rows` is an array, or an object `{ rows, rowCount }`. A statement nothing answers fails the test with its text.
export function fakeDatabasePool(responders = []) {
  const base = stubPool();
  const baseQuery = base.query.bind(base);
  const statements = [];
  const defaults = [
    [/^\s*(BEGIN|COMMIT|ROLLBACK)\b/iu, []],
    [/set_config/iu, [{ set_config: '' }]],
    [/append_openppwr_audit_event/iu, [AUDIT_ROW]],
    [/^\s*INSERT\b/iu, { rows: [], rowCount: 1 }],
    [/^\s*UPDATE\b/iu, { rows: [], rowCount: 1 }],
  ];
  const answer = (sql, parameters) => {
    for (const [pattern, reply] of [...responders, ...defaults]) {
      if (!pattern.test(sql)) continue;
      const rows = typeof reply === 'function' ? reply(parameters, sql) : reply;
      return Array.isArray(rows) ? { rows, rowCount: rows.length } : { rowCount: rows.rows?.length ?? 0, ...rows };
    }
    return null;
  };
  const run = async (sql, parameters = []) => {
    statements.push(sql);
    const reply = answer(sql, parameters);
    if (reply === null) throw new Error(`The fake database has no answer for: ${sql.replace(/\s+/gu, ' ').slice(0, 200)}`);
    return reply;
  };
  return Object.assign(base, {
    statements,
    async query(sql, parameters = []) {
      try { return await baseQuery(sql, parameters); } catch (error) {
        if (error.code !== 'STUB_NO_DATABASE') throw error;
        return run(sql, parameters);
      }
    },
    async connect() { return { query: run, release() {} }; },
  });
}

const v2Key = (v1Key) => v1Key.replace(' /v2/', ' /v2/');

// An application with the mirror of `descriptors` mounted. When the descriptors are already part of the application's own mirror
// (the wiring step is done), the application is used as it is; before that, a second mirror holds the routes the first lacks.
export async function startMirrored(descriptors, pool, { supplierAccessPool = null } = {}) {
  const routeModules = buildV1Modules({ supplierAccessPool });
  const probe = createApp({ pool, bootstrapToken: randomBytes(32).toString('hex'), routeModules, v2Modules: buildV2Modules({}) });
  const present = new Set(contractEntries(probe.get('v2Modules')).map((entry) => `${entry.method.toUpperCase()} ${entry.path}`));
  const missing = Object.fromEntries(Object.entries(descriptors).filter(([key]) => !present.has(v2Key(key))));
  let extra = null;
  if (Object.keys(missing).length > 0) {
    // Only the routes this test is about: a handler that carries a descriptor of its own is mirrored by the application already.
    const wanted = new Set(Object.keys(missing));
    const stack = probe.router.stack.filter((layer) => layer.route && [...wanted].some((key) => key.endsWith(` ${layer.route.path}`) && layer.route.methods[key.split(' ')[0].toLowerCase()]));
    const mirror = buildMirror({ router: { stack } }, missing);
    extra = { ...mirror.module, name: 'mirror-s4b' };
  }
  const running = await startApp({ pool, routeModules, v2Modules: extra ? [...buildV2Modules({}), extra] : buildV2Modules({}) });
  const entries = contractEntries(running.app.get('v2Modules'));
  return {
    ...running,
    entries,
    entryOf(method, path) {
      const entry = entries.find((candidate) => candidate.method === method.toLowerCase() && candidate.path === path);
      assert.ok(entry, `no contract entry for ${method} ${path}`);
      return entry;
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// One case per route: the real handler over rows the test makes up. What it proves, and what its controls prove:
//   * the answer of `/v2` is a body the contract accepts (`assertMatchesContract`), with the status the contract names;
//   * a member the contract does not name, in the answer or in an item of it, fails the same check;
//   * a member the contract requires, taken out of the answer, fails it;
//   * every role the contract does not admit is refused 404 at the guard, and every role it admits is not.

import { assertMatchesContract } from '@openppwr/testing/contract';
import { SUPPORTED_ROLES } from '../src/permissions.mjs';
import { compareRoleMatrix, fillPath, outcomeOf } from './v2-mirror-harness.mjs';

const withExtra = (value) => {
  if (Array.isArray(value)) return value.length > 0 ? [withExtra(value[0]), ...value.slice(1)] : value;
  if (value !== null && typeof value === 'object') {
    const next = { ...value, notInTheContract: 1 };
    if (Array.isArray(value.items) && value.items.length > 0) next.items = [{ ...value.items[0], notInTheContract: 1 }, ...value.items.slice(1)];
    return next;
  }
  return value;
};

const itemWithExtra = (body) => (Array.isArray(body?.items) && body.items.length > 0
  ? { ...body, items: [{ ...body.items[0], notInTheContract: 1 }, ...body.items.slice(1)] }
  : null);

export async function runCase(descriptors, { key, query = '', body, role = 'tenant_admin', responders = [], status, roleMatrix = true, expectItems = true, supplierAccessPool = null, permissionAfterData = [] }) {
  const [method, v1Path] = key.split(' ');
  const v2Path = v1Path.replace('/v2/', '/v2/');
  const pool = fakeDatabasePool(responders);
  const running = await startMirrored(descriptors, pool, { supplierAccessPool });
  try {
    const entry = running.entryOf(method, v2Path);
    const answer = await running.request(method, `${fillPath(v2Path)}${query}`, { role, body });
    assert.equal(answer.status, status ?? entry.response.status, `${key}: ${JSON.stringify(answer.body)}`);
    await assertMatchesContract(entry, answer);
    if (expectItems && entry.response.schema?.properties?.items) assert.ok(answer.body.items.length > 0, `${key}: the case must answer at least one item`);
    // Controls: the check can fail.
    await assert.rejects(() => assertMatchesContract(entry, { ...answer, body: withExtra(answer.body) }), `${key}: a member outside the contract was accepted`);
    const deep = itemWithExtra(answer.body);
    if (deep) await assert.rejects(() => assertMatchesContract(entry, { ...answer, body: deep }), `${key}: a member outside the contract in an item was accepted`);
    const required = entry.response.schema?.required ?? [];
    if (required.length > 0) {
      const { [required[0]]: _removed, ...rest } = answer.body;
      await assert.rejects(() => assertMatchesContract(entry, { ...answer, body: rest }), `${key}: a missing required member was accepted`);
    }
    if (roleMatrix) {
      const differences = await compareRoleMatrix(running, [{ method, v2: v2Path, ...(body === undefined ? {} : { body }) }], SUPPORTED_ROLES, { permissionAfterData });
            assert.deepEqual(differences, [], `${key}: a role is answered otherwise than the contract says`);
    }
    return { answer, entry };
  } finally { await running.close(); }
}

export { outcomeOf };
