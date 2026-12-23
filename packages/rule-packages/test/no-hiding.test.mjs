// A missing input must not hide a recorded violation (review R1b, N1, N2, N4).
//
// The engine answers UNKNOWN when ANY required input is missing, before it compares the checks (`packages/assessment/src/index.mjs`). A rule
// that lists two checks, or an input that no check reads, therefore turns "violation recorded, something else not recorded" into UNKNOWN. The
// engine is not changed; the rules are: one check per rule, and every required input is read by the condition or the check of that rule.
//
// The property, for every check of every rule version NEWER than the 1.2.0 release: the input of that check violates it, the inputs of the
// conditions satisfy them, every other input is absent, and the outcome is FAIL. A required evidence file is supplied (a missing file is UNKNOWN
// by design: an absent file proves nothing, and evidence is not an input). The rule versions released with 1.2.0 stay unchanged; those that
// have the problem are listed separately and each one has a newer version that does not.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';
import { validateRulePackage } from '../src/index.mjs';
import {
  computeEprAuthorisationChanges, computeEprAuthorisationInputs, computeImporterRetention, computeRecipientCompleteness, computeSupplierDeemedManufacturer,
} from '../../packaging-master/src/obligation-records.mjs';
import {
  computeClaimsDocumentation, computeMinimisationDocumentation, computeReuseConditionsDocumentation, REUSE_CONDITION_KINDS,
} from '../../packaging-master/src/documentation-sections.mjs';
import { computeAuthorityRequests, computeChainOfCustody, computeCorrectiveMeasures } from '../../packaging-master/src/index.mjs';

const document = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url)), 'utf8'));
const pack = validateRulePackage(document);
// The 35 rule versions of the 1.2.0 release (package 2026.12.6), `git show 4a8baa9:docs/examples/ppwr-k1-rule-package.json`.
const RELEASED_RULES = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/rules-1.2.0.json', import.meta.url)), 'utf8'));
const RELEASED_120 = new Set(RELEASED_RULES.map((rule) => `${rule.ruleId}@${rule.version}`));

const engine = (rule) => ({
  id: rule.ruleId, version: rule.version, sourceReference: rule.sourceReference, publicationDate: rule.publicationDate, effectiveFrom: rule.effectiveFrom,
  effectiveTo: rule.effectiveTo, status: rule.lifecycleStatus, reviewerStatus: rule.reviewerStatus, requiredInputs: rule.requiredInputs,
  requiredEvidence: rule.requiredEvidence, applicability: rule.applicability, checks: rule.checks,
});
const holds = (actual, operator, expected) => ({ eq: actual === expected, gt: actual > expected, gte: actual >= expected, lt: actual < expected, lte: actual <= expected })[operator];
const satisfying = (operator, value) => ({ eq: value, gt: value + 1, gte: value, lt: value - 1, lte: value })[operator];
const violating = (operator, value) => {
  for (const candidate of [true, false, 0, 1, value + 1, value - 1, 'x']) if (candidate !== undefined && !holds(candidate, operator, value)) return candidate;
  throw new Error(`no violating value for ${operator} ${value}`);
};

// Outcomes of every check of a rule when only that check's input is wrong and every input that belongs to other checks is absent.
// The day is 2031-01-01, or the day after the rule starts when that is later (the 2040 rules of Article 7(2)).
const dayOf = (rule) => (rule.effectiveFrom >= '2031-01-01' ? new Date(Date.parse(`${rule.effectiveFrom}T12:00:00.000Z`) + 86400000) : new Date('2031-01-01T12:00:00.000Z'));
function hidingOf(rule) {
  const hidden = [];
  for (const check of rule.checks) {
    const input = { packagingType: rule.applicability.packagingTypes?.[0] ?? 'sales', country: rule.applicability.countries?.[0] ?? 'PL' };
    for (const condition of rule.applicability.inputConditions ?? []) input[condition.input] = satisfying(condition.operator, condition.value);
    input[check.input] = violating(check.operator, check.value);
    const outcome = evaluateRuleForPackaging({
      assessmentId: 'no-hiding', rule: engine(rule), input, at: dayOf(rule),
      evidence: rule.requiredEvidence.map((type, i) => ({ id: `e${i}`, type, status: 'accepted', scanStatus: 'clean', expired: false })),
    }).outcome;
    if (outcome !== 'FAIL') hidden.push(`${rule.ruleId}@${rule.version} check ${check.id}: ${outcome}`);
  }
  return hidden;
}

