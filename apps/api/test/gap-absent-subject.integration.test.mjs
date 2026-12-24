// A gap about a subject that has ended (a market of a packaging was withdrawn) is superseded by the verifier after a full run, with the reason and an audit event; it is not
// counted as resolved, and when the subject returns the gap returns. A gap of a subject that still exists is not touched (control).
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/gap-absent-subject.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { drive, request } from './assessment-runs-harness.mjs';
import { RULES, startSubjectHarness } from './assessment-subjects-harness.mjs';

let h;
before(async () => {
  h = await startSubjectHarness('api-gap-absent', { count: 3, rules: [RULES.packagingMarket] });
  // Every packaging is sold in FR (its country) and DE (a recorded market) and fails the rule on both.
  await h.admin("UPDATE packaging SET country = 'FR', recycled_content_pct = 10 WHERE tenant_id = $1", [h.tenantId]);
});
after(async () => { await h?.stop(); });

const marketGaps = async (country) => (await h.admin(
  `SELECT id, status, history, subject FROM gaps WHERE tenant_id = $1 AND subject_kind = 'packaging_market' AND subject ->> 'country' = $2 ORDER BY id`, [h.tenantId, country])).rows;

async function fullRun() {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  const run = (await h.admin('SELECT status, verification_error_code FROM assessment_runs WHERE id = $1', [created.body.id])).rows[0];
  assert.equal(run.status, 'succeeded', JSON.stringify(run));
  return created.body.id;
}

const withdrawDE = (day) => h.admin(
  `INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,withdrawn_on,origin,supersedes_id,recorded_by)
   SELECT m.tenant_id, gen_random_uuid(), m.packaging_id, m.country_code, m.market_role, m.first_made_available_on, $3::date, 'recorded', m.id, $2
     FROM packaging_markets_current m WHERE m.tenant_id = $1 AND m.country_code = 'DE' AND m.origin <> 'backfilled_from_legacy_country_2_0_0'`, [h.tenantId, h.actorId, day]);

test('1. control: the gaps of markets that exist stay open after a full run', async () => {
  await fullRun();
  for (const country of ['DE', 'FR']) {
    const gaps = await marketGaps(country);
    assert.ok(gaps.length >= 3, `${country}: a gap per packaging`);
    assert.ok(gaps.every((gap) => gap.status === 'open'), JSON.stringify(gaps.map((gap) => gap.status)));
  }
});

test('2. the market is withdrawn: the full run supersedes its gaps with a reason and an event, the other market is untouched, the history stays', async () => {
  const before = await marketGaps('DE');
  await withdrawDE('2026-10-01');
  const id = await fullRun();
  const gaps = await marketGaps('DE');
  assert.equal(gaps.length, before.length, 'no gap was lost');
  assert.ok(gaps.every((gap) => gap.status === 'superseded'), JSON.stringify(gaps.map((gap) => gap.status)));
  assert.ok(gaps.every((gap) => gap.history.length > before.find((b) => b.id === gap.id).history.length && gap.history.at(-1).reason === 'subject_withdrawn'), 'the history grew and names the reason');
  assert.ok((await marketGaps('FR')).every((gap) => gap.status === 'open'), 'the market that exists keeps its gaps open');
  const events = (await h.admin(`SELECT action, payload FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'gap.superseded_by_subject'`, [h.tenantId, id])).rows;
  assert.ok(events.some((event) => event.payload.reason === 'subject_withdrawn'), 'the audit chain says why');
});


test('3. the subject returns: the gap returns (reopened)', async () => {
  await h.admin(
    `INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,withdrawn_on,origin,supersedes_id,recorded_by)
     SELECT m.tenant_id, gen_random_uuid(), m.packaging_id, m.country_code, m.market_role, m.first_made_available_on, NULL, 'recorded', m.id, $2
       FROM packaging_markets_current m WHERE m.tenant_id = $1 AND m.country_code = 'DE' AND m.origin <> 'backfilled_from_legacy_country_2_0_0' AND m.withdrawn_on IS NOT NULL`, [h.tenantId, h.actorId]);
  await fullRun();
  const gaps = await marketGaps('DE');
  assert.ok(gaps.length >= 3 && gaps.every((gap) => ['reopened', 'open'].includes(gap.status)), JSON.stringify(gaps.map((gap) => gap.status)));
});

test('4. negative control in the database: a taken-over verifier cannot end the gap of a market that was never withdrawn (a vanished record is not a withdrawal)', async () => {
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const id = created.body.id;
  const client = await h.assessorPool.connect();
  try {
    await client.query('BEGIN');
    const claimed = await client.query('SELECT * FROM claim_openppwr_assessment_run()');
    assert.equal(claimed.rows[0]?.run_id, id);
    await client.query('COMMIT');
    await h.admin('UPDATE assessment_runs SET verifier_heartbeat_at = now(), verifier_attempts = 1 WHERE id = $1', [id]);
    await client.query('BEGIN');
    await client.query('COMMIT');
  } finally { client.release(); }
  const [gap] = (await marketGaps('FR')).filter((row) => row.status === 'open');
  const verifier = await h.verifierPool.connect();
  let code = null;
  try {
    await verifier.query('BEGIN');
    await verifier.query("SELECT set_config('openppwr.tenant_id', $1, true)", [h.tenantId]);
    await verifier.query("SELECT set_config('openppwr.assessor_run', $1, true)", [`verification:${id}`]);
    const updated = await verifier.query("UPDATE gaps SET status = 'superseded' WHERE id = $1", [gap.id]);
    code = `updated ${updated.rowCount}`;
    await verifier.query('COMMIT');
  } catch (error) { code = error.code; await verifier.query('ROLLBACK').catch(() => {}); } finally { verifier.release(); }
  assert.equal(code, '42501', 'refused by the gap guard');
  assert.equal((await h.admin('SELECT status FROM gaps WHERE id = $1', [gap.id])).rows[0].status, 'open');
});
