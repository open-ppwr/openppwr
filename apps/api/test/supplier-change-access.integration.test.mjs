// After a master data update moves a packaging to another supplier, the old supplier must stop seeing that packaging
// (results, gaps, exports, requirements) and stop uploading to it, while its own earlier files stay its own; the new supplier
// sees the packaging and none of the old supplier's files. Through HTTP, on the routes a supplier account really calls.
// Run with:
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
const supplierTokens = { 'SUP-1': `sup1-${randomUUID()}`, 'SUP-2': `sup2-${randomUUID()}` };
const q = (text, params = []) => database.admin.query(text, params);

// The components belong to a third supplier with no account, so the packaging supplier is the only party that owns the
// packaging through its evidence requirements. (A supplier of a component keeps its own Article 16 requirement for the
// packaging; that is a separate question, named in the work-stream report.)
const CATALOGUE = {
  schemaVersion: '1.2',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }, { id: 'SUP-2', name: 'Fictional supplier two' }, { id: 'SUP-3', name: 'Fictional supplier three' }],
  materials: [{ id: 'MAT-PAPER', name: 'Board', family: 'paper', isPlastic: false }],
  components: [{ id: 'CMP-PAPER', name: 'Box', materialId: 'MAT-PAPER', supplierId: 'SUP-3', massG: 10 }],
  packaging: [
    { id: 'PKG-ONE', name: 'Packaging one', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, mass: { value: 50, unit: 'g' }, packagingLevel: 'sales', reusable: false,
      bom: { id: 'BOM-ONE-1', version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }] } },
    { id: 'PKG-TWO', name: 'Packaging two', packagingType: 'sales', country: 'DE', supplierId: 'SUP-2', recycledContentPct: 30, mass: { value: 20, unit: 'g' }, packagingLevel: 'sales', reusable: false,
      bom: { id: 'BOM-TWO-1', version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }] } },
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
  database = await startTestDatabase('api-supplier-change-access');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  storageRoot = resolve('.runtime-test', `supplier-change-${randomUUID()}`);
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

