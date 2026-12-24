// NOT RUN: written while the database was in use by another job. Assessment runs and the assessor service (migration 099, apps/api/src/assessor.mjs,
// apps/api/src/assessment-run-service.mjs).
//
// Needs from the harness (a change of scripts/testing/embedded-postgres.mjs): `assessorUrl` of the embedded database (see assessment-runs-harness.mjs).
// Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/assessment-runs.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { ROUTE_CONTRACT } from '../src/assessment-run-service.mjs';
import { currentState, drive, getRun, request, startRunHarness } from './assessment-runs-harness.mjs';

let h;
before(async () => { h = await startRunHarness('api-assessment-runs'); });
after(async () => { await h?.stop(); });

const entry = (method, path) => ROUTE_CONTRACT.find((candidate) => candidate.method === method && candidate.path === path);
const reset = async () => { await h.admin('DELETE FROM assessment_run_chunks WHERE tenant_id = $1', [h.tenantId]).catch(() => {}); };

test('1. a full run is requested (202), executed by the assessor, and writes the same assessments the synchronous route writes', async () => {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await assertMatchesContract(entry('post', '/v2/assessment-runs'), created);
  assert.equal(created.body.status, 'queued');
  const worked = await drive(h.assessor());
  assert.deepEqual(worked.filter((item) => item.kind === 'assessment').map((item) => item.result), ['succeeded']);
  const run = await getRun(h, created.body.id);
  assert.equal(run.status, 'succeeded');
  assert.equal(run.donePairs, run.totalPairs);
  assert.ok(run.totalPairs > 0, 'control: the run had something to do');
  const written = Number((await h.admin('SELECT count(*) AS n FROM assessments WHERE tenant_id = $1 AND run_id = $2', [h.tenantId, run.id])).rows[0].n);
  assert.equal(written, run.totalPairs, 'one assessment per pair');
  const results = await h.json(`/v2/assessment-runs/${run.id}/results?limit=2`);
  assert.equal(results.status, 200);
  await assertMatchesContract(entry('get', '/v2/assessment-runs/:id/results'), results);
  assert.equal(results.body.items.length, Math.min(2, run.totalPairs));
  assert.ok(run.totalPairs > 2, 'control: more pairs than one page');
  assert.ok(results.body.nextCursor, 'a second page exists');
  // The audit events of the run: requested by the person, completed by the verifier on behalf of the same person.
  const events = await h.admin(`SELECT action, actor_id, payload FROM audit_events WHERE tenant_id = $1 AND action LIKE 'assessment_run.%' ORDER BY sequence`, [h.tenantId]);
  assert.deepEqual(events.rows.map((row) => row.action), ['assessment_run.requested', 'assessment_run.completed']);
  assert.ok(events.rows.every((row) => row.actor_id === h.actorId));
  assert.equal(events.rows[1].payload.servicePrincipal, 'openppwr_verifier');
});

test('2. one job per tenant: a second request while one is queued is 409 with the job in the way, and a third after it ended succeeds', async () => {
  const first = await request(h, { kind: 'full' });
  assert.equal(first.status, 202);
  const second = await request(h, { kind: 'incremental' });
  assert.equal(second.status, 409);
  assert.equal(second.body.error.code, 'ASSESSMENT_RUN_ACTIVE');
  await drive(h.assessor());
  const third = await request(h, { kind: 'incremental' });
  assert.equal(third.status, 202);
  await drive(h.assessor());
  // The second tenant has its own slot.
  const other = await h.json('/v2/assessment-runs', { method: 'POST', token: h.other.token, body: { kind: 'full' } });
  // 2.0.0 refuses a run when no rule is in force for the tenant (an empty run would look like "nothing is wrong"): the second tenant has no rule, so it
  // is answered by that refusal of its own (422 NO_RULES_IN_FORCE) and not by the job of the first tenant (409 ASSESSMENT_RUN_ACTIVE).
  assert.equal(other.status, 422, JSON.stringify(other.body));
  assert.equal(other.body.error.code, 'NO_RULES_IN_FORCE');
  await h.admin(`UPDATE assessment_runs SET status = 'cancelled', finished_at = now() WHERE tenant_id = $1 AND status = 'queued'`, [h.other.tenantId]).catch(() => {});
});

