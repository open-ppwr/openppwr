// Equivalence of incremental and full assessment runs, the second gate. Set-up and criterion: assessment-runs-equivalence-support.mjs.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changes, clockBlind, compare, endingRule, noGate, noRuleVersionCondition, pickNothing, scenario, useEquivalenceHarness } from './assessment-runs-equivalence-support.mjs';

useEquivalenceHarness('api-assessment-runs-equivalence-second-gate');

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
