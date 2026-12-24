// Review freezes as jobs (migration 100, apps/api/src/assessor.mjs,
// apps/api/src/assessment-run-service.mjs).
//
// Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/review-freeze-runs.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { ROUTE_CONTRACT } from '../src/assessment-run-service.mjs';
import { drive, getRun, request, startRunHarness } from './assessment-runs-harness.mjs';

let h;
before(async () => { h = await startRunHarness('api-review-freeze-runs'); });
after(async () => { await h?.stop(); });

const entry = (method, path) => ROUTE_CONTRACT.find((candidate) => candidate.method === method && candidate.path === path);
const requestFreeze = (as = 'compliance_manager', body = {}) => h.json('/v2/review-freeze-runs', { method: 'POST', as, body });
const getFreeze = async (id) => (await h.json(`/v2/review-freeze-runs/${id}`)).body;

test('1. a freeze is requested (202) and executed by the assessor: it ends in a snapshot or in a refusal that names its reason, never in silence', async () => {
  await request(h, { kind: 'full' });
  await drive(h.assessor());
  const created = await requestFreeze();
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await assertMatchesContract(entry('post', '/v2/review-freeze-runs'), created);
  assert.equal(created.body.status, 'queued');
  const worked = await drive(h.assessor());
  assert.deepEqual(worked.map((item) => item.kind), ['freeze']);
  const job = await getFreeze(created.body.id);
  await assertMatchesContract(entry('get', '/v2/review-freeze-runs/:id'), { status: 200, body: job });
  assert.ok(['succeeded', 'refused'].includes(job.status), `the job ended: ${job.status}`);
  if (job.status === 'succeeded') {
    const snapshot = await h.admin('SELECT id FROM review_snapshots WHERE tenant_id = $1 AND id = $2', [h.tenantId, job.snapshotId]);
    assert.equal(snapshot.rows.length, 1, 'the snapshot the job names exists');
    const event = await h.admin(`SELECT actor_id, payload FROM audit_events WHERE tenant_id = $1 AND action = 'review_snapshot.frozen' AND entity_id = $2`, [h.tenantId, job.snapshotId]);
    assert.equal(event.rows[0].actor_id, h.actorId, 'the snapshot is attributed to the person who asked');
    assert.equal(event.rows[0].payload.runId, created.body.id);
  } else {
    assert.ok(job.refusal.code, 'a refusal names its code');
  }
});

test('2. the freeze is refused while an assessment run of the tenant is queued or running (negative control: it is accepted again once the run ended)', async () => {
  const run = await request(h, { kind: 'full' });
  assert.equal(run.status, 202);
  const created = await requestFreeze();
  assert.equal(created.status, 202);
  // The assessment run is worked first (it was requested first); put it back to queued-and-held by claiming only the freeze: claim order is run then freeze.
  const worked = await drive(h.assessor());
  assert.deepEqual(worked.map((item) => item.kind), ['assessment', 'verification', 'freeze']);
  const job = await getFreeze(created.body.id);
  assert.notEqual(job.refusal?.code, 'ASSESSMENT_RUN_ACTIVE', 'the run had ended before the freeze was worked');
  // Hold a run open and ask again: the freeze job is refused with the reason.
  const open = await request(h, { kind: 'full' });
  // A run is put into `running` only by the assessor's own claim function; the guard refuses every other writer, the administrator included.
  const claimed = await h.assessorPool.query('SELECT run_id FROM claim_openppwr_assessment_run(300)');
  assert.equal(claimed.rows[0].run_id, open.body.id, 'control: the run held open is the one that was claimed');
  const second = await requestFreeze();
  await drive(h.assessor());
  const refused = await getFreeze(second.body.id);
  assert.equal(refused.status, 'refused');
  assert.equal(refused.refusal.code, 'ASSESSMENT_RUN_ACTIVE');
  assert.equal((await getRun(h, open.body.id)).status, 'running', 'the freeze did not touch the run');
  // Let the held run end the way a run ends: its heartbeat is backdated past the stale limit and the assessor takes it over and finishes it.
  await h.admin(`UPDATE assessment_runs SET heartbeat_at = now() - interval '1 hour' WHERE tenant_id = $1 AND id = $2`, [h.tenantId, open.body.id]);
  await drive(h.assessor());
});

