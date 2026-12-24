// The verifier: the second identity of a background assessment run, and the only writer of valid results.
//
//   node apps/api/src/verifier.mjs        started as its own service from the same image as the API, with its own database credential
//
// The assessor computes the results of a run and PROPOSES them (assessments of the status `proposed`, invisible to every reader of the product). When it has
// done every chunk the run is `verifying`. This process claims such a run and, chunk by chunk, in one transaction each:
//   1. computes the chunk again from the data in the database, with the same evaluation the assessor used, writing nothing but through the writer below;
//   2. compares each computed result with the proposal of the assessor and with the assessment in force;
//   3. promotes the proposals that are identical (the database function `promote_openppwr_assessment_proposals`, the one way out of `proposed`), confirms the
//      pairs that are unchanged, and writes the gaps and the audit events of what it promoted;
//   4. on any difference rolls the chunk back, rejects every proposal of the run that is still open, writes the audit event `assessment_run.verification_failed`,
//      logs an error and ends the run as `failed` (the code is `VERIFICATION_MISMATCH`). Nothing the assessor proposed after a difference is ever valid.
// It is also the only writer of review snapshots: the review freeze runs here, and before it freezes anything it needs no proposal waiting and no run under way.
//
// What a verifier taken over alone cannot do is held by the database (migrations 115 and 119): it creates no assessment; it confirms and changes gaps through functions of the
// database only; a proposal it rejects marks the pair as out of date; a review is not frozen while anything blocks it. A verifier taken over together with the assessor can
// make a false result valid. A change of the data between the assessor's computation and
// the verifier's (a person edits a packaging while the run is verifying) shows as a difference and fails the run; the run is then requested again.
//
// Resumption: the whole state is in the database. A chunk is verified in one transaction together with its mark, so a verifier that dies in the middle leaves the chunk
// pending; a run whose verifier stops beating for 5 minutes is claimed again, and the chunks marked verified are not repeated.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { appendAudit, createPool, withTenantTransaction } from '@openppwr/database';
import { evaluateAssessmentChunk, loadRulesInForce } from './assessment-service.mjs';
import { verifyingWriter, verificationMismatch, VERIFICATION_MISMATCH, CHUNK_STALE } from './assessment-verification.mjs';
import { createIncrementalPairFilter, scopeRuleIds, selectIncrementalSubjects } from './assessment-run-selection.mjs';
import { parseChunkKey, splitChunkKeys } from './subject-sets.mjs';
import { computeRunPlan } from './run-plan.mjs';
import { loadSubjectUniverse } from './subject-inputs.mjs';
import { subjectKey } from '@openppwr/assessment';
import { bindRunToPool, describeError, errorCodeOf, isRefusal, runBinding } from './assessor.mjs';

export const MAX_ATTEMPTS = 5;
export const STALE_SECONDS = 300;
export const HEARTBEAT_MS = 30_000;
const WAIT_MS = 500;
const WAIT_RELEASE_MS = 5000;
const RECOMPUTE_LIMIT = 2;
const REJECT_BATCH = 2000;

const ownershipLost = () => Object.assign(new Error('The job is no longer owned by this process.'), { code: 'RUN_OWNERSHIP_LOST' });

// The proposals of a run that no chunk verified, as the database sees them: every subject key of a chunk, in the form the guard of migration 114 compares.
const KEY_OF_PROPOSAL = `(CASE WHEN a.subject_kind IN ('packaging', 'packaging_market') THEN a.packaging_id ELSE a.subject_kind || chr(31) || openppwr_subject_key(a.subject_kind, a.subject) END)`;

