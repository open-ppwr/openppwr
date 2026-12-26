// Shared set-up of the assessment run integration tests. Not a test file (the runner picks files by the `.test.mjs` suffix).
//
// Needs from the test database (a change of scripts/testing/embedded-postgres.mjs): `h.database.assessorUrl`, a connection URL of the `openppwr_assessor`
// principal of migration 099, exposed by scripts/testing/embedded-postgres.mjs next to `runtimeUrl` and `supplierAccessUrl`.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import { createPool } from '@openppwr/database';
import { createAcmeSupplementalCsv, createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { createRunServices } from './run-services.mjs';
import { startHarness } from './bulk-harness.mjs';
import { TEST_FIXTURE_SWITCH, TEST_FIXTURE_SWITCH_VALUE } from '../src/bootstrap-rule.mjs';

export async function startRunHarness(name, { fixtureRule = true, extraRouteModules = [] } = {}) {
  // A fresh installation holds no rule and a run is refused (NO_RULES_IN_FORCE); the tests that need one rule in force ask for the fixture rule of the bootstrap.
  if (fixtureRule) process.env[TEST_FIXTURE_SWITCH] = TEST_FIXTURE_SWITCH_VALUE;
  const h = await startHarness(name, { extraRouteModules });
  assert.ok(h.database.assessorUrl, 'the test database must expose the assessor principal (assessorUrl)');
  assert.ok(h.database.verifierUrl, 'the test database must expose the verifier principal (verifierUrl)');
  h.assessorPool = createPool(h.database.assessorUrl);
  h.verifierPool = createPool(h.database.verifierUrl);
  const stopHarness = h.stop;
  // The administrator's pool of the test database ends a statement after 20 seconds; the comparisons read the whole history of a catalogue and are not under test for speed.
  h.slowAdmin = new pg.Pool({ connectionString: h.database.adminUrl, max: 2 });
  h.stop = async () => { await h.assessorPool?.end(); await h.verifierPool?.end(); await h.slowAdmin?.end(); await stopHarness(); };
  h.assessor = (options = {}) => createRunServices({ assessorPool: h.assessorPool, verifierPool: h.verifierPool, ...options });
  return h;
}

// The realistic catalogue: the whole K1 rule package (every rule in force) and the 32 ACME packaging records, as the product loads them.
// `startRunHarness` does not do this by itself: most tests need three packagings and one rule, and the measurement and the equivalence test need all of it.
export async function loadK1AndAcme(h) {
  const document = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: document });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  const first = await h.raw('/v2/imports?kind=master-data&mode=apply', { method: 'POST', as: 'packaging_editor', body: JSON.stringify(createAcmeValidJsonImportV2()), headers: { 'content-type': 'application/json', 'idempotency-key': 'acme-json' } });
  assert.equal(first.status, 200); // version 2 answers 200 with the run (rowCounts)
  const second = await h.raw('/v2/imports?kind=master-data&mode=apply', { method: 'POST', as: 'packaging_editor', body: createAcmeSupplementalCsv(), headers: { 'content-type': 'text/csv', 'idempotency-key': 'acme-csv' } });
  assert.equal(second.status, 200);
  return loaded.body;
}

// The tables that feed an assessment record when they last changed; the incremental run re-evaluates anything that changed within a safety margin
// of the recording of its assessment. Data seeded a moment before the baseline run would therefore always count as "changed", so the tests age the
// seeding by an hour before the baseline: what they change afterwards is then the only change the selection can see.
export const ageInputChanges = (h) => h.admin(`UPDATE assessment_input_changes SET changed_at = changed_at - interval '1 hour' WHERE tenant_id = $1`, [h.tenantId]);

export const request = (h, body, as = 'compliance_manager') => h.json('/v2/assessment-runs', { method: 'POST', as, body });
export const getRun = async (h, id) => (await h.json(`/v2/assessment-runs/${id}`)).body;

// Drives the assessor until the tenant has no queued or running job of the kind, with a bound so that a stuck loop fails the test.
export async function drive(assessor, { limit = 200 } = {}) {
  const results = [];
  for (let pass = 0; pass < limit; pass += 1) {
    const worked = await assessor.tick();
    if (!worked) return results;
    results.push(worked);
  }
  throw new Error('the assessor did not run out of work');
}

// The current assessments with their results, one line per pair, in a form that two runs can be compared in.
export async function currentState(h) {
  const assessments = await h.slowAdmin.query(
    `SELECT a.packaging_id, a.rule_id, a.rule_version, r.outcome, r.explanation, r.missing_inputs, r.missing_evidence, a.input_snapshot, a.evidence_snapshot
       FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
      WHERE a.tenant_id = $1 AND a.status IN ('completed', 'superseded') AND NOT EXISTS (SELECT 1 FROM assessments n WHERE n.tenant_id = a.tenant_id AND n.supersedes_id = a.id)
      ORDER BY a.packaging_id, a.rule_id, a.rule_version`, [h.tenantId]);
  const gaps = await h.admin('SELECT packaging_id, rule_id, status FROM gaps WHERE tenant_id = $1 ORDER BY packaging_id, rule_id, status', [h.tenantId]);
  const strip = (row) => ({
    pair: `${row.packaging_id}/${row.rule_id}@${row.rule_version}`, outcome: row.outcome, explanation: row.explanation, missingInputs: row.missing_inputs, missingEvidence: row.missing_evidence,
  });
  return { assessments: assessments.rows.map(strip), snapshots: assessments.rows.map((row) => ({ input: row.input_snapshot, evidence: row.evidence_snapshot })), gaps: gaps.rows };
}

// The whole input of every current assessment is compared by the review freeze, so a skipped pair must also keep an input equal to a full run's.
export const withoutCalendarCounts = (value) => JSON.parse(JSON.stringify(value, (key, item) => (/DaysSinceIdentified$/u.test(key) ? undefined : item)));
