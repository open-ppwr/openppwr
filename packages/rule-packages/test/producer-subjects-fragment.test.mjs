// The rules about a producer (`docs/examples/fragments/ppwr-k1-producer-subjects.json`): new versions 2.0.0 of rules of the K1 package, in format 2, each about
// the subject the text of the Regulation names (the producer in a Member State, in a Member State and a year, or the manufacturer).
//
// For every rule: PASS, FAIL, UNKNOWN (no record) and NOT_APPLICABLE, a recorded violation that no other missing input hides, a quotation test against the
// text, and the proof that the version 2.0.0 replaces the version of the K1 package for the same day while the K1 package itself stays as it was.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertInputsInContract, inputsReadByRule, normalizeRulePackage, ruleInputContract, selectApplicableRules, validateRulePackage,
} from '../src/index.mjs';
import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fragment = JSON.parse(readFileSync(`${root}docs/examples/fragments/ppwr-k1-producer-subjects.json`, 'utf8'));
const k1 = JSON.parse(readFileSync(`${root}docs/examples/ppwr-k1-rule-package.json`, 'utf8'));
const { rules, notes } = fragment;
const document = {
  schemaVersion: 'rule-package-2', packageId: 'openppwr-ppwr-k1-producer-subjects', packageVersion: '2026.12.14-subjects', issuer: k1.issuer, issuedAt: k1.issuedAt, jurisdiction: 'EU', rules,
};

// The subject of each rule, written out here so that the test pins it independently of the fragment (and the coverage register names this file for each).
const EXPECTED_SUBJECTS = {
  'PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED': 'operator_market',
  'PPWR-EPR-A44-2-APPLICATION-FILED': 'operator_market',
  'PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY': 'operator_market',
  'PPWR-EPR-A44-5-APPLICATION-INFORMATION-RECORDED': 'operator_market',
  'PPWR-EPR-A44-12-REGISTRATION-CHANGES-NOTIFIED': 'operator_market',
  'PPWR-EPR-A45-3-REPRESENTATIVE-MANDATE-RECORDED': 'operator_market',
  'PPWR-EPR-A55-END-USER-INFORMATION-RECORDED': 'operator_market',
  'PPWR-EPR-A47-1-AUTHORISATION-APPLIED-FOR': 'operator_market',
  'PPWR-EPR-A47-4-AUTHORISATION-CHANGES-NOTIFIED': 'operator_market',
  'PPWR-EPR-A44-7-ANNUAL-REPORT-SUBMITTED': 'operator_market_year',
  'PPWR-ART17-MANDATE-CURRENT': 'operator',
  'PPWR-ART17-MANDATE-SCOPE-LAWFUL': 'operator',
};

const engine = (rule) => ({
  id: rule.ruleId, version: rule.version, sourceReference: rule.sourceReference, publicationDate: rule.publicationDate, effectiveFrom: rule.effectiveFrom,
  effectiveTo: rule.effectiveTo, status: rule.lifecycleStatus, reviewerStatus: rule.reviewerStatus, requiredInputs: rule.requiredInputs,
  requiredEvidence: rule.requiredEvidence, applicability: rule.applicability, checks: rule.checks,
});
const AT = new Date('2027-09-01T12:00:00.000Z');
const outcome = (rule, input) => evaluateRuleForPackaging({ assessmentId: 'subjects', rule: engine(rule), input, evidence: [], at: AT }).outcome;

// A value that satisfies, and one that violates, `input <operator> value`; the engine has no other operators in these rules.
const satisfying = ({ operator, value }) => ({ eq: value, gte: value, gt: value + 1 })[operator];
const violating = ({ operator, value }) => ({ eq: typeof value === 'boolean' ? !value : value + 1, gte: value - 1, gt: value })[operator];
const cases = (rule) => {
  const [condition] = rule.applicability.inputConditions;
  const [check] = rule.checks;
  return {
    pass: { [condition.input]: satisfying(condition), [check.input]: satisfying(check) },
    fail: { [condition.input]: satisfying(condition), [check.input]: violating(check) },
    unknown: { [condition.input]: satisfying(condition), [check.input]: null },
    notApplicable: { [condition.input]: violating(condition), [check.input]: null },
    conditionUnknownCheckViolated: { [condition.input]: null, [check.input]: violating(check) },
    conditionUnknownCheckUnknown: { [condition.input]: null, [check.input]: null },
  };
};

