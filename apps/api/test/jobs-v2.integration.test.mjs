// `GET /v2/scan-jobs` (pages with a cursor) and `POST /v2/review-freeze-runs/:id/cancel` (migration 111) against a real database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/jobs-v2.integration.test.mjs
//
// Covered, each with its negative control: the whole queue is read in pages without a gap or a repeat; the filter of the jobs that stopped;
// the page limit and a cursor that is not this list's; the permission (the supplier role and a role without it); the other tenant sees none of
// the jobs and cannot cancel a freeze of this one; a queued freeze is cancelled, a running or finished one is refused with 409, the assessor
// never picks a cancelled job up, a new freeze can be asked for afterwards; the request-serving role cannot use its right to change anything
// but that one step.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { withTenantTransaction } from '@openppwr/database';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { ROUTE_CONTRACT } from '../src/jobs-v2-routes.mjs';
import { drive, startRunHarness } from './assessment-runs-harness.mjs';

let h;
const jobIds = [];
const stoppedIds = [];
before(async () => {
  h = await startRunHarness('api-jobs-v2');
  // Five evidence files with a scan job each, created in pairs that share one instant with microseconds (the boundary a page cut through a millisecond-truncated cursor would lose rows at); 3 of them are dead
  // (stopped for a person).
  for (let index = 0; index < 5; index += 1) {
    const evidenceId = randomUUID();
    const jobId = randomUUID();
    await h.admin(
      `INSERT INTO evidence_files (tenant_id,id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,uploaded_by)
       VALUES ($1,$2,'SUP-1','declaration','a.pdf','a.pdf','application/pdf','application/pdf',10,$3,$4,'pending',$5)`,
      [h.tenantId, evidenceId, 'a'.repeat(64), `jobs-v2/${evidenceId}`, h.actorId]);
    const status = [1, 3, 4].includes(index) ? 'dead' : 'pending';
    await h.admin(
      `INSERT INTO scan_jobs (tenant_id,id,evidence_id,status,terminal_reason,created_at,updated_at)
       VALUES ($1,$2,$3,$4::text, CASE WHEN $4::text = 'dead' THEN 'content_attempts_exhausted' END, timestamptz '2026-01-01 00:00:00.123456+00' + ($5::int * interval '10 seconds'), now())`,
      [h.tenantId, jobId, evidenceId, status, Math.floor(index / 2)]);
  }
  jobIds.push(...(await h.admin('SELECT id FROM scan_jobs WHERE tenant_id = $1 ORDER BY created_at, id', [h.tenantId])).rows.map((row) => row.id));
  stoppedIds.push(...(await h.admin("SELECT id FROM scan_jobs WHERE tenant_id = $1 AND status = 'dead' ORDER BY created_at, id", [h.tenantId])).rows.map((row) => row.id));
});
after(async () => { await h?.stop(); });

const entry = (method, path) => ROUTE_CONTRACT.find((candidate) => candidate.method === method && candidate.path === path);
const list = (query = '', options = {}) => h.json(`/v2/scan-jobs${query}`, options);
const pagesOf = async (query, size) => {
  const seen = [];
  let cursor = null;
  for (let guard = 0; guard < 20; guard += 1) {
    const page = await list(`?limit=${size}${query}${cursor ? `&cursor=${cursor}` : ''}`, { as: 'tenant_admin' });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.ok(page.body.items.length <= size);
    seen.push(...page.body.items.map((item) => item.jobId));
    cursor = page.body.nextCursor;
    if (cursor === null) return seen;
  }
  throw new Error('the pages did not end');
};

test('scan jobs: the queue is read in pages, oldest first, without a gap or a repeat; the page matches its contract', async () => {
  const first = await list('?limit=2', { as: 'tenant_admin' });
  assert.equal(first.status, 200);
  await assertMatchesContract(entry('get', '/v2/scan-jobs'), first);
  assert.equal(first.body.items.length, 2);
  assert.ok(first.body.nextCursor, 'there is a next page');
  assert.deepEqual(await pagesOf('', 2), jobIds, 'two at a time gives all five in the order of creation');
  assert.deepEqual(await pagesOf('', 1), jobIds);
  // Negative control: the whole queue in one page has no cursor, and a page of one is not the whole queue.
  const whole = await list('?limit=100', { as: 'tenant_admin' });
  assert.equal(whole.body.nextCursor, null);
  assert.equal(whole.body.items.length, 5);
  assert.notEqual(first.body.items.length, whole.body.items.length);
});

