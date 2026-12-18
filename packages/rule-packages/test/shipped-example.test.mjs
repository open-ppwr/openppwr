// The example this repository ships must be loadable by the product that ships it.
//
// This project has already been bitten once by the opposite: three CSV samples were published for
// operators to import, and the importer rejected all three because a comment line was read as the header.
// Every import test passed, because the tests exercised the generator's return value while what an operator
// received was the exported file. An example nothing loads is an example that rots silently.
//
// So the file is validated here with the same function the API uses on submission, and the claims the file
// makes about itself are asserted too: a demonstration package that quietly stopped saying its thresholds
// are fictional would be worse than no example at all.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { SUPPORTED_RULE_OPERATORS, rulePackageDigest, selectApplicableRules, validateRulePackage } from '../src/index.mjs';

const path = fileURLToPath(new URL('../../../docs/examples/demonstration-rule-package.json', import.meta.url));
const document = JSON.parse(readFileSync(path, 'utf8'));

test('the shipped example validates with the same function the API applies on submission', () => {
  const validated = validateRulePackage(document);
  assert.equal(validated.packageId, 'openppwr-demonstration');
  assert.equal(validated.rules.length, 4);
  assert.equal(rulePackageDigest(validated).length, 64);
});

test('every rule in the example is in force on the day it says it is effective from', () => {
  const validated = validateRulePackage(document);
  const inForce = selectApplicableRules(validated.rules, { at: new Date('2026-09-14T00:00:00.000Z') });
  assert.equal(inForce.length, 4, 'a rule nobody can put in force demonstrates nothing');
  assert.deepEqual(inForce.map((rule) => rule.ruleId).sort(), ['DEMO-CONTAINMENT', 'DEMO-EMPTY-SPACE', 'DEMO-MASS-BALANCE', 'DEMO-RECYCLED-CONSISTENCY']);
});

test('every check reads an input the product actually computes, under the canonical namespace', () => {
  // The list the assessment builds. A rule reading a name outside it would evaluate an absent field, and
  // the deployment would be told its data is missing when the name is simply wrong.
  const produced = new Set([
    'packagingId', 'packagingType', 'country', 'recycledContentPct', 'packagingLevel', 'reusable',
    'massGrams', 'volumeCm3', 'recycledContentBasis', 'contactSensitivity',
    'bom.totalMassGrams', 'bom.plasticMassGrams', 'bom.recycledPlasticMassGrams',
    'composition.childVolumeCm3', 'composition.childCount',
    'derived.massBalanceVarianceGrams', 'derived.massBalanceVarianceRatio', 'derived.occupiedVolumeCm3',
    'derived.emptySpaceRatio', 'derived.containmentRatio',
    'derived.recycledSharePlasticFromBom', 'derived.recycledShareDeclaredMinusComputed', 'derived.recycledShareDeviation',
  ]);
  for (const rule of validateRulePackage(document).rules) {
    for (const check of rule.checks) {
      assert.ok(produced.has(check.input), `${rule.ruleId} reads ${check.input}, which the assessment does not compute`);
      assert.ok(SUPPORTED_RULE_OPERATORS.includes(check.operator));
    }
  }
});

test('the example says, in its own text, that its thresholds are not legal limits', () => {
  const rules = new Map(validateRulePackage(document).rules.map((rule) => [rule.ruleId, rule]));
  // 1.1.1: the empty-space figure is NOT fictional. Article 24(1) of Regulation (EU) 2025/40 states 50 % in
  // the text of the Regulation; what does not exist is the calculation methodology of Article 24(2). Until
  // 1.1.0 this package called the threshold fictional, which misdescribed the law in the opposite direction.
  assert.doesNotMatch(rules.get('DEMO-EMPTY-SPACE').sourceReference, /FICTIONAL THRESHOLD/u);
  assert.match(rules.get('DEMO-EMPTY-SPACE').sourceReference, /Article 24\(1\)/u);
  assert.match(rules.get('DEMO-EMPTY-SPACE').sourceReference, /50 %/u);
  assert.match(rules.get('DEMO-EMPTY-SPACE').sourceReference, /Article 24\(2\)/u);
  assert.match(rules.get('DEMO-EMPTY-SPACE').sourceReference, /does not exist/u);
  assert.equal(rules.get('DEMO-EMPTY-SPACE').checks[0].value, 0.5);
  // Article 7(1): plastic parts only, 30 / 10 / 30 / 35 %, from 1 January 2030 or three years after the act.
  const recycled = rules.get('DEMO-RECYCLED-CONSISTENCY').sourceReference;
  assert.match(recycled, /Article 7\(1\)/u);
  assert.match(recycled, /plastic parts/u);
  assert.match(recycled, /1 January 2030/u);
  assert.match(recycled, /Article 7\(8\)/u);
  assert.match(rules.get('DEMO-MASS-BALANCE').sourceReference, /NOT a regulatory requirement/u);
  assert.match(rules.get('DEMO-RECYCLED-CONSISTENCY').sourceReference, /NOT a compliance calculation/u);
  assert.match(document.issuer, /not maintained regulatory content/u);
});

test('every rule carries the reviewer status that keeps a human in the loop', () => {
  for (const rule of validateRulePackage(document).rules) {
    assert.ok(['requires_human_regulatory_review', 'internal_data_quality_check'].includes(rule.reviewerStatus), rule.ruleId);
    // Draft rather than approved: approving regulatory content is a person's act, and a package shipped in
    // a repository has had no such review.
    if (rule.reviewerStatus === 'requires_human_regulatory_review') assert.equal(rule.lifecycleStatus, 'draft', rule.ruleId);
  }
});

test('the mass balance and the containment check are separate rules, not one verdict', () => {
  // One finding covering two causes does not tell an operator which of the two they are looking at: a
  // packaging whose children do not fit is a data error, and one whose bill of materials disagrees with its
  // declared mass is a different data error.
  const rules = validateRulePackage(document).rules;
  const emptySpace = rules.find((rule) => rule.ruleId === 'DEMO-EMPTY-SPACE');
  const containment = rules.find((rule) => rule.ruleId === 'DEMO-CONTAINMENT');
  assert.notEqual(emptySpace.checks[0].input, containment.checks[0].input);
  assert.notEqual(emptySpace.checks[0].explanationKey, containment.checks[0].explanationKey);
});

test('every rule names an article and carries the demonstration and legal-review marker (1.1.1)', () => {
  for (const rule of validateRulePackage(document).rules) {
    assert.match(rule.legalBasis.article, /^Article \d+/u, rule.ruleId);
    assert.match(rule.sourceReference, /DEMONSTRATION RULE: requires legal review/u, rule.ruleId);
  }
});

test('no rule in the example carries the publication date that the retired bootstrap rule had wrong', () => {
  // Regulation (EU) 2025/40 was published in the Official Journal on 22 January 2025; the retired
  // OPENPPWR-DEMO-RC recorded 2025-02-28. The package must not repeat it.
  assert.doesNotMatch(readFileSync(path, 'utf8'), /2025-02-28/u);
});
