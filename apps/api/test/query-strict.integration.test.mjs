// A query parameter the contract of a route does not declare is refused with 400 QUERY_PARAMETER_UNKNOWN and its name, on every GET route of /v2.
// Before, a misspelt filter (`outcom=FAIL`) answered the whole list and the caller took it for a narrowed one. The routes are read from the published
// contract (docs/api/openapi-v2.json, generated from the route contracts of every module), so a route added later is covered without a line here.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/query-strict.integration.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { ROUTE_MODULES } from '../src/route-modules.mjs';
import { startHarness } from './bulk-harness.mjs';

const document = JSON.parse(readFileSync(new URL('../../../docs/api/openapi-v2.json', import.meta.url), 'utf8'));
const routes = Object.entries(document.paths).filter(([, item]) => item.get).map(([path, item]) => ({
  path, declared: (item.get.parameters ?? []).filter((parameter) => parameter.in === 'query').map((parameter) => parameter.name),
}));
const ROLES = ['tenant_admin', 'compliance_manager', 'evidence_reviewer', 'read_only_auditor', 'packaging_editor'];
let h;
before(async () => { h = await startHarness('api-query-strict', { extraRouteModules: [...ROUTE_MODULES] }); });
after(async () => { await h?.stop(); });

const urlOf = (path, query) => `${path.replace(/\{[^}]+\}/gu, '00000000-0000-4000-8000-000000000000')}?${query}`;
const refusedAs = async (path, query, roles) => {
  for (const as of roles) {
    const answer = await h.raw(urlOf(path, query), { as });
    if (answer.status === 400) { const body = await answer.json(); if (body.error.code === 'QUERY_PARAMETER_UNKNOWN') return { as, body }; }
    else await answer.arrayBuffer();
  }
  return null;
};

test('the contract lists GET routes with and without query parameters', () => {
  assert.ok(routes.length > 100, `routes: ${routes.length}`);
  assert.ok(routes.some((route) => route.declared.length > 0) && routes.some((route) => route.declared.length === 0));
});

test('every GET route of the contract refuses a parameter it does not declare, naming it', async () => {
  const notRefused = [];
  for (const { path } of routes) {
    const refused = await refusedAs(path, 'outcom=FAIL', ROLES);
    if (!refused) { notRefused.push(path); continue; }
    assert.match(refused.body.error.message, /outcom/u, `${path}: the answer names the parameter`);
  }
  assert.deepEqual(notRefused, [], 'GET routes that answered something else than QUERY_PARAMETER_UNKNOWN for every role tried');
});

test('control: a declared parameter is never taken for an unknown one', async () => {
  let checked = 0;
  for (const { path, declared } of routes) {
    for (const name of declared) {
      const answer = await h.raw(urlOf(path, `${name}=1`), { as: 'tenant_admin' });
      const text = await answer.text();
      assert.equal(/QUERY_PARAMETER_UNKNOWN/u.test(text), false, `${path}?${name}`);
      checked += 1;
    }
  }
  assert.ok(checked > 100, `declared parameters tried: ${checked}`);
});

test('the filter that was misspelt in the report: the list is refused, the right spelling narrows it', async () => {
  const wrong = await h.json('/v2/assessments?outcom=FAIL');
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error.code, 'QUERY_PARAMETER_UNKNOWN');
  assert.equal((await h.json('/v2/assessments?outcome=FAIL')).status, 200);
});
