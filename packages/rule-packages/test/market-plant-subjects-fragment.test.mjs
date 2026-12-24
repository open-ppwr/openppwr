// The rules about a packaging on one market and about a plant in a year (`docs/examples/fragments/ppwr-k1-market-plant-subjects.json`): new versions of rules of the K1
// package, in format 2, each about the subject the text of the Regulation names.
//
// For every rule: PASS, FAIL, UNKNOWN (no record) and NOT_APPLICABLE, a recorded violation that no other missing input hides, a quotation test against the text,
// and the proof that the new version replaces the version of the K1 package from its date while the K1 package itself stays as it was. A packaging in two
// countries with a derogation in one gives two different results, with the inputs the product computes for each.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  applicabilityForEvaluation, assertInputsInContract, inputsReadByRule, normalizeRulePackage, ruleInputContract, selectApplicableRules, validateRulePackage,
} from '../src/index.mjs';
import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';
import { computeMarketSubjectInputs } from '../../../apps/api/src/subject-inputs-market.mjs';
import { computePlantYearSubjectInputs } from '../../../apps/api/src/subject-inputs-plant.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fragment = JSON.parse(readFileSync(`${root}docs/examples/fragments/ppwr-k1-market-plant-subjects.json`, 'utf8'));
const k1 = JSON.parse(readFileSync(`${root}docs/examples/ppwr-k1-rule-package.json`, 'utf8'));
const { rules, notes } = fragment;
const document = {
  schemaVersion: 'rule-package-2', packageId: 'openppwr-ppwr-k1-market-plant-subjects', packageVersion: '2026.12.14-subjects', issuer: k1.issuer, issuedAt: k1.issuedAt, jurisdiction: 'EU', rules,
};

// The subject and version of each rule, written out here so that the test pins them independently of the fragment (the coverage register names this file for each).
const EXPECTED = {
  'PPWR-ART25-PROHIBITED-FORMATS': ['2.0.0', 'packaging_market'],
  'PPWR-ART9-1-HOME-COMPOSTABLE': ['2.0.0', 'packaging_market'],
  'PPWR-ART26-1-REUSE-SYSTEM-INCENTIVE': ['2.0.0', 'packaging_market'],
  'PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET': ['3.0.0', 'plant_year'],
  'PPWR-ART7-1-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER': ['3.0.0', 'plant_year'],
  'PPWR-ART7-1-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE': ['3.0.0', 'plant_year'],
  'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC': ['3.0.0', 'plant_year'],
  'PPWR-ART7-2-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET': ['2.0.0', 'plant_year'],
  'PPWR-ART7-2-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER': ['2.0.0', 'plant_year'],
  'PPWR-ART7-2-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE': ['2.0.0', 'plant_year'],
  'PPWR-ART7-2-RECYCLED-CONTENT-D-OTHER-PLASTIC': ['2.0.0', 'plant_year'],
  'PPWR-K1-A24-1-EMPTY-SPACE': ['3.0.0', 'packaging'],
  'PPWR-ART24-4-EMPTY-SPACE-MINIMUM-NECESSARY': ['2.0.0', 'packaging'],
};

const engine = (rule) => ({
  id: rule.ruleId, version: rule.version, sourceReference: rule.sourceReference, publicationDate: rule.publicationDate, effectiveFrom: rule.effectiveFrom,
  effectiveTo: rule.effectiveTo, status: rule.lifecycleStatus, reviewerStatus: rule.reviewerStatus, requiredInputs: rule.requiredInputs,
  requiredEvidence: rule.requiredEvidence, applicability: applicabilityForEvaluation(rule.applicability), checks: rule.checks,
});
const atOf = (rule) => new Date(`${rule.effectiveFrom}T12:00:00.000Z`);
const outcome = (rule, input) => evaluateRuleForPackaging({ assessmentId: 'subjects', rule: engine(rule), input, evidence: [], at: atOf(rule) }).outcome;

