// Staff accounts without a database: the parsing of the requests, the routes against a recording application, the error map,
// the page cursor, the contract of the four routes, and a static reading of migration 098. The behaviour in the database
// (the last administrator, the ceiling, sessions ended, who may execute what) is in `staff-access.integration.test.mjs`.
// Each check has a negative control: the same reader run on a damaged copy must report the damage.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HUMAN_ROLE_NAMES, MACHINE_ROLE_NAMES, derivePermissions, isAllowed, requirePermission } from '../src/permissions.mjs';
import { assertMatchesContract, assertMatchesRequestContract } from '../../../packages/testing/src/contract.mjs';
import { decodeCursor, registerV2Modules, v2Module } from '../src/api-version.mjs';
import {
  ROUTE_CONTRACT, STAFF_ROLES, createStaffAccessRoutes, encodeAccountCursor, listStaffAccounts,
  parseAccountPage, parseCreateStaffAccount, parseRenewStaffAccount, translate,
} from '../src/staff-access-service.mjs';

const MIGRATION = readFileSync(new URL('../../../packages/database/migrations/098_staff_accounts.sql', import.meta.url), 'utf8');
const SIX = ['tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor'];
const code = (fn) => { try { fn(); } catch (error) { return error; } return null; };

// ---------------------------------------------------------------------------------------------------
// The roles

test('the six roles are the human roles of the registry minus the supplier role, and no machine role', () => {
  assert.deepEqual([...STAFF_ROLES], SIX);
  assert.deepEqual([...HUMAN_ROLE_NAMES].filter((role) => role !== 'supplier_user').sort(), [...SIX].sort());
  for (const role of MACHINE_ROLE_NAMES) assert.equal(STAFF_ROLES.includes(role), false, role);
  assert.equal(STAFF_ROLES.includes('supplier_user'), false);
  // Negative control: a list with a seventh member differs from the registry, so the comparison above can fail.
  assert.notDeepEqual([...SIX, 'supplier_user'].sort(), [...HUMAN_ROLE_NAMES].filter((role) => role !== 'supplier_user').sort());
});

test('credential:rotate, the permission of every account route, is held by the tenant administrator only', () => {
  const matrix = derivePermissions();
  const holders = Object.keys(matrix).filter((role) => matrix[role].includes('credential:rotate'));
  assert.deepEqual(holders, ['tenant_admin']);
  for (const role of SIX.filter((value) => value !== 'tenant_admin')) assert.equal(isAllowed({ role }, 'credential:rotate'), false, role);
  // Negative control: the check does say yes to the administrator.
  assert.equal(isAllowed({ role: 'tenant_admin' }, 'credential:rotate'), true);
});

// ---------------------------------------------------------------------------------------------------
// The requests

test('create: a valid request parses; the role is passed on as sent so that the database answers for it', () => {
  assert.deepEqual(parseCreateStaffAccount({ role: 'compliance_manager', displayName: '  Ada Example  ', validDays: 30 }), { role: 'compliance_manager', displayName: 'Ada Example', validDays: 30 });
  assert.equal(parseCreateStaffAccount({ role: 'compliance_manager', displayName: 'x' }).validDays, 90);
  // Whatever text is sent as the role reaches the database untouched: the route does not hold a second list that could drift
  // from the one in the function.
  for (const role of ['supplier_user', 'service_account', 'worker', '', 'Tenant_Admin', 'tenant_admin ', 'x']) {
    assert.equal(parseCreateStaffAccount({ role, displayName: 'x' }).role, role, JSON.stringify(role));
  }
});

