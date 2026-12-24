// Inputs of the rules about a producer (subject kinds operator, operator_market, operator_market_year), on records in memory.
//
// Each property has a control that can fail:
//   * fifty packagings of one producer in one Member State are ONE subject, and a missing registration is one subject with a count, not fifty;
//   * a violation recorded on one packaging is not hidden by a packaging of the same producer that is unknown, and a country in order does not make
//     another country fine;
//   * a packaging with no producer linked belongs to no subject and is named by `findUnassignedPackagings`;
//   * the annual report: due, on time, recorded late, not recorded, not due (state applied), not known (no register fact);
//   * Article 17: no representative is "not designated", a linked representative without a mandate is "designated" with no current mandate, an ended
//     mandate that nobody is linked to is not a missing one, and the same ended mandate with the representative still linked is;
//   * the inputs the module emits are exactly the `subject.*` inputs of the contract, each for the kinds the contract names.

import assert from 'node:assert/strict';
import test from 'node:test';

import { ruleInputContract } from '../../../packages/rule-packages/src/index.mjs';
import { FIRST_MARKET_RULE_IDS, PAST_PERIOD_RULE_IDS, linkNeedsRule,
  OPERATOR_SUBJECT_KINDS, computeOperatorSubjectInputs, findUnassignedPackagings, operatorSubjectKey,
} from '../src/subject-inputs-operator.mjs';

const AT = new Date('2027-09-01T12:00:00.000Z');
const OP = '11111111-1111-4111-8111-111111111111';
const REP = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

const market = (packagingId, countryCode, extra = {}) => ({ packagingId, countryCode, marketRole: 'first_market', firstMadeAvailableOn: '2027-01-10', withdrawnOn: null, ...extra });
const reference = (packagingId, countryCode, producerOperatorId = OP, registrationReference = null) => ({ packagingId, countryCode, producerOperatorId, registrationReference });
const status = (extra = {}) => ({
  operatorId: OP, countryCode: 'DE', basis: 'art_3_1_15_a', registrationState: 'registered', registeredOn: '2026-03-01', appliedOn: '2026-02-01',
  registrationNumber: 'DE-1', fulfilmentMode: 'individual', proAgreementValidFrom: null, proAgreementValidTo: null, ...extra,
});
const register = (countryCode = 'DE', extra = {}) => ({ countryCode, established: true, operationalFrom: '2026-01-01', ...extra });
const keyOf = (kind, subject) => operatorSubjectKey(kind, subject);

function fifty(extra = {}) {
  const ids = Array.from({ length: 50 }, (_, index) => `PK-${String(index).padStart(2, '0')}`);
  return computeOperatorSubjectInputs({
    at: AT, markets: ids.map((id) => market(id, 'DE')), references: ids.map((id) => reference(id, 'DE')),
    statuses: [status()], registerFacts: [register()], ...extra,
  });
}

test('fifty packagings of one producer in one Member State are one subject of kind operator_market', () => {
  const result = fifty();
  assert.equal(result.operator_market.size, 1);
  const [only] = [...result.operator_market.values()];
  assert.deepEqual(only.subject, { operatorId: OP, country: 'DE' });
  assert.equal(only.packagingIds.length, 50);
  assert.equal(only.inputs['subject.eprRegisterOperatingPackagingCount'], 50);
});

test('a missing registration is one finding: the producer states it has not registered, the count says how many packagings it concerns', () => {
  const result = fifty({ statuses: [status({ registrationState: 'not_registered', registeredOn: null, registrationNumber: null })] });
  assert.equal(result.operator_market.size, 1);
  const [only] = [...result.operator_market.values()];
  assert.equal(only.inputs['subject.eprRegistrationNotAppliedPackagingCount'], 50);
  // the rule reads the register count as its condition: it must be resolved wherever a violation is recorded, or the engine would answer UNKNOWN
  assert.equal(only.inputs['subject.eprRegisterOperatingPackagingCount'], 50);
  // control: the count is about this producer and this country only
  const other = fifty({ statuses: [status({ operatorId: OTHER })] });
  assert.equal([...other.operator_market.values()][0].inputs['subject.eprRegistrationNotAppliedPackagingCount'], null, 'a status of another producer says nothing about this one');
});