const satisfying = ({ operator, value }) => ({ eq: value, gte: value, lte: value, gt: value + 1 })[operator];
const violating = ({ operator, value }) => ({ eq: typeof value === 'boolean' ? !value : value + 1, gte: value - 1, lte: value + 1, gt: value })[operator];
const subjectRules = rules.filter((rule) => rule.subjectKind !== 'packaging');
// The conditions that decide whether the rule applies, apart from the structural one (the level of the packaging).
const cases = (rule) => {
  const conditions = rule.applicability.inputConditions;
  const check = rule.checks[0];
  const allHold = Object.fromEntries(conditions.map((condition) => [condition.input, satisfying(condition)]));
  const out = {
    pass: { ...allHold, [check.input]: satisfying(check) },
    fail: { ...allHold, [check.input]: violating(check) },
    unknown: { ...allHold, [check.input]: null },
    // one condition at a time does not hold: the rule is not about this subject, whatever the check holds
    notApplicable: conditions.map((condition) => ({ ...allHold, [condition.input]: violating(condition), [check.input]: null })),
    // one condition at a time is not recorded while the check records a violation: the result is UNKNOWN, so the inputs must resolve the condition whenever a violation is recorded
    conditionUnknownCheckViolated: conditions.map((condition) => ({ ...allHold, [condition.input]: null, [check.input]: violating(check) })),
  };
  return out;
};

test('the fragment is a valid format 2 package, every rule a draft awaiting review, about the subject its note names, reading only inputs of that subject', () => {
  const validated = validateRulePackage(document);
  assert.equal(validated.rules.length, 13);
  assert.doesNotThrow(() => assertInputsInContract(validated));
  for (const rule of rules) {
    assert.equal(rule.lifecycleStatus, 'draft');
    assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review');
    assert.deepEqual(rule.requiredEvidence, []);
    assert.equal(rule.checks.length, 1, rule.ruleId);
    assert.ok(!('packagingTypes' in rule.applicability), `${rule.ruleId}: format 2 has no packagingTypes`);
    assert.match(rule.sourceReference, /Regulation \(EU\) 2025\/40, Article \d+/u);
    assert.match(rule.sourceReference, /REQUIRES HUMAN DE REGULATORY REVIEW/u);
  }
  for (const rule of subjectRules) assert.deepEqual([...rule.requiredInputs].sort(), [...inputsReadByRule(rule)].sort(), rule.ruleId);
  assert.deepEqual(Object.fromEntries(rules.map((rule) => [rule.ruleId, [rule.version, rule.subjectKind]])), EXPECTED);
  for (const note of notes.filter((item) => item.subjectKind !== 'packaging')) {
    for (const ruleId of note.ruleIds) assert.equal(rules.find((rule) => rule.ruleId === ruleId).subjectKind, note.subjectKind, ruleId);
    assert.match(note.citation, /Article \d+/u);
  }
  // Article 39(2) was examined and stays a rule about the packaging; the note says why
  const stay = notes.find((note) => note.ruleIds.includes('PPWR-ART39-2-DECLARATION-LANGUAGES'));
  assert.equal(stay.subjectKind, 'packaging');
  assert.match(stay.citation, /no country/u);
});

test('every market and plant rule: PASS, FAIL, UNKNOWN for no record, NOT_APPLICABLE; an unresolved condition is UNKNOWN, never FAIL and never PASS', () => {
  assert.equal(subjectRules.length, 11);
  for (const rule of subjectRules) {
    const c = cases(rule);
    assert.equal(outcome(rule, c.pass), 'PASS', `${rule.ruleId} pass`);
    assert.equal(outcome(rule, c.fail), 'FAIL', `${rule.ruleId} fail`);
    assert.equal(outcome(rule, c.unknown), 'UNKNOWN', `${rule.ruleId} no record`);
    for (const input of c.notApplicable) assert.equal(outcome(rule, input), 'NOT_APPLICABLE', `${rule.ruleId} not applicable`);
    for (const input of c.conditionUnknownCheckViolated) assert.equal(outcome(rule, input), 'UNKNOWN', `${rule.ruleId}: an unresolved condition does not decide`);
    assert.equal(outcome(rule, {}), 'UNKNOWN', `${rule.ruleId}: no inputs at all`);
  }
  // control: swapping the satisfying and violating values flips PASS and FAIL
  const [rule] = subjectRules;
  assert.notEqual(outcome(rule, cases(rule).pass), outcome(rule, cases(rule).fail));
});

