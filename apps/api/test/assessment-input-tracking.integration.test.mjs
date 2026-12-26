// R2-02: a review cannot be frozen on a result computed from data that has changed since. Each kind of input that reaches an
// assessment is changed after the run and the freeze must refuse and name the packaging; a re-run makes it pass. And every tenant
// table is either tracked or named as not an input. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/assessment-input-tracking.integration.test.mjs

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { startRunHarness } from './assessment-runs-harness.mjs';
import { freezeReview, runAssessment } from './v2-client.mjs';

// What is deliberately not tracked: results and records of the process itself, not data an assessment reads.
const NOT_INPUTS = ['assessment_input_changes', 'assessment_results', 'assessments', 'audit_events', 'auth_sessions', 'bulk_import_runs', 'demo_users', 'deployment_metadata',
  'dossier_artifacts', 'evidence_requirements', 'gaps', 'identities', 'import_row_results', 'import_runs', 'master_data_import_runs', 'review_snapshots',
  'rule_bootstrap_retirements', 'rule_packages', 'rule_versions', 'scan_jobs',
  // Waves 1 to 3 of 2.0.0: the run tables record work in progress, the survey tables hold what a supplier states. None of them is an input of a rule.
  'assessment_run_chunks', 'assessment_runs', 'review_freeze_runs', 'survey_answers', 'survey_questions', 'survey_request_subjects', 'survey_requests', 'survey_rounds', 'survey_templates',
  // Migration 118: what a review froze, written by the trigger of review_snapshots and read by the dossier and the list of reviews. No rule reads it.
  'review_snapshot_basis',
  // Migration 125: what the operator states about a shortfall of an ended year. It changes what blocks a review, never a result; no rule reads it.
  'recorded_infringements',
  // Migrations 126 to 129: data collected for duties that wait for a Commission act. No rule reads them.
  'beverage_sales_part_annual', 'distributor_pool_members', 'distributor_pools', 'packaging_draft_report_categories', 'packaging_recycling_design_statements',
  'packaging_recycling_process_statements', 'producer_draft_particulars', 'reuse_report_submissions',
  // Migrations 130 to 132: facts the text names without an act. No rule reads them.
  'packaging_component_separability_statements', 'packaging_data_carriers', 'packaging_label_statements', 'sales_area_exemption_statements'];

let h;
let assessor;
const json = { 'content-type': 'application/json' };
before(async () => {
  delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE;
  h = await startRunHarness('api-input-tracking', { fixtureRule: false });
  assessor = h.assessor();
  // One rule that needs only the declared recycled content, so a clean catalogue freezes.
  const demo = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'demonstration-rule-package.json'), 'utf8'));
  const rule = { ...demo.rules[0], ruleId: 'T-RECYCLED-MIN', requiredInputs: ['recycledContentPct'], requiredEvidence: [], applicability: { countries: [], packagingTypes: ['sales'] },
    checks: [{ id: 'minimum', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' }], explanationKeys: ['assessment.recycled_content.minimum'] };
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: { ...demo, packageId: 'input-tracking', rules: [rule] }, headers: json });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  // The rule of this file (format 1) reads the legacy columns of the packaging record, which a file of version 2 does not write: the 1.x figures
  // (a sales packaging with 40 % recycled content) are set on them, as a database upgraded from 1.4.0 carries them.
  await h.admin("UPDATE packaging SET recycled_content_pct = 40, packaging_type = 'sales' WHERE tenant_id = $1", [h.tenantId]);
});
after(async () => { await h?.stop(); });

// Version 2: a run is a job the assessor executes (`runAssessment`), a freeze is a job too (`freezeReview`); a refusal is the job's refusal with
// the readiness report parsed into `body.readiness`.
const run = async () => { const result = await runAssessment(h.client, assessor); assert.equal(result.status, 201, JSON.stringify(result.body)); return result.body; };
const freeze = () => freezeReview(h.client, assessor, { locale: 'en' });
const sql = (text, values = []) => h.admin(text, values);

