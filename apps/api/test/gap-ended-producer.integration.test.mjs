// A gap of a producer ends when the producer is no longer linked in the country (a reference corrected to another producer), not when some market in the country was
// withdrawn; a taken-over verifier cannot end the gap of a producer that is still linked; an unchanged failing result at an incremental run brings a superseded gap back;
// and a result "does not apply" about a packaging is closed when the packaging comes to belong to a subject.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/gap-ended-producer.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { drive, request } from './assessment-runs-harness.mjs';
import { RULES, startSubjectHarness } from './assessment-subjects-harness.mjs';

const OPERATOR_RULE = 'SUBJ-OPERATOR-MARKET-REGISTERED';
const MARKET_RULE = 'SUBJ-PACKAGING-MARKET-RECYCLED';
let h;
const OTHER = randomUUID();

before(async () => {
  h = await startSubjectHarness('api-gap-ended-producer', { count: 2, rules: [RULES.operatorMarket, RULES.packagingMarket], status: 'not_registered' });
  await h.admin("UPDATE packaging SET packaging_type = 'sales', recycled_content_pct = 40, country = NULL WHERE tenant_id = $1", [h.tenantId]);
  await h.admin("UPDATE packaging SET recycled_content_pct = 10 WHERE tenant_id = $1 AND id = 'PS-000'", [h.tenantId]);
  await h.admin(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,postal_code,city,country_code,created_by) VALUES ($1,$2,'Other Producer','Musterstrasse 1','10115','Berlin','DE',$3)`, [h.tenantId, OTHER, h.actorId]);
});
after(async () => { await h?.stop(); });

async function run(kind) {
  const created = await request(h, { kind });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  const row = (await h.admin('SELECT status, verification_error_code FROM assessment_runs WHERE id = $1', [created.body.id])).rows[0];
  assert.equal(row.status, 'succeeded', JSON.stringify(row));
  return created.body.id;
}
const gapsOf = async (kind, extra = '') => (await h.admin(`SELECT id, status, history, subject FROM gaps WHERE tenant_id = $1 AND subject_kind = $2 ${extra} ORDER BY id`, [h.tenantId, kind])).rows;
const gapOfProducer = async (operatorId) => (await gapsOf('operator_market')).filter((gap) => gap.subject.operatorId === operatorId);
const marketOnlyRow = (packagingId, country, withdrawnOn) => h.admin(
  `INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,withdrawn_on,origin,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'first_market',DATE '2026-09-01',$4,'recorded',$5)`,
  [h.tenantId, packagingId, country, withdrawnOn, h.actorId]);
const asVerifier = async (runId, sql, values = []) => {
  const verifier = await h.verifierPool.connect();
  try {
    await verifier.query('BEGIN');
    await verifier.query("SELECT set_config('openppwr.tenant_id', $1, true)", [h.tenantId]);
    await verifier.query("SELECT set_config('openppwr.assessor_run', $1, true)", [`verification:${runId}`]);
    await verifier.query(sql, values);
    await verifier.query('COMMIT');
    return null;
  } catch (error) { await verifier.query('ROLLBACK').catch(() => {}); return error.code; } finally { verifier.release(); }
};
async function openVerifierRun() {
  const created = await request(h, { kind: 'full' });
  const client = await h.assessorPool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT * FROM claim_openppwr_assessment_run()');
    await client.query('COMMIT');
  } finally { client.release(); }
  await h.admin('UPDATE assessment_runs SET verifier_heartbeat_at = now(), verifier_attempts = 1 WHERE id = $1', [created.body.id]);
  return created.body.id;
}

test('1. the producer that states it has not registered has an open gap in DE', async () => {
  await run('full');
  const gaps = await gapOfProducer(h.operators.producer);
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.equal(gaps[0].status, 'open');
});

test('3. R20d-01: the reference is corrected to another producer: the gap of the first one is superseded with its own reason, the review is not held by it', async () => {
  await h.admin(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,fulfilment_mode,registration_state,registered_on,registration_number,recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE','art_3_1_15_a','individual','registered',DATE '2026-03-01','DE-2',$3)`, [h.tenantId, OTHER, h.actorId]);
  await h.admin(
    `INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,identified_by_data_carrier,supersedes_id,recorded_by)
     SELECT e.tenant_id, gen_random_uuid(), e.packaging_id, e.market_id, e.country_code, $2, e.identified_by_data_carrier, e.id, $3 FROM packaging_epr_references_current e
      WHERE e.tenant_id = $1 AND e.producer_operator_id = $4`, [h.tenantId, OTHER, h.actorId, h.operators.producer]);
  const id = await run('full');
  const [gap] = await gapOfProducer(h.operators.producer);
  assert.equal(gap.status, 'superseded', JSON.stringify(gap));
  assert.equal(gap.history.at(-1).reason, 'subject_no_longer_linked');
  const events = (await h.admin(`SELECT payload FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'gap.superseded_by_subject'`, [h.tenantId, id])).rows;
  assert.ok(events.some((event) => event.payload.reason === 'subject_no_longer_linked' && event.payload.subjectKind === 'operator_market'), JSON.stringify(events));
  assert.equal((await gapOfProducer(OTHER)).filter((row) => row.status !== 'closed' && row.status !== 'superseded').length, 0, 'the producer now named is registered: no gap');
});

