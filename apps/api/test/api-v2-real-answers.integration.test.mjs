// The mirrored routes of `/v2` against a real database: every mirrored list answers in the shape of its contract, a rewrite of a register is not a route,
// and the hand-described routes answer as their contract says. The permission matrix without a database is `v2-mirror.test.mjs`.
// The comparison with `/v1` ended with `/v1` (2.0.0).
//
// Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/api-v2-real-answers.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { inventory } from '../../../scripts/validation/api-inventory.mjs';
import { ROUTE_MODULES } from '../src/route-modules.mjs';
import { startHarness } from './bulk-harness.mjs';

let h;
// The harness mounts only the modules it is given; the computed views of this test (compostability, EPR inputs, re-use counts, rules) are those of the server.
before(async () => { h = await startHarness('api-v2-real-answers', { extraRouteModules: [...ROUTE_MODULES] }); });
after(async () => { await h?.stop(); });

// The contract entries of the mirror, as the inventory reads them from an application with an inert pool.
const mirrored = () => inventory().entries.filter((entry) => entry.module === 'mirror');
// The routes of /v2 that are described by hand are in the modules `catalog` and `views`; the rest is the mirror.
const described = () => inventory().entries.filter((entry) => ['mirror', 'catalog', 'views'].includes(entry.module));
const packagingId = () => 'PKG-A'; // a packaging of the catalogue of `bulk-harness.mjs`

test('1. every mirrored list answers on /v2 in the shape of the contract', async () => {
  let compared = 0;
  for (const entry of mirrored().filter((candidate) => candidate.method === 'get' && candidate.response.schema?.properties?.nextCursor !== undefined)) {
    const path = entry.path.replace(/:[A-Za-z]+/gu, (name) => (name === ':id' ? packagingId() : randomUUID()));
    const second = await h.json(path, { as: 'compliance_manager' });
    assert.ok(second.status < 500, `${entry.path}: ${JSON.stringify(second.body)}`);
    if (second.status !== 200) continue;
    await assertMatchesContract(entry, second);
    compared += 1;
  }
  assert.ok(compared > 0, 'control: at least one list was compared');
});

test('2. a rewrite of a register is not a /v2 route at all', async () => {
  const entry = mirrored().find((candidate) => candidate.method === 'post' && candidate.path === '/v2/packaging/:id/epr-categories');
  assert.ok(entry, 'control: the register route is mirrored');
  const put = await h.json(`/v2/packaging/${packagingId()}/epr-categories`, { method: 'PUT', as: 'compliance_manager', body: {} });
  assert.equal(put.status, 404, 'PUT is removed from /v2 (docs/api/v1-to-v2.json)');
});

test('3. the three hand-described routes answer as their contract says against the real service', async () => {
  for (const path of ['/v2/version', '/v2/permissions']) {
    const answer = await h.json(path, { as: null });
    assert.equal(answer.status, 200, path);
    await assertMatchesContract(mirrored().find((entry) => entry.path === path), answer);
  }
  const session = await h.json('/v2/session', { as: 'compliance_manager' });
  assert.equal(session.status, 200);
  await assertMatchesContract(mirrored().find((entry) => entry.path === '/v2/session'), session);
});