test('a registration not recorded at all is unknown (null), never a violation and never fine', () => {
  const result = fifty({ statuses: [] });
  const [only] = [...result.operator_market.values()];
  assert.equal(only.inputs['subject.eprRegistrationNotAppliedPackagingCount'], null);
  assert.equal(only.inputs['subject.eprMadeAvailableWhileUnregisteredPackagingCount'], null);
  assert.equal(only.inputs['subject.eprApplicationInformationComplete'], null);
});

test('a violation recorded on one packaging is not hidden by a packaging of the same producer whose date is not recorded', () => {
  const result = computeOperatorSubjectInputs({
    at: AT,
    markets: [market('A', 'DE', { firstMadeAvailableOn: '2026-02-01' }), market('B', 'DE', { firstMadeAvailableOn: null })],
    references: [reference('A', 'DE'), reference('B', 'DE')],
    statuses: [status({ registrationState: 'registered', registeredOn: '2026-03-01' })], registerFacts: [register()],
  });
  const [only] = [...result.operator_market.values()];
  assert.equal(only.inputs['subject.eprMadeAvailableWhileUnregisteredPackagingCount'], 1, 'A was made available before the registration; B is unknown');
  // control: with only the unknown packaging the answer is null, so the first answer is not a default
  const unknown = computeOperatorSubjectInputs({
    at: AT, markets: [market('B', 'DE', { firstMadeAvailableOn: null })], references: [reference('B', 'DE')], statuses: [status()], registerFacts: [register()],
  });
  assert.equal([...unknown.operator_market.values()][0].inputs['subject.eprMadeAvailableWhileUnregisteredPackagingCount'], null);
});

test('a country in order does not make another country fine, and a violation in one is not hidden by the other', () => {
  const result = computeOperatorSubjectInputs({
    at: AT,
    markets: [market('A', 'DE'), market('A', 'FR')], references: [reference('A', 'DE'), reference('A', 'FR')],
    statuses: [status({ registrationState: 'not_registered', registeredOn: null }), { ...status({ countryCode: 'FR' }), registrationState: 'registered' }],
    registerFacts: [register('DE'), register('FR', { established: null, operationalFrom: null })],
  });
  assert.equal(result.operator_market.size, 2);
  const de = result.operator_market.get(keyOf('operator_market', { operatorId: OP, country: 'DE' }));
  const fr = result.operator_market.get(keyOf('operator_market', { operatorId: OP, country: 'FR' }));
  assert.equal(de.inputs['subject.eprRegistrationNotAppliedPackagingCount'], 1);
  assert.equal(fr.inputs['subject.eprRegistrationNotAppliedPackagingCount'], null, 'the register of France is not known');
});

test('a registration number recorded on any packaging reference counts for the producer in the country', () => {
  const ids = ['A', 'B'];
  const base = {
    at: AT, markets: ids.map((id) => market(id, 'DE')), statuses: [status({ registrationNumber: null })], registerFacts: [register()],
  };
  const withNumber = computeOperatorSubjectInputs({ ...base, references: [reference('A', 'DE'), reference('B', 'DE', OP, 'NR-7')] });
  assert.equal([...withNumber.operator_market.values()][0].inputs['subject.eprRegistrationNumberMissingCount'], 0);
  const without = computeOperatorSubjectInputs({ ...base, references: [reference('A', 'DE'), reference('B', 'DE')] });
  assert.equal([...without.operator_market.values()][0].inputs['subject.eprRegistrationNumberMissingCount'], null, 'control: no number anywhere is a gap');
});

test('a packaging with no producer linked in a country belongs to no subject and is named', () => {
  const data = {
    at: AT, packagingIds: ['A', 'B', 'C'], markets: [market('A', 'DE'), market('B', 'DE')], references: [reference('A', 'DE'), { ...reference('B', 'DE'), producerOperatorId: null }],
    statuses: [status()], registerFacts: [register()], packagingLinks: [{ packagingId: 'A', operatorId: OP, role: 'manufacturer' }],
  };
  const result = computeOperatorSubjectInputs(data);
  assert.deepEqual([...result.operator_market.values()].flatMap((item) => item.packagingIds), ['A'], 'B is in no subject');
  assert.deepEqual(findUnassignedPackagings('operator_market', data), [
    { packagingId: 'B', country: 'DE', missing: 'producer_operator' },
    { packagingId: 'C', country: null, missing: 'market' },
  ]);
  assert.deepEqual(findUnassignedPackagings('operator', data).map((item) => item.packagingId), ['B', 'C']);
  assert.throws(() => findUnassignedPackagings('plant_year', data), TypeError);
});