test('the Article 24 rules scope by the level of the packaging: the right level is judged, another level is out of scope, no level is UNKNOWN', () => {
  const empty = rules.find((rule) => rule.ruleId === 'PPWR-K1-A24-1-EMPTY-SPACE');
  const base = { 'derived.emptySpaceRatio': 0.4, 'derived.exemptionArt24EmptySpaceApplies': false };
  assert.equal(outcome(empty, { ...base, packagingLevel: 'transport' }), 'PASS');
  assert.equal(outcome(empty, { ...base, 'derived.emptySpaceRatio': 0.6, packagingLevel: 'ecommerce' }), 'FAIL');
  assert.equal(outcome(empty, { ...base, packagingLevel: 'sales' }), 'NOT_APPLICABLE');
  assert.equal(outcome(empty, { ...base }), 'UNKNOWN');
  const minimum = rules.find((rule) => rule.ruleId === 'PPWR-ART24-4-EMPTY-SPACE-MINIMUM-NECESSARY');
  assert.equal(outcome(minimum, { 'derived.emptySpaceMinimumNecessaryStated': true, packagingLevel: 'sales' }), 'PASS');
  assert.equal(outcome(minimum, { 'derived.emptySpaceMinimumNecessaryStated': false, packagingLevel: 'sales' }), 'FAIL');
  assert.equal(outcome(minimum, { 'derived.emptySpaceMinimumNecessaryStated': false, packagingLevel: 'transport' }), 'NOT_APPLICABLE');
});

test('a packaging in two countries with a derogation in one gives two different results, with the inputs the product computes for each country', () => {
  const rule = rules.find((item) => item.ruleId === 'PPWR-ART25-PROHIBITED-FORMATS');
  const at = atOf(rule);
  const shared = {
    at, reusable: false, plasticPresent: true,
    formatClassifications: [{ id: 'c1', formatClass: 'annex_v_2_fresh_fruit_vegetables_unprocessed', unprocessedFreshFruitVegetables: true, prepackedContentMassG: 1000 }],
    formatDerogations: [{ id: 'd-FR', countryCode: 'FR', kind: 'annex_v_point_2_exemption', effect: 'placing_on_market_permitted', annexVRow: 2, inForceFrom: '2030-01-01', inForceTo: '2031-12-31' }],
  };
  const result = (country) => outcome(rule, computeMarketSubjectInputs({ country, ...shared }).inputs);
  assert.equal(result('FR'), 'PASS');
  assert.equal(result('DE'), 'FAIL');
  assert.equal(result('CH'), 'NOT_APPLICABLE', 'a market outside the Union is not judged');
  // control: the packaging-level version 1.1.0 of the K1 package gives one result for both countries
  const v1 = k1.rules.find((item) => item.ruleId === rule.ruleId && item.version === '1.1.0');
  const asOne = outcome({ ...v1, subjectKind: 'packaging', applicability: { countries: [], inputConditions: [] }, lifecycleStatus: 'draft' }, { 'derived.prohibitedFormatUnexemptedMarketCount': 1 });
  assert.equal(asOne, 'FAIL');
});

test('Article 9(1) and Article 26(1) per country: a recorded violation in one State is not hidden by another State, and a State with no record is UNKNOWN', () => {
  const home = rules.find((item) => item.ruleId === 'PPWR-ART9-1-HOME-COMPOSTABLE');
  const homeShared = {
    at: atOf(home), homeRequirements: [{ id: 'n1', countryCode: 'DE', required: true }, { id: 'n2', countryCode: 'PL', required: true }],
    homeStatements: [{ id: 'h1', countryCode: 'DE', compatible: false }, { id: 'h2', countryCode: 'PL', compatible: true, standardReference: 'EN 13432', evidenceId: 'f' }],
    citableEvidenceIds: new Set(['f']),
  };
  const homeOutcome = (country) => outcome(home, { 'derived.art91FormatApplies': true, ...computeMarketSubjectInputs({ country, ...homeShared }).inputs });
  assert.equal(homeOutcome('DE'), 'FAIL');
  assert.equal(homeOutcome('PL'), 'PASS');
  assert.equal(homeOutcome('FR'), 'UNKNOWN', 'no requirement is recorded for FR');
  const reuse = rules.find((item) => item.ruleId === 'PPWR-ART26-1-REUSE-SYSTEM-INCENTIVE');
  const row = (countryCode, hasCollectionIncentive) => ({ id: `m-${countryCode}`, supersedesId: null, countryCode, usesExistingSystem: null, hasCollectionIncentive, statedOn: '2026-08-12' });
  const reuseShared = { at: atOf(reuse), reusable: true, reuse: { system: { loopType: 'closed_loop' }, facts: [], marketRows: [row('DE', false), row('FR', true)], requirements: [], confirmations: [] } };
  const reuseOutcome = (country) => outcome(reuse, { reusable: true, ...computeMarketSubjectInputs({ country, ...reuseShared }).inputs });
  assert.equal(reuseOutcome('DE'), 'FAIL');
  assert.equal(reuseOutcome('FR'), 'PASS');
  assert.equal(reuseOutcome('PL'), 'UNKNOWN');
});

