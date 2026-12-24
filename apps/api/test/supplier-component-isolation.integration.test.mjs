// A supplier of a COMPONENT of a packaging has its own Article 16 requirement for that packaging, but sees nothing of the
// packaging's results, gaps, rules or other suppliers (decision 2026-12-22): only the packaging's own supplier does. Two component
// suppliers and one packaging supplier on one packaging, through HTTP. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/supplier-change-access.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { exportKind, importCatalog, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
let client;
let assessor;
let storageRoot;
const supplierTokens = { 'SUP-1': `sup1-${randomUUID()}`, 'SUP-2': `sup2-${randomUUID()}`, 'SUP-3': `sup3-${randomUUID()}` };
const q = (text, params = []) => database.admin.query(text, params);

const CATALOGUE = {
  schemaVersion: '1.2',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }, { id: 'SUP-2', name: 'Fictional supplier two' }, { id: 'SUP-3', name: 'Fictional supplier three' }],
  materials: [{ id: 'MAT-PAPER', name: 'Board', family: 'paper', isPlastic: false }],
  components: [
    { id: 'CMP-BODY', name: 'Body', materialId: 'MAT-PAPER', supplierId: 'SUP-2', massG: 10 },
    { id: 'CMP-LID', name: 'Lid', materialId: 'MAT-PAPER', supplierId: 'SUP-3', massG: 5 },
  ],
  packaging: [
    { id: 'PKG-ONE', name: 'Packaging one', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, mass: { value: 15, unit: 'g' }, packagingLevel: 'sales', reusable: false,
      bom: { id: 'BOM-ONE-1', version: 1, lines: [{ componentId: 'CMP-BODY', quantity: 1, unit: 'piece' }, { componentId: 'CMP-LID', quantity: 1, unit: 'piece' }] } },
  ],
};