test('negative: unknown fields, a missing role or name, a bad shape or number are refused before the database', () => {
  for (const field of ['permissions', 'tenantId', 'active', 'token', 'supplierId', 'credential', 'id']) {
    const error = code(() => parseCreateStaffAccount({ role: 'tenant_admin', displayName: 'x', [field]: field === 'permissions' ? ['*'] : 'x' }));
    assert.equal(error?.code, 'STAFF_ACCESS_FIELD_UNKNOWN', field);
    assert.equal(error.status, 422);
  }
  assert.equal(code(() => parseCreateStaffAccount({ displayName: 'x' }))?.code, 'STAFF_ACCESS_FIELD_REQUIRED');
  assert.equal(code(() => parseCreateStaffAccount({ role: 'tenant_admin' }))?.code, 'STAFF_ACCESS_FIELD_REQUIRED');
  assert.equal(code(() => parseCreateStaffAccount({ role: 'tenant_admin', displayName: '   ' }))?.code, 'STAFF_ACCESS_FIELD_REQUIRED');
  for (const role of [7, true, ['tenant_admin'], { a: 1 }, 'a'.repeat(65), 'tenant_admin\n']) {
    assert.equal(code(() => parseCreateStaffAccount({ role, displayName: 'x' }))?.code, 'STAFF_ACCESS_FIELD_INVALID', JSON.stringify(role));
  }
  for (const displayName of ['x'.repeat(121), 'a\nb', 'a\u202eb', 7, ['x']]) {
    assert.equal(code(() => parseCreateStaffAccount({ role: 'tenant_admin', displayName }))?.code, 'STAFF_ACCESS_FIELD_INVALID', JSON.stringify(displayName));
  }
  for (const validDays of [0, 366, 1.5, '30', -1, NaN]) {
    assert.equal(code(() => parseCreateStaffAccount({ role: 'tenant_admin', displayName: 'x', validDays }))?.code, 'STAFF_ACCESS_FIELD_INVALID', String(validDays));
  }
  for (const body of ['text', [], 7]) assert.equal(code(() => parseCreateStaffAccount(body))?.code, 'REQUEST_BODY_INVALID');
  assert.equal(code(() => parseRenewStaffAccount({ role: 'tenant_admin' }))?.code, 'STAFF_ACCESS_FIELD_UNKNOWN', 'renewal cannot change the role');
  assert.equal(code(() => parseRenewStaffAccount({ validDays: 0 }))?.code, 'STAFF_ACCESS_FIELD_INVALID');
  assert.deepEqual(parseRenewStaffAccount(undefined), { validDays: 90 });
  // Negative control: the same parser lets a valid request through, so the refusals above are not a parser that refuses everything.
  assert.equal(code(() => parseCreateStaffAccount({ role: 'tenant_admin', displayName: 'x' })), null);
});

// ---------------------------------------------------------------------------------------------------
// The error map

test('the database refusals become the codes of the product; an operator fault is not hidden', () => {
  assert.equal(translate({ code: 'P0002' }).status, 404);
  assert.equal(translate({ code: 'P0002' }).code, 'RESOURCE_NOT_FOUND');
  assert.equal(translate({ code: '54000' }).code, 'STAFF_ACCESS_LIMIT_REACHED');
  assert.equal(translate({ code: '54000' }).status, 409);
  assert.equal(translate({ code: '55006' }).code, 'STAFF_ACCESS_LAST_ADMIN');
  assert.equal(translate({ code: '55006' }).status, 409);
  assert.equal(translate({ code: '22023' }).code, 'STAFF_ACCESS_FIELD_INVALID');
  const missingGrant = { code: '42501' };
  assert.equal(translate(missingGrant), missingGrant, 'insufficient_privilege surfaces as the fault it is');
});

// ---------------------------------------------------------------------------------------------------
// The page cursor

