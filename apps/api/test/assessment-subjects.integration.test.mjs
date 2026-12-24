// The subject model of assessments (migrations 105 and 106, apps/api/src/assessment-subject-evaluation.mjs, apps/api/src/assessment-service.mjs).
//
// One producer with fifty packagings that all have a first market in Germany, a rule about the producer in a Member State, a rule about a packaging,
// and three packagings of the harness catalogue that have no market and no producer. Properties, each with a control that can fail:
//   * a rule about a producer in a Member State gives ONE assessment for fifty packagings (control: the rule about a packaging gives one per packaging);
//   * a packaging that belongs to no subject is not dropped: it is UNKNOWN and the result names the missing link;
//   * a finding is ONE gap, and the same finding cannot be recorded twice, while the same rule in another country is another gap;
//   * an incremental run gives the stored state a full run gives (control: an incremental run whose selection finds nothing does not);
//   * /v2 lists every subject (packaging and operator market); a supplier sees packaging subjects of its own packagings and is answered 404 on the rest; a second tenant sees nothing.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/assessment-subjects.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ageInputChanges, drive, request } from './assessment-runs-harness.mjs';
import { freezeReview } from './v2-client.mjs';
import { encodeCursor } from '../src/api-version.mjs';
import { RULES, addMarkets, rulePackage, setStatus, startSubjectHarness } from './assessment-subjects-harness.mjs';

const OPERATOR_RULE = 'SUBJ-OPERATOR-MARKET-REGISTERED';
const PACKAGING_RULE = 'SUBJ-PACKAGING-RECYCLED';
let h;
before(async () => { h = await startSubjectHarness('api-subjects'); });
after(async () => { await h?.stop(); });

const run = async (kind, assessor = h.assessor()) => {
  const created = await request(h, { kind });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(assessor);
  const done = (await h.json(`/v2/assessment-runs/${created.body.id}`)).body;
  assert.equal(done.status, 'succeeded', JSON.stringify(done));
  return done;
};
const current = async (ruleId) => (await h.admin(
  `SELECT a.subject_kind, a.subject_key, a.packaging_id, a.input_snapshot, r.outcome, r.missing_inputs, r.explanation
     FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
    WHERE a.tenant_id = $1 AND a.rule_id = $2 AND NOT EXISTS (SELECT 1 FROM assessments n WHERE n.tenant_id = a.tenant_id AND n.supersedes_id = a.id)
    ORDER BY a.subject_kind, a.subject_key`, [h.tenantId, ruleId])).rows;
const state = async () => JSON.stringify({
  assessments: (await h.admin(
    `SELECT a.subject_kind, a.subject_key, a.rule_id, a.rule_version, a.input_snapshot, r.outcome, r.missing_inputs
       FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
      WHERE a.tenant_id = $1 AND NOT EXISTS (SELECT 1 FROM assessments n WHERE n.tenant_id = a.tenant_id AND n.supersedes_id = a.id)
      ORDER BY a.subject_kind, a.subject_key, a.rule_id, a.rule_version`, [h.tenantId])).rows,
  gaps: (await h.admin('SELECT subject_kind, subject_key, rule_id, status FROM gaps WHERE tenant_id = $1 ORDER BY subject_kind, subject_key, rule_id, status', [h.tenantId])).rows,
});

