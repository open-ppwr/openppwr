import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { DEFAULT_RATE_LIMIT_RULES, createRateLimiter } from '@openppwr/security';
import { VerdictStubScanner, processNextScanJob } from '@openppwr/worker';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../src/app.mjs';
import { catalogueV2, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let workerPool;
let server;
let baseUrl;
let identities;
let client;
let assessor;
const storageRoot = resolve('.runtime-test', `evreq-${randomUUID()}`);

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

function auth(role, contentType = 'application/json') {
  return { authorization: `Bearer ${identities[role].token}`, 'content-type': contentType };
}

before(async () => {
  database = await startTestDatabase('api-evreq');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  workerPool = createPool(database.workerUrl);
  const bootstrapSecret = randomUUID();
  const app = createApp({ pool, bootstrapToken:bootstrapSecret, storageRoot, rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules: { ...DEFAULT_RATE_LIMIT_RULES, ruleManage: [{ dimension: 'tenant', windowMs: 3_600_000, max: 1000 }] } }) });
  await new Promise((resolveListen) => { server = app.listen(0,'127.0.0.1',resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await jsonRequest('/v2/bootstrap', { method:'POST',headers:{'content-type':'application/json','x-openppwr-bootstrap-token':bootstrapSecret},body:'{}' });
  assert.equal(created.response.status, 201);
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  identities = created.body.identities;
});

after(async () => {
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await workerPool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// Fictional catalogue. P-MULTI has components from two suppliers (Article 16 concerns each of them); P-ONE and P-TWO
// have one supplier each, the same one.
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-A', name: 'Fictional supplier A' }, { id: 'SUP-B', name: 'Fictional supplier B' }],
  materials: [{ id: 'MAT-PAPER', name: 'Fictional board', family: 'paper', isPlastic: false }],
  components: [
    { id: 'CMP-A', name: 'Board body A', materialId: 'MAT-PAPER', supplierId: 'SUP-A', massG: 100 },
    { id: 'CMP-B', name: 'Board lid B', materialId: 'MAT-PAPER', supplierId: 'SUP-B', massG: 50 },
  ],
  packaging: [
    { id: 'P-MULTI', components: ['CMP-A', 'CMP-B'] },
    { id: 'P-ONE', components: ['CMP-A'] },
    { id: 'P-TWO', components: ['CMP-A'] },
  ].map((item) => ({
    id: item.id, name: item.id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-A', recycledContentPct: 40, reusable: false,
    bom: { id: `BOM-${item.id}`, version: 1, lines: item.components.map((componentId) => ({ componentId, quantity: 1, unit: 'piece' })) },
  })),
};

const ART16 = 'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED';
const HEAVY = 'PPWR-K1-A5-4-HEAVY-METALS';
const q = (text, params = []) => database.admin.query(text, params);
const requirements = async (where = '', params = []) => (await q(
  `SELECT id, packaging_id, supplier_id, evidence_type, rule_id, rule_version FROM evidence_requirements WHERE rule_id <> 'OPENPPWR-DEMO-RC' ${where} ORDER BY packaging_id, supplier_id, rule_id, rule_version`, params,
)).rows;

async function acceptFile(requirement) {
  const worker = await createVerifiedContext(pool, identities.worker.token);
  const form = new FormData();
  form.set('requirementId', requirement.id);
  form.set('supplierId', requirement.supplier_id);
  form.set('evidenceType', requirement.evidence_type);
  form.set('file', new Blob([Buffer.from(`%PDF-1.4\nSynthetic ${requirement.id}\n`)], { type: 'application/pdf' }), `declaration-${requirement.id}.pdf`);
  const uploaded = await jsonRequest('/v2/evidence', { method: 'POST', headers: { authorization: `Bearer ${identities.evidence_contributor.token}` }, body: form });
  assert.equal(uploaded.response.status, 202, JSON.stringify(uploaded.body));
  assert.equal((await processNextScanJob({ pool: workerPool, identity: worker, storageRoot, scanner: new VerdictStubScanner({ runtime: 'test' }) })).scanStatus, 'clean');
  const reviewed = await jsonRequest(`/v2/evidence/${uploaded.body.id}/review`, { method: 'POST', headers: auth('evidence_reviewer'), body: JSON.stringify({ decision: 'accepted' }) });
  assert.equal(reviewed.response.status, 200, JSON.stringify(reviewed.body));
  return uploaded.body.id;
}

const latestOutcome = async (packagingId, ruleId) => (await q(
  `SELECT r.outcome, a.evidence_snapshot FROM assessments a JOIN assessment_results r ON r.assessment_id = a.id AND r.tenant_id = a.tenant_id
    WHERE a.packaging_id = $1 AND a.rule_id = $2 ORDER BY a.evaluated_at DESC, a.id DESC LIMIT 1`, [packagingId, ruleId],
)).rows[0] ?? null;

test('U1: packagings imported BEFORE the rule package get their requirements when the package is loaded', async () => {
  const imported = await jsonRequest('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers: { ...auth('packaging_editor'), 'idempotency-key': 'evreq-catalogue' }, body: JSON.stringify(catalogueV2(catalogue)) });
  assert.equal(imported.response.status, 200, JSON.stringify(imported.body));
  assert.equal((await requirements()).length, 0, 'no K1 rule is in force yet, so no requirement of a K1 rule can exist');

  const k1 = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(k1) });
  assert.equal(loaded.response.status, 201, JSON.stringify(loaded.body));
  const created = await requirements();
  assert.ok(created.length > 0, 'loading the package raises requirements for the packagings that were imported earlier');
  assert.ok(created.some((row) => row.packaging_id === 'P-ONE' && row.rule_id === HEAVY && row.evidence_type === 'HEAVY_METALS_DECLARATION'));
});

test('U2: a packaging with components from two suppliers gets one Article 16 requirement per supplier', async () => {
  const rows = await requirements(`AND rule_id = '${ART16}'`);
  const of = (packagingId) => rows.filter((row) => row.packaging_id === packagingId).map((row) => row.supplier_id).sort();
  assert.deepEqual(of('P-MULTI'), ['SUP-A', 'SUP-B']);
  assert.deepEqual(of('P-ONE'), ['SUP-A']);
  assert.deepEqual(of('P-TWO'), ['SUP-A']);
});

test('U1: reconciliation is idempotent and never removes or changes a requirement', async () => {
  const before = await requirements();
  for (let i = 0; i < 2; i += 1) {
    const run = await runAssessment(client, assessor);
    assert.equal(run.status, 201, JSON.stringify(run.body));
  }
  assert.deepEqual(await requirements(), before);
});

test('U3: a packaging-specific file does not satisfy another packaging of the same supplier; supplier-wide files do', async () => {
  const all = await requirements();
  const find = (packagingId, supplierId, ruleId, type) => all.find((row) => row.packaging_id === packagingId && row.supplier_id === supplierId && row.rule_id === ruleId && row.evidence_type === type);
  const heavy = (packagingId) => all.filter((row) => row.packaging_id === packagingId && row.rule_id === HEAVY && row.evidence_type === 'HEAVY_METALS_DECLARATION');
  assert.equal(heavy('P-ONE').length > 0 && heavy('P-TWO').length > 0, true);
  await acceptFile(heavy('P-ONE')[0]);
  // Article 16: one declaration per supplier, shared by the supplier's packagings.
  await acceptFile(find('P-MULTI', 'SUP-A', ART16, 'SUPPLIER_ART16_INFORMATION'));
  await acceptFile(find('P-MULTI', 'SUP-B', ART16, 'SUPPLIER_ART16_INFORMATION'));

  const run = await runAssessment(client, assessor);
  assert.equal(run.status, 201, JSON.stringify(run.body));
  const own = await latestOutcome('P-ONE', HEAVY);
  const other = await latestOutcome('P-TWO', HEAVY);
  assert.ok(own.evidence_snapshot.length > 0, 'the file of P-ONE is seen by P-ONE');
  assert.equal(other.evidence_snapshot.length, 0, 'the file of P-ONE is NOT evidence for P-TWO');
  assert.equal(other.outcome, 'UNKNOWN');

  // Article 16: both suppliers of P-MULTI have information, and P-ONE (supplier A only) is covered by A's declaration.
  assert.equal((await latestOutcome('P-MULTI', ART16)).outcome, 'PASS');
  assert.equal((await latestOutcome('P-ONE', ART16)).outcome, 'PASS');
});