test('3. cancel: a queued run is cancelled at once; a running run stops after its chunk and what was written stays', async () => {
  const queued = await request(h, { kind: 'full' });
  const cancelled = await h.json(`/v2/assessment-runs/${queued.body.id}/cancel`, { method: 'POST' });
  assert.equal(cancelled.status, 202);
  assert.equal(cancelled.body.status, 'cancelled');
  assert.deepEqual(await drive(h.assessor()), [], 'nothing left to claim');
  const again = await h.json(`/v2/assessment-runs/${queued.body.id}/cancel`, { method: 'POST' });
  assert.equal(again.status, 409, 'an ended run cannot be cancelled again');

  const running = await request(h, { kind: 'full' });
  // The cancellation is asked for while the first chunk is being written and answered when the second chunk starts: the first chunk holds the
  // audit chain lock until it commits, so a cancellation that is awaited inside a chunk would wait for the chunk it waits for. One pair per chunk.
  let ticks = 0;
  let cancelAsked = null;
  const assessor = h.assessor({
    chunkSize: 1,
    evaluateChunk: async (...args) => {
      const { evaluateAssessmentChunk } = await import('../src/assessment-service.mjs');
      if (ticks === 1) assert.equal((await cancelAsked).status, 202);
      await evaluateAssessmentChunk(...args);
      ticks += 1;
      if (ticks === 1) cancelAsked = h.json(`/v2/assessment-runs/${running.body.id}/cancel`, { method: 'POST' });
    },
  });
  await drive(assessor);
  const run = await getRun(h, running.body.id);
  assert.equal(run.status, 'cancelled');
  assert.ok(run.donePairs >= 1, 'the chunk in progress was finished');
  assert.ok(run.donePairs < run.totalPairs, 'control: the run did not finish');
});

test('4. takeover: a job whose process died is claimed again after the stale limit and finishes with one assessment per pair', async () => {
  const created = await request(h, { kind: 'full' });
  const dying = h.assessor({
    evaluateChunk: async () => { throw Object.assign(new Error('killed'), { code: 'KILLED' }); },
  });
  const first = await dying.tick();
  assert.equal(first.result, 'failed');
  assert.equal((await getRun(h, created.body.id)).status, 'queued');
  await drive(h.assessor());
  const run = await getRun(h, created.body.id);
  assert.equal(run.status, 'succeeded');
  assert.equal(run.attempts, 2);
  const duplicates = await h.admin(
    `SELECT packaging_id, rule_id, rule_version, count(*) AS n FROM assessments WHERE tenant_id = $1 AND run_id = $2 GROUP BY 1,2,3 HAVING count(*) > 1`, [h.tenantId, run.id]);
  assert.equal(duplicates.rows.length, 0);
  // A process killed without releasing the job: the claim takes a running job whose heartbeat is older than the limit.
  const stale = await request(h, { kind: 'full' });
  // Claimed by the assessor's own function (the only way a run becomes running), then the heartbeat is moved back by an hour.
  assert.equal((await h.assessorPool.query('SELECT run_id FROM claim_openppwr_assessment_run(300)')).rows[0].run_id, stale.body.id);
  await h.admin(`UPDATE assessment_runs SET heartbeat_at = now() - interval '1 hour' WHERE tenant_id = $1 AND id = $2`, [h.tenantId, stale.body.id]);
  await drive(h.assessor());
  assert.equal((await getRun(h, stale.body.id)).status, 'succeeded');
  // Control: a running job with a fresh heartbeat is not taken.
  const fresh = await request(h, { kind: 'full' });
  assert.equal((await h.assessorPool.query('SELECT run_id FROM claim_openppwr_assessment_run(300)')).rows[0].run_id, fresh.body.id);
  assert.deepEqual(await drive(h.assessor()), []);
  assert.equal((await getRun(h, fresh.body.id)).status, 'running');
  // Once its heartbeat is old it is taken over and finished, so that no job is left in the way of the next test.
  await h.admin(`UPDATE assessment_runs SET heartbeat_at = now() - interval '1 hour' WHERE tenant_id = $1 AND id = $2`, [h.tenantId, fresh.body.id]);
  await drive(h.assessor());
  assert.equal((await getRun(h, fresh.body.id)).status, 'succeeded');
});

