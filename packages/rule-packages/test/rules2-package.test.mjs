// The rules added by K1 package 2026.12.9 and 2026.12.10 (second coverage round): exemption grounds read by the Article 7, 15 and 24
// rules, Article 24(4), the role of the acting operator, Annex VII exclusions, statements, the Article 6(10) notification, and the
// obligations of Articles 4(4), 5(5)(c), 5(6), 7(6), 16(2), 19(3), 44(12), 58(4) and 60(3).
//
// Every rule is shown with its PASS, UNKNOWN and (where a recorded fact can say so) FAIL case and, where it has a condition, with the
// NOT_APPLICABLE case. Missing data is UNKNOWN and never PASS. Old versions of the five changed rules stay as they were.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';
import { selectApplicableRules, validateRulePackage } from '../src/index.mjs';

const document = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url)), 'utf8'));
const pack = validateRulePackage(document);
const byKey = new Map(pack.rules.map((rule) => [`${rule.ruleId}@${rule.version}`, rule]));
const NEW_RULES = [
  'PPWR-ART10-4-MINIMISATION-DOCUMENTED@1.0.0', 'PPWR-ART11-3-REUSE-COMPLIANCE-DEMONSTRATED@1.0.0', 'PPWR-ART14-2-CLAIMS-DEMONSTRATED-IN-DOCUMENTATION@1.0.0', 'PPWR-ART26-2-SYSTEM-DESCRIPTION-IN-DOCUMENTATION@1.0.0',
  'PPWR-ART15-2-EU-DECLARATION-SIGNED@1.0.0', 'PPWR-ART18-6-IMPORTER-MEASURE-TAKEN@1.0.0', 'PPWR-ART19-5-DISTRIBUTOR-MEASURE-TAKEN@1.0.0',
  'PPWR-ART18-8-IMPORTER-RESPONSES-COMPLETE@1.0.0', 'PPWR-ART17-2D-REPRESENTATIVE-RESPONSES-COMPLETE@1.0.0', 'PPWR-ART6-10-INNOVATIVE-TIMELINE-INCLUDED@1.0.0',
  'PPWR-ART6-10-INNOVATIVE-WITHIN-FIVE-YEARS@1.0.0', 'PPWR-ART17-2B-REPRESENTATIVE-COOPERATES@1.0.0', 'PPWR-ART17-2C-REPRESENTATIVE-PROVIDES-INFORMATION@1.0.0',
  'PPWR-ART17-2E-REPRESENTATIVE-TERMINATES-MANDATE@1.0.0', 'PPWR-ART15-10-AUTHORITY-RESPONSES-COMPLETE@1.0.0', 'PPWR-ART22-CHAIN-OF-CUSTODY-RETENTION@1.0.0',
  'PPWR-ART24-4-EMPTY-SPACE-MINIMUM-NECESSARY@1.0.0', 'PPWR-ART15-7-INFORMATION-LEGIBLE@1.0.0', 'PPWR-ART18-4-IMPORTER-INFORMATION-LEGIBLE@1.0.0',
  'PPWR-ART12-8-MARKS-NOT-MISLEADING@1.0.0', 'PPWR-ART35-TEST-METHODS-RELIABLE@1.0.0', 'PPWR-ART39-2-DECLARATION-LANGUAGES@1.0.0',
  'PPWR-ART39-2-DECLARATION-CURRENT@1.0.0', 'PPWR-ART6-10-INNOVATIVE-NOTIFICATION@1.0.0', 'PPWR-ART18-6-IMPORTER-AUTHORITIES-INFORMED@1.0.0',
  'PPWR-ART19-5-DISTRIBUTOR-AUTHORITIES-INFORMED@1.0.0', 'PPWR-ART18-8-IMPORTER-REQUEST-ANSWERED-IN-TIME@1.0.0',
  'PPWR-ART17-2D-REPRESENTATIVE-REQUEST-ANSWERED-IN-TIME@1.0.0', 'PPWR-ART19-6-DISTRIBUTOR-REQUEST-ANSWERED@1.0.0',
  'PPWR-ART4-4-TRADE-FAIR-SHOWING@1.0.0', 'PPWR-K1-A5-5C-FLUORINE-PROOF-ON-REQUEST@1.0.0', 'PPWR-ART5-6-METALS-PFAS-IN-TECHNICAL-DOCUMENTATION@1.0.0',
  'PPWR-ART7-6-RECYCLED-CONTENT-DEMONSTRATED@1.0.0', 'PPWR-ART16-2-CONTACT-SENSITIVE-DOCUMENTATION@1.0.0',
  'PPWR-ART19-3-DISTRIBUTOR-WITHHOLDS-UNTIL-CONFORMITY@1.0.0', 'PPWR-EPR-A44-12-REGISTRATION-CHANGES-NOTIFIED@1.0.0',
  'PPWR-ART58-4-ORDERED-MEASURE-IN-TIME@1.0.0', 'PPWR-ART60-3-ORDERED-MEASURE-IN-TIME@1.0.0',
];
const NEW_VERSIONS = [
  'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME@1.1.0', 'PPWR-ART21-DEEMED-PRODUCER@1.2.0', 'PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED@1.1.0', 'PPWR-ART25-PROHIBITED-FORMATS@1.1.0',
  'PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET@1.1.0', 'PPWR-ART7-1-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER@1.1.0',
  'PPWR-ART7-1-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE@1.1.0', 'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC@1.1.0',
  'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED@1.1.0', 'PPWR-K1-A24-1-EMPTY-SPACE@2.0.0', 'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE@2.0.0',
];

