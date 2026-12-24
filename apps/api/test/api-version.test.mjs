// Unit tests of the `/v2` mechanism: contract definition, registration against the contract, the cursor, the test
// helper, and the guarantee that `/v2` routes sit behind the same authentication and security headers as `/v1`.
// No database. The 429 and the authenticated paths of `/v2` are proved in `api-v2-wiring.integration.test.mjs`.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { assertMatchesContract } from '@openppwr/testing/contract';
import {
  ERROR_RESPONSE_SCHEMA, PAGE_QUERY_SCHEMA, decodeCursor, defineRouteContract, encodeCursor, pageSchema, parsePageQuery, registerV2Modules, v2Module,
} from '../src/api-version.mjs';
import { createApp } from '../src/app.mjs';

const ITEM = {
  type: 'object',
  properties: { id: { type: 'string', format: 'uuid' }, name: { type: 'string', minLength: 1 }, count: { type: 'integer', minimum: 0 } },
  required: ['id', 'name', 'count'],
  additionalProperties: false,
};

const entry = (overrides = {}) => ({
  method: 'get',
  path: '/v2/examples',
  summary: 'List the examples of the tenant',
  permission: 'read',
  limitClass: 'read',
  request: { query: PAGE_QUERY_SCHEMA },
  response: { status: 200, schema: pageSchema(ITEM) },
  ...overrides,
});

test('a well-formed contract is accepted and frozen', () => {
  const contract = defineRouteContract([entry()]);
  assert.equal(Object.isFrozen(contract), true);
  assert.equal(contract[0].bodyLimit, null);
  assert.deepEqual(contract[0].errors, [400, 401, 404, 429]);
});

test('a contract that is not well-formed is refused, one defect at a time', () => {
  const refused = [
    ['a path outside /v2', entry({ path: '/v1/examples' })],
    ['a path with an empty segment', entry({ path: '/v2//examples' })],
    ['an unknown rate-limit class', entry({ limitClass: 'noSuchClass' })],
    ['an unknown key', entry({ extra: true })],
    ['a body on a GET', entry({ request: { body: ITEM }, bodyLimit: '16kb' })],
    ['a POST body without a limit', entry({ method: 'post', request: { body: ITEM }, response: { status: 201, schema: ITEM } })],
    ['an open object schema', entry({ response: { status: 200, schema: { type: 'object', properties: { a: { type: 'string' } } } } })],
    ['a keyword outside the subset', entry({ response: { status: 200, schema: { type: 'string', $ref: '#/x' } } })],
    ['a required name that is not declared', entry({ response: { status: 200, schema: { type: 'object', properties: {}, required: ['a'], additionalProperties: false } } })],
    ['a non-2xx success status', entry({ response: { status: 404, schema: ITEM } })],
    ['a non-scalar query parameter', entry({ request: { query: { type: 'object', properties: { a: { type: 'object', properties: {}, additionalProperties: false } }, additionalProperties: false } } })],
    ['params that do not match the path', entry({ path: '/v2/examples/:id', request: { params: { type: 'object', properties: { other: { type: 'string' } }, additionalProperties: false } } })],
    ['an error status the API never answers with', entry({ errors: [418] })],
  ];
  for (const [what, candidate] of refused) assert.throws(() => defineRouteContract([candidate]), /ROUTE_CONTRACT/u, what);
  assert.throws(() => defineRouteContract([entry(), entry()]), /declared twice/u);
  assert.throws(() => defineRouteContract([]), /non-empty/u);
});

function appStub() {
  const registered = [];
  const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map((method) => [method, (path) => { registered.push(`${method} ${path}`); }]));
  return { app, registered };
}