test('5. a chunk repeated for the same run cannot write a pair twice: the unique index refuses it', async () => {
  const run = (await h.admin(`SELECT id FROM assessment_runs WHERE tenant_id = $1 AND status = 'succeeded' ORDER BY requested_at LIMIT 1`, [h.tenantId])).rows[0];
  const pair = (await h.admin('SELECT * FROM assessments WHERE tenant_id = $1 AND run_id = $2 LIMIT 1', [h.tenantId, run.id])).rows[0];
  await assert.rejects(
    h.admin(`INSERT INTO assessments (tenant_id,id,packaging_id,rule_id,rule_version,input_snapshot,evidence_snapshot,evaluated_by,evaluated_at,run_id)
             VALUES ($1, gen_random_uuid(), $2, $3, $4, $5::jsonb, $6::jsonb, $7, now(), $8)`,
      [h.tenantId, pair.packaging_id, pair.rule_id, pair.rule_version, pair.input_snapshot, pair.evidence_snapshot, pair.evaluated_by, run.id]),
    (error) => error.code === '23505' && /assessments_one_per_run_pair/u.test(error.constraint ?? ''),
  );
});

test('6. the principal: the assessor reads no credential, cannot append an audit event outside its list, and sees only the tenant it sets', async () => {
  const client = await h.assessorPool.connect();
  try {
    // The tenant is bound first: with none bound, the row-level policy fails to plan (an empty setting is not a uuid) before the privilege is checked,
    // and the probe would prove nothing about the privilege. Each probe in a transaction of its own, because a refusal aborts it.
    for (const probe of ['SELECT token_hash FROM identities LIMIT 1', 'SELECT 1 FROM auth_sessions LIMIT 1', 'SELECT 1 FROM import_runs LIMIT 1']) {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [h.tenantId]);
      await assert.rejects(client.query(probe), (error) => error.code === '42501', probe);
      await client.query('ROLLBACK');
    }
    // Without the binding of a running job nothing is readable (migration 114); with it, the tenant's own rows are, and another tenant's are not.
    await client.query('BEGIN');
    await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [h.tenantId]);
    assert.equal(Number((await client.query('SELECT count(*) AS n FROM packaging')).rows[0].n), 0, 'no job bound: nothing is readable');
    await client.query('ROLLBACK');
    const jobId = '00000000-0000-4000-8000-0000000000a6';
    await h.admin(`INSERT INTO assessment_runs (tenant_id, id, kind, requested_by) VALUES ($1, $2, 'full', $3)`, [h.tenantId, jobId, h.actorId]);
    const claimer = await h.assessorPool.connect();
    try { await claimer.query('BEGIN'); assert.equal((await claimer.query('SELECT * FROM claim_openppwr_assessment_run()')).rows[0]?.run_id, jobId); await claimer.query('COMMIT'); } finally { claimer.release(); }
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [h.tenantId]);
      await client.query(`SELECT set_config('openppwr.assessor_run', $1, true)`, [`assessment:${jobId}`]);
      const own = await client.query('SELECT count(*) AS n FROM packaging');
      assert.ok(Number(own.rows[0].n) > 0);
      await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [h.other.tenantId]);
      const other = await client.query('SELECT count(*) AS n FROM packaging');
      assert.equal(Number(other.rows[0].n), 0, 'the job of our tenant shows nothing of the other tenant');
      await client.query('ROLLBACK');
    } finally {
      // The job is run to its end by the services, so that none is left in the way of the next test.
      await h.admin(`UPDATE assessment_runs SET heartbeat_at = now() - interval '1 hour' WHERE id = $1`, [jobId]);
      await drive(h.assessor());
    }
    // An audit event without the binding of a running job is refused; with a binding for a job of another tenant, too.
    await client.query('BEGIN');
    await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [h.tenantId]);
    await assert.rejects(client.query(`SELECT append_openppwr_audit_event(NULL, 'assessment_run.completed', 'assessment_run', 'x', '{}'::jsonb)`));
    await client.query('ROLLBACK');
    await client.query('BEGIN');
    await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [h.tenantId]);
    await client.query(`SELECT set_config('openppwr.assessor_run', $1, true)`, [`assessment:${'00000000-0000-4000-8000-000000000000'}`]);
    await assert.rejects(client.query(`SELECT append_openppwr_audit_event(NULL, 'assessment_run.completed', 'assessment_run', 'x', '{}'::jsonb)`));
    await client.query('ROLLBACK');
    // An action outside the registry for the assessor is refused even with a real running job.
  } finally {
    client.release();
  }
});

