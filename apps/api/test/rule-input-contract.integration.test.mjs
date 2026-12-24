// The rule input contract through the running API: a rule package that reads an input outside the contract
// is refused at load with the name of the input, and the shipped example package is accepted.
//
// Requires the embedded test database; not run in the session that wrote it (the database was reserved).
// The static, database-free version of the same properties is packages/rule-packages/test/input-contract.test.mjs.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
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
const storageRoot = resolve('.runtime-test', `rule-input-contract-${randomUUID()}`);

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

function auth(role) {
  return { authorization: `Bearer ${identities[role].token}`, 'content-type': 'application/json' };
}

const exampleUrl = new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url);
const example = () => JSON.parse(readFileSync(exampleUrl, 'utf8'));

before(async () => {
  database = await startTestDatabase('api-rule-input-contract');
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
  // The run is a job of the assessor in v2.
  assessor = startTestAssessor(database);
  const baseline = await runAssessment(makeClient({ baseUrl, tokenOf: (role) => identities[role].token }), assessor);
  assert.equal(baseline.status, 201, JSON.stringify(baseline.body).slice(0, 300));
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

test('the shipped example package is accepted: every input it reads is in the contract', async () => {
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(example()) });
  assert.equal(loaded.response.status, 201, JSON.stringify(loaded.body));
});

test('a package with the input derived.doesNotExist is refused with that name, and nothing is stored', async () => {
  const before = await jsonRequest('/v2/rules', { headers: auth('tenant_admin') });
  const document = example();
  document.packageId = 'contract-negative';
  document.rules = [document.rules[0]];
  document.rules[0].ruleId = 'CONTRACT-NEGATIVE';
  document.rules[0].requiredInputs = [...document.rules[0].requiredInputs, 'derived.doesNotExist'];
  document.rules[0].checks = [{ id: 'unknown-input', input: 'derived.doesNotExist', operator: 'eq', value: true, explanationKey: document.rules[0].checks[0].explanationKey }];
  const refused = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(document) });
  assert.equal(refused.response.status, 422);
  assert.equal(refused.body.error.code, 'RULE_INPUT_NOT_IN_CONTRACT');
  assert.ok(refused.body.error.message.includes('derived.doesNotExist'), refused.body.error.message);
  const afterRules = await jsonRequest('/v2/rules', { headers: auth('tenant_admin') });
  assert.equal(afterRules.body.items.length, before.body.items.length);
});

test('rules already loaded are not touched by the contract: the demonstration rule stays in force', async () => {
  const listed = await jsonRequest('/v2/rules', { headers: auth('read_only_auditor') });
  assert.ok(listed.body.items.some((rule) => rule.ruleId === 'OPENPPWR-DEMO-RC' && rule.inForce === true));
});