test('the annual report of Article 44(7): due and on time, due and recorded late, due and not recorded, not due, not known', () => {
  const base = {
    at: AT, markets: [market('A', 'DE', { firstMadeAvailableOn: '2026-04-01' })], references: [reference('A', 'DE')],
    statuses: [status({ registrationState: 'registered', registeredOn: '2026-01-01' })], registerFacts: [register()],
  };
  const yearOf = (result, year) => result.operator_market_year.get(keyOf('operator_market_year', { operatorId: OP, country: 'DE', year }));
  // registered on 1 January 2026: 2026 is the first full year of registration, its report is due by 1 June 2027 (before the assessment date)
  const onTime = computeOperatorSubjectInputs({ ...base, reports: [{ operatorId: OP, countryCode: 'DE', reportingYear: 2026, reportKind: 'annex_ix_part_b_point_1', submissionState: 'submitted', submittedOn: '2027-05-30' }] });
  assert.deepEqual(yearOf(onTime, 2026).inputs, { 'subject.eprAnnualReportDue': true, 'subject.eprAnnualReportSubmittedOnTime': true });
  const late = computeOperatorSubjectInputs({ ...base, reports: [{ operatorId: OP, countryCode: 'DE', reportingYear: 2026, reportKind: 'annex_ix_part_b_point_1', submissionState: 'submitted', submittedOn: '2027-06-20' }] });
  assert.deepEqual(yearOf(late, 2026).inputs, { 'subject.eprAnnualReportDue': true, 'subject.eprAnnualReportSubmittedOnTime': false });
  const notRecorded = computeOperatorSubjectInputs(base);
  assert.deepEqual(yearOf(notRecorded, 2026).inputs, { 'subject.eprAnnualReportDue': true, 'subject.eprAnnualReportSubmittedOnTime': null });
  assert.ok(yearOf(notRecorded, 2026).reasons.some((reason) => reason.reason === 'no_report_recorded_for_2026'));
  // the year of registration is not a full year; the current year has no reporting day yet
  assert.equal(yearOf(notRecorded, 2027), undefined, 'a year that is not due and has no record is not a subject');
  const onlyApplied = computeOperatorSubjectInputs({
    ...base, statuses: [status({ registrationState: 'applied', registeredOn: null })],
    reports: [{ operatorId: OP, countryCode: 'DE', reportingYear: 2026, reportKind: 'annex_ix_part_b_point_1', submissionState: 'not_submitted', submittedOn: null }],
  });
  assert.equal(yearOf(onlyApplied, 2026).inputs['subject.eprAnnualReportDue'], false, 'applied is not registered: no full year yet');
  const noFact = computeOperatorSubjectInputs({
    ...base, registerFacts: [], reports: [{ operatorId: OP, countryCode: 'DE', reportingYear: 2026, reportKind: 'annex_ix_part_b_point_1', submissionState: 'not_submitted', submittedOn: null }],
  });
  assert.equal(yearOf(noFact, 2026).inputs['subject.eprAnnualReportDue'], null, 'the register of the country is not known');
  assert.equal(yearOf(noFact, 2026).inputs['subject.eprAnnualReportSubmittedOnTime'], false, 'a failure the producer recorded stays recorded');
});

