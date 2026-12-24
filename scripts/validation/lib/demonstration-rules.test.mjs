// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureRulesInForce, readDemonstrationPackage } from './demonstration-rules.mjs';

const rule = (ruleId, inForce = true) => ({ ruleId, version: '1.0.1', inForce });

test('with nothing in force the demonstration package is loaded and the rule set is structural', async () => {
  let loaded = null;
  let items = [];
  const result = await ensureRulesInForce({
    list: async () => items,
    load: async (document) => { loaded = document; items = document.rules.map((entry) => rule(entry.ruleId)); return 201; },
  });
  assert.ok(loaded, 'the package must have been loaded');
  assert.equal(result.profile, 'rule-set-structural');
  assert.equal(result.legacy, false);
  assert.ok(result.ruleIds.length >= 1);
});

test('control: rules already in force are left alone, and only the retired rule alone counts as the legacy profile', async () => {
  let calls = 0;
  const legacy = await ensureRulesInForce({ list: async () => [rule('OPENPPWR-DEMO-RC')], load: async () => { calls += 1; return 201; } });
  assert.equal(calls, 0);
  assert.equal(legacy.profile, 'legacy-30-percent-rule');
  const mixed = await ensureRulesInForce({ list: async () => [rule('OPENPPWR-DEMO-RC'), rule('OTHER')], load: async () => 201 });
  assert.equal(mixed.legacy, false);
  const withdrawn = await ensureRulesInForce({ list: async () => [rule('OPENPPWR-DEMO-RC', false), rule('DEMO-MASS-BALANCE')], load: async () => 201 });
  assert.deepEqual(withdrawn.ruleIds, ['DEMO-MASS-BALANCE']);
});

test('the guide rule alone in force is the guide profile: the published figures apply', async () => {
  const result = await ensureRulesInForce({ list: async () => [rule('OPENPPWR-DEMO-GUIDE')], load: async () => 201 });
  assert.equal(result.profile, 'guide-rule');
  assert.equal(result.guide, true);
  assert.equal(result.legacy, true);
  const mixed = await ensureRulesInForce({ list: async () => [rule('OPENPPWR-DEMO-GUIDE'), rule('DEMO-MASS-BALANCE')], load: async () => 201 });
  assert.equal(mixed.legacy, false, 'control: with a second rule the published figures do not apply');
});

test('control: a refused load, or a load that leaves nothing in force, fails the run', async () => {
  await assert.rejects(ensureRulesInForce({ list: async () => [], load: async () => 403, document: await readDemonstrationPackage() }), /answered 403/u);
  await assert.rejects(ensureRulesInForce({ list: async () => [], load: async () => 201, document: await readDemonstrationPackage() }), /no rule is in force/u);
});
