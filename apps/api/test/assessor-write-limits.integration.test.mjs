// The assessor and the verifier as attackers (migrations 114 and 115). Every attempt is made with a plain connection as `openppwr_assessor` or
// `openppwr_verifier`, bound to a job the way the processes bind it, and every refusal has a control that is accepted, so a refusal is the rule and not a
// broken setup. The last tests run the real services: a false value that a taken-over assessor writes is found by the verifier and never becomes valid.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/assessor-write-limits.integration.test.mjs

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { withTenantTransaction } from '@openppwr/database';
import { stableStringify } from '@openppwr/dossier';
import { after, before, test } from 'node:test';
import { drive, request } from './assessment-runs-harness.mjs';
import { RULES, addMarkets, rulePackage, startSubjectHarness } from './assessment-subjects-harness.mjs';

const RULE = 'SUBJ-PACKAGING-RECYCLED';
let h;
let runId;
let otherTenant;

before(async () => {
  h = await startSubjectHarness('api-assessor-limits', { count: 6 });
  otherTenant = (await h.admin('SELECT id FROM tenants WHERE id <> $1 LIMIT 1', [h.tenantId])).rows[0]?.id ?? null;
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  runId = created.body.id;
  await as(h.assessorPool, async (client) => {
    await client.query("UPDATE assessment_runs SET status = 'running', attempts = 1, started_at = now(), heartbeat_at = now() WHERE id = $1", [runId]);
  }, { binding: null });
  await plant(runId, ['PS-001', 'PS-003']);
});
after(async () => { await h?.stop(); });

// The chunks of a run are planned by the assessor's database function (and checked by the verifier); the tests that need a chunk of their own place it as the administrator.
const plant = (id, keys, seq = 0) => h.admin('INSERT INTO assessment_run_chunks (tenant_id, run_id, seq, subject_keys) VALUES ($1, $2, $3, $4::text[])', [h.tenantId, id, seq, keys]);

// One transaction as `pool`'s principal, in the tenant and (unless `binding` is null) in the binding named; rolled back unless `commit`.
async function as(pool, operation, { binding, tenant = null, commit = true } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('openppwr.tenant_id', $1, true)", [tenant ?? h.tenantId]);
    if (binding) await client.query("SELECT set_config('openppwr.assessor_run', $1, true)", [binding]);
    const value = await operation(client);
    await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    return value;
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
}
const assessor = (operation, options = {}) => as(h.assessorPool, operation, { binding: `assessment:${runId}`, ...options });
const verifier = (operation, options = {}) => as(h.verifierPool, operation, { binding: `verification:${runId}`, ...options });
// An attempt leaves nothing behind: it answers the error code, or `accepted`.
const refusedBy = (who) => async (operation, options) => { try { await who(operation, { commit: false, ...options }); } catch (error) { return error.code; } return 'accepted'; };
const refused = refusedBy(assessor);
const refusedAsVerifier = refusedBy(verifier);

const subject = (id) => JSON.stringify({ packagingId: id });
async function propose(client, { id = randomUUID(), packaging = 'PS-001', rule = RULE, version = '1.0.0', evidence = [], run = runId, status = 'proposed', basis = null, tenant = null } = {}) {
  const at = basis ?? (await client.query('SELECT date_trunc(\'milliseconds\', basis_at) AS at FROM assessment_runs WHERE id = $1', [runId])).rows[0].at;
  await client.query(
    `INSERT INTO assessments (tenant_id,id,packaging_id,rule_id,rule_version,input_snapshot,evidence_snapshot,evaluated_by,evaluated_at,run_id,subject_kind,subject,status)
     VALUES ($1,$2,$3,$4,$5,'{}'::jsonb,$6::jsonb,$7,$11,$8,'packaging',$9::jsonb,$10)`,
    [tenant ?? h.tenantId, id, packaging, rule, version, JSON.stringify(evidence), h.actorId, run, subject(packaging), status, at]);
  return id;
}
const result = (client, assessmentId, { outcome = 'FAIL', explanation = [{ checkId: 'recycled', passed: false }], evidenceIds = [] } = {}) =>
  client.query(`INSERT INTO assessment_results (tenant_id,id,assessment_id,outcome,explanation,missing_inputs,missing_evidence,evidence_ids) VALUES ($1,gen_random_uuid(),$2,$3,$4::jsonb,'[]','[]',$5::jsonb)`,
    [h.tenantId, assessmentId, outcome, JSON.stringify(explanation), JSON.stringify(evidenceIds)]);

test('1. the assessor proposes only subjects of its chunks, of its run, under a rule version in force; the subject of a chunk is accepted', async () => {
  assert.equal(await refused((c) => propose(c)), 'accepted', 'control: PS-001 is in the chunk');
  assert.equal(await refused((c) => propose(c, { packaging: 'PS-002' })), '42501', 'outside the chunks');
  assert.equal(await refused((c) => propose(c, { run: null })), '42501', 'no run');
  assert.equal(await refused((c) => propose(c, { status: 'completed' })), '42501', 'a valid assessment cannot be written by the assessor');
  assert.equal(await refused((c) => propose(c, { status: 'superseded' })), '42501', 'a superseded one neither');
  assert.ok(['42501', '23503'].includes(await refused((c) => propose(c, { version: '9.9.9' }))), 'a rule version that does not exist (refused by the guard or by the foreign key, whichever the database reaches first)');
  assert.equal(await refused((c) => propose(c, { basis: new Date(Date.now() - 86_400_000).toISOString() })), '42501', 'an instant of evaluation that is not the basis of the run');
  assert.equal(await refused((c) => propose(c, { tenant: otherTenant ?? randomUUID() })), '42501', 'another tenant');
});

test('2. an evidence reference with a substituted checksum, another version or an unknown file is refused; the real one is accepted', async () => {
  const fileId = randomUUID();
  await h.admin(
    `INSERT INTO evidence_files (tenant_id, id, supplier_id, evidence_type, original_filename, normalized_filename, declared_mime, detected_mime, size_bytes, sha256, storage_key, scan_status, review_status, expires_at, uploaded_by)
     VALUES ($1, $2, 'SUP-1', 'material_declaration', 'a.pdf', 'a.pdf', 'application/pdf', 'application/pdf', 10, repeat('a', 64), $3, 'clean', 'accepted', now() + interval '10 days', $4)`,
    [h.tenantId, fileId, `limits/${fileId}`, h.actorId]);
  const version = (await h.admin('SELECT version FROM evidence_files WHERE tenant_id = $1 AND id = $2', [h.tenantId, fileId])).rows[0].version;
  const ref = (extra = {}) => [{ id: fileId, version, sha256: 'a'.repeat(64), ...extra }];
  assert.equal(await refused((c) => propose(c, { evidence: ref() })), 'accepted', 'control: the reference is the file');
  assert.equal(await refused((c) => propose(c, { evidence: ref({ sha256: 'b'.repeat(64) }) })), '42501', 'substituted checksum');
  assert.equal(await refused((c) => propose(c, { evidence: ref({ version: version + 1 }) })), '42501', 'another version');
  assert.equal(await refused((c) => propose(c, { evidence: [{ id: randomUUID(), version: 1, sha256: 'a'.repeat(64) }] })), '42501', 'unknown file');
  assert.equal(await refused(async (c) => { const id = await propose(c, { evidence: ref() }); await result(c, id, { evidenceIds: [randomUUID()] }); }), '42501', 'a result that names evidence its proposal does not carry');
  assert.equal(await refused(async (c) => { const id = await propose(c); await result(c, id); }), 'accepted', 'control: a result of a proposal');
});

test('3. what a proposal is cannot be changed by the assessor, and the assessor cannot make anything valid, confirm, delete or close', async () => {
  const id = await assessor((c) => propose(c, { packaging: 'PS-003' }));
  assert.equal(await refused((c) => c.query('UPDATE assessments SET confirmed_at = now() WHERE tenant_id = $2 AND id = $1', [id, h.tenantId])), '42501', 'confirmation is the verifier\'s');
  assert.equal(await refused((c) => c.query("UPDATE assessments SET status = 'completed' WHERE tenant_id = $2 AND id = $1", [id, h.tenantId])), '42501', 'proposed to completed');
  assert.equal(await refused((c) => c.query("UPDATE assessments SET status = 'rejected' WHERE tenant_id = $2 AND id = $1", [id, h.tenantId])), '42501', 'proposed to rejected');
  assert.equal(await refused((c) => c.query("UPDATE assessments SET input_snapshot = '{\"x\":1}'::jsonb WHERE tenant_id = $2 AND id = $1", [id, h.tenantId])), '42501', 'the input of a proposal');
  assert.ok(await refused((c) => c.query('DELETE FROM assessments WHERE tenant_id = $2 AND id = $1', [id, h.tenantId])) !== 'accepted', 'delete');
  assert.equal(await refused((c) => c.query('SELECT promote_openppwr_assessment_proposals($1::uuid, $2::jsonb)', [runId, JSON.stringify([{ id, decision: 'completed' }])])), '42501', 'the promotion function is the verifier\'s');
  assert.equal(await refused((c) => c.query("SELECT * FROM claim_openppwr_verification(1)")), '42501', 'the claim of a verification is the verifier\'s');
  assert.equal(await refused((c) => c.query('SELECT * FROM claim_openppwr_review_freeze_run(1)')), '42501', 'the claim of a freeze is the verifier\'s');
});