async function call(path, { method = 'GET', token, body, headers = {}, raw } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${token ?? identities.compliance_manager.token}`, ...headers },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const type = response.headers.get('content-type') ?? '';
  return { status: response.status, body: type.includes('json') ? await response.json() : await response.text() };
}
const json = { 'content-type': 'application/json' };
const upload = (token, requirement) => {
  const form = new FormData();
  form.set('requirementId', requirement.id);
  form.set('supplierId', requirement.supplier_id);
  form.set('evidenceType', requirement.evidence_type);
  form.set('file', new Blob([Buffer.from(`%PDF-1.4\nSynthetic ${randomUUID()}\n`)], { type: 'application/pdf' }), 'declaration.pdf');
  return fetch(`${baseUrl}/v2/evidence`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
};
const packagingIds = (items) => [...new Set(items.map((item) => item.packaging_id ?? item.packagingId))].sort();

before(async () => {
  database = await startTestDatabase('api-supplier-component-isolation');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  storageRoot = resolve('.runtime-test', `supplier-component-${randomUUID()}`);
  const big = [{ dimension: 'subject', windowMs: 60_000, max: 1_000_000 }];
  const bootstrapSecret = `boot-${randomUUID()}-${randomUUID()}`;
  const app = createApp({
    pool, bootstrapToken: bootstrapSecret, storageRoot,
    rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules: { ...DEFAULT_RATE_LIMIT_RULES, read: big, import: big, ruleManage: big, assessmentRun: big, bulkExport: big, evidenceUpload: big } }),
  });
  await new Promise((done) => { server = app.listen(0, '127.0.0.1', done); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { ...json, 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  tenantId = (await q('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  // /v2 answers 200 with the run (v1 answered 201); the file is converted to the /v2 shape by importCatalog.
  const imported = await importCatalog(client, CATALOGUE, { key: 'change-access-catalogue', as: 'packaging_editor' });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const k1 = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  const loaded = await call('/v2/rule-packages', { method: 'POST', token: identities.tenant_admin.token, body: k1, headers: json });
  // /v2 answers 201 (a package was created), v1 answered 200.
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  // The response says how many requirements loading the package created (wiring: evidenceRequirementsCreated).
  assert.ok(loaded.body.evidenceRequirementsCreated > 0, JSON.stringify(loaded.body));
  for (const [supplierId, token] of Object.entries(supplierTokens)) {
    await q(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,$3,'supplier_user',$4,$5)`, [tenantId, randomUUID(), `account of ${supplierId}`, supplierId, tokenHash(token)]);
  }
  const run = await runAssessment(client, assessor);
  assert.equal(run.status, 201, JSON.stringify(run.body).slice(0, 400));
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((done) => server?.close(done));
  await assessor?.stop();
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('a supplier of a component sees its own requirements and files and nothing of the packaging; the packaging supplier sees as before', async () => {
  const owner = supplierTokens['SUP-1'];
  const components = ['SUP-2', 'SUP-3'];

  // Positive control: the packaging supplier sees results, gaps and both exports, and the K1 run raised gaps on the packaging.
  assert.deepEqual(packagingIds((await call('/v2/assessments?limit=200', { token: owner })).body.items), ['PKG-ONE']);
  assert.ok(packagingIds((await call('/v2/gaps?limit=200', { token: owner })).body.items).includes('PKG-ONE'));
  assert.match((await exportKind(client, 'assessments', { format: 'csv', token: owner })).body, /PKG-ONE/u);
  assert.match((await exportKind(client, 'gaps', { format: 'csv', token: owner })).body, /PKG-ONE/u);

  // Each component supplier holds requirements of its own for the packaging (the premise of the decision).
  const own = {};
  for (const supplier of components) {
    own[supplier] = (await q(`SELECT id, supplier_id, evidence_type FROM evidence_requirements WHERE tenant_id = $1 AND packaging_id = 'PKG-ONE' AND supplier_id = $2 AND status <> 'superseded' ORDER BY id`, [tenantId, supplier])).rows;
    assert.ok(own[supplier].length > 0, `control: ${supplier} has requirements on the packaging`);
  }

  for (const supplier of components) {
    const token = supplierTokens[supplier];
    const assessments = await call('/v2/assessments?limit=200', { token });
    const gaps = await call('/v2/gaps?limit=200', { token });
    assert.equal(assessments.status, 200);
    assert.deepEqual(assessments.body.items, [], `${supplier}: no results of the packaging`);
    assert.deepEqual(gaps.body.items, [], `${supplier}: no gaps of the packaging`);
    for (const resource of ['assessments', 'gaps']) {
      const exported = await exportKind(client, resource, { format: 'csv', token });
      assert.ok(!/PKG-ONE/u.test(String(exported.body)), `${supplier}: the ${resource} export names nothing of the packaging`);
    }
    // Not scoped resources (the BOM, components, packaging masters) stay out of reach.
    for (const resource of ['packaging', 'components', 'bom-lines']) {
      assert.equal((await exportKind(client, resource, { format: 'csv', token })).status, 404, `${supplier}: ${resource} export`);
    }
    // Its own requirements and files, and only those.
    const requirements = (await call('/v2/evidence-requirements', { token })).body.items;
    assert.deepEqual(requirements.map((row) => row.supplier_id ?? row.supplierId), requirements.map(() => supplier));
    assert.equal(requirements.length, own[supplier].length, `${supplier}: its own requirements`);
    // Positive control: it can deliver evidence for its own requirement.
    const delivered = await upload(token, own[supplier][0]);
    assert.equal(delivered.status, 202, `${supplier}: own upload`);
  }
  // The files of one component supplier are invisible to the other.
  const filesOf = async (supplier) => (await call('/v2/evidence?limit=200', { token: supplierTokens[supplier] })).body.items.map((row) => row.supplier_id ?? row.supplierId);
  assert.deepEqual([...new Set(await filesOf('SUP-2'))], ['SUP-2']);
  assert.deepEqual([...new Set(await filesOf('SUP-3'))], ['SUP-3']);
  // And neither may upload against the other's requirement.
  assert.equal((await upload(supplierTokens['SUP-2'], own['SUP-3'][0])).status, 404);
});
