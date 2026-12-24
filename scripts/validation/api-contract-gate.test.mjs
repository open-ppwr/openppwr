// Negative controls for the `/v2` contract gate and its generator.
//
// A gate that has only ever passed proves nothing. Each case below breaks the contract in one way the gate exists to
// catch and asserts that it is reported, next to the unbroken input it must not report.
//
//   node --test scripts/validation/api-contract-gate.test.mjs

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAGE_QUERY_SCHEMA, defineRouteContract, pageSchema, v2Module } from '../../apps/api/src/api-version.mjs';
import { buildV1Modules } from '../../apps/api/src/route-modules.mjs';
import { contractFindings, fileFindings, runGate } from './api-contract-gate.mjs';
import { inventory, renderOpenApi } from './api-inventory.mjs';

const ITEM = {
  type: 'object',
  properties: { id: { type: 'string', format: 'uuid' }, name: { type: 'string' }, count: { type: 'integer' } },
  required: ['id', 'name', 'count'],
  additionalProperties: false,
};

function sampleContract({ item = ITEM, permission = 'read' } = {}) {
  return defineRouteContract([{
    method: 'get',
    path: '/v2/samples',
    summary: 'List the samples of the tenant',
    permission,
    limitClass: 'read',
    request: { query: PAGE_QUERY_SCHEMA },
    response: { status: 200, schema: pageSchema(item) },
  }]);
}

// The handler names its permission as a literal, which is what the gate reads. One handler per permission, so that the
// literals found in one handler are exactly the one it checks.
const HANDLERS = {
  read: (deps) => deps.asyncRoute(async (request, response) => { deps.requirePermission(request.identity, 'read'); response.json({}); }),
  'packaging:write': (deps) => deps.asyncRoute(async (request, response) => { deps.requirePermission(request.identity, 'packaging:write'); response.json({}); }),
  'survey:nothing': (deps) => deps.asyncRoute(async (request, response) => { deps.requirePermission(request.identity, 'survey:nothing'); response.json({}); }),
};
const sampleModule = (contract, literal = 'read') => v2Module({
  name: 'samples',
  contract,
  register: (app, deps) => app.get('/v2/samples', deps.rateLimit('read'), HANDLERS[literal](deps)),
});

const without = (schema, field) => ({ ...schema, properties: Object.fromEntries(Object.entries(schema.properties).filter(([name]) => name !== field)), required: schema.required.filter((name) => name !== field) });

test('a served route with a contract entry, a catalogue permission and a matching handler is clean', () => {
  const built = inventory({ v2Modules: [sampleModule(sampleContract())] });
  assert.deepEqual(contractFindings({ routes: built.routes, entries: built.entries }), []);
  assert.equal(built.entries.filter((entry) => entry.module === 'samples').length, 1);
  assert.ok(JSON.parse(built.openapi).paths['/v2/samples'].get.responses['200']);
});

test('a /v2 route added without a contract entry cannot be served', () => {
  // Since the removal of /v1 an added module reaches the application only through a /v2 module, which is held to its contract.
  const rogue = v2Module({ name: 'rogue', contract: sampleContract(), register: (app) => app.get('/v2/rogue', (_request, response) => response.json({})) });
  assert.throws(() => inventory({ v2Modules: [rogue] }), /rogue/u);
  // A route registered by a module of the old kind is not mounted by itself, so there is nothing to serve.
  const old = (app) => { app.get('/v2/rogue', (_request, response) => response.json({})); };
  const built = inventory({ v1Modules: [...buildV1Modules({}), old], v2Modules: [sampleModule(sampleContract())] });
  assert.equal(built.routes.some((route) => route.path === '/v2/rogue'), false);
});

test('a contract entry with no route is reported', () => {
  const built = inventory({ v2Modules: [sampleModule(sampleContract())] });
  const routes = built.routes.filter((route) => route.path !== '/v2/samples');
  const findings = contractFindings({ routes, entries: built.entries });
  assert.equal(findings.length, 1);
  assert.match(findings[0], /GET \/v2\/samples has a ROUTE_CONTRACT entry and no route/u);
});