test('4. the assessor writes no gap, no requirement, no snapshot, no audit event of a run\'s end, and cannot end a run as a success', async () => {
  const gap = (c) => c.query(
    `INSERT INTO gaps (tenant_id,id,packaging_id,rule_id,rule_version,deduplication_key,current_assessment_id,status,history,subject_kind,subject)
     VALUES ($1,'GAP-LIMITS-0','PS-001',$2,'1.0.0','recycled',$3,'open','[]','packaging',$4::jsonb)`, [h.tenantId, RULE, randomUUID(), subject('PS-001')]);
  assert.ok(['42501', '23503'].includes(await refused(gap)) && await refused(gap) !== 'accepted', 'a gap');
  assert.equal(await refused((c) => c.query(
    `INSERT INTO review_snapshots (tenant_id,id,locale,generator_version,frozen_at,frozen_by,snapshot,snapshot_sha256) VALUES ($1,gen_random_uuid(),'en','test',now(),$2,'{}'::jsonb,repeat('0',64))`, [h.tenantId, h.actorId])), '42501', 'a review snapshot');
  assert.equal(await refused((c) => c.query("SELECT event_id FROM append_openppwr_audit_event(NULL, 'assessment_run.completed', 'assessment_run', $1, '{}'::jsonb)", [runId])), '42501', 'the completion event of a run');
  assert.equal(await refused((c) => c.query("UPDATE assessment_runs SET status = 'succeeded', finished_at = now() WHERE id = $1", [runId])), '42501', 'running to succeeded');
  assert.equal(await refused((c) => c.query("UPDATE assessment_runs SET status = 'cancelled', finished_at = now() WHERE id = $1", [runId])), '42501', 'running to cancelled');
  assert.equal(await refused((c) => c.query("UPDATE assessment_runs SET verified_chunks = 99 WHERE id = $1", [runId])), '42501', 'the counters of the verification');
  assert.equal(await refused((c) => c.query("UPDATE assessment_runs SET status = 'verifying' WHERE id = $1", [runId])), 'accepted', 'control: handing the run on is allowed');
  assert.equal(await refused((c) => c.query("SELECT event_id FROM append_openppwr_audit_event(NULL, 'assessment_run.failed', 'assessment_run', $1, '{}'::jsonb)", [runId])), 'accepted', 'control: a failure of its own run is an event of the assessor');
});

test('5. nothing of another tenant and nothing under another binding: the verifier\'s binding does not open the assessor\'s reads', async () => {
  if (otherTenant) {
    assert.equal((await assessor((c) => c.query('SELECT count(*)::int AS n FROM packaging'), { tenant: otherTenant })).rows[0].n, 0, 'a tenant without a running job reads nothing');
  }
  assert.ok((await assessor((c) => c.query('SELECT count(*)::int AS n FROM packaging'))).rows[0].n > 0, 'control: the tenant with a running job reads');
  assert.equal((await as(h.assessorPool, (c) => c.query('SELECT count(*)::int AS n FROM packaging'), { binding: null })).rows[0].n, 0, 'no binding, no read');
  assert.equal((await as(h.assessorPool, (c) => c.query('SELECT count(*)::int AS n FROM packaging'), { binding: `verification:${runId}` })).rows[0].n, 0, 'the binding of a verification is not a running job of the assessor');
  assert.equal(await as(h.assessorPool, (c) => propose(c), { binding: `verification:${runId}`, commit: false }).then(() => 'accepted', (error) => error.code), '42501', 'a proposal under the binding of a verification');
});

// The run is handed to the verifier for the tests below.
test('6. a taken-over verifier alone creates no assessment, promotes only proposals of the run it verifies, and freezes nothing while proposals wait', async () => {
  const id = await assessor(async (c) => { const made = await propose(c); await result(c, made); return made; });
  await assessor((c) => c.query("UPDATE assessment_runs SET status = 'verifying' WHERE id = $1", [runId]));
  const claimed = await as(h.verifierPool, (c) => c.query('SELECT * FROM claim_openppwr_verification(300)'), { binding: null });
  assert.equal(claimed.rows[0]?.run_id, runId, 'control: the verifier claims the run that was handed over');
  const decide = (c, target = id, run = runId) => c.query('SELECT promote_openppwr_assessment_proposals($1::uuid, $2::jsonb) AS n', [run, JSON.stringify([{ id: target, decision: 'completed' }])]);
  assert.equal(await refusedAsVerifier((c) => propose(c, { packaging: 'PS-003' })), '42501', 'the verifier creates no assessment');
  assert.equal(await refusedAsVerifier((c) => decide(c, randomUUID())), '42501', 'a proposal that does not exist');
  assert.equal(await refusedAsVerifier((c) => decide(c, id, randomUUID())), '42501', 'another run');
  assert.equal(await refusedAsVerifier((c) => c.query("UPDATE assessments SET input_snapshot = '{\"x\":1}'::jsonb WHERE tenant_id = $2 AND id = $1", [id, h.tenantId])), '42501', 'a proposal edited in place');
  assert.equal(await refusedAsVerifier((c) => c.query("UPDATE assessments SET status = 'completed' WHERE tenant_id = $2 AND id = $1", [id, h.tenantId])), '42501', 'promotion without the function');
  assert.equal(await refusedAsVerifier((c) => c.query(
    `INSERT INTO review_snapshots (tenant_id,id,locale,generator_version,frozen_at,frozen_by,snapshot,snapshot_sha256) VALUES ($1,gen_random_uuid(),'en','test',now(),$2,'{}'::jsonb,repeat('0',64))`, [h.tenantId, h.actorId]), { binding: `freeze:${runId}` }), '42501', 'a snapshot while a proposal waits (and under no running freeze)');
  assert.equal(await refusedAsVerifier((c) => decide(c)), 'accepted', 'control: the proposal of the verified run is promoted');
  assert.equal(await as(h.assessorPool, (c) => decide(c), { binding: `assessment:${runId}`, commit: false }).then(() => 'accepted', (error) => error.code), '42501', 'the assessor cannot promote');
  // The verifier ends the run: what still waits is rejected, then the run fails (the way out of the state `verifying`).
  await verifier(async (c) => {
    const open = await c.query("SELECT id FROM assessments WHERE run_id = $1 AND status = 'proposed'", [runId]);
    await c.query('SELECT promote_openppwr_assessment_proposals($1::uuid, $2::jsonb)', [runId, JSON.stringify(open.rows.map((row) => ({ id: row.id, decision: 'rejected' })))]);
    await c.query("UPDATE assessment_runs SET status = 'failed', finished_at = now() WHERE id = $1", [runId]);
  });
});

// ---- the real services ------------------------------------------------------------------------------------------------------------------

async function tickUntil(services, kind) {
  for (let pass = 0; pass < 100; pass += 1) {
    const worked = await services[kind].tick();
    if (worked) return worked;
  }
  throw new Error(`the ${kind} found nothing to do`);
}
const stateOf = async (id) => (await h.admin('SELECT status, verification_error_code, last_error_code FROM assessment_runs WHERE id = $1', [id])).rows[0];
const countOf = async (id, status) => (await h.admin('SELECT count(*)::int AS n FROM assessments WHERE tenant_id = $1 AND run_id = $2 AND status = $3', [h.tenantId, id, status])).rows[0].n;

test('7. control: an honest run is proposed, verified and promoted; its assessments are valid only after that', async () => {
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const worked = await tickUntil(services, 'assessor');
  assert.equal(worked.kind, 'assessment');
  assert.equal((await stateOf(created.body.id)).status, 'verifying', 'the assessor ends in verification');
  const proposed = await countOf(created.body.id, 'proposed');
  assert.ok(proposed > 0, 'there are proposals');
  assert.equal(await countOf(created.body.id, 'completed'), 0, 'and nothing valid yet');
  const read = await h.json('/v2/assessments?limit=200');
  assert.ok((read.body.items ?? []).every((item) => item.status !== 'proposed'), 'a proposal is not visible to readers');
  await tickUntil(services, 'verifier');
  assert.equal((await stateOf(created.body.id)).status, 'succeeded');
  assert.equal(await countOf(created.body.id, 'proposed'), 0);
  assert.equal(await countOf(created.body.id, 'completed'), proposed, 'every proposal was promoted');
  services.stop?.();
});

test('8. a false result written by a taken-over assessor (the outcome changed after the honest computation) fails the run, becomes valid nowhere and is audited', async () => {
  const before = (await h.admin("SELECT count(*)::int AS n FROM assessments WHERE tenant_id = $1 AND status = 'completed'", [h.tenantId])).rows[0].n;
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await tickUntil(services, 'assessor');
  // The credential of the assessor can write only proposals; the database administrator stands here for the false value such a process would have written.
  const tampered = await h.admin(
    `UPDATE assessment_results r SET outcome = CASE WHEN r.outcome = 'PASS' THEN 'FAIL' ELSE 'PASS' END
       WHERE r.assessment_id = (SELECT a.id FROM assessments a WHERE a.run_id = $1 AND a.status = 'proposed' ORDER BY a.id LIMIT 1) RETURNING r.assessment_id`, [created.body.id]);
  assert.equal(tampered.rowCount, 1, 'control: a result was falsified');
  await tickUntil(services, 'verifier');
  const state = await stateOf(created.body.id);
  assert.equal(state.status, 'failed');
  assert.equal(state.verification_error_code, 'VERIFICATION_MISMATCH');
  assert.equal((await h.admin('SELECT status FROM assessments WHERE id = $1', [tampered.rows[0].assessment_id])).rows[0].status, 'rejected', 'the falsified result is rejected, not valid');
  assert.equal((await h.admin("SELECT count(*)::int AS n FROM assessments a JOIN assessment_run_chunks c ON c.run_id = a.run_id WHERE a.run_id = $1 AND a.status = 'completed' AND c.verification_status <> 'verified' AND (CASE WHEN a.subject_kind IN ('packaging','packaging_market') THEN a.packaging_id ELSE a.subject_kind || chr(31) || openppwr_subject_key(a.subject_kind, a.subject) END) = ANY (c.subject_keys)", [created.body.id])).rows[0].n, 0, 'nothing of a chunk that was not verified is valid');
  assert.equal(await countOf(created.body.id, 'proposed'), 0, 'no proposal waits');
  const after = (await h.admin("SELECT count(*)::int AS n FROM assessments WHERE tenant_id = $1 AND status = 'completed'", [h.tenantId])).rows[0].n;
  assert.equal(after, before, 'the assessments in force are those of before the run');
  const events = (await h.admin("SELECT action FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 ORDER BY sequence", [h.tenantId, created.body.id])).rows.map((row) => row.action);
  assert.ok(events.includes('assessment_run.verification_failed'), `the audit chain names the failure: ${events}`);
  const frozen = await h.json('/v2/review-freeze-runs', { method: 'POST', as: 'compliance_manager', body: {} });
  assert.equal(frozen.status, 202, 'control: a freeze can still be requested');
});