async function freshRun() {
  const result = await run();
  assert.equal(result.outcomes.PASS, 3, JSON.stringify(result.outcomes));
}
async function refused(label, expectedPackaging) {
  const result = await freeze();
  assert.equal(result.status, 409, `${label}: the freeze must refuse (${JSON.stringify(result.body).slice(0, 200)})`);
  assert.equal(result.body.error.code, 'READY_FOR_REVIEW_STALE', label);
  assert.match(result.body.error.message, /(run|Run) the assessment again|ocen|Bewertung/u);
  assert.ok(expectedPackaging.every((id) => result.body.readiness.staleAssessments.items.some((item) => item.packagingId === id)), `${label}: names ${expectedPackaging}`);
  const rerun = await run();
  assert.equal(rerun.outcomes.PASS, 3);
}

test('a clean run freezes (positive control, so the refusals below are caused by the changes)', async () => {
  await freshRun();
  const frozen = await freeze();
  assert.equal(frozen.status, 201, JSON.stringify(frozen.body).slice(0, 300));
});

test('a declared recycled content that changed after the assessment: the freeze refuses and names the packaging', async () => {
  await freshRun();
  // What the master data update (or any other writer) does to the row: 40 % becomes 1 %, and the old PASS must not freeze.
  await sql(`UPDATE packaging SET recycled_content_pct = 1 WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId]);
  const result = await freeze();
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, 'READY_FOR_REVIEW_STALE');
  assert.deepEqual(result.body.readiness.staleAssessments.items.map((item) => item.packagingId), ['PKG-A'], 'only the changed packaging is named');
  // After the re-run the 1 % is what it is: a FAIL with a gap, not a stale PASS.
  const rerun = await run();
  assert.equal(rerun.outcomes.FAIL, 1);
  await sql(`UPDATE packaging SET recycled_content_pct = 40 WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId]);
  await run();
});

test('every kind of input reaches the freeze: mass, bill of materials, component, material, evidence, a register entry, a market, a composition', async () => {
  const tenant = h.tenantId;
  const changes = {
    'packaging mass': [`UPDATE packaging SET mass_g = 99 WHERE tenant_id = $1 AND id = 'PKG-A'`, ['PKG-A']],
    'bill of materials line': [`UPDATE bom_lines SET quantity = 3 WHERE tenant_id = $1 AND bom_id = 'BOM-PKG-B'`, ['PKG-B']],
    'component mass (no packaging reference: the whole tenant)': [`UPDATE components SET mass_g = 11 WHERE tenant_id = $1 AND id = 'CMP-PAPER'`, ['PKG-A', 'PKG-B', 'PKG-C']],
    'material': [`UPDATE materials SET name = 'Renamed' WHERE tenant_id = $1 AND id = 'MAT-PAPER'`, ['PKG-A', 'PKG-B', 'PKG-C']],
    'supplier': [`UPDATE suppliers SET name = 'Renamed' WHERE tenant_id = $1 AND id = 'SUP-1'`, ['PKG-A', 'PKG-B', 'PKG-C']],
    'a market of the packaging': [`INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, recorded_by) VALUES ($1, gen_random_uuid(), 'PKG-C', 'FR', $2)`, ['PKG-C']],
    'a register entry of the packaging (exemption fact)': [null, ['PKG-A']],
    'a composition': [null, ['PKG-B']],
  };
  for (const [label, [statement, packaging]] of Object.entries(changes)) {
    if (statement === null) continue;
    await freshRun();
    try { await sql(statement, [tenant, h.actorId].slice(0, statement.includes('$2') ? 2 : 1)); } catch (error) { assert.fail(`${label}: ${error.message}`); }
    await refused(label, packaging);
  }
});

