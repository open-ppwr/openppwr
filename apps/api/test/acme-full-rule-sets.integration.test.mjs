// Two whole-product runs on the full ACME demonstration set (32 packaging records), through the API:
//
//   1. the complete K1 package (every rule it carries) loaded and assessed: no 500, the run time measured and printed as
//      `ACME_K1_RUN_MS=...` for the work-stream report, and a freeze that is refused with the list of what is missing;
//   2. the four demonstration rules, the whole visitor path: reset -> import -> evidence -> assessment -> gaps closed by the three
//      routes a visitor has (evidence, recycled content, master data) -> freeze -> dossier with its sums verified.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/acme-full-rule-sets.integration.test.mjs

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { acmeRowVersion2, createAcmeCatalog, createAcmeSupplementalCsv, createAcmeValidJsonImportUpgraded, createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { VerdictStubScanner, processNextScanJob } from '@openppwr/worker';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../src/app.mjs';
import { catalogueV2, freezeReview, generateDossier, importCatalog, importMasterDataCsv, makeClient, reassessGap, runAssessment, startTestAssessor } from './v2-client.mjs';

const environments = [];
after(async () => {
  for (const env of environments) {
    env.server.closeAllConnections?.();
    await new Promise((done) => env.server.close(done));
    await env.pool.end();
    await env.workerPool.end();
    await env.assessor.stop();
    await env.database.stop();
    await rm(env.storageRoot, { recursive: true, force: true });
  }
});

// One tenant, the 32 ACME packaging records (28 by JSON, 4 by CSV, as the demonstration journey loads them) and the given
// rule package.
async function startEnvironment(name, rulePackageFile, { legacyColumns = false } = {}) {
  // The test runner installs the legacy fixture rule at bootstrap; a visitor's deployment has no rule until a package is loaded.
  delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE;
  const database = await startTestDatabase(name);
  await migrate(database.adminUrl);
  const pool = createPool(database.runtimeUrl);
  const workerPool = createPool(database.workerUrl);
  const storageRoot = resolve('.runtime-test', `${name}-${randomUUID()}`);
  const big = [{ dimension: 'subject', windowMs: 60_000, max: 1_000_000 }];
  const rules = { ...DEFAULT_RATE_LIMIT_RULES };
  for (const key of Object.keys(rules)) rules[key] = big;
  const bootstrapSecret = `boot-${randomUUID()}-${randomUUID()}`;
  const app = createApp({
    pool, bootstrapToken: bootstrapSecret, storageRoot,
    rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules }),
  });
  const server = await new Promise((done) => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
  const env = { database, pool, workerPool, server, storageRoot, baseUrl: `http://127.0.0.1:${server.address().port}` };
  environments.push(env);
  const created = await fetch(`${env.baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  env.identities = bootstrapped.identities;
  env.client = makeClient({ baseUrl: env.baseUrl, tokenOf: (role) => env.identities[role].token });
  env.assessor = startTestAssessor(database);
  env.call = async (path, { method = 'GET', as = 'compliance_manager', body, headers = {} } = {}) => {
    const response = await fetch(`${env.baseUrl}${path}`, {
      method, headers: { authorization: `Bearer ${env.identities[as].token}`, ...headers }, body,
    });
    const text = await response.text();
    let parsed = text;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: parsed };
  };
  const jsonHeaders = { 'content-type': 'application/json' };
  const documents = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', rulePackageFile), 'utf8'));
  const loaded = await env.call('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: JSON.stringify(documents), headers: jsonHeaders });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  env.loaded = loaded.body;
  // The catalogue as a visitor loads it: 28 records by JSON, 4 by CSV. Version 2 answers 200 with the run (rowCounts), also for the CSV file.
  // The four demonstration rules (format 1) read the legacy columns `packaging_type` and `recycled_content_pct`, which a file of version 2 does not
  // write: with `legacyColumns` the figures of the 1.x fixture are set on them, as a database upgraded from 1.4.0 carries them, and the file is
  // applied once more with every record renamed so that the evidence requirements follow the data.
  env.importCatalogue = async (tag) => {
    const sample = legacyColumns ? createAcmeValidJsonImportUpgraded() : createAcmeValidJsonImportV2();
    const first = await importCatalog(env.client, sample, { key: `${tag}-json` });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.rowCounts.rejected, 0);
    const second = await importMasterDataCsv(env.client, createAcmeSupplementalCsv(), { key: `${tag}-csv` });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.rowCounts.rejected, 0);
    if (!legacyColumns) return;
    const catalogue = createAcmeCatalog();
    for (const row of catalogue.packaging) await database.admin.query('UPDATE packaging SET recycled_content_pct = $1, packaging_type = $2 WHERE id = $3', [row.recycledContentPct ?? null, row.packagingType ?? null, row.id]);
    const renamed = { ...sample, packaging: catalogue.packaging.map((row) => ({ ...acmeRowVersion2(row), name: `${row.name} (updated)` })) };
    const again = await importCatalog(env.client, { payload: renamed, decisions: Object.fromEntries(renamed.packaging.map((row) => [row.id, { conformityMayBeAffected: false, reassessmentRequired: false }])) }, { key: `${tag}-again`, as: 'compliance_manager' });
    assert.equal(again.status, 200, JSON.stringify(again.body));
  };
  env.count = async (sql) => Number((await database.admin.query(sql)).rows[0].n);
  await env.importCatalogue('first');
  assert.equal(await env.count('SELECT count(*)::int AS n FROM packaging'), 32);
  return env;
}

test('the complete K1 package on the 32 ACME packaging records: loads, assesses without a server error, and the freeze is refused with a list', async () => {
  const env = await startEnvironment('api-acme-k1', 'ppwr-k1-rule-package.json');
  assert.ok(env.loaded.rulesAdded >= 70, `the package carries its rules (${env.loaded.rulesAdded})`);

  const started = performance.now();
  const run = await runAssessment(env.client, env.assessor);
  const elapsedMs = Math.round(performance.now() - started);
  console.log(`ACME_K1_RUN_MS=${elapsedMs} rules=${env.loaded.rulesAdded} packaging=32 status=${run.status}`);
  assert.ok(run.status < 500, `the run answered ${run.status}: ${JSON.stringify(run.body).slice(0, 400)}`);
  assert.equal(run.status, 201, JSON.stringify(run.body).slice(0, 400));
  const outcomes = run.body.outcomes ?? {};
  console.log(`ACME_K1_OUTCOMES=${JSON.stringify(outcomes)}`);
  assert.ok(Object.values(outcomes).reduce((sum, n) => sum + n, 0) >= 32 * 10, 'every packaging was assessed against many rules');

  // The data of the demonstration set does not answer every rule: the freeze names what is missing instead of passing.
  // The freeze is a job in version 2: it is refused by the job, with the same code and the readiness report (as text, parsed by the client).
  const frozen = await freezeReview(env.client, env.assessor, { locale: 'en' });
  assert.equal(frozen.status, 409, JSON.stringify(frozen.body).slice(0, 600));
  assert.match(frozen.body.error.code, /^READY_FOR_REVIEW_(INCOMPLETE|BLOCKED)$/u);
  const readiness = frozen.body.readiness;
  assert.ok(readiness, 'the refusal carries the readiness detail');
  assert.equal(readiness.packagingCount, 32);
  console.log(`ACME_K1_RULES_IN_FORCE=${readiness.rulesInForce.length} of ${env.loaded.rulesAdded}`);
  assert.ok(readiness.rulesInForce.length > 0 && readiness.rulesInForce.length <= env.loaded.rulesAdded);
  const listed = readiness.missingAssessments.count + readiness.blockingOutcomes.count + readiness.openGaps.count;
  assert.ok(listed > 0, 'the refusal lists what stands in the way');
  for (const part of [readiness.missingAssessments, readiness.blockingOutcomes, readiness.openGaps]) {
    assert.ok(part.items.length <= 20, 'the list is bounded');
    if (part.count > part.items.length) assert.equal(part.truncated, true);
  }
  assert.equal(await env.count('SELECT count(*)::int AS n FROM review_snapshots'), 0, 'a refused freeze stores nothing');
});

for (const variant of [
  { name: 'fresh installation of 2.0.0, rules of format 2', slug: 'api-acme-demo4', file: 'demonstration-rule-package-2.json', upgraded: false },
  { name: 'installation upgraded from 1.4.0, rules of format 1 and the legacy columns', slug: 'api-acme-demo4-upgraded', file: 'demonstration-rule-package.json', upgraded: true },
]) test(`the four demonstration rules on the 32 ACME records, the whole visitor path (${variant.name}): reset, import, evidence, assessment, gaps closed, freeze, dossier`, async () => {
  const env = await startEnvironment(variant.slug, variant.file, { legacyColumns: variant.upgraded });
  const recycledRule = variant.upgraded ? 'DEMO-RECYCLED-CONSISTENCY' : 'DEMO-RECYCLED-SHARE';
  const expectedOpen = EXPECTED_OPEN_GAPS.map((entry) => entry.replace('DEMO-RECYCLED-SHARE', recycledRule)).sort();
  assert.equal(env.loaded.rulesAdded, 4);
  const json = { 'content-type': 'application/json' };
  const form = (token) => ({ authorization: `Bearer ${token}` });

  // Reset first, as a visitor on an installation that was used before: the tenant is the demonstration tenant, the first
  // run leaves assessments, gaps and requirements behind, and the reset must remove every one of them.
  await env.database.declareDemonstrationDeployment();
  const tenantId = (await env.database.admin.query('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  await env.database.admin.query('UPDATE deployment_metadata SET tenant_id = $1, synthetic_tenant = true WHERE singleton', [tenantId]);
  assert.equal((await runAssessment(env.client, env.assessor)).status, 201);
  assert.ok(await env.count('SELECT count(*)::int AS n FROM gaps') > 0, 'control: the first run left gaps behind');
  const maintenance = createPool(env.database.maintenanceUrl);
  try {
    const reset = (await maintenance.query('SELECT * FROM reset_openppwr_demo_tenant()')).rows[0];
    assert.equal(reset.packaging_remaining, 0);
  } finally { await maintenance.end(); }
  for (const table of ['packaging', 'gaps', 'assessments', 'assessment_results', 'evidence_requirements']) {
    assert.equal(await env.count(`SELECT count(*)::int AS n FROM ${table}`), 0, `${table} after the reset`);
  }
  assert.equal(await env.count('SELECT count(*)::int AS n FROM rule_versions WHERE rule_id LIKE \'DEMO-%\''), 4, 'the rules in force stay');
  await env.importCatalogue('after-reset');
  assert.equal(await env.count('SELECT count(*)::int AS n FROM packaging'), 32);

  // Evidence: one declaration per supplier, uploaded, scanned and accepted, as in the seeded demonstration.
  const first = await runAssessment(env.client, env.assessor);
  assert.equal(first.status, 201);
  const requirements = (await env.call('/v2/evidence-requirements', { as: 'evidence_contributor' })).body.items;
  const perSupplier = requirements.filter((item, index, all) => all.findIndex((other) => other.supplier_id === item.supplier_id) === index);
  assert.equal(perSupplier.length, 4);
  const withheld = await env.call('/v2/gaps?limit=500');
  console.log(`ACME_DEMO4_BEFORE_EVIDENCE=${JSON.stringify(first.body.outcomes)} openGaps=${withheld.body.items.filter((gap) => gap.status !== 'closed').length}`);
  const uploaded = [];
  for (const target of perSupplier) {
    const body = new FormData();
    body.set('requirementId', target.id);
    body.set('supplierId', target.supplier_id);
    body.set('evidenceType', target.evidence_type);
    body.set('file', new Blob([Buffer.from(`FICTIONAL ACME SAMPLE - NOT A REAL COMPLIANCE DOCUMENT\n\nRecycled-content declaration for supplier ${target.supplier_id}.\n`, 'utf8')], { type: 'text/plain' }), `declaration-${target.supplier_id}.txt`);
    const sent = await fetch(`${env.baseUrl}/v2/evidence`, { method: 'POST', headers: form(env.identities.evidence_contributor.token), body });
    assert.equal(sent.status, 202);
    uploaded.push((await sent.json()).id);
  }
  const worker = await createVerifiedContext(env.pool, env.identities.worker.token);
  for (let index = 0; index < uploaded.length; index += 1) {
    const scan = await processNextScanJob({ pool: env.workerPool, identity: worker, storageRoot: env.storageRoot, scanner: new VerdictStubScanner({ runtime: 'test' }) });
    assert.equal(scan.scanStatus ?? scan.status, 'clean');
  }
  for (const id of uploaded) {
    const review = await env.call(`/v2/evidence/${id}/review`, { method: 'POST', as: 'evidence_reviewer', body: JSON.stringify({ decision: 'accepted' }), headers: json });
    assert.equal(review.status, 200, JSON.stringify(review.body));
  }

  // The assessment a visitor reads: most records meet the rules, six deliberate gaps remain.
  const run = await runAssessment(env.client, env.assessor);
  assert.equal(run.status, 201);
  console.log(`ACME_DEMO4_OUTCOMES=${JSON.stringify(run.body.outcomes)}`);
  const open = (await env.call('/v2/gaps?limit=500')).body.items.filter((gap) => gap.status !== 'closed');
  console.log(`ACME_DEMO4_OPEN_GAPS=${JSON.stringify(open.map((gap) => `${gap.packagingId}:${gap.ruleId}:${gap.deduplicationKey}`).sort())}`);
  assert.deepEqual(run.body.outcomes, EXPECTED_FIRST, 'the published first assessment');
  assert.deepEqual(open.map((gap) => `${gap.packagingId}:${gap.ruleId}`).sort(), expectedOpen, 'the six deliberate gaps and nothing else');
  assert.ok(run.body.outcomes.PASS > run.body.outcomes.FAIL + run.body.outcomes.UNKNOWN, 'most results are passes');

  // The freeze is earned: refused while they are open.
  const early = await freezeReview(env.client, env.assessor, { locale: 'en' });
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, 'READY_FOR_REVIEW_BLOCKED');
  assert.equal(early.body.readiness.openGaps.count, expectedOpen.length);

  // Closing them, by the routes a visitor has. Recycled content is a correction of the packaging record (remediation);
  // mass and volumes are corrections of the master data (an update import), after which the gap is reassessed.
  // The master data update is an import of kind master-data in version 2 (200 with the run; a changed packaging needs a decision, which needs the manager).
  // On a fresh installation the two recycled-content findings are corrected in the materials the bill of materials names: the material of the second
  // component of ACME-PKG-002 states 40 % (not 10 %), and the material of the second component of ACME-PKG-006 states that it is not a plastic.
  const fixes = variant.upgraded ? MASTER_DATA_FIXES : MASTER_DATA_FIXES;
  const materialFixes = variant.upgraded ? [] : MATERIAL_FIXES;
  const masterData = await importCatalog(env.client, {
    payload: { ...(materialFixes.length ? { materials: materialFixes } : {}), packaging: fixes },
    decisions: Object.fromEntries([...fixes.map((row) => row.id), ...(variant.upgraded ? [] : ['ACME-PKG-002', 'ACME-PKG-006'])].map((id) => [id, { conformityMayBeAffected: false, reassessmentRequired: false }])),
  }, { as: 'compliance_manager', key: `visitor-fix-${randomUUID()}`, convert: false });
  assert.equal(masterData.status, 200, JSON.stringify(masterData.body).slice(0, 600));
  for (const gap of open) {
    const assigned = await env.call(`/v2/gaps/${gap.id}/assign`, { method: 'POST', body: JSON.stringify({ ownerId: env.identities.compliance_manager.id }), headers: json });
    assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
    const recycled = variant.upgraded && gap.ruleId === 'DEMO-RECYCLED-CONSISTENCY';
    const remediated = await env.call(`/v2/gaps/${gap.id}/remediate`, {
      method: 'POST', body: JSON.stringify({ notes: recycled ? 'Corrected the declared recycled content.' : 'Corrected through the master data update.', ...(recycled ? { packagingPatch: { recycledContentPct: 40 } } : {}) }), headers: json,
    });
    assert.equal(remediated.status, 200, JSON.stringify(remediated.body));
    const reassessed = await reassessGap(env.client, env.assessor, gap.id);
    assert.equal(reassessed.status, 201, JSON.stringify(reassessed.body).slice(0, 400));
    assert.equal(reassessed.body.results.find((result) => result.ruleId === gap.ruleId)?.outcome, 'PASS', `${gap.packagingId} ${gap.ruleId}`);
  }
  assert.equal((await env.call('/v2/gaps?limit=500')).body.items.filter((gap) => gap.status !== 'closed').length, 0);

  // The master data update changed records after their last full assessment: a freeze is refused as stale (READY_FOR_REVIEW_STALE) until the
  // assessment is run again. In 1.4.0 the reassessment of a gap re-read the whole tenant; in 2.0.0 it is the run of the subject of the gap.
  assert.equal((await runAssessment(env.client, env.assessor)).status, 201);

  // The published second row: every result of the current run is a pass or not applicable.
  const current = (await env.call('/v2/assessments?current=true&limit=500')).body.items;
  const tally = { PASS: 0, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 0 };
  for (const item of current) tally[item.outcome] += 1;
  assert.deepEqual(tally, { PASS: 86, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 42 }, 'after the gaps are closed');

  const frozen = await freezeReview(env.client, env.assessor, { locale: 'en' });
  assert.equal(frozen.status, 201, JSON.stringify(frozen.body).slice(0, 600));
  const generated = await generateDossier(env.client, frozen.body.id);
  assert.equal(generated.status, 201, JSON.stringify(generated.body).slice(0, 400));
  assert.equal(generated.body.artifacts.length, 4);
  for (const artifact of generated.body.artifacts) {
    const response = await fetch(`${env.baseUrl}/v2/dossiers/${artifact.id}/download`, { headers: form(env.identities.read_only_auditor.token) });
    assert.equal(response.status, 200);
    assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'), artifact.sha256, `${artifact.type ?? artifact.id}: checksum`);
  }
});

// The published first assessment of the whole path (4 rules x 32 records = 128 results): 79 met, 3 not met, 4 not determined,
// 42 not applicable, from seven open gaps on six records. Each gap belongs to one of the three ways a visitor closes it.
const EXPECTED_FIRST = { PASS: 79, FAIL: 3, UNKNOWN: 4, NOT_APPLICABLE: 42 };
const EXPECTED_OPEN_GAPS = [
  'ACME-PKG-002:DEMO-RECYCLED-SHARE', // the share worked out from the bill of materials is 16.5 % (30 asked): correct the material of its second component
  'ACME-PKG-006:DEMO-RECYCLED-SHARE', // a material of the bill of materials does not state whether it is a plastic: state it
  'ACME-PKG-007:DEMO-MASS-BALANCE', // states no mass: master data update
  'ACME-PKG-009:DEMO-MASS-BALANCE', // states 3 % too much: master data update
  'ACME-PKG-015:DEMO-EMPTY-SPACE', // 60 % empty space: master data update of the content volume
  'ACME-PKG-021:DEMO-CONTAINMENT', // states no volume: master data update
  'ACME-PKG-021:DEMO-EMPTY-SPACE',
];
// What the visitor types into the master data update: the values the generator would have stated had the records been clean.
// The two materials of the sample of version 2 that carry the recycled-content findings (see `acmeCatalogVersion2` in packages/testing).
const MATERIAL_FIXES = [
  { id: 'ACME-MAT-016', name: 'Synthetic material 16', family: 'PE', isPlastic: true, recycledContentPct: 40 },
  { id: 'ACME-MAT-014', name: 'Synthetic material 14', family: 'glass', isPlastic: false, recycledContentPct: 45 },
];
const MASTER_DATA_FIXES = [
  { id: 'ACME-PKG-007', mass: { value: 50, unit: 'g' } },
  { id: 'ACME-PKG-009', mass: { value: 14.5, unit: 'g' } },
  { id: 'ACME-PKG-015', contentVolumeCm3: 1190 },
  { id: 'ACME-PKG-021', volumeCm3: 2000, contentVolumeCm3: 1400 },
];