test('the cursor round-trips, and anything else is refused', () => {
  const key = '2026-12-22T10:11:12.123456Z';
  const id = '0b6f0f0e-6d5b-4d57-9a43-5f1f8f2a3c11';
  assert.deepEqual(parseAccountPage({ cursor: encodeAccountCursor(key, id) }).cursor, { createdKey: key, id });
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const bad = [
    encode({ c: '2026-12-22', i: id }), encode({ c: key, i: id, extra: 1 }), encode({ c: key }), encode({ c: key, i: "'; DROP TABLE identities;--" }),
    encode({ c: 7, i: id }), encode({}), 'not base64!', 'a'.repeat(1100), ['x'],
  ];
  for (const cursor of bad) assert.equal(code(() => parseAccountPage({ cursor }))?.status, 400, String(cursor).slice(0, 30));
  assert.equal(code(() => parseAccountPage({ cursor: encode({ c: key, i: id, extra: 1 }) }))?.code, 'CURSOR_INVALID');
  assert.deepEqual(parseAccountPage({}), { limit: 100, cursor: null });
  assert.equal(parseAccountPage({ limit: '500' }).limit, 500);
  for (const limit of ['0', '501', '-1', '1.5', 'abc', '1e2', ['5']]) assert.equal(code(() => parseAccountPage({ limit }))?.code, 'PAGINATION_INVALID', String(limit));
});

test('the list reads only the six roles, pages by a cursor, and returns no credential column', async () => {
  const rows = [1, 2, 3].map((n) => ({
    id: `00000000-0000-4000-8000-00000000000${n}`, display_name: `Person ${n}`, role: 'compliance_manager', active: n !== 2,
    token_expires_at: new Date('2027-01-01T00:00:00Z'), created_at: new Date(`2026-12-0${n}T00:00:00Z`), created_key: `2026-12-0${n}T00:00:00.000000Z`,
    token_hash: 'must-never-be-returned',
  }));
  const calls = [];
  const withTenantTransaction = async (_pool, _identity, operation) => operation({ query: async (sql, params) => { calls.push({ sql, params }); return { rows: rows.slice(0, params[2]) }; } });
  const page = await listStaffAccounts({}, { tenantId: 'T' }, { limit: 2, cursor: null }, { withTenantTransaction });
  assert.equal(page.items.length, 2);
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['active', 'createdAt', 'credentialExpiresAt', 'displayName', 'id', 'role']);
  assert.equal(JSON.stringify(page).includes('must-never-be-returned'), false);
  assert.equal(page.limit, 2);
  assert.deepEqual(parseAccountPage({ cursor: page.nextCursor }).cursor, { createdKey: rows[1].created_key, id: rows[1].id });
  assert.deepEqual(calls[0].params[1], SIX, 'the query asks for the six roles and no other');
  assert.equal(calls[0].sql.includes('token_hash'), false, 'the credential column is not selected');
  const last = await listStaffAccounts({}, { tenantId: 'T' }, { limit: 5, cursor: parseAccountPage({ cursor: page.nextCursor }).cursor }, { withTenantTransaction });
  assert.equal(last.nextCursor, null);
  assert.equal(decodeCursor(page.nextCursor).i, rows[1].id);
  assert.equal(calls[1].params.length, 5, 'the cursor adds its two parameters');
});

// ---------------------------------------------------------------------------------------------------
// The routes, against a recording application

function recordingApp() {
  const routes = [];
  const app = {};
  for (const method of ['get', 'post']) app[method] = (path, ...handlers) => { routes.push({ method: method.toUpperCase(), path, handlers }); };
  return { app, routes };
}

function deps({ limits = [], pool = {} } = {}) {
  return {
    express: { json: (options) => Object.assign(() => {}, { options }) },
    pool,
    rateLimit: (kind) => { limits.push(kind); return Object.assign(() => {}, { kind }); },
    asyncRoute: (handler) => handler,
    requirePermission,
    requireUuid: (value) => { if (!/^[0-9a-f-]{36}$/u.test(value)) throw Object.assign(new Error('nf'), { code: 'RESOURCE_NOT_FOUND', status: 404 }); return value; },
    withTenantTransaction: async (_pool, _identity, operation) => operation({ query: async () => ({ rows: [] }) }),
  };
}

function fakeResponse() {
  const response = { headers: {}, statusCode: 200, body: undefined };
  response.set = (name, value) => { response.headers[name] = value; return response; };
  response.status = (value) => { response.statusCode = value; return response; };
  response.json = (value) => { response.body = value; return response; };
  return response;
}