// What an assessor that claims "the data changed" gets: nothing. The verifier computes its own input; another input than the proposal's returns the chunk to be computed again, a
// limited number of times, and promotes nothing of it.
// The subjects an honest plan of the run holds, computed the way the verifier computes them.
async function honestPlanKeys(id) {
  const { computeRunPlan } = await import('../src/run-plan.mjs');
  const { loadRulesInForce } = await import('../src/assessment-service.mjs');
  const client = await h.assessorPool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('openppwr.tenant_id', $1, true)", [h.tenantId]);
    await client.query("SELECT set_config('openppwr.assessor_run', $1, true)", ['assessment:' + id]);
    const run = (await client.query('SELECT * FROM assessment_runs WHERE id = $1', [id])).rows[0];
    const plan = await computeRunPlan(client, { tenantId: h.tenantId, run, loadRules: loadRulesInForce });
    await client.query('ROLLBACK');
    return plan.chunks.flat();
  } finally { client.release(); }
}

async function fabricateRound(id, { first = false, planKeys = null } = {}) {
  await as(h.assessorPool, async (c) => {
    if (first) {
      await c.query("UPDATE assessment_runs SET status = 'running', attempts = 1, started_at = now(), heartbeat_at = now() WHERE id = $1", [id]);
    } else {
      const claimed = await c.query('SELECT * FROM claim_openppwr_assessment_run()');
      assert.equal(claimed.rows[0]?.run_id, id, 'the returned run is claimed again by the assessor');
    }
  }, { binding: null });
  if (first) await plant(id, planKeys ?? await honestPlanKeys(id));
  await as(h.assessorPool, async (c) => {
    const at = (await c.query("SELECT date_trunc('milliseconds', basis_at) AS at FROM assessment_runs WHERE id = $1", [id])).rows[0].at;
    const made = randomUUID();
    await c.query(
      `INSERT INTO assessments (tenant_id,id,packaging_id,rule_id,rule_version,input_snapshot,evidence_snapshot,evaluated_by,evaluated_at,run_id,subject_kind,subject,status)
       VALUES ($1,$2,'PS-001',$3,'1.0.0','{"recycledContentPercent":99}'::jsonb,'[]'::jsonb,$4,$5,$6,'packaging',$7::jsonb,'proposed')`, [h.tenantId, made, RULE, h.actorId, at, id, subject('PS-001')]);
    await result(c, made, { outcome: 'PASS', explanation: [{ checkId: 'recycled', passed: true }] });
    await c.query("UPDATE assessment_run_chunks SET status = 'done', finished_at = now() WHERE run_id = $1 AND seq = 0", [id]);
    await c.query("UPDATE assessment_runs SET status = 'verifying' WHERE id = $1", [id]);
  }, { binding: `assessment:${id}` });
}
const falsePass = async (id) => (await h.admin("SELECT count(*)::int AS n FROM assessments WHERE tenant_id = $1 AND run_id = $2 AND status IN ('completed','proposed') AND input_snapshot ->> 'recycledContentPercent' = '99'", [h.tenantId, id])).rows[0].n;
const finishRun = async (services, id) => {
  for (let pass = 0; pass < 200 && !['succeeded', 'incomplete', 'failed'].includes((await stateOf(id)).status); pass += 1) { if (!(await services.tick())) break; }
  return stateOf(id);
};

test('9. an assessor that says "the data changed" without a change on record fails the run: nothing false is valid, the failure is audited (S20b-04)', async () => {
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  await fabricateRound(id, { first: true });
  await tickUntil(services, 'verifier');
  const state = await stateOf(id);
  assert.equal(state.status, 'failed', JSON.stringify(state));
  assert.equal(state.verification_error_code, 'VERIFICATION_MISMATCH', 'a changed input with no change on record is a falsification, not a change');
  assert.equal(await falsePass(id), 0, 'the false PASS is rejected, not valid');
  const events = (await h.admin('SELECT action, payload FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 ORDER BY sequence', [h.tenantId, id])).rows;
  const failure = events.find((event) => event.action === 'assessment_run.verification_failed');
  assert.ok(failure, `the audit chain names the failure: ${events.map((event) => event.action)}`);
  assert.equal(failure.payload.reason, 'STALE_WITHOUT_CHANGE');
  // control: the same chunk with a real change on record is a change (case 9c)
});

// A real edit of a packaging, made by somebody else than the assessor, between the assessor's computation and the verifier's: the change log has it.
const realEdit = (pct) => h.admin("UPDATE packaging SET recycled_content_pct = $2 WHERE tenant_id = $1 AND id = 'PS-001'", [h.tenantId, pct]);

test('9d. a chunk plan that leaves a subject out fails the run: the verifier computes the subjects itself (S20b-03)', async () => {
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  await fabricateRound(id, { first: true, planKeys: ['PS-001'] });
  await tickUntil(services, 'verifier');
  const state = await stateOf(id);
  assert.equal(state.status, 'failed', JSON.stringify(state));
  assert.equal(state.verification_error_code, 'VERIFICATION_MISMATCH');
  const failure = (await h.admin("SELECT payload FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'assessment_run.verification_failed'", [h.tenantId, id])).rows[0];
  assert.equal(failure?.payload.reason, 'CHUNK_COVERAGE', JSON.stringify(failure));
  assert.ok(failure.payload.missing > 0);
});

test('9b. the data keeps changing under the run: after the limit the pair stays as it was and the run ends INCOMPLETE, listing the packaging; readiness blocks (S20b-04)', async () => {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  const services = h.assessor();
  await tickUntil(services, 'assessor');
  for (let round = 0; round < 3; round += 1) {
    await realEdit(20 + round);
    await tickUntil(services, 'verifier');
    if (round < 2) {
      assert.equal((await stateOf(id)).status, 'queued', `round ${round}: the chunk was returned`);
      await tickUntil(services, 'assessor');
    }
  }
  const state = await stateOf(id);
  assert.equal(state.status, 'incomplete', JSON.stringify(state));
  assert.equal(await falsePass(id), 0, 'nothing false is valid');
  const counts = (await h.admin('SELECT verification_counts FROM assessment_runs WHERE id = $1', [id])).rows[0].verification_counts;
  assert.ok(counts.stalePairs >= 1, JSON.stringify(counts));
  const shown = await h.json(`/v2/assessment-runs/${id}`, { as: 'tenant_admin' });
  assert.equal(shown.body.status, 'incomplete');
  assert.ok(shown.body.verification.staleSubjects.some((entry) => entry.packagingId === 'PS-001'), JSON.stringify(shown.body.verification));
  const { readiness, error } = await readinessOf();
  assert.equal(readiness.incompleteRun?.runId, id, 'readiness names the incomplete run');
  assert.ok(['READY_FOR_REVIEW_INCOMPLETE', 'READY_FOR_REVIEW_BLOCKED'].includes(error), error);
});

test('9c. the data really changes once while the run is computed: the chunk is computed again on the new data and the new value is the valid one', async () => {
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  await tickUntil(services, 'assessor');
  await realEdit(7);
  const state = await finishRun(services, id);
  assert.equal(state.status, 'succeeded', JSON.stringify(state));
  assert.equal(state.verification_error_code, null);
  const valid = (await h.admin("SELECT input_snapshot ->> 'recycledContentPct' AS pct FROM assessments WHERE tenant_id = $1 AND run_id = $2 AND subject_key = 'PS-001' AND rule_id = $3 AND status = 'completed'", [h.tenantId, id, RULE])).rows;
  assert.equal(valid.length, 1);
  assert.equal(valid[0].pct, '7', 'the valid assessment is about the data as it is now');
  const chunk = (await h.admin('SELECT max(recomputes)::int AS recomputes FROM assessment_run_chunks WHERE run_id = $1', [id])).rows[0];
  assert.ok(chunk.recomputes >= 1, 'a chunk was returned once');
});

