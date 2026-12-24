import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_ATTEMPTS, bindRunToPool, createAssessor, describeError, errorCodeOf, healthSnapshot, isRefusal, loadAssessorConfig, runAssessorLoop, runBinding,
} from '../src/assessor.mjs';

// A database in memory that understands exactly the statements the assessor issues, with real transactions (a rollback restores
// the tables), the unique index of migration 099 and the claim function. It proves the loop; the SQL itself is proved by the
// integration tests, which are written but not yet run.
const TENANT = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const RUN = '33333333-3333-4333-8333-333333333333';

function createFakeDatabase({ packagings = 60, ruleIds = ['R1', 'R2', 'R3'], kind = 'full', scope = {} } = {}) {
  const data = {
    run: { id: RUN, tenant_id: TENANT, requested_by: ACTOR, kind, scope, basis_at: new Date('2027-01-10T00:00:00Z'), status: 'queued', attempts: 0, cancel_requested: false, total_pairs: null, done_pairs: 0, outcome_counts: {}, last_error_code: null, heartbeat_stale: false },
    chunks: [],
    assessments: [],
    audit: [],
    freeze: { id: RUN, tenant_id: TENANT, requested_by: ACTOR, status: 'idle', attempts: 0, request: { locale: 'en' }, snapshot_id: null, refusal_code: null, refusal_details: null, last_error_code: null },
    packagingIds: Array.from({ length: packagings }, (_, index) => `PK-${String(index + 1).padStart(3, '0')}`),
  };
  const log = { bindings: [], transactions: 0, statements: [] };
  const hooks = { beforeChunk: [] };
  let snapshot = null;
  let binding = null;
  let chunkCalls = 0;
  const rows = (list) => ({ rows: list, rowCount: list.length });
  const runOf = (table) => (table === 'review_freeze_runs' ? data.freeze : data.run);
  const same = (params, run) => params[0] === run.id && params[1] === run.attempts;

  async function query(sql, params = []) {
    const text = String(sql).replace(/\s+/gu, ' ').trim();
    log.statements.push(text);
    if (text === 'BEGIN') { snapshot = structuredClone(data); log.transactions += 1; binding = null; return rows([]); }
    if (text === 'COMMIT') { snapshot = null; return rows([]); }
    if (text === 'ROLLBACK') { if (snapshot) for (const key of Object.keys(data)) data[key] = snapshot[key]; snapshot = null; return rows([]); }
    if (text.startsWith("SELECT set_config('openppwr.tenant_id'")) return rows([]);
    if (text.startsWith("SELECT set_config('openppwr.assessor_run'")) { binding = params[0]; log.bindings.push(params[0]); return rows([]); }
    let match = /^SELECT status, attempts(, \(cancel_requested OR verification_error_code IS NOT NULL\) AS cancel_requested)? FROM (assessment_runs|review_freeze_runs) WHERE id = \$1$/u.exec(text);
    if (match) { const run = runOf(match[2]); return rows([{ status: run.status, attempts: run.attempts, ...(match[1] ? { cancel_requested: run.cancel_requested } : {}) }]); }
    if (text === 'SELECT kind, scope, basis_at, requested_at::text AS requested_at FROM assessment_runs WHERE id = $1') return rows([{ kind: data.run.kind, scope: data.run.scope, basis_at: data.run.basis_at, requested_at: data.run.basis_at }]);
    if (text.startsWith('SELECT count(*)::int AS total FROM assessment_run_chunks')) return rows([{ total: data.chunks.length }]);
    if (text.startsWith('SELECT id FROM packaging')) {
      const wanted = text.includes('id = ANY(') ? params[0] : null;
      return rows(data.packagingIds.filter((id) => !wanted || wanted.includes(id)).map((id) => ({ id })));
    }
    if (text.startsWith('SELECT plan_openppwr_run_chunks')) {
      for (const item of JSON.parse(params[1])) data.chunks.push({ seq: item.seq, subject_keys: item.keys, status: 'pending', attempts: 0 });
      return rows([]);
    }
    if (text.startsWith('UPDATE assessment_runs SET total_pairs')) {
      if (!same(params, data.run) || data.run.status !== 'running') return rows([]);
      data.run.total_pairs = params[2];
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith("SELECT seq, subject_keys FROM assessment_run_chunks WHERE run_id = $1 AND status = 'pending'")) {
      const next = data.chunks.filter((chunk) => chunk.status === 'pending').sort((a, b) => a.seq - b.seq)[0];
      return rows(next ? [{ seq: next.seq, subject_keys: next.subject_keys }] : []);
    }
    if (text.startsWith('SELECT seq, pairs, counts FROM assessment_run_chunks WHERE run_id = $1 AND seq = $2')) {
      const chunk = data.chunks.find((item) => item.seq === params[1] && item.status === 'pending');
      return rows(chunk ? [{ seq: chunk.seq, pairs: chunk.pairs ?? 0, counts: chunk.counts ?? {} }] : []);
    }
    if (text.startsWith("UPDATE assessment_run_chunks SET status = 'done'")) {
      const chunk = data.chunks.find((item) => item.seq === params[1] && item.status === 'pending');
      if (!chunk) return rows([]);
      chunk.status = 'done'; chunk.attempts += 1; chunk.pairs = params[2]; chunk.counts = JSON.parse(params[3]);
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE assessment_runs SET done_pairs = done_pairs + $3::int')) {
      if (!same(params, data.run) || data.run.status !== 'running') return rows([]);
      data.run.done_pairs += params[2];
      data.run.outcome_counts = Object.fromEntries([...new Set([...Object.keys(data.run.outcome_counts), ...Object.keys(JSON.parse(params[3]))])]
        .map((key) => [key, (data.run.outcome_counts[key] ?? 0) + (JSON.parse(params[3])[key] ?? 0)]));
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('SELECT kind, total_pairs, done_pairs, outcome_counts, scope, basis_at, requested_by FROM assessment_runs')) return rows([{ kind: data.run.kind, total_pairs: data.run.total_pairs, done_pairs: data.run.done_pairs, outcome_counts: data.run.outcome_counts, scope: {}, basis_at: new Date(), requested_by: 'actor' }]);
    if (text.includes('append_openppwr_audit_event')) {
      if (!binding) throw Object.assign(new Error('an audit event requires an actor credential'), { code: '42501' });
      data.audit.push({ action: params[1], entityId: params[3], payload: JSON.parse(params[4]), binding });
      return rows([{ event_id: 'e', event_hash: 'h', previous_hash: 'p' }]);
    }
    if (text.startsWith("UPDATE assessment_runs SET status = 'verifying'")) {
      if (!same(params, data.run) || data.run.status !== 'running') return rows([]);
      data.run.status = 'verifying';
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE assessment_runs SET status = $3, finished_at = now()')) {
      if (!same(params, data.run) || data.run.status !== 'running') return rows([]);
      data.run.status = params[2];
      return { rows: [], rowCount: 1 };
    }
    match = /^UPDATE (assessment_runs|review_freeze_runs) SET status = \$3, last_error_code = coalesce\(\$4, last_error_code\)/u.exec(text);
    if (match) {
      const run = runOf(match[1]);
      if (!same(params, run) || run.status !== 'running') return rows([]);
      run.status = params[2];
      run.last_error_code = params[3] ?? run.last_error_code;
      if (params[4]) run.attempts = Math.max(run.attempts - 1, 0);
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE assessment_runs SET heartbeat_at = now()')) return { rows: [], rowCount: same(params, data.run) && data.run.status === 'running' ? 1 : 0 };
    if (text.startsWith("SELECT entity_id FROM audit_events WHERE action = 'review_snapshot.frozen'")) {
      const found = data.audit.find((event) => event.action === 'review_snapshot.frozen' && event.payload.runId === params[0]);
      return rows(found ? [{ entity_id: found.entityId }] : []);
    }
    if (text.startsWith("SELECT 1 FROM assessment_runs WHERE status IN ('queued', 'running')")) return rows(['queued', 'running'].includes(data.run.status) ? [{ '?column?': 1 }] : []);
    if (text.startsWith('SELECT request FROM review_freeze_runs')) return rows([{ request: data.freeze.request }]);
    if (text.startsWith('UPDATE review_freeze_runs SET status = $3, snapshot_id = $4')) {
      if (!same(params, data.freeze) || data.freeze.status !== 'running') return rows([]);
      Object.assign(data.freeze, { status: params[2], snapshot_id: params[3], refusal_code: params[4], refusal_details: params[5] ? JSON.parse(params[5]) : null });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`the fake database does not know: ${text.slice(0, 120)}`);
  }

  const pool = {
    async connect() { return { query, release() {}, openppwrActorCredential: undefined }; },
    async query(sql, params) {
      const text = String(sql);
      if (text.includes('claim_openppwr_assessment_run')) {
        const run = data.run;
        if (!(run.status === 'queued' || (run.status === 'running' && run.heartbeat_stale))) return rows([]);
        if (run.attempts >= MAX_ATTEMPTS) { run.status = 'failed'; run.last_error_code = run.last_error_code ?? 'RUN_ATTEMPTS_EXHAUSTED'; return rows([]); }
        run.status = 'running'; run.attempts += 1; run.heartbeat_stale = false;
        return rows([{ tenant_id: TENANT, run_id: run.id, requested_by: ACTOR, kind: run.kind, attempts: run.attempts }]);
      }
      if (text.includes('claim_openppwr_review_freeze_run')) {
        const job = data.freeze;
        if (job.status !== 'queued') return rows([]);
        job.status = 'running'; job.attempts += 1;
        return rows([{ tenant_id: TENANT, run_id: job.id, requested_by: ACTOR, request: job.request, attempts: job.attempts }]);
      }
      throw new Error('unexpected pool query');
    },
  };

  // The chunk evaluation that stands in for the assessment service: one assessment per pair, the unique index of migration 099.
  const evaluateChunk = async (client, identity, options) => {
    chunkCalls += 1;
    for (const hook of hooks.beforeChunk) await hook(chunkCalls, data);
    for (const packagingId of options.packagingIds) {
      for (const ruleId of ruleIds) {
        if (options.ruleIds && !options.ruleIds.has(ruleId)) continue;
        const runId = binding.split(':')[1];
        if (data.assessments.some((row) => row.runId === runId && row.packagingId === packagingId && row.ruleId === ruleId)) {
          throw Object.assign(new Error('duplicate'), { code: '23505', constraint: 'assessments_one_per_run_pair' });
        }
        data.assessments.push({ runId, packagingId, ruleId, binding });
        await options.onOutcome({ packagingId, ruleId, outcome: 'PASS' });
      }
    }
  };
  const loadRules = async () => ruleIds.map((id) => ({ id, version: '1.0.0' }));
  return { data, pool, log, hooks, evaluateChunk, loadRules, calls: () => chunkCalls };
}

const silent = [];
const logger = (level, event, fields) => silent.push({ level, event, ...fields });

function assessorOver(database, options = {}) {
  return createAssessor({ pool: database.pool, log: logger, evaluateChunk: database.evaluateChunk, loadRules: database.loadRules, supersedeGaps: async () => {}, heartbeatMs: 1e9, ...options });
}

test('a run of 60 packagings and 3 rules is written in chunks of 25, 25 and 10, each in the binding of its job, and is handed to the verifier without an audit event', async () => {
  const database = createFakeDatabase();
  const result = await assessorOver(database).tick();
  assert.deepEqual(result, { kind: 'assessment', runId: RUN, result: 'succeeded' });
  assert.deepEqual(database.data.chunks.map((chunk) => chunk.subject_keys.length), [25, 25, 10]);
  assert.equal(database.data.run.status, 'verifying');
  assert.equal(database.data.run.total_pairs, 180);
  assert.equal(database.data.run.done_pairs, 180);
  assert.deepEqual(database.data.run.outcome_counts, { skipped: 0, PASS: 180 });
  assert.equal(database.data.assessments.length, 180);
  assert.ok(database.log.bindings.length > 0 && database.log.bindings.every((value) => value === runBinding('assessment', RUN)));
  assert.deepEqual(database.data.audit.map((event) => event.action), [], 'the assessor writes no completion event; the verifier does');
});

test('a job with nothing queued is not worked and reports nothing', async () => {
  const database = createFakeDatabase();
  database.data.run.status = 'succeeded';
  assert.equal(await assessorOver(database).tick(), null);
});

test('every transaction carries the binding right after BEGIN, once, and a statement outside a transaction does not (negative control)', async () => {
  const seen = [];
  const client = { async query(sql, params) { seen.push([String(sql), params]); return { rows: [] }; }, release() {}, marker: 7 };
  const bound = bindRunToPool({ connect: async () => client }, 'assessment:abc');
  const wrapped = await bound.connect();
  assert.equal(wrapped.marker, 7);
  await wrapped.query('SELECT 1');
  assert.equal(seen.length, 1, 'no binding outside a transaction');
  await wrapped.query('BEGIN');
  assert.deepEqual(seen.slice(1).map(([sql]) => sql.includes('openppwr.assessor_run') || sql === 'BEGIN'), [true, true]);
  assert.deepEqual(seen[2][1], ['assessment:abc']);
  wrapped.openppwrActorCredential = 'x';
  assert.equal(client.openppwrActorCredential, 'x', 'what the transaction helper stores on the connection reaches the connection');
});

test('a crash after the third chunk: the job goes back to the queue with its code, resumes at the fourth chunk, and no pair is written twice', async () => {
  const database = createFakeDatabase({ packagings: 130 }); // 6 chunks
  database.hooks.beforeChunk.push((call) => { if (call === 4) throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }); });
  const assessor = assessorOver(database);
  assert.equal((await assessor.tick()).result, 'failed');
  assert.equal(database.data.run.status, 'queued');
  assert.equal(database.data.run.last_error_code, 'ECONNRESET');
  assert.deepEqual(database.data.chunks.map((chunk) => chunk.status), ['done', 'done', 'done', 'pending', 'pending', 'pending']);
  assert.equal(database.data.assessments.length, 3 * 25 * 3);
  assert.equal((await assessor.tick()).result, 'succeeded');
  assert.equal(database.data.run.attempts, 2);
  assert.equal(database.data.assessments.length, 130 * 3, 'the number of assessments is the number of pairs');
  const keys = database.data.assessments.map((row) => `${row.packagingId}/${row.ruleId}`);
  assert.equal(new Set(keys).size, keys.length, 'no duplicates');
  assert.equal(database.data.run.done_pairs, 390);
});