const handlerOf = (routes, method, path) => routes.find((route) => route.method === method && route.path === path).handlers.at(-1);
const admin = { role: 'tenant_admin', tenantId: 'T', credentialHash: 'ADMINHASH', actorId: 'a' };

test('the module registers exactly the four routes of its contract, all under /v2, with the permission and the limit class of the contract', () => {
  const { app, routes } = recordingApp();
  const limits = [];
  createStaffAccessRoutes({ credentialPool: null })(app, deps({ limits }));
  assert.deepEqual(routes.map((route) => `${route.method} ${route.path}`).sort(), ROUTE_CONTRACT.map((entry) => `${entry.method.toUpperCase()} ${entry.path}`).sort());
  assert.ok(routes.every((route) => route.path.startsWith('/v2/')), 'no /v1 route');
  assert.deepEqual(limits.sort(), ['accountManage', 'accountManage', 'accountManage', 'read']);
  for (const entry of ROUTE_CONTRACT) assert.equal(entry.permission, 'credential:rotate');
  assert.deepEqual(ROUTE_CONTRACT.map((entry) => entry.limitClass).sort(), ['accountManage', 'accountManage', 'accountManage', 'read']);
  // The writes that take a body carry a limit of 4 kB, the block takes none.
  const limit = (method, path) => ROUTE_CONTRACT.find((entry) => entry.method === method && entry.path === path).bodyLimit;
  assert.equal(limit('post', '/v2/accounts'), '4kb');
  assert.equal(limit('post', '/v2/accounts/:id/renew'), '4kb');
  assert.equal(limit('post', '/v2/accounts/:id/block'), null);
  assert.equal(ROUTE_CONTRACT.find((entry) => entry.path.endsWith('/block')).request.body, undefined);
});

test('registration holds the module to its contract: the mechanism of /v2 accepts it, and refuses it when a route is dropped or added', () => {
  const build = (register) => { const { app } = recordingApp(); registerV2Modules(app, [v2Module({ name: 'staff-access', register, contract: ROUTE_CONTRACT })], deps()); };
  const real = createStaffAccessRoutes({ credentialPool: null });
  assert.doesNotThrow(() => build(real));
  // Negative controls: a module that leaves a listed route out, and one that registers a route the contract does not list.
  assert.throws(() => build((app, d) => real({ ...app, post: (path, ...handlers) => (path === '/v2/accounts/:id/renew' ? undefined : app.post(path, ...handlers)) }, d)), /did not register/u);
  assert.throws(() => build((app, d) => { real(app, d); app.get('/v2/accounts/all', () => {}); }), /not in its ROUTE_CONTRACT/u);
  assert.throws(() => build((app, d) => { real(app, d); app.post('/v1/accounts', () => {}); }), /not in its ROUTE_CONTRACT/u);
});

test('every route answers 404 without the staff access principal, after the permission check', async () => {
  const { app, routes } = recordingApp();
  createStaffAccessRoutes({ credentialPool: null })(app, deps());
  const id = '00000000-0000-4000-8000-000000000001';
  const calls = [
    ['GET', '/v2/accounts', {}], ['POST', '/v2/accounts', { body: { role: 'tenant_admin', displayName: 'x' } }],
    ['POST', '/v2/accounts/:id/block', { params: { id } }], ['POST', '/v2/accounts/:id/renew', { params: { id }, body: {} }],
  ];
  for (const [method, path, extra] of calls) {
    const handler = handlerOf(routes, method, path);
    await assert.rejects(handler({ identity: admin, query: {}, params: {}, body: undefined, ...extra }, fakeResponse()), (error) => error.status === 404, `${method} ${path} without the principal`);
    for (const role of SIX.filter((value) => value !== 'tenant_admin')) {
      await assert.rejects(handler({ identity: { ...admin, role }, query: {}, params: {}, ...extra }, fakeResponse()), (error) => error.status === 404, `${method} ${path} as ${role}`);
    }
  }
});

