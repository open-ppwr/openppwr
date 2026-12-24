// R2-09: a new supplier of a packaging sees results and gaps only from its own change onward, and no notes, history or evidence
// identifiers of its predecessor. Through the list routes and through the bulk exports. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/supplier-takeover-scope.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { tokenHash } from '@openppwr/database';
import { startRunHarness } from './assessment-runs-harness.mjs';
import { runAssessment } from './v2-client.mjs';

let h;
let assessor;
const runAll = () => runAssessment(h.client, assessor);
const json = { 'content-type': 'application/json' };
const tokens = { 'SUP-1': `sup1-${randomUUID()}`, 'SUP-2': `sup2-${randomUUID()}` };
const NOTE = 'NOTE OF THE PREDECESSOR (R2-09)';

before(async () => {
  delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE;
  h = await startRunHarness('api-takeover-scope', { fixtureRule: false });
  assessor = h.assessor();
  for (const [supplierId, token] of Object.entries(tokens)) {
    await h.admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,$3,'supplier_user',$4,$5)`, [h.tenantId, randomUUID(), `account of ${supplierId}`, supplierId, tokenHash(token)]);
  }
  const demo = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'demonstration-rule-package.json'), 'utf8'));
  const rule = { ...demo.rules[0], ruleId: 'T-RECYCLED-MIN', requiredInputs: ['recycledContentPct'], requiredEvidence: [], applicability: { countries: [], packagingTypes: ['sales'] },
    checks: [{ id: 'minimum', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' }], explanationKeys: ['assessment.recycled_content.minimum'] };
  assert.equal((await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: { ...demo, packageId: 'takeover', rules: [rule] }, headers: json })).status, 201);
  // PKG-A fails the rule, so there is a gap, which the predecessor's colleagues work on.
  await h.admin(`UPDATE packaging SET recycled_content_pct = 10 WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId]);
  assert.equal((await runAll()).status, 201);
});
after(async () => { await h?.stop(); });

const ids = (rows, key) => rows.map((row) => row[key]).sort();
const listFor = async (supplier, kind) => (await h.json(`/v2/${kind}?limit=200`, { token: tokens[supplier] })).body.items;
const exportFor = async (supplier, resource) => (await h.raw(`/v2/exports/${resource}`, { token: tokens[supplier] })).text();

test('before the change the supplier of PKG-A sees its results, its gap and the notes (positive control)', async () => {
  const gap = (await h.json('/v2/gaps', { token: undefined })).body.items.find((item) => item.packagingId === 'PKG-A');
  assert.ok(gap, 'a gap exists for PKG-A');
  assert.equal((await h.json(`/v2/gaps/${gap.id}/assign`, { method: 'POST', body: { ownerId: h.identities.compliance_manager.id }, headers: json })).status, 200);
  assert.equal((await h.json(`/v2/gaps/${gap.id}/remediate`, { method: 'POST', body: { notes: NOTE }, headers: json })).status, 200);
  const gaps = await listFor('SUP-1', 'gaps');
  assert.ok(gaps.some((item) => item.packagingId === 'PKG-A' && item.remediationNotes === NOTE), 'the supplier sees the notes of its own packaging');
  assert.ok((await listFor('SUP-1', 'assessments')).some((item) => item.packagingId === 'PKG-A'));
  assert.ok((await exportFor('SUP-1', 'gaps')).includes('PKG-A'));
});

test('after the change the new supplier sees nothing of what came before, and the old supplier nothing of the packaging', async () => {
  await h.admin(`UPDATE packaging SET supplier_id = 'SUP-2' WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId]);
  // The new supplier: results and gaps of the time before are not shown, in the lists or in the exports.
  assert.ok(!(await listFor('SUP-2', 'assessments')).some((item) => item.packagingId === 'PKG-A'), 'no assessment of the predecessor time');
  assert.ok(!(await listFor('SUP-2', 'gaps')).some((item) => item.packagingId === 'PKG-A'), 'no gap of the predecessor time');
  assert.ok(!(await exportFor('SUP-2', 'assessments')).includes('PKG-A'));
  assert.ok(!(await exportFor('SUP-2', 'gaps')).includes('PKG-A'));
  // R2b-04: a change to the gap after the takeover (staff touch it, its updated_at moves) does not reveal the predecessor's assessment.
  const touched = (await h.json('/v2/gaps')).body.items.find((item) => item.packagingId === 'PKG-A');
  await h.admin(`UPDATE gaps SET updated_at = clock_timestamp() WHERE tenant_id = $1 AND id = $2`, [h.tenantId, touched.id]);
  assert.ok(!(await listFor('SUP-2', 'gaps')).some((item) => item.packagingId === 'PKG-A'), 'R2b-04: a touched gap still belongs to the predecessor time');
  assert.ok(!(await exportFor('SUP-2', 'gaps')).includes('PKG-A'), 'R2b-04: also in the export');
  assert.ok((await listFor('SUP-2', 'assessments')).some((item) => item.packagingId === 'PKG-B'), 'its own older packaging is still shown (negative control)');
  // The old supplier sees nothing of PKG-A any more.
  assert.ok(!(await listFor('SUP-1', 'assessments')).some((item) => item.packagingId === 'PKG-A'));
  assert.ok(!(await listFor('SUP-1', 'gaps')).some((item) => item.packagingId === 'PKG-A'));
  // A new run after the change: the new result and the re-evaluated gap are shown, without the notes and the history of the predecessor.
  assert.equal((await runAll()).status, 201);
  const assessments = await listFor('SUP-2', 'assessments');
  assert.ok(assessments.some((item) => item.packagingId === 'PKG-A'), 'the result after the change is shown');
  const gap = (await listFor('SUP-2', 'gaps')).find((item) => item.packagingId === 'PKG-A');
  assert.ok(gap, 'the gap re-evaluated after the change is shown');
  assert.equal(gap.remediationNotes, null, 'no notes of the predecessor');
  assert.deepEqual(gap.remediationEvidenceIds, []);
  const since = new Date((await h.admin(`SELECT supplier_since FROM packaging WHERE tenant_id = $1 AND id = 'PKG-A'`, [h.tenantId])).rows[0].supplier_since).getTime();
  assert.ok(JSON.parse(gap.historyJson).every((entry) => new Date(entry.at).getTime() >= since), 'no history entry older than the change');
  assert.ok(!JSON.stringify(gap).includes(NOTE));
  const exported = await exportFor('SUP-2', 'gaps');
  assert.ok(exported.includes('PKG-A') && !exported.includes(NOTE), 'the export shows the gap and not the notes');
  // Staff see everything, as before.
  assert.ok((await h.json('/v2/gaps')).body.items.some((item) => item.packagingId === 'PKG-A' && item.remediationNotes === NOTE));
});

test('a packaging that kept its supplier keeps its whole history (migration 086 leaves existing rows at -infinity)', async () => {
  const rows = (await h.admin(`SELECT id, supplier_since::text AS since FROM packaging WHERE tenant_id = $1 AND id IN ('PKG-B','PKG-C') ORDER BY id`, [h.tenantId])).rows;
  assert.equal(rows.length, 2);
  // New rows made by the catalogue import are stamped when they were inserted (not -infinity), and before every assessment of the test.
  for (const row of rows) assert.notEqual(row.since, '-infinity');
  assert.ok((await listFor('SUP-1', 'assessments')).some((item) => item.packagingId === 'PKG-C'));
});