test('a process killed in the middle of a chunk (no release, no heartbeat): the job is claimed again, the chunk of the dead process left nothing, the run completes', async () => {
  const database = createFakeDatabase({ packagings: 60 });
  let killed = false;
  database.hooks.beforeChunk.push(async (call, data) => {
    if (call === 2 && !killed) {
      killed = true;
      // The process dies: its transaction is gone (the fake rolls back at the next BEGIN of another connection), the job stays running.
      throw Object.assign(new Error('killed'), { code: 'KILLED' });
    }
  });
  const assessor = assessorOver(database, {});
  await assessor.tick();
  database.data.run.status = 'running';
  database.data.run.heartbeat_stale = true;
  assert.equal((await assessor.tick()).result, 'succeeded');
  assert.equal(database.data.assessments.length, 180);
  assert.equal(new Set(database.data.assessments.map((row) => `${row.packagingId}/${row.ruleId}`)).size, 180);
});

test('a chunk repeated by a second owner cannot write a pair twice: the unique index refuses and the chunk is rolled back (negative control: without the index it would)', async () => {
  const database = createFakeDatabase({ packagings: 25 });
  database.data.assessments.push({ runId: RUN, packagingId: 'PK-001', ruleId: 'R1', binding: 'earlier' });
  const result = await assessorOver(database).tick();
  assert.equal(result.result, 'failed');
  assert.equal(database.data.run.last_error_code, '23505');
  assert.equal(database.data.assessments.length, 1, 'the whole chunk was rolled back');
  assert.equal(database.data.chunks[0].status, 'pending');
});