test('after a change of supplier the old supplier sees none of the packaging, may not upload to it, and keeps its own files', async () => {
  const old = supplierTokens['SUP-1'];
  const fresh = supplierTokens['SUP-2'];

  // Before: the supplier of PKG-ONE sees its results and its requirements, and delivers a file.
  const readsBefore = {
    assessments: packagingIds((await call('/v2/assessments?limit=200', { token: old })).body.items),
    gaps: packagingIds((await call('/v2/gaps?limit=200', { token: old })).body.items),
    exported: await exportKind(client, 'assessments', { format: 'csv', token: old }),
    missing: await exportKind(client, 'missing-evidence', { format: 'csv', token: old }),
  };
  assert.deepEqual(readsBefore.assessments, ['PKG-ONE'], 'control: the supplier sees the results of its own packaging and of nobody else\'s');
  assert.ok(readsBefore.gaps.includes('PKG-ONE'), 'control: the run raised gaps on PKG-ONE (positive twin of the refusals below)');
  assert.match(readsBefore.exported.body, /PKG-ONE/u);
  assert.match(readsBefore.missing.body, /PKG-ONE/u);

  const oldRequirements = (await q(
    `SELECT id, supplier_id, evidence_type, status FROM evidence_requirements WHERE tenant_id = $1 AND packaging_id = 'PKG-ONE' AND supplier_id = 'SUP-1' ORDER BY id`, [tenantId])).rows;
  assert.ok(oldRequirements.length > 0);
  const delivered = await upload(old, oldRequirements[0]);
  assert.equal(delivered.status, 202, 'control: before the change the same upload is accepted');
  const deliveredId = (await delivered.json()).id;

  // The change: PKG-ONE moves to SUP-2.
  // The change goes through the import of /v2 (200 with the run; v1 answered 201 on /v1/master-data/imports); the decisions need the compliance manager.
  const moved = await importCatalog(client, { payload: { packaging: [{ id: 'PKG-ONE', supplierId: 'SUP-2' }] }, decisions: { 'PKG-ONE': { conformityMayBeAffected: false, reassessmentRequired: false } } },
    { key: `move-${randomUUID()}`, as: 'compliance_manager', convert: false });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  // The /v2 run does not carry the count of superseded requirements (v1 answered `evidenceRequirements.superseded`); the records say the same.
  assert.ok((await q(`SELECT count(*)::int AS n FROM evidence_requirements WHERE tenant_id = $1 AND packaging_id = 'PKG-ONE' AND supplier_id = 'SUP-1' AND status = 'superseded'`, [tenantId])).rows[0].n > 0);

  // After: nothing of PKG-ONE reaches the old supplier, by any route.
  assert.deepEqual(packagingIds((await call('/v2/assessments?limit=200', { token: old })).body.items), [], 'results');
  assert.ok(!packagingIds((await call('/v2/gaps?limit=200', { token: old })).body.items).includes('PKG-ONE'), 'gaps');
  const exported = await exportKind(client, 'assessments', { format: 'csv', token: old });
  assert.doesNotMatch(exported.body, /PKG-ONE/u, 'export of results');
  assert.doesNotMatch((await exportKind(client, 'gaps', { format: 'csv', token: old })).body, /PKG-ONE/u, 'export of gaps');
  assert.doesNotMatch((await exportKind(client, 'missing-evidence', { format: 'csv', token: old })).body, /PKG-ONE/u, 'missing evidence');
  const requirements = (await call('/v2/evidence-requirements?limit=200', { token: old })).body.items;
  assert.ok(!requirements.some((item) => item.packaging_id === 'PKG-ONE'), 'requirements');

  // It cannot upload to a superseded requirement, and the refusal reads like an unknown requirement.
  const refused = await upload(old, oldRequirements.find((row) => row.id !== oldRequirements[0].id) ?? oldRequirements[0]);
  assert.equal(refused.status, 404);
  assert.equal((await q('SELECT count(*)::int AS n FROM evidence_files WHERE tenant_id = $1 AND supplier_id = $2', [tenantId, 'SUP-1'])).rows[0].n, 1, 'no second file was stored');

  // Its own earlier file is still its own and still listed.
  assert.ok((await call('/v2/evidence?limit=200', { token: old })).body.items.some((item) => item.id === deliveredId));

  // The new supplier sees the packaging, uploads to its own requirement, and does not see the old supplier's file.
  // R2-09: results of the time before the change are not shown to it; a run after the change makes the packaging's result visible.
  assert.deepEqual(packagingIds((await call('/v2/assessments?limit=200', { token: fresh })).body.items), ['PKG-TWO']);
  assert.doesNotMatch((await exportKind(client, 'assessments', { format: 'csv', token: fresh })).body, /PKG-ONE/u);
  assert.equal((await runAssessment(client, assessor)).status, 201);
  assert.deepEqual(packagingIds((await call('/v2/assessments?limit=200', { token: fresh })).body.items), ['PKG-ONE', 'PKG-TWO']);
  assert.match((await exportKind(client, 'assessments', { format: 'csv', token: fresh })).body, /PKG-ONE/u);
  const newRequirement = (await q(
    `SELECT id, supplier_id, evidence_type FROM evidence_requirements WHERE tenant_id = $1 AND packaging_id = 'PKG-ONE' AND supplier_id = 'SUP-2' AND status = 'required' ORDER BY id LIMIT 1`, [tenantId])).rows[0];
  assert.equal((await upload(fresh, newRequirement)).status, 202);
  const freshFiles = (await call('/v2/evidence?limit=200', { token: fresh })).body.items;
  assert.ok(!freshFiles.some((item) => item.id === deliveredId), 'the new supplier does not read the old supplier\'s file');
  assert.ok(freshFiles.length >= 1);
});