test('4. R20d-03: a market withdrawn and entered again, then an INCREMENTAL run: the superseded gap of the market comes back', async () => {
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,origin,recorded_by) VALUES ($1,gen_random_uuid(),'PS-000','FR','first_market',DATE '2026-09-01','recorded',$2)`, [h.tenantId, h.actorId]);
  await run('full');
  const before = (await gapsOf('packaging_market', "AND subject ->> 'packagingId' = 'PS-000' AND subject ->> 'country' = 'FR'"));
  assert.equal(before.length, 1);
  assert.equal(before[0].status, 'open', 'PS-000 fails the rule in FR');
  await h.admin(
    `INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,withdrawn_on,origin,supersedes_id,recorded_by)
     SELECT m.tenant_id, gen_random_uuid(), m.packaging_id, m.country_code, m.market_role, m.first_made_available_on, DATE '2026-10-01', 'recorded', m.id, $2
       FROM packaging_markets_current m WHERE m.tenant_id = $1 AND m.packaging_id = 'PS-000' AND m.country_code = 'FR'`, [h.tenantId, h.actorId]);
  await run('full');
  assert.equal((await gapsOf('packaging_market', "AND subject ->> 'packagingId' = 'PS-000' AND subject ->> 'country' = 'FR'"))[0].status, 'superseded');
  await h.admin(
    `INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,withdrawn_on,origin,supersedes_id,recorded_by)
     SELECT m.tenant_id, gen_random_uuid(), m.packaging_id, m.country_code, m.market_role, m.first_made_available_on, NULL, 'recorded', m.id, $2
       FROM packaging_markets_current m WHERE m.tenant_id = $1 AND m.packaging_id = 'PS-000' AND m.country_code = 'FR'`, [h.tenantId, h.actorId]);
  await run('incremental');
  const after = (await gapsOf('packaging_market', "AND subject ->> 'packagingId' = 'PS-000' AND subject ->> 'country' = 'FR'"))[0];
  assert.equal(after.status, 'reopened', JSON.stringify(after));
  assert.equal(after.history.at(-1).action, 'reopened');
});

test('5. R20d-04: "does not apply" about a packaging is closed when the packaging comes to belong to a subject', async () => {
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct) VALUES ($1,'PS-CH','PS-CH','sales',NULL,'SUP-1',40)`, [h.tenantId]);
  await marketOnlyRow('PS-CH', 'CH', null);
  const latest = async () => (await h.admin(
    `SELECT r.outcome, r.explanation FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
      WHERE a.tenant_id = $1 AND a.subject_kind = 'packaging' AND a.packaging_id = 'PS-CH' AND a.rule_id = $2 AND a.status = 'completed' ORDER BY a.evaluated_at DESC, a.id DESC LIMIT 1`, [h.tenantId, OPERATOR_RULE])).rows[0];
  await run('full');
  const first = await latest();
  assert.equal(first.outcome, 'NOT_APPLICABLE');
  assert.equal(first.explanation[0].code, 'market_outside_union');
  await h.admin(
    `INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,identified_by_data_carrier,recorded_by)
     SELECT m.tenant_id, gen_random_uuid(), m.packaging_id, m.id, m.country_code, $2, true, $3 FROM packaging_markets_current m WHERE m.tenant_id = $1 AND m.packaging_id = 'PS-CH'`, [h.tenantId, OTHER, h.actorId]);
  await run('full');
  const second = await latest();
  assert.equal(second.outcome, 'NOT_APPLICABLE');
  assert.equal(second.explanation[0].code, 'subject_assigned', 'the subject carries the result; the old reason is closed');
});