test('cancellation is honoured after the chunk in progress; what was written stays', async () => {
  const database = createFakeDatabase({ packagings: 130 });
  database.hooks.beforeChunk.push((call, data) => { if (call === 2) data.run.cancel_requested = true; });
  const result = await assessorOver(database).tick();
  assert.equal(result.result, 'cancelled');
  assert.equal(database.data.run.status, 'verifying', 'a cancelled run is verified too, then the verifier ends it');
  assert.equal(database.data.chunks.filter((chunk) => chunk.status === 'done').length, 2);
  assert.equal(database.data.assessments.length, 2 * 25 * 3);
  assert.deepEqual(database.data.audit.map((event) => event.action), []);
});

test('a cancellation requested before the first chunk writes nothing', async () => {
  const database = createFakeDatabase({ packagings: 30 });
  database.data.run.cancel_requested = true;
  const result = await assessorOver(database).tick();
  assert.equal(result.result, 'cancelled');
  assert.equal(database.data.assessments.length, 0);
});

test('a process that lost its job rolls its chunk back and writes no further (the job is another process now)', async () => {
  const database = createFakeDatabase({ packagings: 75 });
  database.hooks.beforeChunk.push((call, data) => { if (call === 2) { data.run.attempts += 1; } });
  const result = await assessorOver(database).tick();
  assert.equal(result.result, 'lost');
  assert.equal(database.data.chunks.filter((chunk) => chunk.status === 'done').length, 1, 'the second chunk was not marked');
  assert.equal(database.data.assessments.length, 25 * 3, 'only the first chunk is written');
  assert.equal(database.data.run.status, 'running', 'the new owner decides what happens to the job');
});

