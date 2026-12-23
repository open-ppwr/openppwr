// The rules of `docs/examples/fragments/ppwr-prepared-acts.json`: compostability (Article 9(1), 9(4)) and recycled content per
// plant and year (Article 7(1), 7(2)). Each rule is checked for the four classes of error that a rule can have:
//   E1/E2  absence posing as a fact, PASS or NOT_APPLICABLE from absence;
//   E3     a recorded violation hidden by another input;
//   E4     a rule broader or narrower than the text (the numbers are those of the text, with the line they stand on).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';
import { validateRulePackage } from '../src/index.mjs';
import { RECYCLED_CONTENT_MINIMA } from '../../packaging-master/src/plant-average.mjs';

const read = (path) => JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8'));
const fragment = read('../../../docs/examples/fragments/ppwr-prepared-acts.json');
const k1 = read('../../../docs/examples/ppwr-k1-rule-package.json');
const RULES = fragment.rules;
const byId = (id, version) => RULES.find((rule) => rule.ruleId === id && rule.version === version);

const engine = (rule) => ({
  id: rule.ruleId, version: rule.version, sourceReference: rule.sourceReference, publicationDate: rule.publicationDate, effectiveFrom: rule.effectiveFrom,
  effectiveTo: rule.effectiveTo, status: rule.lifecycleStatus, reviewerStatus: rule.reviewerStatus, requiredInputs: rule.requiredInputs,
  requiredEvidence: rule.requiredEvidence, applicability: rule.applicability, checks: rule.checks,
});
const evaluate = (rule, input, at) => evaluateRuleForPackaging({ assessmentId: 'prepared-acts', rule: engine(rule), input: { packagingType: 'sales', country: 'PL', ...input }, at: new Date(`${at}T12:00:00.000Z`), evidence: [] });
const dayAfter = (rule) => { const d = new Date(`${rule.effectiveFrom}T12:00:00.000Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const satisfying = (condition) => ({ eq: condition.value, gt: condition.value + 1, gte: condition.value, lt: condition.value - 1, lte: condition.value })[condition.operator];
const holdsInputs = (rule) => Object.fromEntries(rule.applicability.inputConditions.map((condition) => [condition.input, satisfying(condition)]));
const violating = (check) => ({ eq: check.value === true ? false : (check.value === false ? true : check.value + 1), gte: check.value - 1, gt: check.value, lte: check.value + 1, lt: check.value })[check.operator];

test('the fragment is merged into the K1 package, rule for rule, and the package validates', () => {
  assert.doesNotThrow(() => validateRulePackage(k1));
  for (const rule of RULES) {
    const merged = k1.rules.filter((candidate) => candidate.ruleId === rule.ruleId && candidate.version === rule.version);
    assert.equal(merged.length, 1, `${rule.ruleId}@${rule.version}`);
    assert.deepEqual(merged[0], rule, `${rule.ruleId}@${rule.version} differs from the fragment`);
  }
  assert.equal(RULES.length, 11);
});

test('shape: one check per rule, required inputs are the condition inputs plus the check input, DRAFT notice, explanation key matches', () => {
  for (const rule of RULES) {
    const label = `${rule.ruleId}@${rule.version}`;
    assert.equal(rule.checks.length, 1, label);
    assert.deepEqual([...rule.requiredInputs].sort(), [...new Set([...rule.applicability.inputConditions.map((c) => c.input), rule.checks[0].input])].sort(), label);
    assert.match(rule.sourceReference, /DRAFT: no legal review has taken place/u, label);
    assert.match(rule.sourceReference, /Not tested:/u, label);
    assert.deepEqual(rule.explanationKeys, [rule.checks[0].explanationKey], label);
    assert.equal(rule.lifecycleStatus, 'draft');
    assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review');
  }
});

test('E3: a recorded violation is a FAIL with every other input absent (the conditions hold, the check input is wrong)', () => {
  for (const rule of RULES) {
    const input = { ...holdsInputs(rule), [rule.checks[0].input]: violating(rule.checks[0]) };
    assert.equal(evaluate(rule, input, dayAfter(rule)).outcome, 'FAIL', `${rule.ruleId}@${rule.version}`);
  }
});

test('E1/E2: with the check input absent the answer is UNKNOWN, with a satisfied check it is PASS (positive control)', () => {
  for (const rule of RULES) {
    const label = `${rule.ruleId}@${rule.version}`;
    assert.equal(evaluate(rule, holdsInputs(rule), dayAfter(rule)).outcome, 'UNKNOWN', label);
    const satisfied = { ...holdsInputs(rule), [rule.checks[0].input]: rule.checks[0].operator === 'eq' ? rule.checks[0].value : rule.checks[0].value + 1 };
    assert.equal(evaluate(rule, satisfied, dayAfter(rule)).outcome, 'PASS', label);
  }
});

test('E2: a format that is not stated is UNKNOWN, never NOT_APPLICABLE; a format stated as neither is NOT_APPLICABLE', () => {
  for (const id of ['PPWR-ART9-1-INDUSTRIAL-COMPOSTABLE', 'PPWR-ART9-1-HOME-COMPOSTABLE', 'PPWR-ART9-4-COMPOSTABILITY-DOCUMENTATION']) {
    const rule = byId(id, '1.0.0');
    assert.equal(evaluate(rule, {}, '2028-02-12').outcome, 'UNKNOWN', `${id} nothing recorded`);
    assert.equal(evaluate(rule, { 'derived.art91FormatApplies': null }, '2028-03-01').outcome, 'UNKNOWN', `${id} null`);
    assert.equal(evaluate(rule, { 'derived.art91FormatApplies': false }, '2028-03-01').outcome, 'NOT_APPLICABLE', `${id} stated neither`);
  }
});

test('the date of Article 9(1): nothing is decided before 2028-02-12, the rule runs on that day', () => {
  const rule = byId('PPWR-ART9-1-INDUSTRIAL-COMPOSTABLE', '1.0.0');
  assert.equal(rule.effectiveFrom, '2028-02-12');
  assert.equal(evaluate(rule, { 'derived.art91FormatApplies': true, 'derived.industrialCompostingCompatibilityStated': false }, '2028-02-11').outcome, 'NOT_APPLICABLE');
  assert.equal(evaluate(rule, { 'derived.art91FormatApplies': true, 'derived.industrialCompostingCompatibilityStated': false }, '2028-02-12').outcome, 'FAIL');
});

test('home composting: no market that requires it is NOT_APPLICABLE; an undetermined count is UNKNOWN; a recorded incompatible market is FAIL', () => {
  const rule = byId('PPWR-ART9-1-HOME-COMPOSTABLE', '1.0.0');
  const on = { 'derived.art91FormatApplies': true };
  assert.equal(evaluate(rule, { ...on, 'derived.homeCompostingRequiredMarketCount': 0, 'derived.homeCompostingIncompatibleMarketCount': 0 }, '2028-03-01').outcome, 'NOT_APPLICABLE');
  assert.equal(evaluate(rule, { ...on, 'derived.homeCompostingRequiredMarketCount': null }, '2028-03-01').outcome, 'UNKNOWN');
  assert.equal(evaluate(rule, { ...on, 'derived.homeCompostingRequiredMarketCount': 2, 'derived.homeCompostingIncompatibleMarketCount': 1 }, '2028-03-01').outcome, 'FAIL');
  assert.equal(evaluate(rule, { ...on, 'derived.homeCompostingRequiredMarketCount': 2, 'derived.homeCompostingIncompatibleMarketCount': 0 }, '2028-03-01').outcome, 'PASS');
});

test('E4: every threshold is the figure of the text with its line, and the quote in the rule starts with that figure', () => {
  for (const rule of RULES.filter((item) => item.ruleId.includes('RECYCLED-CONTENT'))) {
    const paragraph = rule.ruleId.includes('ART7-1') ? 'art_7_1' : 'art_7_2';
    const category = rule.applicability.inputConditions[0].value;
    const entry = RECYCLED_CONTENT_MINIMA[paragraph][category];
    assert.equal(rule.checks[0].value, entry.percent, rule.ruleId);
    assert.equal(rule.checks[0].operator, 'gte');
    assert.ok(rule.sourceReference.includes(`text line ${entry.line}: "${entry.quote}"`), `${rule.ruleId}: quote and line ${entry.line}`);
    assert.equal(rule.effectiveFrom, paragraph === 'art_7_1' ? '2030-01-01' : '2040-01-01');
  }
});

test('Article 7(2): the version in force on 2039-12-31 and on 2040-01-01 differ (before 2040 the rule is NOT_APPLICABLE)', () => {
  const rule = byId('PPWR-ART7-2-RECYCLED-CONTENT-D-OTHER-PLASTIC', '1.0.0');
  const input = { 'derived.recycledContentCategory': 'other_plastic', 'derived.recycledContentActDateReached72': true, 'derived.exemptionArt7Applies': false, 'derived.recycledContentPlantYearAverageLowest72': 64.9 };
  assert.equal(evaluate(rule, input, '2039-12-31').outcome, 'NOT_APPLICABLE');
  assert.equal(evaluate(rule, input, '2040-01-01').outcome, 'FAIL');
  assert.equal(evaluate(rule, { ...input, 'derived.recycledContentPlantYearAverageLowest72': 65 }, '2040-01-01').outcome, 'PASS');
});

test('a method that awaits an act: with the gate empty the answer is at most UNKNOWN, even with a recorded shortfall (7(1) and 7(2))', () => {
  for (const rule of RULES.filter((item) => item.ruleId.includes('RECYCLED-CONTENT'))) {
    const gate = rule.applicability.inputConditions[1].input;
    const input = { ...holdsInputs(rule), [rule.checks[0].input]: 0 };
    delete input[gate];
    assert.equal(evaluate(rule, input, '2045-01-01').outcome, 'UNKNOWN', `${rule.ruleId}@${rule.version} gate absent`);
    assert.equal(evaluate(rule, { ...input, [gate]: null }, '2045-01-01').outcome, 'UNKNOWN', `${rule.ruleId}@${rule.version} gate null`);
    assert.equal(evaluate(rule, { ...input, [gate]: true }, '2045-01-01').outcome, 'FAIL', `${rule.ruleId}@${rule.version} gate open: positive control`);
  }
});

test('a category that is not the rule\'s own is NOT_APPLICABLE, an undetermined category is UNKNOWN', () => {
  const rule = byId('PPWR-ART7-2-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET', '1.0.0');
  const input = { 'derived.recycledContentActDateReached72': true, 'derived.recycledContentPlantYearAverageLowest72': 1 };
  assert.equal(evaluate(rule, { ...input, 'derived.recycledContentCategory': 'other_plastic' }, '2045-01-01').outcome, 'NOT_APPLICABLE');
  assert.equal(evaluate(rule, { ...input, 'derived.recycledContentCategory': null }, '2045-01-01').outcome, 'UNKNOWN');
});

test('Article 7(4) and 7(5)(a): a recorded ground makes the 2030 and 2040 rules NOT_APPLICABLE, as the 1.1.0 rule did; no record is assessed', () => {
  const rules = RULES.filter((item) => /^PPWR-ART7-[12]-RECYCLED-CONTENT-/u.test(item.ruleId) && (item.ruleId.includes('ART7-2') || item.version === '2.0.0'));
  assert.equal(rules.length, 8);
  for (const rule of rules) {
    const label = `${rule.ruleId}@${rule.version}`;
    const base = { ...holdsInputs(rule), [rule.checks[0].input]: violating(rule.checks[0]) };
    assert.equal(evaluate(rule, { ...base, 'derived.exemptionArt7Applies': true }, dayAfter(rule)).outcome, 'NOT_APPLICABLE', label);
    assert.equal(evaluate(rule, { ...base, 'derived.exemptionArt7Applies': false }, dayAfter(rule)).outcome, 'FAIL', label);
    assert.ok(rule.requiredInputs.includes('derived.exemptionArt7Applies'), label);
    assert.doesNotMatch(rule.sourceReference, /not held as data/u, label);
  }
});