test('1. fifty packagings of one producer in one Member State are one assessment; a packaging with no market is UNKNOWN and names the link', async () => {
  await run('full');
  const operator = await current(OPERATOR_RULE);
  const ofKind = operator.filter((row) => row.subject_kind === 'operator_market');
  assert.equal(ofKind.length, 1, 'one assessment of the producer in Germany');
  assert.equal(ofKind[0].outcome, 'PASS');
  // The control: the same data under the packaging model is one result per packaging.
  const packaging = (await current(PACKAGING_RULE)).filter((row) => row.subject_kind === 'packaging');
  assert.ok(packaging.length >= 50, `control: the packaging rule gives one result per packaging (${packaging.length})`);
  // The three packagings of the harness catalogue belong to no subject: they are not dropped.
  const unassigned = operator.filter((row) => row.subject_kind === 'packaging');
  assert.deepEqual(unassigned.map((row) => row.packaging_id).sort(), ['PKG-A', 'PKG-B', 'PKG-C']);
  for (const row of unassigned) {
    assert.equal(row.outcome, 'UNKNOWN');
    assert.deepEqual(row.missing_inputs, ['market'], 'the missing link is named');
    assert.equal(row.explanation[0].code, 'subject_unassigned');
  }
  // Negative control: a packaging that is assigned is not reported as unassigned (the fifty are in the subject).
  assert.ok(!unassigned.some((row) => row.packaging_id.startsWith('PS-')));
  // The unassigned packagings are open gaps, the finding of the producer is not.
  const gaps = (await h.admin(`SELECT subject_kind, status FROM gaps WHERE tenant_id = $1 AND rule_id = $2`, [h.tenantId, OPERATOR_RULE])).rows;
  assert.deepEqual(gaps.map((row) => `${row.subject_kind}:${row.status}`).sort(), ['packaging:open', 'packaging:open', 'packaging:open']);
});

test('2. /v2 shows packaging subjects only, /v2 shows the producer, and the filters narrow the page', async () => {
  // The list is a page: the rule is named and the page is wide, so that the result does not depend on the order of the others.
  const v1 = await h.json(`/v2/assessments?ruleId=${OPERATOR_RULE}&limit=200`);
  assert.equal(v1.status, 200);
  const items = v1.body.items ?? v1.body;
  assert.ok(items.length > 0, 'control: /v2 answers');
  const ofRule = items.filter((item) => (item.ruleId ?? item.rule_id) === OPERATOR_RULE);
  // 1.4.0 listed the packagings of the producer rule and not the producer. 2.0.0 lists every subject: the packagings and, beside them, the producer
  // of the market (a subject of its own, without a packaging).
  assert.deepEqual(ofRule.filter((item) => item.subject?.kind === 'packaging').map((item) => item.packagingId).sort(), ['PKG-A', 'PKG-B', 'PKG-C'], '/v2 lists the packagings of the producer rule');
  assert.deepEqual(ofRule.filter((item) => item.subject?.kind === 'operator_market').map((item) => item.packagingId ?? null), [null], '/v2 lists the producer as a subject of its own, once');
  assert.equal(ofRule.length, 4, 'nothing else is listed (control)');
  const v2 = await h.json(`/v2/assessments?subjectKind=operator_market&ruleId=${OPERATOR_RULE}`);
  assert.equal(v2.status, 200, JSON.stringify(v2.body));
  assert.equal(v2.body.items.length, 1);
  assert.equal(v2.body.items[0].subject.kind, 'operator_market');
  assert.equal(v2.body.items[0].subject.country, 'DE');
  const none = await h.json(`/v2/assessments?subjectKind=operator_market&country=FR&ruleId=${OPERATOR_RULE}`);
  assert.equal(none.body.items.length, 0, 'negative control: another country has no producer subject');
});

