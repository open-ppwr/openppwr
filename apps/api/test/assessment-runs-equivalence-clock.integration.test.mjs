// Equivalence of incremental and full assessment runs, as time passes. Set-up and criterion: assessment-runs-equivalence-support.mjs.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changes, compare, createRun, currentState, DAY, drive, endingRule, getRun, h, runAt, scenario, useEquivalenceHarness } from './assessment-runs-equivalence-support.mjs';

useEquivalenceHarness('api-assessment-runs-equivalence-clock', changes.evidence);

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

test('11. a selection run touches only its pairs, and the other pairs keep their assessments untouched', async () => {
  const base = new Date();
  await runAt('full', base);
  const before = await currentState(h);
  const created = await createRun({ kind: 'selection', packagingIds: ['PKG-A'] }, { basisAt: base.toISOString() });
  await drive(h.assessor());
  const run = await getRun(h, created.id);
  assert.equal(run.status, 'succeeded');
  assert.ok(run.totalPairs > 0);
  const written = await h.admin('SELECT DISTINCT packaging_id FROM assessments WHERE tenant_id = $1 AND run_id = $2', [h.tenantId, created.id]);
  assert.deepEqual(written.rows.map((row) => row.packaging_id), ['PKG-A']);
  const after = await currentState(h);
  assert.deepEqual(after.assessments.filter((row) => !row.pair.startsWith('PKG-A/')), before.assessments.filter((row) => !row.pair.startsWith('PKG-A/')));
});