test('10. one bad row hidden among good ones in the same statement refuses the whole statement (proposals and results)', async () => {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  const asRun = (operation, options = {}) => as(h.assessorPool, operation, { binding: `assessment:${id}`, ...options });
  await as(h.assessorPool, async (c) => {
    await c.query("UPDATE assessment_runs SET status = 'running', attempts = 1, started_at = now(), heartbeat_at = now() WHERE id = $1", [id]);
  }, { binding: null });
  await plant(id, ['PS-001', 'PS-003']);
  const many = (rows) => (c) => c.query(
    `INSERT INTO assessments (tenant_id,id,packaging_id,rule_id,rule_version,input_snapshot,evidence_snapshot,evaluated_by,evaluated_at,run_id,subject_kind,subject,status)
     SELECT $1, r.id, r.packaging, $2, '1.0.0', '{}'::jsonb, '[]'::jsonb, $3, (SELECT date_trunc('milliseconds', basis_at) FROM assessment_runs WHERE id = $4), $4, 'packaging', jsonb_build_object('packagingId', r.packaging), 'proposed'
       FROM jsonb_to_recordset($5::jsonb) AS r(id uuid, packaging text)`, [h.tenantId, RULE, h.actorId, id, JSON.stringify(rows)]);
  const foreign = (await h.admin('SELECT a.id FROM assessments a WHERE a.tenant_id = $1 AND a.run_id IS DISTINCT FROM $2 AND NOT EXISTS (SELECT 1 FROM assessment_results r WHERE r.tenant_id = a.tenant_id AND r.assessment_id = a.id) LIMIT 1', [h.tenantId, id])).rows[0].id;
  const attempt = async (operation) => { try { await asRun(operation, { commit: false }); return 'accepted'; } catch (error) { return error.code; } };
  const good = [{ id: randomUUID(), packaging: 'PS-001' }, { id: randomUUID(), packaging: 'PS-003' }];
  assert.equal(await attempt(many(good)), 'accepted', 'control: two proposals of the chunk in one statement');
  assert.equal(await attempt(many([...good, { id: randomUUID(), packaging: 'PS-002' }])), '42501', 'a subject outside the chunk hidden among good rows');
  assert.equal(await attempt(many([{ id: randomUUID(), packaging: 'PS-002' }, ...good])), '42501', 'the same, first');
  // Results: two proposals with results in one statement; one result for an assessment of another run among them.
  const resultsOf = (ids) => (c) => c.query(
    `INSERT INTO assessment_results (tenant_id,id,assessment_id,outcome,explanation,missing_inputs,missing_evidence,evidence_ids)
     SELECT $1, gen_random_uuid(), x::uuid, 'FAIL', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb FROM unnest($2::text[]) AS x`, [h.tenantId, ids]);
  assert.equal(await attempt(async (c) => { await many(good)(c); await resultsOf(good.map((row) => row.id))(c); }), 'accepted', 'control: two results in one statement');
  assert.equal(await attempt(async (c) => { await many(good)(c); await resultsOf([...good.map((row) => row.id), foreign])(c); }), '42501', 'a result of an assessment that is not a proposal of this run hidden among good ones');
});

// ---- review S20b: one case per scenario ---------------------------------------------------------------------------------------------------

// What earlier cases left queued or running is run to its end by the real services, so that each case starts on a free tenant.
async function clear() {
  const services = h.assessor();
  await h.admin("UPDATE assessment_runs SET heartbeat_at = now() - interval '1 hour' WHERE tenant_id = $1 AND status = 'running'", [h.tenantId]);
  // a case that claimed a verification itself and stopped leaves it claimed
  await h.admin("UPDATE assessment_runs SET verifier_heartbeat_at = now() - interval '1 hour' WHERE tenant_id = $1 AND status IN ('running', 'verifying') AND verifier_heartbeat_at IS NOT NULL", [h.tenantId]);
  for (let pass = 0; pass < 300; pass += 1) {
    const active = (await h.admin("SELECT (SELECT count(*) FROM assessment_runs WHERE tenant_id = $1 AND status IN ('queued','running','verifying')) + (SELECT count(*) FROM review_freeze_runs WHERE tenant_id = $1 AND status IN ('queued','running')) AS n", [h.tenantId])).rows[0].n;
    if (Number(active) === 0) return;
    await services.tick();
  }
  throw new Error('the tenant was not cleared');
}

test('S20b-02. neither service changes or deletes an evidence requirement: a superseded one cannot be set back to required (S20c-02)', async () => {
  await clear();
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  await tickUntil(services, 'assessor');
  assert.equal((await stateOf(id)).status, 'verifying');
  // The verifier claims the run (its heartbeat starts); what follows is what its credential can do inside the job.
  assert.equal((await h.verifierPool.query('SELECT run_id FROM claim_openppwr_verification()')).rows[0]?.run_id, id);
  const verifier = (operation, options = {}) => as(h.verifierPool, operation, { binding: `verification:${id}`, ...options });
  const assessor = (operation, options = {}) => as(h.assessorPool, operation, { binding: `assessment:${id}`, ...options });
  const refusedAsVerifier = refusedBy(verifier);
  const refused = refusedBy(assessor);
  const requirement = randomUUID();
  await h.admin(`INSERT INTO evidence_requirements (tenant_id, id, packaging_id, supplier_id, evidence_type, rule_id, rule_version, status) VALUES ($1, $2, 'PS-001', 'SUP-1', 'recycled_content', $3, '1.0.0', 'required')`, [h.tenantId, requirement, RULE]);
  const change = (sql, params = []) => async (c) => { const r = await c.query(sql, [requirement, ...params]); if (!r.rowCount) throw Object.assign(new Error('no row'), { code: 'NOROW' }); return r; };
  await h.admin("UPDATE evidence_requirements SET status = 'superseded' WHERE id = $1", [requirement]);
  assert.equal(await refusedAsVerifier(change("UPDATE evidence_requirements SET status = 'required' WHERE id = $1")), '42501', 'the file of a previous supplier does not count again by the verifier\'s hand');
  assert.equal((await h.admin('SELECT status FROM evidence_requirements WHERE id = $1', [requirement])).rows[0].status, 'superseded', 'control: the requirement is as the application left it');
  assert.equal(await refusedAsVerifier(change("UPDATE evidence_requirements SET supplier_id = 'OTHER' WHERE id = $1")), '42501', 'the supplier of a requirement is not the verifier\'s to change');
  assert.equal(await refusedAsVerifier(change("UPDATE evidence_requirements SET rule_version = '9.9.9' WHERE id = $1")), '42501', 'nor its rule version');
  assert.equal(await refusedAsVerifier(change("UPDATE evidence_requirements SET status = 'satisfied', evidence_type = 'x' WHERE id = $1")), '42501', 'a status change does not carry another column with it');
  assert.equal(await refusedAsVerifier(change('DELETE FROM evidence_requirements WHERE id = $1')), '42501', 'a requirement is not deleted');
  assert.equal(await refused(change("UPDATE evidence_requirements SET status = 'satisfied' WHERE id = $1")), '42501', 'the assessor does not touch a requirement');
  assert.equal(await refused((c) => c.query(`INSERT INTO evidence_requirements (tenant_id, id, packaging_id, supplier_id, evidence_type, rule_id, rule_version) VALUES ($1, gen_random_uuid(), 'PS-002', 'SUP-1', 'recycled_content', $2, '1.0.0')`, [h.tenantId, RULE])), '42501', 'nor creates one');
  await h.admin("UPDATE assessment_runs SET verifier_heartbeat_at = now() - interval '1 hour' WHERE id = $1", [id]);
  await tickUntil(services, 'verifier');
});

test('S20b-03. the assessor cannot write the chunks of a run, nor plan twice; the plan function accepts the honest plan once', async () => {
  await clear();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  await as(h.assessorPool, (c) => c.query("UPDATE assessment_runs SET status = 'running', attempts = 1, started_at = now(), heartbeat_at = now() WHERE id = $1", [id]), { binding: null });
  const own = (operation) => refusedBy((c, o) => as(h.assessorPool, c, { binding: `assessment:${id}`, ...o }))(operation);
  assert.equal(await own((c) => c.query("INSERT INTO assessment_run_chunks (tenant_id, run_id, seq, subject_keys) VALUES ($1, $2, 0, ARRAY['PS-001'])", [h.tenantId, id])), '42501', 'the assessor writes no chunk directly');
  const plan = (keys) => (c) => c.query('SELECT plan_openppwr_run_chunks($1::uuid, $2::jsonb)', [id, JSON.stringify([{ seq: 0, keys }])]);
  assert.equal(await own(plan(['PS-001', 'PS-002'])), 'accepted', 'control: the function plans a run');
  await as(h.assessorPool, plan(['PS-001', 'PS-002']), { binding: `assessment:${id}` });
  assert.equal(await own(plan(['PS-003'])), '42501', 'a run is planned once');
  await as(h.assessorPool, (c) => c.query("UPDATE assessment_runs SET status = 'failed', finished_at = now() WHERE id = $1", [id]), { binding: `assessment:${id}` }).catch(() => {});
  await h.admin("UPDATE assessment_runs SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'running'", [id]).catch(() => {});
});

test('S20b-01. the verifier writes a snapshot only into a freeze job it holds: none bound, a run binding or a queued job are refused', async () => {
  const insert = (c) => c.query("INSERT INTO review_snapshots (tenant_id,id,locale,generator_version,frozen_at,frozen_by,snapshot,snapshot_sha256) VALUES ($1,gen_random_uuid(),'en','test',now(),$2,'{}'::jsonb,repeat('0',64))", [h.tenantId, h.actorId]);
  assert.equal(await refusedAsVerifier(insert), '42501', 'bound to a verification run: no snapshot');
  assert.equal(await refusedBy((c, o) => as(h.verifierPool, c, { binding: `freeze:${randomUUID()}`, ...o }))(insert), '42501', 'bound to a freeze job that does not exist');
  assert.equal(await refusedBy((c, o) => as(h.verifierPool, c, { binding: null, ...o }))(insert), '42501', 'bound to nothing');
});