test('a plant with two packagings at 20 % and 40 % in equal quantities has 30 % in the year; the rule judges that figure once for the plant', () => {
  const rule = rules.find((item) => item.ruleId === 'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC');
  const plants = [{ operatorId: '11111111-1111-4111-8111-111111111111', plantCode: 'P1' }];
  const profile = (recycled) => ({ category: 'other_plastic', plasticMassG: '10', recycledPlasticMassG: String(recycled) });
  const computed = computePlantYearSubjectInputs({
    plants, act: { enteredIntoForceOn: '2027-01-01' },
    production: [{ packagingId: 'A', plantCode: 'P1', calendarYear: 2030, unitsProduced: 100 }, { packagingId: 'B', plantCode: 'P1', calendarYear: 2030, unitsProduced: 100 }],
    profiles: new Map([['A', profile(2)], ['B', profile(4)]]), packagingIds: ['A', 'B'],
  });
  const [entry] = [...computed.subjects.values()];
  assert.equal(entry.inputs['subject.recycledContentAverage71D'], 30);
  assert.equal(outcome(rule, entry.inputs), 'FAIL', '30 % is below the 35 % of point (d); one result, not one per packaging');
  assert.equal(computed.subjects.size, 1);
  // the same plant with the minimum reached, with no act recorded, and in a year the paragraph does not reach
  const better = computePlantYearSubjectInputs({ plants, act: { enteredIntoForceOn: '2027-01-01' }, production: [{ packagingId: 'A', plantCode: 'P1', calendarYear: 2030, unitsProduced: 1 }], profiles: new Map([['A', profile(4)]]), packagingIds: ['A'] });
  assert.equal(outcome(rule, [...better.subjects.values()][0].inputs), 'PASS');
  const noAct = computePlantYearSubjectInputs({ plants, act: null, production: [{ packagingId: 'A', plantCode: 'P1', calendarYear: 2030, unitsProduced: 1 }], profiles: new Map([['A', profile(1)]]), packagingIds: ['A'] });
  assert.equal(outcome(rule, [...noAct.subjects.values()][0].inputs), 'UNKNOWN', 'no act under Article 7(8): UNKNOWN, even though the average is far below the minimum');
  const early = computePlantYearSubjectInputs({ plants, act: { enteredIntoForceOn: '2027-01-01' }, production: [{ packagingId: 'A', plantCode: 'P1', calendarYear: 2029, unitsProduced: 1 }], profiles: new Map([['A', profile(1)]]), packagingIds: ['A'] });
  assert.equal(outcome(rule, [...early.subjects.values()][0].inputs), 'NOT_APPLICABLE');
  // a category the plant did not make is not applicable to it
  const pet = rules.find((item) => item.ruleId === 'PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET');
  assert.equal(outcome(pet, entry.inputs), 'NOT_APPLICABLE');
});