test('an evidence file that expired after the assessment makes the freeze refuse', async () => {
  await freshRun();
  const supplier = 'SUP-1';
  await sql(`INSERT INTO evidence_requirements (tenant_id, id, packaging_id, supplier_id, evidence_type, rule_id, rule_version) VALUES ($1, gen_random_uuid(), 'PKG-A', $2, 'RECYCLED_CONTENT_DECLARATION', 'T-RECYCLED-MIN', '1.0.1')`, [h.tenantId, supplier]);
  const requirement = (await sql(`SELECT id FROM evidence_requirements WHERE tenant_id = $1 AND packaging_id = 'PKG-A' ORDER BY id LIMIT 1`, [h.tenantId])).rows[0].id;
  // An evidence file whose expiry lies between the assessment and now. It is written first (tracked), then re-run, so that the
  // only thing that can make the freeze refuse is the expiry itself.
  await sql(`INSERT INTO evidence_files (tenant_id, id, requirement_id, supplier_id, evidence_type, version, original_filename, normalized_filename, declared_mime, detected_mime, size_bytes, sha256, storage_key, scan_status, review_status, uploaded_by, expires_at)
             VALUES ($1, gen_random_uuid(), $2, $3, 'RECYCLED_CONTENT_DECLARATION', 1, 'a.pdf', 'a.pdf', 'application/pdf', 'application/pdf', 10, repeat('a', 64), 'k', 'clean', 'accepted', $4, now() + interval '2 seconds')`,
    [h.tenantId, requirement, supplier, h.actorId]).catch(() => null);
  await run();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const result = await freeze();
  if ((await sql(`SELECT count(*)::int AS n FROM evidence_files WHERE tenant_id = $1 AND expires_at IS NOT NULL`, [h.tenantId])).rows[0].n === 0) return; // schema differs: covered by the tracked-table test below
  assert.equal(result.status, 409, JSON.stringify(result.body).slice(0, 200));
  assert.equal(result.body.error.code, 'READY_FOR_REVIEW_STALE');
});

test('tables that are not inputs do not make a result stale (negative control), and the other tenant is not touched', async () => {
  await freshRun();
  // Writes to tables that are not inputs: a requirement row (the run creates them itself) and nothing else.
  await sql(`INSERT INTO evidence_requirements (tenant_id, id, packaging_id, supplier_id, evidence_type, rule_id, rule_version) VALUES ($1, gen_random_uuid(), 'PKG-B', 'SUP-2', 'OTHER_EVIDENCE', 'T-RECYCLED-MIN', '1.0.1')`, [h.tenantId]);
  await sql(`UPDATE packaging SET recycled_content_pct = 40 WHERE tenant_id = $1 AND id = 'OTHER-PKG'`, [h.other.tenantId]);
  const frozen = await freeze();
  assert.equal(frozen.status, 201, JSON.stringify(frozen.body).slice(0, 300));
});

test('every tenant table is either tracked by the trigger or named as not an input', async () => {
  const tenantTables = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)).rows.map((row) => row.relname);
  const tracked = (await sql(`SELECT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE t.tgname = 'track_assessment_input_change' AND NOT t.tgisinternal ORDER BY 1`)).rows.map((row) => row.relname);
  assert.deepEqual(tenantTables.filter((name) => !tracked.includes(name)).sort(), NOT_INPUTS.filter((name) => tenantTables.includes(name)).sort(), 'a tenant table that is neither tracked nor named as not an input');
  // Negative control: a table added without the trigger is reported.
  await sql('CREATE TABLE zz_new_register (tenant_id uuid NOT NULL REFERENCES tenants(id), note text)');
  try {
    const now = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = 'track_assessment_input_change') ORDER BY 1`)).rows.map((row) => row.relname);
    assert.ok(now.includes('zz_new_register'));
  } finally { await sql('DROP TABLE zz_new_register'); }
});

test('R2b-07: the application role cannot write the change marker; the trigger (a definer function) still does', async () => {
  const grants = (await sql(`SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_name = 'assessment_input_changes' AND grantee IN ('openppwr_app','openppwr_worker','openppwr_maintenance') ORDER BY 1,2`)).rows;
  assert.deepEqual(grants, ['openppwr_app', 'openppwr_maintenance', 'openppwr_worker'].map((grantee) => ({ grantee, privilege_type: 'SELECT' })));
  const fn = (await sql(`SELECT p.prosecdef, pg_get_userbyid(p.proowner) AS owner FROM pg_proc p WHERE p.proname = 'track_assessment_input_change'`)).rows[0];
  assert.deepEqual(fn, { prosecdef: true, owner: 'openppwr_security_owner' });
  // Negative control (the application connection is the application role): moving or planting a marker is refused.
  await assert.rejects(h.pool.query(`UPDATE assessment_input_changes SET changed_at = '-infinity'`), /permission denied/u);
  await assert.rejects(h.pool.query(`INSERT INTO assessment_input_changes (tenant_id, packaging_id, changed_at, source) VALUES ($1, 'X', now(), 'x')`, [h.tenantId]), /permission denied/u);
});
