// Shared set-up of the assessment run equivalence tests (assessment-runs-equivalence-*.integration.test.mjs). Not a test file.
//
// The top criterion of the assessment runs: an incremental run gives the same results as a full run at the same instant, after a change of every
// kind: data, evidence, rule version, passage of time. Each scenario: a full run (the baseline), the change, an incremental run, its state
// captured, then a FULL run at the same instant and its state compared: current assessments (outcome, explanation, missing lists), the whole stored
// input and evidence of each (as the review freeze compares them), the gaps. A skipped pair whose result changed is the failure to catch.
//
// The scenarios are split over several files so that the runner can execute them side by side. Each file has a database of its own.

import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { tokenHash, withTenantTransaction } from '@openppwr/database';
import { INCREMENTAL_PAIRS_SQL } from '../src/assessment-run-selection.mjs';
import { createAssessmentRuns } from '../src/assessment-run-service.mjs';
import { ageInputChanges, currentState, drive, getRun, loadK1AndAcme, startRunHarness, withoutCalendarCounts } from './assessment-runs-harness.mjs';

export { ageInputChanges, currentState, drive, getRun, createAssessmentRuns };

export let h;
let runs;
export function useEquivalenceHarness(name, prepare) {
  before(async () => {
    h = await startRunHarness(name);
    await loadK1AndAcme(h);
    runs = createAssessmentRuns({ pool: h.pool, withTenantTransaction });
    await ageInputChanges(h);
    // One full run is the steady state: the first assessment already counts its own findings of Articles 5 to 12 (Article 15(8)).
    await runAt('full', new Date(Date.now() - 2000));
    await prepare?.();
  });
  after(async () => { await h?.stop(); });
}

const identity = () => ({ tenantId: h.tenantId, actorId: h.actorId, credentialHash: tokenHash(h.identities.compliance_manager.token) });
export const DAY = 86_400_000;

// One run of the given kind at the given instant, driven to its end by an assessor with the given selection.
export async function runAt(kind, basisAt, assessorOptions = {}) {
  const created = await runs.create(identity(), { kind }, { basisAt: basisAt.toISOString() });
  await drive(h.assessor(assessorOptions));
  const run = await getRun(h, created.id);
  assert.equal(run.status, 'succeeded', JSON.stringify(run));
  return run;
}

// The scenario: `setup` (before the baseline), baseline at `base`, change, incremental at `later`, capture, full at `later`, capture; return both.
export async function scenario({ setup, change, shiftDays = 0, assessorOptions = {} }) {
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

export function compare({ incremental, full }) {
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
export const changes = {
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
export const endingRule = () => h.admin(
  `INSERT INTO rule_versions (tenant_id, rule_id, version, source_reference, publication_date, effective_from, effective_to, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys)
   SELECT tenant_id, rule_id, $2::text, source_reference, publication_date, effective_from, current_date + 30, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys
     FROM rule_versions WHERE tenant_id = $1 AND version NOT LIKE '9%' AND rule_id = 'OPENPPWR-DEMO-RC' ORDER BY rule_id, version LIMIT 1`, [h.tenantId, `98.${++endingRuleCounter}.0`]);

export const noGate = { verifySnapshots: false };
export const pickNothing = { ...noGate, sql: `SELECT NULL::text AS packaging_id, NULL::text AS rule_id WHERE $1::text[] IS NULL AND $2::text IS NULL AND $3::text IS NULL AND $4::int IS NULL` };
// Most rules of the K1 package read an input that is not on the date independent list, so the date condition alone would send a new rule version to evaluation;
// the mutation removes it as well, to leave the version condition as the only reason that pair is evaluated, and then removes that.
// The same holds for the condition on recorded input changes: a change of the data is also a reason to evaluate, so the mutations of 7 and 8 take it away too.
const withoutDateCondition = (sql) => sql.replace(/OR\s+r\.date_dependent/u, 'OR false').replace(/OR EXISTS \(\s*SELECT 1 FROM assessment_input_changes[\s\S]*?(?=\n\s*OR r\.effective_from)/u, 'OR $4::int < 0');
export const noRuleVersionCondition = { ...noGate, sql: withoutDateCondition(INCREMENTAL_PAIRS_SQL).replace(/OR\s+cur\.rule_version\s*<>\s*r\.version/u, 'OR false') };
// A selection blind to the clock: no date dependent rules, no effective-date condition, no rule version condition (the version in force changes with the date).
export const clockBlind = { ...noGate, sql: noRuleVersionCondition.sql.replace(/OR\s+r\.effective_from[\s\S]*?(?=\n\s*OR \(r\.has_evidence)/u, 'OR false') };

// One run of any scope, created and not driven.
export const createRun = (body, options) => runs.create(identity(), body, options);