test('a permission the registry does not hold, or one the handler does not check, is reported', () => {
  const unknown = inventory({ v2Modules: [sampleModule(sampleContract({ permission: 'survey:nothing' }), 'survey:nothing')] });
  assert.match(contractFindings({ routes: unknown.routes, entries: unknown.entries }).join('\n'), /survey:nothing, which the permission registry does not hold/u);
  const mismatch = inventory({ v2Modules: [sampleModule(sampleContract({ permission: 'read' }), 'packaging:write')] });
  assert.match(contractFindings({ routes: mismatch.routes, entries: mismatch.entries }).join('\n'), /declares permission read and its handler checks packaging:write/u);
});

test('the generated document equals itself and differs after a hand edit', () => {
  const entries = sampleContract().map((entry) => ({ module: 'samples', ...entry }));
  const document = renderOpenApi(entries);
  assert.deepEqual(fileFindings({ expected: document, actual: document, path: 'openapi-v2.json' }), []);
  const edited = document.replace('List the samples of the tenant', 'List the samples');
  const findings = fileFindings({ expected: document, actual: edited, path: 'openapi-v2.json' });
  assert.equal(findings.length, 1);
  assert.match(findings[0], /differs from the generated document at line/u);
  assert.equal(fileFindings({ expected: document, actual: null, path: 'openapi-v2.json' }).length, 1);
});

test('removing a field from a response schema, or changing its type, changes the generated document and the gate reports it', () => {
  const committed = renderOpenApi(sampleContract().map((entry) => ({ module: 'samples', ...entry })));
  const dropped = renderOpenApi(sampleContract({ item: without(ITEM, 'count') }).map((entry) => ({ module: 'samples', ...entry })));
  const retyped = renderOpenApi(sampleContract({ item: { ...ITEM, properties: { ...ITEM.properties, count: { type: 'string' } } } }).map((entry) => ({ module: 'samples', ...entry })));
  assert.notEqual(dropped, committed);
  assert.notEqual(retyped, committed);
  assert.equal(fileFindings({ expected: dropped, actual: committed, path: 'openapi-v2.json' }).length, 1, 'a removed field must fail the gate');
  assert.equal(fileFindings({ expected: retyped, actual: committed, path: 'openapi-v2.json' }).length, 1, 'a changed type must fail the gate');
});

test('the document is deterministic and carries the permission, the limit class and the security scheme', () => {
  const entries = sampleContract().map((entry) => ({ module: 'samples', ...entry }));
  assert.equal(renderOpenApi(entries), renderOpenApi([...entries].reverse()));
  const operation = JSON.parse(renderOpenApi(entries)).paths['/v2/samples'].get;
  assert.equal(operation['x-openppwr-permission'], 'read');
  assert.equal(operation['x-openppwr-rate-limit-class'], 'read');
  assert.deepEqual(operation.parameters.map((parameter) => parameter.name), ['limit', 'cursor']);
});

test('the committed contract files match what the code generates now', async () => {
  const { findings } = await runGate();
  assert.deepEqual(findings, []);
});

test('no schema of the committed document lets a field through that the contract does not name', async () => {
  const { readFileSync } = await import('node:fs');
  const document = JSON.parse(readFileSync(new URL('../../docs/api/openapi-v2.json', import.meta.url), 'utf8'));
  const open = [];
  const walk = (node, where) => {
    if (Array.isArray(node)) { node.forEach((item, index) => walk(item, `${where}[${index}]`)); return; }
    if (node === null || typeof node !== 'object') return;
    if (node.properties !== undefined && typeof node.properties === 'object' && node.type !== undefined && node.additionalProperties !== false && !where.includes('/requestBody/content/multipart')) open.push(where);
    for (const [key, value] of Object.entries(node)) walk(value, `${where}/${key}`);
  };
  walk(document.paths, '');
  assert.deepEqual(open, []);
  // Control: the walk does see an open object.
  const probe = []; const copy = { a: { type: 'object', properties: { x: { type: 'string' } } } };
  (function find(node, where) { if (node && typeof node === 'object') { if (node.properties && node.additionalProperties !== false) probe.push(where); for (const [k, v] of Object.entries(node)) find(v, `${where}/${k}`); } })(copy, '');
  assert.equal(probe.length, 1);
});