export function createVerifier({
  pool,
  log = () => {},
  staleSeconds = STALE_SECONDS,
  heartbeatMs = HEARTBEAT_MS,
  freeze, // async (pool, identity, { locale }) => { id }, injected so the loop is testable; the entry point passes freezeReviewSnapshot
  verifySnapshots = true,
  selection = {},
  evaluateChunk = evaluateAssessmentChunk,
  loadRules = loadRulesInForce,
  supersedeGaps = null,
  chunkSize,
  waitReleaseMs = WAIT_RELEASE_MS,
} = {}) {
  if (!pool) throw new TypeError('The verifier needs a database pool on the verifier principal.');
  const state = { startedAt: Date.now(), lastPollAt: null, lastJobAt: null, completed: 0, failed: 0, lastErrorCode: null, current: null };

  const inTransaction = (ctx, operation, options) => withTenantTransaction(bindRunToPool(pool, ctx.binding), { tenantId: ctx.tenantId, actorId: ctx.actorId }, operation, options);
  const table = (ctx) => (ctx.kind === 'freeze' ? 'review_freeze_runs' : 'assessment_runs');

  async function assertOwned(client, ctx) {
    if (ctx.kind === 'freeze') {
      const row = (await client.query('SELECT status, attempts FROM review_freeze_runs WHERE id = $1', [ctx.runId])).rows[0];
      if (!row || row.status !== 'running' || row.attempts !== ctx.attempt) throw ownershipLost();
      return row;
    }
    const row = (await client.query('SELECT status, verifier_attempts, cancel_requested, verification_error_code, verification_counts, kind, scope, basis_at, requested_at::text AS requested_at, request_snapshot::text AS request_snapshot, requested_by, total_pairs, done_pairs, outcome_counts FROM assessment_runs WHERE id = $1', [ctx.runId])).rows[0];
    if (!row || !['running', 'verifying'].includes(row.status) || row.verifier_attempts !== ctx.attempt) throw ownershipLost();
    return row;
  }

  function startHeartbeat(ctx) {
    const timer = setInterval(() => {
      inTransaction(ctx, async (client) => {
        const result = ctx.kind === 'freeze'
          ? await client.query(`UPDATE review_freeze_runs SET heartbeat_at = now() WHERE id = $1 AND status = 'running' AND attempts = $2`, [ctx.runId, ctx.attempt])
          : await client.query(`UPDATE assessment_runs SET verifier_heartbeat_at = now() WHERE id = $1 AND status IN ('running', 'verifying') AND verifier_attempts = $2`, [ctx.runId, ctx.attempt]);
        if (result.rowCount !== 1) ctx.lost = true;
      }).catch((error) => log('warn', 'verifier.heartbeat.failed', { runId: ctx.runId, ...describeError(error) }));
    }, heartbeatMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  // ---- verification of an assessment run -------------------------------------------------------------------

  // The verifier works while the assessor still computes: it verifies the chunks that are done and waits for the next one; it ends the run only when the assessor has
  // handed it over (`verifying`) and every chunk that was done is verified.
  async function begin(ctx) {
    return inTransaction(ctx, (client) => assertOwned(client, ctx));
  }

  async function nextChunk(ctx) {
    return inTransaction(ctx, async (client) => {
      const run = await assertOwned(client, ctx);
      const next = await client.query(
        `SELECT seq, subject_keys FROM assessment_run_chunks WHERE run_id = $1 AND status = 'done' AND verification_status = 'pending' ORDER BY seq LIMIT 1`, [ctx.runId]);
      if (next.rowCount) return { seq: next.rows[0].seq, keys: next.rows[0].subject_keys };
      if (run.status === 'running') return { wait: true };
      return { failed: Boolean(run.verification_error_code), done: true };
    });
  }

  // The subjects among `subjects` for which no change of an input is on record from the time of the run. A packaging (or a market of it) is reached by a change of its own, of the whole
  // tenant (an empty packaging key) or of a packaging in its bill of materials; a subject of another kind is reached by any change since the run began. The assessor holds
  // no right to write the change log, so a change that is there was made by somebody else.
  async function subjectsWithoutChange(client, run, subjects) {
    const missing = [];
    for (const entry of subjects) {
      const reached = ['packaging', 'packaging_market'].includes(entry.kind) && entry.packagingId
        ? await client.query(
          `SELECT 1 FROM assessment_input_changes c WHERE (c.changed_at >= $2::timestamptz OR (c.xact_id < pg_snapshot_xmax(pg_current_snapshot()) AND NOT pg_visible_in_snapshot(c.xact_id, $3::pg_snapshot)))
              AND (c.packaging_id = '' OR c.packaging_id = $1 OR c.packaging_id IN (SELECT k.child_packaging_id FROM packaging_composition k WHERE k.parent_packaging_id = $1)) LIMIT 1`, [entry.packagingId, run.basis_at, run.request_snapshot])
        : await client.query('SELECT 1 FROM assessment_input_changes c WHERE c.changed_at >= $1::timestamptz OR (c.xact_id < pg_snapshot_xmax(pg_current_snapshot()) AND NOT pg_visible_in_snapshot(c.xact_id, $2::pg_snapshot)) LIMIT 1', [run.basis_at, run.request_snapshot]);
      if (!reached.rowCount) missing.push(entry);
    }
    return missing;
  }

  async function verifyChunk(ctx, run, chunk) {
    return inTransaction(ctx, async (client) => {
      await assertOwned(client, ctx);
      const locked = await client.query(
        `SELECT seq FROM assessment_run_chunks WHERE run_id = $1 AND seq = $2 AND status = 'done' AND verification_status = 'pending' FOR UPDATE SKIP LOCKED`, [ctx.runId, chunk.seq]);
      if (locked.rowCount !== 1) return { skipped: true };
      const at = new Date(run.basis_at);
      const counts = {};
      const { packagingIds, subjects } = splitChunkKeys(chunk.keys);
      let subjectScope = new Map(subjects);
      if (run.kind === 'incremental' && subjects.size) {
        const rulesOfRun = (await loadRules(client, at)).filter((rule) => !scopeRuleIds(run.scope) || scopeRuleIds(run.scope).has(rule.id));
        const asked = [...subjects].flatMap(([kind, keys]) => [...keys].map((key) => ({ kind, key })));
        subjectScope = await selectIncrementalSubjects(client, { subjects: asked, rules: rulesOfRun, at, marginSeconds: selection.subjectMarginSeconds, sql: selection.subjectSql });
        for (const [kind] of subjects) if (!subjectScope.has(kind)) subjectScope.set(kind, new Set());
      }
      if (run.kind === 'incremental' && subjects.size) {
        const asked = [...subjects].reduce((sum, [, keys]) => sum + keys.size, 0);
        counts.skipped = (counts.skipped ?? 0) + asked - [...subjectScope.values()].reduce((sum, keys) => sum + keys.size, 0);
      }
      const writer = verifyingWriter(ctx.runId, { counts });
      await evaluateChunk(client, { tenantId: ctx.tenantId, actorId: ctx.actorId }, {
        onOutcome: ({ outcome }) => { counts['o_' + outcome] = (counts['o_' + outcome] ?? 0) + 1; },
        onSkipped: ({ skipped }) => { counts.skipped = (counts.skipped ?? 0) + skipped; },
        packagingIds,
        packagingLoop: packagingIds.length > 0,
        subjectScope,
        at,
        ruleIds: scopeRuleIds(run.scope),
        writer,
        pairFilter: run.kind === 'incremental' ? createIncrementalPairFilter({ client, packagingIds, at, verifySnapshots, ...selection }) : null,
      });
      // A proposal of a subject of this chunk that the verifier did not compute: the pair no longer exists for the verifier (the data changed) or nobody should have proposed it.
      // Either way nothing of the chunk is promoted; the chunk is computed again.
      const leftover = await client.query(
        `SELECT a.subject_kind AS kind, a.packaging_id, a.subject FROM assessments a WHERE a.run_id = $1 AND a.status = 'proposed' AND ${KEY_OF_PROPOSAL} = ANY($2::text[]) AND NOT (a.id = ANY($3::uuid[])) LIMIT 200`,
        [ctx.runId, chunk.keys, writer.comparedProposals]);
      const staleSubjects = [...writer.staleSubjects, ...leftover.rows.map((row) => ({ kind: row.kind, packagingId: row.packaging_id, subject: row.subject }))];
      if (writer.stale + leftover.rowCount > 0) {
        // "The data changed" is believed only when the database says so: a change of an input that reaches the subject is on record from the time of the run, and the assessor cannot write it.
        const unproved = await subjectsWithoutChange(client, run, staleSubjects);
        if (unproved.length) throw verificationMismatch({ reason: 'STALE_WITHOUT_CHANGE', subjectKind: unproved[0].kind, subject: unproved[0].subject ?? { packagingId: unproved[0].packagingId }, ruleId: null, ruleVersion: null });
        throw Object.assign(new Error('The data changed while the chunk was computed.'), { code: CHUNK_STALE, pairs: writer.stale + leftover.rowCount, subjects: staleSubjects.slice(0, 50) });
      }
      await writer.flush(client);
      const marked = await client.query(`UPDATE assessment_run_chunks SET verification_status = 'verified', verified_at = now() WHERE run_id = $1 AND seq = $2 AND verification_status = 'pending'`, [ctx.runId, chunk.seq]);
      if (marked.rowCount !== 1) throw ownershipLost();
      const before = (await client.query('SELECT verification_counts FROM assessment_runs WHERE id = $1 FOR NO KEY UPDATE', [ctx.runId])).rows[0].verification_counts ?? {};
      counts.pairs = Object.entries(counts).filter(([key]) => key.startsWith('o_') || key === 'skipped').reduce((sum, [, value]) => sum + value, 0);
      const merged = { ...before };
      for (const [key, value] of Object.entries(counts)) merged[key] = (typeof merged[key] === 'number' ? merged[key] : 0) + value;
      const progressed = await client.query(
        `UPDATE assessment_runs SET verified_chunks = verified_chunks + 1, verification_counts = $3::jsonb, verifier_heartbeat_at = now()
          WHERE id = $1 AND status IN ('running', 'verifying') AND verifier_attempts = $2`,
        [ctx.runId, ctx.attempt, JSON.stringify(merged)]);
      if (progressed.rowCount !== 1) throw ownershipLost();
      return { counts };
    }, { deadline: 'extended' });
  }

  // Every proposal of the run that is still open is rejected, in batches (a decision names its proposals; a run of 82 000 pairs is not one statement).
  async function rejectOpenProposals(ctx) {
    let total = 0;
    for (;;) {
      const rejected = await inTransaction(ctx, async (client) => {
        await assertOwned(client, ctx);
        const open = await client.query(`SELECT id FROM assessments WHERE run_id = $1 AND status = 'proposed' ORDER BY id LIMIT ${REJECT_BATCH}`, [ctx.runId]);
        if (!open.rowCount) return 0;
        await client.query('SELECT promote_openppwr_assessment_proposals($1::uuid, $2::jsonb)', [ctx.runId, JSON.stringify(open.rows.map((row) => ({ id: row.id, decision: 'rejected' })))]);
        return open.rowCount;
      });
      if (!rejected) return total;
      total += rejected;
    }
  }

  // A difference: the audit event with the first difference, the run marked, the chunk rejected. The rest of the run is rejected by the end of it.
  async function returnChunk(ctx, chunk, pairs, subjects = []) {
    const outcome = await inTransaction(ctx, async (client) => {
      await assertOwned(client, ctx);
      const returned = (await client.query('SELECT return_openppwr_chunk_for_recomputation($1::uuid, $2::int, $3::int, $4::int) AS outcome', [ctx.runId, chunk.seq, pairs, RECOMPUTE_LIMIT])).rows[0].outcome;
      if (returned === 'stale') {
        // The run names the subjects that stay as they were, so that the screen can list them.
        await client.query(
          `UPDATE assessment_runs SET verification_counts = jsonb_set(verification_counts, '{staleSubjects}', (coalesce(verification_counts -> 'staleSubjects', '[]'::jsonb) || $2::jsonb)) WHERE id = $1`,
          [ctx.runId, JSON.stringify(subjects.slice(0, 50))]);
      }
      return returned;
    });
    log('warn', 'verifier.chunk.' + outcome, { runId: ctx.runId, seq: chunk.seq, pairs });
    return outcome;
  }

  async function recordMismatch(ctx, chunk, details) {
    await inTransaction(ctx, async (client) => {
      await assertOwned(client, ctx);
      await appendAudit(client, {
        action: 'assessment_run.verification_failed', entityType: 'assessment_run', entityId: ctx.runId,
        payload: { code: VERIFICATION_MISMATCH, chunk: chunk.seq, reason: details?.reason ?? null, subjectKind: details?.subjectKind ?? null, subject: details?.subject ?? null, ruleId: details?.ruleId ?? null, ruleVersion: details?.ruleVersion ?? null },
      });
      await client.query(`UPDATE assessment_run_chunks SET verification_status = 'rejected', verified_at = now() WHERE run_id = $1 AND seq = $2 AND verification_status = 'pending'`, [ctx.runId, chunk.seq]);
      const updated = await client.query(
        `UPDATE assessment_runs SET verification_error_code = $3, rejected_chunks = rejected_chunks + 1, verifier_heartbeat_at = now() WHERE id = $1 AND status IN ('running', 'verifying') AND verifier_attempts = $2`,
        [ctx.runId, ctx.attempt, VERIFICATION_MISMATCH]);
      if (updated.rowCount !== 1) throw ownershipLost();
    });
    log('error', 'verifier.run.mismatch', { runId: ctx.runId, tenantId: ctx.tenantId, chunk: chunk.seq, reason: details?.reason ?? null, ruleId: details?.ruleId ?? null, subjectKind: details?.subjectKind ?? null });
  }

  // A rule whose version in force judges another kind of subject than the version that opened a gap never writes a result about the old subject again, and the gap would
  // stay open for good. At the end of a full run every subject of the new kind has been judged, so the gaps about the old kind are closed as superseded: the state says
  // it, the history keeps what it held and says why, the audit chain carries one event for each rule, and the gap is not counted as resolved. The gaps that name a
  // missing link of the new kind (their current assessment says `subject_unassigned`) are about the packaging by design and stay.
  async function supersedeGapsOfChangedSubjects(client, ctx, row) {
    const at = new Date(row.basis_at);
    for (const rule of await loadRules(client, at)) {
      const toKind = rule.subjectKind ?? 'packaging';
      const statement = `SELECT update_openppwr_gaps(jsonb_agg(jsonb_build_object('id', id, 'status', 'superseded',
                'history', history || jsonb_build_array(jsonb_build_object('action', 'superseded_by_subject', 'actorId', $5::text, 'ruleVersion', $3::text, 'fromSubjectKind', subject_kind, 'toSubjectKind', $2::text, 'runId', $4::text, 'at', now()))))) AS id
           FROM gaps WHERE rule_id = $1 AND subject_kind <> $2 AND status NOT IN ('closed', 'superseded')
            AND NOT EXISTS (SELECT 1 FROM assessment_results a WHERE a.tenant_id = gaps.tenant_id AND a.assessment_id = gaps.current_assessment_id AND a.explanation @> '[{"code":"subject_unassigned"}]'::jsonb)`;
      const values = [rule.id, toKind, rule.version, ctx.runId, row.requested_by];
      let changed;
      await client.query('SAVEPOINT changed_subjects');
      try {
        changed = await client.query(`${statement} HAVING count(*) > 0`, values);
        await client.query('RELEASE SAVEPOINT changed_subjects');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT changed_subjects');
        if (error?.code !== '42501') throw error;
        // The database refused one of the gaps: name it, so that the failure of the run says which gap of which rule was refused and why.
        const candidates = await client.query(`SELECT id, subject_kind FROM gaps WHERE rule_id = $1 AND subject_kind <> $2 AND status NOT IN ('closed', 'superseded') ORDER BY id`, [rule.id, toKind]);
        for (const gap of candidates.rows) {
          await client.query('SAVEPOINT changed_subject');
          try {
            await client.query(`${statement} AND id = $6 HAVING count(*) > 0`, [...values, gap.id]);
            await client.query('ROLLBACK TO SAVEPOINT changed_subject');
          } catch (single) {
            await client.query('ROLLBACK TO SAVEPOINT changed_subject');
            if (single?.code !== '42501') throw single;
            const named = new Error(`the gap ${gap.id} of rule ${rule.id} (${gap.subject_kind}, now judged as ${toKind}) was refused: ${single.message}`);
            named.code = single.code;
            throw named;
          }
        }
        throw error;
      }
      if (changed.rowCount) {
        await appendAudit(client, { action: 'gap.superseded_by_subject', entityType: 'assessment_run', entityId: ctx.runId,
          payload: { ruleId: rule.id, ruleVersion: rule.version, toSubjectKind: toKind, count: changed.rowCount, gapIds: changed.rows.slice(0, 50).map((entry) => entry.id) } });
      }
    }
  }

  // A subject that has ended: the market of a packaging was withdrawn, or the producer is no longer linked in the country (a reference corrected to another producer, a corrected date of registration), so no rule judges it any more and nobody can close its gap. After a full run
  // (every subject that exists was judged) the gaps of the kinds below whose subject is not in the universe of the run are superseded, with the reason and an audit event
  // per rule. The history stays, a superseded gap is not counted as resolved, and a subject that returns brings its gap back (the writer reopens it). The database
  // refuses this for a market that is not recorded as withdrawn: a subject that vanished because its record was deleted keeps its gap (the result about the packaging says
  // what is missing). Subjects of the kinds `operator` and `plant_year` have no record of their own ending and are not handled here.
  const ABSENT_SUBJECT_KINDS = ['packaging_market', 'operator_market', 'operator_market_year'];
  // Why the subject ended: the market was withdrawn, or the producer has no packaging in the country any more.
  const reasonOfEnd = (kind) => (kind === 'packaging_market' ? 'subject_withdrawn' : kind === 'operator_market_year' ? 'subject_year_ended' : 'subject_no_longer_linked');
  async function supersedeGapsOfAbsentSubjects(client, ctx, row) {
    const at = new Date(row.basis_at);
    for (const rule of await loadRules(client, at)) {
      const kind = rule.subjectKind ?? 'packaging';
      if (!ABSENT_SUBJECT_KINDS.includes(kind)) continue;
      const open = await client.query(`SELECT id, subject FROM gaps WHERE rule_id = $1 AND subject_kind = $2 AND status NOT IN ('closed', 'superseded') ORDER BY id`, [rule.id, kind]);
      if (!open.rowCount) continue;
      const universe = await loadSubjectUniverse(client, ctx.tenantId, [kind], { at });
      const present = new Set(universe.sets[kind].subjects.map((entry) => entry.key));
      const ended = [];
      for (const gap of open.rows) {
        if (present.has(subjectKey(kind, gap.subject))) continue;
        await client.query('SAVEPOINT absent_subject');
        try {
          await client.query(
            `SELECT update_openppwr_gaps(jsonb_build_array(jsonb_build_object('id', id, 'status', 'superseded',
                    'history', history || jsonb_build_array(jsonb_build_object('action', 'superseded_subject_absent', 'actorId', $3::text, 'reason', $4::text, 'runId', $2::text, 'at', now())))))
               FROM gaps WHERE id = $1`, [gap.id, ctx.runId, row.requested_by, reasonOfEnd(kind)]);
          await client.query('RELEASE SAVEPOINT absent_subject');
          ended.push(gap.id);
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT absent_subject');
          if (error?.code !== '42501') throw error; // the record does not say the subject ended: the gap stays
        }
      }
      if (ended.length) {
        await appendAudit(client, { action: 'gap.superseded_by_subject', entityType: 'assessment_run', entityId: ctx.runId,
          payload: { ruleId: rule.id, ruleVersion: rule.version, reason: reasonOfEnd(kind), subjectKind: kind, count: ended.length, gapIds: ended.slice(0, 50) } });
      }
    }
  }

  // The verifier computes the subjects of the run itself (the same plan the assessor used, from the database, the basis instant and the scope) and compares it with the chunks that
  // exist: a subject that no chunk names, one that a chunk names twice and one that is not in the plan are each a difference.
  // The difference between the subjects the plan names now and the chunks that exist. A subject created or removed while the run was computed is a real event, not a forgery:
  // the change log (which the assessor cannot write) has it, and the run ends incomplete with the subject listed. A difference that no recorded change explains is a mismatch.
  async function coverageDifference(client, run, plan, runId) {
    const stored = (await client.query('SELECT subject_keys FROM assessment_run_chunks WHERE run_id = $1', [runId])).rows.flatMap((row) => row.subject_keys);
    const wanted = plan.chunks.flat();
    const have = new Map();
    for (const key of stored) have.set(key, (have.get(key) ?? 0) + 1);
    const wantedSet = new Set(wanted);
    const differing = [...wanted.filter((key) => !have.has(key)), ...[...have.keys()].filter((key) => !wantedSet.has(key))];
    const twice = [...have.entries()].filter(([, count]) => count > 1).map(([key]) => key);
    const entries = differing.map((key) => {
      const parsed = parseChunkKey(key);
      return parsed && parsed.kind !== 'packaging' ? { key, kind: parsed.kind, packagingId: null } : { key, kind: 'packaging', packagingId: key };
    });
    const unexplained = await subjectsWithoutChange(client, run, entries);
    const unexplainedKeys = new Set(unexplained.map((entry) => entry.key));
    return { twice, unexplained: entries.filter((entry) => unexplainedKeys.has(entry.key)), explained: entries.filter((entry) => !unexplainedKeys.has(entry.key)), differing: entries };
  }

  async function coverageProblem(ctx) {
    return inTransaction(ctx, async (client) => {
      const run = await assertOwned(client, ctx);
      const plan = await computeRunPlan(client, { tenantId: ctx.tenantId, run, loadRules, chunkSize });
      const difference = await coverageDifference(client, run, plan, ctx.runId);
      if (!difference.twice.length && !difference.unexplained.length) return null;
      return { reason: 'CHUNK_COVERAGE', missing: difference.unexplained.length, extra: 0, twice: difference.twice.length };
    });
  }

  async function failForCoverage(ctx, problem) {
    await inTransaction(ctx, async (client) => {
      await assertOwned(client, ctx);
      await appendAudit(client, { action: 'assessment_run.verification_failed', entityType: 'assessment_run', entityId: ctx.runId, payload: { code: VERIFICATION_MISMATCH, ...problem } });
      await client.query(`UPDATE assessment_run_chunks SET verification_status = 'rejected', verified_at = now() WHERE run_id = $1 AND verification_status = 'pending'`, [ctx.runId]);
      const updated = await client.query(
        `UPDATE assessment_runs SET verification_error_code = $3, verifier_heartbeat_at = now() WHERE id = $1 AND status IN ('running', 'verifying') AND verifier_attempts = $2`, [ctx.runId, ctx.attempt, VERIFICATION_MISMATCH]);
      if (updated.rowCount !== 1) throw ownershipLost();
    });
    log('error', 'verifier.run.mismatch', { runId: ctx.runId, tenantId: ctx.tenantId, reason: problem.reason, missing: problem.missing, extra: problem.extra });
  }

  async function finishVerification(ctx, outcome) {
    return inTransaction(ctx, async (client) => {
      const row = await assertOwned(client, ctx);
      const counts = row.verification_counts ?? {};
      let summary = { kind: row.kind, reportedByAssessor: { totalPairs: row.total_pairs, donePairs: row.done_pairs, outcomeCounts: row.outcome_counts }, promoted: counts.promoted ?? 0, confirmed: counts.confirmed ?? 0, stalePairs: counts.stalePairs ?? 0 };
      let status = 'succeeded';
      let code = null;
      let plan = null;
      if (outcome === 'failed') {
        status = 'failed';
        code = row.verification_error_code ?? VERIFICATION_MISMATCH;
      } else {
        const chunks = (await client.query(`SELECT count(*) FILTER (WHERE status <> 'done')::int AS not_done, count(*) FILTER (WHERE status = 'done' AND verification_status NOT IN ('verified', 'stale'))::int AS unverified FROM assessment_run_chunks WHERE run_id = $1`, [ctx.runId])).rows[0];
        if (chunks.unverified > 0) { status = 'failed'; code = 'VERIFICATION_INCOMPLETE'; }
        else if (chunks.not_done > 0) {
          if (row.cancel_requested) status = 'cancelled';
          else { status = 'failed'; code = 'VERIFICATION_INCOMPLETE'; }
        }
        if (status === 'succeeded') {
          plan = await computeRunPlan(client, { tenantId: ctx.tenantId, run: row, loadRules, chunkSize });
          const difference = await coverageDifference(client, row, plan, ctx.runId);
          if (difference.twice.length || difference.unexplained.length) { status = 'failed'; code = 'CHUNK_COVERAGE'; }
          // A rejection that no later proposal of the run replaced leaves its pair out of date: the run is not a success (the database refuses it too).
          const standing = status === 'succeeded' ? (await client.query('SELECT count(*)::int AS n FROM openppwr_marked_rejections($1::uuid) m WHERE m.run_id = $2', [ctx.tenantId, ctx.runId])).rows[0].n : 0;
          if (status === 'succeeded' && (difference.explained.length || (counts.stalePairs ?? 0) > 0 || standing > 0)) {
            status = 'incomplete';
            if (standing > 0 && !(counts.stalePairs > 0)) {
              counts.stalePairs = standing;
              await client.query(`UPDATE assessment_runs SET verification_counts = jsonb_set(verification_counts, '{stalePairs}', to_jsonb($2::int)) WHERE id = $1`, [ctx.runId, standing]);
            }
            if (difference.explained.length) {
              counts.stalePairs = (counts.stalePairs ?? 0) + difference.explained.length;
              await client.query(
                `UPDATE assessment_runs SET verification_counts = jsonb_set(jsonb_set(verification_counts, '{stalePairs}', to_jsonb($2::int)), '{staleSubjects}', (coalesce(verification_counts -> 'staleSubjects', '[]'::jsonb) || $3::jsonb)) WHERE id = $1`,
                [ctx.runId, counts.stalePairs, JSON.stringify(difference.explained.slice(0, 50).map((entry) => ({ kind: entry.kind, packagingId: entry.packagingId, subject: { key: entry.key } })))]);
            }
          }
        }
      }
      // The numbers of the run are the verifier's own: what it computed chunk by chunk, not what the assessor reported.
      // A run that was rejected or stopped carries the verifier's own numbers too (what it verified before it stopped), never the assessor's.
      let numbers = null;
      if (!plan) { try { plan = await computeRunPlan(client, { tenantId: ctx.tenantId, run: row, loadRules, chunkSize }); } catch { plan = null; } }
      {
        const outcomeCounts = {};
        for (const [key, value] of Object.entries(counts)) if (key.startsWith('o_')) outcomeCounts[key.slice(2)] = value;
        outcomeCounts.skipped = counts.skipped ?? 0;
        if (counts.confirmed) outcomeCounts.confirmed = counts.confirmed;
        const donePairs = (counts.pairs ?? 0) + (counts.stalePairs ?? 0);
        numbers = { totalPairs: Math.max(plan?.pairs ?? 0, donePairs), donePairs, outcomeCounts };
        summary = { ...summary, ...numbers, status };
        if (status === 'succeeded' || status === 'incomplete') delete summary.reportedByAssessor;
      }
      if (status !== 'succeeded' && status !== 'incomplete') await client.query(`UPDATE assessment_run_chunks SET verification_status = 'rejected', verified_at = now() WHERE run_id = $1 AND status = 'done' AND verification_status = 'pending'`, [ctx.runId]);
      if (status === 'succeeded' || status === 'incomplete') {
        await appendAudit(client, { action: 'assessment_run.completed', entityType: 'assessment_run', entityId: ctx.runId, payload: summary });
      }
      if (status === 'succeeded') {
        if (row.kind === 'full' && Object.keys(row.scope ?? {}).length === 0) await (supersedeGaps ?? supersedeGapsOfChangedSubjects)(client, ctx, row);
        if (row.kind === 'full' && Object.keys(row.scope ?? {}).length === 0) await supersedeGapsOfAbsentSubjects(client, ctx, row);
      } else if (status === 'cancelled') {
        await appendAudit(client, { action: 'assessment_run.cancelled', entityType: 'assessment_run', entityId: ctx.runId, payload: summary });
      } else {
        await appendAudit(client, { action: 'assessment_run.failed', entityType: 'assessment_run', entityId: ctx.runId, payload: { ...summary, code } });
      }
      const updated = await client.query(
        `UPDATE assessment_runs SET status = $3, finished_at = now(), verifier_heartbeat_at = now(), last_error_code = coalesce($4, last_error_code),
                total_pairs = $5::int, done_pairs = $6::int, outcome_counts = $7::jsonb,
                verification_error_code = CASE WHEN $3 = 'failed' THEN coalesce($4, verification_error_code, 'VERIFICATION_MISMATCH') ELSE verification_error_code END
          WHERE id = $1 AND status IN ('running', 'verifying') AND verifier_attempts = $2`,
        [ctx.runId, ctx.attempt, status, code, numbers.totalPairs, numbers.donePairs, JSON.stringify(numbers.outcomeCounts)]);
      if (updated.rowCount !== 1) throw ownershipLost();
      return status;
    });
  }

  // A failed attempt: the run is claimable again at once; the fifth failed attempt is recorded and the next claim ends the run as failed and rejects what is open.
  async function releaseVerification(ctx, error, { graceful = false } = {}) {
    const code = graceful ? null : errorCodeOf(error);
    return inTransaction(ctx, async (client) => {
      if (!graceful && ctx.attempt >= MAX_ATTEMPTS) {
        await appendAudit(client, { action: 'assessment_run.failed', entityType: 'assessment_run', entityId: ctx.runId, payload: { code, attempts: ctx.attempt, stage: 'verification' } });
      }
      const updated = await client.query(
        `UPDATE assessment_runs SET verifier_heartbeat_at = NULL, last_error_code = coalesce($3, last_error_code), verifier_attempts = CASE WHEN $4::boolean THEN greatest(verifier_attempts - 1, 0) ELSE verifier_attempts END
          WHERE id = $1 AND status IN ('running', 'verifying') AND verifier_attempts = $2`,
        [ctx.runId, ctx.attempt, code, graceful]);
      return updated.rowCount === 1;
    });
  }

  async function processVerification(claim, { signal } = {}) {
    const ctx = { kind: 'assessment', tenantId: claim.tenant_id, runId: claim.run_id, actorId: claim.requested_by, attempt: claim.attempts, binding: runBinding('verification', claim.run_id), lost: false };
    state.current = { kind: 'verification', runId: ctx.runId, since: Date.now() };
    const stopBeat = startHeartbeat(ctx);
    try {
      const run = await begin(ctx);
      log('info', 'verifier.run.started', { runId: ctx.runId, tenantId: ctx.tenantId, attempt: ctx.attempt });
      let waitedMs = 0;
      let coverageChecked = false;
      for (;;) {
        if (ctx.lost) throw ownershipLost();
        if (signal?.aborted) { await releaseVerification(ctx, null, { graceful: true }); return 'released'; }
        const next = await nextChunk(ctx);
        if (next.wait) {
          // The assessor has no chunk ready: this process does not sit on the run, another tenant's run or a freeze may be waiting. The run is claimed again when a chunk is done.
          if (waitedMs >= waitReleaseMs) { await releaseVerification(ctx, null, { graceful: true }); return 'released'; }
          await defaultSleep(WAIT_MS, signal);
          waitedMs += WAIT_MS;
          continue;
        }
        waitedMs = 0;
        if (next.done) {
          await rejectOpenProposals(ctx);
          const outcome = await finishVerification(ctx, next.failed ? 'failed' : 'auto');
          if (outcome === 'succeeded' || outcome === 'incomplete') state.completed += 1; else if (outcome === 'failed') state.failed += 1;
          log(outcome === 'failed' ? 'error' : 'info', `verifier.run.${outcome}`, { runId: ctx.runId });
          return outcome;
        }
        if (!coverageChecked) {
          coverageChecked = true;
          const problem = await coverageProblem(ctx);
          if (problem) { await failForCoverage(ctx, problem); continue; }
        }
        try {
          await verifyChunk(ctx, run, next);
        } catch (error) {
          if (error?.code === CHUNK_STALE) { await returnChunk(ctx, next, error.pairs, error.subjects); continue; }
          if (error?.code !== VERIFICATION_MISMATCH) throw error;
          await recordMismatch(ctx, next, error.details);
        }
      }
    } catch (error) {
      if (error?.code === 'RUN_OWNERSHIP_LOST') { log('warn', 'verifier.run.ownership_lost', { runId: ctx.runId }); return 'lost'; }
      state.failed += 1;
      state.lastErrorCode = errorCodeOf(error);
      log('error', 'verifier.run.failed', { runId: ctx.runId, tenantId: ctx.tenantId, attempt: ctx.attempt, ...describeError(error) });
      await releaseVerification(ctx, error).catch((releaseError) => log('error', 'verifier.run.release_failed', { runId: ctx.runId, ...describeError(releaseError) }));
      return 'failed';
    } finally {
      stopBeat();
      state.current = null;
    }
  }

  // ---- review freezes --------------------------------------------------------------------------------------

  async function finishFreeze(ctx, { status, snapshotId = null, refusal = null }) {
    return inTransaction(ctx, async (client) => {
      await assertOwned(client, ctx);
      if (status === 'succeeded') {
        await appendAudit(client, { action: 'review_freeze_run.completed', entityType: 'review_freeze_run', entityId: ctx.runId, payload: { snapshotId } });
      } else {
        await appendAudit(client, { action: 'review_freeze_run.refused', entityType: 'review_freeze_run', entityId: ctx.runId, payload: { code: refusal.code } });
      }
      const updated = await client.query(
        `UPDATE review_freeze_runs SET status = $3, snapshot_id = $4, refusal_code = $5, refusal_details = $6::jsonb, finished_at = now(), heartbeat_at = now()
          WHERE id = $1 AND status = 'running' AND attempts = $2`,
        [ctx.runId, ctx.attempt, status, snapshotId, refusal?.code ?? null, refusal ? JSON.stringify(refusal.details) : null],
      );
      if (updated.rowCount !== 1) throw ownershipLost();
    });
  }

  async function releaseFreeze(ctx, error, { graceful = false } = {}) {
    const code = graceful ? null : errorCodeOf(error);
    return inTransaction(ctx, async (client) => {
      const last = !graceful && ctx.attempt >= MAX_ATTEMPTS;
      if (last) await appendAudit(client, { action: 'review_freeze_run.failed', entityType: 'review_freeze_run', entityId: ctx.runId, payload: { code, attempts: ctx.attempt } });
      const updated = await client.query(
        `UPDATE review_freeze_runs
            SET status = $3, last_error_code = coalesce($4, last_error_code), finished_at = CASE WHEN $3 = 'failed' THEN now() END,
                attempts = CASE WHEN $5::boolean THEN greatest(attempts - 1, 0) ELSE attempts END, heartbeat_at = now()
          WHERE id = $1 AND status = 'running' AND attempts = $2`,
        [ctx.runId, ctx.attempt, last ? 'failed' : 'queued', code, graceful],
      );
      return updated.rowCount === 1;
    });
  }

  async function processFreezeRun(claim, { signal } = {}) {
    const ctx = { kind: 'freeze', tenantId: claim.tenant_id, runId: claim.run_id, actorId: claim.requested_by, attempt: claim.attempts, binding: runBinding('freeze', claim.run_id), lost: false };
    state.current = { kind: 'freeze', runId: ctx.runId, since: Date.now() };
    const stopBeat = startHeartbeat(ctx);
    try {
      if (signal?.aborted) { await releaseFreeze(ctx, null, { graceful: true }); return 'released'; }
      // A snapshot this job already wrote (the process died between the freeze and the record of it) is the answer; freezing twice would leave two snapshots for one request.
      const earlier = await inTransaction(ctx, async (client) => {
        await assertOwned(client, ctx);
        const found = await client.query(
          `SELECT entity_id FROM audit_events WHERE action = 'review_snapshot.frozen' AND payload ->> 'runId' = $1 ORDER BY occurred_at LIMIT 1`, [ctx.runId]);
        if (found.rowCount) return { snapshotId: found.rows[0].entity_id };
        const active = await client.query(`SELECT 1 FROM assessment_runs WHERE status IN ('queued', 'running', 'verifying') LIMIT 1`);
        if (active.rowCount) return { refusal: { code: 'ASSESSMENT_RUN_ACTIVE', details: { message: 'An assessment run of this tenant is queued, running or being verified; freeze after it has finished.' } } };
        const request = (await client.query('SELECT request FROM review_freeze_runs WHERE id = $1', [ctx.runId])).rows[0].request;
        return { locale: request?.locale ?? 'en' };
      });
      if (earlier.snapshotId) { await finishFreeze(ctx, { status: 'succeeded', snapshotId: earlier.snapshotId }); return 'succeeded'; }
      if (earlier.refusal) { await finishFreeze(ctx, { status: 'refused', refusal: earlier.refusal }); return 'refused'; }
      let frozen;
      try {
        frozen = await freeze(bindRunToPool(pool, ctx.binding), { tenantId: ctx.tenantId, actorId: ctx.actorId }, { locale: earlier.locale });
      } catch (error) {
        if (!isRefusal(error)) throw error;
        await finishFreeze(ctx, { status: 'refused', refusal: { code: error.code, details: { message: String(error.message).slice(0, 500), ...(error.readiness ? { readiness: error.readiness } : {}) } } });
        log('info', 'verifier.freeze.refused', { runId: ctx.runId, code: error.code });
        return 'refused';
      }
      await finishFreeze(ctx, { status: 'succeeded', snapshotId: frozen.id });
      state.completed += 1;
      log('info', 'verifier.freeze.completed', { runId: ctx.runId, snapshotId: frozen.id });
      return 'succeeded';
    } catch (error) {
      if (error?.code === 'RUN_OWNERSHIP_LOST') { log('warn', 'verifier.freeze.ownership_lost', { runId: ctx.runId }); return 'lost'; }
      state.failed += 1;
      state.lastErrorCode = errorCodeOf(error);
      log('error', 'verifier.freeze.failed', { runId: ctx.runId, tenantId: ctx.tenantId, attempt: ctx.attempt, ...describeError(error) });
      await releaseFreeze(ctx, error).catch((releaseError) => log('error', 'verifier.freeze.release_failed', { runId: ctx.runId, ...describeError(releaseError) }));
      return 'failed';
    } finally {
      stopBeat();
      state.current = null;
    }
  }

  // ---- the loop --------------------------------------------------------------------------------------------

  // One pass: claim a run to verify, else a freeze, and work on it to its end. Returns what happened, or null when nothing waited.
  async function tick({ signal } = {}) {
    state.lastPollAt = Date.now();
    const run = (await pool.query('SELECT * FROM claim_openppwr_verification($1::int)', [staleSeconds])).rows[0];
    if (run) { const result = await processVerification(run, { signal }); state.lastJobAt = Date.now(); return { kind: 'verification', runId: run.run_id, result }; }
    const job = freeze ? (await pool.query('SELECT * FROM claim_openppwr_review_freeze_run($1::int)', [staleSeconds])).rows[0] : null;
    if (job) { const result = await processFreezeRun(job, { signal }); state.lastJobAt = Date.now(); return { kind: 'freeze', runId: job.run_id, result }; }
    return null;
  }

  return Object.freeze({ tick, processVerification, processFreezeRun, verifyChunk, releaseVerification, state });
}

export async function runVerifierLoop({ verifier, signal, pollIntervalMs = 1000, errorBackoffMs = 10_000, log = () => {}, sleep = defaultSleep }) {
  while (!signal?.aborted) {
    let worked = null;
    let failed = false;
    try {
      worked = await verifier.tick({ signal });
      failed = worked?.result === 'failed';
    } catch (error) {
      failed = true;
      log('error', 'verifier.loop.error', describeError(error));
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

export function loadVerifierConfig(environment = process.env) {
  if (!environment.OPENPPWR_VERIFIER_DATABASE_URL) throw new TypeError('OPENPPWR_VERIFIER_DATABASE_URL is required.');
  const integer = (name, fallback, minimum, maximum) => {
    const value = environment[name] === undefined || environment[name] === '' ? fallback : Number(environment[name]);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new TypeError(`${name} must be an integer from ${minimum} through ${maximum}.`);
    return value;
  };
  return {
    databaseUrl: environment.OPENPPWR_VERIFIER_DATABASE_URL,
    pollIntervalMs: integer('OPENPPWR_VERIFIER_POLL_INTERVAL_MS', 1000, 50, 60_000),
    staleSeconds: integer('OPENPPWR_VERIFIER_STALE_SECONDS', STALE_SECONDS, 60, 3600),
    healthHost: environment.OPENPPWR_VERIFIER_HEALTH_HOST || '127.0.0.1',
    healthPort: integer('OPENPPWR_VERIFIER_HEALTH_PORT', 3000, 1, 65_535),
    healthStaleMs: integer('OPENPPWR_VERIFIER_HEALTH_STALE_MS', 120_000, 5000, 3_600_000),
  };
}

// A URL is a claim about the principal a pool connects as; `current_user` is the fact.
export async function assertVerifierPrincipal(pool) {
  const [identity] = (await pool.query(
    `SELECT current_user AS role, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
            (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypassrls`)).rows;
  if (identity.role !== 'openppwr_verifier') throw new Error(`OPENPPWR_VERIFIER_DATABASE_URL connects as ${identity.role}, not openppwr_verifier; the separation is not in effect.`);
  if (identity.superuser) throw new Error('The verifier connects as a superuser, which bypasses every boundary in the schema.');
  if (identity.bypassrls) throw new Error('The verifier connects as a role that bypasses row level security.');
}

export function healthSnapshot(state, { staleMs, now = Date.now() }) {
  const polled = state.lastPollAt !== null && now - state.lastPollAt <= staleMs;
  const working = state.current !== null;
  const ready = polled || working;
  return {
    status: ready ? 'ready' : 'unready', ready, role: 'verifier', uptimeMs: now - state.startedAt,
    lastPollAt: state.lastPollAt, lastJobAt: state.lastJobAt, jobsCompleted: state.completed, jobsFailed: state.failed, lastErrorCode: state.lastErrorCode,
    current: state.current ? { kind: state.current.kind, runId: state.current.runId, runningMs: now - state.current.since } : null,
  };
}

export function createHealthServer(state, { staleMs }) {
  return createServer((request, response) => {
    if (request.method !== 'GET') { response.writeHead(404).end(); return; }
    const snapshot = healthSnapshot(state, { staleMs });
    if (request.url === '/health/live') { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ok', live: true, role: 'verifier' })); return; }
    if (request.url === '/health/ready' || request.url === '/health') {
      response.writeHead(snapshot.ready ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify(snapshot));
      return;
    }
    response.writeHead(404).end();
  });
}

export async function main(environment = process.env) {
  const config = loadVerifierConfig(environment);
  const { freezeReviewSnapshot } = await import('./dossier-service.mjs');
  const pool = createPool(config.databaseUrl);
  await assertVerifierPrincipal(pool);
  const log = (level, event, fields = {}) => console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, event, ...fields }));
  const verifier = createVerifier({ pool, log, staleSeconds: config.staleSeconds, freeze: freezeReviewSnapshot });
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort());
  const server = createHealthServer(verifier.state, { staleMs: config.healthStaleMs });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.healthPort, config.healthHost, resolve); });
  log('info', 'verifier.started', { healthPort: config.healthPort });
  await runVerifierLoop({ verifier, signal: controller.signal, pollIntervalMs: config.pollIntervalMs, log });
  server.close();
  await pool.end();
  log('info', 'verifier.stopped');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(JSON.stringify({ level: 'error', event: 'verifier.fatal', ...describeError(error) })); process.exit(1); });
}