test('five failed attempts fail the job, with the code of the failure and an audit event', async () => {
  const database = createFakeDatabase({ packagings: 25 });
  database.hooks.beforeChunk.push(() => { throw Object.assign(new Error('boom'), { code: '40001' }); });
  const assessor = assessorOver(database);
  const results = [];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) results.push((await assessor.tick()).result);
  assert.deepEqual(results, Array(MAX_ATTEMPTS).fill('failed'));
  assert.equal(database.data.run.status, 'failed');
  assert.equal(database.data.run.last_error_code, '40001');
  assert.deepEqual(database.data.audit.map((event) => event.action), ['assessment_run.failed']);
  assert.equal(await assessor.tick(), null, 'a failed job is not claimed again');
});

test('a scope restricts the packagings and the rules, and the plan counts only those', async () => {
  const database = createFakeDatabase({ packagings: 60, kind: 'selection', scope: { packagingIds: ['PK-003', 'PK-001'], ruleIds: ['R2'] } });
  await assessorOver(database).tick();
  assert.deepEqual(database.data.chunks.map((chunk) => chunk.subject_keys), [['PK-001', 'PK-003']]);
  assert.equal(database.data.run.total_pairs, 2);
  assert.deepEqual(database.data.assessments.map((row) => `${row.packagingId}/${row.ruleId}`), ['PK-001/R2', 'PK-003/R2']);
});

