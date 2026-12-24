// More than one rule in force, and the path that gets a second rule in.
//
// Until migration 040 both readers took `LIMIT 1` and the only writer was a literal INSERT in the
// installer, so every assertion about "the rule" in this suite was an assertion about the only rule that
// could exist. These tests hold the properties that had no way of being true before: a package is
// validated or refused whole, a loaded rule is immutable, two rules produce two assessments per
// packaging, and withdrawal takes one out of force without altering what it said.

import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign as signBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { canonicalRulePackage, validateRulePackage } from '@openppwr/rule-packages';
import { createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let packagingCount;
let assessor;
let client;
const storageRoot = resolve('.runtime-test', `rule-packages-${randomUUID()}`);

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

function auth(role) {
  return { authorization: `Bearer ${identities[role].token}`, 'content-type': 'application/json' };
}

function strictRule(overrides = {}) {
  return {
    ruleId: 'DEMO-RC-STRICT',
    version: '1.0.0',
    sourceReference: 'Fictional stricter demonstration criterion; non-authoritative',
    legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 7' },
    publicationDate: '2025-02-28',
    effectiveFrom: '2025-01-01',
    lifecycleStatus: 'draft',
    reviewerStatus: 'requires_human_regulatory_review',
    requiredInputs: ['recycledContentPct'],
    requiredEvidence: ['RECYCLED_CONTENT_DECLARATION'],
    applicability: { countries: [], packagingTypes: ['sales', 'grouped', 'reusable'] },
    checks: [{ id: 'stricter-recycled-content', input: 'recycledContentPct', operator: 'gte', value: 60, explanationKey: 'assessment.recycled_content.minimum' }],
    ...overrides,
  };
}

function packageDocument(overrides = {}) {
  return {
    schemaVersion: 'rule-package-1',
    packageId: 'demonstration-strict',
    packageVersion: '2026.09.1',
    issuer: 'OpenPPWR integration test',
    issuedAt: '2026-09-14T00:00:00.000Z',
    jurisdiction: 'EU',
    rules: [strictRule()],
    ...overrides,
  };
}

before(async () => {
  database = await startTestDatabase('api-rule-packages');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const bootstrapSecret = randomUUID();
  const app = createApp({ pool, bootstrapToken: bootstrapSecret, storageRoot });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await jsonRequest('/v2/bootstrap', { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  identities = created.body.identities;
  const imported = await jsonRequest('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers: { ...auth('packaging_editor'), 'idempotency-key': 'rule-package-catalog' }, body: JSON.stringify(createAcmeValidJsonImportV2()) });
  assert.equal(imported.response.status, 200);
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  const baseline = await runRules();
  assert.equal(baseline.response.status, 201);
  packagingCount = baseline.body.results.length;
  assert.ok(packagingCount > 0);
});

after(async () => {
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('the shipped deployment starts with one rule in force and no collision', async () => {
  const listed = await jsonRequest('/v2/rules', { headers: auth('read_only_auditor') });
  assert.equal(listed.response.status, 200);
  assert.equal(listed.body.items.length, 1);
  assert.equal(listed.body.items[0].ruleId, 'OPENPPWR-DEMO-RC');
  assert.equal(listed.body.items[0].inForce, true);
  assert.deepEqual(listed.body.collisions, []);
});

test('loading a rule package is administrator-only', async () => {
  // 404 rather than 403 is this product's deliberate refusal shape: a caller without the permission must
  // not be able to tell an absent route from a forbidden one.
  for (const role of ['compliance_manager', 'packaging_editor', 'read_only_auditor']) {
    const refused = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth(role), body: JSON.stringify(packageDocument()) });
    assert.equal(refused.response.status, 404, `${role} must not load regulatory content: ${JSON.stringify(refused.body)}`);
    assert.equal(refused.body.error.code, 'RESOURCE_NOT_FOUND');
  }
  // The refusal must have changed nothing.
  const listed = await jsonRequest('/v2/rule-packages', { headers: auth('tenant_admin') });
  assert.equal(listed.body.items.length, 0);
});

test('an invalid package is refused whole, naming the field at fault', async () => {
  const cases = [
    ['RULE_WITHOUT_CHECKS', packageDocument({ rules: [strictRule({ checks: [] })] })],
    ['RULE_LEGAL_BASIS_MISSING', packageDocument({ rules: [strictRule({ legalBasis: { act: 'Regulation (EU) 2025/40' } })] })],
    ['RULE_PACKAGE_SCHEMA_UNSUPPORTED', packageDocument({ schemaVersion: 'rule-package-99' })],
    ['RULE_OPERATOR_UNSUPPORTED', packageDocument({ rules: [strictRule({ checks: [{ ...strictRule().checks[0], operator: 'matches' }] })] })],
  ];
  for (const [code, document] of cases) {
    const refused = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(document) });
    assert.equal(refused.response.status, 422, code);
    assert.equal(refused.body.error.code, code);
  }
  const rules = await jsonRequest('/v2/rules', { headers: auth('tenant_admin') });
  assert.equal(rules.body.items.length, 1, 'a refused package must leave nothing behind');
});

test('a signed package is refused when the deployment holds no key, rather than stored as unsigned', async () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const unsigned = validateRulePackage(packageDocument());
  const value = signBytes(null, Buffer.from(canonicalRulePackage(unsigned), 'utf8'), privateKey).toString('base64');
  const refused = await jsonRequest('/v2/rule-packages', {
    method: 'POST',
    headers: auth('tenant_admin'),
    body: JSON.stringify({ ...packageDocument(), signature: { algorithm: 'ed25519', value } }),
  });
  assert.equal(refused.response.status, 400);
  assert.equal(refused.body.error.code, 'RULE_PACKAGE_KEY_REQUIRED');
});

test('a valid package loads, records its digest, and is idempotent on resubmission', async () => {
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(packageDocument()) });
  assert.equal(loaded.response.status, 201);
  assert.equal(loaded.body.imported, true);
  assert.equal(loaded.body.rulesAdded, 1);
  assert.equal(loaded.body.signatureState, 'unsigned');
  assert.equal(loaded.body.digest.length, 64);

  const again = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(packageDocument()) });
  assert.equal(again.response.status, 200);
  assert.equal(again.body.imported, false);
  assert.equal(again.body.rulesAdded, 0);
  assert.equal(again.body.digest, loaded.body.digest);

  const listed = await jsonRequest('/v2/rule-packages', { headers: auth('read_only_auditor') });
  assert.equal(listed.body.items.length, 1);
  assert.equal(listed.body.items[0].state, 'UNMAINTAINED');
  assert.equal(listed.body.items[0].ruleCount, 1);
});