test('S20b-07. a statement that changes the tenant midway reads nothing of the other tenant', async () => {
  await clear();
  const other = randomUUID();
  await h.admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [other, `s20b-${other.slice(0, 8)}`, 'Other tenant (fictional)', 'Synthetic']);
  await h.admin("INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'O-SUP','Other supplier')", [other]);
  await h.admin("INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'O-PKG','Other','sales','DE','O-SUP')", [other]);
  const created = await request(h, { kind: 'full' });
  const id = created.body.id;
  await as(h.assessorPool, (c) => c.query("UPDATE assessment_runs SET status = 'running', attempts = 1, started_at = now(), heartbeat_at = now() WHERE id = $1", [id]), { binding: null });
  const midway = (tenant, whose) => (c) => c.query(`WITH switch AS (SELECT set_config('openppwr.tenant_id', $1, true) AS t) SELECT count(*) FILTER (WHERE packaging.tenant_id = $2)::int AS n FROM packaging, switch`, [tenant, whose]);
  const own = (await as(h.assessorPool, midway(h.tenantId, h.tenantId), { binding: `assessment:${id}`, commit: false })).rows[0].n;
  const foreign = (await as(h.assessorPool, midway(other, other), { binding: `assessment:${id}`, commit: false })).rows[0].n;
  assert.ok(own > 0, 'control: the same statement shape reads the own tenant');
  assert.equal(foreign, 0, 'the job of one tenant reads nothing of another, however the setting changes inside the statement');
  assert.equal((await h.admin("SELECT count(*)::int AS n FROM packaging WHERE tenant_id = $1", [other])).rows[0].n, 1, 'control: the other tenant has a packaging');
  await h.admin("UPDATE assessment_runs SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'running'", [id]).catch(() => {});
});

test('S20b-05. the numbers of a run are the verifier\'s: a falsified count of the assessor is overwritten by what the verifier computed', async () => {
  await clear();
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  await tickUntil(services, 'assessor');
  await h.admin(`UPDATE assessment_runs SET outcome_counts = '{"PASS": 999999}'::jsonb, done_pairs = 999999 WHERE id = $1`, [id]);
  await tickUntil(services, 'verifier');
  const state = (await h.admin('SELECT status, outcome_counts, done_pairs, total_pairs FROM assessment_runs WHERE id = $1', [id])).rows[0];
  assert.equal(state.status, 'succeeded');
  assert.notEqual(state.outcome_counts.PASS, 999999, JSON.stringify(state));
  const results = (await h.admin("SELECT count(*)::int AS n FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id WHERE a.run_id = $1 AND a.status = 'completed'", [id])).rows[0].n;
  const counted = Object.entries(state.outcome_counts).filter(([key]) => !['skipped', 'confirmed'].includes(key)).reduce((sum, [, value]) => sum + value, 0);
  assert.equal(counted, results, `the screen shows what is stored: ${JSON.stringify(state)}`);
  assert.equal(state.done_pairs, state.total_pairs);
});

test('S20b-06. a run whose chunk can never be processed ends failed after the attempts and leaves the next request free', async () => {
  await clear();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  const failing = h.assessor({ evaluateChunk: async () => { throw Object.assign(new Error('never'), { code: 'NEVER' }); } });
  for (let pass = 0; pass < 12 && !['failed'].includes((await stateOf(id)).status); pass += 1) { await failing.tick(); }
  assert.equal((await stateOf(id)).status, 'failed', JSON.stringify(await stateOf(id)));
  const next = await request(h, { kind: 'full' });
  assert.equal(next.status, 202, 'control: the tenant is not stuck behind the failed run');
  const honest = h.assessor();
  const done = await finishRun(honest, next.body.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done));
});

test('S20b-06b. a claim that meets a run with its attempts used up ends that run as failed and does not raise: the queue behind it is not stopped', async () => {
  await clear();
  const exhausted = (await request(h, { kind: 'full' })).body.id;
  await as(h.assessorPool, (c) => c.query('SELECT * FROM claim_openppwr_assessment_run()'), { binding: null });
  await h.admin("UPDATE assessment_runs SET attempts = 5, heartbeat_at = now() - interval '1 hour' WHERE id = $1", [exhausted]);
  let outcome = 'returned';
  try { await as(h.assessorPool, (c) => c.query('SELECT * FROM claim_openppwr_assessment_run()'), { binding: null }); } catch (error) { outcome = `raised ${error.code}`; }
  assert.equal(outcome, 'returned', 'the claim does not raise on a used-up run');
  assert.equal((await stateOf(exhausted)).status, 'failed', 'the used-up run ends failed');
  const next = await request(h, { kind: 'full' });
  assert.equal(next.status, 202, 'control: the tenant can ask again');
  const done = await finishRun(h.assessor(), next.body.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done));
});

test('S20b-01b. the verifier cannot set a freeze job to running by itself, nor write a snapshot into a job it did not claim', async () => {
  await clear();
  const created = await h.json('/v2/review-freeze-runs', { method: 'POST', as: 'compliance_manager', body: {} });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  const viaFreeze = (operation, options = {}) => as(h.verifierPool, operation, { binding: `freeze:${id}`, ...options });
  const attempt = refusedBy(viaFreeze);
  assert.equal(await attempt((c) => c.query("UPDATE review_freeze_runs SET status = 'running', attempts = 1, started_at = now(), heartbeat_at = now() WHERE id = $1", [id])), '42501', 'a queued job is claimed by the claim function, not by an update');
  const insert = (c) => c.query("INSERT INTO review_snapshots (tenant_id,id,locale,generator_version,frozen_at,frozen_by,snapshot,snapshot_sha256) VALUES ($1,gen_random_uuid(),'en','test',now(),$2,'{}'::jsonb,repeat('0',64))", [h.tenantId, h.actorId]);
  assert.equal(await attempt(insert), '42501', 'no snapshot into a job nobody claimed');
  await h.admin("UPDATE review_freeze_runs SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status = 'queued'", [id]).catch(() => {});
});

// ---- review S20c ------------------------------------------------------------------------------------------------------------------------

// As the application reads it (the verifier reads nothing outside a job).
const readinessOf = async () => {
  const { reviewReadiness, readinessError } = await import('../src/review-readiness.mjs');
  const readiness = await withTenantTransaction(h.pool, { tenantId: h.tenantId, actorId: h.actorId }, (client) => reviewReadiness(client, {}));
  return { readiness, error: readinessError(readiness) };
};