test('with the principal: create, block and renew call the three functions with the credential of the caller and never echo a digest', async () => {
  const queries = [];
  const credentialPool = {
    connect: async () => ({
      query: async (sql, params) => {
        queries.push({ sql, params });
        if (sql.includes('provision_openppwr_staff_identity')) return { rows: [{ identity_id: 'id-1', new_credential: 'opp_stf_secret', credential_expires_at: new Date('2027-03-01T00:00:00Z') }] };
        if (sql.includes('block_openppwr_staff_identity')) return { rows: [{ blocked: true, revoked_sessions: 2 }] };
        return { rows: [{ new_credential: 'opp_stf_new', credential_expires_at: new Date('2027-04-01T00:00:00Z'), was_blocked: true, revoked_sessions: 0 }] };
      },
      release() {},
    }),
  };
  const { app, routes } = recordingApp();
  createStaffAccessRoutes({ credentialPool })(app, deps());
  const id = '00000000-0000-4000-8000-000000000001';

  const created = fakeResponse();
  await handlerOf(routes, 'POST', '/v2/accounts')({ identity: admin, body: { role: 'read_only_auditor', displayName: 'Ada', validDays: 30 } }, created);
  assert.equal(created.statusCode, 201);
  assert.equal(created.headers['Cache-Control'], 'no-store');
  assert.deepEqual(queries[0].params, ['ADMINHASH', 'read_only_auditor', 'Ada', 30]);
  assert.deepEqual(created.body, { identityId: 'id-1', role: 'read_only_auditor', displayName: 'Ada', credential: 'opp_stf_secret', expiresAt: '2027-03-01T00:00:00.000Z', shownOnce: true });

  const blocked = fakeResponse();
  await handlerOf(routes, 'POST', '/v2/accounts/:id/block')({ identity: admin, params: { id } }, blocked);
  assert.deepEqual(blocked.body, { identityId: id, blocked: true, revokedSessions: 2 });
  assert.deepEqual(queries[1].params, ['ADMINHASH', id]);

  const renewed = fakeResponse();
  await handlerOf(routes, 'POST', '/v2/accounts/:id/renew')({ identity: admin, params: { id }, body: { validDays: 10 } }, renewed);
  assert.equal(renewed.body.wasBlocked, true);
  assert.equal(renewed.body.shownOnce, true);
  assert.deepEqual(queries[2].params, ['ADMINHASH', id, 10]);

  // A malformed identifier never reaches the database.
  await assert.rejects(handlerOf(routes, 'POST', '/v2/accounts/:id/block')({ identity: admin, params: { id: 'not-a-uuid' } }, fakeResponse()), (error) => error.status === 404);
  assert.equal(queries.length, 3);
});

test('negative: with a working principal, every role but the administrator is refused by the route and the database is never asked', async () => {
  let asked = 0;
  const credentialPool = { connect: async () => { asked += 1; return { query: async () => ({ rows: [{ identity_id: 'x', new_credential: 'c', credential_expires_at: new Date(), blocked: true, revoked_sessions: 0, was_blocked: false }] }), release() {} }; } };
  const { app, routes } = recordingApp();
  createStaffAccessRoutes({ credentialPool })(app, deps());
  const id = '00000000-0000-4000-8000-000000000001';
  const calls = [['GET', '/v2/accounts', {}], ['POST', '/v2/accounts', { body: { role: 'tenant_admin', displayName: 'x' } }], ['POST', '/v2/accounts/:id/block', { params: { id } }], ['POST', '/v2/accounts/:id/renew', { params: { id }, body: {} }]];
  for (const [method, path, extra] of calls) {
    for (const role of [...SIX.filter((value) => value !== 'tenant_admin'), 'supplier_user', 'service_account', 'worker', undefined]) {
      await assert.rejects(handlerOf(routes, method, path)({ identity: { ...admin, role }, query: {}, params: {}, ...extra }, fakeResponse()), (error) => error.status === 404, `${method} ${path} as ${role}`);
    }
  }
  assert.equal(asked, 0);
  // Negative control: the administrator reaches the database on the three writes (the list reads through the request pool).
  for (const [method, path, extra] of calls.slice(1)) await handlerOf(routes, method, path)({ identity: admin, query: {}, params: {}, ...extra }, fakeResponse());
  assert.equal(asked, 3);
});

