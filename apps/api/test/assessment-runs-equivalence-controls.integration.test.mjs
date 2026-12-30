// Equivalence of incremental and full assessment runs, negative controls of the selection. Set-up and criterion: assessment-runs-equivalence-support.mjs.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INCREMENTAL_PAIRS_SQL } from '../src/assessment-run-selection.mjs';
import { ageInputChanges, changes, clockBlind, compare, endingRule, h, noRuleVersionCondition, pickNothing, scenario, useEquivalenceHarness } from './assessment-runs-equivalence-support.mjs';

useEquivalenceHarness('api-assessment-runs-equivalence-controls');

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
