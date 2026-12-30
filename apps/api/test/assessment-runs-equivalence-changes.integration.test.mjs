// Equivalence of incremental and full assessment runs, after each kind of change. Set-up and criterion: assessment-runs-equivalence-support.mjs.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changes, compare, h, runAt, scenario, useEquivalenceHarness } from './assessment-runs-equivalence-support.mjs';

useEquivalenceHarness('api-assessment-runs-equivalence-changes');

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