test('Article 17: designation, mandate in force, an ended mandate and a representative still linked', () => {
  const links = (extra = []) => [{ packagingId: 'A', operatorId: OP, role: 'manufacturer' }, ...extra];
  const mandate = (extra = {}) => ({
    representedOperatorId: OP, representativeOperatorId: REP, scope: 'Keeps the documentation drawn up by the manufacturer.', excludesReservedTasks: true,
    writtenMandateReference: 'M-1', validFrom: '2026-01-01', validTo: null, ...extra,
  });
  const run = (packagingLinks, representativeMandates) => [...computeOperatorSubjectInputs({ at: AT, manufacturers: [OP], packagingLinks, representativeMandates }).operator.values()][0].inputs;

  assert.deepEqual(run(links(), []), {
    'subject.authorisedRepresentativeDesignated': false, 'subject.authorisedRepresentativeMandateCurrent': null, 'subject.authorisedRepresentativeMandateScopeLawful': null,
  }, 'nobody appointed: the rule does not apply, nothing is missing');
  const linkedOnly = run(links([{ packagingId: 'A', operatorId: REP, role: 'authorised_representative' }]), []);
  assert.equal(linkedOnly['subject.authorisedRepresentativeDesignated'], true);
  assert.equal(linkedOnly['subject.authorisedRepresentativeMandateCurrent'], null, 'a representative is linked and no mandate is recorded: a gap');
  const inForce = run(links(), [mandate()]);
  assert.deepEqual([inForce['subject.authorisedRepresentativeDesignated'], inForce['subject.authorisedRepresentativeMandateCurrent'], inForce['subject.authorisedRepresentativeMandateScopeLawful']], [true, true, true], 'a mandate in force designates the representative even when no packaging record names it');
  const ended = run(links(), [mandate({ validTo: '2026-12-31' })]);
  assert.equal(ended['subject.authorisedRepresentativeDesignated'], false, 'an ended appointment is not a missing one');
  const endedButLinked = run(links([{ packagingId: 'A', operatorId: REP, role: 'authorised_representative' }]), [mandate({ validTo: '2026-12-31' })]);
  assert.equal(endedButLinked['subject.authorisedRepresentativeMandateCurrent'], false, 'control: the representative still acts and the mandate has ended');
  const unlawful = run(links(), [mandate({ excludesReservedTasks: false })]);
  assert.equal(unlawful['subject.authorisedRepresentativeMandateScopeLawful'], false);
});

test('the representative of Article 45(3): required, mandate recorded and in force; not required; not known', () => {
  const base = {
    at: AT, markets: [market('A', 'FR')], references: [reference('A', 'FR')], registerFacts: [register('FR')],
  };
  const required = (extra) => [...computeOperatorSubjectInputs({ ...base, ...extra }).operator_market.values()][0].inputs;
  const needing = status({ countryCode: 'FR', basis: 'art_3_1_15_c' });
  const mandate = { operatorId: OP, representativeOperatorId: REP, countryCode: 'FR', validFrom: '2026-01-01', validTo: null };
  const withMandate = required({ statuses: [needing], mandates: [mandate] });
  assert.equal(withMandate['subject.eprRepresentativeRequired'], true);
  assert.equal(withMandate['subject.eprRepresentativeMandateCurrent'], true);
  const withoutMandate = required({ statuses: [needing], mandates: [] });
  assert.equal(withoutMandate['subject.eprRepresentativeRequired'], true);
  assert.equal(withoutMandate['subject.eprRepresentativeMandateCurrent'], null, 'never false: a mandate not recorded is a gap');
  const established = required({ statuses: [status({ countryCode: 'FR', basis: 'art_3_1_15_a' })], mandates: [] });
  assert.equal(established['subject.eprRepresentativeRequired'], false);
  const unknown = required({ statuses: [], mandates: [] });
  assert.equal(unknown['subject.eprRepresentativeRequired'], null);
});

test('authorisation and end user information of the producer in the country', () => {
  const base = { at: AT, markets: [market('A', 'DE')], references: [reference('A', 'DE')], registerFacts: [register()] };
  const run = (extra) => [...computeOperatorSubjectInputs({ ...base, ...extra }).operator_market.values()][0].inputs;
  const individual = run({ statuses: [status({ fulfilmentMode: 'individual' })], authorisations: [{ id: 'x', supersedesId: null, operatorId: OP, countryCode: 'DE', authorisationStatus: 'not_applied' }] });
  assert.equal(individual['subject.eprAuthorisationDuty'], true);
  assert.equal(individual['subject.eprAuthorisationNotAppliedCount'], 1);
  const entrusted = run({ statuses: [status({ fulfilmentMode: 'producer_responsibility_organisation', proAgreementValidFrom: '2026-01-01' })] });
  assert.equal(entrusted['subject.eprAuthorisationDuty'], false, 'an organisation applies for the authorisation');
  assert.equal(entrusted['subject.eprEndUserInformationDuty'], false, 'an organisation under a valid agreement owes the information');
  const owing = run({
    statuses: [status()], endUserInfo: [{ operatorId: OP, countryCode: 'DE', item: 'art_55_1_a_prevention_role', state: 'not_provided' }],
  });
  assert.equal(owing['subject.eprEndUserInformationDuty'], true);
  assert.ok(owing['subject.eprEndUserInformationNotProvidedCount'] >= 1, 'a recorded "not provided" decides');
  const changes = run({
    statuses: [status()], authorisationChanges: [{ id: 'c', supersedesId: null, operatorId: OP, countryCode: 'DE', changedOn: '2027-03-01', notificationState: 'not_made', notifiedOn: null }],
  });
  assert.equal(changes['subject.eprAuthorisationChangeCount'], 1);
  assert.equal(changes['subject.eprAuthorisationChangesNotified'], false);
});

