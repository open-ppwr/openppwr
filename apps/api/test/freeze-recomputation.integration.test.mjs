// R2b-02: the freeze recomputes every packaging x rule in force with the function a run uses, at the date of the freeze, in its own
// transaction and under the run's lock, without writing, and refuses when the inputs, the evidence or the outcome differ from the
// assessment on record. The change markers of migration 085 are only a hint for the screen. Every case below is one the markers do
// not (or cannot) catch; the cases that do not change anything freeze (positive control). Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/freeze-recomputation.integration.test.mjs

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { startHarness } from './bulk-harness.mjs';
import { freezeReview, runAssessment, startTestAssessor } from './v2-client.mjs';
import { staleAgainstRecomputation } from '../src/dossier-service.mjs';
import { createVerifiedContext } from '../src/app.mjs';
import { withTenantTransaction } from '@openppwr/database';

let h;
let assessor;
const json = { 'content-type': 'application/json' };
const sql = (text, values = []) => h.admin(text, values);
before(async () => {
  delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE;
  h = await startHarness('api-freeze-recomputation');
  assessor = startTestAssessor(h.database);
  // The rule of this file (format 1) reads the legacy columns of the packaging; the /v2 import no longer writes them, so they are set
  // the way a database upgraded from 1.4.0 carries them (the figures of the harness catalogue).
  await h.admin("UPDATE packaging SET recycled_content_pct = 40, packaging_type = 'sales' WHERE tenant_id = $1", [h.tenantId]);
  const demo = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'demonstration-rule-package.json'), 'utf8'));
  const rule = { ...demo.rules[0], ruleId: 'T-RECYCLED-MIN', requiredInputs: ['recycledContentPct'], requiredEvidence: [], applicability: { countries: [], packagingTypes: ['sales'] },
    checks: [{ id: 'minimum', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' }], explanationKeys: ['assessment.recycled_content.minimum'] };
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: { ...demo, packageId: 'freeze-recomputation', rules: [rule] }, headers: json });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
});
after(async () => { await assessor?.stop(); await h?.stop(); });

// The run is a job of the assessor (v1 answered synchronously with 201); the figures are read from its results.
const run = async () => { const result = await runAssessment(h.client, assessor); assert.equal(result.status, 201, JSON.stringify(result.body)); return result.body; };
// The freeze is a job too: a refusal is the refusal of the job, its readiness report parsed in `body.readiness`.
const freeze = () => freezeReview(h.client, assessor, { locale: 'en' });
async function fresh() { const out = await run(); assert.equal(out.outcomes.PASS, 3, JSON.stringify(out.outcomes)); }
// What the bypass leaves behind: no marker newer than the assessment, as if no trigger had seen the change.
const forgetMarkers = () => sql('DELETE FROM assessment_input_changes WHERE tenant_id = $1', [h.tenantId]);
async function assertRefused(label, packaging) {
  const result = await freeze();
  assert.equal(result.status, 409, `${label}: ${JSON.stringify(result.body).slice(0, 200)}`);
  assert.equal(result.body.error.code, 'READY_FOR_REVIEW_STALE', label);
  assert.ok(result.body.readiness.staleAssessments.items.some((item) => item.packagingId === packaging), `${label}: names ${packaging}`);
}

test('positive control: nothing changed, markers or no markers, the recomputation agrees and the review freezes', async () => {
  await fresh();
  await forgetMarkers();
  assert.equal((await freeze()).status, 201);
});

test('bypass 1: a transaction that started before the assessment and committed after it (its marker is older than the assessment)', async () => {
  await fresh();
  const writer = await h.database.admin.connect();
  try {
    await writer.query('BEGIN');
    await writer.query(`UPDATE packaging SET recycled_content_pct = 1 WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId]);
    await run();                     // sees the committed 40 %
    await writer.query('COMMIT');
  } finally { writer.release(); }
  const marker = (await sql(`SELECT m.changed_at < (SELECT max(recorded_at) FROM assessments WHERE tenant_id = $1) AS older FROM assessment_input_changes m WHERE m.tenant_id = $1 AND m.packaging_id = 'PKG-A'`, [h.tenantId])).rows[0];
  assert.equal(marker.older, true, 'premise: the marker alone would call the assessment current');
  await assertRefused('late commit', 'PKG-A');
  await sql(`UPDATE packaging SET recycled_content_pct = 40 WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId]);
  await run();
});

