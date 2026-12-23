import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PREPARED_ACTS_ERROR_MESSAGES, PREPARED_ACTS_INPUT_LABELS, PREPARED_ACTS_REGISTER_PREFIXES, PREPARED_ACTS_RULE_EXPLANATIONS } from '../src/prepared-acts-texts.mjs';
import { COMPOSTABILITY_REGISTERS } from '../src/compostability-service.mjs';
import { PLANT_REGISTERS } from '../src/recycled-content-plants-service.mjs';
import { REUSE_COUNT_REGISTERS } from '../src/reuse-counts-service.mjs';
import { packagingActAssessments } from '../src/act-criteria-service.mjs';
import { GENERIC_SUFFIXES } from '../src/append-only-register.mjs';

const fragment = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/fragments/ppwr-prepared-acts.json', import.meta.url)), 'utf8'));
const REGISTERS = [...Object.values(COMPOSTABILITY_REGISTERS), ...Object.values(PLANT_REGISTERS), ...Object.values(REUSE_COUNT_REGISTERS), packagingActAssessments];

test('every register prefix is listed for the generic texts, and every code outside the generic ones has a text in EN, PL and DE', () => {
  assert.deepEqual([...new Set(REGISTERS.map((register) => register.prefix))].sort(), [...PREPARED_ACTS_REGISTER_PREFIXES].sort());
  for (const register of REGISTERS) {
    const own = register.codes().filter((code) => !GENERIC_SUFFIXES.some((suffix) => code === `${register.prefix}_${suffix}`));
    for (const code of own) for (const locale of ['en', 'pl', 'de']) assert.ok(PREPARED_ACTS_ERROR_MESSAGES[locale][code], `${locale} ${code}`);
  }
});

test('every rule has an explanation in the three languages, with a pass and a fail sentence; every input of the rules has a label (except the one the K1 package already labels)', () => {
  for (const rule of fragment.rules) {
    for (const key of rule.explanationKeys) {
      for (const locale of ['en', 'pl', 'de']) {
        assert.ok(PREPARED_ACTS_RULE_EXPLANATIONS[key]?.[locale]?.pass?.length > 20, `${locale} ${key} pass`);
        assert.ok(PREPARED_ACTS_RULE_EXPLANATIONS[key]?.[locale]?.fail?.length > 20, `${locale} ${key} fail`);
      }
    }
    for (const input of rule.requiredInputs.filter((name) => name !== 'derived.recycledContentCategory' && name !== 'derived.exemptionArt7Applies')) {
      for (const locale of ['en', 'pl', 'de']) assert.ok(PREPARED_ACTS_INPUT_LABELS[input]?.[locale], `${locale} ${input}`);
    }
  }
});

test('a sentence never states compliance: no "is compliant" and no "complies" in any language', () => {
  const all = JSON.stringify([PREPARED_ACTS_RULE_EXPLANATIONS, PREPARED_ACTS_INPUT_LABELS]);
  assert.ok(!/\bcompl(?:ies|iant)\b|\bkonform\b|\bzgodny z przepisami\b/iu.test(all));
});

test('the percentages in the sentences are the figures of the rules', () => {
  for (const rule of fragment.rules.filter((item) => item.ruleId.includes('RECYCLED-CONTENT'))) {
    const key = rule.explanationKeys[0];
    for (const locale of ['en', 'pl', 'de']) assert.ok(PREPARED_ACTS_RULE_EXPLANATIONS[key][locale].pass.includes(`${rule.checks[0].value} %`), `${locale} ${key}`);
  }
});