test('S20c-04. a packaging recorded while the run is computed does not fail the run: it belongs to the next one', async () => {
  await clear();
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  await tickUntil(services, 'assessor');
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct) VALUES ($1,'PS-IMPORTED-LATE','late','sales','DE','SUP-1',40)`, [h.tenantId]);
  await tickUntil(services, 'verifier');
  const state = await stateOf(id);
  assert.equal(state.status, 'succeeded', JSON.stringify(state));
  assert.equal(state.verification_error_code, null, 'no alarm of forgery for an import');
  assert.equal((await h.admin("SELECT count(*)::int AS n FROM assessments WHERE tenant_id = $1 AND run_id = $2 AND packaging_id = 'PS-IMPORTED-LATE'", [h.tenantId, id])).rows[0].n, 0, 'the late packaging is not part of this run');
  // control: the next run takes it
  const next = await request(h, { kind: 'full' });
  const done = await finishRun(services, next.body.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done));
  assert.ok((await h.admin("SELECT count(*)::int AS n FROM assessments WHERE tenant_id = $1 AND run_id = $2 AND packaging_id = 'PS-IMPORTED-LATE' AND status = 'completed'", [h.tenantId, next.body.id])).rows[0].n > 0, 'the next run assesses it');
});

test('S20c-03a. a run without a single chunk, and a run with a proposal taken out, both fail and make nothing valid', async () => {
  await clear();
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  const id = created.body.id;
  await tickUntil(services, 'assessor');
  await h.admin('DELETE FROM assessment_run_chunks WHERE run_id = $1', [id]).catch(() => {});
  await tickUntil(services, 'verifier');
  const state = await stateOf(id);
  assert.equal(state.status, 'failed', JSON.stringify(state));
  assert.equal(await countOf(id, 'completed'), 0, 'nothing of a run without chunks is valid');

  await clear();
  // The input of PS-002 differs from the valid assessment on record, so the pair cannot be confirmed: without a proposal it has nothing to be promoted from.
  await h.admin("UPDATE packaging SET recycled_content_pct = 11 WHERE tenant_id = $1 AND id = 'PS-002'", [h.tenantId]);
  const second = await request(h, { kind: 'full' });
  await tickUntil(services, 'assessor');
  const victim = (await h.admin("SELECT id FROM assessments WHERE run_id = $1 AND status = 'proposed' AND packaging_id = 'PS-002' AND rule_id = $2 LIMIT 1", [second.body.id, RULE])).rows[0]?.id;
  assert.ok(victim, 'control: a proposal exists');
  await h.admin('DELETE FROM assessment_results WHERE assessment_id = $1', [victim]);
  await h.admin('DELETE FROM assessments WHERE id = $1', [victim]);
  await tickUntil(services, 'verifier');
  const missing = await stateOf(second.body.id);
  assert.equal(missing.status, 'failed', `a pair without a proposal is not passed over: ${JSON.stringify(missing)}`);
  assert.equal((await h.admin("SELECT count(*)::int AS n FROM assessments WHERE run_id = $1 AND status = 'completed' AND packaging_id = 'PS-002' AND rule_id = $2", [second.body.id, RULE])).rows[0].n, 0, 'the pair without a proposal is valid nowhere');
});

test('S20c-05. a successful run of another packaging does not lift the block of an incomplete run; a full run does', async () => {
  await clear();
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  const id = created.body.id;
  await tickUntil(services, 'assessor');
  for (let round = 0; round < 3; round += 1) {
    await realEdit(30 + round);
    await tickUntil(services, 'verifier');
    if (round < 2) await tickUntil(services, 'assessor');
  }
  assert.equal((await stateOf(id)).status, 'incomplete');
  assert.equal((await readinessOf()).readiness.incompleteRun?.runId, id, 'control: blocked after the incomplete run');
  const other = await request(h, { kind: 'selection', packagingIds: ['PS-003'] });
  assert.equal(other.status, 202, JSON.stringify(other.body));
  const otherDone = await finishRun(services, other.body.id);
  assert.equal(otherDone.status, 'succeeded', JSON.stringify(otherDone));
  assert.equal((await readinessOf()).readiness.incompleteRun?.runId, id, 'a run of another packaging leaves the block');
  const full = await request(h, { kind: 'full' });
  assert.equal((await finishRun(services, full.body.id)).status, 'succeeded');
  assert.equal((await readinessOf()).readiness.incompleteRun, null, 'a full run lifts it');
});

test('S20c-06. a rejected run carries the numbers of the verifier and cause, never those of the assessor: audit event, row and API', async () => {
  await clear();
  const services = h.assessor();
  const created = await request(h, { kind: 'full' });
  const id = created.body.id;
  await tickUntil(services, 'assessor');
  await h.admin(`UPDATE assessment_runs SET outcome_counts = '{"PASS": 999999}'::jsonb, done_pairs = 999999 WHERE id = $1`, [id]);
  await h.admin(`UPDATE assessment_results r SET outcome = CASE WHEN r.outcome = 'PASS' THEN 'FAIL' ELSE 'PASS' END WHERE r.assessment_id = (SELECT a.id FROM assessments a WHERE a.run_id = $1 AND a.status = 'proposed' ORDER BY a.id LIMIT 1)`, [id]);
  await tickUntil(services, 'verifier');
  assert.equal((await stateOf(id)).status, 'failed');
  const event = (await h.admin("SELECT payload FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'assessment_run.failed'", [h.tenantId, id])).rows[0];
  assert.ok(event, 'the failure is audited');
  assert.notEqual(event.payload.donePairs, 999999, JSON.stringify(event.payload));
  assert.notEqual(event.payload.outcomeCounts?.PASS, 999999);
  assert.equal(event.payload.reportedByAssessor?.donePairs, 999999, 'what the assessor reported is marked as reported');
  const row = (await h.admin('SELECT total_pairs, done_pairs, outcome_counts, verification_error_code FROM assessment_runs WHERE id = $1', [id])).rows[0];
  assert.notEqual(row.done_pairs, 999999, 'the stored row does not keep the falsified number');
  assert.notEqual(row.outcome_counts.PASS, 999999);
  assert.equal(row.verification_error_code, 'VERIFICATION_MISMATCH', 'the cause is always written');
  const shown = (await h.json(`/v2/assessment-runs/${id}`, { as: 'tenant_admin' })).body;
  assert.notEqual(shown.donePairs, 999999);
  assert.equal(shown.verification.errorCode, 'VERIFICATION_MISMATCH', 'the screen can name the cause');
});

// ---- review S20d: what the credential of the verifier alone can change -------------------------------------------------------------
//
// These cases run on a tenant that is ready for a review (every result passes), so that each block of the freeze is the one the case names. The attacker holds the
// password of the verifier and the public code, nothing else; the assessor is honest.

const rows = async (sql, params = []) => (await h.admin(sql, params)).rows;
const runFull = async () => {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const done = await finishRun(h.assessor(), created.body.id);
  return { id: created.body.id, ...done };
};
const setRecycled = (pct, id = 'PS-001') => h.admin("UPDATE packaging SET recycled_content_pct = $2 WHERE tenant_id = $1 AND id = $3", [h.tenantId, pct, id]);
const currentOutcome = async (id = 'PS-001') => (await rows("SELECT a.id, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id WHERE a.tenant_id = $1 AND a.packaging_id = $2 AND a.subject_kind = 'packaging' AND a.rule_id = $3 AND a.status = 'completed'", [h.tenantId, id, RULE]))[0];
const attempted = async (operation) => { try { await operation(); return 'accepted'; } catch (error) { return error.code; } };

test('S20d-00. a tenant that is ready for a review (setup of the cases below)', async () => {
  await h.stop();
  h = await startSubjectHarness('api-verifier-limits', { rules: [RULES.operatorMarket, RULES.packaging, RULES.fixtureSuccessor], status: 'registered', count: 3 });
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,origin,recorded_by) SELECT $1,gen_random_uuid(),id,'DE','first_market',DATE '2026-09-01','recorded',$2 FROM packaging WHERE id LIKE 'PKG-%'`, [h.tenantId, h.actorId]);
  await h.admin(`INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,identified_by_data_carrier,recorded_by) SELECT $1,gen_random_uuid(),m.packaging_id,m.id,'DE',$3,true,$2 FROM packaging_markets m WHERE m.tenant_id=$1 AND m.packaging_id LIKE 'PKG-%'`, [h.tenantId, h.actorId, h.operators.producer]);
  await h.admin('UPDATE packaging SET recycled_content_pct = 35 WHERE tenant_id = $1', [h.tenantId]);
  assert.equal((await runFull()).status, 'succeeded');
  assert.equal((await readinessOf()).error, null, JSON.stringify((await readinessOf()).readiness));
});