test('the inputs the module emits are exactly the subject inputs of the contract, each for the kinds the contract names', () => {
  const rich = computeOperatorSubjectInputs({
    at: AT, markets: [market('A', 'DE', { firstMadeAvailableOn: '2026-04-01' })], references: [reference('A', 'DE')], statuses: [status()], registerFacts: [register()],
    reports: [{ operatorId: OP, countryCode: 'DE', reportingYear: 2026, reportKind: 'annex_ix_part_b_point_1', submissionState: 'submitted', submittedOn: '2027-05-30' }],
    manufacturers: [OP], packagingLinks: [{ packagingId: 'A', operatorId: OP, role: 'manufacturer' }],
  });
  const emitted = new Map();
  for (const kind of OPERATOR_SUBJECT_KINDS) {
    assert.ok(rich[kind].size > 0, `${kind} has a subject in the sample`);
    for (const item of rich[kind].values()) for (const name of Object.keys(item.inputs)) emitted.set(name, new Set([...(emitted.get(name) ?? []), kind]));
  }
  const contract = ruleInputContract().inputs.filter((input) => input.name.startsWith('subject.') && input.subjectKinds.every((kind) => OPERATOR_SUBJECT_KINDS.includes(kind)));
  assert.deepEqual([...emitted.keys()].sort(), contract.map((input) => input.name).sort());
  for (const input of contract) assert.deepEqual([...emitted.get(input.name)].sort(), [...input.subjectKinds].sort(), input.name);
});

test('the key of a subject is built from its fields in the fixed order, and a subject that lacks a field has no key', () => {
  assert.equal(operatorSubjectKey('operator_market_year', { operatorId: 'o', country: 'DE', year: 2026 }), 'o\u001fDE\u001f2026');
  assert.throws(() => operatorSubjectKey('operator_market', { operatorId: 'o' }), TypeError);
  assert.throws(() => operatorSubjectKey('packaging', { packagingId: 'p' }), TypeError);
});

// ---- Article 44(7): an annual subject that cannot arise is named, not silent --------------------------------------------------------------------
const gapsOf = (over) => computeOperatorSubjectInputs({ at: AT, markets: [market('P1', 'DE')], references: [reference('P1', 'DE')], ...over }).yearGaps;

test('Article 44(7): where no annual subject arises because a record is missing, each packaging of the pair is named with the record', () => {
  assert.deepEqual(gapsOf({ statuses: [status()], registerFacts: [] }), [{ packagingId: 'P1', country: 'DE', missing: 'epr_register_fact' }], 'the register fact is not recorded');
  assert.deepEqual(gapsOf({ statuses: [], registerFacts: [register()] }), [{ packagingId: 'P1', country: 'DE', missing: 'registration_state' }], 'no status of the producer');
  assert.deepEqual(gapsOf({ statuses: [status({ registrationState: null })], registerFacts: [register()] }), [{ packagingId: 'P1', country: 'DE', missing: 'registration_state' }]);
  assert.deepEqual(gapsOf({ statuses: [status({ registeredOn: null })], registerFacts: [register()] }), [{ packagingId: 'P1', country: 'DE', missing: 'registered_on' }], '"registered" without a date');
});