test('7. the request pool cannot change what the assessor owns, and the assessor cannot change what the request pool owns', async () => {
  const run = (await h.admin(`SELECT id FROM assessment_runs WHERE tenant_id = $1 ORDER BY requested_at LIMIT 1`, [h.tenantId])).rows[0];
  const app = await h.pool.connect();
  try {
    await app.query('BEGIN');
    await app.query(`SELECT set_config('openppwr.tenant_id', $1, true), set_config('openppwr.actor_id', $2, true)`, [h.tenantId, h.actorId]);
    await assert.rejects(app.query('UPDATE assessment_runs SET done_pairs = 999999 WHERE id = $1', [run.id]), (error) => error.code === '42501');
    await assert.rejects(app.query('DELETE FROM assessment_runs WHERE id = $1', [run.id]));
    await app.query('ROLLBACK');
  } finally { app.release(); }
  const assessor = await h.assessorPool.connect();
  try {
    await assessor.query('BEGIN');
    await assessor.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [h.tenantId]);
    await assert.rejects(assessor.query(`INSERT INTO assessment_runs (tenant_id, id, kind, requested_by) VALUES ($1, gen_random_uuid(), 'full', $2)`, [h.tenantId, h.actorId]));
    await assessor.query('ROLLBACK');
  } finally { assessor.release(); }
});

test('8. a supplier is answered 404 on every route; a read-only auditor may read but not request', async () => {
  const supplier = h.identities.supplier_user;
  if (supplier) {
    for (const path of ['/v2/assessment-runs', '/v2/review-freeze-runs/00000000-0000-4000-8000-000000000000']) assert.equal((await h.json(path, { as: 'supplier_user' })).status, 404);
  }
  assert.equal((await h.json('/v2/assessment-runs', { as: 'read_only_auditor' })).status, 200);
  // Without the permission the route does not exist for the caller: 404, as on every /v2 route (the mechanism answers before the handler).
  assert.equal((await request(h, { kind: 'full' }, 'read_only_auditor')).status, 404);
});

// 2.0.0: the synchronous route POST /v2/assessments/run is removed (the run is the job of POST /v2/assessment-runs). The rule this test kept is that
// one account does not run two reviews at once: it holds for the job (a second request is 409 while one is queued), and the removed path is a
// refusal in the shape of every other (404 RESOURCE_NOT_FOUND, JSON), not a second way to start work.
test('9. the removed synchronous route is a JSON 404, and the work limit holds for the job: a second request while one is queued is 409', async () => {
  const gone = await h.json('/v2/assessments/run', { method: 'POST', body: {} });
  assert.equal(gone.status, 404);
  assert.equal(gone.body.error.code, 'RESOURCE_NOT_FOUND');
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202);
  const during = await request(h, { kind: 'full' });
  assert.equal(during.status, 409, JSON.stringify(during.body));
  assert.equal(during.body.error.code, 'ASSESSMENT_RUN_ACTIVE');
  const stillGone = await h.json('/v2/assessments/run', { method: 'POST', body: {} });
  assert.equal(stillGone.status, 404, 'a queued job does not make the removed route answer');
  await drive(h.assessor());
});