test('a run with no rule in force is refused and fails with its own code, without a chunk', async () => {
  const database = createFakeDatabase({ ruleIds: [] });
  await assessorOver(database).tick();
  assert.equal(database.data.run.status, 'failed');
  assert.equal(database.data.run.last_error_code, 'NO_RULES_IN_FORCE');
  assert.equal(database.data.chunks.length, 0);
  assert.equal(database.data.run.total_pairs ?? 0, 0);
});

test('a graceful stop gives the attempt back and leaves the job queued, without a failure code', async () => {
  const database = createFakeDatabase({ packagings: 75 });
  const controller = new AbortController();
  database.hooks.beforeChunk.push((call) => { if (call === 1) controller.abort(); });
  const assessor = assessorOver(database);
  const result = await assessor.tick({ signal: controller.signal });
  assert.equal(result.result, 'released');
  assert.equal(database.data.run.status, 'queued');
  assert.equal(database.data.run.attempts, 0);
  assert.equal(database.data.run.last_error_code, null);
  assert.equal(database.data.chunks.filter((chunk) => chunk.status === 'done').length, 1, 'the chunk in progress was finished');
});

// ---- review freezes --------------------------------------------------------------------------------------

// The review freezes are executed by the verifier (apps/api/src/verifier.mjs); they are proved by review-freeze-runs.integration.test.mjs.