test('the same package version with different content is refused', async () => {
  const conflicting = packageDocument({ rules: [strictRule({ checks: [{ ...strictRule().checks[0], value: 90 }] })] });
  const refused = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(conflicting) });
  assert.equal(refused.response.status, 409);
  assert.equal(refused.body.error.code, 'RULE_PACKAGE_VERSION_CONFLICT');
});

test('a rule version already loaded cannot be redefined by a later package', async () => {
  const redefined = packageDocument({
    packageVersion: '2026.09.2',
    rules: [strictRule({ checks: [{ ...strictRule().checks[0], value: 95 }] })],
  });
  const refused = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(redefined) });
  assert.equal(refused.response.status, 409);
  assert.equal(refused.body.error.code, 'RULE_VERSION_IMMUTABLE');
});

// The run is a job of the assessor in v2: its results are the answer, and the rules it judged under are read from them (v1 listed them in `rules`, with
// `ruleId` null when there were several).
async function runRules() {
  const finished = await runAssessment(client, assessor);
  const seen = new Map(finished.body?.results?.map((result) => [`${result.ruleId}@${result.ruleVersion}`, { ruleId: result.ruleId, ruleVersion: result.ruleVersion }]));
  return { ...finished, response: { status: finished.status }, body: { ...finished.body, rules: [...seen.values()] } };
}

