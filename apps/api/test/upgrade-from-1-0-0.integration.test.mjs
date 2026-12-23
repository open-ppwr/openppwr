// SPDX-License-Identifier: Apache-2.0
//
// A deployment upgraded from 1.0.0 / 1.1.0: assessments exist under the rule that migration 044 withdraws.
//
// 1.1.1 withdraws OPENPPWR-DEMO-RC on such deployments. This test measures what the product then does with the
// work that was decided under it, so the upgrade notes can state the behaviour instead of assuming it:
//
//   * a new run answers 200 NO_RULES_IN_FORCE and writes nothing;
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
import { createAcmeValidJsonImport } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { TEST_FIXTURE_SWITCH, TEST_FIXTURE_SWITCH_VALUE } from '../src/bootstrap-rule.mjs';

const previousSwitch = process.env[TEST_FIXTURE_SWITCH];
let database;
let pool;
let server;
let baseUrl;
let storageRoot;
let identities;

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
  const created = await request('/v1/bootstrap', { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  assert.equal(created.response.status, 201);
  identities = created.body.identities;
  const imported = await request('/v1/imports', { method: 'POST', headers: { ...as('packaging_editor'), 'idempotency-key': 'upgrade-catalog' }, body: JSON.stringify(createAcmeValidJsonImport()) });
  assert.equal(imported.response.status, 201);
  const run = await request('/v1/assessments/run', { method: 'POST', headers: as('compliance_manager'), body: '{}' });
  assert.equal(run.response.status, 201);
  assert.ok(run.body.results.length > 0);
});

after(async () => {
  if (previousSwitch === undefined) delete process.env[TEST_FIXTURE_SWITCH]; else process.env[TEST_FIXTURE_SWITCH] = previousSwitch;
  server?.closeAllConnections?.();
  await new Promise((done) => server?.close(done));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('measured: what happens to earlier work once the bootstrap rule is withdrawn', async () => {
  const before = { assessments: await count('assessments'), results: await count('assessment_results'), gaps: await count('gaps'), audit: await count('audit_events') };
  const openBefore = (await database.admin.query(`SELECT count(*)::int AS n FROM gaps WHERE status <> 'closed'`)).rows[0].n;
  assert.ok(before.assessments > 0 && openBefore > 0, 'control: the 1.0.0 state has assessments and open gaps');
  // Control: while the rule is in force a frozen review is refused only because of the open gaps.
  const frozenBefore = await request('/v1/review-snapshots', { method: 'POST', headers: as('compliance_manager'), body: JSON.stringify({ locale: 'en' }) });
  assert.equal(frozenBefore.response.status, 409);

  // What migration 044 does to the rule (the migration itself is covered by its own test).
  await database.admin.query(`UPDATE rule_versions SET lifecycle_status='withdrawn' WHERE rule_id='OPENPPWR-DEMO-RC'`);

  const run = await request('/v1/assessments/run', { method: 'POST', headers: as('compliance_manager'), body: '{}' });
  assert.equal(run.response.status, 200);
  assert.equal(run.body.status, 'NO_RULES_IN_FORCE');

  const after = { assessments: await count('assessments'), results: await count('assessment_results'), gaps: await count('gaps'), audit: await count('audit_events') };
  assert.deepEqual(after, before, 'nothing recorded earlier is changed or removed, and the refused run writes nothing');
  const openAfter = (await database.admin.query(`SELECT count(*)::int AS n FROM gaps WHERE status <> 'closed'`)).rows[0].n;
  assert.equal(openAfter, openBefore, 'open gaps stay open');

  const gap = (await database.admin.query(`SELECT id FROM gaps WHERE status <> 'closed' LIMIT 1`)).rows[0];
  const reassess = await request(`/v1/gaps/${gap.id}/reassess`, { method: 'POST', headers: as('compliance_manager') });
  assert.equal(reassess.response.status, 200, 'a reassessment with no rule in force answers like a run');
  assert.equal(reassess.body.status, 'NO_RULES_IN_FORCE');

  const frozen = await request('/v1/review-snapshots', { method: 'POST', headers: as('compliance_manager'), body: JSON.stringify({ locale: 'en' }) });
  assert.equal(frozen.response.status, 409, 'no frozen review while the gaps decided under the withdrawn rule are open');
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
  const frozenWithRule = await request('/v1/review-snapshots', { method: 'POST', headers: as('compliance_manager'), body: JSON.stringify({ locale: 'en' }) });
  // The constructed PASS is not what the data give. Since 1.3.0 the freeze recomputes the results of a rule in force, so a result
  // written past the product is refused. A withdrawn rule is not recomputed; what the dossier says about it is the subject below.
  assert.equal(frozenWithRule.response.status, 409, JSON.stringify(frozenWithRule.body));
  assert.equal(frozenWithRule.body.error.code, 'READY_FOR_REVIEW_STALE', 'control: only the recomputation stands between this state and a frozen review');

  await database.admin.query(`UPDATE rule_versions SET lifecycle_status='withdrawn' WHERE rule_id='OPENPPWR-DEMO-RC'`);
  const frozen = await request('/v1/review-snapshots', { method: 'POST', headers: as('compliance_manager'), body: JSON.stringify({ locale: 'en' }) });
  // Measured behaviour, stated in the upgrade notes: readiness looks at gaps and outcomes, not at whether a rule is in force
  // today, so a fully remediated tenant can still freeze a review. The dossier names the rule and its status.
  assert.equal(frozen.response.status, 201);
  {
    const dossier = await request(`/v1/review-snapshots/${frozen.body.id}/dossier`, { method: 'POST', headers: as('compliance_manager') });
    assert.equal(dossier.response.status, 201);
    const json = dossier.body?.artifacts?.find((artifact) => artifact.artifactType === 'json');
    if (json) {
      const download = await fetch(`${baseUrl}/v1/dossiers/${json.id}/download`, { headers: as('compliance_manager') });
      const content = JSON.parse(await download.text());
      assert.deepEqual((content.rules ?? []).map((rule) => [rule.rule_id ?? rule.ruleId, rule.lifecycle_status ?? rule.lifecycleStatus]), [['OPENPPWR-DEMO-RC', 'withdrawn']], 'the dossier states that the rule it was decided under is withdrawn');
      assert.ok(content.assessments.length > 0);
    }
  }
});