test('scan jobs: requiresAttention lists only the jobs that stopped, in pages', async () => {
  const stopped = await pagesOf('&requiresAttention=true', 2);
  assert.deepEqual(stopped, stoppedIds);
  assert.equal(stoppedIds.length, 3);
  const all = await list('?limit=100&requiresAttention=false', { as: 'tenant_admin' });
  assert.equal(all.body.items.length, 5);
  assert.ok(all.body.items.filter((item) => item.requiresAttention).length === 3);
  assert.equal((await list('?requiresAttention=maybe', { as: 'tenant_admin' })).status, 400);
});

test('scan jobs: a limit outside the range and a cursor that is not this list\'s are 400', async () => {
  for (const query of ['?limit=0', '?limit=abc', '?limit=100000', '?cursor=%21%21']) {
    assert.equal((await list(query, { as: 'tenant_admin' })).status, 400, query);
  }
  // A cursor made by another list (the assessment runs name their position by another key) is no position here.
  const foreign = Buffer.from(JSON.stringify({ i: randomUUID() }), 'utf8').toString('base64url');
  assert.equal((await list(`?cursor=${foreign}`, { as: 'tenant_admin' })).status, 400);
  const first = await list('?limit=1', { as: 'tenant_admin' });
  assert.equal((await list(`?cursor=${first.body.nextCursor}`, { as: 'tenant_admin' })).status, 200, 'its own cursor is read');
});

test('scan jobs: permission and tenancy: the supplier is 404, a role without scan:requeue is refused, no credential is 401, the other tenant sees none', async () => {
  const supplier = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'Supplier one' } });
  assert.equal(supplier.status, 201);
  assert.equal((await list('', { token: supplier.body.credential })).status, 404);
  const refused = await list('', { as: 'compliance_manager' });
  assert.ok([403, 404].includes(refused.status), `a role without the permission: ${refused.status}`);
  assert.equal((await h.raw('/v2/scan-jobs', { token: 'nope' })).status, 401);
  const foreign = await list('?limit=100', { token: h.other.token });
  assert.equal(foreign.status, 200);
  assert.equal(foreign.body.items.length, 0, 'the other tenant has no job of this tenant in its queue');
  assert.equal(foreign.body.nextCursor, null);
});

const requestFreeze = (as = 'compliance_manager') => h.json('/v2/review-freeze-runs', { method: 'POST', as, body: {} });
const cancel = (id, options = {}) => h.json(`/v2/review-freeze-runs/${id}/cancel`, { method: 'POST', as: 'compliance_manager', ...options });

test('cancel: a queued freeze is cancelled and the assessor never picks it up; a new freeze can then be asked for', async () => {
  const created = await requestFreeze();
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const cancelled = await cancel(created.body.id);
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  await assertMatchesContract(entry('post', '/v2/review-freeze-runs/:id/cancel'), cancelled);
  assert.equal(cancelled.body.status, 'cancelled');
  assert.ok(cancelled.body.finishedAt, 'it has an end');
  assert.equal(cancelled.body.snapshotId, null);
  const read = await h.json(`/v2/review-freeze-runs/${created.body.id}`);
  assert.equal(read.body.status, 'cancelled');
  assert.deepEqual(await drive(h.assessor()), [], 'the assessor has nothing to claim');
  assert.equal((await h.json(`/v2/review-freeze-runs/${created.body.id}`)).body.status, 'cancelled', 'still cancelled after the assessor ran');
  const event = await h.admin(`SELECT actor_id, payload FROM audit_events WHERE tenant_id = $1 AND action = 'review_freeze_run.cancelled' AND entity_id = $2`, [h.tenantId, created.body.id]);
  assert.equal(event.rows.length, 1, 'one audit event');
  assert.equal(event.rows[0].actor_id, h.actorId);
  // The job left the "one active job" slot: a second request is accepted.
  const again = await requestFreeze();
  assert.equal(again.status, 202, 'a new freeze is accepted after the cancellation');
  assert.equal((await cancel(again.body.id)).status, 200);
});