const engine = (rule) => ({
  id: rule.ruleId, version: rule.version, sourceReference: rule.sourceReference, publicationDate: rule.publicationDate, effectiveFrom: rule.effectiveFrom,
  effectiveTo: rule.effectiveTo, status: rule.lifecycleStatus, reviewerStatus: rule.reviewerStatus, requiredInputs: rule.requiredInputs,
  requiredEvidence: rule.requiredEvidence, applicability: rule.applicability, checks: rule.checks,
});
const run = (key, input, at = '2030-06-01') => {
  const rule = byKey.get(key);
  assert.ok(rule, key);
  return evaluateRuleForPackaging({
    assessmentId: 'r2', rule: engine(rule), input: { packagingType: 'sales', country: 'PL', ...input }, at: new Date(`${at}T12:00:00.000Z`),
    evidence: rule.requiredEvidence.map((type, i) => ({ id: `e${i}`, type, status: 'accepted', scanStatus: 'clean', expired: false })),
  }).outcome;
};

test('every new rule and version is a draft awaiting legal review, cites its article and an EUR-Lex URL, and reads only inputs it lists', () => {
  for (const key of [...NEW_RULES, ...NEW_VERSIONS]) {
    const rule = byKey.get(key);
    assert.ok(rule, `${key} is in the package`);
    assert.equal(rule.lifecycleStatus, 'draft', key);
    assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review', key);
    assert.match(rule.legalBasis.url, /^https:\/\/eur-lex\.europa\.eu\//u, key);
    assert.match(rule.legalBasis.article, /^Article \d+$/u, key);
    assert.match(rule.sourceReference, /Article \d+/u, key);
    assert.match(rule.sourceReference, /requires legal review/u, key);
    for (const check of rule.checks) assert.ok(rule.requiredInputs.includes(check.input), `${key} lists ${check.input}`);
    for (const condition of rule.applicability.inputConditions ?? []) assert.ok(rule.requiredInputs.includes(condition.input), `${key} lists ${condition.input}`);
    assert.deepEqual([...new Set(rule.checks.map((check) => check.explanationKey))].sort(), [...rule.explanationKeys].sort(), key);
  }
});

test('the old versions of the five changed rules are untouched and still the ones in force before the new version starts', () => {
  const old = {
    'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC': '1.0.0', 'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED': '1.0.0',
    'PPWR-K1-A24-1-EMPTY-SPACE': '1.0.0', 'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE': '1.0.0',
  };
  for (const [ruleId, version] of Object.entries(old)) {
    const v1 = byKey.get(`${ruleId}@${version}`);
    assert.ok(v1, ruleId);
    assert.doesNotMatch(v1.sourceReference, /CHANGE(S)? IN/u, `${ruleId} 1.0.0 carries no change note`);
    assert.ok(!(v1.applicability.inputConditions ?? []).some((c) => /^derived\.exemption/u.test(c.input)), `${ruleId} 1.0.0 reads no exemption`);
  }
  const at = (day) => new Map(selectApplicableRules(pack.rules, { at: new Date(`${day}T12:00:00.000Z`) }).map((rule) => [rule.ruleId, rule.version]));
  assert.equal(at('2026-12-21').get('PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED'), '1.0.0');
  assert.equal(at('2026-12-22').get('PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED'), '1.1.0');
  assert.equal(at('2026-12-21').get('PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE'), '1.0.0');
  assert.equal(at('2026-12-22').get('PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE'), '2.0.0');
  assert.equal(at('2030-01-01').get('PPWR-K1-A24-1-EMPTY-SPACE'), '2.0.0');
  assert.equal(at('2030-01-01').get('PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC'), '2.0.0', 'version 2.0.0 (recycled content per plant and year) replaces 1.1.0 from the same day');
});

test('A-L7: a recorded exemption ground makes the rule NOT_APPLICABLE; no record leaves the duty as before; the ground of 15(9) leaves the notification alone', () => {
  const metals = { 'derived.recycledContentCategory': 'other_plastic', 'derived.recycledSharePlasticFromBom': 20 };
  assert.equal(run('PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC@1.1.0', { ...metals, 'derived.exemptionArt7Applies': false }), 'FAIL', 'not exempt: 20 % is under the 35 % minimum');
  assert.equal(run('PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC@1.1.0', { ...metals, 'derived.exemptionArt7Applies': true }), 'NOT_APPLICABLE');
  assert.equal(run('PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC@1.1.0', { ...metals, 'derived.recycledSharePlasticFromBom': 40, 'derived.exemptionArt7Applies': false }), 'PASS');
  assert.equal(run('PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC@1.1.0', { 'derived.recycledContentCategory': 'other_plastic', 'derived.exemptionArt7Applies': false }), 'UNKNOWN', 'no figure');
  const measure = { 'derived.failingFindingCount': 1, 'derived.correctiveMeasureRecordedForFinding': false };
  assert.equal(run('PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED@1.1.0', { ...measure, 'derived.exemptionArt15MeasuresApplies': false }, '2026-12-22'), 'FAIL');
  assert.equal(run('PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED@1.1.0', { ...measure, 'derived.exemptionArt15MeasuresApplies': true }, '2026-12-22'), 'NOT_APPLICABLE');
  const notification = byKey.get('PPWR-ART15-8-AUTHORITIES-INFORMED@1.0.0');
  assert.ok(!notification.requiredInputs.some((name) => /exemption/u.test(name)), 'Article 15(9) derogates the first sentence of paragraph 8 only');
  assert.match(byKey.get('PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED@1.1.0').sourceReference, /first sentence of paragraph 8 only/u);
});

test('A-L3: Article 24(1) is not applied to a recorded 24(5) ground; Article 24(4) is a duty from 12 February 2028 with no threshold', () => {
  const ratio = { packagingType: 'transport', 'derived.emptySpaceRatio': 0.7 };
  assert.equal(run('PPWR-K1-A24-1-EMPTY-SPACE@2.0.0', { ...ratio, 'derived.exemptionArt24EmptySpaceApplies': false }, '2030-06-01'), 'FAIL');
  assert.equal(run('PPWR-K1-A24-1-EMPTY-SPACE@2.0.0', { ...ratio, 'derived.exemptionArt24EmptySpaceApplies': true }, '2030-06-01'), 'NOT_APPLICABLE');
  assert.match(byKey.get('PPWR-K1-A24-1-EMPTY-SPACE@2.0.0').sourceReference, /The text says the reverse/u);
  const key = 'PPWR-ART24-4-EMPTY-SPACE-MINIMUM-NECESSARY@1.0.0';
  assert.equal(run(key, { 'derived.emptySpaceMinimumNecessaryStated': true }, '2028-02-12'), 'PASS');
  assert.equal(run(key, { 'derived.emptySpaceMinimumNecessaryStated': false }, '2028-02-12'), 'FAIL');
  assert.equal(run(key, {}, '2028-02-12'), 'UNKNOWN');
  assert.equal(run(key, { 'derived.emptySpaceMinimumNecessaryStated': false }, '2028-02-11'), 'NOT_APPLICABLE', 'one day before the duty starts');
  assert.equal(run(key, { packagingType: 'transport', 'derived.emptySpaceMinimumNecessaryStated': false }, '2028-06-01'), 'NOT_APPLICABLE', 'a duty of those who fill sales packaging');
  assert.ok(!byKey.get(key).checks.some((check) => typeof check.value === 'number'), 'no numeric threshold');
});

test('E2 and E5: an excluded element does not count as missing, the retention tautology is gone, Article 15(11) leaves the rule out', () => {
  const key = 'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE@2.0.0';
  const base = { 'derived.exemptionArt15DocumentationApplies': false };
  assert.equal(run(key, { ...base, 'derived.technicalDocumentationCompleteWithExclusions': true }, '2026-12-22'), 'PASS');
  assert.equal(run(key, { ...base, 'derived.technicalDocumentationCompleteWithExclusions': false }, '2026-12-22'), 'FAIL');
  assert.equal(run(key, { ...base }, '2026-12-22'), 'UNKNOWN');
  assert.equal(run(key, { ...base, 'derived.exemptionArt15DocumentationApplies': true }, '2026-12-22'), 'NOT_APPLICABLE');
  assert.ok(!byKey.get(key).checks.some((check) => /Retention/u.test(check.input)), 'E5');
  assert.deepEqual(byKey.get(key).requiredInputs, ['derived.exemptionArt15DocumentationApplies', 'derived.technicalDocumentationCompleteWithExclusions'], 'only the inputs the condition and the check read (review R1b N1)');
  // N1: an unsigned declaration is a FAIL even while an element of Annex VII is not recorded (the two checks are two rules).
  const declaration = 'PPWR-ART15-2-EU-DECLARATION-SIGNED@1.0.0';
  assert.equal(run(declaration, { ...base, 'derived.euDeclarationSigned': false }, '2026-12-22'), 'FAIL', 'unsigned, element missing: the declaration rule still fails');
  assert.equal(run(key, { ...base, 'derived.technicalDocumentationCompleteWithExclusions': null }, '2026-12-22'), 'UNKNOWN', 'the element is open at the same time');
  assert.equal(byKey.get('PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE@1.0.0').checks.length, 3, 'the old version keeps its three checks');
});

// Rules that read one statement or fact; `when` satisfies the conditions, `pass` and `fail` set the checked input.
const SIMPLE = [
  ['PPWR-ART10-4-MINIMISATION-DOCUMENTED@1.0.0', {}, 'derived.minimisationDocumentationComplete', { neverFail: false }],
  ['PPWR-ART11-3-REUSE-COMPLIANCE-DEMONSTRATED@1.0.0', { reusable: true }, 'derived.reuseConditionsDocumentationComplete'],
  ['PPWR-ART14-2-CLAIMS-DEMONSTRATED-IN-DOCUMENTATION@1.0.0', { 'derived.environmentalClaimsRecordedCount': 1 }, 'derived.environmentalClaimsDocumentationComplete'],
  ['PPWR-ART26-2-SYSTEM-DESCRIPTION-IN-DOCUMENTATION@1.0.0', { reusable: true }, 'derived.reuseSystemDescriptionComplete'],
  ['PPWR-ART15-7-INFORMATION-LEGIBLE@1.0.0', {}, 'derived.manufacturerInformationLegibleStated'],
  ['PPWR-ART18-4-IMPORTER-INFORMATION-LEGIBLE@1.0.0', { 'derived.importerDesignated': true }, 'derived.importerInformationLegibleStated'],
  ['PPWR-ART12-8-MARKS-NOT-MISLEADING@1.0.0', { 'derived.exemptionArt12Applies': false }, 'derived.marksNotMisleadingStated'],
  ['PPWR-ART35-TEST-METHODS-RELIABLE@1.0.0', {}, 'derived.testMethodsReliableStated'],
  ['PPWR-ART39-2-DECLARATION-LANGUAGES@1.0.0', { 'derived.exemptionArt15DocumentationApplies': false }, 'derived.declarationLanguagesCoverMarketsStated'],
  ['PPWR-ART39-2-DECLARATION-CURRENT@1.0.0', { 'derived.reassessmentRequiredChangeCount': 1, 'derived.exemptionArt15DocumentationApplies': false }, 'derived.declarationDatedAfterLatestRequiredChange'],
  ['PPWR-ART4-4-TRADE-FAIR-SHOWING@1.0.0', { 'derived.shownAtTradeFairStated': true }, 'derived.tradeFairSignAndNotForSaleStated'],
  ['PPWR-K1-A5-5C-FLUORINE-PROOF-ON-REQUEST@1.0.0', { 'derived.fluorineProofRequestedStated': true, 'derived.totalFluorinePpm': 80 }, 'derived.fluorineProofProvidedStated'],
  ['PPWR-ART5-6-METALS-PFAS-IN-TECHNICAL-DOCUMENTATION@1.0.0', {}, 'derived.metalsPfasInTechnicalDocumentationStated'],
  ['PPWR-ART7-6-RECYCLED-CONTENT-DEMONSTRATED@1.0.0', { 'derived.exemptionArt7Applies': false, 'derived.recycledContentDutyApplies': true }, 'derived.recycledContentDemonstratedStated'],
  ['PPWR-ART16-2-CONTACT-SENSITIVE-DOCUMENTATION@1.0.0', { 'derived.contactSensitivePackaging': true }, 'derived.contactSensitiveActDocumentationStated'],
  ['PPWR-ART19-3-DISTRIBUTOR-WITHHOLDS-UNTIL-CONFORMITY@1.0.0', { 'derived.distributorDesignated': true, 'derived.distributorDoubtsConformityStated': true }, 'derived.distributorWithheldUntilConformityStated'],
  ['PPWR-EPR-A44-12-REGISTRATION-CHANGES-NOTIFIED@1.0.0', { 'derived.eprRegistrationChangeCount': 1 }, 'derived.eprRegistrationChangesNotified', { neverFail: true }],
  ['PPWR-ART18-6-IMPORTER-AUTHORITIES-INFORMED@1.0.0', { 'derived.importerCorrectiveMeasureCount': 1 }, 'derived.importerCorrectiveMeasureAuthoritiesInformed'],
  ['PPWR-ART18-6-IMPORTER-MEASURE-TAKEN@1.0.0', { 'derived.importerCorrectiveMeasureCount': 1 }, 'derived.importerCorrectiveMeasureTaken', { neverFail: true }],
  ['PPWR-ART19-5-DISTRIBUTOR-AUTHORITIES-INFORMED@1.0.0', { 'derived.distributorCorrectiveMeasureCount': 1 }, 'derived.distributorCorrectiveMeasureAuthoritiesInformed'],
  ['PPWR-ART19-5-DISTRIBUTOR-MEASURE-TAKEN@1.0.0', { 'derived.distributorCorrectiveMeasureCount': 1 }, 'derived.distributorCorrectiveMeasureTaken', { neverFail: true }],
  ['PPWR-ART15-2-EU-DECLARATION-SIGNED@1.0.0', { 'derived.exemptionArt15DocumentationApplies': false }, 'derived.euDeclarationSigned'],
  ['PPWR-ART6-10-INNOVATIVE-TIMELINE-INCLUDED@1.0.0', { 'derived.innovativeNotificationCount': 1 }, 'derived.innovativeTimelineIncluded'],
  ['PPWR-ART6-10-INNOVATIVE-WITHIN-FIVE-YEARS@1.0.0', { 'derived.innovativeNotificationCount': 1 }, 'derived.innovativeWithinFiveYearPeriod'],
  ['PPWR-ART17-2-REPRESENTATIVE-TASKS-PERFORMED@1.0.0', { 'derived.authorisedRepresentativeDesignated': true }, 'derived.representativeKeepsDocumentationStated'],
  ['PPWR-ART17-2B-REPRESENTATIVE-COOPERATES@1.0.0', { 'derived.authorisedRepresentativeDesignated': true, 'derived.representativeAuthorityRequestCount': 1 }, 'derived.representativeCooperatesStated'],
  ['PPWR-ART17-2C-REPRESENTATIVE-PROVIDES-INFORMATION@1.0.0', { 'derived.authorisedRepresentativeDesignated': true, 'derived.representativeAuthorityRequestCount': 1 }, 'derived.representativeProvidesInformationStated'],
  ['PPWR-ART17-2E-REPRESENTATIVE-TERMINATES-MANDATE@1.0.0', { 'derived.authorisedRepresentativeDesignated': true, 'derived.manufacturerActsContraryStated': true }, 'derived.representativeTerminatesMandateStated'],
  ['PPWR-ART18-8-IMPORTER-REQUEST-ANSWERED-IN-TIME@1.0.0', { 'derived.importerAuthorityRequestCount': 1 }, 'derived.importerAuthorityRequestsAnsweredInTime'],
  ['PPWR-ART18-8-IMPORTER-RESPONSES-COMPLETE@1.0.0', { 'derived.importerAuthorityRequestCount': 1 }, 'derived.importerAuthorityResponsesComplete'],
  ['PPWR-ART17-2D-REPRESENTATIVE-REQUEST-ANSWERED-IN-TIME@1.0.0', { 'derived.representativeAuthorityRequestCount': 1 }, 'derived.representativeAuthorityRequestsAnsweredInTime'],
  ['PPWR-ART17-2D-REPRESENTATIVE-RESPONSES-COMPLETE@1.0.0', { 'derived.representativeAuthorityRequestCount': 1 }, 'derived.representativeAuthorityResponsesComplete'],
  ['PPWR-ART12-1-DEPOSIT-LABEL-PLACED@1.0.0', { 'derived.depositSystemArt501Stated': true, 'derived.exemptionArt12Applies': false }, 'derived.depositLabelPlacedStated'],
  ['PPWR-ART18-2-IMPORTER-WITHHOLDS-UNTIL-CONFORMITY@1.0.0', { 'derived.importerDesignated': true, 'derived.importerDoubtsConformityStated': true }, 'derived.importerWithheldUntilConformityStated'],
  ['PPWR-ART55-2-INFORMATION-UP-TO-DATE@1.0.0', { 'derived.eprEndUserInformationDutyCountryCount': 1 }, 'derived.endUserInformationUpToDateStated'],
  ['PPWR-ART58-4-ORDERED-MEASURE-IN-TIME@1.0.0', { 'derived.article58OrderedMeasureCount': 1 }, 'derived.article58OrderedMeasuresInTime'],
  ['PPWR-ART60-3-ORDERED-MEASURE-IN-TIME@1.0.0', { 'derived.article60OrderedMeasureCount': 1 }, 'derived.article60OrderedMeasuresInTime'],
];

test('single-fact rules: true is PASS, false is FAIL, no value is UNKNOWN, and a condition that does not hold is NOT_APPLICABLE', () => {
  for (const [key, when, input, options] of SIMPLE) {
    assert.equal(run(key, { ...when, [input]: true }), 'PASS', key);
    // A rule on a fact that the registers cannot yet prove false (Article 44(12), review R1 W2) never answers FAIL.
    if (!options?.neverFail) assert.equal(run(key, { ...when, [input]: false }), 'FAIL', key);
    assert.equal(run(key, { ...when }), 'UNKNOWN', `${key}: nothing recorded`);
    assert.equal(run(key, { ...when, [input]: null }), 'UNKNOWN', `${key}: null`);
    const conditions = byKey.get(key).applicability.inputConditions ?? [];
    for (const condition of conditions) {
      const off = { ...when, [input]: options?.neverFail ? null : false, [condition.input]: condition.operator === 'gt' ? 0 : (condition.value === true ? false : true) };
      assert.equal(run(key, off), 'NOT_APPLICABLE', `${key}: condition ${condition.id} not met`);
    }
  }
});

test('Article 5(5)(c): the proof is asked of the supplier only where total fluorine is above 50, and an unknown total is UNKNOWN', () => {
  const key = 'PPWR-K1-A5-5C-FLUORINE-PROOF-ON-REQUEST@1.0.0';
  assert.equal(run(key, { 'derived.fluorineProofRequestedStated': true, 'derived.totalFluorinePpm': 40, 'derived.fluorineProofProvidedStated': false }), 'NOT_APPLICABLE');
  assert.equal(run(key, { 'derived.fluorineProofRequestedStated': true, 'derived.totalFluorinePpm': 50, 'derived.fluorineProofProvidedStated': false }), 'NOT_APPLICABLE', '"exceeds 50": 50 does not');
  assert.equal(run(key, { 'derived.fluorineProofRequestedStated': true, 'derived.fluorineProofProvidedStated': false }), 'UNKNOWN', 'total fluorine not recorded');
  assert.equal(run(key, { 'derived.fluorineProofRequestedStated': false, 'derived.totalFluorinePpm': 80 }), 'NOT_APPLICABLE', 'no request');
});

test('Article 6(10): three rules, one check each, the period ends on 31 December of the fifth year after placing, nothing recorded is NOT_APPLICABLE', () => {
  const key = 'PPWR-ART6-10-INNOVATIVE-NOTIFICATION@1.0.0';
  const ok = { 'derived.innovativeNotificationCount': 1, 'derived.innovativeNotifiedBeforePlacing': true };
  assert.equal(run(key, ok), 'PASS');
  assert.equal(run(key, { ...ok, 'derived.innovativeNotifiedBeforePlacing': false }), 'FAIL');
  assert.equal(run(key, { ...ok, 'derived.innovativeNotifiedBeforePlacing': null }), 'UNKNOWN');
  assert.equal(run(key, { ...ok, 'derived.innovativeNotificationCount': 0 }), 'NOT_APPLICABLE');
  assert.equal(run(key, ok, '2029-12-31'), 'NOT_APPLICABLE', 'applies from 1 January 2030');
  // The timeline and the period are rules of their own: one does not hide the other (review R1b).
  const timeline = 'PPWR-ART6-10-INNOVATIVE-TIMELINE-INCLUDED@1.0.0';
  assert.equal(run(timeline, { 'derived.innovativeNotificationCount': 1, 'derived.innovativeTimelineIncluded': false }), 'FAIL', 'no timeline, nothing else recorded');
  const period = 'PPWR-ART6-10-INNOVATIVE-WITHIN-FIVE-YEARS@1.0.0';
  assert.equal(run(period, { 'derived.innovativeNotificationCount': 1, 'derived.innovativeWithinFiveYearPeriod': false }), 'FAIL', 'period over, nothing else recorded');
});

test('A-L5: importer and representative have the 10 days, the distributor has none and can never FAIL on a period', () => {
  const importer = 'PPWR-ART18-8-IMPORTER-REQUEST-ANSWERED-IN-TIME@1.0.0';
  const representative = 'PPWR-ART17-2D-REPRESENTATIVE-REQUEST-ANSWERED-IN-TIME@1.0.0';
  for (const [key, prefix] of [[importer, 'importer'], [representative, 'representative']]) {
    const base = { [`derived.${prefix}AuthorityRequestCount`]: 1 };
    assert.equal(run(key, { ...base, [`derived.${prefix}AuthorityRequestsAnsweredInTime`]: true }), 'PASS', key);
    assert.equal(run(key, { ...base, [`derived.${prefix}AuthorityRequestsAnsweredInTime`]: false }), 'FAIL', key);
    assert.equal(run(key, { ...base }), 'UNKNOWN', key);
    assert.equal(run(key, { [`derived.${prefix}AuthorityRequestCount`]: 0 }), 'NOT_APPLICABLE', key);
    // The completeness of the response is its own rule, so that a late answer is not hidden by an unrecorded completeness (review R1b).
    const complete = key.replace('REQUEST-ANSWERED-IN-TIME', 'RESPONSES-COMPLETE').replace('PPWR-ART17-2D-REPRESENTATIVE-RESPONSES-COMPLETE','PPWR-ART17-2D-REPRESENTATIVE-RESPONSES-COMPLETE');
    assert.equal(run(complete, { ...base, [`derived.${prefix}AuthorityResponsesComplete`]: false }), 'FAIL', complete);
    assert.equal(run(complete, { ...base }), 'UNKNOWN', complete);
  }
  const distributor = byKey.get('PPWR-ART19-6-DISTRIBUTOR-REQUEST-ANSWERED@1.0.0');
  assert.deepEqual(distributor.requiredInputs.filter((name) => /InTime/u.test(name)), [], 'no period input for the distributor');
  assert.match(distributor.sourceReference, /NOT transferred to the distributor/u);
  assert.equal(run('PPWR-ART19-6-DISTRIBUTOR-REQUEST-ANSWERED@1.0.0', { 'derived.distributorAuthorityRequestCount': 1, 'derived.distributorAuthorityResponsesComplete': true }), 'PASS');
  assert.equal(run('PPWR-ART19-6-DISTRIBUTOR-REQUEST-ANSWERED@1.0.0', { 'derived.distributorAuthorityRequestCount': 1, 'derived.distributorAuthorityResponsesComplete': null }), 'UNKNOWN', 'no answer yet is not a failure');
  assert.equal(run('PPWR-ART19-6-DISTRIBUTOR-REQUEST-ANSWERED@1.0.0', { 'derived.distributorAuthorityRequestCount': 1, 'derived.distributorAuthorityResponsesComplete': false }), 'FAIL', 'only a recorded incomplete answer fails');
});

test('the metals rule explanation will name the Article 70(3) derogations (see rule-explanations)', () => {
  assert.match(byKey.get('PPWR-K1-A5-4-HEAVY-METALS@3.0.0').sourceReference, /2001\/171\/EC/u);
});

// Review R1 aggregate: a rule never answers PASS or FAIL on data that is missing. Two probes for EVERY version of the package:
// (1) no data at all; (2) data that satisfies every condition and every check, with exactly one required input removed.
const satisfying = (operator, value) => {
  if (operator === 'eq') return value;
  if (operator === 'neq') return typeof value === 'number' ? value + 1 : `not-${value}`;
  if (operator === 'gt') return value + 1;
  if (operator === 'gte' || operator === 'lte') return value;
  if (operator === 'lt') return value - 1;
  if (operator === 'includes') return Array.isArray(value) ? value : [value];
  throw new Error(`operator ${operator}`);
};
const probe = (rule, input, at) => evaluateRuleForPackaging({
  assessmentId: 'agg', rule: engine(rule), input: { packagingType: 'sales', country: 'PL', ...input }, at: new Date(`${at}T12:00:00.000Z`),
  evidence: rule.requiredEvidence.map((type, i) => ({ id: `e${i}`, type, status: 'accepted', scanStatus: 'clean', expired: false })),
}).outcome;

test('review R1: for every version of the package, no data and any one missing required input never give PASS or FAIL', () => {
  let probes = 0;
  for (const rule of pack.rules) {
    for (const at of ['2026-12-22', '2030-06-01']) {
      assert.ok(!['PASS', 'FAIL'].includes(probe(rule, {}, at)), `${rule.ruleId}@${rule.version} on empty data at ${at}`);
      probes += 1;
    }
    const full = {};
    for (const condition of rule.applicability.inputConditions ?? []) full[condition.input] = satisfying(condition.operator, condition.value);
    for (const check of rule.checks) full[check.input] = satisfying(check.operator, check.value);
    for (const name of rule.requiredInputs) if (!(name in full)) full[name] = 1;
    for (const name of rule.requiredInputs) {
      const { [name]: removed, ...rest } = full;
      void removed;
      const outcome = probe(rule, rest, '2030-06-01');
      assert.ok(!['PASS', 'FAIL'].includes(outcome), `${rule.ruleId}@${rule.version} without ${name}: ${outcome}`);
      probes += 1;
    }
  }
  assert.ok(probes > 300, `probes: ${probes}`);
});

test('review R1b N3: the deposit label rule reads the system of Article 50(1), leaves out the Article 12(11) packaging and does not judge before 1 January 2029', () => {
  const key = 'PPWR-ART12-1-DEPOSIT-LABEL-PLACED@1.0.0';
  const on = { 'derived.depositSystemArt501Stated': true, 'derived.exemptionArt12Applies': false };
  assert.equal(run(key, { ...on, 'derived.depositLabelPlacedStated': false }, '2029-01-01'), 'FAIL');
  assert.equal(run(key, { ...on, 'derived.depositLabelPlacedStated': true }, '2029-01-01'), 'PASS');
  assert.equal(run(key, { ...on }, '2029-01-01'), 'UNKNOWN');
  assert.equal(run(key, { ...on, 'derived.depositLabelPlacedStated': false }, '2028-12-31'), 'NOT_APPLICABLE', 'no FAIL before the date of Article 50(1)');
  assert.equal(run(key, { ...on, 'derived.exemptionArt12Applies': true, 'derived.depositLabelPlacedStated': false }, '2029-06-01'), 'NOT_APPLICABLE', 'Article 12(11)');
  assert.equal(run(key, { ...on, 'derived.depositSystemArt501Stated': false, 'derived.depositLabelPlacedStated': false }, '2029-06-01'), 'NOT_APPLICABLE');
  assert.match(byKey.get('PPWR-ART12-8-MARKS-NOT-MISLEADING@1.0.0').sourceReference, /compared by no rule/u);
});

test('review R1b N4: points (b), (c) and (e) of Article 17(2) are judged only after their event is recorded; point (a) does not depend on them', () => {
  const rep = { 'derived.authorisedRepresentativeDesignated': true };
  const a = 'PPWR-ART17-2-REPRESENTATIVE-TASKS-PERFORMED@1.0.0';
  assert.equal(run(a, { ...rep, 'derived.representativeKeepsDocumentationStated': false }), 'FAIL', '(a) false, (b), (c), (e) not recorded: FAIL, not UNKNOWN');
  for (const [key, event, input] of [
    ['PPWR-ART17-2B-REPRESENTATIVE-COOPERATES@1.0.0', { 'derived.representativeAuthorityRequestCount': 1 }, 'derived.representativeCooperatesStated'],
    ['PPWR-ART17-2C-REPRESENTATIVE-PROVIDES-INFORMATION@1.0.0', { 'derived.representativeAuthorityRequestCount': 1 }, 'derived.representativeProvidesInformationStated'],
    ['PPWR-ART17-2E-REPRESENTATIVE-TERMINATES-MANDATE@1.0.0', { 'derived.manufacturerActsContraryStated': true }, 'derived.representativeTerminatesMandateStated'],
  ]) {
    assert.equal(run(key, { ...rep, ...event, [input]: false }), 'FAIL', key);
    assert.equal(run(key, { ...rep, ...event, [input]: true }), 'PASS', key);
    assert.equal(run(key, { ...rep, ...event }), 'UNKNOWN', key);
    const none = Object.fromEntries(Object.entries(event).map(([name, value]) => [name, value === true ? false : 0]));
    assert.equal(run(key, { ...rep, ...none, [input]: false }), 'NOT_APPLICABLE', `${key}: no recorded event, no duty`);
  }
});

test('review R1b N2: a late or missing measure does not hide an authority that was not informed (18(6), 19(5))', () => {
  const inform = 'PPWR-ART18-6-IMPORTER-AUTHORITIES-INFORMED@1.0.0';
  assert.equal(run(inform, { 'derived.importerCorrectiveMeasureCount': 1, 'derived.importerCorrectiveMeasureAuthoritiesInformed': false }), 'FAIL', 'measure not recorded, notification not made');
  const distributor = 'PPWR-ART19-5-DISTRIBUTOR-AUTHORITIES-INFORMED@1.0.0';
  assert.equal(run(distributor, { 'derived.distributorCorrectiveMeasureCount': 1, 'derived.distributorCorrectiveMeasureAuthoritiesInformed': false }), 'FAIL');
});