test('error codes: a SQLSTATE and an upper case name are kept, a free message is not; a log line has no message', () => {
  assert.equal(errorCodeOf({ code: '23505' }), '23505');
  assert.equal(errorCodeOf({ code: 'READY_FOR_REVIEW_STALE' }), 'READY_FOR_REVIEW_STALE');
  assert.equal(errorCodeOf({ code: 'duplicate key value violates unique constraint "x"' }), 'ASSESSOR_ERROR');
  assert.equal(errorCodeOf(new Error('secret value 42')), 'ASSESSOR_ERROR');
  const described = describeError(Object.assign(new Error('Key (packaging_id)=(P-SECRET) already exists.'), { code: '23505', constraint: 'assessments_one_per_run_pair' }));
  assert.equal(JSON.stringify(described).includes('SECRET'), false);
  assert.equal(described.code, '23505');
  assert.equal(described.constraint, 'assessments_one_per_run_pair');
});

test('isRefusal: a deliberate 4xx is a refusal, a rate limit and a driver error are not', () => {
  assert.equal(isRefusal({ code: 'READY_FOR_REVIEW_STALE', status: 409 }), true);
  assert.equal(isRefusal({ code: 'LOCALE_NOT_AVAILABLE', status: 409 }), true);
  assert.equal(isRefusal({ code: 'REVIEW_WORK_BUSY', status: 429 }), false);
  assert.equal(isRefusal({ code: '57014' }), false);
  assert.equal(isRefusal({ code: 'X', status: 500 }), false);
});

test('the loop backs off after a failed job, idles when there is nothing, and stops on the signal', async () => {
  const controller = new AbortController();
  const sleeps = [];
  const script = [{ result: 'failed' }, null, { result: 'succeeded' }];
  let purged = 0;
  const assessor = { async tick() { const next = script.shift(); if (script.length === 0) controller.abort(); return next ?? null; }, async purge() { purged += 1; return 0; } };
  await runAssessorLoop({ assessor, signal: controller.signal, pollIntervalMs: 11, errorBackoffMs: 77, purgeEveryMs: 1e9, sleep: async (ms) => { sleeps.push(ms); } });
  assert.deepEqual(sleeps, [77, 11]);
  assert.equal(purged, 1, 'the sweep of old chunks ran once on the first idle pass');
});

test('a loop that throws is not a dead loop: the error is logged and the next pass happens', async () => {
  const controller = new AbortController();
  const logged = [];
  let calls = 0;
  const assessor = { async tick() { calls += 1; if (calls === 1) throw Object.assign(new Error('x'), { code: '08006' }); controller.abort(); return null; }, async purge() { return 0; } };
  await runAssessorLoop({ assessor, signal: controller.signal, errorBackoffMs: 1, log: (...args) => logged.push(args), sleep: async () => {} });
  assert.equal(calls, 2);
  assert.equal(logged[0][1], 'assessor.loop.error');
});

test('configuration: the database URL is required, the numbers are bounded, health listens on loopback by default', () => {
  assert.throws(() => loadAssessorConfig({}), /OPENPPWR_ASSESSOR_DATABASE_URL is required/u);
  const config = loadAssessorConfig({ OPENPPWR_ASSESSOR_DATABASE_URL: 'postgres://x' });
  assert.equal(config.healthHost, '127.0.0.1');
  assert.equal(config.staleSeconds, 300);
  assert.throws(() => loadAssessorConfig({ OPENPPWR_ASSESSOR_DATABASE_URL: 'postgres://x', OPENPPWR_ASSESSOR_STALE_SECONDS: '5' }), /STALE_SECONDS/u);
});

test('health: ready while it polls or while it works on a long job; unready when it neither polls nor works', () => {
  const state = { startedAt: 0, lastPollAt: 1000, lastJobAt: null, completed: 0, failed: 0, lastErrorCode: null, current: null };
  assert.equal(healthSnapshot(state, { staleMs: 5000, now: 3000 }).ready, true);
  assert.equal(healthSnapshot(state, { staleMs: 5000, now: 60_000 }).ready, false);
  assert.equal(healthSnapshot({ ...state, current: { kind: 'assessment', runId: 'r', since: 1000 } }, { staleMs: 5000, now: 60_000 }).ready, true);
});