test('cancel: a cancelled, a running and an unknown job are not cancellable (negative controls)', async () => {
  const created = await requestFreeze();
  assert.equal((await cancel(created.body.id)).status, 200);
  const twice = await cancel(created.body.id);
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error?.code ?? twice.body.code, 'REVIEW_FREEZE_RUN_NOT_CANCELLABLE');
  const running = await requestFreeze();
  await h.admin(`UPDATE review_freeze_runs SET status = 'running', attempts = 1, started_at = now(), heartbeat_at = now() WHERE tenant_id = $1 AND id = $2`, [h.tenantId, running.body.id]);
  assert.equal((await cancel(running.body.id)).status, 409, 'a running freeze ends by itself');
  assert.equal((await h.json(`/v2/review-freeze-runs/${running.body.id}`)).body.status, 'running', 'and was not touched');
  await h.admin(`UPDATE review_freeze_runs SET status = 'failed', finished_at = now() WHERE tenant_id = $1 AND id = $2`, [h.tenantId, running.body.id]);
  assert.equal((await cancel(running.body.id)).status, 409, 'a finished one is final');
  assert.equal((await cancel(randomUUID())).status, 404);
  assert.equal((await cancel('not-a-uuid')).status, 404, 'an identifier that is none is as unknown as one that does not exist');
});

test('cancel: permission and tenancy: the supplier is 404, an auditor is refused, the other tenant cannot cancel it', async () => {
  const created = await requestFreeze();
  assert.equal((await cancel(created.body.id, { as: 'read_only_auditor' })).status === 200, false, 'an auditor cannot cancel');
  assert.ok([403, 404].includes((await cancel(created.body.id, { as: 'read_only_auditor' })).status));
  const supplier = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'Supplier cancel' } });
  assert.equal((await cancel(created.body.id, { token: supplier.body.credential })).status, 404);
  assert.equal((await cancel(created.body.id, { token: h.other.token })).status, 404, 'a freeze of another tenant is as if it did not exist');
  assert.equal((await h.json(`/v2/review-freeze-runs/${created.body.id}`)).body.status, 'queued', 'none of it changed the job');
  assert.equal((await cancel(created.body.id)).status, 200);
});

test('cancel: the request-serving role can take only that one step (guard of migration 111)', async () => {
  const created = await requestFreeze();
  const context = { tenantId: h.tenantId, actorId: h.actorId };
  const attempt = (sql) => withTenantTransaction(h.pool, context, (client) => client.query(sql, [created.body.id]));
  await assert.rejects(() => attempt(`UPDATE review_freeze_runs SET status = 'running' WHERE id = $1`), /./u, 'running is the assessor\'s step');
  await assert.rejects(() => attempt(`UPDATE review_freeze_runs SET status = 'failed', finished_at = now() WHERE id = $1`), /./u);
  await assert.rejects(() => attempt(`UPDATE review_freeze_runs SET attempts = 3 WHERE id = $1`), /./u, 'no column outside the grant');
  await assert.rejects(() => attempt(`UPDATE review_freeze_runs SET status = 'cancelled' WHERE id = $1`), /./u, 'a cancellation without an end');
  assert.equal((await h.json(`/v2/review-freeze-runs/${created.body.id}`)).body.status, 'queued');
  // The step it may take works, and nothing may change a cancelled job afterwards.
  await attempt(`UPDATE review_freeze_runs SET status = 'cancelled', finished_at = now() WHERE id = $1`);
  await assert.rejects(() => attempt(`UPDATE review_freeze_runs SET status = 'queued', finished_at = NULL WHERE id = $1`), /./u, 'a cancelled job is final');
});