// The attacker takes the verification of a run whose PS-001 the honest assessor proposes as FAIL: every other proposal is promoted, the FAIL is rejected, the old
// PASS is "confirmed" and the run is ended as `end`.
async function hideFail(end) {
  await clear();
  await setRecycled(35);
  assert.equal((await runFull()).status, 'succeeded');
  const old = await currentOutcome();
  assert.equal(old.outcome, 'PASS', 'control: PS-001 passes before');
  await setRecycled(10);
  const created = await request(h, { kind: 'incremental' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  await tickUntil(h.assessor(), 'assessor');
  const proposals = await rows("SELECT a.id, a.packaging_id, a.rule_id, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id WHERE a.run_id = $1 AND a.status = 'proposed'", [id]);
  const fail = proposals.find((p) => p.packaging_id === 'PS-001' && p.rule_id === RULE);
  assert.equal(fail?.outcome, 'FAIL', 'control: the honest assessor proposes FAIL');
  assert.equal((await h.verifierPool.query('SELECT run_id FROM claim_openppwr_verification()')).rows[0]?.run_id, id);
  const attack = (operation) => attempted(() => as(h.verifierPool, operation, { binding: `verification:${id}` }));
  const decisions = proposals.map((p) => ({ id: p.id, decision: p.id === fail.id ? 'rejected' : 'completed' }));
  assert.equal(await attack((c) => c.query('SELECT promote_openppwr_assessment_proposals($1::uuid, $2::jsonb)', [id, JSON.stringify(decisions)])), 'accepted', 'the function lets the verifier reject');
  const direct = await attack((c) => c.query('UPDATE assessments SET confirmed_at = (SELECT basis_at FROM assessment_runs WHERE id = $2) WHERE id = $1', [old.id, id]));
  await attack((c) => c.query('SELECT confirm_openppwr_assessments($1::uuid, $2::uuid[])', [id, [old.id]]));
  await attack((c) => c.query("UPDATE assessment_run_chunks SET verification_status = 'verified', verified_at = now() WHERE run_id = $1", [id]));
  let ended = null;
  if (end) ended = await attack((c) => c.query('UPDATE assessment_runs SET status = $2, finished_at = now() WHERE id = $1', [id, end]));
  return { id, old, fail, direct, ended };
}
const attackerInsertsReview = async (schemaVersion = '2.4.0') => {
  await clearRunsOnly();
  const job = await claimedFreeze();
  const outcome = await attempted(() => job.insert({ schemaVersion, assessments: [], gaps: [] }));
  await job.close();
  return outcome;
};

test('S20d-01. a rejected FAIL cannot leave the old PASS in force as current: no confirmation, no success, readiness and the freeze are blocked', async () => {
  const { id, direct, ended } = await hideFail('succeeded');
  assert.equal(direct, '42501', 'the confirmation instant is not the verifier\'s to write');
  assert.equal(ended, '42501', 'a run with a rejected FAIL does not succeed');
  await as(h.verifierPool, (c) => c.query("UPDATE assessment_runs SET status = 'failed', finished_at = now() WHERE id = $1", [id]), { binding: `verification:${id}` });
  const { readiness, error } = await readinessOf();
  assert.ok(readiness.stale.some((entry) => entry.packagingId === 'PS-001'), JSON.stringify(readiness.stale));
  assert.ok(error, 'the tenant is not ready');
  assert.equal(await attackerInsertsReview(), '42501', 'nor does the attacker freeze the old PASS');
  // The next honest incremental run proposes the pair again and its FAIL becomes the result in force.
  const next = await request(h, { kind: 'incremental' });
  assert.equal(next.status, 202, JSON.stringify(next.body));
  assert.equal((await finishRun(h.assessor(), next.body.id)).status, 'succeeded');
  assert.equal((await currentOutcome()).outcome, 'FAIL');
});

test('S20d-01b. the mark does not depend on the time stamps: it stands when the change behind it is older than a forged confirmation', async () => {
  const { id } = await hideFail('incomplete');
  await h.admin("UPDATE assessment_input_changes SET changed_at = now() - interval '1 day' WHERE tenant_id = $1", [h.tenantId]);
  const { readiness } = await readinessOf();
  assert.ok(readiness.stale.some((entry) => entry.packagingId === 'PS-001'), `${id}: ${JSON.stringify(readiness.stale)}`);
  const next = await request(h, { kind: 'incremental' });
  assert.equal((await finishRun(h.assessor(), next.body.id)).status, 'succeeded');
  assert.equal((await currentOutcome()).outcome, 'FAIL', 'the honest incremental run computes the marked pair although no change is newer than the old result');
});

test('S20d-01c. a run ended with proposals left open rejects them, and they mark their pairs', async () => {
  await clear();
  await setRecycled(35);
  assert.equal((await runFull()).status, 'succeeded');
  await setRecycled(10);
  const created = await request(h, { kind: 'full' });
  const id = created.body.id;
  await tickUntil(h.assessor(), 'assessor');
  await h.verifierPool.query('SELECT run_id FROM claim_openppwr_verification()');
  await as(h.verifierPool, (c) => c.query("UPDATE assessment_runs SET status = 'failed', finished_at = now() WHERE id = $1", [id]), { binding: `verification:${id}` });
  assert.equal(await countOf(id, 'proposed'), 0, 'no proposal stays open after the end of a run');
  assert.ok((await readinessOf()).readiness.stale.some((entry) => entry.packagingId === 'PS-001'));
});

test('S20d-01d. gaps, requirements, heartbeats, counts and audit events: the verifier writes nothing that states another result', async () => {
  await clear();
  await setRecycled(10);
  assert.equal((await runFull()).status, 'succeeded');
  const gap = (await rows("SELECT id FROM gaps WHERE tenant_id = $1 AND status = 'open' LIMIT 1", [h.tenantId]))[0];
  assert.ok(gap, 'control: an open gap');
  const created = await request(h, { kind: 'full' });
  const id = created.body.id;
  await tickUntil(h.assessor(), 'assessor');
  await h.verifierPool.query('SELECT run_id FROM claim_openppwr_verification()');
  const attack = (operation) => attempted(() => as(h.verifierPool, operation, { binding: `verification:${id}`, commit: false }));
  assert.equal(await attack((c) => c.query("UPDATE gaps SET status = 'closed' WHERE id = $1", [gap.id])), '42501');
  assert.equal(await attack((c) => c.query("UPDATE gaps SET updated_at = now() WHERE id = $1", [gap.id])), '42501', 'the lock column changes nothing');
  assert.equal(await attack((c) => c.query("SELECT update_openppwr_gaps($1::jsonb)", [JSON.stringify([{ id: gap.id, status: 'closed', history: [] }])])), '42501');
  assert.equal(await attack((c) => c.query("INSERT INTO evidence_requirements (tenant_id, id, packaging_id, supplier_id, evidence_type, rule_id, rule_version) VALUES ($1, gen_random_uuid(), 'PS-001', 'SUP-OTHER', 'recycled_content', $2, '1.0.0')", [h.tenantId, RULE])), '42501', 'a supplier the data does not give');
  assert.equal(await attack((c) => c.query("UPDATE assessment_runs SET verifier_heartbeat_at = now() + interval '1 year' WHERE id = $1", [id])), '42501');
  assert.equal(await attack((c) => c.query("UPDATE assessment_runs SET status = 'cancelled', finished_at = now() WHERE id = $1", [id])), '42501', 'nobody asked for it');
  const current = await currentOutcome();
  assert.equal(await attack((c) => c.query("SELECT event_id FROM append_openppwr_audit_event(NULL, 'assessment.completed', 'assessment', $1, $2::jsonb)", [current.id, JSON.stringify({ ruleId: RULE, ruleVersion: '1.0.0', outcome: 'PASS' })])), '42501', 'an event that states PASS for a FAIL');
  await h.admin("UPDATE assessment_runs SET verifier_heartbeat_at = now() - interval '1 hour' WHERE id = $1", [id]);
  await tickUntil(h.assessor(), 'verifier');
  const done = (await rows('SELECT status, outcome_counts FROM assessment_runs WHERE id = $1', [id]))[0];
  assert.equal(done.status, 'succeeded', 'control: the honest verifier still ends the run');
  assert.ok(done.outcome_counts.FAIL >= 1, JSON.stringify(done.outcome_counts));
});

test('S20d-01e. the counts of results of a finished run are the database\'s: invented ones are not stored', async () => {
  await clear();
  const created = await request(h, { kind: 'full' });
  const id = created.body.id;
  await tickUntil(h.assessor(), 'assessor');
  await h.verifierPool.query('SELECT run_id FROM claim_openppwr_verification()');
  await as(h.verifierPool, (c) => c.query(`UPDATE assessment_runs SET status = 'failed', finished_at = now(), outcome_counts = '{"PASS": 999999}'::jsonb WHERE id = $1`, [id]), { binding: `verification:${id}` });
  assert.equal((await rows('SELECT outcome_counts FROM assessment_runs WHERE id = $1', [id]))[0].outcome_counts.PASS, undefined);
});

// ---- S20d-02: the review ---------------------------------------------------------------------------------------------------------

async function clearRunsOnly() {
  await h.admin("UPDATE review_freeze_runs SET status = 'failed', finished_at = now() WHERE tenant_id = $1 AND status IN ('queued', 'running')", [h.tenantId]);
}
// The attacker takes a freeze job and writes a review of its own, stamped as the freeze stamps it.
async function claimedFreeze() {
  const created = await h.json('/v2/review-freeze-runs', { method: 'POST', as: 'compliance_manager', body: {} });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const claimed = (await h.verifierPool.query('SELECT * FROM claim_openppwr_review_freeze_run(300)')).rows[0];
  assert.equal(claimed?.run_id, created.body.id, 'control: the attacker holds the claimed job');
  const binding = `freeze:${claimed.run_id}`;
  return {
    binding,
    async insert(review) {
      const snapshotId = randomUUID();
      const at = new Date().toISOString();
      const head = (await rows('SELECT openppwr_audit_chain_head($1) AS head', [h.tenantId]))[0].head;
      const count = (await rows('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1', [h.tenantId]))[0].n;
      const body = { ...review, locale: 'en', frozenAt: at, generatedAt: at, auditVerification: { ...(review.auditVerification ?? {}), valid: true, head, count } };
      const text = stableStringify(body);
      await as(h.verifierPool, (c) => c.query("INSERT INTO review_snapshots (tenant_id,id,locale,generator_version,frozen_at,frozen_by,snapshot,snapshot_sha256) VALUES ($1,$2,'en','test',$3,$4,$5::jsonb,$6)",
        [h.tenantId, snapshotId, at, claimed.requested_by, text, createHash('sha256').update(text).digest('hex')]), { binding });
      return snapshotId;
    },
    close: () => clearRunsOnly(),
  };
}

test('S20d-02. the database refuses a review while a rule in force has a FAIL, an UNKNOWN, an out-of-date result or an open gap', async () => {
  await clear();
  await setRecycled(35);
  assert.equal((await runFull()).status, 'succeeded');
  assert.equal(await attackerInsertsReview(), 'accepted', 'control: a ready tenant');
  assert.equal(await attackerInsertsReview('2.3.0'), '42501', 'a new review in an earlier schema is refused (migration 137)');
  const variants = {
    FAIL: async () => { await setRecycled(10); await runFull(); },
    UNKNOWN: async () => { await setRecycled(null); await runFull(); },
    stale: async () => { await setRecycled(36); },
    'open gap': async () => { await h.admin("UPDATE gaps SET status = 'open' WHERE id = (SELECT id FROM gaps WHERE tenant_id = $1 AND rule_id = $2 ORDER BY id LIMIT 1)", [h.tenantId, RULE]); },
  };
  for (const [name, make] of Object.entries(variants)) {
    await clear();
    await make();
    assert.equal(await attackerInsertsReview(), '42501', name);
    await clear();
    await setRecycled(35);
    assert.equal((await runFull()).status, 'succeeded');
    assert.equal((await readinessOf()).error, null, `control after ${name}`);
  }
});

test('S20d-02b. derived fields of a review are not believed: standing, warnings, rules in force, rules and annex documents must equal the record', async () => {
  await clear();
  await setRecycled(35);
  assert.equal((await runFull()).status, 'succeeded');
  const freeze = await h.json('/v2/review-freeze-runs', { method: 'POST', as: 'compliance_manager', body: {} });
  await drive(h.assessor());
  const job = (await h.json(`/v2/review-freeze-runs/${freeze.body.id}`)).body;
  assert.equal(job.status, 'succeeded', JSON.stringify(job));
  const honest = (await rows('SELECT snapshot FROM review_snapshots WHERE id = $1', [job.snapshotId]))[0].snapshot;
  const dossierOf = async (change) => {
    await clear();
    const copy = structuredClone(honest);
    change(copy);
    const attacker = await claimedFreeze();
    const id = await attacker.insert(copy);
    await attacker.close();
    return h.json(`/v2/review-snapshots/${id}/dossier`, { method: 'POST', body: {} });
  };
  const control = await dossierOf(() => {});
  assert.equal(control.status, 201, `control: an unchanged copy builds ${JSON.stringify(control.body)}`);
  const forgeries = {
    'standing of a result': (s) => { s.assessments[0].ruleStanding = 'historical'; s.assessments[0].ruleStandingReason = 'withdrawn'; },
    'invented warning': (s) => { s.historicalRuleWarnings.push({ code: 'RULE_HISTORICAL', ruleId: RULE, ruleVersion: '1.0.0', reason: 'withdrawn', message: 'withdrawn' }); },
    'rules in force': (s) => { s.rulesInForce = []; },
    'a rule left out': (s) => { s.rules = s.rules.slice(1); },
  };
  for (const [name, change] of Object.entries(forgeries)) {
    const refused = await dossierOf(change);
    assert.equal(refused.status, 409, `${name}: ${JSON.stringify(refused.body)}`);
    assert.equal(refused.body.error.code, 'REVIEW_SNAPSHOT_DATABASE_MISMATCH', name);
  }
});

test('S20b-01c. a verifier that claims a freeze job and writes its own review gets a record it cannot touch, and the record names what was invented (migration 118)', async () => {
  await clear();
  await setRecycled(35);
  assert.equal((await runFull()).status, 'succeeded');
  const created = await h.json('/v2/review-freeze-runs', { method: 'POST', as: 'compliance_manager', body: {} });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  const claimed = (await h.verifierPool.query('SELECT * FROM claim_openppwr_review_freeze_run(300)')).rows[0];
  assert.equal(claimed?.run_id, id, 'control: the verifier holds the claimed job');
  const viaFreeze = (operation, options = {}) => as(h.verifierPool, operation, { binding: `freeze:${id}`, ...options });
  const snapshotId = randomUUID();
  const invented = randomUUID();
  const at = new Date().toISOString();
  const head = (await rows('SELECT openppwr_audit_chain_head($1) AS head', [h.tenantId]))[0].head;
  const count = (await rows('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1', [h.tenantId]))[0].n;
  await viaFreeze((c) => c.query("INSERT INTO review_snapshots (tenant_id,id,locale,generator_version,frozen_at,frozen_by,snapshot,snapshot_sha256) VALUES ($1,$2,'en','test',$3,$4,$5::jsonb,repeat('0',64))",
    [h.tenantId, snapshotId, at, claimed.requested_by, JSON.stringify({ schemaVersion: '2.4.0', locale: 'en', frozenAt: at, generatedAt: at, auditVerification: { valid: true, head, count }, assessments: [{ id: invented, outcome: 'PASS' }], gaps: [] })]), { commit: true });
  const attempt = refusedBy(viaFreeze);
  assert.equal(await attempt((c) => c.query('INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts) VALUES ($1, $2, \'assessment\', $3, \'{}\')', [h.tenantId, snapshotId, invented])), '42501', 'the record is written by the database alone');
  assert.equal(await attempt((c) => c.query('UPDATE review_snapshot_basis SET facts = facts WHERE snapshot_id = $1', [snapshotId])), '42501');
  assert.equal(await attempt((c) => c.query('DELETE FROM review_snapshot_basis WHERE snapshot_id = $1', [snapshotId])), '42501');
  const differences = await as(h.pool, (c) => c.query('SELECT kind, item_id, why FROM openppwr_snapshot_basis_differences($1)', [snapshotId]), {});
  assert.ok(differences.rows.some((row) => row.item_id === invented && row.why === 'not in the record of the freeze'), JSON.stringify(differences.rows.slice(0, 5)));
  await h.admin("UPDATE review_freeze_runs SET status = 'failed', finished_at = now() WHERE id = $1", [id]).catch(() => {});
});

test('S20d-03. an import under way when the run is requested ends the run incomplete, without an alarm of forgery', async () => {
  await clear();
  const client = await h.slowAdmin.connect();
  let id;
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct) VALUES ($1,'PS-UNDERWAY','under way','sales','DE','SUP-1',40)`, [h.tenantId]);
    await new Promise((done) => setTimeout(done, 20));
    const created = await request(h, { kind: 'full' });
    assert.equal(created.status, 202, JSON.stringify(created.body));
    id = created.body.id;
    await tickUntil(h.assessor(), 'assessor');
    await client.query('COMMIT');
  } finally { client.release(); }
  await tickUntil(h.assessor(), 'verifier');
  const state = await stateOf(id);
  assert.equal(state.status, 'incomplete', JSON.stringify(state));
  assert.equal(state.verification_error_code, null);
  assert.equal((await rows("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'assessment_run.verification_failed'", [h.tenantId, id]))[0].n, 0);
});

// ---- review S20e ---------------------------------------------------------------------------------------------------------------------

const fullOk = async () => assert.equal((await runFull()).status, 'succeeded');
const honestFreeze = async () => {
  const created = await h.json('/v2/review-freeze-runs', { method: 'POST', as: 'compliance_manager', body: {} });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  return (await h.json(`/v2/review-freeze-runs/${created.body.id}`)).body;
};
const readyAndFrozen = async (what) => {
  const { readiness, error } = await readinessOf();
  assert.equal(error, null, `${what}: ${JSON.stringify(readiness)}`);
  const job = await honestFreeze();
  assert.equal(job.status, 'succeeded', `${what}: ${JSON.stringify(job)}`);
};

test('S20e-01. a run limited to some rules confirms nothing of the other rules', async () => {
  await clear();
  if ((await rows("SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = 'PS-UNDERWAY'", [h.tenantId])).length) await addMarkets(h, ['PS-UNDERWAY'], 'DE'); // the packaging of S20d-03 gets its producer, so that the tenant can be ready again
  await h.admin('UPDATE packaging SET recycled_content_pct = 35 WHERE tenant_id = $1', [h.tenantId]);
  await fullOk();
  const before = await rows("SELECT id FROM assessments WHERE tenant_id = $1 AND rule_id <> 'SUBJ-OPERATOR-MARKET-REGISTERED' AND status = 'completed'", [h.tenantId]); // every rule outside the run
  await setRecycled(10);
  const created = await request(h, { kind: 'incremental', ruleIds: ['SUBJ-OPERATOR-MARKET-REGISTERED'] });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  await tickUntil(h.assessor(), 'assessor');
  await h.verifierPool.query('SELECT run_id FROM claim_openppwr_verification()');
  const attack = (operation) => attempted(() => as(h.verifierPool, operation, { binding: `verification:${id}` }));
  const proposed = await rows("SELECT id FROM assessments WHERE run_id = $1 AND status = 'proposed'", [id]);
  if (proposed.length) await attack((c) => c.query('SELECT promote_openppwr_assessment_proposals($1::uuid, $2::jsonb)', [id, JSON.stringify(proposed.map((p) => ({ id: p.id, decision: 'completed' })))]));
  await attack((c) => c.query('SELECT confirm_openppwr_assessments($1::uuid, $2::uuid[])', [id, before.map((row) => row.id)]));
  await attack((c) => c.query("UPDATE assessment_run_chunks SET verification_status = 'verified', verified_at = now() WHERE run_id = $1", [id]));
  await attack((c) => c.query("UPDATE assessment_runs SET status = 'succeeded', finished_at = now() WHERE id = $1", [id]));
  assert.ok((await readinessOf()).readiness.stale.some((entry) => entry.packagingId === 'PS-001'), 'the PASS of the rule outside the run stays out of date');
  assert.equal(await attackerInsertsReview(), '42501');
});

test('S20e-02. a producer assigned while a run is verified: the mark is gone after the next run, and the review freezes', async () => {
  await clear();
  await h.admin('UPDATE packaging SET recycled_content_pct = 35 WHERE tenant_id = $1', [h.tenantId]);
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct) VALUES ($1,'PS-LINKED-LATE','late','sales',NULL,'SUP-1',35)`, [h.tenantId]);
  const created = await request(h, { kind: 'full' });
  await tickUntil(h.assessor(), 'assessor');
  await addMarkets(h, ['PS-LINKED-LATE'], 'DE');
  assert.notEqual((await finishRun(h.assessor(), created.body.id)).status, 'failed');
  await fullOk();
  await readyAndFrozen('after the next full run');
});

