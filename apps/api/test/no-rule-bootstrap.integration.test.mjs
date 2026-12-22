// SPDX-License-Identifier: Apache-2.0
//
// A fresh installation holds no rule (1.1.1).
//
// Up to 1.1.0 bootstrap installed OPENPPWR-DEMO-RC, one 30 % recycled-content threshold for every packaging
// type, and it was the only rule in force. Regulation (EU) 2025/40 Article 7(1) says something else, so every
// new deployment produced PASS/FAIL results with no legal basis. Since 1.1.1 bootstrap installs nothing, and
// an assessment run says that no rule is in force instead of producing results or refusing with an error.
//
// Scenario A is the product as shipped. Scenario B is the control: the same code path with the explicit
// test-fixture switch, which must still produce the old rule — proving that A's emptiness is the fix and not
// an accident of the harness (a version without the fix fails scenario A, a version with the switch removed
// fails scenario B).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createAcmeValidJsonImport } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { TEST_FIXTURE_SWITCH, TEST_FIXTURE_SWITCH_VALUE } from '../src/bootstrap-rule.mjs';

const previousSwitch = process.env[TEST_FIXTURE_SWITCH];
const deployments = [];

async function startDeployment(database, label, { switchValue }) {
  if (switchValue === undefined) delete process.env[TEST_FIXTURE_SWITCH];
  else process.env[TEST_FIXTURE_SWITCH] = switchValue;
  await migrate(database.adminUrl);
  const pool = createPool(database.sharedRuntimeUrl);
  const bootstrapSecret = randomUUID();
  const storageRoot = resolve('.runtime-test', `no-rule-${label}-${randomUUID()}`);
  const app = createApp({ pool, bootstrapToken: bootstrapSecret, storageRoot });
  const server = await new Promise((resolveListen) => { const listening = app.listen(0, '127.0.0.1', () => resolveListen(listening)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const deployment = { database, pool, server, baseUrl, storageRoot };
  deployments.push(deployment);
  const created = await request(deployment, '/v1/bootstrap', { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  deployment.identities = created.body.identities;
  return deployment;
}

async function request(deployment, path, options = {}) {
  const response = await fetch(`${deployment.baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

const as = (deployment, role) => ({ authorization: `Bearer ${deployment.identities[role].token}`, 'content-type': 'application/json' });

let fresh;
let fixture;

before(async () => {
  // Both databases can live on one cluster, where roles are shared and starting a database gives them new passwords.
  // The first deployment then failed whenever its pool opened a connection after the second had started. So both
  // databases are started first, and both pools use the password that is in force afterwards.
  const freshDatabase = await startTestDatabase('api-no-rule-fresh');
  const fixtureDatabase = await startTestDatabase('api-no-rule-fixture');
  const sameCluster = new URL(freshDatabase.runtimeUrl).port === new URL(fixtureDatabase.runtimeUrl).port;
  freshDatabase.sharedRuntimeUrl = sameCluster ? freshDatabase.runtimeUrlFor(new URL(fixtureDatabase.runtimeUrl).password) : freshDatabase.runtimeUrl;
  fixtureDatabase.sharedRuntimeUrl = fixtureDatabase.runtimeUrl;
  fresh = await startDeployment(freshDatabase, 'fresh', { switchValue: undefined });
  fixture = await startDeployment(fixtureDatabase, 'fixture', { switchValue: TEST_FIXTURE_SWITCH_VALUE });
});

after(async () => {
  if (previousSwitch === undefined) delete process.env[TEST_FIXTURE_SWITCH]; else process.env[TEST_FIXTURE_SWITCH] = previousSwitch;
  for (const deployment of deployments) {
    deployment.server?.closeAllConnections?.();
    await new Promise((resolveClose) => deployment.server?.close(resolveClose));
    await deployment.pool?.end();
    await deployment.database?.stop();
    await rm(deployment.storageRoot, { recursive: true, force: true });
  }
});

test('a freshly bootstrapped deployment has no rule and, in particular, no 30 percent rule', async () => {
  const stored = await fresh.database.admin.query('SELECT rule_id, version, lifecycle_status FROM rule_versions');
  assert.deepEqual(stored.rows, [], 'bootstrap must not install any rule');
  const listed = await request(fresh, '/v1/rules', { headers: as(fresh, 'tenant_admin') });
  assert.equal(listed.response.status, 200);
  assert.deepEqual(listed.body.items, []);
  assert.equal(listed.body.items.some((rule) => rule.checks?.some((check) => check.value === 30)), false);
});

test('an assessment run on a fresh deployment answers "no rules in force", not a verdict and not an error', async () => {
  const imported = await request(fresh, '/v1/imports', { method: 'POST', headers: { ...as(fresh, 'packaging_editor'), 'idempotency-key': 'no-rule-catalog' }, body: JSON.stringify(createAcmeValidJsonImport()) });
  assert.equal(imported.response.status, 201, JSON.stringify(imported.body));
  const run = await request(fresh, '/v1/assessments/run', { method: 'POST', headers: as(fresh, 'compliance_manager'), body: '{}' });
  assert.equal(run.response.status, 200, 'nothing was created, so not 201, and not the 409 of 1.1.0');
  assert.equal(run.body.status, 'NO_RULES_IN_FORCE');
  assert.equal(run.body.legalAssessment, false);
  assert.equal(run.body.notice.code, 'assessment.no_rules_in_force');
  assert.deepEqual(run.body.results, []);
  assert.deepEqual(run.body.rules, []);
  assert.deepEqual(run.body.outcomes, { PASS: 0, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 0 });
  // The existing fields keep their names.
  assert.equal(run.body.ruleId, null);
  assert.equal(run.body.ruleVersion, null);
  // Neither "compliant" nor "non-compliant" was recorded anywhere.
  for (const table of ['assessments', 'assessment_results', 'gaps']) {
    assert.equal((await fresh.database.admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, `${table} must stay empty`);
  }
  assert.equal((await fresh.database.admin.query('SELECT count(*)::int AS n FROM evidence_requirements')).rows[0].n, 0, 'no rule, so no evidence is demanded');
});

test('control: with the explicit test switch the same run evaluates the legacy rule, and still says it is not a legal assessment', async () => {
  const stored = await fixture.database.admin.query('SELECT rule_id, version, lifecycle_status FROM rule_versions');
  assert.deepEqual(stored.rows, [{ rule_id: 'OPENPPWR-DEMO-RC', version: '1.0.0', lifecycle_status: 'draft' }]);
  const imported = await request(fixture, '/v1/imports', { method: 'POST', headers: { ...as(fixture, 'packaging_editor'), 'idempotency-key': 'fixture-catalog' }, body: JSON.stringify(createAcmeValidJsonImport()) });
  assert.equal(imported.response.status, 201, JSON.stringify(imported.body));
  const run = await request(fixture, '/v1/assessments/run', { method: 'POST', headers: as(fixture, 'compliance_manager'), body: '{}' });
  assert.equal(run.response.status, 201);
  assert.equal(run.body.status, 'EVALUATED');
  assert.equal(run.body.legalAssessment, false);
  assert.equal(run.body.ruleId, 'OPENPPWR-DEMO-RC');
  assert.ok(run.body.results.length > 0);
});

test('the switch accepts exactly one value; a boolean-looking value installs nothing', async () => {
  // The last test of the file: a third database gives the roles new passwords, and no earlier pool is used after it.
  const database = await startTestDatabase('api-no-rule-lenient');
  database.sharedRuntimeUrl = database.runtimeUrl;
  const lenient = await startDeployment(database, 'lenient', { switchValue: 'true' });
  const stored = await lenient.database.admin.query('SELECT count(*)::int AS n FROM rule_versions');
  assert.equal(stored.rows[0].n, 0);
});