test('Article 44(7): nothing is named where the absence of a year is a fact (applied, not registered, a register not yet operating or absent) or a year exists', () => {
  assert.deepEqual(gapsOf({ statuses: [status({ registrationState: 'applied', registeredOn: null })], registerFacts: [register()] }), []);
  assert.deepEqual(gapsOf({ statuses: [status({ registrationState: 'not_registered', registeredOn: null, appliedOn: null, registrationNumber: null })], registerFacts: [register()] }), []);
  assert.deepEqual(gapsOf({ statuses: [], registerFacts: [register('DE', { established: false, operationalFrom: null })] }), [], 'no register');
  assert.deepEqual(gapsOf({ statuses: [], registerFacts: [register('DE', { operationalFrom: '2030-01-01' })] }), [], 'register not yet operating');
  assert.deepEqual(gapsOf({ statuses: [status()], registerFacts: [register()] }), [], 'a full year is due, so a subject exists');
});

// ---- the markets that need no producer, and the role of a withdrawn market ----------------------------------------------------------------------
const unassignedOf = (markets, kind = 'operator_market') => findUnassignedPackagings(kind, { at: AT, markets, references: [], packagingIds: ['P1'] });

test('a market outside the Union, with no producer, is not unassigned; a Member State market is, a subsequent market and a withdrawn one are marked with the rules that do not judge them', () => {
  assert.deepEqual(unassignedOf([market('P1', 'CH')]), [], 'outside the Union');
  // Review R20b-03: a withdrawn market is judged by the rules of a past period (Article 44(4) and 44(7)), so it is not dropped.
  const left = unassignedOf([market('P1', 'DE', { withdrawnOn: '2027-03-01' })]);
  assert.deepEqual(left, [{ packagingId: 'P1', country: 'DE', missing: 'producer_operator', onlyFor: [...PAST_PERIOD_RULE_IDS].sort() }], 'withdrawn before the day');
  for (const id of PAST_PERIOD_RULE_IDS) assert.equal(linkNeedsRule(left[0], id), true, id);
  for (const id of ['PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED', 'PPWR-EPR-A44-2-APPLICATION-FILED', 'PPWR-EPR-A44-5-APPLICATION-INFORMATION-RECORDED']) assert.equal(linkNeedsRule(left[0], id), false, id);
  assert.deepEqual(unassignedOf([market('P1', 'DE')]), [{ packagingId: 'P1', country: 'DE', missing: 'producer_operator' }], 'control: a live Member State market needs a producer');
  assert.deepEqual(unassignedOf([market('P1', 'DE', { withdrawnOn: '2028-03-01' })]), [{ packagingId: 'P1', country: 'DE', missing: 'producer_operator' }], 'control: withdrawn after the day is live');
  assert.deepEqual(unassignedOf([market('P1', 'DE', { marketRole: 'subsequent_market' })]), [{ packagingId: 'P1', country: 'DE', missing: 'producer_operator', notFor: [...FIRST_MARKET_RULE_IDS].sort() }]);
  assert.equal(linkNeedsRule(unassignedOf([market('P1', 'DE', { marketRole: 'subsequent_market' })])[0], 'PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY'), false, 'a subsequent market is not judged by the rules of the first making available');
  assert.equal(linkNeedsRule(unassignedOf([market('P1', 'DE', { marketRole: 'subsequent_market' })])[0], 'PPWR-EPR-A44-7-ANNUAL-REPORT-SUBMITTED'), true, 'but still needs the producer for the report');
  assert.deepEqual(unassignedOf([market('P1', 'DE'), market('P1', 'CH')]).map((item) => item.country), ['DE'], 'a Union market beside one outside it');
});

test('Article 44(7): a withdrawn market with no stated role leaves the year undetermined, a withdrawn market of known role does not', () => {
  const run = (marketRole) => computeOperatorSubjectInputs({
    at: new Date('2028-09-01T12:00:00.000Z'), markets: [market('P1', 'DE', { marketRole, firstMadeAvailableOn: '2027-05-01', withdrawnOn: '2027-12-01' })], references: [reference('P1', 'DE')],
    statuses: [status({ registeredOn: '2026-03-01' })], registerFacts: [register()],
  });
  const key = keyOf('operator_market_year', { operatorId: OP, country: 'DE', year: 2027 });
  assert.equal(run(null).operator_market_year.get(key).inputs['subject.eprAnnualReportDue'], null, 'the role is not stated');
  assert.equal(run('first_market').operator_market_year.get(key).inputs['subject.eprAnnualReportDue'], true, 'control: a first market in the year is due');
  assert.equal(run('subsequent_market').operator_market_year.get(key).inputs['subject.eprAnnualReportDue'], false, 'control: a subsequent market is not');
});