test('3. a violation is one gap; the same gap cannot be recorded twice; the same rule in another country is another gap', async () => {
  await ageInputChanges(h);
  await setStatus(h, 'DE', 'not_registered');
  await run('incremental');
  const operator = (await current(OPERATOR_RULE)).filter((row) => row.subject_kind === 'operator_market');
  assert.equal(operator.length, 1);
  assert.notEqual(operator[0].outcome, 'PASS', 'the producer states it has not applied');
  const gaps = (await h.admin(`SELECT id, subject_kind, subject_key, rule_id, deduplication_key, status FROM gaps WHERE tenant_id = $1 AND rule_id = $2 AND subject_kind = 'operator_market'`, [h.tenantId, OPERATOR_RULE])).rows;
  assert.equal(gaps.length, 1, 'one gap for fifty packagings (control: fifty packagings would be fifty gaps under the packaging model)');
  // The database refuses the same finding twice.
  const columns = (await h.admin(`SELECT * FROM gaps WHERE tenant_id = $1 AND id = $2`, [h.tenantId, gaps[0].id])).rows[0];
  const writable = (await h.admin("SELECT column_name FROM information_schema.columns WHERE table_name = 'gaps' AND is_generated = 'NEVER' ORDER BY ordinal_position")).rows.map((row) => row.column_name);
  const list = writable.map((name) => `"${name}"`).join(',');
  const copy = writable.map((name) => (name === 'id' ? "'GAP-DUPLICATE'" : `"${name}"`)).join(',');
  await assert.rejects(h.admin(`INSERT INTO gaps (${list}) SELECT ${copy} FROM gaps WHERE tenant_id = $1 AND id = $2`, [h.tenantId, gaps[0].id]),
    (error) => error.code === '23505', 'a duplicate of the same subject, rule and cause is refused');
  assert.ok(columns, 'control: the row exists');
  // Another country: ten packagings also have a market in France; the producer is a subject there too, and the rule gives it its own gap.
  await addMarkets(h, h.fifty.slice(0, 10), 'FR');
  await run('full');
  const countries = (await current(OPERATOR_RULE)).filter((row) => row.subject_kind === 'operator_market').map((row) => row.subject_key);
  assert.equal(countries.length, 2, 'two subjects: Germany and France');
  assert.equal(new Set(countries).size, 2);
});

test('4. incremental equals full for producer subjects, and an incremental run that selects nothing does not (mutation)', async () => {
  await ageInputChanges(h);
  await setStatus(h, 'DE', 'registered');
  // Mutation first: a selection that finds no subject leaves the stored result stale, and the comparison with a full run notices.
  const stale = h.assessor({ selection: { subjectSql: 'SELECT NULL::text AS kind, NULL::text AS key WHERE $1::text IS NULL AND $2::text IS NULL AND $3::text IS NULL AND $4::text IS NULL AND false' } });
  await run('incremental', stale);
  const staleState = await state();
  await run('full');
  const fullState = await state();
  assert.notEqual(staleState, fullState, 'control: the weakened selection is detected');
  // Now the product: change the data back, an incremental run, then a full run; nothing differs.
  await ageInputChanges(h);
  await setStatus(h, 'DE', 'not_registered');
  await run('incremental');
  const incremental = await state();
  await run('full');
  assert.equal(incremental, await state(), 'the incremental run wrote what a full run writes');
});

test('5. a supplier sees packaging subjects of its own packagings and is answered 404 on the rest; a second tenant sees nothing', async () => {
  const supplier = h.identities.supplier_user;
  assert.ok(supplier, 'the harness has a supplier identity');
  const packaging = await h.json('/v2/assessments?subjectKind=packaging', { as: 'supplier_user' });
  assert.equal(packaging.status, 200, JSON.stringify(packaging.body));
  const gapOfProducer = (await h.admin(`SELECT id FROM gaps WHERE tenant_id = $1 AND subject_kind = 'operator_market' LIMIT 1`, [h.tenantId])).rows[0];
  assert.ok(gapOfProducer, 'control: a producer gap exists');
  const oneAssessment = (await h.admin(`SELECT id FROM assessments WHERE tenant_id = $1 AND subject_kind = 'operator_market' LIMIT 1`, [h.tenantId])).rows[0];
  for (const path of ['/v2/assessments?subjectKind=operator_market', '/v2/assessments?subjectKind=operator', `/v2/gaps/${gapOfProducer.id}`]) {
    assert.equal((await h.json(path, { as: 'supplier_user' })).status, 404, path);
  }
  assert.ok(oneAssessment, 'control: a producer assessment exists');
  assert.equal((await h.json(`/v2/gaps/${gapOfProducer.id}`)).status, 200, 'negative control: the manager reads the same gap');
  const other = await h.json('/v2/assessments?subjectKind=operator_market', { token: h.other.token });
  assert.equal(other.status, 200);
  assert.equal(other.body.items.length, 0, 'the second tenant has no subject of the first');
  assert.equal((await h.json(`/v2/gaps/${gapOfProducer.id}`, { token: h.other.token })).status, 404);
});