test('bypass 2: data changed by a version that had no trigger (an upgrade from 1.2.0) - no marker at all', async () => {
  await fresh();
  await sql('ALTER TABLE packaging DISABLE TRIGGER track_assessment_input_change');
  try { await sql(`UPDATE packaging SET recycled_content_pct = 1 WHERE tenant_id = $1 AND id = 'PKG-B'`, [h.tenantId]); } finally { await sql('ALTER TABLE packaging ENABLE TRIGGER track_assessment_input_change'); }
  await forgetMarkers();
  await assertRefused('upgrade', 'PKG-B');
  await sql(`UPDATE packaging SET recycled_content_pct = 40 WHERE tenant_id = $1 AND id = 'PKG-B'`, [h.tenantId]);
  await run();
});

test('bypass 3: a change that the marker names under another packaging (a child) while the parent is what changed', async () => {
  await fresh();
  // The marker of the change is attributed to PKG-C, the result that moves is PKG-A's: the recomputation compares every pair.
  await sql(`UPDATE packaging SET recycled_content_pct = 2 WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId]);
  await sql(`DELETE FROM assessment_input_changes WHERE tenant_id = $1 AND packaging_id IN ('', 'PKG-A')`, [h.tenantId]);
  await assertRefused('mismatched marker', 'PKG-A');
  await sql(`UPDATE packaging SET recycled_content_pct = 40 WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId]);
  await run();
});

test('bypass 4: the recomputation is made at the date it is given and compares the stored evidence and missing lists too', async () => {
  await fresh();
  const identity = await createVerifiedContext(h.pool, h.identities.compliance_manager.token);
  assert.deepEqual(await withTenantTransaction(h.pool, identity, (client) => staleAgainstRecomputation(client, identity, { at: new Date() })), [], 'now: current');
  // A stored evidence snapshot that no longer matches what the recomputation reads is a difference, whatever the inputs say.
  await sql(`UPDATE assessments SET evidence_snapshot = '[{"id":"ghost","type":"X","status":"accepted","expired":false}]'::jsonb WHERE tenant_id = $1 AND packaging_id = 'PKG-C' AND status = 'completed'`, [h.tenantId]).catch(() => {});
  const stale = await withTenantTransaction(h.pool, identity, (client) => staleAgainstRecomputation(client, identity, { at: new Date() }));
  assert.deepEqual(stale.map((item) => item.packagingId), ['PKG-C']);
  await run();
});

test('bypass 5: a file that expired after the assessment (time passing, no write, no marker)', async () => {
  const demo = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'demonstration-rule-package.json'), 'utf8'));
  await sql(`UPDATE rule_versions SET effective_to = current_date - 1 WHERE tenant_id = $1 AND rule_id = 'T-RECYCLED-MIN'`, [h.tenantId]);
  const rule = { ...demo.rules[0], ruleId: 'T-NEEDS-FILE', requiredInputs: ['recycledContentPct'], requiredEvidence: ['SUPPLIER_STATEMENT'], applicability: { countries: [], packagingTypes: ['sales'] },
    checks: [{ id: 'minimum', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' }], explanationKeys: ['assessment.recycled_content.minimum'] };
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: { ...demo, packageId: 'freeze-recomputation-file', rules: [rule] }, headers: json });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  await run();                                  // creates the requirements (UNKNOWN: no file yet)
  const requirements = (await sql(`SELECT id, supplier_id FROM evidence_requirements WHERE tenant_id = $1 AND rule_id = 'T-NEEDS-FILE' AND status <> 'superseded'`, [h.tenantId])).rows;
  assert.ok(requirements.length >= 3, `requirements: ${requirements.length}`);
  for (const requirement of requirements) {
    await sql(`INSERT INTO evidence_files (tenant_id, id, requirement_id, supplier_id, evidence_type, version, original_filename, normalized_filename, declared_mime, detected_mime, size_bytes, sha256, storage_key, scan_status, review_status, uploaded_by, expires_at)
               VALUES ($1, gen_random_uuid(), $2, $3, 'SUPPLIER_STATEMENT', 1, 'a.pdf', 'a.pdf', 'application/pdf', 'application/pdf', 10, repeat('a', 64), 'k', 'clean', 'accepted', $4, now() + interval '3 seconds')`.replace("'k'", "'k-' || gen_random_uuid()"),
      [h.tenantId, requirement.id, requirement.supplier_id, h.actorId]);
  }
  const out = await run();
  assert.equal(out.outcomes.PASS, 3, JSON.stringify(out.outcomes));
  await forgetMarkers();
  assert.equal((await freeze()).status, 201, 'positive control: the file is still valid, so the freeze passes');
  await new Promise((resolve) => setTimeout(resolve, 3500));
  const result = await freeze();
  assert.equal(result.status, 409, JSON.stringify(result.body).slice(0, 200));
  assert.equal(result.body.error.code, 'READY_FOR_REVIEW_STALE');
});
