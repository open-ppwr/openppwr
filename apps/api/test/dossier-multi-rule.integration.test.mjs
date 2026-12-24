// A review freeze with more than one rule in force.
//
// Until 1.3.0 the freeze compared the number of completed assessments with the number of packaging records,
// so with N rules in force it refused for ever (measured on the demonstration data: 32 packaging records,
// 160 assessments). Every test below that ends in a successful freeze with two or more rules fails on that code.
//
// The tests share one database and run in order: each one starts from the state the previous one left.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { DEFAULT_RATE_LIMIT_RULES, createRateLimiter } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { catalogueV2, freezeReview, generateDossier, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let client;
let assessor;
const storageRoot = resolve('.runtime-test', `dossier-multi-rule-${randomUUID()}`);
const GENEROUS = { dimension: 'tenant', windowMs: 3_600_000, max: 1000 };

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}
const auth = (role) => ({ authorization: `Bearer ${identities[role].token}`, 'content-type': 'application/json' });

const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-A', name: 'Fictional supplier A' }],
  materials: [{ id: 'MAT-PAPER', name: 'Fictional board', family: 'paper', isPlastic: false }],
  components: [{ id: 'CMP-A', name: 'Board body A', materialId: 'MAT-PAPER', supplierId: 'SUP-A', massG: 100 }],
  packaging: ['P-ONE', 'P-TWO'].map((id) => ({
    id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-A', recycledContentPct: 40, reusable: false,
    bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-A', quantity: 1, unit: 'piece' }] },
  })),
};

// Every rule reads one input that the catalogue holds and needs no evidence, so the outcome is decided by the threshold alone.
function rule(ruleId, { version = '1.0.0', threshold = 10, effectiveFrom = '2025-01-01' } = {}) {
  return {
    ruleId, version,
    sourceReference: 'Fictional demonstration criterion; non-authoritative',
    legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 7' },
    publicationDate: '2025-02-28', effectiveFrom, lifecycleStatus: 'draft', reviewerStatus: 'requires_human_regulatory_review',
    requiredInputs: ['recycledContentPct'], requiredEvidence: [],
    applicability: { countries: [], packagingTypes: ['sales', 'grouped', 'reusable'] },
    checks: [{ id: `${ruleId.toLowerCase()}-minimum`, input: 'recycledContentPct', operator: 'gte', value: threshold, explanationKey: 'assessment.recycled_content.minimum' }],
  };
}
let packageSequence = 0;
const rulePackage = (...rules) => ({
  schemaVersion: 'rule-package-1', packageId: 'dossier-multi-rule', packageVersion: `2026.12.${(packageSequence += 1)}`,
  issuer: 'OpenPPWR integration test', issuedAt: '2026-12-22T00:00:00.000Z', jurisdiction: 'EU', rules,
});
async function load(...rules) {
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(rulePackage(...rules)) });
  assert.equal(loaded.response.status, 201, JSON.stringify(loaded.body));
}
async function withdraw(ruleId, version = '1.0.0') {
  const done = await jsonRequest(`/v2/rules/${encodeURIComponent(ruleId)}/versions/${encodeURIComponent(version)}/withdraw`, { method: 'POST', headers: auth('tenant_admin'), body: '{}' });
  assert.equal(done.response.status, 200, JSON.stringify(done.body));
}
// Version 2: the run and the freeze are jobs the assessor of the test process executes. A refusal of the freeze is the refusal of the job; its readiness
// report (a text in the job) is parsed by the client and put under `error.readiness`, where the assertions below read it.
async function run() {
  const result = await runAssessment(client, assessor);
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  return result.body;
}
const freeze = async (locale = 'en') => {
  const result = await freezeReview(client, assessor, { locale });
  if (result.status === 409) result.body.error.readiness = result.body.readiness;
  return result;
};
const snapshotOf = async (id) => (await database.admin.query('SELECT snapshot FROM review_snapshots WHERE id=$1', [id])).rows[0].snapshot;

