// NOT RUN: written while the database was in use by another job. The top criterion of the assessment runs: an incremental run gives the same
// results as a full run at the same instant, after a change of every kind: data, evidence, rule version, passage of time.
//
// Each scenario: a full run (the baseline), the change, an incremental run, its state captured, then a FULL run at the same instant and its
// state compared to the incremental one: current assessments (outcome, explanation, missing lists), the whole stored input and evidence of each
// (as the review freeze compares them), the gaps. A skipped pair whose result changed is the failure this file exists to catch.
//
// The negative controls weaken the selection on purpose (a selection that picks nothing, no rule version condition, a date independent list that
// holds every input) with the second gate off, and require the comparison to FAIL: a comparison that cannot fail proves nothing.
//
// Needs from the harness (a change of scripts/testing/embedded-postgres.mjs): `assessorUrl` of the embedded database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/assessment-runs-equivalence.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { tokenHash, withTenantTransaction } from '@openppwr/database';
import { INCREMENTAL_PAIRS_SQL } from '../src/assessment-run-selection.mjs';
import { createAssessmentRuns } from '../src/assessment-run-service.mjs';
import { ageInputChanges, currentState, drive, getRun, loadK1AndAcme, startRunHarness, withoutCalendarCounts } from './assessment-runs-harness.mjs';

let h;
let runs;
before(async () => {
  h = await startRunHarness('api-assessment-runs-equivalence');
  await loadK1AndAcme(h);
  runs = createAssessmentRuns({ pool: h.pool, withTenantTransaction });
  await ageInputChanges(h);
  // One full run is the steady state: the first assessment already counts its own findings of Articles 5 to 12 (Article 15(8)).
  await runAt('full', new Date(Date.now() - 2000));
});
after(async () => { await h?.stop(); });

const identity = () => ({ tenantId: h.tenantId, actorId: h.actorId, credentialHash: tokenHash(h.identities.compliance_manager.token) });
const DAY = 86_400_000;

// One run of the given kind at the given instant, driven to its end by an assessor with the given selection.
async function runAt(kind, basisAt, assessorOptions = {}) {
  const created = await runs.create(identity(), { kind }, { basisAt: basisAt.toISOString() });
  await drive(h.assessor(assessorOptions));
  const run = await getRun(h, created.id);
  assert.equal(run.status, 'succeeded', JSON.stringify(run));
  return run;
}

// The scenario: `setup` (before the baseline), baseline at `base`, change, incremental at `later`, capture, full at `later`, capture; return both.
async function scenario({ setup, change, shiftDays = 0, assessorOptions = {} }) {
  await setup?.();
  const base = new Date(Date.now() - 1000);
  const later = new Date(base.getTime() + shiftDays * DAY + 5000);
  await runAt('full', base);
  await change?.();
  const incrementalRun = await runAt('incremental', later, assessorOptions);
  const incremental = await currentState(h);
  await runAt('full', later);
  const full = await currentState(h);
  return { incrementalRun, incremental, full };
}

function compare({ incremental, full }) {
  const differences = [];
  if (JSON.stringify(incremental.assessments) !== JSON.stringify(full.assessments)) {
    const byPair = new Map(full.assessments.map((row) => [row.pair, row]));
    for (const row of incremental.assessments) if (JSON.stringify(byPair.get(row.pair)) !== JSON.stringify(row)) differences.push(row.pair);
    if (incremental.assessments.length !== full.assessments.length) differences.push('number of current assessments');
  }
  if (JSON.stringify(withoutCalendarCounts(incremental.snapshots)) !== JSON.stringify(withoutCalendarCounts(full.snapshots))) differences.push('stored input or evidence');
  if (JSON.stringify(incremental.gaps) !== JSON.stringify(full.gaps)) differences.push('gaps');
  return differences;
}

