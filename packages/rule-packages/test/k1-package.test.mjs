// The K1 rule package: regulatory content that comes from the text of Regulation (EU) 2025/40 and from
// nothing else.
//
// What this file protects, in the order a reviewer would ask about it:
//   1. the package loads with the same function the API applies on submission;
//   2. every rule can be traced to an article and a URL, and says what its threshold rests on and what
//      is missing (a rule whose origin cannot be named is rejected, and that rejection is exercised here);
//   3. no rule applies before the Regulation does (12 August 2026) - the validator does NOT check this, so
//      the test carries its own check and proves that check can fail;
//   4. nothing from a Commission act that does not exist has crept in (recyclability classes, recycled
//      content shares, compostability, minimisation, reuse rotations, labels, the register format);
//   5. through the real assessment engine: missing data is UNKNOWN and never PASS, and every threshold
//      behaves correctly on both sides of its boundary;
//   6. the crystal glass derogation (Delegated Decision (EU) 2026/1948): a packaging under it is never
//      reported as non-compliant, and that claim is proved with a control that can fail.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';
import { computePfas } from '../../packaging-master/src/index.mjs';
import { createGaps, evaluateAssessment } from '../../assessment/src/index.mjs';
import { describeRuleCollisions, evaluateInputConditions, rulePackageDigest, selectApplicableRules, validateRulePackage } from '../src/index.mjs';

const path = fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url));
const document = JSON.parse(readFileSync(path, 'utf8'));
const everything = validateRulePackage(document);
// Package 2026.12.8 merged the EPR, re-use system and minimisation rules into this package and added the rules of the second
// coverage round; those are tested in `rules2-package.test.mjs`. This file keeps the reading of package 2026.12.7: `validated` is
// the package without them, so the counts and the selections below describe that set exactly as before.
// 2026.12.9 adds the rules of the second coverage round and new versions of five existing rules; `rules2-package.test.mjs` covers them.
const ADDED_VERSIONS = new Set([
  'PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET@1.1.0', 'PPWR-ART7-1-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER@1.1.0',
  'PPWR-ART7-1-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE@1.1.0', 'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC@1.1.0',
  'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED@1.1.0', 'PPWR-K1-A24-1-EMPTY-SPACE@2.0.0', 'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE@2.0.0',
  // Rules of the 1.4.0 fragments (national producer registers, compostability, recycled content per plant and year).
  'PPWR-EPR-A44-2-APPLICATION-FILED@1.0.0',
  'PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY@1.0.0',
  'PPWR-EPR-A44-5-APPLICATION-INFORMATION-RECORDED@1.0.0',
  'PPWR-EPR-A44-7-ANNUAL-REPORT-SUBMITTED@1.0.0',
  'PPWR-EPR-A44-12-REGISTRATION-CHANGES-NOTIFIED@1.1.0',
  'PPWR-ART9-1-INDUSTRIAL-COMPOSTABLE@1.0.0',
  'PPWR-ART9-1-HOME-COMPOSTABLE@1.0.0',
  'PPWR-ART9-4-COMPOSTABILITY-DOCUMENTATION@1.0.0',
  'PPWR-ART7-2-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET@1.0.0',
  'PPWR-ART7-2-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER@1.0.0',
  'PPWR-ART7-2-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE@1.0.0',
  'PPWR-ART7-2-RECYCLED-CONTENT-D-OTHER-PLASTIC@1.0.0',
  'PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET@2.0.0',
  'PPWR-ART7-1-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER@2.0.0',
  'PPWR-ART7-1-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE@2.0.0',
  'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC@2.0.0',
  // Versions added after 1.2.0 for review R1b (a missing input must not hide a recorded violation; see no-hiding.test.mjs).
  // Rules that read a recorded fact without any file (rule fix of 1.4.0; tested in rules-recorded-findings.test.mjs).
  'PPWR-K1-A14-CLAIM-DECLARED-NOT-BEYOND-MINIMUM@1.0.0', 'PPWR-K1-A5-4-HEAVY-METALS-EXCEEDANCE-RECORDED@1.0.0', 'PPWR-K1-A5-5A-PFAS-SINGLE-AT-OR-ABOVE-LIMIT-RECORDED@1.0.0',
  'PPWR-K1-A5-5B-PFAS-SUM-AT-OR-ABOVE-LIMIT-RECORDED@1.0.0', 'PPWR-K1-A5-5C-PFAS-TOTAL-AT-OR-ABOVE-LIMIT-RECORDED@1.0.0',
  'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED@1.0.0',
  // Review R3: the next working day after the due day, and the retention of the supplier information of Article 22(2), each a new version beside the released one.
  'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME@1.2.0', 'PPWR-ART15-10-AUTHORITY-RESPONSES-COMPLETE@1.1.0', 'PPWR-ART18-8-IMPORTER-REQUEST-ANSWERED-IN-TIME@1.1.0', 'PPWR-ART18-8-IMPORTER-RESPONSES-COMPLETE@1.1.0',
  'PPWR-ART17-2D-REPRESENTATIVE-REQUEST-ANSWERED-IN-TIME@1.1.0', 'PPWR-ART17-2D-REPRESENTATIVE-RESPONSES-COMPLETE@1.1.0', 'PPWR-ART22-CHAIN-OF-CUSTODY-RETENTION@1.1.0', 'PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED@1.1.0',
  'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME@1.1.0', 'PPWR-ART21-DEEMED-PRODUCER@1.2.0', 'PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED@1.1.0', 'PPWR-ART25-PROHIBITED-FORMATS@1.1.0', 'PPWR-ART22-CHAIN-OF-CUSTODY-RETENTION@1.0.0',
]);
const ADDED_RULE_IDS = /^PPWR-(EPR|ART26|ART27|ART10|ART24-4|ART15-7|ART18-4|ART12-8|ART35|ART39-2|ART6-10|ART18-6|ART19-5|ART18-8|ART17-2D|ART17-2-REPRESENTATIVE|ART11-3|ART14-2|ART17-2B|ART17-2C|ART17-2E|ART15-2-EU|ART15-12|ART29-2|ART29-3|ART18-7|ART22-1B|ART15-10-AUTHORITY-RESPONSES|ART12-1-DEPOSIT|ART18-2-IMPORTER|ART55-2|ART19-6|ART4-4|ART5-6|ART7-6|ART16-2|ART19-3|ART58-4|ART60-3|K1-A5-5C-FLUORINE)-/u;
const isAddedLater = (rule) => ADDED_RULE_IDS.test(rule.ruleId) || ADDED_VERSIONS.has(`${rule.ruleId}@${rule.version}`);
const validated = { ...everything, rules: everything.rules.filter((rule) => !isAddedLater(rule)), packageVersion: '2026.12.7' };
// Rules are listed in ascending version order per rule id, so the map holds the latest version of each rule
// (the one in force today); byVersion reaches the earlier ones, which stay in the package on purpose.
// Versions added by package 2026.12.7 are tested in their own tests below; `byId` keeps the 2026.12.6 reading of each rule.
const ADDED_2026_12_7 = new Set(['PPWR-K1-A5-4-HEAVY-METALS@3.0.0', 'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM@2.1.0', 'PPWR-K1-A14-CLAIM-SCOPE-STATED@2.1.0', 'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED@1.1.0']);
const byId = new Map(validated.rules.filter((rule) => !ADDED_2026_12_7.has(`${rule.ruleId}@${rule.version}`)).map((rule) => [rule.ruleId, rule]));
const byVersion = new Map(validated.rules.map((rule) => [`${rule.ruleId}@${rule.version}`, rule]));
const HEAVY = 'PPWR-K1-A5-4-HEAVY-METALS';
const ENFORCEABLE = 'derived.heavyMetalsLimitEnforceable';

// Date from which Regulation (EU) 2025/40 applies (Article 71). A rule of this package may not be in force
// earlier: the retired bootstrap rule applied from 2025-01-01, before the Regulation applied at all.
const REGULATION_APPLIES_FROM = '2026-08-12';

// The validator accepts any calendar date for `effectiveFrom`. This helper is what turns "a date before the
// Regulation applies" into a defect; the negative control below shows that it fires.
function datingDefects(rulePackage) {
  return rulePackage.rules
    .filter((rule) => rule.effectiveFrom < REGULATION_APPLIES_FROM)
    .map((rule) => ({ ruleId: rule.ruleId, effectiveFrom: rule.effectiveFrom }));
}

function engineRule(rule) {
  // The shape the assessment engine takes (the API maps a stored rule version the same way).
  return {
    id: rule.ruleId,
    version: rule.version,
    sourceReference: rule.sourceReference,
    publicationDate: rule.publicationDate,
    effectiveFrom: rule.effectiveFrom,
    effectiveTo: rule.effectiveTo,
    status: rule.lifecycleStatus,
    reviewerStatus: rule.reviewerStatus,
    requiredInputs: rule.requiredInputs,
    requiredEvidence: rule.requiredEvidence,
    applicability: rule.applicability,
    checks: rule.checks,
  };
}

function acceptedEvidence(rule) {
  return rule.requiredEvidence.map((type, index) => ({
    id: `evidence-${index}`, type, status: 'accepted', scanStatus: 'clean', expired: false,
  }));
}

function evaluate(ruleId, input, { at = new Date('2030-06-01T00:00:00.000Z'), evidence = true, version = null } = {}) {
  const rule = version ? byVersion.get(`${ruleId}@${version}`) : byId.get(ruleId);
  return evaluateAssessment({
    assessmentId: 'k1-test',
    rule: engineRule(rule),
    input: { packagingType: 'transport', country: 'PL', ...input },
    evidence: evidence ? acceptedEvidence(rule) : [],
    at,
  });
}

// ---------------------------------------------------------------------------------------------------------
// 1. Loading
// ---------------------------------------------------------------------------------------------------------

test('the K1 package validates with the function the API applies on submission', () => {
  assert.equal(validated.packageId, 'openppwr-ppwr-k1');
  assert.equal(validated.rules.length, 39, 'four rule versions added in 2026.12.7 (heavy metals 3.0.0, the two Article 14 rules 2.1.0, Article 11(1) 1.1.0); before: fifteen K1 rule versions (nine rules; heavy metals, the three PFAS rules and the two Article 14 rules each in 1.0.0 and 2.0.0), twelve operator-duty rules, and eight rules of Articles 5(1), 7(1), 11, 22 and 25');
  assert.equal(validated.packageVersion, '2026.12.7');
  assert.equal(rulePackageDigest(validated).length, 64);
  assert.equal(validated.signature, null, 'a package in a repository carries no issuer signature');
  assert.deepEqual([...byId.keys()].sort(), [
    'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED',
    'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME',
    'PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE',
    'PPWR-ART15-8-AUTHORITIES-INFORMED',
    'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED',
    'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE',
    'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED',
    'PPWR-ART17-MANDATE-CURRENT',
    'PPWR-ART17-MANDATE-SCOPE-LAWFUL',
    'PPWR-ART18-IMPORTER-DETAILS',
    'PPWR-ART18-IMPORTER-VERIFICATIONS',
    'PPWR-ART19-DISTRIBUTOR-VERIFICATIONS',
    'PPWR-ART21-DEEMED-PRODUCER',
    'PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED',
    'PPWR-ART25-PROHIBITED-FORMATS',
    'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT',
    'PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET',
    'PPWR-ART7-1-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER',
    'PPWR-ART7-1-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE',
    'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC',
    'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM',
    'PPWR-K1-A14-CLAIM-SCOPE-STATED',
    'PPWR-K1-A15-5-IDENTIFICATION',
    'PPWR-K1-A15-6-MANUFACTURER-DETAILS',
    'PPWR-K1-A24-1-EMPTY-SPACE',
    'PPWR-K1-A5-4-HEAVY-METALS',
    'PPWR-K1-A5-5A-PFAS-SINGLE',
    'PPWR-K1-A5-5B-PFAS-SUM',
    'PPWR-K1-A5-5C-PFAS-TOTAL',
  ]);
});