test('baseline: the 35 rule versions of 1.2.0 are in the package byte-for-byte (the fixture is git show 4a8baa9:docs/examples/ppwr-k1-rule-package.json)', () => {
  assert.equal(RELEASED_120.size, 35);
  for (const released of RELEASED_RULES) {
    const current = document.rules.find((rule) => rule.ruleId === released.ruleId && rule.version === released.version);
    assert.ok(current, `${released.ruleId}@${released.version} is in the package`);
    assert.deepEqual(current, released, `${released.ruleId}@${released.version} is unchanged`);
  }
});

test('no rule newer than 1.2.0 lets a missing input hide a recorded violation (every check x every other input absent)', () => {
  const newer = pack.rules.filter((rule) => !RELEASED_120.has(`${rule.ruleId}@${rule.version}`));
  assert.ok(newer.length >= 40, `the rules newer than 1.2.0 are covered (${newer.length})`);
  const hidden = newer.flatMap(hidingOf);
  assert.deepEqual(hidden, []);
});

test('the property has teeth: a rule with a second input that no check reads, or a second check, is caught', () => {
  const sample = pack.rules.find((rule) => rule.ruleId === 'PPWR-ART12-8-MARKS-NOT-MISLEADING');
  assert.deepEqual(hidingOf(sample), [], 'control: a one-check rule passes');
  const twoChecks = { ...sample, requiredInputs: [...sample.requiredInputs, 'derived.other'], checks: [...sample.checks, { id: 'other', input: 'derived.other', operator: 'eq', value: true, explanationKey: 'x' }] };
  assert.equal(hidingOf(twoChecks).length, 2, 'a second check hides the first and is hidden by it');
  const extra = { ...sample, requiredInputs: [...sample.requiredInputs, 'derived.unread'] };
  assert.equal(hidingOf(extra).length, 1, 'an input that no check reads hides the violation');
});

// The 1.2.0 versions in which a missing input hides a recorded violation. They are NOT changed (stored assessments name them); each one is
// replaced by a later version of the same rule that passes the property above.
const EXPECTED_HIDING_IN_120 = [
  'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME@1.0.0', 'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE@1.0.0', 'PPWR-ART21-DEEMED-PRODUCER@1.1.0',
  'PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED@1.0.0', 'PPWR-ART25-PROHIBITED-FORMATS@1.0.0', 'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM@1.0.0',
  'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM@2.0.0', 'PPWR-K1-A14-CLAIM-SCOPE-STATED@1.0.0', 'PPWR-K1-A14-CLAIM-SCOPE-STATED@2.0.0',
  'PPWR-K1-A5-4-HEAVY-METALS@2.0.0', 'PPWR-K1-A5-5A-PFAS-SINGLE@1.0.0', 'PPWR-K1-A5-5B-PFAS-SUM@1.0.0', 'PPWR-K1-A5-5C-PFAS-TOTAL@1.0.0',
];