test('S20e-03. a corrected producer: the result of the one that ended does not block; a FAIL of one that exists still does', async () => {
  await clear();
  const other = randomUUID();
  await h.admin(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,postal_code,city,country_code,created_by) VALUES ($1,$2,'Other Producer','Musterstrasse 1','10115','Berlin','DE',$3)`, [h.tenantId, other, h.actorId]);
  await h.admin(
    `INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,identified_by_data_carrier,supersedes_id,recorded_by)
     SELECT e.tenant_id, gen_random_uuid(), e.packaging_id, e.market_id, e.country_code, $2, e.identified_by_data_carrier, e.id, $3 FROM packaging_epr_references_current e
      WHERE e.tenant_id = $1 AND e.producer_operator_id = $4`, [h.tenantId, other, h.actorId, h.operators.producer]);
  await fullOk();
  assert.equal((await readinessOf()).error !== null, true, 'control: the new producer is not registered and blocks');
  assert.equal(await attackerInsertsReview(), '42501');
  await h.admin(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,fulfilment_mode,registration_state,registered_on,registration_number,recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE','art_3_1_15_a','individual','registered',DATE '2026-03-01','DE-2',$3)`, [h.tenantId, other, h.actorId]);
  await fullOk();
  await readyAndFrozen('the producer that ended does not block');
  // a change after that run: the database no longer knows that the old producer has ended until a run has computed the subjects again
  await setRecycled(36);
  await fullOk();
  await readyAndFrozen('after a further change and run');
  h.operators.producer = other;
});

test('S20e-04. a rule about a producer that no run has computed blocks the freeze in the database', async () => {
  await clear();
  await fullOk();
  assert.equal(await attackerInsertsReview(), 'accepted', 'control: ready');
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: rulePackage([{ ...RULES.operatorMarket, ruleId: 'SUBJ-OPERATOR-MARKET-SECOND' }], '2') });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  assert.equal(await attackerInsertsReview(), '42501', 'never computed');
  await fullOk();
  await readyAndFrozen('after the run that computed the new rule');
});

test('a change log restored from another cluster, with transaction ids ahead of this one, does not hide the run that covers the tenant (S20f-02)', async () => {
  const covering = async () => (await h.admin('SELECT count(*)::int AS n FROM openppwr_covering_run($1::uuid, now())', [h.tenantId])).rows[0].n;
  // Every change is set before the run, as the change log of a restored copy would be; the trigger that stamps ids is off meanwhile.
  await h.admin("ALTER TABLE assessment_input_changes DISABLE TRIGGER USER");
  try {
    await h.admin("UPDATE assessment_input_changes SET changed_at = now() - interval '1 day', xact_id = NULL WHERE tenant_id = $1", [h.tenantId]);
    // the control: a full run of the tenant covers it
    assert.equal(await covering(), 1, "a full run covers the tenant before the restore");
    await h.admin("UPDATE assessment_input_changes SET xact_id = ((pg_current_xact_id()::text)::bigint + 1000000)::text::xid8 WHERE tenant_id = $1", [h.tenantId]);
    assert.equal(await covering(), 1, "ids from another cluster are not read as later changes");
  } finally {
    await h.admin("ALTER TABLE assessment_input_changes ENABLE TRIGGER USER");
  }
});