test('a role the function refuses reaches the caller as the same 404 a caller without the right gets', async () => {
  const credentialPool = { connect: async () => ({ query: async () => { throw Object.assign(new Error('no staff account available'), { code: 'P0002' }); }, release() {} }) };
  const { app, routes } = recordingApp();
  createStaffAccessRoutes({ credentialPool })(app, deps());
  const create = handlerOf(routes, 'POST', '/v2/accounts');
  const asAdmin = await create({ identity: admin, body: { role: 'supplier_user', displayName: 'x' } }, fakeResponse()).catch((error) => error);
  const asStaff = await create({ identity: { ...admin, role: 'compliance_manager' }, body: { role: 'tenant_admin', displayName: 'x' } }, fakeResponse()).catch((error) => error);
  assert.equal(asAdmin.status, 404);
  assert.equal(asStaff.status, 404);
  assert.equal(asAdmin.code, asStaff.code);
  assert.equal(asAdmin.message, asStaff.message);
});

// ---------------------------------------------------------------------------------------------------
// The contract

test('the contract is in the subset, names the six roles, carries no credential in the list, and the requests the tests send fit it', () => {
  const create = ROUTE_CONTRACT.find((entry) => entry.method === 'post' && entry.path === '/v2/accounts');
  assert.deepEqual(create.request.body.properties.role.enum, SIX);
  assert.deepEqual(create.request.body.required, ['role', 'displayName']);
  const list = ROUTE_CONTRACT.find((entry) => entry.method === 'get');
  assert.deepEqual(list.response.schema.properties.items.items.properties.role.enum, SIX);
  assert.equal('credential' in list.response.schema.properties.items.items.properties, false, 'the list carries no credential');
  assert.doesNotThrow(() => assertMatchesRequestContract(create, { body: { role: 'tenant_admin', displayName: 'x', validDays: 5 } }));
  // Negative controls: a request with a seventh role, an unknown field or a missing name does not fit.
  for (const body of [{ role: 'supplier_user', displayName: 'x' }, { role: 'tenant_admin', displayName: 'x', permissions: [] }, { role: 'tenant_admin' }]) {
    assert.throws(() => assertMatchesRequestContract(create, { body }), JSON.stringify(body));
  }
});

test('answers of the handlers fit their entries, and an answer that grows or loses a field does not', async () => {
  const credentialPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('provision_')) return { rows: [{ identity_id: '00000000-0000-4000-8000-000000000009', new_credential: 'opp_stf_x', credential_expires_at: new Date('2027-03-01T00:00:00Z') }] };
        if (sql.includes('block_')) return { rows: [{ blocked: false, revoked_sessions: 0 }] };
        return { rows: [{ new_credential: 'opp_stf_y', credential_expires_at: new Date('2027-04-01T00:00:00Z'), was_blocked: false, revoked_sessions: 3 }] };
      },
      release() {},
    }),
  };
  const { app, routes } = recordingApp();
  createStaffAccessRoutes({ credentialPool })(app, deps());
  const id = '00000000-0000-4000-8000-000000000001';
  const entry = (method, path) => ROUTE_CONTRACT.find((candidate) => candidate.method === method && candidate.path === path);
  const run = async (method, path, request) => { const response = fakeResponse(); await handlerOf(routes, method.toUpperCase(), path)({ identity: admin, query: {}, params: {}, ...request }, response); return { status: response.statusCode, body: response.body, headers: response.headers }; };
  const created = await run('post', '/v2/accounts', { body: { role: 'packaging_editor', displayName: 'Ada' } });
  await assertMatchesContract(entry('post', '/v2/accounts'), created);
  const blocked = await run('post', '/v2/accounts/:id/block', { params: { id } });
  await assertMatchesContract(entry('post', '/v2/accounts/:id/block'), blocked);
  const renewed = await run('post', '/v2/accounts/:id/renew', { params: { id }, body: {} });
  await assertMatchesContract(entry('post', '/v2/accounts/:id/renew'), renewed);
  // Negative controls: the same answers with a field added and with a field removed fail the same check.
  await assert.rejects(assertMatchesContract(entry('post', '/v2/accounts'), { ...created, body: { ...created.body, digest: 'x' } }));
  const { shownOnce, ...withoutShownOnce } = created.body;
  assert.equal(shownOnce, true);
  await assert.rejects(assertMatchesContract(entry('post', '/v2/accounts'), { ...created, body: withoutShownOnce }));
});