test('the fragment is a valid format 2 package: 12 rules, every one a draft awaiting review, about the subject its note names, reading only inputs of that subject', () => {
  const validated = validateRulePackage(document);
  assert.equal(validated.rules.length, 12);
  assert.doesNotThrow(() => assertInputsInContract(validated));
  const kinds = new Map();
  for (const rule of rules) {
    assert.equal(rule.version, '2.0.0');
    assert.equal(rule.lifecycleStatus, 'draft');
    assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review');
    assert.deepEqual(rule.requiredEvidence, []);
    assert.equal(rule.checks.length, 1, rule.ruleId);
    assert.ok(rule.checks[0].input.startsWith('subject.') && rule.applicability.inputConditions[0].input.startsWith('subject.'), rule.ruleId);
    assert.deepEqual([...rule.requiredInputs].sort(), [...inputsReadByRule(rule)].sort(), rule.ruleId);
    assert.ok(!('packagingTypes' in rule.applicability), `${rule.ruleId}: format 2 has no packagingTypes`);
    assert.match(rule.sourceReference, /Regulation \(EU\) 2025\/40, Article \d+/u);
    assert.match(rule.sourceReference, /REQUIRES HUMAN DE REGULATORY REVIEW/u);
    kinds.set(rule.subjectKind, (kinds.get(rule.subjectKind) ?? 0) + 1);
  }
  assert.deepEqual(Object.fromEntries(rules.map((rule) => [rule.ruleId, rule.subjectKind])), EXPECTED_SUBJECTS);
  assert.deepEqual(Object.fromEntries(kinds), { operator_market: 9, operator_market_year: 1, operator: 2 });
  for (const note of notes.filter((item) => item.subjectKind !== 'packaging')) {
    for (const ruleId of note.ruleIds) assert.equal(rules.find((rule) => rule.ruleId === ruleId).subjectKind, note.subjectKind, ruleId);
    assert.match(note.citation, /Article \d+/u);
  }
});

test('every rule: PASS, FAIL, UNKNOWN for no record, NOT_APPLICABLE; and an unresolved condition never gives FAIL (the engine answers UNKNOWN; the inputs resolve the condition whenever a violation is recorded)', () => {
  for (const rule of rules) {
    const c = cases(rule);
    assert.equal(outcome(rule, c.pass), 'PASS', `${rule.ruleId} pass`);
    assert.equal(outcome(rule, c.fail), 'FAIL', `${rule.ruleId} fail`);
    assert.equal(outcome(rule, c.unknown), 'UNKNOWN', `${rule.ruleId} no record`);
    assert.equal(outcome(rule, c.notApplicable), 'NOT_APPLICABLE', `${rule.ruleId} not applicable`);
    assert.equal(outcome(rule, c.conditionUnknownCheckViolated), 'UNKNOWN', `${rule.ruleId}: the applicability is not known, so the rule does not decide`);
    assert.equal(outcome(rule, c.conditionUnknownCheckUnknown), 'UNKNOWN', `${rule.ruleId}: nothing recorded is UNKNOWN`);
    assert.equal(outcome(rule, {}), 'UNKNOWN', `${rule.ruleId}: no inputs at all`);
  }
});

test('the rules that must never fail on a missing record are written so: their check holds only for a recorded true, and an unrecorded value is UNKNOWN, not FAIL', () => {
  for (const id of ['PPWR-EPR-A44-5-APPLICATION-INFORMATION-RECORDED', 'PPWR-EPR-A45-3-REPRESENTATIVE-MANDATE-RECORDED', 'PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED']) {
    const rule = rules.find((item) => item.ruleId === id);
    const c = cases(rule);
    assert.equal(outcome(rule, c.unknown), 'UNKNOWN', id);
  }
  // control: the helper really does separate the answers; swapping the satisfying and violating values flips PASS and FAIL
  const rule = rules[0];
  const c = cases(rule);
  assert.notEqual(outcome(rule, c.pass), outcome(rule, c.fail));
});

test('a rule version 2.0.0 replaces the version of the K1 package on the same day; the K1 package is unchanged and format 1', () => {
  assert.equal(k1.schemaVersion, 'rule-package-1');
  assert.ok(!k1.rules.some((rule) => 'subjectKind' in rule));
  const before = normalizeRulePackage(validateRulePackage(k1)).rules;
  const together = [...before, ...normalizeRulePackage(validateRulePackage(document)).rules];
  const selectedBefore = selectApplicableRules(before, { at: AT });
  const selected = selectApplicableRules(together, { at: AT });
  for (const rule of rules) {
    const old = selectedBefore.find((item) => item.ruleId === rule.ruleId);
    assert.ok(old, `${rule.ruleId} is in force in the K1 package`);
    assert.notEqual(old.version, '2.0.0');
    assert.equal(old.subjectKind, 'packaging');
    const now = selected.find((item) => item.ruleId === rule.ruleId);
    assert.equal(now.version, '2.0.0', rule.ruleId);
    assert.equal(now.subjectKind, rule.subjectKind, rule.ruleId);
  }
  // control: a rule of the fragment that is not selected stays at its K1 version when the fragment is left out
  assert.ok(selectedBefore.every((rule) => rule.version !== '2.0.0' || !rules.some((item) => item.ruleId === rule.ruleId)));
});

test('the inputs of the contract that the rules read exist for the kind of the rule, and no rule reads an input of another kind', () => {
  const contract = new Map(ruleInputContract().inputs.map((input) => [input.name, input]));
  for (const rule of rules) for (const name of inputsReadByRule(rule)) assert.ok(contract.get(name)?.subjectKinds?.includes(rule.subjectKind), `${rule.ruleId} reads ${name}`);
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
  // control: a changed passage is found missing
  assert.ok(!source.includes(normalise('Producers shall not make available packaging on the moon')));
});