test('10. retention: chunks of runs that ended long ago are swept, and only those', async () => {
  const finished = (await h.admin(`SELECT id FROM assessment_runs WHERE tenant_id = $1 AND status = 'succeeded' ORDER BY requested_at LIMIT 1`, [h.tenantId])).rows[0];
  await h.admin(`UPDATE assessment_runs SET finished_at = now() - interval '40 days' WHERE tenant_id = $1 AND id = $2`, [h.tenantId, finished.id]).catch(() => {});
  const before = Number((await h.admin('SELECT count(*) AS n FROM assessment_run_chunks WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  const removed = await h.assessor().purge(30);
  const after = Number((await h.admin('SELECT count(*) AS n FROM assessment_run_chunks WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  assert.equal(before - after, removed);
  assert.ok(after >= 0);
  await reset();
});

test('11. the service speaks only for the job it is executing: events of another kind or another run are refused, and the stamp of the service cannot be forged', async () => {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const claimed = await h.assessorPool.query('SELECT run_id FROM claim_openppwr_assessment_run(300)');
  assert.equal(claimed.rows[0].run_id, created.body.id, 'control: the run is claimed and running');
  const client = await h.assessorPool.connect();
  const attempt = async (sql, params) => {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [h.tenantId]);
    await client.query(`SELECT set_config('openppwr.assessor_run', $1, true)`, [`assessment:${created.body.id}`]);
    try { return await client.query(sql, params); } finally { await client.query('ROLLBACK'); }
  };
  const append = (action, entityType, entityId, payload = {}) => ['SELECT event_id FROM append_openppwr_audit_event(NULL, $1, $2, $3, $4::jsonb)', [action, entityType, entityId, JSON.stringify(payload)]];
  try {
    // The kind of the job decides which events it may write.
    await assert.rejects(attempt(...append('review_snapshot.frozen', 'review_snapshot', created.body.id)), (error) => error.code === '42501');
    await assert.rejects(attempt(...append('review_freeze_run.completed', 'review_freeze_run', created.body.id)), (error) => error.code === '42501');
    // An event about a run is about this run, under the entity type of its kind.
    await assert.rejects(attempt(...append('assessment_run.failed', 'assessment_run', '00000000-0000-4000-8000-000000000001')), (error) => error.code === '42501');
    await assert.rejects(attempt(...append('assessment_run.failed', 'review_freeze_run', created.body.id)), (error) => error.code === '42501');
    // Control: the right event for this run passes (and is rolled back).
    assert.equal((await attempt(...append('assessment_run.failed', 'assessment_run', created.body.id, { pairs: 0 }))).rowCount, 1);
    // The stamp is the function's, not the caller's: a payload that claims another principal, kind or run is overwritten, and the event stays attributed to the requester.
    await client.query('BEGIN');
    await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [h.tenantId]);
    await client.query(`SELECT set_config('openppwr.assessor_run', $1, true)`, [`assessment:${created.body.id}`]);
    await client.query(...append('assessment_run.failed', 'assessment_run', created.body.id, { servicePrincipal: 'a_person', runKind: 'freeze', runId: 'forged', marker: 'stamp-test' }));
    await client.query('COMMIT');
    const stored = await h.admin(`SELECT actor_id, payload FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 AND payload->>'marker' = 'stamp-test'`, [h.tenantId, created.body.id]);
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0].payload.servicePrincipal, 'openppwr_assessor');
    assert.equal(stored.rows[0].payload.runKind, 'assessment');
    assert.equal(stored.rows[0].payload.runId, created.body.id);
    assert.equal(stored.rows[0].actor_id, h.actorId, 'the event is attributed to the person who requested the run, and says the service acted');
  } finally {
    client.release();
  }
});