// ---------------------------------------------------------------------------------------------------
// Migration 098, read as text

function statements(sql) {
  // Comments and blank lines removed, so that what the reader checks is the code, not the explanation of it.
  return sql.split('\n').filter((line) => !/^\s*--/u.test(line)).join('\n');
}

export function migrationProblems(sql) {
  const code = statements(sql);
  const problems = [];
  const bodies = [...code.matchAll(/CREATE OR REPLACE FUNCTION (\w+)[\s\S]*?\$\$([\s\S]*?)END \$\$;/gu)].map((match) => ({ name: match[1], body: match[2] }));
  if (bodies.map((b) => b.name).sort().join() !== ['block_openppwr_staff_identity', 'provision_openppwr_staff_identity', 'renew_openppwr_staff_identity'].sort().join()) problems.push('the three functions are not the only ones');
  for (const { name, body } of bodies) {
    if (/SET search_path = public, pg_temp/u.test(code) === false) problems.push('search_path is not fixed');
    if (name !== 'provision_openppwr_staff_identity' && !/IN \('tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor'\)/u.test(body)) problems.push(`${name} does not name the six roles`);
    if (/supplier_user|service_account|'worker'/u.test(body)) problems.push(`${name} names a role outside the six`);
    if (!/token_hash = p_actor_credential/u.test(body)) problems.push(`${name} does not resolve the actor from the credential`);
    if (!/v_actor_role <> 'tenant_admin'|v_actor_role = 'tenant_admin'/u.test(body)) problems.push(`${name} does not require a tenant administrator`);
    if (!/no_data_found/u.test(body)) problems.push(`${name} has no single refusal`);
    for (const event of body.matchAll(/jsonb_build_object\(([^;]*?)\)\s*\n?\s*\);/gu)) {
      if (/display_name|v_name|v_token|digest|credential/iu.test(event[1].replace(/p_actor_credential/gu, ''))) problems.push(`${name} copies a secret or free text into the audit event`);
    }
  }
  const provision = bodies.find((b) => b.name === 'provision_openppwr_staff_identity')?.body ?? '';
  if (!/p_role NOT IN \('tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor'\)/u.test(provision)) problems.push('provision does not hold the role to the six literals');
  if (!/v_active >= 500\b/u.test(provision)) problems.push('provision has no ceiling of 500');
  const block = bodies.find((b) => b.name === 'block_openppwr_staff_identity')?.body ?? '';
  if (!/ORDER BY i\.id FOR UPDATE/u.test(block)) problems.push('block does not lock the administrators in a fixed order');
  if (!/RAISE EXCEPTION 'the last usable tenant administrator cannot be blocked' USING ERRCODE = 'object_in_use'/u.test(block)) problems.push('block does not refuse the last administrator');
  if (block.indexOf('FOR UPDATE') > block.indexOf('append_openppwr_audit_event')) problems.push('block locks after the audit event');
  if (!/revoked_at = now\(\)/u.test(block)) problems.push('block does not end the sessions');
  if (!/CREATE ROLE openppwr_staff_access NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS/u.test(code)) problems.push('the principal is not NOLOGIN without privileges');
  for (const principal of ['openppwr_app', 'openppwr_auth', 'openppwr_maintenance', 'openppwr_worker', 'openppwr_rotation', 'openppwr_supplier_access']) {
    if (!new RegExp(`REVOKE ALL ON FUNCTION provision_openppwr_staff_identity\\(text, text, text, integer\\) FROM [^;]*${principal}`, 'u').test(code)) problems.push(`provision is not revoked from ${principal}`);
  }
  const grants = [...code.matchAll(/GRANT EXECUTE ON FUNCTION (\w+)\([^)]*\) TO (\w+);/gu)].map((match) => `${match[1]}>${match[2]}`).sort();
  if (grants.join() !== ['block_openppwr_staff_identity>openppwr_staff_access', 'provision_openppwr_staff_identity>openppwr_staff_access', 'renew_openppwr_staff_identity>openppwr_staff_access'].join()) problems.push(`the grants are not exactly three to the principal (${grants.join(' ')})`);
  const actions = [...code.matchAll(/\('(staff_identity\.\w+)', '(\w+)'\)/gu)].map((match) => `${match[2]}|${match[1]}`).sort();
  if (actions.join() !== ['openppwr_staff_access|staff_identity.blocked', 'openppwr_staff_access|staff_identity.provisioned', 'openppwr_staff_access|staff_identity.renewed'].join()) problems.push('the three audit actions are not registered for the principal alone');
  if (/GRANT (SELECT|INSERT|UPDATE|DELETE|ALL)[^;]*TO openppwr_staff_access/u.test(code)) problems.push('the principal is granted a table privilege');
  if (!/assertion failed/u.test(code)) problems.push('no assertions');
  return problems;
}