let ruleVersionCounter = 0;
let changeCounter = 0;
let endingRuleCounter = 0;
const changes = {
  // Every call moves the value to one it has not had, so that every scenario starts from a real change (a repeated update to the same value changes nothing, and a control built on it proves nothing).
  data: () => h.admin(`UPDATE packaging SET recycled_content_pct = $2 WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId, 3 + (++changeCounter) / 10]),
  supplierData: () => h.admin(`UPDATE packaging SET country = $2 WHERE tenant_id = $1 AND id = 'PKG-B'`, [h.tenantId, ['PL', 'FR', 'CZ', 'DE'][++changeCounter % 4]]),
  evidence: () => h.admin(
    `INSERT INTO evidence_files (tenant_id, id, supplier_id, evidence_type, original_filename, normalized_filename, declared_mime, detected_mime, size_bytes, sha256, storage_key, scan_status, review_status, expires_at, uploaded_by)
     VALUES ($1, gen_random_uuid(), 'SUP-1', 'material_declaration', 'a.pdf', 'a.pdf', 'application/pdf', 'application/pdf', 10, repeat('a', 64), $2, 'clean', 'accepted', now() + interval '10 days', $3)`,
    [h.tenantId, `equivalence/${Date.now()}`, h.actorId]),
  // A new version of three rules each time it is called (the key of a rule version is unique).
  ruleVersion: () => h.admin(
    `INSERT INTO rule_versions (tenant_id, rule_id, version, source_reference, publication_date, effective_from, effective_to, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys)
     SELECT tenant_id, rule_id, $2::text, source_reference, publication_date, effective_from, effective_to, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys
       FROM (SELECT DISTINCT ON (rule_id) * FROM rule_versions WHERE tenant_id = $1 AND version NOT LIKE '9%' ORDER BY rule_id, version DESC) latest WHERE tenant_id = $1 AND rule_id <> 'OPENPPWR-DEMO-RC' AND rule_id IN (SELECT rule_id FROM assessments WHERE tenant_id = $1) ORDER BY rule_id LIMIT 3`, [h.tenantId, `99.${++ruleVersionCounter}.0`]),
};

// A rule version that ends 30 days from now and is replaced by the version before it (of the fixture rule, which the rule version change above does not copy): a change the passing of time alone makes (400 days later the older version is the one in force).
const endingRule = () => h.admin(
  `INSERT INTO rule_versions (tenant_id, rule_id, version, source_reference, publication_date, effective_from, effective_to, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys)
   SELECT tenant_id, rule_id, $2::text, source_reference, publication_date, effective_from, current_date + 30, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys
     FROM rule_versions WHERE tenant_id = $1 AND version NOT LIKE '9%' AND rule_id = 'OPENPPWR-DEMO-RC' ORDER BY rule_id, version LIMIT 1`, [h.tenantId, `98.${++endingRuleCounter}.0`]);

// Must stay the first test: it reads the state the single full run of the set-up left.
test('the run that follows the first assessment writes nothing when no data changed (Article 15(8) is final at once)', async () => {
  const count = async () => (await h.admin('SELECT count(*)::int AS n FROM assessments WHERE tenant_id = $1', [h.tenantId])).rows[0].n;
  const corrective = async () => (await h.admin(
    `SELECT DISTINCT r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
      WHERE a.tenant_id = $1 AND a.status = 'completed' AND a.rule_id LIKE '%A15-8-CORRECTIVE-MEASURE%' AND a.input_snapshot->'derived.failingFindingCount' = 'null'::jsonb`, [h.tenantId])).rows;
  assert.deepEqual(await corrective(), [], 'the first assessment left the findings of Article 15(8) undetermined');
  const before = await count();
  await runAt('incremental', new Date(Date.now() - 1000));
  assert.equal(await count(), before);
});

test('0. control: with nothing changed, an incremental run skips the pairs it may skip and still equals a full run', async () => {
  const result = await scenario({});
  assert.deepEqual(compare(result), []);
  const { skipped = 0 } = result.incrementalRun.outcomeCounts;
  assert.ok(skipped > 0, 'the control only means something if some pairs were skipped');
  // Measured, not asserted as a share: a rule that reads an input computed from the date or from earlier findings is always evaluated, and most rules of K1 do.
  console.error(`EQUIVALENCE_CONTROL skipped=${skipped} of ${result.incrementalRun.totalPairs}`);
});

for (const [name, change] of Object.entries(changes)) {
  test(`1. ${name} changed: the incremental run equals a full run`, async () => {
    const result = await scenario({ change });
    assert.deepEqual(compare(result), [], `the pairs where the incremental run differs from the full run (${name})`);
  });
}

for (const days of [1, 31, 400]) {
  test(`2. ${days} days passed: the incremental run equals a full run`, async () => {
    const result = await scenario({ shiftDays: days });
    assert.deepEqual(compare(result), [], `the pairs where the incremental run differs from the full run (+${days} days)`);
  });
}

test('3. an evidence file that expires between the two instants: the incremental run equals a full run', async () => {
  const change = () => h.admin(`UPDATE evidence_files SET expires_at = now() + interval '5 days' WHERE tenant_id = $1`, [h.tenantId]);
  const result = await scenario({ change, shiftDays: 10 });
  assert.deepEqual(compare(result), []);
});

test('4. several changes at once, and a selection run restricted to some pairs, equal a full run on those pairs', async () => {
  const result = await scenario({ change: async () => { await changes.data(); await changes.evidence(); await changes.ruleVersion(); }, shiftDays: 2 });
  assert.deepEqual(compare(result), []);
});

test('5. the change is felt: at +400 days at least one current assessment differs from the baseline (control that the scenarios can show a change)', async () => {
  await endingRule();
  const base = new Date(Date.now() - 1000);
  await runAt('full', base);
  const before = await currentState(h);
  await runAt('full', new Date(base.getTime() + 400 * DAY));
  const after = await currentState(h);
  assert.notDeepEqual(before.assessments, after.assessments, 'nothing moved in 400 days: the clock scenarios prove nothing on this catalogue');
});

// --- negative controls: weakened selections must be CAUGHT by the comparison ---------------------------------------------------------------
const noGate = { verifySnapshots: false };
const pickNothing = { ...noGate, sql: `SELECT NULL::text AS packaging_id, NULL::text AS rule_id WHERE $1::text[] IS NULL AND $2::text IS NULL AND $3::text IS NULL AND $4::int IS NULL` };
// Most rules of the K1 package read an input that is not on the date independent list, so the date condition alone would send a new rule version to evaluation;
// the mutation removes it as well, to leave the version condition as the only reason that pair is evaluated, and then removes that.
// The same holds for the condition on recorded input changes: a change of the data is also a reason to evaluate, so the mutations of 7 and 8 take it away too.
const withoutDateCondition = (sql) => sql.replace(/OR\s+r\.date_dependent/u, 'OR false').replace(/OR EXISTS \(\s*SELECT 1 FROM assessment_input_changes[\s\S]*?(?=\n\s*OR r\.effective_from)/u, 'OR $4::int < 0');
const noRuleVersionCondition = { ...noGate, sql: withoutDateCondition(INCREMENTAL_PAIRS_SQL).replace(/OR\s+cur\.rule_version\s*<>\s*r\.version/u, 'OR false') };
// A selection blind to the clock: no date dependent rules, no effective-date condition, no rule version condition (the version in force changes with the date).
const clockBlind = { ...noGate, sql: noRuleVersionCondition.sql.replace(/OR\s+r\.effective_from[\s\S]*?(?=\n\s*OR \(r\.has_evidence)/u, 'OR false') };

test('6. negative control: a selection that picks nothing is caught after a data change', async () => {
  assert.notEqual(pickNothing.sql, INCREMENTAL_PAIRS_SQL, 'the mutation changed the SQL');
  const result = await scenario({ change: changes.data, assessorOptions: { selection: pickNothing } });
  assert.notDeepEqual(compare(result), [], 'the comparison did not notice a run that skipped every pair');
});

test('7. negative control: a selection without the rule version condition is caught after a rule version change', async () => {
  const result = await scenario({ change: changes.ruleVersion, assessorOptions: { selection: noRuleVersionCondition } });
  assert.notDeepEqual(compare(result), [], 'the comparison did not notice a skipped pair of a new rule version');
});

test('8. negative control: a selection blind to the clock is caught after the clock passes the end of a rule version', async () => {
  assert.notEqual(clockBlind.sql, noRuleVersionCondition.sql, 'the mutation changed the SQL');
  // The scenario must change one thing only: the passing of time past the end of a rule version. Evidence files that earlier scenarios left, and that expire
  // within the 400 days, would make the selection re-evaluate the pairs of the rule by the expiry condition and hide what the clock condition does or does not
  // see, so the files are given a distant expiry (and the log of input changes aged) before the baseline.
  const isolatedClock = async () => {
    await endingRule();
    await h.admin(`UPDATE evidence_files SET expires_at = now() + interval '5 years' WHERE tenant_id = $1 AND expires_at IS NOT NULL`, [h.tenantId]);
    await ageInputChanges(h);
  };
  const result = await scenario({ setup: isolatedClock, shiftDays: 400, assessorOptions: { selection: clockBlind } });
  assert.notDeepEqual(compare(result), [], 'the comparison did not notice rules skipped after the clock moved');
});

test('9. the second gate is a safety net and not a crutch: the six conditions alone equal a full run after each change', async () => {
  for (const [name, change] of Object.entries(changes)) {
    const result = await scenario({ change, assessorOptions: { selection: noGate } });
    assert.deepEqual(compare(result), [], `the six conditions alone differ from a full run after ${name}`);
  }
  const clock = await scenario({ setup: endingRule, shiftDays: 400, assessorOptions: { selection: noGate } });
  assert.deepEqual(compare(clock), [], 'the six conditions alone differ from a full run after +400 days');
});

test('10. the second gate alone saves a weakened selection: with the gate on, the mutations of 6 to 8 equal a full run (the gate evaluates what they skipped)', async () => {
  for (const [selection, change, shiftDays, setup] of [[{ sql: pickNothing.sql }, changes.data, 0], [{ sql: noRuleVersionCondition.sql }, changes.ruleVersion, 0], [{ sql: clockBlind.sql }, null, 400, endingRule]]) {
    const result = await scenario({ setup, change, shiftDays, assessorOptions: { selection } });
    assert.deepEqual(compare(result), []);
  }
});

test('11. a selection run touches only its pairs, and the other pairs keep their assessments untouched', async () => {
  const base = new Date();
  await runAt('full', base);
  const before = await currentState(h);
  const created = await runs.create(identity(), { kind: 'selection', packagingIds: ['PKG-A'] }, { basisAt: base.toISOString() });
  await drive(h.assessor());
  const run = await getRun(h, created.id);
  assert.equal(run.status, 'succeeded');
  assert.ok(run.totalPairs > 0);
  const written = await h.admin('SELECT DISTINCT packaging_id FROM assessments WHERE tenant_id = $1 AND run_id = $2', [h.tenantId, created.id]);
  assert.deepEqual(written.rows.map((row) => row.packaging_id), ['PKG-A']);
  const after = await currentState(h);
  assert.deepEqual(after.assessments.filter((row) => !row.pair.startsWith('PKG-A/')), before.assessments.filter((row) => !row.pair.startsWith('PKG-A/')));
});
