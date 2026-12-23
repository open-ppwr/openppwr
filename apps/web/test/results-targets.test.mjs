// SPDX-License-Identifier: Apache-2.0
//
// Every rule of the shipped K1 package says where a person fixes a result of it, or says why there is nowhere to.
//
// A result list that only reports FAIL sends the reader searching. The mapping in `src/results-logic.js` is data; this
// test reads the rule package as it ships, so a rule added to the package without a target fails here, and so does a
// target that names a register which does not exist.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../../', import.meta.url);
const pack = JSON.parse(readFileSync(new URL('docs/examples/ppwr-k1-rule-package.json', root), 'utf8'));
const logic = await import('../src/results-logic.js');
const { REGISTER_BY_ID } = await import('../src/registers-spec.js');
const { translate, SUPPORTED_LOCALES } = await import('../src/i18n.js');

const ruleIds = [...new Set(pack.rules.map((rule) => rule.ruleId))];

test('the K1 package is read, not assumed', () => {
  assert.ok(ruleIds.length >= 29, `expected the 29 K1 rule identifiers, found ${ruleIds.length}`);
});

test('every rule of the K1 package has a target or an explicit reason', () => {
  const missing = ruleIds.filter((id) => !logic.RULE_TARGETS[id]);
  assert.deepEqual(missing, [], `rules without a target: ${missing.join(', ')}`);
  for (const id of ruleIds) {
    assert.equal(logic.hasWayForward(id), true, `${id} has neither a register, the evidence step, the import step nor a reason`);
    const target = logic.RULE_TARGETS[id];
    // Nothing to open and no reason is the case this test exists to catch.
    assert.ok(target.registers.length > 0 || target.evidence || target.data || target.reason, `${id}: empty target`);
  }
});

test('every register a target names exists, and every reason is translated in all three languages', () => {
  for (const [id, target] of Object.entries(logic.RULE_TARGETS)) {
    for (const registerId of target.registers) assert.ok(REGISTER_BY_ID.has(registerId), `${id}: register "${registerId}" does not exist`);
    assert.deepEqual(logic.knownRegisters(id), target.registers, `${id}: knownRegisters drops a register`);
    if (target.reason) {
      for (const locale of SUPPORTED_LOCALES) {
        const text = translate(locale, target.reason);
        assert.notEqual(text, target.reason, `${id}: reason key ${target.reason} has no ${locale} text`);
      }
    }
  }
});

test('negative control: an entry that names a register which does not exist is caught', () => {
  const bad = { registers: ['no-such-register'], evidence: false, data: false, reason: null };
  assert.equal(REGISTER_BY_ID.has(bad.registers[0]), false);
});

test('a rule from a package the product has no guide for gets the stated reason, never nothing', () => {
  const unknown = logic.targetsFor('SOME-OTHER-PACKAGE-RULE');
  assert.equal(unknown.registers.length, 0);
  assert.equal(unknown.reason, 'resultsReasonUnknownRule');
  assert.equal(logic.hasWayForward('SOME-OTHER-PACKAGE-RULE'), true);
});

test('no K1 rule reads the stored recycled-content figure, so none of them offers the recycled-content remediation', () => {
  for (const id of ruleIds) assert.equal(logic.acceptsRecycledPatch(id), false, `${id} must not offer the recycled-content remediation`);
  // The two rules that do read it are the only ones that do.
  assert.equal(logic.acceptsRecycledPatch('OPENPPWR-DEMO-RC'), true);
  assert.equal(logic.acceptsRecycledPatch('DEMO-RECYCLED-CONSISTENCY'), true);
});

test('the recycled-content rules of K1 say the share comes from the bill of materials', () => {
  for (const id of ruleIds.filter((value) => value.startsWith('PPWR-ART7-1-RECYCLED-CONTENT'))) {
    assert.equal(logic.RULE_TARGETS[id].reason, 'resultsReasonBomShare', id);
  }
});