test('migration 098 states what the specification requires of it', () => {
  assert.deepEqual(migrationProblems(MIGRATION), []);
});

test('negative controls: each damage to the migration is named by the reader', () => {
  const damaged = (from, to) => { assert.ok(MIGRATION.includes(from), `the migration contains ${from}`); return MIGRATION.replace(from, to); };
  const expect = (sql, fragment) => assert.ok(migrationProblems(sql).some((problem) => problem.includes(fragment)), `${fragment}: ${JSON.stringify(migrationProblems(sql))}`);
  // A seventh role in the list of provision.
  expect(damaged("p_role NOT IN ('tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor')",
    "p_role NOT IN ('tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor', 'supplier_user')"), 'outside the six');
  // The ceiling removed.
  expect(damaged('v_active >= 500', 'v_active >= 5000000'), 'ceiling');
  // The lock of the administrators removed.
  expect(damaged('ORDER BY i.id FOR UPDATE;', 'ORDER BY i.id;'), 'lock the administrators');
  // The last-administrator refusal removed.
  expect(damaged("RAISE EXCEPTION 'the last usable tenant administrator cannot be blocked' USING ERRCODE = 'object_in_use'", "RAISE NOTICE 'ok'"), 'last administrator');
  // The sessions are not ended.
  expect(damaged('UPDATE auth_sessions SET revoked_at = now()\n   WHERE tenant_id = v_actor_tenant AND identity_id = p_identity_id AND revoked_at IS NULL AND expires_at > now();\n\n  RETURN QUERY SELECT true',
    'RETURN QUERY SELECT true'), 'end the sessions');
  // A grant to a second principal.
  expect(`${MIGRATION}\nGRANT EXECUTE ON FUNCTION block_openppwr_staff_identity(text, uuid) TO openppwr_rotation;`, 'grants');
  // A table privilege for the principal.
  expect(`${MIGRATION}\nGRANT SELECT ON identities TO openppwr_staff_access;`, 'table privilege');
  // The display name copied into the immutable chain.
  expect(damaged("jsonb_build_object('identityId', v_id, 'role', p_role, 'validDays', p_valid_days)", "jsonb_build_object('identityId', v_id, 'role', p_role, 'name', v_name)"), 'free text');
  // The principal able to log in.
  expect(damaged('CREATE ROLE openppwr_staff_access NOLOGIN', 'CREATE ROLE openppwr_staff_access LOGIN'), 'NOLOGIN');
  // An audit action registered for another principal.
  expect(damaged("('staff_identity.blocked', 'openppwr_staff_access')", "('staff_identity.blocked', 'openppwr_app')"), 'audit actions');
});