// The hand-described routes of S4 (a to g): the answer of the real handler must fit the closed
// schema of its contract. The numeric and bigint columns arrive as text from the driver;
// the schema names both forms, and this is the test that shows which one the driver gives.
test('4. catalogue, evidence, operators, contact point, audit chain: the real answer fits the closed schema', async () => {
  const entries = described();
  const operator = await h.json('/v2/economic-operators', { method: 'POST', as: 'packaging_editor', body: { legalName: 'Parity GmbH', address: { line: 'Musterstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE' } } });
  assert.equal(operator.status, 201, JSON.stringify(operator.body));
  const operatorPath = `/${operator.body.id}`;
  const reads = ['/v2/catalog/summary', '/v2/catalog/packaging', '/v2/catalog/materials', '/v2/catalog/components', '/v2/catalog/boms', '/v2/catalog/suppliers',
    '/v2/evidence-requirements', '/v2/evidence', '/v2/economic-operators', `/v2/economic-operators${operatorPath}/contact-point`, `/v2/economic-operators${operatorPath}/micro-enterprise-statements`];
  for (const path of reads) {
    const entry = entries.find((candidate) => candidate.method === 'get' && candidate.path === path)
      ?? entries.find((candidate) => candidate.method === 'get' && candidate.path.replace(/:[A-Za-z]+/gu, '_') === path.replace(/\/catalog\/[a-z]+$/u, '/catalog/_').replace(operatorPath, '/_'));
    assert.ok(entry, `${path} has a contract entry`);
    const answer = await h.json(path, { as: 'tenant_admin' });
    assert.equal(answer.status, 200, `${path}: ${JSON.stringify(answer.body)}`);
    await assertMatchesContract(entry, answer);
  }
  const verify = await h.json('/v2/audit/verify', { as: 'tenant_admin' });
  assert.equal(verify.status, 200);
  await assertMatchesContract(entries.find((candidate) => candidate.path === '/v2/audit/verify'), verify);
  const contact = await h.json(`/v2/economic-operators${operatorPath}/contact-point`, { method: 'POST', as: 'packaging_editor', body: { singlePointOfContact: true } });
  assert.equal(contact.status, 201);
  await assertMatchesContract(entries.find((candidate) => candidate.method === 'post' && candidate.path.endsWith('/contact-point')), contact);
  const demo = await h.json('/v2/demo/accounts', { as: null });
  assert.equal(demo.status, 404, 'control: the test deployment is not a demonstration');
});

// The computed views and the routes with several success codes or several formats: the real
// answer fits the closed schema and a format variant answers its media type.
test('5. computed views, several success codes and format variants: the real answer fits its contract', async () => {
  const entries = described();
  const find = (method, path) => entries.find((candidate) => candidate.method === method && candidate.path === path);
  const operator = await h.json('/v2/economic-operators', { method: 'POST', as: 'packaging_editor', body: { legalName: 'Parity Views GmbH', address: { line: 'Musterstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE' } } });
  assert.equal(operator.status, 201, JSON.stringify(operator.body));
  const pkg = packagingId();
  const reads = [
    ['/packaging/:id/compostability', `/packaging/${pkg}/compostability`], ['/packaging/:id/epr-rule-inputs', `/packaging/${pkg}/epr-rule-inputs`],
    ['/packaging/:id/epr-registration-inputs', `/packaging/${pkg}/epr-registration-inputs`], ['/reuse-counts/transport', '/reuse-counts/transport'],
    ['/economic-operators/:id/beverage-sales/totals', `/economic-operators/${operator.body.id}/beverage-sales/totals`],
    ['/economic-operators/:id/site-duty-results', `/economic-operators/${operator.body.id}/site-duty-results`], ['/rules', '/rules'],
  ];
  for (const [template, path] of reads) {
    const second = await h.json(`/v2${path}`, { as: 'compliance_manager' });
    assert.equal(second.status, 200, `${path}: ${JSON.stringify(second.body)}`);
    await assertMatchesContract(find('get', `/v2${template}`), second);
  }
  // Several success codes: the sign-out of a static credential answers 200 with a body, and a session answers 204. Both fit the contract.
  const logout = await h.json('/v2/logout', { method: 'POST', as: 'compliance_manager' });
  await assertMatchesContract(find('post', '/v2/logout'), logout);
  // Format variants: the text and the PDF of the declaration are separate routes that answer the media type of the format.
  for (const [suffix, type] of [['txt', 'text/plain'], ['pdf', 'application/pdf']]) {
    const variant = await h.json(`/v2/packaging/${pkg}/technical-documentation.${suffix}`, { as: 'compliance_manager', raw: true });
    assert.ok([200, 404, 409].includes(variant.status), `technical-documentation.${suffix}: ${variant.status}`);
    if (variant.status === 200) assert.ok(String(variant.headers?.get?.('content-type') ?? variant.contentType ?? '').startsWith(type), suffix);
  }
  const missing = await h.json('/v2/economic-operators/00000000-0000-4000-8000-000000000000/beverage-sales/import?dryRun=true', { method: 'POST', as: 'compliance_manager', body: '' });
  assert.ok([400, 404, 415].includes(missing.status), `an import without a CSV body is refused, not accepted: ${missing.status}`);
});