before(async () => {
  database = await startTestDatabase('api-dossier-multi-rule');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const bootstrapSecret = randomUUID();
  const app = createApp({
    pool, bootstrapToken: bootstrapSecret, storageRoot,
    rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules: { ...DEFAULT_RATE_LIMIT_RULES, ruleManage: [GENEROUS], reviewFreeze: [GENEROUS], assessmentRun: [GENEROUS], dossierGenerate: [GENEROUS] } }),
  });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await jsonRequest('/v2/bootstrap', { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  assert.equal(created.response.status, 201);
  identities = created.body.identities;
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  const imported = await jsonRequest('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers: { ...auth('packaging_editor'), 'idempotency-key': 'dossier-multi-rule-catalogue' }, body: JSON.stringify(catalogueV2(catalogue)) });
  assert.equal(imported.response.status, 200, JSON.stringify(imported.body));
  // The rules of this file (format 1) read the legacy columns of the packaging record, which a file of version 2 does not write: the 1.x figures are set
  // on them, as a database upgraded from 1.4.0 carries them.
  await database.admin.query("UPDATE packaging SET recycled_content_pct = 40, packaging_type = 'sales'");
  // The installation ships one rule that needs evidence this catalogue does not carry; it is taken out of force
  // before anything is assessed, so no result and no gap under it exists in this database.
  await withdraw('OPENPPWR-DEMO-RC');
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await assessor?.stop();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('control: nothing in force and nothing assessed is not a complete review', async () => {
  const refused = await freeze();
  assert.equal(refused.response.status, 409);
  assert.equal(refused.body.error.code, 'READY_FOR_REVIEW_INCOMPLETE');
  assert.equal(refused.body.error.readiness.noRulesInForce, true);
});

test('one rule in force: the freeze succeeds once every packaging record is assessed, and says what is missing before', async () => {
  await load(rule('DOSSIER-R1'));
  const early = await freeze();
  assert.equal(early.response.status, 409);
  assert.equal(early.body.error.code, 'READY_FOR_REVIEW_INCOMPLETE');
  assert.equal(early.body.error.readiness.missingAssessments.count, 2, 'two packaging records, one rule, nothing assessed yet');
  assert.deepEqual(early.body.error.readiness.missingAssessments.items.map((item) => [item.packagingId, item.ruleId, item.ruleVersion]), [['P-ONE', 'DOSSIER-R1', '1.0.0'], ['P-TWO', 'DOSSIER-R1', '1.0.0']]);
  await run();
  const frozen = await freeze();
  assert.equal(frozen.response.status, 201, JSON.stringify(frozen.body));
  const snapshot = await snapshotOf(frozen.body.id);
  assert.deepEqual(snapshot.historicalRuleWarnings, []);
  assert.ok(snapshot.assessments.every((item) => item.ruleStanding === 'in_force'));
});

test('four rules in force: the freeze succeeds although the assessments outnumber the packaging records', async () => {
  await load(rule('DOSSIER-R2'), rule('DOSSIER-R3'), rule('DOSSIER-R4'));
  const early = await freeze();
  assert.equal(early.response.status, 409, 'three rules are new and not yet assessed');
  assert.equal(early.body.error.readiness.missingAssessments.count, 6);
  await run();
  const completed = Number((await database.admin.query("SELECT count(*) FROM assessments WHERE status='completed'")).rows[0].count);
  assert.equal(completed, 8, 'two packaging records x four rules: this is the number the old comparison could not accept');
  const frozen = await freeze();
  assert.equal(frozen.response.status, 201, JSON.stringify(frozen.body));
  const snapshot = await snapshotOf(frozen.body.id);
  assert.equal(snapshot.assessments.length, 8);
  assert.deepEqual(snapshot.rulesInForce.map((item) => item.ruleId), ['DOSSIER-R1', 'DOSSIER-R2', 'DOSSIER-R3', 'DOSSIER-R4']);
  const generated = await generateDossier(client, frozen.body.id);
  assert.equal(generated.response.status, 201, JSON.stringify(generated.body));
});

test('a rule in force that fails with an open gap blocks the freeze, and the refusal lists the gap', async () => {
  await load(rule('DOSSIER-STRICT', { threshold: 90 }));
  await run();
  const refused = await freeze();
  assert.equal(refused.response.status, 409);
  assert.equal(refused.body.error.code, 'READY_FOR_REVIEW_BLOCKED');
  const readiness = refused.body.error.readiness;
  assert.equal(readiness.openGaps.count, 2);
  assert.ok(readiness.openGaps.items.every((gap) => gap.ruleId === 'DOSSIER-STRICT'));
  assert.equal(readiness.blockingOutcomes.count, 2);
  assert.ok(readiness.blockingOutcomes.items.every((item) => item.outcome === 'FAIL'));
});

test('a withdrawn rule with open gaps does not block, and its results and gaps stay in the snapshot labelled historical', async () => {
  await withdraw('DOSSIER-STRICT');
  const openGaps = async () => Number((await database.admin.query("SELECT count(*) FROM gaps WHERE status <> 'closed' AND rule_id='DOSSIER-STRICT'")).rows[0].count);
  assert.equal(await openGaps(), 2, 'control: the gaps are still open in the database');
  for (const locale of ['en', 'pl', 'de']) {
    const frozen = await freeze(locale);
    assert.equal(frozen.response.status, 201, JSON.stringify(frozen.body));
    const snapshot = await snapshotOf(frozen.body.id);
    const strict = snapshot.historicalRuleWarnings.filter((item) => item.ruleId === 'DOSSIER-STRICT');
    assert.equal(strict.length, 1);
    assert.equal(strict[0].reason, 'withdrawn');
    assert.equal(strict[0].assessmentCount, 2);
    assert.equal(strict[0].gapCount, 2);
    assert.equal(strict[0].openGapCount, 2);
    assert.match(strict[0].message, locale === 'en' ? /withdrawn/u : locale === 'pl' ? /wycofana/u : /zurückgezogen/u);
    assert.equal(snapshot.assessments.filter((item) => item.ruleId === 'DOSSIER-STRICT' && item.ruleStanding === 'historical').length, 2, 'the results are kept, not dropped');
    assert.equal(snapshot.gaps.filter((item) => item.rule_id === 'DOSSIER-STRICT' && item.ruleStanding === 'historical' && item.status !== 'closed').length, 2, 'the open gaps are kept, not closed');
    assert.ok(snapshot.rules.some((item) => item.rule_id === 'DOSSIER-STRICT' && item.lifecycle_status === 'withdrawn'));
    assert.equal(snapshot.assessments.filter((item) => item.ruleStanding === 'in_force').length, 8);
  }
  // The dossier is produced and its JSON carries the warning.
  const frozen = await freeze('pl');
  const generated = await generateDossier(client, frozen.body.id);
  assert.equal(generated.response.status, 201, JSON.stringify(generated.body));
  const json = generated.body.artifacts.find((artifact) => artifact.artifactType === 'json');
  const download = await fetch(`${baseUrl}/v2/dossiers/${json.id}/download`, { headers: auth('read_only_auditor') });
  const content = JSON.parse(await download.text());
  assert.equal(content.historicalRuleWarnings[0].code, 'RULE_HISTORICAL');
  assert.match(content.historicalRuleWarnings[0].message, /wycofana/u);
  assert.equal(await openGaps(), 2, 'the gaps were not closed on the way');
});

test('a rule loaded after the last run blocks until it is assessed', async () => {
  await load(rule('DOSSIER-LATE'));
  const refused = await freeze();
  assert.equal(refused.response.status, 409);
  assert.equal(refused.body.error.code, 'READY_FOR_REVIEW_INCOMPLETE');
  assert.equal(refused.body.error.readiness.missingAssessments.count, 2);
  assert.ok(refused.body.error.readiness.missingAssessments.items.every((item) => item.ruleId === 'DOSSIER-LATE'));
  await run();
  assert.equal((await freeze()).response.status, 201);
});

test('a new version of a rule replaces the old one: the review needs the new version assessed, and the old results stop being required', async () => {
  await load(rule('DOSSIER-R1', { version: '2.0.0', effectiveFrom: '2026-01-01', threshold: 20 }));
  const refused = await freeze();
  assert.equal(refused.response.status, 409);
  assert.equal(refused.body.error.code, 'READY_FOR_REVIEW_INCOMPLETE');
  assert.deepEqual(refused.body.error.readiness.missingAssessments.items.map((item) => [item.ruleId, item.ruleVersion]), [['DOSSIER-R1', '2.0.0'], ['DOSSIER-R1', '2.0.0']]);
  await run();
  const frozen = await freeze();
  assert.equal(frozen.response.status, 201, JSON.stringify(frozen.body));
  const snapshot = await snapshotOf(frozen.body.id);
  assert.deepEqual(snapshot.assessments.filter((item) => item.ruleId === 'DOSSIER-R1').map((item) => item.ruleVersion), ['2.0.0', '2.0.0'], 'the superseded 1.0.0 results are not current and not in the review');
});

test('a result that is UNKNOWN for a rule in force blocks even when no gap is open', async () => {
  // Constructed as the database owner: the product always opens a gap beside an UNKNOWN, so the second condition of the
  // readiness check (blocking outcomes) is reached only by a state the product itself does not produce.
  const victim = (await database.admin.query("SELECT r.id AS result_id FROM assessments a JOIN assessment_results r ON r.assessment_id=a.id WHERE a.status='completed' AND a.rule_id='DOSSIER-R2' AND a.packaging_id='P-ONE'")).rows[0];
  const owner = await database.admin.connect();
  try {
    await owner.query('ALTER TABLE assessment_results DISABLE TRIGGER USER');
    await owner.query("UPDATE assessment_results SET outcome='UNKNOWN' WHERE id=$1", [victim.result_id]);
    await owner.query('ALTER TABLE assessment_results ENABLE TRIGGER USER');
    const refused = await freeze();
    assert.equal(refused.response.status, 409);
    assert.equal(refused.body.error.code, 'READY_FOR_REVIEW_INCOMPLETE');
    assert.deepEqual(refused.body.error.readiness.blockingOutcomes.items.map((item) => [item.packagingId, item.ruleId, item.outcome]), [['P-ONE', 'DOSSIER-R2', 'UNKNOWN']]);
    await owner.query('ALTER TABLE assessment_results DISABLE TRIGGER USER');
    await owner.query("UPDATE assessment_results SET outcome='PASS' WHERE id=$1", [victim.result_id]);
  } finally {
    await owner.query('ALTER TABLE assessment_results ENABLE TRIGGER USER').catch(() => {});
    owner.release();
  }
  assert.equal((await freeze()).response.status, 201);
});