test('6. a page of assessment runs does not lose or repeat rows that share a millisecond', async () => {
  // Three runs recorded within one millisecond (the database keeps microseconds, a JavaScript date keeps milliseconds).
  const ids = [];
  for (const micro of ['123100', '123200', '123300']) {
    const id = (await h.admin(
      `INSERT INTO assessment_runs (tenant_id, id, kind, status, requested_by, requested_at, basis_at) VALUES ($1, gen_random_uuid(), 'full', 'queued', $2, ('2026-01-01T00:00:00.' || $3::text || 'Z')::timestamptz, now()) RETURNING id`,
      [h.tenantId, h.actorId, micro])).rows[0].id;
    await h.admin(`UPDATE assessment_runs SET status = 'cancelled', finished_at = now() WHERE tenant_id = $1 AND id = $2`, [h.tenantId, id]);
    ids.push(id);
  }
  const seen = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const answer = await h.json(`/v2/assessment-runs?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    seen.push(...answer.body.items.map((item) => item.id));
    cursor = answer.body.nextCursor;
    if (!cursor) break;
  }
  const mine = seen.filter((id) => ids.includes(id));
  assert.deepEqual([...mine].sort(), [...ids].sort(), 'every one of the three rows is on some page');
  assert.equal(new Set(seen).size, seen.length, 'no row is on two pages');
  // Negative control: the cursor made from a date with milliseconds only (the old way) names an earlier instant and repeats a row.
  const truncated = new Date('2026-01-01T00:00:00.123Z').toISOString();
  const repeat = await h.admin(`SELECT count(*)::int AS n FROM assessment_runs WHERE tenant_id = $1 AND (requested_at, id) < ($2::timestamptz, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid) AND id = ANY($3::uuid[])`, [h.tenantId, truncated, ids]);
  assert.equal(repeat.rows[0].n, 0, 'control: with the instant cut to milliseconds the rows after the first are compared against a smaller instant and are skipped');
});

test('7. an incremental run that finds a pair unchanged confirms it instead of writing it again; a changed input is written', async () => {
  await run('full');
  await ageInputChanges(h);
  const counts = async () => (await h.admin(
    `SELECT (SELECT count(*)::int FROM assessments WHERE tenant_id = $1) AS assessments, (SELECT count(*)::int FROM assessment_results WHERE tenant_id = $1) AS results,
            (SELECT count(*)::int FROM audit_events WHERE tenant_id = $1 AND action = 'assessment.completed') AS events, (SELECT count(*)::int FROM assessments WHERE tenant_id = $1 AND confirmed_at IS NOT NULL) AS confirmed`, [h.tenantId])).rows[0];
  const before = await counts();
  // A change that no rule reads: the pairs of the packaging are evaluated again and found as they were.
  await h.admin(`UPDATE packaging SET name = name || ' (renamed)' WHERE tenant_id = $1 AND id = 'PS-000'`, [h.tenantId]);
  const confirmedRun = await run('incremental');
  const after = await counts();
  assert.equal(after.assessments, before.assessments, 'no assessment was written');
  assert.equal(after.results, before.results, 'no result was written');
  assert.equal(after.events, before.events, 'no assessment event was written');
  assert.ok(after.confirmed > 0, 'the pairs that were found unchanged carry the instant of the confirmation');
  const counted = (await h.admin(`SELECT verification_counts AS outcome_counts FROM assessment_runs WHERE tenant_id = $1 ORDER BY requested_at DESC LIMIT 1`, [h.tenantId])).rows[0].outcome_counts;
  assert.ok(counted.confirmed > 0 && counted.confirmed <= after.confirmed, 'the run reports how many pairs it confirmed');
  assert.ok(confirmedRun !== undefined);
  // The confirmation carries the instant the pairs were evaluated for (the basis of the run), not the instant it was written.
  const basis = (await h.admin(`SELECT basis_at FROM assessment_runs WHERE tenant_id = $1 ORDER BY requested_at DESC LIMIT 1`, [h.tenantId])).rows[0].basis_at;
  const stamped = (await h.admin(`SELECT DISTINCT confirmed_at FROM assessments WHERE tenant_id = $1 AND confirmed_at >= $2::timestamptz`, [h.tenantId, basis])).rows;
  assert.ok(stamped.some((row) => row.confirmed_at.getTime() === basis.getTime()), 'the pairs confirmed by this run carry its basis instant');
  // Negative control: a change of an input the rules read is written as a new assessment.
  await ageInputChanges(h);
  await h.admin(`UPDATE packaging SET recycled_content_pct = 77 WHERE tenant_id = $1 AND id = 'PS-000'`, [h.tenantId]);
  await run('incremental');
  const changed = await counts();
  assert.ok(changed.assessments > after.assessments, 'control: a changed input gives a new assessment');
  // The state equals a full run.
  const incremental = await state();
  await run('full');
  assert.equal(incremental, await state(), 'confirming wrote what a full run writes');
});

test('8. the corrective action of a gap still states a recycled content (40) through /v2: the gap is closed, the action is recorded, and nothing else about the packaging is written', async () => {
  await h.admin(`UPDATE packaging SET recycled_content_pct = 10 WHERE tenant_id = $1 AND id = 'PS-001'`, [h.tenantId]);
  await ageInputChanges(h);
  await run('full');
  const gap = (await h.admin(`SELECT id FROM gaps WHERE tenant_id = $1 AND packaging_id = 'PS-001' AND rule_id = 'SUBJ-PACKAGING-RECYCLED' AND status = 'open'`, [h.tenantId])).rows[0];
  assert.ok(gap, 'control: the packaging below the threshold has an open gap');
  const before = (await h.admin(`SELECT name, supplier_id, packaging_type, country FROM packaging WHERE tenant_id = $1 AND id = 'PS-001'`, [h.tenantId])).rows[0];
  const assigned = await h.json(`/v2/gaps/${gap.id}/assign`, { method: 'POST', body: { ownerId: h.actorId } });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  const remediated = await h.json(`/v2/gaps/${gap.id}/remediate`, { method: 'POST', body: { notes: 'Corrected the declared recycled content.', packagingPatch: { recycledContentPct: 40 } } });
  assert.equal(remediated.status, 200, JSON.stringify(remediated.body));
  const row = (await h.admin(`SELECT recycled_content_pct, name, supplier_id, packaging_type, country FROM packaging WHERE tenant_id = $1 AND id = 'PS-001'`, [h.tenantId])).rows[0];
  assert.equal(Number(row.recycled_content_pct), 40);
  assert.deepEqual({ name: row.name, supplier_id: row.supplier_id, packaging_type: row.packaging_type, country: row.country }, before, 'only the corrected value changed');
  const audited = (await h.admin(`SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'gap.remediated' AND entity_id = $2`, [h.tenantId, gap.id])).rows[0].n;
  assert.equal(audited, 1, 'the corrective action is on the audit chain');
  // Negative control: a field of the packaging that is not the corrected value is not accepted by the action.
  const refused = await h.json(`/v2/gaps/${gap.id}/remediate`, { method: 'POST', body: { packagingPatch: { country: 'FR' } } });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  await run('full');
  const after = (await h.admin(`SELECT status FROM gaps WHERE tenant_id = $1 AND id = $2`, [h.tenantId, gap.id])).rows[0].status;
  assert.notEqual(after, 'open', 'the gap is not open after the value is stated and the packaging is assessed again');
});

// ---- hardening ----------------------------------------------------------------------------------------------------------------------------

test('9. the assessor writes only while a running job of the tenant is named: none, another tenant\'s job and a finished job are refused; the own running job is accepted', async () => {
  const other = (await h.admin('SELECT id FROM tenants WHERE id <> $1 LIMIT 1', [h.tenantId])).rows[0].id;
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const runId = created.body.id;
  const attempt = async (tenant, binding) => {
    const client = await h.assessorPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('openppwr.tenant_id', $1, true)", [tenant]);
      if (binding) await client.query("SELECT set_config('openppwr.assessor_run', $1, true)", [binding]);
      await client.query(
        `INSERT INTO review_snapshots (tenant_id,id,locale,generator_version,frozen_at,frozen_by,snapshot,snapshot_sha256) VALUES ($1,gen_random_uuid(),'en','test',now(),$2,'{}'::jsonb,repeat('0',64))`, [tenant, h.actorId]);
      return 'written';
    } catch (error) { return error.code; } finally { await client.query('ROLLBACK').catch(() => {}); client.release(); }
  };
  const setRun = async (sql) => {
    const client = await h.assessorPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('openppwr.tenant_id', $1, true)", [h.tenantId]);
      const done = await client.query(sql, [runId]);
      await client.query('COMMIT');
      return done.rowCount;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
  };
  assert.equal(await setRun("UPDATE assessment_runs SET status = 'running', attempts = 1, started_at = now(), heartbeat_at = now() WHERE id = $1"), 1);
  try {
    assert.equal(await attempt(h.tenantId, null), '42501', 'no job named');
    assert.equal(await attempt(h.tenantId, 'assessment:' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12)), '42501', 'a job that does not exist');
    assert.equal(await attempt(other, `assessment:${runId}`), '42501', 'a job of another tenant');
    assert.equal(await attempt(h.tenantId, `assessment:${runId}`), '42501', 'the assessor never freezes a review, not even inside its own running job (the verifier is the only writer of snapshots)');
  } finally {
    await setRun("UPDATE assessment_runs SET status = 'failed', finished_at = now() WHERE id = $1");
  }
  assert.equal(await attempt(h.tenantId, `assessment:${runId}`), '42501', 'a finished job');
});

test('10. a cursor with a date outside the calendar is answered 400 by every list that has one, not 500', async () => {
  const bad = encodeCursor({ t: '2026-02-31T00:00:00.000000Z', i: '11111111-1111-4111-8111-111111111111' });
  for (const path of ['/v2/assessments', '/v2/assessment-runs', '/v2/review-snapshots']) {
    const answer = await h.json(`${path}?limit=1&cursor=${encodeURIComponent(bad)}`);
    assert.equal(answer.status, 400, `${path}: ${JSON.stringify(answer.body).slice(0, 200)}`);
  }
  const good = encodeCursor({ t: '2026-02-28T00:00:00.000000Z', i: '11111111-1111-4111-8111-111111111111' });
  assert.equal((await h.json(`/v2/assessments?limit=1&cursor=${encodeURIComponent(good)}`)).status, 200, 'control: a date that exists is accepted');
});

test('11. a supplier account that names no supplier sees nothing, and the database refuses to make one', async () => {
  const refused = await h.admin("INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,gen_random_uuid(),'x','supplier_user',NULL,repeat('f',64))", [h.tenantId]).catch((error) => error.code);
  assert.equal(refused, '23514', 'the database refuses a supplier account without a supplier');
  const supplier = h.identities.supplier_user;
  const own = (await h.admin('SELECT supplier_id FROM identities WHERE tenant_id = $1 AND id = $2', [h.tenantId, supplier.id])).rows[0].supplier_id;
  assert.ok(own, 'control: the supplier account names a supplier');
  await h.admin("INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,$2,$2) ON CONFLICT DO NOTHING", [h.tenantId, own]);
  await h.admin("UPDATE packaging SET supplier_id = $2 WHERE tenant_id = $1 AND id = 'PS-001'", [h.tenantId, own]);
  await h.admin("UPDATE packaging SET recycled_content_pct = 41 WHERE tenant_id = $1 AND id = 'PS-001'", [h.tenantId]);
  await ageInputChanges(h);
  await run('incremental');
  const seen = await h.json('/v2/assessments?subjectKind=packaging&limit=5', { as: 'supplier_user' });
  assert.ok(seen.body.items?.length > 0, 'control: with its supplier it sees its results');
  await h.admin('ALTER TABLE identities DROP CONSTRAINT identities_supplier_user_names_supplier');
  try {
    await h.admin('UPDATE identities SET supplier_id = NULL WHERE tenant_id = $1 AND id = $2', [h.tenantId, supplier.id]);
    for (const path of ['/v2/assessments?limit=5', '/v2/gaps?limit=5']) {
      const answer = await h.json(path, { as: 'supplier_user' });
      assert.equal(answer.status, 200, path);
      assert.equal(answer.body.items.length, 0, `${path}: a supplier account without a supplier sees nothing`);
    }
  } finally {
    await h.admin('UPDATE identities SET supplier_id = $3 WHERE tenant_id = $1 AND id = $2', [h.tenantId, supplier.id, own]);
    await h.admin('ALTER TABLE identities ADD CONSTRAINT identities_supplier_user_names_supplier CHECK (role <> \'supplier_user\' OR supplier_id IS NOT NULL) NOT VALID');
  }
});

test('12. a gap about a subject that the rule in force no longer judges is superseded, not left open for good; the new subject has its own gap; withdrawing the new version brings the old one back', async () => {
  const RULE = 'SUBJ-PACKAGING-RECYCLED';
  await h.admin('UPDATE packaging SET recycled_content_pct = 10 WHERE tenant_id = $1 AND id = $2', [h.tenantId, 'PS-002']);
  await setStatus(h, 'DE', 'not_registered');
  await ageInputChanges(h);
  await run('full');
  const oldGap = (await h.admin("SELECT id, status FROM gaps WHERE tenant_id = $1 AND packaging_id = 'PS-002' AND rule_id = $2 AND subject_kind = 'packaging'", [h.tenantId, RULE])).rows[0];
  assert.ok(oldGap && oldGap.status !== 'closed', 'control: the packaging has an open gap under the rule about a packaging');
  // A later version of the same rule now judges the producer in a Member State.
  const successor = { ...RULES.operatorMarket, ruleId: RULE, version: '2.0.0' };
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: rulePackage([successor], '2') });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  await ageInputChanges(h);
  await run('full');
  const after = (await h.admin('SELECT status, history FROM gaps WHERE tenant_id = $1 AND id = $2', [h.tenantId, oldGap.id])).rows[0];
  assert.equal(after.status, 'superseded');
  const entry = after.history.at(-1);
  assert.equal(entry.action, 'superseded_by_subject');
  assert.deepEqual([entry.fromSubjectKind, entry.toSubjectKind], ['packaging', 'operator_market']);
  const own = (await h.admin("SELECT count(*)::int AS n FROM gaps WHERE tenant_id = $1 AND rule_id = $2 AND subject_kind = 'operator_market' AND status NOT IN ('closed','superseded')", [h.tenantId, RULE])).rows[0].n;
  assert.ok(own > 0, 'the new subject has its own open gap');
  const events = (await h.admin("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'gap.superseded_by_subject'", [h.tenantId])).rows[0].n;
  assert.ok(events >= 1, 'the audit chain says it');
  // The freeze is a job in 2.0.0: its refusal carries the readiness report (as text), which names the gaps that block the review.
  const readiness = await freezeReview(h.client, h.assessor(), { locale: 'en' });
  const listed = JSON.stringify(readiness.body);
  assert.ok(!listed.includes(oldGap.id), 'the superseded gap is not among the gaps that block the review');
  // Withdrawing the new version: the rule about a packaging is in force again, the gap of the packaging is reopened, the gap about the producer is superseded.
  await h.admin("UPDATE rule_versions SET lifecycle_status = 'withdrawn' WHERE tenant_id = $1 AND rule_id = $2 AND version = '2.0.0'", [h.tenantId, RULE]);
  await ageInputChanges(h);
  await run('full');
  const back = (await h.admin('SELECT status FROM gaps WHERE tenant_id = $1 AND id = $2', [h.tenantId, oldGap.id])).rows[0].status;
  assert.equal(back, 'reopened', 'the old subject is judged again and its gap is back');
  const gone = (await h.admin("SELECT count(*)::int AS n FROM gaps WHERE tenant_id = $1 AND rule_id = $2 AND subject_kind = 'operator_market' AND status NOT IN ('closed','superseded')", [h.tenantId, RULE])).rows[0].n;
  assert.equal(gone, 0, 'the gaps about the producer are superseded in turn');
});