test('a plant with a packaging that is not known keeps a shortfall no gap can lift, and does not report one a gap could lift', () => {
  const rule = rules.find((item) => item.ruleId === 'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC');
  const plants = [{ operatorId: '11111111-1111-4111-8111-111111111111', plantCode: 'P1' }];
  const unknownShare = { category: 'other_plastic', plasticMassG: '10', recycledPlasticMassG: null, massReason: 'recycled_share_not_stated' };
  const run = (recycled, unitsOfKnown, unitsOfUnknown) => [...computePlantYearSubjectInputs({
    plants, act: { enteredIntoForceOn: '2027-01-01' },
    production: [{ packagingId: 'A', plantCode: 'P1', calendarYear: 2030, unitsProduced: unitsOfKnown }, { packagingId: 'U', plantCode: 'P1', calendarYear: 2030, unitsProduced: unitsOfUnknown }],
    profiles: new Map([['A', { category: 'other_plastic', plasticMassG: '10', recycledPlasticMassG: String(recycled) }], ['U', unknownShare]]), packagingIds: ['A', 'U'],
  }).subjects.values()][0].inputs;
  assert.equal(outcome(rule, run(1, 1000, 1)), 'FAIL', 'the known 10 % stays below 35 % even with the unknown packaging at 100 %');
  assert.equal(outcome(rule, run(1, 1, 1000000)), 'UNKNOWN', 'the unknown packaging is large enough to lift the average above 35 %');
  assert.equal(outcome(rule, run(9, 1000, 1)), 'UNKNOWN', 'the known 90 % does not settle the plant while a packaging is not known');
});

test('the new versions replace the versions of the K1 package from their date; the K1 package is unchanged and format 1', () => {
  assert.equal(k1.schemaVersion, 'rule-package-1');
  assert.ok(!k1.rules.some((rule) => 'subjectKind' in rule));
  const before = normalizeRulePackage(validateRulePackage(k1)).rules;
  const together = [...before, ...normalizeRulePackage(validateRulePackage(document)).rules];
  for (const rule of rules) {
    const at = atOf(rule);
    const selectedBefore = selectApplicableRules(before, { at });
    const selected = selectApplicableRules(together, { at });
    const old = selectedBefore.find((item) => item.ruleId === rule.ruleId);
    assert.ok(old, `${rule.ruleId} is in force in the K1 package on ${rule.effectiveFrom}`);
    assert.equal(old.subjectKind, 'packaging');
    assert.notEqual(old.version, rule.version);
    const now = selected.find((item) => item.ruleId === rule.ruleId);
    assert.equal(now.version, rule.version, rule.ruleId);
    assert.equal(now.subjectKind, rule.subjectKind, rule.ruleId);
  }
});

test('every input of the contract that the market and plant rules read is computed for their kind', () => {
  const contract = new Map(ruleInputContract().inputs.map((input) => [input.name, input]));
  for (const rule of subjectRules) for (const name of inputsReadByRule(rule)) {
    const input = contract.get(name);
    assert.ok(input, `${rule.ruleId} reads ${name}`);
    if (name.startsWith('subject.')) assert.ok(input.subjectKinds.includes(rule.subjectKind), `${rule.ruleId} reads ${name}`);
  }
});

const DOUBLE = /[\u201c\u201d\u201e\u201f"]/gu;
const normalise = (text) => text.replace(/[\u00a0\u2009\u202f]/gu, ' ').replace(/[\u2018\u2019]/gu, "'").replace(DOUBLE, '"').replace(/\s+/gu, ' ').trim().toLowerCase();
const passages = (text) => [...text.replace(DOUBLE, '"').matchAll(/"([^"]+)"/gu)].flatMap((match) => match[1].split(/\[[^\]]*\]/u))
  .map((part) => normalise(part).replace(/^[\s,;:.)]+|[\s,;:.(]+$/gu, '')).filter((passage) => passage.length >= 12);
const sourcePath = process.env.OPENPPWR_REGULATION_TEXT || join(root, '_robocze', 'ppwr-2025-40-en.txt');

test('every passage in double quotation marks of the rules and of the notes is a passage of the Regulation (checked when the text is present); the quotation marks are balanced', () => {
  const texts = [...rules.map((rule) => [rule.ruleId, rule.sourceReference]), ...notes.map((note) => [note.question, note.citation])];
  for (const [name, text] of texts) assert.equal((text.replace(DOUBLE, '"').match(/"/gu) ?? []).length % 2, 0, name);
  if (!existsSync(sourcePath)) return;
  const source = normalise(readFileSync(sourcePath, 'utf8'));
  for (const [name, text] of texts) for (const passage of passages(text)) assert.ok(source.includes(passage), `${name}: "${passage}" is not in the text`);
  assert.ok(!source.includes(normalise('Producers shall not make available packaging on the moon')));
});
