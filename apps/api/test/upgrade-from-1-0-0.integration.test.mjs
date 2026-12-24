// SPDX-License-Identifier: Apache-2.0
//
// A deployment upgraded from 1.0.0 / 1.1.0: assessments exist under the rule that migration 044 withdraws.
//
// 1.1.1 withdraws OPENPPWR-DEMO-RC on such deployments. This test measures what the product then does with the
// work that was decided under it, so the upgrade notes can state the behaviour instead of assuming it:
//
//   * a new run is refused with 422 NO_RULES_IN_FORCE: no job is created and nothing is written;
//   * the assessments, results and gaps recorded earlier stay exactly as they were;
//   * the gaps that were open stay open, because closing one needs a reassessment and a reassessment needs a rule;
//   * a frozen review is therefore refused while any of them is open (READY_FOR_REVIEW_BLOCKED), which is the safe
//     direction: a dossier cannot be produced from results decided under a rule that is no longer in force
//     until the operator loads a rule package and assesses again.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { TEST_FIXTURE_SWITCH, TEST_FIXTURE_SWITCH_VALUE } from '../src/bootstrap-rule.mjs';
import { clientOf, freezeReview, generateDossier, loadLegacyDemoCatalogue, makeClient, reassessGap, runAssessment, startTestAssessor } from './v2-client.mjs';

const previousSwitch = process.env[TEST_FIXTURE_SWITCH];
let database;
let pool;
let server;
let baseUrl;
let storageRoot;
let identities;
let client;
let assessor;