test('both rules are in force, and every packaging is assessed under each of them', async () => {
  const run = await runRules();
  assert.equal(run.response.status, 201);
  assert.equal(run.body.rules.length, 2);
  assert.deepEqual(run.body.rules.map((rule) => rule.ruleId).sort(), ['DEMO-RC-STRICT', 'OPENPPWR-DEMO-RC']);
  assert.equal(run.body.results.length, packagingCount * 2);

  const perRule = new Map();
  for (const result of run.body.results) perRule.set(result.ruleId, (perRule.get(result.ruleId) || 0) + 1);
  assert.equal(perRule.get('OPENPPWR-DEMO-RC'), packagingCount);
  assert.equal(perRule.get('DEMO-RC-STRICT'), packagingCount);

  // The new rule carries the article it derives from; the rule the installer wrote predates the field and
  // reports null rather than an invented reference.
  const catalogue = (await jsonRequest('/v2/rules', { headers: auth('tenant_admin') })).body.items;
  assert.equal(catalogue.find((rule) => rule.ruleId === 'DEMO-RC-STRICT').legalBasis.article, 'Article 7');
  assert.equal(catalogue.find((rule) => rule.ruleId === 'OPENPPWR-DEMO-RC').legalBasis, null);
});

test('gaps stay separated by rule, so one rule cannot close another rule finding', async () => {
  const gaps = await jsonRequest('/v2/gaps', { headers: auth('compliance_manager') });
  const ruleIds = new Set(gaps.body.items.map((gap) => gap.ruleId));
  assert.ok(ruleIds.has('DEMO-RC-STRICT'), 'the stricter rule must raise its own gaps');
  assert.ok(ruleIds.has('OPENPPWR-DEMO-RC'), 'the original rule gaps must survive a second rule being loaded');
  for (const gap of gaps.body.items) assert.equal(gap.status === 'closed', false);
});

test('withdrawal takes a rule out of force without altering what it said', async () => {
  const withdrawn = await jsonRequest('/v2/rules/DEMO-RC-STRICT/versions/1.0.0/withdraw', { method: 'POST', headers: auth('tenant_admin'), body: '{}' });
  assert.equal(withdrawn.response.status, 200);
  assert.equal(withdrawn.body.lifecycleStatus, 'withdrawn');
  assert.equal(withdrawn.body.changed, true);

  const repeated = await jsonRequest('/v2/rules/DEMO-RC-STRICT/versions/1.0.0/withdraw', { method: 'POST', headers: auth('tenant_admin'), body: '{}' });
  assert.equal(repeated.body.changed, false);

  const listed = await jsonRequest('/v2/rules', { headers: auth('tenant_admin') });
  const strict = listed.body.items.find((rule) => rule.ruleId === 'DEMO-RC-STRICT');
  assert.equal(strict.lifecycleStatus, 'withdrawn');
  assert.equal(strict.inForce, false);
  // The content is still readable: an assessment decided under this version must stay reconstructible.
  assert.equal(strict.checks[0].value, 60);

  const run = await runRules();
  assert.equal(run.body.rules.length, 1);
  assert.deepEqual(run.body.rules.map((rule) => rule.ruleId), ['OPENPPWR-DEMO-RC']);
  assert.equal(run.body.results.length, packagingCount);
});

