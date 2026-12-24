// SPDX-License-Identifier: Apache-2.0
//
// A fresh installation holds no rule (1.1.1).
//
// Up to 1.1.0 bootstrap installed OPENPPWR-DEMO-RC, one 30 % recycled-content threshold for every packaging
// type, and it was the only rule in force. Regulation (EU) 2025/40 Article 7(1) says something else, so every
// new deployment produced PASS/FAIL results with no legal basis. Since 1.1.1 bootstrap installs nothing, and
// an assessment run is refused with NO_RULES_IN_FORCE (a job over no rule would end `succeeded` with zero pairs and read as compliance).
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
import { createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { freezeReview, generateDossier, importCatalog, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';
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
  const created = await request(deployment, '/v2/bootstrap', { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  deployment.identities = created.body.identities;
  deployment.client = makeClient({ baseUrl, tokenOf: (role) => deployment.identities[role].token });
  deployment.assessor = startTestAssessor(database);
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
    await deployment.assessor?.stop();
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
  const listed = await request(fresh, '/v2/rules', { headers: as(fresh, 'tenant_admin') });
  assert.equal(listed.response.status, 200);
  assert.deepEqual(listed.body.items, []);
  assert.equal(listed.body.items.some((rule) => rule.checks?.some((check) => check.value === 30)), false);
});

test('an assessment run on a fresh deployment is refused with NO_RULES_IN_FORCE in three languages, and no job is created', async () => {
  // The import answers 200 in v2 (an import run), not 201.
  const imported = await importCatalog(fresh.client, createAcmeValidJsonImportV2(), { key: 'no-rule-catalog', convert: false });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  // 1.4.0 answered NO_RULES_IN_FORCE. A job over no rule would end `succeeded` with zero pairs and read as "all is well", so the refusal is given
  // when the job is requested.
  const words = {};
  for (const locale of ['en', 'pl', 'de']) {
    const refused = await fresh.client.send('/v2/assessment-runs', { method: 'POST', body: { kind: 'full' }, headers: { 'accept-language': locale } });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, 'NO_RULES_IN_FORCE');
    words[locale] = refused.body.error.message;
  }
  assert.equal(new Set(Object.values(words)).size, 3, 'one message per language');
  assert.match(words.pl, /reguł/u);
  assert.match(words.de, /Regel/u);
  assert.equal((await fresh.database.admin.query('SELECT count(*)::int AS n FROM assessment_runs')).rows[0].n, 0, 'no job was created');
  // Neither "compliant" nor "non-compliant" was recorded anywhere.
  for (const table of ['assessments', 'assessment_results', 'gaps']) {
    assert.equal((await fresh.database.admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, `${table} must stay empty`);
  }
  assert.equal((await fresh.database.admin.query('SELECT count(*)::int AS n FROM evidence_requirements')).rows[0].n, 0, 'no rule, so no evidence is demanded');
  // A selection is refused the same way, and the re-assessment of a gap is a run too.
  const selection = await fresh.client.send('/v2/assessment-runs', { method: 'POST', body: { kind: 'selection', packagingIds: ['P-1'] } });
  assert.equal(selection.status, 422);
  assert.equal(selection.body.error.code, 'NO_RULES_IN_FORCE');
});

test('with no rule in force the review cannot be frozen, and so there is no dossier', async () => {
  const frozen = await freezeReview(fresh.client, fresh.assessor);
  assert.equal(frozen.status, 409, JSON.stringify(frozen.body));
  assert.equal(frozen.body.error.code, 'READY_FOR_REVIEW_INCOMPLETE');
  assert.equal((await fresh.database.admin.query('SELECT count(*)::int AS n FROM review_snapshots')).rows[0].n, 0, 'no snapshot');
  const dossier = await generateDossier(fresh.client, '00000000-0000-4000-8000-000000000000');
  assert.equal(dossier.status, 404, 'a dossier needs a frozen review');
});

test('control: with the explicit test switch the same run evaluates the legacy rule, and still says it is not a legal assessment', async () => {
  const stored = await fixture.database.admin.query('SELECT rule_id, version, lifecycle_status FROM rule_versions');
  assert.deepEqual(stored.rows, [{ rule_id: 'OPENPPWR-DEMO-RC', version: '1.0.0', lifecycle_status: 'draft' }]);
  // The import answers 200 in v2 (an import run), not 201.
  const imported = await importCatalog(fixture.client, createAcmeValidJsonImportV2(), { key: 'fixture-catalog', convert: false });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const run = await runAssessment(fixture.client, fixture.assessor);
  assert.equal(run.status, 201, JSON.stringify(run.body));
  assert.equal(run.body.run.status, 'succeeded');
  assert.ok(run.body.results.length > 0);
  assert.ok(run.body.results.every((item) => item.ruleId === 'OPENPPWR-DEMO-RC'), 'the legacy rule is the only one judged');
});

test('rules that disappear between the request and the start fail the job with NO_RULES_IN_FORCE, at once', async () => {
  const accepted = await fixture.client.send('/v2/assessment-runs', { method: 'POST', body: { kind: 'full' } });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  // The operator withdraws the only rule before the assessor picks the job up.
  await fixture.database.admin.query("UPDATE rule_versions SET lifecycle_status = 'withdrawn' WHERE rule_id = 'OPENPPWR-DEMO-RC'");
  let state;
  for (let pass = 0; pass < 20; pass += 1) {
    await fixture.assessor.tick();
    state = await fixture.client.send(`/v2/assessment-runs/${accepted.body.id}`);
    if (!['queued', 'running'].includes(state.body.status)) break;
  }
  assert.equal(state.body.status, 'failed', JSON.stringify(state.body));
  assert.equal(state.body.lastErrorCode, 'NO_RULES_IN_FORCE');
  assert.equal(state.body.attempts, 1, 'a retry would find the same: the job fails at the first attempt');
  // And a new request is refused.
  const again = await fixture.client.send('/v2/assessment-runs', { method: 'POST', body: { kind: 'full' } });
  assert.equal(again.status, 422);
  assert.equal(again.body.error.code, 'NO_RULES_IN_FORCE');
});

test('the switch accepts exactly one value; a boolean-looking value installs nothing', async () => {
  // The last test of the file: a third database gives the roles new passwords, and no earlier pool is used after it.
  const database = await startTestDatabase('api-no-rule-lenient');
  database.sharedRuntimeUrl = database.runtimeUrl;
  const lenient = await startDeployment(database, 'lenient', { switchValue: 'true' });
  const stored = await lenient.database.admin.query('SELECT count(*)::int AS n FROM rule_versions');
  assert.equal(stored.rows[0].n, 0);
});