test('the rule versions released with 1.2.0 that have the problem are named, and each is replaced by a later version that does not have it', () => {
  const released = pack.rules.filter((rule) => RELEASED_120.has(`${rule.ruleId}@${rule.version}`));
  const problem = [...new Set(released.flatMap(hidingOf).map((line) => line.replace(/ check .*/u, '')))].sort();
  assert.deepEqual(problem, EXPECTED_HIDING_IN_120, 'the list of 1.2.0 versions with a hiding input is the one in the report');
  for (const key of problem) {
    const [ruleId, version] = key.split('@');
    const later = pack.rules.filter((rule) => rule.ruleId === ruleId && rule.version.localeCompare(version, undefined, { numeric: true }) > 0);
    assert.ok(later.length > 0, `${key} has a later version`);
    const newest = later.at(-1);
    assert.deepEqual(hidingOf(newest), [], `${key} is replaced by ${newest.ruleId}@${newest.version}, which does not hide`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// Review R1c: an extra applicability condition is the other way to hide a violation. A condition whose input is missing makes the engine answer
// UNKNOWN before any check is read, so it silences a recorded violation exactly as a second required input does, and the property above does not see
// it (it sets every condition input to a satisfying value). The conditions of every rule newer than 1.2.0 are therefore pinned: adding one
// is a conscious change of this file, with the reason in the review, not a side effect.
const PINNED_CONDITIONS = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/applicability-conditions.json', import.meta.url)), 'utf8'));
const conditionsOf = (rules) => Object.fromEntries(rules
  .filter((rule) => !RELEASED_120.has(`${rule.ruleId}@${rule.version}`))
  .sort((a, b) => `${a.ruleId}@${a.version}`.localeCompare(`${b.ruleId}@${b.version}`))
  .map((rule) => [`${rule.ruleId}@${rule.version}`, (rule.applicability.inputConditions ?? []).map((condition) => condition.input).sort()]));

test('the applicability conditions of every rule newer than 1.2.0 are the pinned ones (an extra condition with a missing input would hide a violation)', () => {
  assert.deepEqual(conditionsOf(pack.rules), PINNED_CONDITIONS);
});

test('the pin has teeth: the reviewer\'s mutation, an extra condition on an input that is missing, changes the pinned set', () => {
  const sample = pack.rules.find((rule) => rule.ruleId === 'PPWR-ART12-8-MARKS-NOT-MISLEADING');
  const mutated = pack.rules.map((rule) => (rule === sample ? { ...rule, applicability: { ...rule.applicability, inputConditions: [...(rule.applicability.inputConditions ?? []), { id: 'extra', input: 'derived.missingEverywhere', operator: 'eq', value: true }] } } : rule));
  assert.notDeepEqual(conditionsOf(mutated), PINNED_CONDITIONS);
  // The mutated rule also shows what the engine does: UNKNOWN with the violation recorded, which hidingOf alone reports as a pass of the rule.
  const input = { packagingType: 'sales', country: 'PL', 'derived.exemptionArt12Applies': false, 'derived.marksNotMisleadingStated': false };
  const run = (rule) => evaluateRuleForPackaging({ assessmentId: 'x', rule: engine(rule), input, at: new Date('2031-01-01T12:00:00.000Z'), evidence: [] }).outcome;
  assert.equal(run(sample), 'FAIL', 'control: the original fails on the recorded violation');
  assert.equal(run(mutated.find((rule) => rule.ruleId === sample.ruleId && rule.version === sample.version)), 'UNKNOWN', 'the extra condition hides it');
});

// The computation of the aggregate inputs (many countries, operators, records, claims). Per aggregate: a violation beside an element that has no
// record is still the violation, and a satisfied element beside an element that has no record is never the satisfied answer. This is the same
// rule at the level of the calculation: a missing element must not hide a violation, and must not turn into PASS.
test('aggregate inputs: a violation beside a gap stays a violation, a pass beside a gap is not a pass', () => {
  const AT = new Date('2030-06-01T12:00:00Z');
  const cases = [
    ['22(1)(b) recipients complete', (rows) => computeRecipientCompleteness({ transfers: [{ fromOperatorId: 'A' }, { fromOperatorId: 'B' }], statements: rows }).complete,
      [{ id: '1', operatorId: 'A', recipientsComplete: false }], [{ id: '1', operatorId: 'A', recipientsComplete: true }]],
    ['22(1)(b) recipients complete, the denying operator holds no transfer', (rows) => computeRecipientCompleteness({ transfers: [{ fromOperatorId: 'B' }, { fromOperatorId: 'C' }], statements: rows }).complete,
      [{ id: '1', operatorId: 'X', recipientsComplete: false }], [{ id: '1', operatorId: 'B', recipientsComplete: true }]],
    ['18(7) importer retention', (rows) => computeImporterRetention({ importerIds: ['A', 'B'], records: rows }).observed,
      [{ id: '1', importerOperatorId: 'A', declarationCopyHeld: false, documentationAccessEnsured: true }], [{ id: '1', importerOperatorId: 'A', declarationCopyHeld: true, documentationAccessEnsured: true }]],
    ['47(1) authorisation, second country undetermined', (authorisations) => computeEprAuthorisationInputs({ pairs: [['P', 'PL'], ['Q', 'DE']], statusOf: (p) => (p === 'P' ? { fulfilmentMode: 'individual' } : null), authorisations, at: AT }).notAppliedCount,
      [{ id: '1', operatorId: 'P', countryCode: 'PL', authorisationStatus: 'not_applied' }], [{ id: '1', operatorId: 'P', countryCode: 'PL', authorisationStatus: 'applied' }]],
    ['47(1) authorisation, second country without a producer', (authorisations) => computeEprAuthorisationInputs({ pairs: [['P', 'PL']], statusOf: () => ({ fulfilmentMode: 'individual' }), authorisations, undetermined: true, at: AT }).notAppliedCount,
      [{ id: '1', operatorId: 'P', countryCode: 'PL', authorisationStatus: 'not_applied' }], [{ id: '1', operatorId: 'P', countryCode: 'PL', authorisationStatus: 'applied' }]],
    ['47(4) changes notified, one change pending', (changes) => computeEprAuthorisationChanges({ changes: [...changes, { id: 'p', operatorId: 'P', countryCode: 'PL', changedOn: '2030-05-01', notificationState: 'pending' }], marketCountries: ['PL'], at: AT }).notified,
      [{ id: 'f', operatorId: 'P', countryCode: 'PL', changedOn: '2030-05-02', notificationState: 'not_made' }], [{ id: 'n', operatorId: 'P', countryCode: 'PL', changedOn: '2030-05-02', notificationState: 'notified', notifiedOn: '2030-05-03' }]],
    ['15(10) authority requests complete, a second request still open', (responses) => computeAuthorityRequests({
      requests: [{ id: 'r1', receivedOn: '2030-01-01', responsePeriodDays: 10 }, { id: 'r2', receivedOn: '2030-06-01', responsePeriodDays: 10 }], responses, at: AT }).complete,
      [], [{ id: 'a', requestId: 'r1', respondedOn: '2030-01-05', completeness: 'complete' }]], // no response to the overdue r1 is the violation
    ['18(6) authorities informed, a second measure with no notice', (notifications) => computeCorrectiveMeasures({
      measures: [{ id: 'm1', measureTakenOn: '2030-01-01' }, { id: 'm2', measureTakenOn: '2030-01-02' }], notifications, markets: ['DE'] }).informed,
      [{ id: 'n1', measureId: 'm1', authorityMemberState: 'DE', informedOfNonCompliance: true, informedOfMeasures: false }], [{ id: 'n1', measureId: 'm1', authorityMemberState: 'DE', informedOfNonCompliance: true, informedOfMeasures: true }]],
    ['14 claims documentation (a gap is never false)', (claims) => computeClaimsDocumentation({ claims, acceptedEvidenceIds: [] }).complete,
      [{ id: 'c', scope: 'packaging_unit', minimumRequirementReference: 'x', criterionOrMethodReference: 'y', evidenceId: 'gone' }], [{ id: 'c', scope: 'packaging_unit', minimumRequirementReference: 'x', criterionOrMethodReference: 'y', evidenceId: 'ok' }]],
  ];
  const problems = [];
  for (const [name, run, violating, satisfied] of cases) {
    const withViolation = run(violating);
    const withSatisfied = run(satisfied);
    if (name.startsWith('14 claims')) { if (withViolation === false || withSatisfied === true) problems.push(`${name}: ${withViolation} / ${withSatisfied}`); continue; }
    if (name.startsWith('47(1)')) { if (!(withViolation >= 1) || withSatisfied === 0) problems.push(`${name}: ${withViolation} / ${withSatisfied}`); continue; }
    if (withViolation !== false) problems.push(`${name}: a violation beside a gap gave ${withViolation}`);
    if (withSatisfied === true) problems.push(`${name}: a pass beside a gap gave true`);
  }
  assert.deepEqual(problems, []);
  // 15(12) and the documentation sections: no record of the manufacturer or of the file is a gap, never a finding.
  const arrangement = { id: 'a', brandOwnerOperatorId: 'B', supplierOperatorId: 'S' };
  const micro = [{ id: 'm', operatorId: 'B', isMicroEnterprise: true, validFrom: '2030-01-01', validTo: '2030-12-31' }];
  assert.equal(computeSupplierDeemedManufacturer({ arrangements: [arrangement], microStatements: micro, operatorCountries: new Map([['S', 'DE']]), manufacturerIds: [], at: AT }).assigned, null);
  const noFile = REUSE_CONDITION_KINDS.map((conditionKind) => ({ id: conditionKind, conditionKind, conditionMet: true, statedOn: '2030-01-01', evidenceId: null }));
  assert.equal(computeReuseConditionsDocumentation({ reusable: true, conditions: noFile, at: AT }).complete, null);
  assert.equal(computeMinimisationDocumentation({ assessment: { assessedOn: '2030-01-01', assessmentMethodDescription: null }, criteria: [], at: AT }).complete, null);
  assert.equal(computeChainOfCustody({ transfers: [{ toOperatorId: 'X', transferredOn: '2030-01-01', fromOperatorId: 'M' }], operators: [{ role: 'distributor', operatorId: 'D' }], at: AT }).recorded, null);
});

// The pin above names the inputs of the conditions, not their operator or value. A condition turned round (the trade-fair showing of Article 4(4)
// required as false instead of true) keeps its input and so passes the pin, yet it changes which packagings the rule judges; the same holds for
// the operator and the value of a check. Both are pinned here, for every rule newer than 1.2.0, as "input operator value".
const PINNED_VALUES = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/condition-and-check-values.json', import.meta.url)), 'utf8'));
const shape = (item) => `${item.input} ${item.operator} ${JSON.stringify(item.value)}`;
const valuesOf = (rules) => Object.fromEntries(rules
  .filter((rule) => !RELEASED_120.has(`${rule.ruleId}@${rule.version}`))
  .sort((a, b) => `${a.ruleId}@${a.version}`.localeCompare(`${b.ruleId}@${b.version}`))
  .map((rule) => [`${rule.ruleId}@${rule.version}`, { conditions: (rule.applicability.inputConditions ?? []).map(shape).sort(), checks: rule.checks.map(shape) }]));

test('the conditions and the checks of every rule newer than 1.2.0 are pinned with their operators and values', () => {
  assert.deepEqual(valuesOf(pack.rules), PINNED_VALUES);
});

test('the value pin has teeth: turning a condition round, changing its operator, or changing the value or the operator of a check changes the pinned set', () => {
  const target = pack.rules.find((rule) => rule.ruleId === 'PPWR-ART4-4-TRADE-FAIR-SHOWING');
  assert.deepEqual(target.applicability.inputConditions.map(shape), ['derived.shownAtTradeFairStated eq true'], 'the rule the reviewer turned round');
  const mutate = (change) => pack.rules.map((rule) => (rule === target ? change(rule) : rule));
  const condition = (patch) => (rule) => ({ ...rule, applicability: { ...rule.applicability, inputConditions: rule.applicability.inputConditions.map((item) => ({ ...item, ...patch })) } });
  const check = (patch) => (rule) => ({ ...rule, checks: rule.checks.map((item) => ({ ...item, ...patch })) });
  assert.notDeepEqual(valuesOf(mutate(condition({ value: false }))), PINNED_VALUES, 'condition true -> false');
  assert.notDeepEqual(valuesOf(mutate(condition({ operator: 'gt' }))), PINNED_VALUES, 'condition operator');
  assert.notDeepEqual(valuesOf(mutate(check({ value: false }))), PINNED_VALUES, 'check value');
  assert.notDeepEqual(valuesOf(mutate(check({ operator: 'gte' }))), PINNED_VALUES, 'check operator');
  assert.deepEqual(valuesOf(mutate((rule) => rule)), PINNED_VALUES, 'control: no change, no difference');
  // The same turn-round on the rule of Article 4(4) still passes the older pin that names inputs only, which is why it is not enough alone.
  assert.deepEqual(conditionsOf(mutate(condition({ value: false }))), PINNED_CONDITIONS);
});