test('withdrawing is administrator-only and a malformed reference is an ordinary not-found', async () => {
  const refused = await jsonRequest('/v2/rules/OPENPPWR-DEMO-RC/versions/1.0.0/withdraw', { method: 'POST', headers: auth('compliance_manager'), body: '{}' });
  assert.equal(refused.response.status, 404);
  assert.equal(refused.body.error.code, 'RESOURCE_NOT_FOUND');

  const malformed = await jsonRequest('/v2/rules/..%2F..%2Fetc/versions/1.0.0/withdraw', { method: 'POST', headers: auth('tenant_admin'), body: '{}' });
  assert.equal(malformed.response.status, 404);
  assert.equal(malformed.body.error.code, 'RESOURCE_NOT_FOUND');

  const absent = await jsonRequest('/v2/rules/NOT-A-RULE/versions/9.9.9/withdraw', { method: 'POST', headers: auth('tenant_admin'), body: '{}' });
  assert.equal(absent.response.status, 404);
  assert.equal(absent.body.error.code, 'RULE_VERSION_NOT_FOUND');

  const stillInForce = await jsonRequest('/v2/rules', { headers: auth('tenant_admin') });
  assert.equal(stillInForce.body.items.find((rule) => rule.ruleId === 'OPENPPWR-DEMO-RC').inForce, true);
});

test('two versions of one rule collide, exactly one is in force, and the loser is reported', async () => {
  const successor = packageDocument({
    packageId: 'demonstration-succession',
    packageVersion: '2026.09.1',
    rules: [
      strictRule({ ruleId: 'DEMO-SUCCESSION', version: '1.0.0', effectiveFrom: '2025-01-01' }),
      strictRule({ ruleId: 'DEMO-SUCCESSION', version: '2.0.0', effectiveFrom: '2026-01-01', checks: [{ ...strictRule().checks[0], value: 35 }] }),
    ],
  });
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(successor) });
  assert.equal(loaded.response.status, 201);
  assert.equal(loaded.body.rulesAdded, 2);

  const listed = await jsonRequest('/v2/rules', { headers: auth('tenant_admin') });
  const succession = listed.body.items.filter((rule) => rule.ruleId === 'DEMO-SUCCESSION');
  assert.equal(succession.length, 2);
  assert.equal(succession.filter((rule) => rule.inForce).length, 1);
  assert.equal(succession.find((rule) => rule.inForce).version, '2.0.0');
  assert.deepEqual(listed.body.collisions, [{ ruleId: 'DEMO-SUCCESSION', selectedVersion: '2.0.0', supersededVersions: ['1.0.0'] }]);

  const run = await runRules();
  assert.equal(run.body.rules.length, 2);
  assert.equal(run.body.rules.find((rule) => rule.ruleId === 'DEMO-SUCCESSION').ruleVersion, '2.0.0');
  assert.equal(run.body.results.length, packagingCount * 2);
});

// Last on purpose: it loads a second package into the shared database, which the tests above count rules in.
test('a format 1 package loads and the answer names the rules that need a field version 2 data does not carry; a format 2 package draws no notice', async () => {
  const { readFileSync } = await import('node:fs');
  const document = JSON.parse(readFileSync(resolve(process.cwd(), '../../docs/examples/demonstration-rule-package.json'), 'utf8'));
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(document) });
  assert.equal(loaded.response.status, 201);
  assert.deepEqual(loaded.body.warnings.map((warning) => warning.code), ['RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING', 'RULE_PACKAGE_FORMAT_1_NEEDS_REMOVED_FIELDS']);
  const needs = loaded.body.warnings[1];
  assert.equal(needs.ruleCount, 4);
  assert.deepEqual(needs.fields, ['packagingType']);
  assert.ok(needs.ruleIds.includes('DEMO-MASS-BALANCE'));
  // Control: a package in format 2 has no warnings, in the same field.
  const format2 = JSON.parse(readFileSync(resolve(process.cwd(), '../../docs/examples/demonstration-guide-rule-package.json'), 'utf8'));
  const loaded2 = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(format2) });
  assert.equal(loaded2.response.status, 201);
  assert.deepEqual(loaded2.body.warnings, []);
});
