// The assessor: the service that executes assessment runs and review freezes that the API only records.
//
//   node apps/api/src/assessor.mjs        started as its own service from the same image as the API
//
// Why a service of its own. A run over a large catalogue used to hold one request, one database connection and the memory of the
// API process for as long as it took. Now the API writes a job row (migrations 099 and 100) and answers 202; this process claims the
// job and works through it in chunks of at most 25 packagings, each chunk in its own short transaction. It is not the `worker`
// (which scans files): the evaluation lives in this directory, and the principal of the worker has no right to write assessments.
//
// What it can do and what it cannot:
//   * it connects as `openppwr_assessor`, which writes assessments, results, gaps, evidence requirements, review snapshots and the
//     state columns of the two job tables, reads what an assessment reads, and holds no credential of any person;
//   * it takes work across tenants through two SECURITY DEFINER claim functions and nothing else crosses a tenant: every
//     transaction below sets the tenant of the job, and row level security applies;
//   * its audit events are attributed to the person who requested the job, by the database, only while the job is running and
//     fresh (the `openppwr.assessor_run` setting that `bindRunToPool` puts on each transaction; see migration 100).
//
// The rules of the loop, each of them tested without a database in test/assessor.test.mjs:
//   * one job per tenant is queued or running (a unique index); a process works on one job at a time;
//   * a job that stops beating for 5 minutes is claimed again; the chunks marked done are not repeated, and a chunk repeated after a
//     crash cannot write a pair twice (unique index of migration 099);
//   * ownership is checked inside each chunk transaction and at its end: a process that lost its job rolls the chunk back;
//   * cancellation is honoured after the chunk in progress; what was written stays;
//   * a failed attempt puts the job back in the queue with its error code; the fifth failed attempt fails the job;
//   * a freeze is one transaction (the snapshot is atomic) and is refused while an assessment run of the tenant exists.

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { appendAudit, createPool, withTenantTransaction } from '@openppwr/database';
import { evaluateAssessmentChunk, loadRulesInForce } from './assessment-service.mjs';
import { persistProposalsForRun } from './assessment-verification.mjs';
import { chunkKeys, createIncrementalPairFilter, scopePackagingIds, scopeRuleIds, selectIncrementalSubjects } from './assessment-run-selection.mjs';
import { COMPUTED_KINDS, chunkKeyOf, splitChunkKeys } from './subject-sets.mjs';
import { computeRunPlan } from './run-plan.mjs';

export const MAX_ATTEMPTS = 5;
export const STALE_SECONDS = 300;
export const HEARTBEAT_MS = 30_000;
const OUTCOMES = Object.freeze(['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE']);

// ---------------------------------------------------------------------------------------------------
// Small pieces, exported for the tests

export const runBinding = (kind, runId) => `${kind}:${runId}`;

const ownershipLost = () => Object.assign(new Error('The job is no longer owned by this process.'), { code: 'RUN_OWNERSHIP_LOST' });

// The code kept on a failed job and written to the log. A database error carries its SQLSTATE in `code`; an error raised by this
// codebase carries an upper case name. Anything else is a bare "ASSESSOR_ERROR": the message of a driver error can quote data.
export function errorCodeOf(error) {
  const code = error?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{2,40}$/u.test(code)) return code;
  return 'ASSESSOR_ERROR';
}

// What a log line may say about an error: its code and the place the database reports, never the message or the detail.
export function describeError(error) {
  return { code: errorCodeOf(error), name: String(error?.name ?? 'Error').slice(0, 40), constraint: error?.constraint ?? null, routine: error?.routine ?? null };
}

