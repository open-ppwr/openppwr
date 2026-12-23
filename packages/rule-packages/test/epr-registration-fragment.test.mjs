// The registration rules of Article 44 (`docs/examples/fragments/ppwr-epr-registration.json`): they form a valid rule package together with the
// K1 package, every passage in double quotation marks is a passage of the Regulation, and every rule answers the way the specification asks:
// a violation recorded stays a FAIL when other inputs are absent, an absent condition is UNKNOWN, a country without a register is not a failure.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateRulePackage } from '../src/index.mjs';
import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';
import { computeRegistrationInputs } from '../../packaging-master/src/epr-registration.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fragment = JSON.parse(readFileSync(`${root}docs/examples/fragments/ppwr-epr-registration.json`, 'utf8'));
const base = JSON.parse(readFileSync(`${root}docs/examples/ppwr-k1-rule-package.json`, 'utf8'));
const merged = { ...base, rules: [...base.rules, ...fragment.rules.filter((rule) => !base.rules.some((known) => known.ruleId === rule.ruleId && known.version === rule.version))] };

const engine = (rule) => ({
  id: rule.ruleId, version: rule.version, sourceReference: rule.sourceReference, publicationDate: rule.publicationDate, effectiveFrom: rule.effectiveFrom,
  effectiveTo: rule.effectiveTo, status: rule.lifecycleStatus, reviewerStatus: rule.reviewerStatus, requiredInputs: rule.requiredInputs,
  requiredEvidence: rule.requiredEvidence, applicability: rule.applicability, checks: rule.checks,
});
const DOUBLE = /[\u201c\u201d\u201e\u201f"]/gu;
const normalisePassage = (text) => text.replace(/[\u00a0\u2009\u202f]/gu, ' ').replace(/[\u2018\u2019]/gu, "'").replace(DOUBLE, '"').replace(/\s+/gu, ' ').trim().toLowerCase();
// The passages in double quotation marks, split at the author's insertions in square brackets (the same reading as quotes.test.mjs).
const quotedPassages = (text) => [...text.replace(DOUBLE, '"').matchAll(/"([^"]+)"/gu)].flatMap((match) => match[1].split(/\[[^\]]*\]/u))
  .map((part) => normalisePassage(part).replace(/^[\s,;:.)]+|[\s,;:.(]+$/gu, '')).filter((passage) => passage.length >= 12);
const AT = new Date('2027-09-01T12:00:00.000Z');
const outcome = (rule, input) => evaluateRuleForPackaging({ assessmentId: 'fragment', rule: engine(rule), input: { packagingType: 'sales', country: 'PL', ...input }, evidence: [], at: AT }).outcome;

test('the fragment is valid together with the K1 package; every rule has one check and reads only its condition and its check', () => {
  validateRulePackage(merged);
  assert.equal(fragment.rules.length, 5);
  for (const rule of fragment.rules) {
    assert.equal(rule.checks.length, 1, rule.ruleId);
    assert.equal(rule.applicability.inputConditions.length, 1, rule.ruleId);
    assert.deepEqual([...rule.requiredInputs].sort(), [rule.applicability.inputConditions[0].input, rule.checks[0].input].sort(), rule.ruleId);
    assert.equal(rule.lifecycleStatus, 'draft');
    assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review');
    assert.ok(rule.sourceReference.includes('REQUIRES HUMAN DE REGULATORY REVIEW'));
  }
});

const sourcePath = process.env.OPENPPWR_REGULATION_TEXT || join(root, '_robocze', 'ppwr-2025-40-en.txt');
test('every quoted passage of the fragment is in the Regulation text (when the text is present)', { skip: !existsSync(sourcePath) && 'the regulation text is not available' }, () => {
  const normalise = (text) => text.replace(/[\u00a0\u2009\u202f]/gu, ' ').replace(/[\u2018\u2019]/gu, "'").replace(/\s+/gu, ' ').trim().toLowerCase();
  const text = normalise(readFileSync(sourcePath, 'utf8'));
  let checked = 0;
  for (const rule of fragment.rules) for (const passage of quotedPassages(rule.sourceReference)) { checked += 1; assert.ok(text.includes(passage), `${rule.ruleId}: not in the text: ${passage}`); }
  assert.ok(checked >= 8);
});

const run = (overrides) => computeRegistrationInputs({
  markets: [{ countryCode: 'PL', marketRole: 'first_market', firstMadeAvailableOn: '2027-02-01', withdrawnOn: null }],
  references: [{ countryCode: 'PL', producerOperatorId: 'o1' }],
  statuses: [{ operatorId: 'o1', countryCode: 'PL', registrationState: 'applied', fulfilmentMode: 'individual' }],
  registerFacts: [{ countryCode: 'PL', established: true, operationalFrom: '2027-01-01' }], at: AT, ...overrides,
}).inputs;
const ruleOf = (id) => fragment.rules.find((rule) => rule.ruleId === id);

test('PASS, FAIL, UNKNOWN and NOT_APPLICABLE per rule, from the inputs the pure functions compute', () => {
  const r2 = ruleOf('PPWR-EPR-A44-2-APPLICATION-FILED');
  assert.equal(outcome(r2, run()), 'PASS');
  assert.equal(outcome(r2, run({ statuses: [{ operatorId: 'o1', countryCode: 'PL', registrationState: 'not_registered' }] })), 'FAIL');
  assert.equal(outcome(r2, run({ statuses: [] })), 'UNKNOWN', 'no state recorded');
  assert.equal(outcome(r2, run({ registerFacts: [] })), 'UNKNOWN', 'no register fact');
  assert.equal(outcome(r2, run({ registerFacts: [{ countryCode: 'PL', established: false, operationalFrom: null }], statuses: [{ operatorId: 'o1', countryCode: 'PL', registrationState: 'not_registered' }] })), 'NOT_APPLICABLE', 'no register works there');
  const r4 = ruleOf('PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY');
  assert.equal(outcome(r4, run()), 'FAIL', 'an application is not a registration');
  assert.equal(outcome(r4, run({ statuses: [{ operatorId: 'o1', countryCode: 'PL', registrationState: 'registered', registeredOn: '2027-01-20', fulfilmentMode: 'individual' }] })), 'PASS');
  assert.equal(outcome(r4, run({ statuses: [] })), 'UNKNOWN');
});

test('each country on its own: a recorded violation stays FAIL next to an undetermined country; a good country next to one is not PASS', () => {
  const two = {
    markets: ['PL', 'DE'].map((countryCode) => ({ countryCode, marketRole: 'first_market', firstMadeAvailableOn: '2027-02-01', withdrawnOn: null })),
    references: ['PL', 'DE'].map((countryCode) => ({ countryCode, producerOperatorId: 'o1' })),
  };
  const r2 = ruleOf('PPWR-EPR-A44-2-APPLICATION-FILED');
  assert.equal(outcome(r2, run({ ...two, statuses: [{ operatorId: 'o1', countryCode: 'PL', registrationState: 'not_registered' }] })), 'FAIL');
  assert.equal(outcome(r2, run({ ...two, statuses: [{ operatorId: 'o1', countryCode: 'PL', registrationState: 'applied' }] })), 'UNKNOWN');
});

test('44(7) and 44(12): late or missing reports and unnotified changes', () => {
  const years = { markets: [{ countryCode: 'PL', marketRole: 'first_market', firstMadeAvailableOn: '2024-01-01', withdrawnOn: null }], registerFacts: [{ countryCode: 'PL', established: true, operationalFrom: '2025-01-01' }],
    statuses: [{ operatorId: 'o1', countryCode: 'PL', registrationState: 'registered', registeredOn: '2025-01-01', fulfilmentMode: 'individual' }] };
  const r7 = ruleOf('PPWR-EPR-A44-7-ANNUAL-REPORT-SUBMITTED');
  const row = (reportingYear, submissionState, submittedOn) => ({ operatorId: 'o1', countryCode: 'PL', reportingYear, reportKind: 'annex_ix_part_b_point_1', submissionState, submittedOn });
  assert.equal(outcome(r7, run({ ...years, reports: [row(2025, 'submitted', '2026-06-01'), row(2026, 'submitted', '2027-05-01')] })), 'PASS');
  assert.equal(outcome(r7, run({ ...years, reports: [row(2025, 'submitted', '2026-06-02')] })), 'FAIL', 'late stands although 2026 has no row');
  assert.equal(outcome(r7, run({ ...years, reports: [row(2025, 'submitted', '2026-06-01')] })), 'UNKNOWN');
  assert.equal(outcome(r7, run({ reports: [] })), 'NOT_APPLICABLE', 'no full year of registration');
  const r12 = ruleOf('PPWR-EPR-A44-12-REGISTRATION-CHANGES-NOTIFIED');
  const registered = { ...years, statuses: years.statuses };
  assert.equal(outcome(r12, run({ ...registered, changes: [{ operatorId: 'o1', countryCode: 'PL', changedOn: '2027-05-01', notifiedOn: '2027-05-02' }] })), 'PASS');
  assert.equal(outcome(r12, run({ ...registered, changes: [{ operatorId: 'o1', countryCode: 'PL', changedOn: '2027-05-01', notifiedOn: null }] })), 'UNKNOWN', 'never a failure');
  assert.equal(outcome(r12, run({ ...registered, changes: [] })), 'NOT_APPLICABLE');
});

test('no hiding: the input of the check violates it, the condition holds, every other input is absent - FAIL (or UNKNOWN for the two rules that never fail)', () => {
  for (const rule of fragment.rules) {
    const condition = rule.applicability.inputConditions[0];
    const check = rule.checks[0];
    const inputs = { [condition.input]: 1, [check.input]: check.value === true ? false : check.value + 1 };
    assert.equal(outcome(rule, inputs), 'FAIL', rule.ruleId);
    assert.equal(outcome(rule, { [check.input]: check.value === true ? false : check.value + 1 }), 'UNKNOWN', `${rule.ruleId}: condition absent cannot be answered`);
    assert.equal(outcome(rule, { [condition.input]: 1 }), 'UNKNOWN', `${rule.ruleId}: check input absent`);
  }
});