test('registration holds a module to its contract in both directions', () => {
  const contract = defineRouteContract([entry(), entry({ method: 'delete', path: '/v2/examples/:id', request: { params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'], additionalProperties: false } }, response: { status: 204 } })]);
  const handler = () => {};

  const ok = appStub();
  registerV2Modules(ok.app, [v2Module({ name: 'examples', contract, register: (app) => { app.get('/v2/examples', handler); app.delete('/v2/examples/:id', handler); } })], {});
  assert.deepEqual(ok.registered, ['get /v2/examples', 'delete /v2/examples/:id']);

  const undeclared = appStub();
  assert.throws(() => registerV2Modules(undeclared.app, [v2Module({ name: 'examples', contract, register: (app) => { app.get('/v2/examples', handler); app.delete('/v2/examples/:id', handler); app.post('/v2/examples', handler); } })], {}), /not in its ROUTE_CONTRACT/u);

  const missing = appStub();
  assert.throws(() => registerV2Modules(missing.app, [v2Module({ name: 'examples', contract, register: (app) => { app.get('/v2/examples', handler); } })], {}), /did not register it/u);

  const middleware = appStub();
  assert.throws(() => registerV2Modules(middleware.app, [v2Module({ name: 'examples', contract, register: (app) => { app.use(handler); } })], {}), /app\.use\(\)/u);

  const twice = appStub();
  assert.throws(() => registerV2Modules(twice.app, [v2Module({ name: 'examples', contract, register: (app) => { app.get('/v2/examples', handler); app.get('/v2/examples', handler); } })], {}), /twice/u);

  const clash = appStub();
  const first = v2Module({ name: 'one', contract: defineRouteContract([entry()]), register: (app) => app.get('/v2/examples', handler) });
  const second = v2Module({ name: 'two', contract: defineRouteContract([entry()]), register: (app) => app.get('/v2/examples', handler) });
  assert.throws(() => registerV2Modules(clash.app, [first, second], {}), /two v2 modules/u);
});

test('the cursor round-trips and a damaged one is a 400, never a crash', () => {
  const position = { after: randomUUID() };
  assert.deepEqual(decodeCursor(encodeCursor(position)), position);
  for (const bad of ['', '!!!', 'bm90LWpzb24', Buffer.from('[1]').toString('base64url'), 'a'.repeat(2000)]) {
    assert.throws(() => decodeCursor(bad), (error) => error.code === 'CURSOR_INVALID' && error.status === 400, bad.slice(0, 20));
  }
  assert.throws(() => encodeCursor([1]), TypeError);
});

test('page size: the edges pass and one beyond is refused, not clamped', () => {
  assert.equal(parsePageQuery({}).limit, 100);
  assert.equal(parsePageQuery({ limit: '1' }).limit, 1);
  assert.equal(parsePageQuery({ limit: '500' }).limit, 500);
  for (const bad of ['0', '501', '-1', '1.5', 'abc', ['1']]) {
    assert.throws(() => parsePageQuery({ limit: bad }), (error) => error.code === 'PAGINATION_INVALID' && error.status === 400, String(bad));
  }
  assert.throws(() => parsePageQuery({ cursor: ['x'] }), (error) => error.code === 'CURSOR_INVALID');
});

const SAMPLE_ID = '00000000-0000-4000-8000-000000000001';
const GOOD_PAGE = { items: [{ id: SAMPLE_ID, name: 'a', count: 1 }], limit: 100, nextCursor: null };

test('the contract helper accepts the contract answer and refuses a missing field, an extra field and a changed type', async () => {
  const [route] = defineRouteContract([entry()]);
  await assertMatchesContract(route, { status: 200, body: GOOD_PAGE });

  const withoutField = { ...GOOD_PAGE, items: [{ id: SAMPLE_ID, name: 'a' }] };
  await assert.rejects(assertMatchesContract(route, { status: 200, body: withoutField }), /count: required property is missing/u);
  const withExtra = { ...GOOD_PAGE, items: [{ id: SAMPLE_ID, name: 'a', count: 1, secret: 'x' }] };
  await assert.rejects(assertMatchesContract(route, { status: 200, body: withExtra }), /secret: property is not in the contract/u);
  const changedType = { ...GOOD_PAGE, items: [{ id: SAMPLE_ID, name: 'a', count: '1' }] };
  await assert.rejects(assertMatchesContract(route, { status: 200, body: changedType }), /expected integer/u);
  const droppedEnvelope = { items: GOOD_PAGE.items };
  await assert.rejects(assertMatchesContract(route, { status: 200, body: droppedEnvelope }), /nextCursor: required property is missing/u);
});

test('the contract helper checks refusals against the error body and the listed statuses', async () => {
  const [route] = defineRouteContract([entry()]);
  await assertMatchesContract(route, { status: 401, body: { error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.' } } });
  await assert.rejects(assertMatchesContract(route, { status: 401, body: { error: { message: 'x' } } }), /code: required property is missing/u);
  await assert.rejects(assertMatchesContract(route, { status: 422, body: { error: { code: 'X', message: 'x' } } }), /does not list/u);
  assert.equal(ERROR_RESPONSE_SCHEMA.required[0], 'error');
});

test('a /v2 route is behind the same authentication and security headers as /v2', async () => {
  const contract = defineRouteContract([entry()]);
  const module = v2Module({ name: 'examples', contract, register: (app) => app.get('/v2/examples', (_request, response) => response.json(GOOD_PAGE)) });
  const app = createApp({ pool: {}, bootstrapToken: `bootstrap-${randomUUID()}`, v2Modules: [module] });
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const v2 = await fetch(`${base}/v2/examples`);
    const v1 = await fetch(`${base}/v2/catalog/summary`);
    assert.equal(v2.status, 401);
    assert.equal(v1.status, 401);
    assert.equal((await v2.json()).error.code, 'AUTHENTICATION_REQUIRED');
    await v1.arrayBuffer();
    for (const name of ['x-content-type-options', 'cache-control', 'x-frame-options', 'content-security-policy']) {
      assert.ok(v2.headers.get(name), `${name} missing on /v2`);
      assert.equal(v2.headers.get(name), v1.headers.get(name), `${name} differs between /v2 and /v2`);
    }
    const unknown = await fetch(`${base}/v2/not-a-route`);
    assert.equal(unknown.status, 401, 'an unmatched /v2 path must not be reachable without a credential either');
    await unknown.arrayBuffer();
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('an entry may list further success statuses, each with its own schema, and the helper holds an answer to the one it has', async () => {
  const REVOKED = { type: 'object', properties: { revoked: { type: 'boolean' } }, required: ['revoked'], additionalProperties: false };
  const [route] = defineRouteContract([entry({ method: 'post', path: '/v2/sessions/end', response: { status: 204 }, otherResponses: [{ status: 200, schema: REVOKED }], request: {} })]);
  await assertMatchesContract(route, { status: 204 });
  await assertMatchesContract(route, { status: 200, body: { revoked: false } });
  await assert.rejects(assertMatchesContract(route, { status: 200, body: { revoked: false, extra: 1 } }), /extra/u);
  await assert.rejects(assertMatchesContract(route, { status: 201, body: {} }), /does not list/u);
  // Negative controls of the definition itself.
  const define = (otherResponses) => () => defineRouteContract([entry({ method: 'post', path: '/v2/sessions/end', response: { status: 204 }, otherResponses, request: {} })]);
  assert.throws(define([{ status: 204 }]), /names a success status twice/u);
  assert.throws(define([]), /non-empty list/u);
  assert.throws(define([{ status: 200 }]), /schema/u);
  assert.throws(define([{ status: 404, schema: REVOKED }]), /2xx/u);
});