// A pool whose connections carry the binding of the job on every transaction they open. The setting is transaction local
// (`set_config(..., true)`), so it cannot leak to the next user of a pooled connection, and it is set straight after `BEGIN`, before any
// statement of the operation can append an audit event.
export function bindRunToPool(pool, binding) {
  return {
    async connect() {
      const client = await pool.connect();
      return new Proxy(client, {
        get(target, property) {
          if (property === 'query') {
            return async (...args) => {
              const result = await target.query(...args);
              if (args[0] === 'BEGIN') await target.query("SELECT set_config('openppwr.assessor_run', $1, true)", [binding]);
              return result;
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
        set(target, property, value) { target[property] = value; return true; },
      });
    },
  };
}

const merge = (left, right) => {
  const merged = { ...left };
  for (const [key, value] of Object.entries(right)) merged[key] = (merged[key] ?? 0) + value;
  return merged;
};

// A refusal of the freeze is an answer, not a fault: the code names what is missing and the job ends `refused`.
export function isRefusal(error) {
  const status = Number(error?.status);
  return typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]*$/u.test(error.code) && status >= 400 && status < 500 && status !== 429;
}

// ---------------------------------------------------------------------------------------------------

export function createAssessor({
  pool,
  log = () => {},
  staleSeconds = STALE_SECONDS,
  heartbeatMs = HEARTBEAT_MS,
  chunkSize,
  verifySnapshots = true,
  // Seams for the tests that weaken the selection on purpose (`sql`, `independent`) to show that the comparison with a full run notices; the product passes none.
  selection = {},
  // The two calls into the assessment service, injectable so the loop can be driven without the assessment inputs.
  evaluateChunk = evaluateAssessmentChunk,
  loadRules = loadRulesInForce,
} = {}) {
  if (!pool) throw new TypeError('The assessor needs a database pool on the assessor principal.');
  const state = { startedAt: Date.now(), lastPollAt: null, lastJobAt: null, completed: 0, failed: 0, lastErrorCode: null, current: null };

  const inTransaction = (ctx, operation, options) => withTenantTransaction(bindRunToPool(pool, ctx.binding), { tenantId: ctx.tenantId, actorId: ctx.actorId }, operation, options);
  const table = (ctx) => (ctx.kind === 'freeze' ? 'review_freeze_runs' : 'assessment_runs');

  async function assertOwned(client, ctx) {
    const row = (await client.query(`SELECT status, attempts${ctx.kind === 'freeze' ? '' : ', (cancel_requested OR verification_error_code IS NOT NULL) AS cancel_requested'} FROM ${table(ctx)} WHERE id = $1`, [ctx.runId])).rows[0];
    if (!row || row.status !== 'running' || row.attempts !== ctx.attempt) throw ownershipLost();
    return row;
  }

  // The beat that keeps a long chunk (or a long freeze) from looking abandoned. A beat that touches no row means the job was taken.
  function startHeartbeat(ctx) {
    const timer = setInterval(() => {
      inTransaction(ctx, async (client) => {
        const result = await client.query(`UPDATE ${table(ctx)} SET heartbeat_at = now() WHERE id = $1 AND status = 'running' AND attempts = $2`, [ctx.runId, ctx.attempt]);
        if (result.rowCount !== 1) ctx.lost = true;
      }).catch((error) => log('warn', 'assessor.heartbeat.failed', { runId: ctx.runId, ...describeError(error) }));
    }, heartbeatMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  // ---- assessment runs ---------------------------------------------------------------------------------

  async function planChunks(ctx) {
    return inTransaction(ctx, async (client) => {
      const run = (await client.query('SELECT kind, scope, basis_at, requested_at::text AS requested_at FROM assessment_runs WHERE id = $1', [ctx.runId])).rows[0];
      await assertOwned(client, ctx);
      const existing = await client.query('SELECT count(*)::int AS total FROM assessment_run_chunks WHERE run_id = $1', [ctx.runId]);
      if (existing.rows[0].total > 0) return { kind: run.kind, scope: run.scope, basisAt: run.basis_at, planned: false };
      const plan = await computeRunPlan(client, { tenantId: ctx.tenantId, run, loadRules, chunkSize });
      // The rules can disappear between the request and the start. A retry would find the same, so the job fails at once with the code the request would have got.
      if (!plan.inForce) throw Object.assign(new Error('No rule is in force.'), { code: 'NO_RULES_IN_FORCE', permanent: true });
      // The chunks are written by one database function, once; the verifier computes the plan on its own and compares.
      if (plan.chunks.length) await client.query('SELECT plan_openppwr_run_chunks($1::uuid, $2::jsonb)', [ctx.runId, JSON.stringify(plan.chunks.map((keys, seq) => ({ seq, keys })))]);
      const updated = await client.query(
        `UPDATE assessment_runs SET total_pairs = $3::int, heartbeat_at = now() WHERE id = $1 AND status = 'running' AND attempts = $2`,
        [ctx.runId, ctx.attempt, plan.pairs],
      );
      if (updated.rowCount !== 1) throw ownershipLost();
      return { kind: run.kind, scope: run.scope, basisAt: run.basis_at, planned: true, packagings: plan.packagings, subjects: plan.subjects, rules: plan.rules };
    }, { deadline: 'extended' });
  }

  // The next chunk of the job, or what ends the loop: `{ cancelled }` when cancellation was requested, `{ done }` when none is left.
  async function nextChunk(ctx) {
    return inTransaction(ctx, async (client) => {
      const owned = await assertOwned(client, ctx);
      if (owned.cancel_requested) return { cancelled: true };
      const next = await client.query(`SELECT seq, subject_keys FROM assessment_run_chunks WHERE run_id = $1 AND status = 'pending' ORDER BY seq LIMIT 1`, [ctx.runId]);
      return next.rowCount ? { seq: next.rows[0].seq, keys: next.rows[0].subject_keys } : { done: true };
    });
  }

  async function runChunk(ctx, run, chunk) {
    return inTransaction(ctx, async (client) => {
      const owned = await assertOwned(client, ctx);
      if (owned.cancel_requested) return { cancelled: true };
      // The chunk row is locked, not the run row: a cancellation request from the API never waits for a chunk.
      const locked = await client.query(
        `SELECT seq, pairs, counts FROM assessment_run_chunks WHERE run_id = $1 AND seq = $2 AND status = 'pending' FOR UPDATE SKIP LOCKED`, [ctx.runId, chunk.seq]);
      if (locked.rowCount !== 1) return { skipped: true };
      // A chunk the verifier returned (the data changed while it was computed) is computed again: what it added to the run before is taken back.
      const earlier = { pairs: locked.rows[0].pairs ?? 0, counts: locked.rows[0].counts ?? {} };
      const at = new Date(run.basisAt);
      const counts = { skipped: 0 };
      const unchangedIds = [];
      const { packagingIds, subjects } = splitChunkKeys(chunk.keys);
      let subjectScope = new Map(subjects);
      if (run.kind === 'incremental' && subjects.size) {
        const rulesOfRun = (await loadRules(client, at)).filter((rule) => !scopeRuleIds(run.scope) || scopeRuleIds(run.scope).has(rule.id));
        const asked = [...subjects].flatMap(([kind, keys]) => [...keys].map((key) => ({ kind, key })));
        subjectScope = await selectIncrementalSubjects(client, { subjects: asked, rules: rulesOfRun, at, marginSeconds: selection.subjectMarginSeconds, sql: selection.subjectSql });
        for (const [kind, keys] of subjects) if (!subjectScope.has(kind)) subjectScope.set(kind, new Set());
        counts.skipped += asked.length - [...subjectScope.values()].reduce((sum, keys) => sum + keys.size, 0);
      }
      await evaluateChunk(client, { tenantId: ctx.tenantId, actorId: ctx.actorId }, {
        packagingIds,
        packagingLoop: packagingIds.length > 0,
        subjectScope,
        at,
        ruleIds: scopeRuleIds(run.scope),
        writer: persistProposalsForRun(ctx.runId, { skipUnchanged: run.kind === 'incremental', unchangedIds }),
        reconcile: false,
        pairFilter: run.kind === 'incremental' ? createIncrementalPairFilter({ client, packagingIds, at, verifySnapshots, ...selection }) : null,
        onOutcome: ({ outcome }) => { counts[outcome] = (counts[outcome] ?? 0) + 1; },
        onSkipped: ({ skipped }) => { counts.skipped += skipped; },
      });
      const pairs = OUTCOMES.reduce((sum, outcome) => sum + (counts[outcome] ?? 0), 0) + counts.skipped;
      const marked = await client.query(
        `UPDATE assessment_run_chunks SET status = 'done', attempts = attempts + 1, finished_at = now(), pairs = $3::int, counts = $4::jsonb, unchanged_ids = $5::uuid[] WHERE run_id = $1 AND seq = $2 AND status = 'pending'`, [ctx.runId, chunk.seq, pairs, JSON.stringify(counts), unchangedIds]);
      if (marked.rowCount !== 1) throw ownershipLost();
      const progressed = await client.query(
        `UPDATE assessment_runs
            SET done_pairs = done_pairs + $3::int,
                outcome_counts = (SELECT coalesce(jsonb_object_agg(k, coalesce((outcome_counts ->> k)::int, 0) + coalesce(($4::jsonb ->> k)::int, 0)), '{}'::jsonb)
                                    FROM (SELECT jsonb_object_keys(outcome_counts || $4::jsonb) AS k) keys),
                heartbeat_at = now()
          WHERE id = $1 AND status = 'running' AND attempts = $2`,
        [ctx.runId, ctx.attempt, pairs - earlier.pairs, JSON.stringify(Object.fromEntries([...new Set([...Object.keys(counts), ...Object.keys(earlier.counts)])].map((key) => [key, (counts[key] ?? 0) - (earlier.counts[key] ?? 0)])))],
      );
      if (progressed.rowCount !== 1) throw ownershipLost();
      return { counts, pairs };
    }, { deadline: 'extended' });
  }

  // The assessor hands the run on: every chunk is computed and its results are PROPOSED. The run is `verifying` until the verifier has computed each chunk again
  // and ended the run; the assessor never ends a run as a success or as a cancellation, and writes no gap and no audit event of the run's end.
  async function finishAssessmentRun(ctx, { cancelled = false } = {}) {
    return inTransaction(ctx, async (client) => {
      await assertOwned(client, ctx);
      // A chunk the verifier returned after the assessor saw the last one done is still to be computed: the run is not handed on yet.
      const updated = await client.query(
        `UPDATE assessment_runs SET status = 'verifying', heartbeat_at = now() WHERE id = $1 AND status = 'running' AND attempts = $2
            AND ($3::boolean OR NOT EXISTS (SELECT 1 FROM assessment_run_chunks c WHERE c.run_id = assessment_runs.id AND c.tenant_id = assessment_runs.tenant_id AND c.status = 'pending'))`, [ctx.runId, ctx.attempt, cancelled]);
      if (updated.rowCount !== 1) {
        const pending = await client.query(`SELECT 1 FROM assessment_run_chunks WHERE run_id = $1 AND status = 'pending' LIMIT 1`, [ctx.runId]);
        if (pending.rowCount) return { again: true };
        throw ownershipLost();
      }
      return { handedOn: true };
    });
  }

  // A failed attempt: the job goes back to the queue with the code of the failure; on the last attempt it fails, with an audit event.
  // `graceful` (a stop requested by the operator) gives the attempt back: a restart is not a failure of the job.
  async function releaseJob(ctx, error, { graceful = false } = {}) {
    const code = graceful ? null : errorCodeOf(error);
    return inTransaction(ctx, async (client) => {
      const last = !graceful && (ctx.attempt >= MAX_ATTEMPTS || error?.permanent === true);
      if (last) {
        await appendAudit(client, { action: ctx.kind === 'freeze' ? 'review_freeze_run.failed' : 'assessment_run.failed', entityType: ctx.kind === 'freeze' ? 'review_freeze_run' : 'assessment_run', entityId: ctx.runId, payload: { code, attempts: ctx.attempt } });
      }
      const updated = await client.query(
        `UPDATE ${table(ctx)}
            SET status = $3, last_error_code = coalesce($4, last_error_code), finished_at = CASE WHEN $3 = 'failed' THEN now() END,
                attempts = CASE WHEN $5::boolean THEN greatest(attempts - 1, 0) ELSE attempts END, heartbeat_at = now()
          WHERE id = $1 AND status = 'running' AND attempts = $2`,
        [ctx.runId, ctx.attempt, last ? 'failed' : 'queued', code, graceful],
      );
      return updated.rowCount === 1;
    });
  }

  async function processAssessmentRun(claim, { signal } = {}) {
    const ctx = { kind: 'assessment', tenantId: claim.tenant_id, runId: claim.run_id, actorId: claim.requested_by, attempt: claim.attempts, binding: runBinding('assessment', claim.run_id), lost: false };
    state.current = { kind: 'assessment', runId: ctx.runId, since: Date.now() };
    const stopBeat = startHeartbeat(ctx);
    try {
      const run = await planChunks(ctx);
      log('info', 'assessor.run.started', { runId: ctx.runId, tenantId: ctx.tenantId, kind: run.kind, attempt: ctx.attempt, resumed: !run.planned });
      for (;;) {
        if (ctx.lost) throw ownershipLost();
        if (signal?.aborted) { await releaseJob(ctx, null, { graceful: true }); return 'released'; }
        const next = await nextChunk(ctx);
        if (next.cancelled) { await finishAssessmentRun(ctx, { cancelled: true }); log('info', 'assessor.run.cancelled', { runId: ctx.runId }); return 'cancelled'; }
        if (next.done) { if ((await finishAssessmentRun(ctx))?.again) continue; state.completed += 1; log('info', 'assessor.run.completed', { runId: ctx.runId }); return 'succeeded'; }
        const result = await runChunk(ctx, run, next);
        if (result.cancelled) { await finishAssessmentRun(ctx, { cancelled: true }); return 'cancelled'; }
      }
    } catch (error) {
      if (error?.code === 'RUN_OWNERSHIP_LOST') { log('warn', 'assessor.run.ownership_lost', { runId: ctx.runId }); return 'lost'; }
      state.failed += 1;
      state.lastErrorCode = errorCodeOf(error);
      log('error', 'assessor.run.failed', { runId: ctx.runId, tenantId: ctx.tenantId, attempt: ctx.attempt, ...describeError(error) });
      await releaseJob(ctx, error).catch((releaseError) => log('error', 'assessor.run.release_failed', { runId: ctx.runId, ...describeError(releaseError) }));
      return 'failed';
    } finally {
      stopBeat();
      state.current = null;
    }
  }

  // ---- the loop ----------------------------------------------------------------------------------------

  // One pass: claim an assessment run, else a freeze, and work on it to its end. Returns what happened, or null when nothing waited.
  async function tick({ signal } = {}) {
    state.lastPollAt = Date.now();
    const run = (await pool.query('SELECT * FROM claim_openppwr_assessment_run($1::int)', [staleSeconds])).rows[0];
    if (run) { const result = await processAssessmentRun(run, { signal }); state.lastJobAt = Date.now(); return { kind: 'assessment', runId: run.run_id, result }; }
    return null;
  }

  async function purge(days = 30) {
    const result = await pool.query('SELECT purge_openppwr_assessment_run_chunks($1::int) AS removed', [days]);
    return result.rows[0].removed;
  }

  return Object.freeze({ tick, purge, processAssessmentRun, planChunks, runChunk, releaseJob, state });
}

// The loop of the service: polls, backs off after a failed job, sweeps the chunks of finished runs once an hour.
export async function runAssessorLoop({ assessor, signal, pollIntervalMs = 1000, errorBackoffMs = 10_000, purgeEveryMs = 3_600_000, purgeDays = 30, log = () => {}, sleep = defaultSleep }) {
  let lastPurge = 0;
  while (!signal?.aborted) {
    let worked = null;
    let failed = false;
    try {
      worked = await assessor.tick({ signal });
      failed = worked?.result === 'failed';
      if (!worked && Date.now() - lastPurge >= purgeEveryMs) {
        lastPurge = Date.now();
        const removed = await assessor.purge(purgeDays);
        if (removed) log('info', 'assessor.chunks.purged', { removed });
      }
    } catch (error) {
      failed = true;
      log('error', 'assessor.loop.error', describeError(error));
    }
    if (signal?.aborted) break;
    if (failed) await sleep(errorBackoffMs, signal);
    else if (!worked) await sleep(pollIntervalMs, signal);
  }
}

function defaultSleep(milliseconds, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(done, milliseconds);
    function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
    timer.unref?.();
    signal?.addEventListener('abort', done, { once: true });
  });
}

// ---------------------------------------------------------------------------------------------------
// Health, configuration and the entry point

export function loadAssessorConfig(environment = process.env) {
  if (!environment.OPENPPWR_ASSESSOR_DATABASE_URL) throw new TypeError('OPENPPWR_ASSESSOR_DATABASE_URL is required.');
  const integer = (name, fallback, minimum, maximum) => {
    const value = environment[name] === undefined || environment[name] === '' ? fallback : Number(environment[name]);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new TypeError(`${name} must be an integer from ${minimum} through ${maximum}.`);
    return value;
  };
  return {
    databaseUrl: environment.OPENPPWR_ASSESSOR_DATABASE_URL,
    pollIntervalMs: integer('OPENPPWR_ASSESSOR_POLL_INTERVAL_MS', 1000, 50, 60_000),
    staleSeconds: integer('OPENPPWR_ASSESSOR_STALE_SECONDS', STALE_SECONDS, 60, 3600),
    healthHost: environment.OPENPPWR_ASSESSOR_HEALTH_HOST || '127.0.0.1',
    healthPort: integer('OPENPPWR_ASSESSOR_HEALTH_PORT', 3000, 1, 65_535),
    healthStaleMs: integer('OPENPPWR_ASSESSOR_HEALTH_STALE_MS', 120_000, 5000, 3_600_000),
  };
}

// A URL is a claim about the principal a pool connects as; `current_user` is the fact (as the API checks its own pools).
export async function assertAssessorPrincipal(pool) {
  const [identity] = (await pool.query(
    `SELECT current_user AS role, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
            (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypassrls`)).rows;
  if (identity.role !== 'openppwr_assessor') throw new Error(`OPENPPWR_ASSESSOR_DATABASE_URL connects as ${identity.role}, not openppwr_assessor; the separation is not in effect.`);
  if (identity.superuser) throw new Error('The assessor connects as a superuser, which bypasses every boundary in the schema.');
  if (identity.bypassrls) throw new Error('The assessor connects as a role that bypasses row level security.');
}

export function healthSnapshot(state, { staleMs, now = Date.now() }) {
  const polled = state.lastPollAt !== null && now - state.lastPollAt <= staleMs;
  // A long chunk is progress, not a stalled loop: while a job is in hand the loop is not expected to poll.
  const working = state.current !== null;
  const ready = polled || working;
  return {
    status: ready ? 'ready' : 'unready', ready, role: 'assessor', uptimeMs: now - state.startedAt,
    lastPollAt: state.lastPollAt, lastJobAt: state.lastJobAt, jobsCompleted: state.completed, jobsFailed: state.failed, lastErrorCode: state.lastErrorCode,
    current: state.current ? { kind: state.current.kind, runId: state.current.runId, runningMs: now - state.current.since } : null,
  };
}

export function createHealthServer(state, { staleMs }) {
  return createServer((request, response) => {
    if (request.method !== 'GET') { response.writeHead(404).end(); return; }
    const snapshot = healthSnapshot(state, { staleMs });
    if (request.url === '/health/live') { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ok', live: true, role: 'assessor' })); return; }
    if (request.url === '/health/ready' || request.url === '/health') {
      response.writeHead(snapshot.ready ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify(snapshot));
      return;
    }
    response.writeHead(404).end();
  });
}

export async function main(environment = process.env) {
  const config = loadAssessorConfig(environment);
  const pool = createPool(config.databaseUrl);
  await assertAssessorPrincipal(pool);
  const log = (level, event, fields = {}) => console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, event, ...fields }));
  const assessor = createAssessor({ pool, log, staleSeconds: config.staleSeconds });
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort());
  const server = createHealthServer(assessor.state, { staleMs: config.healthStaleMs });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.healthPort, config.healthHost, resolve); });
  log('info', 'assessor.started', { healthPort: config.healthPort });
  await runAssessorLoop({ assessor, signal: controller.signal, pollIntervalMs: config.pollIntervalMs, log });
  server.close();
  await pool.end();
  log('info', 'assessor.stopped');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(JSON.stringify({ level: 'error', event: 'assessor.fatal', ...describeError(error) })); process.exit(1); });
}