test('6. negative control: a withdrawn market in the country does not let a taken-over verifier end the gap of a producer that is still linked', async () => {
  // The producer now named states it has not registered: its gap is open. A withdrawn market in DE exists beside it; the old condition (any withdrawn market in the country) let the gap end.
  const supersedes = (await h.admin('SELECT id FROM producer_epr_status WHERE tenant_id=$1 AND operator_id=$2 AND country_code=$3 ORDER BY seq DESC LIMIT 1', [h.tenantId, OTHER, 'DE'])).rows[0].id;
  await h.admin(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,fulfilment_mode,registration_state,supersedes_id,recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE','art_3_1_15_a','individual','not_registered',$3,$4)`, [h.tenantId, OTHER, supersedes, h.actorId]);
  await run('full');
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct) VALUES ($1,'PS-EXTRA','PS-EXTRA','sales',NULL,'SUP-1',40)`, [h.tenantId]);
  await marketOnlyRow('PS-EXTRA', 'DE', '2026-10-01');
  await h.admin(
    `INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,identified_by_data_carrier,recorded_by)
     SELECT m.tenant_id, gen_random_uuid(), m.packaging_id, m.id, m.country_code, $2, true, $3 FROM packaging_markets_current m WHERE m.tenant_id = $1 AND m.packaging_id = 'PS-EXTRA'`, [h.tenantId, OTHER, h.actorId]);
  const [gap] = await gapOfProducer(OTHER);
  assert.equal(gap.status, 'open', JSON.stringify(gap));
  const id = await openVerifierRun();
  assert.equal(await asVerifier(id, "UPDATE gaps SET status = 'superseded' WHERE id = $1", [gap.id]), '42501', 'refused by the gap guard');
  assert.equal((await h.admin('SELECT status FROM gaps WHERE id = $1', [gap.id])).rows[0].status, 'open');
});


test('7. the year of a producer: a corrected date of registration ends a year, a report or a full year of registration keeps it', async () => {
  const possible = async (year, day = '2029-09-01') => (await h.admin('SELECT openppwr_producer_year_possible($1::uuid, $2::uuid, $3, $4::integer, $5::date) AS ok', [h.tenantId, OTHER, 'DE', year, day])).rows[0].ok;
  const register = async (registeredOn) => {
    const current = (await h.admin('SELECT id FROM producer_epr_status_current WHERE tenant_id = $1 AND operator_id = $2 AND country_code = $3', [h.tenantId, OTHER, 'DE'])).rows[0].id;
    await h.admin(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,fulfilment_mode,registration_state,registered_on,registration_number,supersedes_id,recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE','art_3_1_15_a','individual','registered',$3::date,'DE-2',$4,$5)`, [h.tenantId, OTHER, registeredOn, current, h.actorId]);
  };
  await register('2026-03-01');
  assert.equal(await possible(2027), true, 'a full year of registration (2027) is due by September 2029');
  assert.equal(await possible(2028), true);
  assert.equal(await possible(2026), false, 'the year of the registration is not a full year');
  assert.equal(await possible(2029), false, 'the year in progress is not due');
  await register('2027-05-01');
  assert.equal(await possible(2027), false, 'the corrected date ends 2027: its gap may be superseded');
  assert.equal(await possible(2028), true, 'control: the first full year after the corrected date stays');
  // a report keeps a year whatever the registration says
  await h.admin(`INSERT INTO epr_report_submissions (tenant_id,id,operator_id,country_code,reporting_year,report_kind,submission_state,recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE',2027,'annex_ix_part_b_point_1','not_submitted',$3)`, [h.tenantId, OTHER, h.actorId]);
  assert.equal(await possible(2027), true, 'a report of the year keeps it');
});

test('8. the reason of an ended year speaks of the year, not of the producer', async () => {
  const source = (await import('node:fs')).readFileSync(new URL('../src/verifier.mjs', import.meta.url), 'utf8');
  assert.match(source, /operator_market_year' \? 'subject_year_ended'/u);
  assert.match(source, /the gap \$\{gap\.id\} of rule \$\{rule\.id\}/u, 'a refusal names the gap and the rule');
});
