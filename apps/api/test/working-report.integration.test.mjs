// The working report against a real database: it is made when the dossier cannot be, it holds the numbers of the results list, it stays
// inside its tenant, a supplier account is refused, and it leaves no snapshot, no artifact and no content in the audit chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tokenHash } from '@openppwr/database';
import { startHarness } from './bulk-harness.mjs';
import { registerWorkingReportRoutes } from '../src/working-report-service.mjs';
import { freezeReview, runAssessment, startTestAssessor } from './v2-client.mjs';

// The format is part of the path in v2 (`/v2/working-reports.json`, `.pdf`, `.csv`), not a field of the body; a format that does not exist is no route (404).
const post = (h, { format, ...body }, options = {}) => h.raw(`/v2/working-reports.${format}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(options.headers ?? {}) }, ...options });

test('working report: not a dossier, same numbers as the results, tenant isolation, supplier refused, audit without content', async (t) => {
  const h = await startHarness('working-report', { extraRouteModules: [registerWorkingReportRoutes] });
  const assessor = startTestAssessor(h.database);
  t.after(async () => { await assessor.stop(); await h.stop(); });
  // The run and the freeze are jobs of the assessor in v2.
  const run = await runAssessment(h.client, assessor);
  assert.ok([200, 201, 202, 207].includes(run.status), JSON.stringify(run.body).slice(0, 300));

  const countOf = async (table) => Number((await h.admin(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`, [h.tenantId])).rows[0].n);
  const before = { snapshots: await countOf('review_snapshots'), artifacts: await countOf('dossier_artifacts') };

  await t.test('the dossier cannot be frozen on this data, the report can be made', async () => {
    const freeze = await freezeReview(h.client, assessor);
    assert.ok([409, 422].includes(freeze.status), `freeze refused, got ${freeze.status}`);
    const json = await post(h, { format: 'json', locale: 'en' });
    assert.equal(json.status, 200);
    assert.match(json.headers.get('content-disposition'), /working-report-\d{4}-\d{2}-\d{2}-INCOMPLETE\.json/u);
    assert.equal(json.headers.get('cache-control'), 'no-store');
    const report = await json.json();
    assert.equal(report.documentKind, 'working_report');
    assert.equal(report.frozen, false);
    assert.equal(report.reviewSnapshotId, null);
    assert.equal(report.freezeReadiness.refusalCode, freeze.body.error.code, 'the report names what the freeze refused with');
  });

  await t.test('the numbers equal the results list and the gap list', async () => {
    const list = await h.json('/v2/assessments?current=true&limit=500');
    const gaps = await h.json('/v2/gaps?limit=500');
    const report = await (await post(h, { format: 'json' })).json();
    assert.equal(report.results.length, list.body.items.length);
    assert.equal(report.summary.results, list.body.items.length);
    for (const outcome of ['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE']) {
      assert.equal(report.results.filter((r) => r.outcome === outcome).length, list.body.items.filter((r) => r.outcome === outcome).length, outcome);
    }
    const open = gaps.body.items.filter((g) => g.status !== 'closed');
    assert.equal(report.gaps.length, open.length);
  });

  await t.test('filters by packaging and by rule', async () => {
    const all = await (await post(h, { format: 'json' })).json();
    const first = all.results[0];
    const one = await (await post(h, { format: 'json', packagingIds: [first.packagingId] })).json();
    assert.ok(one.results.length > 0 && one.results.every((r) => r.packagingId === first.packagingId));
    const rule = await (await post(h, { format: 'json', ruleIds: [first.ruleId] })).json();
    assert.ok(rule.results.length > 0 && rule.results.every((r) => r.ruleId === first.ruleId));
    const none = await (await post(h, { format: 'json', packagingIds: ['NO-SUCH'] })).json();
    assert.equal(none.results.length, 0);
    assert.deepEqual(none.scope.packagingIdsNotFound, ['NO-SUCH']);
  });

  await t.test('PDF and CSV are made, with the notice', async () => {
    const pdf = await post(h, { format: 'pdf', locale: 'pl' });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
    const csv = await post(h, { format: 'csv', locale: 'de' });
    const text = await csv.text();
    assert.match(text, /REQUIRES HUMAN DE REGULATORY REVIEW/u);
    assert.ok(text.startsWith('document_kind'));
  });

  await t.test('refused: supplier account (404), unknown field, bad format', async () => {
    assert.equal((await post(h, { format: 'json' }, { as: 'supplier_user' })).status, 404);
    assert.equal((await post(h, { format: 'json', snapshot: true })).status, 400);
    assert.equal((await post(h, { format: 'xml' })).status, 404, 'a format that is not a route');
  });

  await t.test('tenant isolation: the other tenant sees nothing of this one', async () => {
    const other = await (await post(h, { format: 'json' }, { token: h.other.token })).json();
    assert.deepEqual(other.packaging.map((p) => p.id), ['OTHER-PKG']);
    assert.ok(other.results.every((r) => r.packagingId === 'OTHER-PKG'));
    const mine = await (await post(h, { format: 'json' })).json();
    assert.ok(!mine.packaging.some((p) => p.id === 'OTHER-PKG'));
    const asked = await (await post(h, { format: 'json', packagingIds: ['OTHER-PKG'] })).json();
    assert.equal(asked.packaging.length, 0, 'another tenant packaging id is not found');
    assert.doesNotMatch(JSON.stringify(mine), /Other tenant|OTHER-SUP/u);
  });

  await t.test('nothing is stored: no snapshot, no artifact; the dossier download does not know a report id', async () => {
    assert.equal(await countOf('review_snapshots'), before.snapshots);
    assert.equal(await countOf('dossier_artifacts'), before.artifacts);
    const report = await (await post(h, { format: 'json' })).json();
    assert.equal((await h.raw(`/v2/dossiers/${report.reportId}/download`)).status, 404);
  });

  await t.test('the audit event says that a report was made and carries no content', async () => {
    const events = (await h.admin(`SELECT entity_id, payload FROM audit_events WHERE tenant_id = $1 AND action = 'working_report.generated'`, [h.tenantId])).rows;
    assert.ok(events.length >= 5);
    for (const event of events) {
      assert.deepEqual(Object.keys(event.payload).sort(), ['filtered', 'format', 'locale', 'openGaps', 'packaging', 'results', 'unknown']);
      assert.doesNotMatch(JSON.stringify(event.payload), /PKG-|PPWR-|Packaging/u);
    }
  });

  await t.test('a day with a supplier token made from the same tenant is still refused', async () => {
    const token = `sup-${randomUUID()}`;
    await h.admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'supplier','supplier_user','SUP-1',$3)`, [h.tenantId, randomUUID(), tokenHash(token)]);
    assert.equal((await post(h, { format: 'json' }, { token })).status, 404);
  });
});