// ---------------------------------------------------------------------------------------------------------
// 2. Provenance, status and the review marker
// ---------------------------------------------------------------------------------------------------------

test('every rule names act, article and an EUR-Lex URL, and is a draft awaiting legal review (D-AI-76)', () => {
  for (const rule of validated.rules) {
    assert.equal(rule.legalBasis.act, 'Regulation (EU) 2025/40', rule.ruleId);
    assert.match(rule.legalBasis.article, /^Article (5|7|11|14|15|16|17|18|19|21|22|24|25)$/u, rule.ruleId);
    assert.match(rule.legalBasis.url, /^https:\/\/eur-lex\.europa\.eu\//u, rule.ruleId);
    assert.equal(rule.lifecycleStatus, 'draft', rule.ruleId);
    assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review', rule.ruleId);
    assert.match(rule.sourceReference, /no legal review has taken place \(decision D-AI-76\)/u, rule.ruleId);
    // Version 2.0.0 of the heavy-metals rule also rests on Delegated Decision (EU) 2026/1948, published 2026-10-28.
    const expectedPublication = rule.ruleId === HEAVY && rule.version !== '1.0.0' ? '2026-10-28' : '2025-01-22';
    assert.equal(rule.publicationDate, expectedPublication, `${rule.ruleId}@${rule.version}: publication date of the newest source the rule rests on`);
  }
  assert.match(document.issuer, /draft, no legal review/u);
});

test('NEGATIVE CONTROL: a rule without legalBasis.article is rejected, not annotated', () => {
  for (const mutate of [
    (rule) => { delete rule.legalBasis.article; },
    (rule) => { rule.legalBasis.article = '   '; },
    (rule) => { delete rule.legalBasis; },
    (rule) => { delete rule.legalBasis.act; },
  ]) {
    const broken = structuredClone(document);
    mutate(broken.rules[0]);
    assert.throws(() => validateRulePackage(broken), (error) => error.code === 'RULE_LEGAL_BASIS_MISSING' || error.code === 'RULE_METADATA_MISSING');
  }
  // Control for the control: the unmodified package still loads, so the throws above come from the mutation.
  assert.doesNotThrow(() => validateRulePackage(structuredClone(document)));
});

test('NEGATIVE CONTROL: a rule dated before the Regulation applies is detected as a defect', () => {
  assert.deepEqual(datingDefects(validated), [], 'the shipped package has no rule dated before 2026-08-12');
  const early = structuredClone(document);
  early.rules[0].effectiveFrom = '2025-01-01'; // the date the retired bootstrap rule carried
  // The validator is deliberately not the guard here: it accepts the package...
  const accepted = validateRulePackage(early);
  // ...which is why this test exists. The helper must flag exactly that rule.
  assert.deepEqual(datingDefects(accepted), [{ ruleId: early.rules[0].ruleId, effectiveFrom: '2025-01-01' }]);
  // The day before the Regulation applies is also a defect; the day it applies is not.
  early.rules[0].effectiveFrom = '2026-08-11';
  assert.equal(datingDefects(validateRulePackage(early)).length, 1);
  early.rules[0].effectiveFrom = '2026-08-12';
  assert.equal(datingDefects(validateRulePackage(early)).length, 0);
});

// ---------------------------------------------------------------------------------------------------------
// 3. Dates
// ---------------------------------------------------------------------------------------------------------

// Rules whose text dates them from 1 January 2030 at the earliest: Article 7(1) (the latest of that date and three years after
// the implementing act of Article 7(8)), Article 24(1) and Article 25(1).
const DATED_2030 = ['PPWR-K1-A24-1-EMPTY-SPACE', 'PPWR-ART25-PROHIBITED-FORMATS', ...ART7_RULES_IDS()];
function ART7_RULES_IDS() {
  return [...byId.keys()].filter((id) => id.startsWith('PPWR-ART7-1-'));
}

test('Articles 5, 11, 14, 15 to 19, 21 and 22 apply from 12 August 2026; Articles 7, 24 and 25 from the earliest date their text allows', () => {
  for (const rule of validated.rules) {
    if (rule.ruleId === 'PPWR-K1-A24-1-EMPTY-SPACE' || DATED_2030.includes(rule.ruleId)) continue;
    // The one exception is heavy metals 2.0.0: it exists because of the derogation, which is in force only
    // from 29 October 2026 (the day after Decision 2026/1948 was published).
    const expected = rule.ruleId === HEAVY && rule.version !== '1.0.0' ? '2026-10-29' : REGULATION_APPLIES_FROM;
    assert.equal(rule.effectiveFrom, expected, `${rule.ruleId}@${rule.version}`);
  }
  // Article 24(1): 1 January 2030 or three years after the act of Article 24(2), whichever is later. The
  // act does not exist, so 2030-01-01 is a lower bound and the rule says so.
  assert.equal(byId.get('PPWR-K1-A24-1-EMPTY-SPACE').effectiveFrom, '2030-01-01');
  assert.match(byId.get('PPWR-K1-A24-1-EMPTY-SPACE').sourceReference, /earliest date the text allows, not the date of application/u);
  for (const id of [...ART7_RULES_IDS(), 'PPWR-ART25-PROHIBITED-FORMATS']) assert.equal(byId.get(id).effectiveFrom, '2030-01-01', id);
  for (const id of ART7_RULES_IDS()) assert.match(byId.get(id).sourceReference, /earliest date the text allows, not the date of application/u, id);
});

test('on 2026-12-21 eight K1 rules and fifteen operator-duty rules are in force; the empty-space rule and the six rules of Articles 7(1) and 25 join on 2030-01-01', () => {
  const now = selectApplicableRules(validated.rules, { at: new Date('2026-12-21T00:00:00.000Z') });
  assert.equal(now.length, 23);
  assert.ok(!now.some((rule) => rule.ruleId === 'PPWR-K1-A24-1-EMPTY-SPACE'));
  assert.equal(selectApplicableRules(validated.rules, { at: new Date('2026-08-11T00:00:00.000Z') }).length, 0, 'nothing is in force before the Regulation applies');
  assert.equal(selectApplicableRules(validated.rules, { at: new Date('2030-01-01T00:00:00.000Z') }).length, 29);
});

test('the derogation is a new rule version selected by date: 1.0.0 until 2026-10-28, 2.0.0 from 2026-10-29, 3.0.0 from 2026-10-29 (package 2026.12.7)', () => {
  const winner = (day) => selectApplicableRules(validated.rules, { at: new Date(`${day}T12:00:00.000Z`) }).find((rule) => rule.ruleId === HEAVY)?.version;
  assert.equal(winner('2026-08-12'), '1.0.0');
  assert.equal(winner('2026-10-28'), '1.0.0', 'the day before the Decision enters into force');
  assert.equal(winner('2026-10-29'), '3.0.0', 'package 2026.12.7 selects 3.0.0; 2.0.0 stays in the package');
  assert.equal(winner('2030-06-01'), '3.0.0');
  // The earlier version is kept, not edited: it still has exactly its single check and its single input.
  const v1 = byVersion.get(`${HEAVY}@1.0.0`);
  assert.deepEqual(v1.requiredInputs, ['derived.heavyMetalsSumMgPerKg']);
  assert.equal(v1.checks.length, 1);
  assert.equal(v1.effectiveTo, null, 'superseded by date precedence, not by editing the earlier version');
  assert.deepEqual(describeRuleCollisions(validated.rules, { at: new Date('2026-12-21T00:00:00.000Z') }), [
    { ruleId: 'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED', selectedVersion: '1.1.0', supersededVersions: ['1.0.0'] },
    { ruleId: 'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM', selectedVersion: '2.1.0', supersededVersions: ['1.0.0', '2.0.0'] },
    { ruleId: 'PPWR-K1-A14-CLAIM-SCOPE-STATED', selectedVersion: '2.1.0', supersededVersions: ['1.0.0', '2.0.0'] },
    { ruleId: HEAVY, selectedVersion: '3.0.0', supersededVersions: ['1.0.0', '2.0.0'] },
    { ruleId: 'PPWR-K1-A5-5A-PFAS-SINGLE', selectedVersion: '2.0.0', supersededVersions: ['1.0.0'] },
    { ruleId: 'PPWR-K1-A5-5B-PFAS-SUM', selectedVersion: '2.0.0', supersededVersions: ['1.0.0'] },
    { ruleId: 'PPWR-K1-A5-5C-PFAS-TOTAL', selectedVersion: '2.0.0', supersededVersions: ['1.0.0'] },
  ]);
});

// ---------------------------------------------------------------------------------------------------------
// 4. Thresholds, exactly as the text states them
// ---------------------------------------------------------------------------------------------------------

test('every threshold equals the figure in the text, with the operator that matches its wording', () => {
  const expected = {
    // "must not exceed 100 mg/kg": 100 itself is compliant.
    'PPWR-K1-A5-4-HEAVY-METALS': ['derived.heavyMetalsSumMgPerKg', 'lte', 100],
    // "at or above" a limit is prohibited: only strictly below is compliant.
    'PPWR-K1-A5-5A-PFAS-SINGLE': ['derived.pfasSingleMaxPpb', 'lt', 25],
    'PPWR-K1-A5-5B-PFAS-SUM': ['derived.pfasTargetedSumPpb', 'lt', 250],
    'PPWR-K1-A5-5C-PFAS-TOTAL': ['derived.pfasTotalPpm', 'lt', 50],
    // "maximum 50 %": 0.5 itself is compliant.
    'PPWR-K1-A24-1-EMPTY-SPACE': ['derived.emptySpaceRatio', 'lte', 0.5],
    'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM': ['derived.environmentalClaimsNotBeyondMinimumCount', 'eq', 0],
    'PPWR-K1-A14-CLAIM-SCOPE-STATED': ['derived.environmentalClaimsMissingScopeCount', 'eq', 0],
    'PPWR-K1-A15-5-IDENTIFICATION': ['derived.identificationElementDeclared', 'eq', true],
    'PPWR-K1-A15-6-MANUFACTURER-DETAILS': ['derived.manufacturerDetailsComplete', 'eq', true],
  };
  for (const [ruleId, [input, operator, value]] of Object.entries(expected)) {
    const rule = byId.get(ruleId);
    assert.equal(rule.checks.length, ruleId === HEAVY ? 2 : 1, ruleId);
    assert.deepEqual([rule.checks[0].input, rule.checks[0].operator, rule.checks[0].value], [input, operator, value], ruleId);
  }
  // The derogation condition of heavy metals 2.0.0: the limit is enforceable only when this input is true.
  const condition = byId.get(HEAVY).checks[1];
  assert.deepEqual([condition.input, condition.operator, condition.value], [ENFORCEABLE, 'eq', true]);
});

test('sourceReference says where the threshold comes from and what is missing, precisely', () => {
  const emptySpace = byId.get('PPWR-K1-A24-1-EMPTY-SPACE').sourceReference;
  // The threshold IS in the text; what is missing is the methodology of Article 24(2) and, through it, the date.
  assert.match(emptySpace, /Threshold from the text of Regulation \(EU\) 2025\/40: Article 24\(1\)/u);
  assert.match(emptySpace, /50 %/u);
  assert.match(emptySpace, /What is missing is ONLY the calculation methodology of Article 24\(2\)/u);
  assert.match(emptySpace, /does not exist as of 2026-12-21/u);
  assert.doesNotMatch(emptySpace, /fictional/iu, 'the figure is in the text; calling it fictional misdescribes the law');

  for (const ruleId of ['PPWR-K1-A5-5A-PFAS-SINGLE', 'PPWR-K1-A5-5B-PFAS-SUM', 'PPWR-K1-A5-5C-PFAS-TOTAL']) {
    const text = byId.get(ruleId).sourceReference;
    assert.match(text, /polymeric PFAS/u, ruleId);
    // The official text is explicit about polymeric PFAS: excluded in (a) and (b), included in (c). The only
    // open point is the definition of "polymeric PFAS", which the Regulation does not give.
    assert.doesNotMatch(text, /Contested/u, `${ruleId}: the treatment of polymeric PFAS is not contested`);
    assert.match(text, /excluded from quantification in limits \(a\) and \(b\) and included in limit \(c\)/u, ruleId);
    assert.match(text, /definition of "polymeric PFAS"/u, ruleId);
    // Uncertainty: Article 5 has none; Article 35 is a requirement on the method, not a correction of the result.
    assert.match(text, /Article 5 contains no rule on measurement uncertainty/u, ruleId);
    assert.match(text, /Article 35 requires/u, ruleId);
    assert.match(text, /requirement on the method, not a correction applied to the result/u, ruleId);
    assert.doesNotMatch(text, /consulted/u, `${ruleId}: no hedge about a text that was not the official one`);
    // Date: Article 5(5) states it itself; Notice cited with its Official Journal data.
    assert.match(text, /stated in Article 5\(5\) itself; Article 71 is supporting only/u, ruleId);
    assert.match(text, /OJ C, C\/2026\/3084, 10\.6\.2026/u, ruleId);
    assert.match(text, /recommend/u, `${ruleId}: the Commission's analytical approach is a recommendation`);
    // The latest version restricts itself to food-contact packaging; the earlier one could not, and says so.
    assert.match(text, /input condition applicability\.inputConditions\[substances\.foodContact eq true\]/u, ruleId);
    assert.match(text, /never NOT_APPLICABLE/u, ruleId);
    assert.match(byVersion.get(`${ruleId}@1.0.0`).sourceReference, /UNKNOWN, never PASS/u, ruleId);
  }
  assert.match(byId.get('PPWR-K1-A5-5C-PFAS-TOTAL').sourceReference, /Total fluorine is not PFAS/u);
  assert.match(byId.get('PPWR-K1-A5-5C-PFAS-TOTAL').sourceReference, /on request, not a limit/u);
});

test('wording corrected against the official text: heavy metals, Article 14, Article 15', () => {
  // R-10: the level of application is in the text; no "strictest reading", no homogeneous-material variant.
  const heavy = byId.get(HEAVY).sourceReference;
  assert.doesNotMatch(heavy, /strictest reading/iu);
  assert.doesNotMatch(heavy, /Interpretive question left open/u);
  assert.match(heavy, /packaging or packaging components/u);
  assert.match(heavy, /not a stricter reading chosen for caution/u);
  // R-11: Article 14 has no numbered paragraphs; the rules cite the first paragraph and the point.
  assert.equal(byId.get('PPWR-K1-A14-CLAIM-BEYOND-MINIMUM').legalBasis.paragraph, 'first paragraph, point (a)');
  assert.equal(byId.get('PPWR-K1-A14-CLAIM-SCOPE-STATED').legalBasis.paragraph, 'first paragraph, point (b)');
  // R-07: the text says "specify whether"; naming the part is not a legal requirement and is not tested.
  const scope = byId.get('PPWR-K1-A14-CLAIM-SCOPE-STATED').sourceReference;
  assert.doesNotMatch(scope, /must name the part/u);
  assert.match(scope, /does not require the part to be named/u);
  // R-06: the QR code is not a carrier for the Article 15(5) element, and 15(6) permits it only for itself.
  const identification = byId.get('PPWR-K1-A15-5-IDENTIFICATION').sourceReference;
  assert.match(identification, /lists no QR code or other data carrier for it/u);
  assert.match(identification, /permitted for the manufacturer details of Article 15\(6\), not for this element/u);
  // R-12: the single point of contact is in the check's definition, not only in a description.
  const manufacturer = byId.get('PPWR-K1-A15-6-MANUFACTURER-DETAILS').sourceReference;
  assert.match(manufacturer, /a single point at which the manufacturer can be contacted/u);
  assert.match(manufacturer, /recorded as a single contact point/u);
  assert.doesNotMatch(manufacturer, /central point of contact/u);
});

// ---------------------------------------------------------------------------------------------------------
// 5. What this package must NOT contain
// ---------------------------------------------------------------------------------------------------------

test('no rule exists for a requirement whose Commission act does not exist', () => {
  const articles = new Set(validated.rules.map((rule) => rule.legalBasis.article));
  // Article 6 recyclability classes, 7 recycled-content shares, 9 compostability, 10 minimisation (Annex IV),
  // 11(2) reuse rotations, 12 labels, 44(14) register format.
  // Article 7 (the share itself is in the text; the method is missing, and the rules say so) and Article 11 (point (1)
  // lists conditions; the number of rotations of Article 11(2) is not compared) have rules since this version.
  for (const forbidden of ['Article 6', 'Article 9', 'Article 10', 'Article 12', 'Article 44']) {
    assert.ok(!articles.has(forbidden), `${forbidden} has no rule in K1`);
  }
  assert.deepEqual([...articles].sort(), ['Article 11', 'Article 14', 'Article 15', 'Article 16', 'Article 17', 'Article 18', 'Article 19', 'Article 21', 'Article 22', 'Article 24', 'Article 25', 'Article 5', 'Article 7']);

  const forbiddenInput = /recycl|compost|rotation|class|label|register|minimi|weight|annex/iu;
  const forbiddenShares = new Set([30, 10, 35]);
  for (const rule of validated.rules) {
    // The four rules of Article 7(1) carry the shares of the text on purpose; every other rule must not.
    if (rule.ruleId.startsWith('PPWR-ART7-1-')) continue;
    for (const check of rule.checks) {
      assert.doesNotMatch(check.input, forbiddenInput, `${rule.ruleId} reads ${check.input}`);
      assert.ok(!forbiddenShares.has(check.value), `${rule.ruleId} carries the value ${check.value}, a recycled-content share`);
    }
  }
  // The Article 11 rule compares no number of rotations: its only check is a flag, and the text says why.
  const reuse = byId.get('PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED');
  assert.deepEqual(reuse.checks.map((check) => [check.operator, check.value]), [['eq', true]]);
  assert.match(reuse.sourceReference, /MINIMUM NUMBER OF ROTATIONS/u);
  assert.match(reuse.sourceReference, /Article 11\(2\)/u);
});

// ---------------------------------------------------------------------------------------------------------
// 6. Behaviour in the assessment engine: unknown is never pass, and the boundaries are on the right side
// ---------------------------------------------------------------------------------------------------------

test('missing data, missing evidence or a missing food-contact answer is UNKNOWN, never PASS', () => {
  for (const [ruleId, rule] of byId) {
    const none = evaluate(ruleId, {}, { evidence: true });
    assert.equal(none.outcome, 'UNKNOWN', `${ruleId} with no data`);
    assert.deepEqual(none.missingInputs.sort(), [...rule.requiredInputs].sort(), ruleId);
    for (const input of rule.requiredInputs) {
      const partial = Object.fromEntries(rule.requiredInputs.filter((name) => name !== input).map((name) => [name, name.startsWith('claims.') || name.startsWith('substances.') ? true : 0]));
      assert.equal(evaluate(ruleId, partial).outcome, 'UNKNOWN', `${ruleId} without ${input}`);
    }
  }
  // A null value is missing; so is an empty string. Zero is a measurement.
  assert.equal(evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': null }).outcome, 'UNKNOWN');
  assert.equal(evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': '' }).outcome, 'UNKNOWN');
  // Zero is a measurement, so the engine cannot tell "no data" from "measured zero": the data layer must
  // therefore emit null (never 0) for an absent declaration, and without the declaration on file the rule
  // is UNKNOWN even for a zero.
  assert.equal(evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': 0 }, { evidence: false }).outcome, 'UNKNOWN', 'no declaration on file');
  // Evidence is required for the substance rules: a perfect number without a declaration is not compliance.
  assert.equal(evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': 10 }, { evidence: false }).outcome, 'UNKNOWN');
  assert.equal(evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': 10 }).outcome, 'UNKNOWN', 'without the derogation condition the limit cannot be said to apply');
  assert.equal(evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': 10, [ENFORCEABLE]: true }).outcome, 'PASS');
  // PFAS: a value but no answer to "is it food-contact packaging" is not enough.
  assert.equal(evaluate('PPWR-K1-A5-5A-PFAS-SINGLE', { 'derived.pfasSingleMaxPpb': 1 }).outcome, 'UNKNOWN');
  assert.equal(evaluate('PPWR-K1-A5-5A-PFAS-SINGLE', { 'substances.foodContact': true, 'derived.pfasSingleMaxPpb': 1 }).outcome, 'PASS');
});

test('boundaries: 100 mg/kg passes, above fails; PFAS limits fail AT the limit; 50 % passes, above fails', () => {
  const cases = [
    ['PPWR-K1-A5-4-HEAVY-METALS', 'derived.heavyMetalsSumMgPerKg', { [ENFORCEABLE]: true }, 100, 100.01],
    ['PPWR-K1-A5-5A-PFAS-SINGLE', 'derived.pfasSingleMaxPpb', { 'substances.foodContact': true }, 24.99, 25],
    ['PPWR-K1-A5-5B-PFAS-SUM', 'derived.pfasTargetedSumPpb', { 'substances.foodContact': true }, 249.99, 250],
    ['PPWR-K1-A5-5C-PFAS-TOTAL', 'derived.pfasTotalPpm', { 'substances.foodContact': true }, 49.99, 50],
    ['PPWR-K1-A24-1-EMPTY-SPACE', 'derived.emptySpaceRatio', {}, 0.5, 0.5001],
  ];
  for (const [ruleId, input, context, passing, failing] of cases) {
    assert.equal(evaluate(ruleId, { ...context, [input]: passing }).outcome, 'PASS', `${ruleId} at ${passing}`);
    const failed = evaluate(ruleId, { ...context, [input]: failing });
    assert.equal(failed.outcome, 'FAIL', `${ruleId} at ${failing}`);
    assert.equal(failed.trace[0].passed, false, ruleId);
  }
});

test('counts and flags: one undeclared claim fails, an attested empty register passes, an unattested one is unknown', () => {
  const reviewed = { 'claims.environmental.reviewed': true };
  assert.equal(evaluate('PPWR-K1-A14-CLAIM-BEYOND-MINIMUM', { ...reviewed, 'derived.environmentalClaimsNotBeyondMinimumCount': 0 }).outcome, 'PASS');
  assert.equal(evaluate('PPWR-K1-A14-CLAIM-BEYOND-MINIMUM', { ...reviewed, 'derived.environmentalClaimsNotBeyondMinimumCount': 1 }).outcome, 'FAIL');
  assert.equal(evaluate('PPWR-K1-A14-CLAIM-SCOPE-STATED', { ...reviewed, 'derived.environmentalClaimsMissingScopeCount': 0 }).outcome, 'PASS');
  assert.equal(evaluate('PPWR-K1-A14-CLAIM-SCOPE-STATED', { ...reviewed, 'derived.environmentalClaimsMissingScopeCount': 2 }).outcome, 'FAIL');
  // Register never reviewed: the count is not supplied, so the result is UNKNOWN rather than a quiet zero.
  assert.equal(evaluate('PPWR-K1-A14-CLAIM-SCOPE-STATED', { 'claims.environmental.reviewed': false }).outcome, 'UNKNOWN');
  // Strict equality: the string "0" is not the number 0, and must not slip through as a pass.
  assert.equal(evaluate('PPWR-K1-A14-CLAIM-SCOPE-STATED', { ...reviewed, 'derived.environmentalClaimsMissingScopeCount': '0' }).outcome, 'FAIL');

  assert.equal(evaluate('PPWR-K1-A15-5-IDENTIFICATION', { 'derived.identificationElementDeclared': true }).outcome, 'PASS');
  assert.equal(evaluate('PPWR-K1-A15-5-IDENTIFICATION', { 'derived.identificationElementDeclared': false }).outcome, 'FAIL');
  assert.equal(evaluate('PPWR-K1-A15-6-MANUFACTURER-DETAILS', { 'derived.manufacturerDetailsComplete': true }).outcome, 'PASS');
  assert.equal(evaluate('PPWR-K1-A15-6-MANUFACTURER-DETAILS', { 'derived.manufacturerDetailsComplete': false }).outcome, 'FAIL');
});

test('scope and dates in the engine: no result before the rule applies, empty-space only for grouped, transport, e-commerce', () => {
  const before = evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': 500 }, { at: new Date('2026-08-11T12:00:00.000Z'), version: '1.0.0' });
  assert.equal(before.outcome, 'NOT_APPLICABLE', 'a 500 mg/kg result before 12 August 2026 would be a verdict without a law behind it');
  const onDay = evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': 500 }, { at: new Date('2026-08-12T00:00:00.000Z'), version: '1.0.0' });
  assert.equal(onDay.outcome, 'FAIL');
  // Version 2.0.0 does not exist before the derogation is in force: it is not applicable on 12 August 2026.
  const v2Early = evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': 500, [ENFORCEABLE]: true }, { at: new Date('2026-10-28T12:00:00.000Z'), version: '2.0.0' });
  assert.equal(v2Early.outcome, 'NOT_APPLICABLE');
  assert.equal(v2Early.trace[0].code, 'before_effective_date');
  const v2OnDay = evaluate('PPWR-K1-A5-4-HEAVY-METALS', { 'derived.heavyMetalsSumMgPerKg': 500, [ENFORCEABLE]: true }, { at: new Date('2026-10-29T00:00:00.000Z'), version: '2.0.0' });
  assert.equal(v2OnDay.outcome, 'FAIL');

  const tooEarly = evaluate('PPWR-K1-A24-1-EMPTY-SPACE', { 'derived.emptySpaceRatio': 0.9 }, { at: new Date('2029-12-31T12:00:00.000Z') });
  assert.equal(tooEarly.outcome, 'NOT_APPLICABLE');
  assert.equal(evaluate('PPWR-K1-A24-1-EMPTY-SPACE', { 'derived.emptySpaceRatio': 0.9, packagingType: 'sales' }).outcome, 'NOT_APPLICABLE');
  for (const packagingType of ['grouped', 'transport', 'ecommerce']) {
    assert.equal(evaluate('PPWR-K1-A24-1-EMPTY-SPACE', { 'derived.emptySpaceRatio': 0.9, packagingType }).outcome, 'FAIL', packagingType);
  }
});

// ---------------------------------------------------------------------------------------------------------
// 6b. Crystal glass derogation (Delegated Decision (EU) 2026/1948, basis Article 5(8))
// ---------------------------------------------------------------------------------------------------------

test('NEGATIVE CONTROL: crystal glass under the derogation is never non-compliant, whatever its lead content', () => {
  // The data layer emits null for the condition while the derogation applies (or while it is unknown whether
  // the packaging is crystal glass). Lead crystal runs to tens of percent lead oxide, so the sweep goes far
  // beyond any realistic figure.
  const sums = [0, 100, 100.01, 5000, 90000, 250000, 1_000_000];
  for (const sum of sums) {
    for (const at of ['2026-10-29', '2027-06-01', '2028-12-31', '2029-12-31']) {
      for (const condition of [null, undefined, '']) {
        const result = evaluate(HEAVY, { 'derived.heavyMetalsSumMgPerKg': sum, [ENFORCEABLE]: condition }, { at: new Date(`${at}T12:00:00.000Z`) });
        assert.notEqual(result.outcome, 'FAIL', `${sum} mg/kg on ${at}: a packaging under the derogation must not be non-compliant`);
        assert.notEqual(result.outcome, 'PASS', `${sum} mg/kg on ${at}: under the derogation it is outside the limit, not compliant with it`);
        assert.equal(result.outcome, 'UNKNOWN', `${sum} mg/kg on ${at}`);
        assert.deepEqual(result.missingInputs, [ENFORCEABLE], 'the result names the derogation condition as the open point');
      }
    }
  }
});

test('CONTROL FOR THE CONTROL: without the derogation the same lead content is non-compliant, so the test above can fail', () => {
  // Version 1.0.0 (before the Decision) and version 2.0.0 with the condition true both reject the same value.
  const input = { 'derived.heavyMetalsSumMgPerKg': 90000 };
  assert.equal(evaluate(HEAVY, input, { version: '1.0.0', at: new Date('2026-09-01T12:00:00.000Z') }).outcome, 'FAIL', 'the defect that existed before 2.0.0: crystal glass was reported non-compliant');
  assert.equal(evaluate(HEAVY, { ...input, [ENFORCEABLE]: true }, { at: new Date('2030-06-01T12:00:00.000Z') }).outcome, 'FAIL', 'after 31 December 2029, or for packaging that fails the conditions, the limit applies again');
  assert.equal(evaluate(HEAVY, { 'derived.heavyMetalsSumMgPerKg': 100, [ENFORCEABLE]: true }).outcome, 'PASS');
  assert.equal(evaluate(HEAVY, { 'derived.heavyMetalsSumMgPerKg': 100.01, [ENFORCEABLE]: true }).outcome, 'FAIL');
  // The rule carries the derogation in its text, with the dates and the basis.
  const text = byId.get(HEAVY).sourceReference;
  for (const fragment of ['Delegated Decision (EU) 2026/1948', 'Article 5(8)', '31 December 2029', '31 December 2028', 'entirely or partially', 'never FAIL and never PASS']) {
    assert.ok(text.includes(fragment), `heavy metals 2.0.0 must state: ${fragment}`);
  }
  // The rule does not end on its own: when the derogation expires the data layer emits true; no date is hidden in it.
  assert.equal(byId.get(HEAVY).effectiveTo, null);
});

// ---------------------------------------------------------------------------------------------------------
// 7. The data contract this package implies (kept in step with docs/regulatory/K1_RULE_PACK.md)
// ---------------------------------------------------------------------------------------------------------

test('the inputs the rules read are exactly the ones the data layer is asked to supply', () => {
  const inputs = new Set(validated.rules.flatMap((rule) => rule.requiredInputs));
  assert.deepEqual([...inputs].sort(), [
    'claims.environmental.reviewed',
    'derived.authorisedRepresentativeDesignated',
    'derived.authorisedRepresentativeMandateCurrent',
    'derived.authorisedRepresentativeMandateScopeLawful',
    'derived.authorityRequestCount',
    'derived.authorityRequestsAnsweredInTime',
    'derived.authorityResponsesComplete',
    'derived.chainOfCustodyRecorded',
    'derived.chainOfCustodyRetentionObserved',
    'derived.correctiveMeasureAuthoritiesInformed',
    'derived.correctiveMeasureCount',
    'derived.correctiveMeasureRecordedForFinding',
    'derived.deemedManufacturerFactCount',
    'derived.deemedManufacturerObligationsAssigned',
    'derived.deemedManufacturerTrigger',
    'derived.distributorDesignated',
    'derived.distributorVerificationsRecorded',
    'derived.documentationRetentionObserved',
    'derived.emptySpaceRatio',
    'derived.environmentalClaimCount',
    'derived.environmentalClaimsMissingScopeCount',
    'derived.environmentalClaimsNotBeyondMinimumCount',
    'derived.euDeclarationSigned',
    'derived.failingFindingCount',
    'derived.heavyMetalsLimitEnforceable',
    'derived.heavyMetalsLimitSatisfied',
    'derived.heavyMetalsSumMgPerKg',
    'derived.identificationElementDeclared',
    'derived.importerDesignated',
    'derived.importerDetailsComplete',
    'derived.importerVerificationsRecorded',
    'derived.manufacturerDetailsComplete',
    'derived.pfasSingleMaxPpb',
    'derived.pfasTargetedSumPpb',
    'derived.pfasTotalPpm',
    'derived.prohibitedFormatUnexemptedMarketCount',
    'derived.prohibitedFormatUnexemptedMarkets',
    'derived.reassessmentLinkedAfterChange',
    'derived.reassessmentRequiredChangeCount',
    'derived.recycledContentCategory',
    'derived.recycledSharePlasticFromBom',
    'derived.reusableConditionsComplete',
    'derived.substancesAssessmentRecorded',
    'derived.supplierInformationProvided',
    'derived.technicalDocumentationComplete',
    'reusable',
    'substances.foodContact',
  ]);
  // Three of them exist in the product today (the empty-space ratio computed from volumes, the recycled share of the plastic mass
  // computed from the bill of materials, and the packaging's own `reusable` flag); the other forty-two are new to the package
  // (eleven of K1, eighteen of the operator duties, five of Article 15(2) to (4), and eight of Articles 5(1), 7(1), 11, 21, 22 and 25).
  const existing = new Set(['derived.emptySpaceRatio', 'derived.recycledSharePlasticFromBom', 'reusable']);
  assert.equal([...inputs].filter((name) => !existing.has(name)).length, 44);
});

// ---------------------------------------------------------------------------------------------------------
// 7. Art. 5(5) PFAS: the rules apply to food-contact packaging only (applicability.inputConditions)
// ---------------------------------------------------------------------------------------------------------

const PFAS = [
  ['PPWR-K1-A5-5A-PFAS-SINGLE', 'derived.pfasSingleMaxPpb', 25],
  ['PPWR-K1-A5-5B-PFAS-SUM', 'derived.pfasTargetedSumPpb', 250],
  ['PPWR-K1-A5-5C-PFAS-TOTAL', 'derived.pfasTotalPpm', 50],
];
const FOOD = 'substances.foodContact';

// The path the API takes: the condition wrapper around the engine, not the bare engine.
function evaluateScoped(ruleId, input, { version = '2.0.0', evidence = true } = {}) {
  const rule = byVersion.get(`${ruleId}@${version}`);
  return evaluateRuleForPackaging({
    assessmentId: 'k1-scope-test',
    rule: engineRule(rule),
    input: { packagingType: 'transport', country: 'PL', ...input },
    evidence: evidence ? acceptedEvidence(rule) : [],
    at: new Date('2030-06-01T00:00:00.000Z'),
  });
}

test('PFAS 2.0.0 carries the food-contact condition, 1.0.0 is kept unchanged without it', () => {
  for (const [ruleId] of PFAS) {
    const v1 = byVersion.get(`${ruleId}@1.0.0`);
    const v2 = byVersion.get(`${ruleId}@2.0.0`);
    assert.deepEqual(v2.applicability.inputConditions, [{ id: 'food-contact-only', input: FOOD, operator: 'eq', value: true }], ruleId);
    assert.equal(v1.applicability.inputConditions, undefined, `${ruleId} 1.0.0 is not edited`);
    assert.equal(v1.effectiveTo, null, ruleId);
    // Same threshold, inputs, evidence and date; only the scope differs.
    assert.deepEqual(v2.checks, v1.checks, ruleId);
    assert.deepEqual(v2.requiredInputs, v1.requiredInputs, ruleId);
    assert.equal(v2.effectiveFrom, v1.effectiveFrom, ruleId);
    // Each assessment date from the day the Regulation applies selects 2.0.0.
    for (const day of ['2026-08-12', '2026-12-21', '2030-06-01']) {
      const winner = selectApplicableRules(validated.rules, { at: new Date(`${day}T12:00:00.000Z`) }).find((rule) => rule.ruleId === ruleId);
      assert.equal(winner.version, '2.0.0', `${ruleId} on ${day}`);
    }
  }
});

test('PFAS (a): food contact not established (null or absent) is UNKNOWN with a gap naming the input, never NOT_APPLICABLE', () => {
  for (const [ruleId, input] of PFAS) {
    for (const unset of [{ [FOOD]: null }, {}, { [FOOD]: '' }]) {
      const result = evaluateScoped(ruleId, { ...unset, [input]: 1 });
      assert.equal(result.outcome, 'UNKNOWN', `${ruleId} ${JSON.stringify(unset)}`);
      assert.deepEqual(result.missingInputs, [FOOD], ruleId);
      const gaps = createGaps(result);
      assert.equal(gaps.length, 1, `${ruleId}: a gap is opened`);
    }
    // A value that is present but not a boolean cannot be compared: still UNKNOWN, still not PASS, FAIL or NOT_APPLICABLE.
    for (const odd of ['true', 'false', 1, 0, 'yes']) {
      const result = evaluateScoped(ruleId, { [FOOD]: odd, [input]: 1 });
      assert.equal(result.outcome, 'UNKNOWN', `${ruleId} food contact ${JSON.stringify(odd)}`);
      assert.equal(createGaps(result).length, 1, ruleId);
    }
  }
});

test('PFAS (b): recorded as not food contact is NOT_APPLICABLE and creates no gap', () => {
  for (const [ruleId, input] of PFAS) {
    // Whatever else is or is not on file: no figure, an alarming figure, no declaration.
    for (const extra of [{}, { [input]: null }, { [input]: 1_000_000 }]) {
      for (const evidence of [true, false]) {
        const result = evaluateScoped(ruleId, { [FOOD]: false, ...extra }, { evidence });
        assert.equal(result.outcome, 'NOT_APPLICABLE', `${ruleId} ${JSON.stringify(extra)} evidence=${evidence}`);
        assert.deepEqual(result.missingInputs, [], ruleId);
        assert.deepEqual(result.missingEvidence, [], ruleId);
        assert.equal(result.trace.length, 1);
        assert.deepEqual(result.trace[0], { code: 'input_condition_not_met', conditionId: 'food-contact-only', field: FOOD, operator: 'eq', expected: true, actual: false, passed: true });
        assert.deepEqual(createGaps(result), [], `${ruleId}: NOT_APPLICABLE creates no gap`);
      }
    }
  }
});

test('PFAS (c): food contact with the limit reached is still FAIL, below it PASS - the rule is not switched off', () => {
  for (const [ruleId, input, limit] of PFAS) {
    assert.equal(evaluateScoped(ruleId, { [FOOD]: true, [input]: limit }).outcome, 'FAIL', `${ruleId} at the limit`);
    assert.equal(evaluateScoped(ruleId, { [FOOD]: true, [input]: limit * 10 }).outcome, 'FAIL', ruleId);
    assert.equal(evaluateScoped(ruleId, { [FOOD]: true, [input]: limit - 0.01 }).outcome, 'PASS', ruleId);
    assert.equal(createGaps(evaluateScoped(ruleId, { [FOOD]: true, [input]: limit })).length, 1, ruleId);
    // Food contact but no figure, or no declaration: UNKNOWN as before.
    assert.equal(evaluateScoped(ruleId, { [FOOD]: true }).outcome, 'UNKNOWN', ruleId);
    assert.equal(evaluateScoped(ruleId, { [FOOD]: true, [input]: 1 }, { evidence: false }).outcome, 'UNKNOWN', ruleId);
  }
});

test('PFAS: negative controls - 1.0.0 and the bare engine do not scope, so the NOT_APPLICABLE above comes from the condition', () => {
  for (const [ruleId, input] of PFAS) {
    // 1.0.0 has no condition: a non-food packaging with no figure is UNKNOWN, with an alarming figure FAIL.
    assert.equal(evaluateScoped(ruleId, { [FOOD]: false }, { version: '1.0.0' }).outcome, 'UNKNOWN', ruleId);
    assert.equal(evaluateScoped(ruleId, { [FOOD]: false, [input]: 1_000_000 }, { version: '1.0.0' }).outcome, 'FAIL', ruleId);
    // 2.0.0 through the bare engine (no wrapper) ignores the condition.
    const bare = evaluateAssessment({
      assessmentId: 'bare',
      rule: engineRule(byVersion.get(`${ruleId}@2.0.0`)),
      input: { packagingType: 'transport', country: 'PL', [FOOD]: false, [input]: 1_000_000 },
      evidence: acceptedEvidence(byVersion.get(`${ruleId}@2.0.0`)),
      at: new Date('2030-06-01T00:00:00.000Z'),
    });
    assert.equal(bare.outcome, 'FAIL', 'the wrapper is what applies the condition');
  }
});

test('PFAS: the data-layer guard is kept - it is what stops a false FAIL under a deployment that holds only 1.0.0', () => {
  const alarming = [{ id: 'r1', analysisType: 'single_pfas', sampleId: 'S', substanceName: 'A', value: 500, valueUnit: 'ppb', valueQualifier: 'measured' }];
  for (const foodContact of [false, null]) {
    const figures = computePfas({ foodContact, results: alarming });
    assert.equal(figures.singleMaxPpb, null, `foodContact ${foodContact}`);
    assert.equal(evaluateScoped('PPWR-K1-A5-5A-PFAS-SINGLE', { [FOOD]: foodContact, 'derived.pfasSingleMaxPpb': figures.singleMaxPpb }, { version: '1.0.0' }).outcome, 'UNKNOWN');
  }
  // Without the guard 1.0.0 would report a non-food packaging as non-compliant (shown above); with food contact the figure is computed.
  assert.equal(computePfas({ foodContact: true, results: alarming }).singleMaxPpb, 500);
});

// ---------------------------------------------------------------------------------------------------------
// 8. Art. 14: an environmental claim needs substantiation (version 2.0.0 of both rules)
// ---------------------------------------------------------------------------------------------------------

const CLAIM_RULES = [
  ['PPWR-K1-A14-CLAIM-BEYOND-MINIMUM', 'derived.environmentalClaimsNotBeyondMinimumCount'],
  ['PPWR-K1-A14-CLAIM-SCOPE-STATED', 'derived.environmentalClaimsMissingScopeCount'],
];
const SUBSTANTIATION = 'ENVIRONMENTAL_CLAIM_SUBSTANTIATION';
const REVIEWED_CLAIMS = { 'claims.environmental.reviewed': true };

test('Art. 14 2.0.0 requires substantiation evidence; 1.0.0 is kept unchanged and required none', () => {
  for (const [ruleId] of CLAIM_RULES) {
    const v1 = byVersion.get(`${ruleId}@1.0.0`);
    const v2 = byVersion.get(`${ruleId}@2.0.0`);
    assert.deepEqual(v1.requiredEvidence, [], `${ruleId} 1.0.0 is not edited`);
    assert.deepEqual(v2.requiredEvidence, [SUBSTANTIATION], ruleId);
    // Only the evidence differs: same threshold, inputs, dates and applicability.
    assert.deepEqual(v2.checks, v1.checks, ruleId);
    assert.deepEqual(v2.requiredInputs, v1.requiredInputs, ruleId);
    assert.equal(v2.effectiveFrom, v1.effectiveFrom, ruleId);
    assert.deepEqual(v2.applicability, v1.applicability, ruleId);
    assert.equal(v1.effectiveTo, null, `${ruleId}: the earlier version is superseded by selection, not by editing it`);
    // Every date from the day the Regulation applies selects 2.0.0, so no assessment is made under the version without evidence.
    for (const day of ['2026-08-12', '2026-12-21', '2030-06-01']) {
      const winner = selectApplicableRules(validated.rules, { at: new Date(`${day}T12:00:00.000Z`) }).find((rule) => rule.ruleId === ruleId);
      assert.equal(winner.version, '2.1.0', `${ruleId} on ${day}: 2.1.0 (package 2026.12.7) supersedes 2.0.0 by selection`);
    }
    assert.match(v2.sourceReference, /ENVIRONMENTAL_CLAIM_SUBSTANTIATION/u, ruleId);
  }
});

test('Art. 14: a claim with no substantiation is UNKNOWN naming the evidence, never PASS', () => {
  for (const [ruleId, input] of CLAIM_RULES) {
    // The register is reviewed and every claim is in order: the data alone would pass.
    const complete = { ...REVIEWED_CLAIMS, [input]: 0 };
    const withEvidence = evaluate(ruleId, complete);
    assert.equal(withEvidence.outcome, 'PASS', `${ruleId}: control, with substantiation the rule passes`);
    assert.deepEqual(withEvidence.evidenceIds, ['evidence-0']);

    const without = evaluate(ruleId, complete, { evidence: false });
    assert.equal(without.outcome, 'UNKNOWN', `${ruleId}: no substantiation is not a pass`);
    assert.deepEqual(without.missingEvidence, [SUBSTANTIATION], ruleId);
    assert.deepEqual(without.missingInputs, [], ruleId);
    assert.equal(createGaps(without).length, 1, `${ruleId}: a gap is opened that names the missing evidence`);

    // Evidence that does not count is the same as none: not accepted, not scanned clean, or expired.
    const rule = byId.get(ruleId);
    for (const defect of [{ status: 'pending' }, { status: 'rejected' }, { scanStatus: 'pending' }, { scanStatus: 'infected' }, { expired: true }, { type: 'HEAVY_METALS_DECLARATION' }]) {
      const result = evaluateAssessment({
        assessmentId: 'k1-claim-evidence',
        rule: engineRule(rule),
        input: { packagingType: 'transport', country: 'PL', ...complete },
        evidence: [{ id: 'e', type: SUBSTANTIATION, status: 'accepted', scanStatus: 'clean', expired: false, ...defect }],
        at: new Date('2030-06-01T00:00:00.000Z'),
      });
      assert.equal(result.outcome, 'UNKNOWN', `${ruleId} with evidence ${JSON.stringify(defect)}`);
    }

    // The evidence does not turn a failing claim into a pass: the check still decides.
    assert.equal(evaluate(ruleId, { ...REVIEWED_CLAIMS, [input]: 1 }).outcome, 'FAIL', ruleId);
  }
});

test('CONTROL FOR THE CONTROL: the earlier version passed the same claim with no substantiation at all', () => {
  // This is the defect version 2.0.0 closes. If this stops being PASS, the test above no longer shows a change.
  for (const [ruleId, input] of CLAIM_RULES) {
    const result = evaluate(ruleId, { ...REVIEWED_CLAIMS, [input]: 0 }, { version: '1.0.0', evidence: false });
    assert.equal(result.outcome, 'PASS', ruleId);
    assert.deepEqual(result.missingEvidence, []);
  }
});

// ---------------------------------------------------------------------------------------------------------
// 8. Operator duties: Articles 15(8), 15(10), 16, 17, 18, 19 and 21
// ---------------------------------------------------------------------------------------------------------
//
// These rules test whether a record exists, not whether the operator behaved lawfully, so the controls here
// are about the three ways a record rule goes wrong: a duty that does not arise being reported as a gap
// (NOT_APPLICABLE must come from a positive condition), an absent record being read as a finding against the
// operator (null is UNKNOWN, never FAIL), and a forbidden mandate scope being reported as compliant.

// ruleId -> [condition input or null, condition operator, condition value, the checked inputs]
const OPERATOR_RULES = {
  'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED': { condition: ['derived.failingFindingCount', 'gt', 0], notApplicable: 0, applicable: 1, checks: ['derived.correctiveMeasureRecordedForFinding'] },
  'PPWR-ART15-8-AUTHORITIES-INFORMED': { condition: ['derived.correctiveMeasureCount', 'gt', 0], notApplicable: 0, applicable: 1, checks: ['derived.correctiveMeasureAuthoritiesInformed'] },
  'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME': { condition: ['derived.authorityRequestCount', 'gt', 0], notApplicable: 0, applicable: 2, checks: ['derived.authorityRequestsAnsweredInTime', 'derived.authorityResponsesComplete'] },
  'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED': { condition: null, checks: ['derived.supplierInformationProvided'] },
  'PPWR-ART17-MANDATE-CURRENT': { condition: ['derived.authorisedRepresentativeDesignated', 'eq', true], notApplicable: false, applicable: true, checks: ['derived.authorisedRepresentativeMandateCurrent'] },
  'PPWR-ART17-MANDATE-SCOPE-LAWFUL': { condition: ['derived.authorisedRepresentativeDesignated', 'eq', true], notApplicable: false, applicable: true, checks: ['derived.authorisedRepresentativeMandateScopeLawful'] },
  'PPWR-ART18-IMPORTER-VERIFICATIONS': { condition: ['derived.importerDesignated', 'eq', true], notApplicable: false, applicable: true, checks: ['derived.importerVerificationsRecorded'] },
  'PPWR-ART18-IMPORTER-DETAILS': { condition: ['derived.importerDesignated', 'eq', true], notApplicable: false, applicable: true, checks: ['derived.importerDetailsComplete'] },
  'PPWR-ART19-DISTRIBUTOR-VERIFICATIONS': { condition: ['derived.distributorDesignated', 'eq', true], notApplicable: false, applicable: true, checks: ['derived.distributorVerificationsRecorded'] },
  // 1.1.0: the trigger and the micro-enterprise status are read from the registers of migration 057.
  'PPWR-ART21-DEEMED-PRODUCER': { version: '1.1.0', extra: { 'derived.deemedManufacturerFactCount': 1 }, condition: ['derived.deemedManufacturerTrigger', 'eq', true], notApplicable: false, applicable: true, checks: ['derived.deemedManufacturerObligationsAssigned'] },
  'PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED': { condition: null, checks: ['derived.chainOfCustodyRecorded', 'derived.chainOfCustodyRetentionObserved'] },
  'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT': { condition: null, checks: ['derived.substancesAssessmentRecorded'] },
  'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED': { condition: ['reusable', 'eq', true], notApplicable: false, applicable: true, checks: ['derived.reusableConditionsComplete'] },
  'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE': { condition: null, checks: ['derived.technicalDocumentationComplete', 'derived.euDeclarationSigned', 'derived.documentationRetentionObserved'] },
  'PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE': { condition: ['derived.reassessmentRequiredChangeCount', 'gt', 0], notApplicable: 0, applicable: 1, checks: ['derived.reassessmentLinkedAfterChange'] },
};
const OPERATOR_RULE_IDS = Object.keys(OPERATOR_RULES);
const versionOf = (ruleId) => OPERATOR_RULES[ruleId]?.version ?? '1.0.0';

// The inputs a record rule is satisfied by: every check true, the duty-arises condition holding.
function satisfied(spec) {
  return {
    ...(spec.extra ?? {}),
    ...(spec.condition ? { [spec.condition[0]]: spec.applicable } : {}),
    ...Object.fromEntries(spec.checks.map((name) => [name, true])),
  };
}

test('operator duties: all fifteen rules exist, are drafts awaiting legal review, apply from 12 August 2026 and cite their article', () => {
  const articleOf = {
    'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED': 'Article 15',
    'PPWR-ART15-8-AUTHORITIES-INFORMED': 'Article 15',
    'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME': 'Article 15',
    'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED': 'Article 16',
    'PPWR-ART17-MANDATE-CURRENT': 'Article 17',
    'PPWR-ART17-MANDATE-SCOPE-LAWFUL': 'Article 17',
    'PPWR-ART18-IMPORTER-VERIFICATIONS': 'Article 18',
    'PPWR-ART18-IMPORTER-DETAILS': 'Article 18',
    'PPWR-ART19-DISTRIBUTOR-VERIFICATIONS': 'Article 19',
    'PPWR-ART21-DEEMED-PRODUCER': 'Article 21',
    'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE': 'Article 15',
    'PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE': 'Article 15',
    'PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED': 'Article 22',
    'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT': 'Article 5',
    'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED': 'Article 11',
  };
  assert.equal(OPERATOR_RULE_IDS.length, 15);
  for (const ruleId of OPERATOR_RULE_IDS) {
    const rule = byId.get(ruleId);
    assert.ok(rule, `${ruleId} is in the package`);
    assert.equal(rule.version, versionOf(ruleId), ruleId);
    assert.equal(rule.lifecycleStatus, 'draft', ruleId);
    assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review', ruleId);
    assert.equal(rule.effectiveFrom, REGULATION_APPLIES_FROM, ruleId);
    assert.equal(rule.legalBasis.article, articleOf[ruleId], ruleId);
    assert.equal(rule.checks.length, OPERATOR_RULES[ruleId].checks.length, ruleId);
  }
});

test('operator duties: every input a check or a condition reads is in requiredInputs, and every explanation key is declared', () => {
  for (const ruleId of OPERATOR_RULE_IDS) {
    const rule = byId.get(ruleId);
    const declared = new Set(rule.requiredInputs);
    for (const check of rule.checks) {
      assert.ok(declared.has(check.input), `${ruleId}: check ${check.id} reads ${check.input}, which is not in requiredInputs`);
      assert.ok(rule.explanationKeys.includes(check.explanationKey), `${ruleId}: ${check.explanationKey} is not declared`);
    }
    for (const condition of rule.applicability.inputConditions ?? []) {
      assert.ok(declared.has(condition.input), `${ruleId}: condition ${condition.id} reads ${condition.input}, which is not in requiredInputs`);
    }
    assert.deepEqual(rule.checks.map((check) => check.input), OPERATOR_RULES[ruleId].checks, ruleId);
    // The contract names the condition input; the rule must use that name and no other.
    const spec = OPERATOR_RULES[ruleId].condition;
    const conditions = rule.applicability.inputConditions ?? [];
    if (spec) assert.deepEqual(conditions.map((c) => [c.input, c.operator, c.value]), [spec.slice(0, 3)], ruleId);
    else assert.equal(conditions.length, 0, `${ruleId} has no applicability condition`);
  }
});

test('operator duties: no invented thresholds - checks compare to true, conditions only to true or to a count above zero', () => {
  for (const ruleId of OPERATOR_RULE_IDS) {
    const rule = byId.get(ruleId);
    for (const check of rule.checks) assert.deepEqual([check.operator, check.value], ['eq', true], `${ruleId} ${check.id}`);
    for (const condition of rule.applicability.inputConditions ?? []) {
      assert.ok((condition.operator === 'eq' && condition.value === true) || (condition.operator === 'gt' && condition.value === 0), `${ruleId} ${condition.id}`);
    }
  }
  // The only figure the text gives is the 10 days of Article 15(10); it is in the text of the rule, not in a check.
  assert.match(byId.get('PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME').sourceReference, /within 10 days of receipt of the request/u);
});

test('operator duties: sourceReference quotes the provision, names what the rule does not test and carries the review marker', () => {
  for (const ruleId of OPERATOR_RULE_IDS) {
    const text = byId.get(ruleId).sourceReference;
    assert.match(text, /Requirement from the text of Regulation \(EU\) 2025\/40: Article \d+/u, ruleId);
    assert.match(text, /Applies from 12 August 2026 \(Article 71/u, ruleId);
    assert.match(text, /does NOT test|does NOT query|NOT test/u, `${ruleId} must say what it leaves untested`);
    assert.match(text, /data-completeness check only|This is a prohibition/u, ruleId);
    assert.match(text, /DRAFT: no legal review has taken place \(decision D-AI-76\); requires legal review before any use beyond preparing that review\./u, ruleId);
  }
  // The market limit is explicit, not hidden, on the rule that notifies the authorities, and the rules for
  // importers and distributors point back to it.
  const informed = byId.get('PPWR-ART15-8-AUTHORITIES-INFORMED').sourceReference;
  assert.match(informed, /one country per packaging/u);
  assert.match(informed, /packaging_markets/u);
  assert.match(informed, /says nothing about any other Member State/u);
  assert.match(informed, /Articles 18\(6\) and 19\(5\)/u);
  assert.match(byId.get('PPWR-ART18-IMPORTER-VERIFICATIONS').sourceReference, /Article 18\(6\)/u);
  assert.match(byId.get('PPWR-ART19-DISTRIBUTOR-VERIFICATIONS').sourceReference, /Article 19\(5\)/u);
  // The micro-enterprise carve-out and the mandate's minimum tasks are named as untested, not silently skipped.
  assert.match(byId.get('PPWR-ART21-DEEMED-PRODUCER').sourceReference, /micro-enterprise/u);
  assert.match(byId.get('PPWR-ART17-MANDATE-CURRENT').sourceReference, /Article 17\(2\)\(a\) to \(e\)/u);
});

test('operator duties: a duty that does not arise is NOT_APPLICABLE from its condition, with no gap', () => {
  for (const ruleId of OPERATOR_RULE_IDS) {
    const spec = OPERATOR_RULES[ruleId];
    if (!spec.condition) continue;
    for (const evidence of [true, false]) {
      // Whatever the checked inputs say, including nothing at all: the duty is not there.
      for (const extra of [{}, ...spec.checks.map((name) => ({ [name]: false }))]) {
        const result = evaluateScoped(ruleId, { [spec.condition[0]]: spec.notApplicable, ...extra }, { version: versionOf(ruleId), evidence });
        assert.equal(result.outcome, 'NOT_APPLICABLE', `${ruleId} ${JSON.stringify(extra)}`);
        assert.deepEqual(result.missingInputs, [], ruleId);
        assert.deepEqual(createGaps(result), [], `${ruleId}: NOT_APPLICABLE creates no gap`);
        assert.equal(result.trace[0].code, 'input_condition_not_met', ruleId);
      }
    }
    // Not knowing whether the duty arises is a different answer: UNKNOWN with the input named, never NOT_APPLICABLE.
    for (const unset of [{ [spec.condition[0]]: null }, {}]) {
      const result = evaluateScoped(ruleId, { ...unset, ...Object.fromEntries(spec.checks.map((name) => [name, true])) }, { version: versionOf(ruleId) });
      assert.equal(result.outcome, 'UNKNOWN', `${ruleId} ${JSON.stringify(unset)}`);
      assert.ok(result.missingInputs.includes(spec.condition[0]), ruleId);
      assert.ok(createGaps(result).length >= 1, ruleId);
    }
  }
});

test('operator duties: the record decides - true passes, false fails, an absent record is UNKNOWN and never a finding', () => {
  for (const ruleId of OPERATOR_RULE_IDS) {
    const spec = OPERATOR_RULES[ruleId];
    const options = { version: versionOf(ruleId) };
    assert.equal(evaluateScoped(ruleId, satisfied(spec), options).outcome, 'PASS', `${ruleId} satisfied`);
    for (const name of spec.checks) {
      assert.equal(evaluateScoped(ruleId, { ...satisfied(spec), [name]: false }, options).outcome, 'FAIL', `${ruleId} ${name} false`);
      for (const absent of [null, undefined, '']) {
        const result = evaluateScoped(ruleId, { ...satisfied(spec), [name]: absent }, options);
        assert.equal(result.outcome, 'UNKNOWN', `${ruleId} ${name} ${String(absent)}`);
        assert.deepEqual(result.missingInputs, [name], ruleId);
      }
      // Strict equality: the string "true" is not the boolean, and must not slip through as PASS.
      assert.equal(evaluateScoped(ruleId, { ...satisfied(spec), [name]: 'true' }, options).outcome, 'FAIL', `${ruleId} ${name} "true"`);
    }
  }
});

test('NEGATIVE CONTROL: a mandate whose scope includes Article 15(1) or the Annex VII documentation is FAIL, never PASS', () => {
  const ruleId = 'PPWR-ART17-MANDATE-SCOPE-LAWFUL';
  const scope = 'derived.authorisedRepresentativeMandateScopeLawful';
  const designated = { 'derived.authorisedRepresentativeDesignated': true };
  // The data layer reports false when the recorded scope claims either forbidden task.
  const unlawful = evaluateScoped(ruleId, { ...designated, [scope]: false }, { version: '1.0.0' });
  assert.equal(unlawful.outcome, 'FAIL');
  assert.notEqual(unlawful.outcome, 'PASS');
  assert.ok(unlawful.trace.some((entry) => entry.passed === false), 'the failing check is in the trace');
  assert.equal(createGaps(unlawful).length, 1, 'a failing scope opens a gap');
  // The same through the bare engine, so the verdict does not depend on the wrapper.
  assert.equal(evaluate(ruleId, { ...designated, [scope]: false }, { version: '1.0.0' }).outcome, 'FAIL');
  // A mandate that does not include them passes - the check can both fail and pass - and an unrecorded scope
  // is UNKNOWN: the absence of a record is not a lawful scope.
  assert.equal(evaluateScoped(ruleId, { ...designated, [scope]: true }, { version: '1.0.0' }).outcome, 'PASS');
  assert.equal(evaluateScoped(ruleId, { ...designated, [scope]: null }, { version: '1.0.0' }).outcome, 'UNKNOWN');
  // With no representative designated there is no mandate to be unlawful: not applicable, even for a false flag.
  assert.equal(evaluateScoped(ruleId, { 'derived.authorisedRepresentativeDesignated': false, [scope]: false }, { version: '1.0.0' }).outcome, 'NOT_APPLICABLE');
  // The two mandate rules are separate: a current mandate with an unlawful scope fails only the scope rule.
  assert.equal(evaluateScoped('PPWR-ART17-MANDATE-CURRENT', { ...designated, 'derived.authorisedRepresentativeMandateCurrent': true }, { version: '1.0.0' }).outcome, 'PASS');
  // The text of the rule says what is forbidden, so a reader can tell the check from a currency check.
  const text = byId.get(ruleId).sourceReference;
  assert.match(text, /Article 15\(1\)/u);
  assert.match(text, /Annex VII/u);
  assert.match(text, /shall not form part of the authorised representative's mandate/u);
});

test('Article 15(10): a late or incomplete answer fails even when the other flag is true, and no request is not applicable', () => {
  const ruleId = 'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME';
  const base = { 'derived.authorityRequestCount': 1, 'derived.authorityRequestsAnsweredInTime': true, 'derived.authorityResponsesComplete': true };
  const options = { version: '1.0.0' };
  assert.equal(evaluateScoped(ruleId, base, options).outcome, 'PASS');
  assert.equal(evaluateScoped(ruleId, { ...base, 'derived.authorityRequestsAnsweredInTime': false }, options).outcome, 'FAIL', 'answered late');
  assert.equal(evaluateScoped(ruleId, { ...base, 'derived.authorityResponsesComplete': false }, options).outcome, 'FAIL', 'answered in time but incomplete');
  // Open request, not yet due: the data layer does not set the in-time flag to false, and no response exists yet.
  assert.equal(evaluateScoped(ruleId, { ...base, 'derived.authorityResponsesComplete': null }, options).outcome, 'UNKNOWN');
  assert.equal(evaluateScoped(ruleId, { 'derived.authorityRequestCount': 0 }, options).outcome, 'NOT_APPLICABLE', 'no request, no duty to answer');
});

test('Article 15(8): no recorded measure makes the notification rule not applicable, and a recorded measure without notification fails', () => {
  const informed = 'PPWR-ART15-8-AUTHORITIES-INFORMED';
  const options = { version: '1.0.0' };
  assert.equal(evaluateScoped(informed, { 'derived.correctiveMeasureCount': 0 }, options).outcome, 'NOT_APPLICABLE');
  assert.equal(evaluateScoped(informed, { 'derived.correctiveMeasureCount': 1, 'derived.correctiveMeasureAuthoritiesInformed': false }, options).outcome, 'FAIL');
  assert.equal(evaluateScoped(informed, { 'derived.correctiveMeasureCount': 1, 'derived.correctiveMeasureAuthoritiesInformed': true }, options).outcome, 'PASS');
  // A failing packaging with no measure recorded is the other rule's finding, not this one's.
  const recorded = 'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED';
  assert.equal(evaluateScoped(recorded, { 'derived.failingFindingCount': 1, 'derived.correctiveMeasureRecordedForFinding': false }, options).outcome, 'FAIL');
  // Nothing failing: no duty and no gap, although the recorded flag is null.
  assert.equal(evaluateScoped(recorded, { 'derived.failingFindingCount': 0, 'derived.correctiveMeasureRecordedForFinding': null }, options).outcome, 'NOT_APPLICABLE');
});

test('Article 15(2) and (3): NEGATIVE CONTROL - each of the three records fails on its own, and an absent record is UNKNOWN, never FAIL', () => {
  const ruleId = 'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE';
  const base = { 'derived.technicalDocumentationComplete': true, 'derived.euDeclarationSigned': true, 'derived.documentationRetentionObserved': true };
  const options = { version: '1.0.0' };
  assert.equal(evaluateScoped(ruleId, base, options).outcome, 'PASS');
  for (const name of Object.keys(base)) {
    const failed = evaluateScoped(ruleId, { ...base, [name]: false }, options);
    assert.equal(failed.outcome, 'FAIL', `${name} false`);
    assert.equal(createGaps(failed).length, 1, `${name}: a failing record opens a gap`);
    assert.equal(evaluateScoped(ruleId, { ...base, [name]: null }, options).outcome, 'UNKNOWN', `${name} null`);
  }
  // Nothing recorded at all: no documentation is a gap of knowledge, not a finding against the manufacturer.
  assert.equal(evaluateScoped(ruleId, {}, options).outcome, 'UNKNOWN');
  const text = byId.get(ruleId).sourceReference;
  assert.match(text, /for 5 years from the date the packaging was placed on the market in the case of single-use packaging, and for 10 years in the case of reusable packaging/u);
  assert.match(text, /wherever applicable, at least/u);
  assert.match(text, /Article 15\(1\)/u);
  assert.match(text, /retention date/u);
});

test('Article 15(4): NEGATIVE CONTROL - a required re-assessment with no link after the change fails; an empty log is NOT_APPLICABLE and says nothing about change', () => {
  const ruleId = 'PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE';
  const options = { version: '1.0.0' };
  const required = { 'derived.reassessmentRequiredChangeCount': 1 };
  assert.equal(evaluateScoped(ruleId, { ...required, 'derived.reassessmentLinkedAfterChange': true }, options).outcome, 'PASS');
  const failed = evaluateScoped(ruleId, { ...required, 'derived.reassessmentLinkedAfterChange': false }, options);
  assert.equal(failed.outcome, 'FAIL');
  assert.equal(createGaps(failed).length, 1);
  assert.equal(evaluateScoped(ruleId, { ...required, 'derived.reassessmentLinkedAfterChange': null }, options).outcome, 'UNKNOWN');
  // No entry that requires a re-assessment: no duty in this product, no gap, even though the linked flag is null or false.
  for (const linked of [null, false]) {
    const result = evaluateScoped(ruleId, { 'derived.reassessmentRequiredChangeCount': 0, 'derived.reassessmentLinkedAfterChange': linked }, options);
    assert.equal(result.outcome, 'NOT_APPLICABLE');
    assert.deepEqual(createGaps(result), []);
  }
  // The count is not established: UNKNOWN, the count named - not NOT_APPLICABLE.
  assert.ok(evaluateScoped(ruleId, {}, options).missingInputs.includes('derived.reassessmentRequiredChangeCount'));
  // The text must say that an empty log does not prove that nothing changed, and what the link does not prove.
  const text = byId.get(ruleId).sourceReference;
  assert.match(text, /an empty change log proves nothing/u);
  assert.match(text, /does not state that nothing changed/u);
  assert.match(text, /the link is the operator's statement/u);
});

test('Article 16: the supplier-information rule needs accepted SUPPLIER_ART16_INFORMATION evidence, a perfect flag is not enough', () => {
  const ruleId = 'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED';
  assert.deepEqual(byId.get(ruleId).requiredEvidence, ['SUPPLIER_ART16_INFORMATION']);
  const input = { 'derived.supplierInformationProvided': true };
  assert.equal(evaluateScoped(ruleId, input, { version: '1.0.0' }).outcome, 'PASS');
  const without = evaluateScoped(ruleId, input, { version: '1.0.0', evidence: false });
  assert.equal(without.outcome, 'UNKNOWN');
  assert.deepEqual(without.missingEvidence, ['SUPPLIER_ART16_INFORMATION']);
  assert.equal(evaluateScoped(ruleId, { 'derived.supplierInformationProvided': false }, { version: '1.0.0' }).outcome, 'FAIL');
});

test('operator duties: no result before the Regulation applies', () => {
  for (const ruleId of OPERATOR_RULE_IDS) {
    const spec = OPERATOR_RULES[ruleId];
    const rule = byId.get(ruleId);
    const result = evaluateRuleForPackaging({
      assessmentId: 'k1-operator-date',
      rule: engineRule(rule),
      input: { packagingType: 'transport', country: 'PL', ...satisfied(spec), ...Object.fromEntries(spec.checks.map((name) => [name, false])) },
      evidence: acceptedEvidence(rule),
      at: new Date('2026-08-11T12:00:00.000Z'),
    });
    assert.equal(result.outcome, 'NOT_APPLICABLE', ruleId);
    assert.equal(result.trace[0].code, 'before_effective_date', ruleId);
  }
});

// ---------------------------------------------------------------------------------------------------------
// 9. Articles 5(1), 7(1), 11, 22 and 25: behaviour in the engine
// ---------------------------------------------------------------------------------------------------------

test('Article 22: both checks must hold; an unrecorded chain is UNKNOWN and a short retention date is FAIL', () => {
  const ruleId = 'PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED';
  const ok = { 'derived.chainOfCustodyRecorded': true, 'derived.chainOfCustodyRetentionObserved': true };
  assert.equal(evaluateScoped(ruleId, ok, { version: '1.0.0' }).outcome, 'PASS');
  assert.equal(evaluateScoped(ruleId, { ...ok, 'derived.chainOfCustodyRetentionObserved': false }, { version: '1.0.0' }).outcome, 'FAIL');
  assert.equal(evaluateScoped(ruleId, { ...ok, 'derived.chainOfCustodyRecorded': false }, { version: '1.0.0' }).outcome, 'FAIL');
  assert.equal(evaluateScoped(ruleId, { ...ok, 'derived.chainOfCustodyRecorded': null }, { version: '1.0.0' }).outcome, 'UNKNOWN');
  const text = byId.get(ruleId).sourceReference;
  assert.match(text, /for 5 years from the date they supplied or were supplied with the packaging/u);
  assert.match(text, /does NOT test that the information can in fact be provided "upon request"/u);
});

test('Article 5(1): an assessment flag alone is not enough - the evidence file is required, and no threshold exists', () => {
  const ruleId = 'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT';
  assert.deepEqual(byId.get(ruleId).requiredEvidence, ['SUBSTANCES_OF_CONCERN_ASSESSMENT']);
  const input = { 'derived.substancesAssessmentRecorded': true };
  assert.equal(evaluateScoped(ruleId, input, { version: '1.0.0' }).outcome, 'PASS');
  const without = evaluateScoped(ruleId, input, { version: '1.0.0', evidence: false });
  assert.equal(without.outcome, 'UNKNOWN');
  assert.deepEqual(without.missingEvidence, ['SUBSTANCES_OF_CONCERN_ASSESSMENT']);
  assert.equal(evaluateScoped(ruleId, { 'derived.substancesAssessmentRecorded': false }, { version: '1.0.0' }).outcome, 'FAIL');
  assert.match(byId.get(ruleId).sourceReference, /"minimised" is not a threshold and no threshold is written here/u);
});

test('Article 11(1): applies only to packaging recorded as reusable; the nine conditions decide; no number of rotations is compared', () => {
  const ruleId = 'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED';
  const run = (reusable, complete) => evaluateScoped(ruleId, { reusable, 'derived.reusableConditionsComplete': complete }, { version: '1.0.0' }).outcome;
  assert.equal(run(true, true), 'PASS');
  assert.equal(run(true, false), 'FAIL');
  assert.equal(run(true, null), 'UNKNOWN');
  assert.equal(run(false, false), 'NOT_APPLICABLE');
  assert.equal(run(null, true), 'UNKNOWN');
  assert.ok(!JSON.stringify(byId.get(ruleId).checks).match(/rotation|trip/iu), 'no check mentions rotations or trips');
});

test('Article 25: one verdict per packaging - a derogation for only some States is FAIL, not PASS, and the rule starts in 2030', () => {
  const ruleId = 'PPWR-ART25-PROHIBITED-FORMATS';
  const input = (count, markets) => ({ 'derived.prohibitedFormatUnexemptedMarketCount': count, 'derived.prohibitedFormatUnexemptedMarkets': markets });
  assert.equal(evaluateScoped(ruleId, input(0, []), { version: '1.0.0' }).outcome, 'PASS');
  const partial = evaluateScoped(ruleId, input(1, ['DE']), { version: '1.0.0' });
  assert.equal(partial.outcome, 'FAIL');
  assert.notEqual(partial.outcome, 'PASS');
  assert.equal(evaluateScoped(ruleId, input(null, null), { version: '1.0.0' }).outcome, 'UNKNOWN', 'format class not established');
  assert.equal(evaluateScoped(ruleId, input(0, null), { version: '1.0.0' }).outcome, 'UNKNOWN');
  // Before 2030-01-01 the prohibition has not started.
  const before = evaluateRuleForPackaging({
    assessmentId: 'k1-art25-date', rule: engineRule(byId.get(ruleId)), input: { packagingType: 'transport', country: 'PL', ...input(2, ['DE', 'FR']) }, evidence: [], at: new Date('2029-12-31T12:00:00.000Z'),
  });
  assert.equal(before.outcome, 'NOT_APPLICABLE');
  assert.equal(before.trace[0].code, 'before_effective_date');
  const text = byId.get(ruleId).sourceReference;
  assert.match(text, /Article 25\(1\) - from 1 January 2030/u);
  assert.match(text, /never PASS/u);
  assert.match(text, /Article 25\(2\)/u);
});

const ART7 = [
  ['PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET', 'contact_sensitive_pet', 30],
  ['PPWR-ART7-1-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER', 'contact_sensitive_other_plastic', 10],
  ['PPWR-ART7-1-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE', 'single_use_plastic_beverage_bottle', 30],
  ['PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC', 'other_plastic', 35],
];
const SHARE = 'derived.recycledSharePlasticFromBom';
const CATEGORY = 'derived.recycledContentCategory';

test('Article 7(1): four rules, one per category, carry exactly the shares of the text and apply only to their own category', () => {
  assert.equal(ART7.length, 4);
  for (const [ruleId, category, percent] of ART7) {
    const rule = byId.get(ruleId);
    assert.deepEqual(rule.checks.map((check) => [check.input, check.operator, check.value]), [[SHARE, 'gte', percent]], ruleId);
    assert.deepEqual(rule.applicability.inputConditions.map((c) => [c.input, c.operator, c.value]), [[CATEGORY, 'eq', category]], ruleId);
    assert.equal(rule.legalBasis.article, 'Article 7', ruleId);
    assert.match(rule.legalBasis.paragraph, /^1, point \([a-d]\)$/u, ruleId);
    const run = (input) => evaluateScoped(ruleId, input, { version: '1.0.0' }).outcome;
    assert.equal(run({ [CATEGORY]: category, [SHARE]: percent }), 'PASS', `${ruleId} at the threshold`);
    assert.equal(run({ [CATEGORY]: category, [SHARE]: percent + 50 }), 'PASS', `${ruleId} above`);
    assert.equal(run({ [CATEGORY]: category, [SHARE]: percent - 0.001 }), 'FAIL', `${ruleId} just below`);
    assert.equal(run({ [CATEGORY]: category, [SHARE]: null }), 'UNKNOWN', `${ruleId} share not computed`);
    assert.equal(run({ [CATEGORY]: null, [SHARE]: 0 }), 'UNKNOWN', `${ruleId} category not established`);
    for (const other of [...ART7.map((entry) => entry[1]).filter((name) => name !== category), 'excluded_no_plastic_part', 'excluded_plastic_below_5_percent']) {
      assert.equal(run({ [CATEGORY]: other, [SHARE]: 0 }), 'NOT_APPLICABLE', `${ruleId} for ${other}`);
    }
  }
});

test('Article 7(1): the missing methodology is stated like the empty-space rule, the exclusions applied and not applied are named', () => {
  for (const [ruleId] of ART7) {
    const text = byId.get(ruleId).sourceReference;
    assert.match(text, /Article 7\(8\), an implementing act due by 31 December 2026 that does not exist as of 2026-12-21/u, ruleId);
    assert.match(text, /earliest date the text allows, not the date of application/u, ruleId);
    assert.match(text, /a result is NOT an assessment of conformity/u, ruleId);
    assert.match(text, /Article 7\(5\), point \(b\)/u, ruleId);
    assert.match(text, /Exclusions NOT applied because the data does not hold them: Article 7\(4\) points \(a\) to \(h\)/u, ruleId);
    assert.match(text, /DRAFT: no legal review has taken place \(decision D-AI-76\)/u, ruleId);
    assert.equal(byId.get(ruleId).effectiveFrom, '2030-01-01', ruleId);
  }
  // Before 2030 the rules are not in force.
  for (const [ruleId, category] of ART7) {
    const result = evaluateRuleForPackaging({
      assessmentId: 'k1-art7-date', rule: engineRule(byId.get(ruleId)), input: { packagingType: 'transport', country: 'PL', [CATEGORY]: category, [SHARE]: 0 }, evidence: [], at: new Date('2029-12-31T12:00:00.000Z'),
    });
    assert.equal(result.outcome, 'NOT_APPLICABLE', ruleId);
  }
  // Article 12 has no rule: the gate rejects a threshold written for a duty whose act does not exist.
  assert.ok(![...byId.values()].some((rule) => rule.legalBasis.article === 'Article 12'));
});

// ---------------------------------------------------------------------------------------------------------
// Package 2026.12.7: heavy metals 3.0.0 (Article 70(3) derogations), Article 14 2.1.0 (claims present), Article 11(1) 1.1.0

test('2026.12.7 adds versions and keeps every earlier version unchanged', () => {
  for (const key of ADDED_2026_12_7) assert.ok(byVersion.has(key), key);
  for (const key of ['PPWR-K1-A5-4-HEAVY-METALS@1.0.0', 'PPWR-K1-A5-4-HEAVY-METALS@2.0.0', 'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM@2.0.0', 'PPWR-K1-A14-CLAIM-SCOPE-STATED@2.0.0', 'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED@1.0.0']) {
    assert.ok(byVersion.has(key), `${key} stays`);
  }
  assert.deepEqual(byVersion.get('PPWR-K1-A5-4-HEAVY-METALS@2.0.0').requiredInputs, ['derived.heavyMetalsSumMgPerKg', 'derived.heavyMetalsLimitEnforceable']);
});

test('B1: heavy metals 3.0.0 reads one input; true passes, false fails, null is UNKNOWN', () => {
  const rule = engineRule(byVersion.get(`${HEAVY}@3.0.0`));
  const run = (value) => evaluateAssessment({ assessmentId: 'a', rule, input: { 'derived.heavyMetalsLimitSatisfied': value }, evidence: [{ id: 'e', type: 'HEAVY_METALS_DECLARATION', status: 'accepted', scanStatus: 'clean', expired: false }], at: new Date('2027-01-01T12:00:00Z') }).outcome;
  assert.equal(run(true), 'PASS');
  assert.equal(run(false), 'FAIL');
  assert.equal(run(null), 'UNKNOWN');
  assert.match(byVersion.get(`${HEAVY}@3.0.0`).sourceReference, /Decision 2001\/171\/EC/u);
  assert.match(byVersion.get(`${HEAVY}@3.0.0`).sourceReference, /2009\/292\/EC/u);
});

test('B2: Article 14 2.1.0 applies only where a claim is recorded', () => {
  for (const [ruleId, check] of CLAIM_RULES) {
    const v21 = byVersion.get(`${ruleId}@2.1.0`);
    const v20 = byVersion.get(`${ruleId}@2.0.0`);
    assert.deepEqual(v21.checks, v20.checks, ruleId);
    assert.deepEqual(v21.requiredEvidence, v20.requiredEvidence, ruleId);
    assert.deepEqual(v21.applicability.inputConditions, [{ id: 'environmental-claim-present', input: 'derived.environmentalClaimCount', operator: 'gt', value: 0 }]);
    assert.ok(v21.requiredInputs.includes('derived.environmentalClaimCount'));
  }
});

test('B2: no claims recorded is NOT_APPLICABLE, unreviewed is UNKNOWN, a claim without evidence is UNKNOWN', () => {
  const [ruleId, check] = CLAIM_RULES[0];
  const rule = engineRule(byVersion.get(`${ruleId}@2.1.0`));
  const countKey = check.input ?? byVersion.get(`${ruleId}@2.1.0`).checks[0].input;
  const base = { 'claims.environmental.reviewed': true, [countKey]: 0 };
  const run = (extra, evidence = []) => {
    const input = { ...base, ...extra };
    const gate = evaluateInputConditions(byVersion.get(`${ruleId}@2.1.0`).applicability, input);
    if (gate.status === 'NOT_MET') return 'NOT_APPLICABLE';
    if (gate.status === 'UNRESOLVED') return 'UNKNOWN';
    return evaluateAssessment({ assessmentId: 'a', rule, input, evidence, at: new Date('2027-01-01T12:00:00Z') }).outcome;
  };
  assert.equal(run({ 'derived.environmentalClaimCount': 0 }), 'NOT_APPLICABLE');
  assert.equal(run({ 'derived.environmentalClaimCount': null }), 'UNKNOWN');
  assert.equal(run({ 'derived.environmentalClaimCount': 2 }), 'UNKNOWN', 'claims present, no substantiation file');
  assert.equal(run({ 'derived.environmentalClaimCount': 2 }, [{ id: 'e', type: 'ENVIRONMENTAL_CLAIM_SUBSTANTIATION', status: 'accepted', scanStatus: 'clean', expired: false }]), 'PASS');
});

test('Article 11(1) 1.1.0 quotes points (b) and (g) as the text has them and keeps 1.0.0', () => {
  const v11 = byVersion.get('PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED@1.1.0');
  assert.match(v11.sourceReference, /as many rotations as possible under normally predictable conditions of use/u);
  assert.match(v11.sourceReference, /allows for affixing of labels and the provision of information/u);
  assert.doesNotMatch(v11.sourceReference, /it is labelled and supplied with the information needed/u);
  assert.match(byVersion.get('PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED@1.0.0').sourceReference, /it is labelled and supplied with the information needed/u);
  assert.deepEqual(v11.checks, byVersion.get('PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED@1.0.0').checks);
});