const request = async (path, options = {}) => {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json().catch(() => ({})) };
};
const as = (role) => ({ authorization: `Bearer ${identities[role].token}`, 'content-type': 'application/json' });
const count = async (table) => (await database.admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

before(async () => {
  // The state of a 1.0.0 deployment: the legacy rule in force. Installed through the test switch.
  process.env[TEST_FIXTURE_SWITCH] = TEST_FIXTURE_SWITCH_VALUE;
  database = await startTestDatabase('api-upgrade-from-1-0-0');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  storageRoot = resolve('.runtime-test', `upgrade-${randomUUID()}`);
  const bootstrapSecret = randomUUID();
  const app = createApp({ pool, bootstrapToken: bootstrapSecret, storageRoot });
  server = await new Promise((done) => { const listening = app.listen(0, '127.0.0.1', () => done(listening)); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await request('/v2/bootstrap', { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  assert.equal(created.response.status, 201);
  identities = created.body.identities;
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  // The demonstration rule (format 1) reads the legacy columns, which a deployment upgraded from 1.0.0 carries; loadLegacyDemoCatalogue sets them.
  const imported = await loadLegacyDemoCatalogue(client, database, { key: 'upgrade-catalog' });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const run = await runAssessment(client, assessor);
  assert.equal(run.status, 201, JSON.stringify(run.body).slice(0, 300));
  assert.ok(run.body.results.length > 0);
});

after(async () => {
  if (previousSwitch === undefined) delete process.env[TEST_FIXTURE_SWITCH]; else process.env[TEST_FIXTURE_SWITCH] = previousSwitch;
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((done) => server?.close(done));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('measured: what happens to earlier work once the bootstrap rule is withdrawn', async () => {
  const openBefore = (await database.admin.query(`SELECT count(*)::int AS n FROM gaps WHERE status <> 'closed'`)).rows[0].n;
  assert.ok(openBefore > 0, 'control: the 1.0.0 state has open gaps');
  // Control: while the rule is in force a frozen review is refused only because of the open gaps.
  const frozenBefore = await freezeReview(client, assessor, { locale: 'en' });
  assert.equal(frozenBefore.status, 409);
  const before = { assessments: await count('assessments'), results: await count('assessment_results'), gaps: await count('gaps'), audit: await count('audit_events'), runs: await count('assessment_runs') };
  assert.ok(before.assessments > 0, 'control: the 1.0.0 state has assessments');

  // What migration 044 does to the rule (the migration itself is covered by its own test).
  await database.admin.query(`UPDATE rule_versions SET lifecycle_status='withdrawn' WHERE rule_id='OPENPPWR-DEMO-RC'`);

  // 1.1.1 to 1.4.0 answered 200 with the status NO_RULES_IN_FORCE; 2.0.0 refuses the request before a job exists.
  const run = await runAssessment(client, assessor);
  assert.equal(run.status, 422, JSON.stringify(run.body).slice(0, 300));
  assert.equal(run.body.error.code, 'NO_RULES_IN_FORCE');

  const after = { assessments: await count('assessments'), results: await count('assessment_results'), gaps: await count('gaps'), audit: await count('audit_events'), runs: await count('assessment_runs') };
  assert.deepEqual(after, before, 'nothing recorded earlier is changed or removed, and the refused request creates no job and no audit event');
  const openAfter = (await database.admin.query(`SELECT count(*)::int AS n FROM gaps WHERE status <> 'closed'`)).rows[0].n;
  assert.equal(openAfter, openBefore, 'open gaps stay open');

  const gap = (await database.admin.query(`SELECT id FROM gaps WHERE status <> 'closed' LIMIT 1`)).rows[0];
  const reassess = await reassessGap(client, assessor, gap.id);
  // The run of the subject of a gap is refused the same way.
  assert.equal(reassess.status, 422, JSON.stringify(reassess.body).slice(0, 300));
  assert.equal(reassess.body.error.code, 'NO_RULES_IN_FORCE');
  assert.equal(await count('assessment_runs'), before.runs, 'no job for the gap either');

  const frozen = await freezeReview(client, assessor, { locale: 'en' });
  assert.equal(frozen.status, 409, 'no frozen review while the gaps decided under the withdrawn rule are open');
  assert.equal(frozen.body.error.code, 'READY_FOR_REVIEW_BLOCKED');
});

test('a deployment whose gaps were all closed under the rule before the upgrade', async () => {
  // The case that matters most: nothing blocks a frozen review, so the question is what the dossier says.
  // Closing 18 evidence gaps through the product needs 18 accepted evidence files; that journey is covered by the
  // end-to-end suite. The state it ends in is constructed here directly instead, as the database owner, with the
  // append-only triggers disabled for the duration: every gap closed, every outcome PASS, as on a remediated tenant.
  await database.admin.query(`UPDATE rule_versions SET lifecycle_status='draft' WHERE rule_id='OPENPPWR-DEMO-RC'`);
  const owner = await database.admin.connect();
  try {
    await owner.query('BEGIN');
    await owner.query('ALTER TABLE gaps DISABLE TRIGGER USER');
    await owner.query('ALTER TABLE assessment_results DISABLE TRIGGER USER');
    await owner.query(`UPDATE gaps SET status='closed'`);
    await owner.query(`UPDATE assessment_results SET outcome='PASS' WHERE outcome IN ('FAIL','UNKNOWN')`);
    await owner.query('ALTER TABLE gaps ENABLE TRIGGER USER');
    await owner.query('ALTER TABLE assessment_results ENABLE TRIGGER USER');
    await owner.query('COMMIT');
  } catch (error) { await owner.query('ROLLBACK').catch(() => {}); throw error; } finally { owner.release(); }
  const open = (await database.admin.query(`SELECT count(*)::int AS n FROM gaps WHERE status <> 'closed'`)).rows[0].n;
  assert.equal(open, 0, 'control: the constructed state is a remediated tenant');

  await database.admin.query('DELETE FROM rate_limit_buckets');
  const frozenWithRule = await freezeReview(client, assessor, { locale: 'en' });
  // The constructed PASS is not what the data give. Since 1.3.0 the freeze recomputes the results of a rule in force, so a result
  // written past the product is refused. A withdrawn rule is not recomputed; what the dossier says about it is the subject below.
  assert.equal(frozenWithRule.status, 409, JSON.stringify(frozenWithRule.body));
  assert.equal(frozenWithRule.body.error.code, 'READY_FOR_REVIEW_STALE', 'control: only the recomputation stands between this state and a frozen review');

  await database.admin.query(`UPDATE rule_versions SET lifecycle_status='withdrawn' WHERE rule_id='OPENPPWR-DEMO-RC'`);
  const frozen = await freezeReview(client, assessor, { locale: 'en' });
  // Measured behaviour, stated in the upgrade notes: readiness looks at gaps and outcomes, not at whether a rule is in force
  // today, so a fully remediated tenant can still freeze a review. The dossier names the rule and its status.
  assert.equal(frozen.status, 201, JSON.stringify(frozen.body).slice(0, 300));
  {
    const dossier = await generateDossier(client, frozen.body.id);
    assert.equal(dossier.status, 201);
    const json = dossier.body?.artifacts?.find((artifact) => artifact.artifactType === 'json');
    if (json) {
      const download = await fetch(`${baseUrl}/v2/dossiers/${json.id}/download`, { headers: as('compliance_manager') });
      const content = JSON.parse(await download.text());
      assert.deepEqual((content.rules ?? []).map((rule) => [rule.rule_id ?? rule.ruleId, rule.lifecycle_status ?? rule.lifecycleStatus]), [['OPENPPWR-DEMO-RC', 'withdrawn']], 'the dossier states that the rule it was decided under is withdrawn');
      assert.ok(content.assessments.length > 0);
    }
  }
});