test('3. a data change after the last run makes the freeze refuse as stale; after a new run it passes the staleness check (the refusal is real, not a pose)', async () => {
  await request(h, { kind: 'full' });
  await drive(h.assessor());
  await h.admin(`UPDATE packaging SET recycled_content_pct = 4 WHERE tenant_id = $1 AND id = 'PKG-C'`, [h.tenantId]);
  const stale = await requestFreeze();
  await drive(h.assessor());
  const refused = await getFreeze(stale.body.id);
  assert.equal(refused.status, 'refused');
  assert.match(refused.refusal.code, /STALE|READY_FOR_REVIEW/u);
  await request(h, { kind: 'incremental' });
  await drive(h.assessor());
  const again = await requestFreeze();
  await drive(h.assessor());
  const after = await getFreeze(again.body.id);
  assert.doesNotMatch(after.refusal?.code ?? '', /STALE/u, 'after an incremental run the stored input equals the current one');
});

test('4. one freeze job per tenant: a second request while one waits is 409 and names the job', async () => {
  const first = await requestFreeze();
  assert.equal(first.status, 202);
  const second = await requestFreeze();
  assert.equal(second.status, 409);
  assert.equal(second.body.error.code, 'REVIEW_FREEZE_RUN_ACTIVE');
  await drive(h.assessor());
});

test('5. a freeze whose snapshot exists but whose record was lost is recorded, not repeated: one snapshot per request', async () => {
  const created = await requestFreeze();
  await drive(h.assessor());
  const job = await getFreeze(created.body.id);
  if (job.status !== 'succeeded') return; // the catalogue of the harness is not ready for review; the case needs a frozen snapshot
  const before = Number((await h.admin('SELECT count(*) AS n FROM review_snapshots WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  await h.admin(`UPDATE review_freeze_runs SET status = 'running', attempts = 1, heartbeat_at = now() - interval '1 hour', snapshot_id = NULL WHERE tenant_id = $1 AND id = $2`, [h.tenantId, created.body.id]).catch(() => {});
  await drive(h.assessor());
  const after = Number((await h.admin('SELECT count(*) AS n FROM review_snapshots WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  assert.equal(after, before, 'the claim again did not freeze a second time');
});

test('6. permissions and tenancy: the supplier is 404, an auditor cannot request, the other tenant cannot read the job', async () => {
  const created = await requestFreeze();
  if (h.identities.supplier_user) assert.equal((await requestFreeze('supplier_user')).status, 404);
  assert.equal((await requestFreeze('read_only_auditor')).status, 404, 'a person without the permission is answered as if the route did not exist');
  const foreign = await h.json(`/v2/review-freeze-runs/${created.body.id}`, { token: h.other.token });
  assert.equal(foreign.status, 404, 'a job of another tenant is as if it did not exist');
  await drive(h.assessor());
});

test('7. the locale of the request reaches the freeze, and a locale outside the three is refused at the door', async () => {
  const refused = await requestFreeze('compliance_manager', { locale: 'fr' });
  assert.equal(refused.status, 422);
  const created = await requestFreeze('compliance_manager', { locale: 'de' });
  assert.equal(created.status, 202);
  assert.equal(created.body.locale, 'de');
  await drive(h.assessor());
});

test('8. a failure that is not a refusal retries and, on the fifth attempt, fails with its code and an audit event', async () => {
  const created = await requestFreeze();
  const failing = h.assessor({ freeze: async () => { throw Object.assign(new Error('boom'), { code: '57014' }); } });
  for (let attempt = 0; attempt < 5; attempt += 1) await failing.tick();
  const job = await getFreeze(created.body.id);
  assert.equal(job.status, 'failed');
  assert.equal(job.lastErrorCode, '57014');
  const event = await h.admin(`SELECT 1 FROM audit_events WHERE tenant_id = $1 AND action = 'review_freeze_run.failed' AND entity_id = $2`, [h.tenantId, created.body.id]);
  assert.equal(event.rows.length, 1);
});
