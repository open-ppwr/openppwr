// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ANNEX_IX_PART_A, ANNEX_IX_PART_A_POINT_3, ANNEX_IX_PART_B, computeApplicationCompleteness, computeRegistrationInputs, EU_MEMBER_STATES, fullYearsDue,
  organisationCover, registerStatus, reportDeadline, reportVariant,
} from '../src/epr-registration.mjs';

const AT = new Date('2027-09-01T10:00:00.000Z');
const P1 = '11111111-1111-4111-8111-111111111111';
const REP = '22222222-2222-4222-8222-222222222222';

const market = (countryCode, options = {}) => ({ countryCode, marketRole: 'first_market', firstMadeAvailableOn: '2027-02-01', withdrawnOn: null, ...options });
const reference = (countryCode, producerOperatorId = P1) => ({ countryCode, producerOperatorId });
const fact = (countryCode, options = {}) => ({ countryCode, established: true, operationalFrom: '2027-01-01', ...options });
const status = (countryCode, registrationState, options = {}) => ({ operatorId: P1, countryCode, registrationState, registeredOn: null, fulfilmentMode: 'individual', ...options });
const registered = (countryCode, registeredOn = '2027-01-15', options = {}) => status(countryCode, 'registered', { registeredOn, registrationNumber: 'R-1', ...options });

const base = (overrides = {}) => ({
  markets: [market('PL')], references: [reference('PL')], statuses: [status('PL', 'applied')], registerFacts: [fact('PL')], reports: [], changes: [],
  operators: {}, contactPoints: {}, mandates: [], usableEvidence: new Set(), at: AT, ...overrides,
});
const run = (overrides) => computeRegistrationInputs(base(overrides)).inputs;

// ---------------------------------------------------------------------------------------------------
// Article 44(2)

test('44(2): an application is enough (PASS), a stated "not registered" in a country with a working register fails (FAIL)', () => {
  const applied = run();
  assert.equal(applied['derived.eprRegisterOperatingFirstMarketCount'], 1);
  assert.equal(applied['derived.eprRegistrationNotAppliedCount'], 0);
  assert.equal(run({ statuses: [registered('PL')] })['derived.eprRegistrationNotAppliedCount'], 0);
  assert.equal(run({ statuses: [status('PL', 'not_registered')] })['derived.eprRegistrationNotAppliedCount'], 1);
});

test('44(2) class 1: no recorded state is UNKNOWN, never a failure (no record dressed up as a fact)', () => {
  const noState = run({ statuses: [status('PL', null)] });
  assert.equal(noState['derived.eprRegistrationNotAppliedCount'], null);
  assert.equal(noState['derived.eprRegisterOperatingFirstMarketCount'], 1, 'the duty is known, the state is not');
  assert.equal(run({ statuses: [] })['derived.eprRegistrationNotAppliedCount'], null);
});

test('44(2): no register fact is UNKNOWN; a register recorded as not working, or not yet working on the day, is NOT_APPLICABLE (count 0)', () => {
  const unknown = run({ registerFacts: [] });
  assert.equal(unknown['derived.eprRegisterOperatingFirstMarketCount'], null);
  assert.equal(unknown['derived.eprRegistrationNotAppliedCount'], null);
  for (const facts of [[fact('PL', { established: false, operationalFrom: null })], [fact('PL', { operationalFrom: '2027-09-02' })]]) {
    const outside = run({ registerFacts: facts, statuses: [status('PL', 'not_registered')] });
    assert.equal(outside['derived.eprRegisterOperatingFirstMarketCount'], 0);
    assert.equal(outside['derived.eprRegistrationNotAppliedCount'], 0, 'a state "not registered" where no register works is no violation');
  }
  assert.equal(run({ registerFacts: [fact('PL', { operationalFrom: '2027-09-01' })] })['derived.eprRegisterOperatingFirstMarketCount'], 1, 'the first day of the register is a working day');
});

test('44(2) class 3: each country on its own - one unknown country neither hides a recorded violation nor lets the others pass', () => {
  const two = {
    markets: [market('PL'), market('DE')], references: [reference('PL'), reference('DE')], registerFacts: [fact('PL')],
  };
  const violationNextToUnknown = run({ ...two, statuses: [status('PL', 'not_registered')] });
  assert.equal(violationNextToUnknown['derived.eprRegistrationNotAppliedCount'], 1, 'DE has no register fact, PL has a recorded "not registered"');
  const goodNextToUnknown = run({ ...two, statuses: [status('PL', 'applied')] });
  assert.equal(goodNextToUnknown['derived.eprRegistrationNotAppliedCount'], null, 'PL fine, DE unknown: the whole is not PASS');
  const bothKnown = run({ ...two, registerFacts: [fact('PL'), fact('DE')], statuses: [status('PL', 'applied'), status('DE', 'registered', { registeredOn: '2027-01-15', registrationNumber: 'x' })] });
  assert.equal(bothKnown['derived.eprRegistrationNotAppliedCount'], 0);
  assert.equal(bothKnown['derived.eprRegisterOperatingFirstMarketCount'], 2);
});

test('44(2) class 2: no producer linked to the market, or a role that is not stated, is UNKNOWN', () => {
  assert.equal(run({ references: [] })['derived.eprRegistrationNotAppliedCount'], null);
  const open = run({ markets: [market('PL'), market('DE', { marketRole: null })], statuses: [status('PL', 'applied')] });
  assert.equal(open['derived.eprRegistrationNotAppliedCount'], null, 'a market with no stated role may be a first market');
  const violation = run({ markets: [market('PL'), market('DE', { marketRole: null })], statuses: [status('PL', 'not_registered')] });
  assert.equal(violation['derived.eprRegistrationNotAppliedCount'], 1, 'the unstated role does not hide the recorded violation');
  assert.equal(run({ markets: [] })['derived.eprRegistrationNotAppliedCount'], null);
});

test('44(2): an obligation is not judged before its own date (first making available in the future)', () => {
  const future = run({ markets: [market('PL', { firstMadeAvailableOn: '2027-12-01' })], statuses: [status('PL', 'not_registered')] });
  assert.equal(future['derived.eprRegistrationNotAppliedCount'], 0);
  assert.equal(future['derived.eprRegisterOperatingFirstMarketCount'], 0);
});

test('44(2): an organisation with a valid agreement meets the obligation (NOT_APPLICABLE); an agreement without a start is UNKNOWN', () => {
  const pro = (extra) => status('PL', 'not_registered', { fulfilmentMode: 'producer_responsibility_organisation', ...extra });
  const covered = run({ statuses: [pro({ proAgreementValidFrom: '2026-01-01', proAgreementValidTo: null })] });
  assert.equal(covered['derived.eprRegisterOperatingFirstMarketCount'], 0);
  assert.equal(covered['derived.eprRegistrationNotAppliedCount'], 0);
  const ended = run({ statuses: [pro({ proAgreementValidFrom: '2026-01-01', proAgreementValidTo: '2027-03-01' })] });
  assert.equal(ended['derived.eprRegistrationNotAppliedCount'], 1, 'an agreement that ended covers nothing');
  assert.equal(run({ statuses: [pro({})] })['derived.eprRegistrationNotAppliedCount'], null);
  assert.equal(organisationCover(null, '2027-09-01'), 'none');
});

test('44(2): subsequent markets are outside the duty; a country with no first market in scope gives count 0', () => {
  const subsequent = run({ markets: [market('PL', { marketRole: 'subsequent_market' })] });
  assert.equal(subsequent['derived.eprRegisterOperatingFirstMarketCount'], 0);
  assert.equal(subsequent['derived.eprRegistrationNotAppliedCount'], 0);
  const withdrawn = run({ markets: [market('PL', { withdrawnOn: '2027-06-01' })] });
  assert.equal(withdrawn['derived.eprRegisterOperatingFirstMarketCount'], 0);
});

// ---------------------------------------------------------------------------------------------------
// Article 44(4)

test('44(4): "applied" is not "registered" - 44(2) holds while 44(4) is violated; a registration dated after the first making available is a violation', () => {
  const applied = run({ statuses: [status('PL', 'applied')] });
  assert.equal(applied['derived.eprRegistrationNotAppliedCount'], 0);
  assert.equal(applied['derived.eprMadeAvailableWhileUnregisteredCount'], 1);
  assert.equal(applied['derived.eprAvailabilityUnderRegisterCount'], 1);
  assert.equal(run({ statuses: [registered('PL', '2027-01-15')] })['derived.eprMadeAvailableWhileUnregisteredCount'], 0);
  assert.equal(run({ statuses: [registered('PL', '2027-02-01')] })['derived.eprMadeAvailableWhileUnregisteredCount'], 0, 'registered on the day of the first making available');
  assert.equal(run({ statuses: [registered('PL', '2027-02-02')] })['derived.eprMadeAvailableWhileUnregisteredCount'], 1);
  assert.equal(run({ statuses: [status('PL', 'not_registered')] })['derived.eprMadeAvailableWhileUnregisteredCount'], 1);
});

test('44(4): unknown without a state, a date or a register fact; not applicable before the register or without one', () => {
  assert.equal(run({ statuses: [status('PL', null)] })['derived.eprMadeAvailableWhileUnregisteredCount'], null);
  assert.equal(run({ markets: [market('PL', { firstMadeAvailableOn: null })] })['derived.eprMadeAvailableWhileUnregisteredCount'], null);
  assert.equal(run({ registerFacts: [] })['derived.eprMadeAvailableWhileUnregisteredCount'], null);
  const before = run({ markets: [market('PL', { firstMadeAvailableOn: '2026-11-30' })], statuses: [status('PL', 'not_registered')] });
  assert.equal(before['derived.eprAvailabilityUnderRegisterCount'], 0, 'made available before the register existed');
  assert.equal(before['derived.eprMadeAvailableWhileUnregisteredCount'], 0);
  const none = run({ registerFacts: [fact('PL', { established: false, operationalFrom: null })], statuses: [status('PL', 'not_registered')] });
  assert.equal(none['derived.eprAvailabilityUnderRegisterCount'], 0);
  const future = run({ markets: [market('PL', { firstMadeAvailableOn: '2027-12-01' })], statuses: [status('PL', 'not_registered')] });
  assert.equal(future['derived.eprMadeAvailableWhileUnregisteredCount'], 0, 'a first making available that lies ahead is not a breach yet');
});

test('44(4) class 3: a violation in one country stands next to an unknown one; a good country next to an unknown one is UNKNOWN', () => {
  const two = { markets: [market('PL'), market('DE')], references: [reference('PL'), reference('DE')], registerFacts: [fact('PL')] };
  assert.equal(run({ ...two, statuses: [status('PL', 'applied')] })['derived.eprMadeAvailableWhileUnregisteredCount'], 1);
  assert.equal(run({ ...two, statuses: [registered('PL')] })['derived.eprMadeAvailableWhileUnregisteredCount'], null);
});

// ---------------------------------------------------------------------------------------------------
// Article 44(5) and Annex IX Part A

const OPERATOR = { legalName: 'ACME Packaging Sp. z o.o.', addressLine: 'ul. Testowa 1', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL', contactEmail: 'a@example.test', websiteUrl: 'https://example.test' };
const FULL_STATUS = { nationalIdentificationCode: 'KRS 123', taxIdentificationNumber: 'PL123', fulfilmentMode: 'individual', registrationState: 'applied' };

test('Part A: every item of point 1 present gives complete; a missing required item gives null and names the item', () => {
  const full = computeApplicationCompleteness({ operator: OPERATOR, contactPointStated: true, status: FULL_STATUS });
  assert.equal(full.complete, true);
  assert.deepEqual(full.missing, []);
  const noEmail = computeApplicationCompleteness({ operator: { ...OPERATOR, contactEmail: null }, contactPointStated: true, status: FULL_STATUS });
  assert.equal(noEmail.complete, null);
  assert.deepEqual(noEmail.missing, ['a1a_email']);
  const noCode = computeApplicationCompleteness({ operator: OPERATOR, contactPointStated: true, status: { ...FULL_STATUS, taxIdentificationNumber: ' ' } });
  assert.deepEqual(noCode.missing, ['a1c_tax_identification_number']);
  assert.deepEqual(computeApplicationCompleteness({ operator: OPERATOR, contactPointStated: null, status: FULL_STATUS }).missing, ['a1a_single_contact_point']);
  assert.deepEqual(computeApplicationCompleteness({ operator: OPERATOR, contactPointStated: false, status: FULL_STATUS }).missing, ['a1a_single_contact_point']);
});

test('Part A: "telephone, if any" and "brand names (if available)" never block', () => {
  const result = computeApplicationCompleteness({ operator: OPERATOR, contactPointStated: true, status: FULL_STATUS });
  for (const id of ['a1a_telephone', 'a1a_brand_names']) {
    const item = result.items.find((entry) => entry.id === id);
    assert.equal(item.required, false);
    assert.equal(item.present, false);
  }
});

test('Part A point 1(b): the representative is required only where a current mandate names one', () => {
  const noMandate = computeApplicationCompleteness({ operator: OPERATOR, contactPointStated: true, status: FULL_STATUS, representative: null });
  assert.equal(noMandate.items.find((item) => item.id === 'a1b_representative_name').applies, false);
  const withRep = computeApplicationCompleteness({
    operator: OPERATOR, contactPointStated: true, status: FULL_STATUS,
    representative: { operator: { legalName: 'Rep GmbH', addressLine: 'Str. 2', postalCode: '10115', city: 'Berlin', countryCode: 'DE', contactEmail: 'r@example.test' }, telephone: null },
  });
  assert.deepEqual(withRep.missing, ['a1b_representative_telephone'], 'point 1(b) names the telephone without "if any"');
});

test('Part A point 2 and 1(d): an organisation needs its details, its mandate, the statement and a usable certificate', () => {
  const pro = { ...FULL_STATUS, fulfilmentMode: 'producer_responsibility_organisation', evidenceId: 'e1' };
  const bare = computeApplicationCompleteness({ operator: OPERATOR, contactPointStated: true, status: pro, usableEvidence: new Set() });
  assert.ok(bare.missing.includes('a1d_pro_certificate'));
  assert.ok(bare.missing.includes('a2_pro_name'));
  assert.ok(bare.missing.includes('a2_truth_statement'));
  const complete = computeApplicationCompleteness({
    operator: OPERATOR, contactPointStated: true, usableEvidence: new Set(['e1']),
    status: {
      ...pro, proName: 'PRO', proStreetAndNumber: 'x 1', proPostalCode: '1', proPlace: 'p', proCountryCode: 'PL', proTelephone: '1', proWebAddress: 'https://pro.example.test', proEmail: 'p@example.test',
      proNationalIdentificationCode: 'KRS 9', proMandateReference: 'M-1', truthStatementOn: '2027-01-02',
    },
  });
  assert.deepEqual(complete.missing, []);
  const individual = computeApplicationCompleteness({ operator: OPERATOR, contactPointStated: true, status: FULL_STATUS });
  assert.equal(individual.items.find((item) => item.id === 'a2_pro_name').applies, false, 'point 2 applies only with an organisation');
  assert.equal(computeApplicationCompleteness({ operator: OPERATOR, contactPointStated: true, status: { ...FULL_STATUS, fulfilmentMode: null } }).missing[0], 'a1d_responsibility_declaration');
});

test('44(5): the input is true only when every application is complete; never false; a country without an application is outside', () => {
  const operators = { [P1]: OPERATOR };
  const complete = run({ operators, contactPoints: { [P1]: true }, statuses: [{ ...status('PL', 'applied'), ...FULL_STATUS }] });
  assert.equal(complete['derived.eprApplicationCountryCount'], 1);
  assert.equal(complete['derived.eprApplicationInformationComplete'], true);
  const incomplete = run({ operators: { [P1]: { ...OPERATOR, websiteUrl: null } }, contactPoints: { [P1]: true }, statuses: [{ ...status('PL', 'applied'), ...FULL_STATUS }] });
  assert.equal(incomplete['derived.eprApplicationInformationComplete'], null);
  const none = run({ operators, statuses: [status('PL', 'not_registered')] });
  assert.equal(none['derived.eprApplicationCountryCount'], 0, 'no application, nothing to complete');
  assert.equal(run({ operators, statuses: [status('PL', null)] })['derived.eprApplicationCountryCount'], null);
  assert.equal(run({ operators, registerFacts: [] })['derived.eprApplicationCountryCount'], null);
});

test('44(5) class 2: a complete application next to a country whose state is unknown is not PASS', () => {
  const operators = { [P1]: OPERATOR };
  const result = run({
    operators, contactPoints: { [P1]: true }, markets: [market('PL'), market('DE')], references: [reference('PL'), reference('DE')],
    registerFacts: [fact('PL'), fact('DE')], statuses: [{ ...status('PL', 'applied'), ...FULL_STATUS }],
  });
  assert.equal(result['derived.eprApplicationCountryCount'], 1);
  assert.equal(result['derived.eprApplicationInformationComplete'], null);
});

// ---------------------------------------------------------------------------------------------------
// Article 44(7)

test('44(7): the report of a full year is due after 1 June; submitted on or before 1 June passes, after it fails', () => {
  const years = (extra) => run({ markets: [market('PL', { firstMadeAvailableOn: '2024-01-01' })], registerFacts: [fact('PL', { operationalFrom: '2025-01-01' })], statuses: [registered('PL', '2025-01-01')], ...extra });
  const row = (reportingYear, submissionState, submittedOn = null, reportKind = 'annex_ix_part_b_point_1') => ({ operatorId: P1, countryCode: 'PL', reportingYear, reportKind, submissionState, submittedOn });
  const onTime = years({ reports: [row(2025, 'submitted', '2026-06-01'), row(2026, 'submitted', '2027-05-30', 'annex_ix_part_b_point_2')] });
  assert.equal(onTime['derived.eprReportingYearsDueCount'], 2);
  assert.equal(onTime['derived.eprAnnualReportsLateOrMissingCount'], 0, 'the 1 June itself is on time; either report kind meets the duty');
  assert.equal(years({ reports: [row(2025, 'submitted', '2026-06-01'), row(2026, 'submitted', '2027-06-02')] })['derived.eprAnnualReportsLateOrMissingCount'], 1);
  assert.equal(years({ reports: [row(2025, 'submitted', '2026-06-01'), row(2026, 'not_submitted')] })['derived.eprAnnualReportsLateOrMissingCount'], 1);
});

test('44(7) class 1 and 3: a year with no row is UNKNOWN, and it neither makes a recorded late report pass nor hides it', () => {
  const years = (reports) => run({ markets: [market('PL', { firstMadeAvailableOn: '2024-01-01' })], registerFacts: [fact('PL', { operationalFrom: '2025-01-01' })], statuses: [registered('PL', '2025-01-01')], reports });
  const row = (reportingYear, submissionState, submittedOn) => ({ operatorId: P1, countryCode: 'PL', reportingYear, reportKind: 'annex_ix_part_b_point_1', submissionState, submittedOn });
  assert.equal(years([row(2025, 'submitted', '2026-06-01')])['derived.eprAnnualReportsLateOrMissingCount'], null, '2026 has no row');
  assert.equal(years([row(2025, 'submitted', '2026-06-02')])['derived.eprAnnualReportsLateOrMissingCount'], 1, 'late in 2025 stands although 2026 has no row');
  assert.equal(years([])['derived.eprAnnualReportsLateOrMissingCount'], null);
  assert.equal(years([])['derived.eprReportingYearsDueCount'], 2);
});

test('44(7) class 3: an obligation is not judged before its own date - the 1 June itself is not yet late', () => {
  const at = (iso) => run({ at: new Date(`${iso}T09:00:00.000Z`), markets: [market('PL', { firstMadeAvailableOn: '2024-01-01' })], registerFacts: [fact('PL', { operationalFrom: '2025-01-01' })], statuses: [registered('PL', '2025-01-01')], reports: [] });
  assert.equal(at('2027-06-01')['derived.eprReportingYearsDueCount'], 1, 'on 1 June 2027 only the year 2025 is due');
  assert.equal(at('2027-06-02')['derived.eprReportingYearsDueCount'], 2);
  assert.deepEqual(fullYearsDue('2025-01-01', '2027-06-01'), [2025]);
  assert.deepEqual(fullYearsDue('2025-03-01', '2027-06-02'), [2026]);
  assert.deepEqual(fullYearsDue('2027-01-15', '2027-09-01'), []);
  assert.equal(reportDeadline(2026), '2027-06-01');
});

test('44(7): no full year of registration, a register that did not hold, an application only - count 0 (NOT_APPLICABLE); a state not recorded - UNKNOWN', () => {
  assert.equal(run({ statuses: [registered('PL', '2027-01-15')] })['derived.eprReportingYearsDueCount'], 0);
  assert.equal(run({ statuses: [status('PL', 'applied')] })['derived.eprReportingYearsDueCount'], 0);
  assert.equal(run({ registerFacts: [fact('PL', { established: false, operationalFrom: null })], statuses: [registered('PL', '2020-01-01')] })['derived.eprReportingYearsDueCount'], 0);
  assert.equal(run({ statuses: [status('PL', null)] })['derived.eprReportingYearsDueCount'], null);
  assert.equal(run({ registerFacts: [] })['derived.eprReportingYearsDueCount'], null);
});

test('44(7): the register that began after the registration date sets the start; a year before the packaging was on the market is not asked for', () => {
  const late = run({ markets: [market('PL', { firstMadeAvailableOn: '2024-01-01' })], registerFacts: [fact('PL', { operationalFrom: '2026-01-01' })], statuses: [registered('PL', '2020-01-01')], reports: [] });
  assert.equal(late['derived.eprReportingYearsDueCount'], 1, 'only 2026 was a full year of the register');
  const youngPackaging = run({ markets: [market('PL', { firstMadeAvailableOn: '2026-03-01' })], registerFacts: [fact('PL', { operationalFrom: '2025-01-01' })], statuses: [registered('PL', '2025-01-01')], reports: [] });
  assert.equal(youngPackaging['derived.eprReportingYearsDueCount'], 1, 'the packaging was not on this market in 2025');
});

// ---------------------------------------------------------------------------------------------------
// Article 44(12)

test('44(12): a change of a registration is notified (true) or open (null, never a failure); no registration, nothing to change', () => {
  const change = { operatorId: P1, countryCode: 'PL', changedOn: '2027-05-01', notifiedOn: null };
  const open = run({ statuses: [registered('PL')], changes: [change] });
  assert.equal(open['derived.eprRegisteredChangeCount'], 1);
  assert.equal(open['derived.eprRegisteredChangesNotified'], null);
  assert.equal(run({ statuses: [registered('PL')], changes: [{ ...change, notifiedOn: '2027-05-03' }] })['derived.eprRegisteredChangesNotified'], true);
  assert.equal(run({ statuses: [registered('PL')], changes: [{ ...change, notifiedOn: '2027-04-30' }] })['derived.eprRegisteredChangesNotified'], null, 'notified before the change is not a notification of it');
  const application = run({ statuses: [status('PL', 'applied')], changes: [change] });
  assert.equal(application['derived.eprRegisteredChangeCount'], 0, 'an application is not a registration');
  assert.equal(run({ statuses: [status('PL', null)], changes: [change] })['derived.eprRegisteredChangeCount'], null);
  assert.equal(run({ statuses: [registered('PL')], changes: [] })['derived.eprRegisteredChangeCount'], 0);
  assert.equal(run({ statuses: [registered('PL')], changes: [{ ...change, changedOn: '2027-12-01' }] })['derived.eprRegisteredChangeCount'], 0, 'a change dated after the assessment is not judged');
});

test('44(12) class 3: an unknown country next to a notified change is not PASS; a registered change in another country is not hidden', () => {
  const two = {
    markets: [market('PL'), market('DE')], references: [reference('PL'), reference('DE')], registerFacts: [fact('PL'), fact('DE')],
    changes: [
      { operatorId: P1, countryCode: 'PL', changedOn: '2027-05-01', notifiedOn: '2027-05-02' },
      { operatorId: P1, countryCode: 'DE', changedOn: '2027-05-01', notifiedOn: null },
    ],
  };
  const unknown = run({ ...two, statuses: [registered('PL')] });
  assert.equal(unknown['derived.eprRegisteredChangesNotified'], null);
  assert.equal(unknown['derived.eprRegisteredChangeCount'], 1);
});

// ---------------------------------------------------------------------------------------------------
// Register facts

test('registerStatus: the fact decides, with its own date', () => {
  assert.deepEqual(registerStatus(null, '2027-01-01'), { kind: 'unknown', from: null });
  assert.equal(registerStatus({ established: false, operationalFrom: null }, '2027-01-01').kind, 'absent');
  assert.equal(registerStatus({ established: true, operationalFrom: '2027-01-01' }, '2026-12-31').kind, 'not_yet');
  assert.equal(registerStatus({ established: true, operationalFrom: '2027-01-01' }, '2027-01-01').kind, 'operating');
  assert.equal(registerStatus({ established: true, operationalFrom: null }, '2027-01-01').kind, 'unknown');
  assert.equal(EU_MEMBER_STATES.length, 27);
  assert.ok(EU_MEMBER_STATES.includes('GR') && !EU_MEMBER_STATES.includes('EL') && !EU_MEMBER_STATES.includes('GB'));
});

// ---------------------------------------------------------------------------------------------------
// Article 44(8): the variant

test('44(8): below 10 t the simplified report (point 2), at 10 t and above point 1; unresolved quantities leave the variant open', () => {
  const indicator = (kg, value, reason = null) => ({ resolvedLowerBoundKg: kg, art44_8_lessThanTenTonnes: value, art44_8_reason: reason });
  const below = reportVariant({ year: 2026, countryCode: 'PL', indicator: indicator('9999.999000', true) });
  assert.equal(below.reportKind, 'annex_ix_part_b_point_2');
  assert.equal(below.thresholdSource, 'regulation');
  assert.equal(reportVariant({ year: 2026, countryCode: 'PL', indicator: indicator('10000.000000', false) }).reportKind, 'annex_ix_part_b_point_1');
  const open = reportVariant({ year: 2026, countryCode: 'PL', indicator: indicator('5.000000', null, 'unresolved_masses_present') });
  assert.equal(open.reportKind, null);
  assert.equal(open.reason, 'unresolved_masses_present');
  assert.equal(reportVariant({ year: 2026, countryCode: 'PL', indicator: null }).reportKind, null);
});

test('44(8): a Member State threshold can only lower the figure; "less than" is strict; the fact decides for its own year only', () => {
  const indicator = (kg, reason = null) => ({ resolvedLowerBoundKg: kg, art44_8_lessThanTenTonnes: true, art44_8_reason: reason });
  const fact5 = { thresholdTonnes: '5.000' };
  assert.equal(reportVariant({ year: 2026, countryCode: 'PL', indicator: indicator('4999.999000'), thresholdFact: fact5 }).reportKind, 'annex_ix_part_b_point_2');
  const atThreshold = reportVariant({ year: 2026, countryCode: 'PL', indicator: indicator('5000.000000'), thresholdFact: fact5 });
  assert.equal(atThreshold.reportKind, 'annex_ix_part_b_point_1', 'exactly 5 t is not less than 5 t');
  assert.equal(atThreshold.thresholdSource, 'member_state_fact');
  assert.equal(atThreshold.thresholdTonnes, '5.000');
  assert.equal(reportVariant({ year: 2026, countryCode: 'PL', indicator: indicator('100.000000', 'period_not_fully_covered'), thresholdFact: fact5 }).reportKind, null);
  assert.equal(reportVariant({ year: 2026, countryCode: 'PL', indicator: indicator('7000.000000', 'period_not_fully_covered'), thresholdFact: fact5 }).reportKind, 'annex_ix_part_b_point_1', 'above the lower threshold already, whatever is open');
  assert.throws(() => reportVariant({ year: 2026, countryCode: 'PL', indicator: indicator('1'), thresholdFact: { thresholdTonnes: '12' } }), { code: 'EPR_THRESHOLD_INVALID' });
  assert.throws(() => reportVariant({ year: 2026, countryCode: 'PL', indicator: indicator('1'), thresholdFact: { thresholdTonnes: '0' } }), { code: 'EPR_THRESHOLD_INVALID' });
});

// ---------------------------------------------------------------------------------------------------
// Annex IX against the text and against the existing columns

const normalise = (text) => text.replace(/[\u00a0\u2009\u202f]/gu, ' ').replace(/[\u2018\u2019]/gu, "'").replace(/\s+/gu, ' ').trim().toLowerCase();
const root = fileURLToPath(new URL('../../../', import.meta.url));
const sourcePath = process.env.OPENPPWR_REGULATION_TEXT || join(root, '_robocze', 'ppwr-2025-40-en.txt');

test('Annex IX: every quoted passage of Part A and Part B occurs in the Regulation text (when the text is present)', { skip: !existsSync(sourcePath) && 'the regulation text is not available' }, () => {
  const text = normalise(readFileSync(sourcePath, 'utf8'));
  const quotes = [...ANNEX_IX_PART_A.map((item) => item.quote), ANNEX_IX_PART_A_POINT_3.quote, ...ANNEX_IX_PART_B.point1.map((item) => item.quote), ...ANNEX_IX_PART_B.point2.map((item) => item.quote), ANNEX_IX_PART_B.point3.quote];
  for (const quote of quotes) assert.ok(text.includes(normalise(quote)), `not in the text: ${quote}`);
});

test('Annex IX: ids are unique; only the Annex\'s own "if any" and "if available" items are optional; new columns are exactly the ones no earlier migration held', () => {
  const ids = ANNEX_IX_PART_A.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ANNEX_IX_PART_A.filter((item) => !item.required).map((item) => item.id), ['a1a_brand_names', 'a1a_telephone']);
  const fresh = ANNEX_IX_PART_A.filter((item) => item.source.new).map((item) => item.source.column).sort();
  assert.deepEqual(fresh, [
    'contact_telephone', 'pro_country_code', 'pro_email', 'pro_mandate_reference', 'pro_place', 'pro_postal_code', 'pro_street_and_number', 'pro_telephone', 'pro_web_address',
    'representative_telephone', 'truth_statement_on',
  ]);
  // No new column duplicates a column of economic_operators: name, address, e-mail and web address stay where they are.
  assert.ok(ANNEX_IX_PART_A.filter((item) => item.source.table === 'economic_operators').every((item) => !item.source.new));
  for (const part of [ANNEX_IX_PART_B.point1, ANNEX_IX_PART_B.point2]) assert.equal(part.length, 4);
});

test('NULL inputs: an empty set of records leaves every input null with a named reason', () => {
  const result = computeRegistrationInputs({ at: AT });
  assert.ok(Object.values(result.inputs).every((value) => value === null));
  assert.equal(result.reasons[0].reason, 'no_market_recorded');
});

// ---------------------------------------------------------------------------------------------------
// Review findings: changes of another producer, a withdrawn market, the day of the agreement, a missing date

test('44(12): the changes of another producer of the same run are not this packaging\'s changes', () => {
  const otherChange = { operatorId: 'Q-2', countryCode: 'PL', changedOn: '2027-05-01', notifiedOn: null };
  const own = run({ statuses: [registered('PL')], changes: [otherChange] });
  assert.equal(own['derived.eprRegisteredChangeCount'], 0, 'the change belongs to producer Q-2, the packaging is linked to P1');
  // Negative control: the same change of the linked producer is counted.
  assert.equal(run({ statuses: [registered('PL')], changes: [{ ...otherChange, operatorId: P1 }] })['derived.eprRegisteredChangeCount'], 1);
});

test('44(4): a first making available without registration stays a violation after the market is withdrawn', () => {
  const withdrawn = market('PL', { firstMadeAvailableOn: '2029-03-01', withdrawnOn: '2030-01-01' });
  const inputs = run({ markets: [withdrawn], statuses: [status('PL', 'applied')], at: new Date('2031-01-01T00:00:00Z') });
  assert.equal(inputs['derived.eprMadeAvailableWhileUnregisteredCount'], 1);
  assert.equal(run({ markets: [withdrawn], statuses: [registered('PL', '2029-02-01')], at: new Date('2031-01-01T00:00:00Z') })['derived.eprMadeAvailableWhileUnregisteredCount'], 0);
});

test('44(4): an agreement with an organisation is read on the day of the first making available, not on the day of the assessment', () => {
  const pro = (from) => status('PL', 'applied', { fulfilmentMode: 'producer_responsibility_organisation', proAgreementValidFrom: from, proAgreementValidTo: null });
  const at = new Date('2031-01-01T00:00:00Z');
  const first = market('PL', { firstMadeAvailableOn: '2029-03-01' });
  assert.equal(run({ markets: [first], statuses: [pro('2030-06-01')], at })['derived.eprMadeAvailableWhileUnregisteredCount'], 1, 'the agreement began after the making available');
  assert.equal(run({ markets: [first], statuses: [pro('2029-01-01')], at })['derived.eprMadeAvailableWhileUnregisteredCount'], 0, 'control: an agreement in force on that day covers it');
});

test('44(2): without the date of the first making available the answer is not known, whatever the state', () => {
  const inputs = run({ markets: [market('PL', { firstMadeAvailableOn: null })], statuses: [status('PL', 'not_registered')] });
  assert.equal(inputs['derived.eprRegistrationNotAppliedCount'], null);
  assert.equal(run({ statuses: [status('PL', 'not_registered')] })['derived.eprRegistrationNotAppliedCount'], 1, 'control: with the date it is the violation');
});

test('44(2) registration number: a register recorded as not working leaves no gap, a missing record is not known, a missing number is not known', () => {
  const key = 'derived.eprRegisterOperatingRegistrationNumberMissingCount';
  const noRegister = run({ registerFacts: [fact('PL', { established: false })], statuses: [] });
  assert.equal(noRegister['derived.eprRegisterOperatingFirstMarketCount'], 0, 'outside the rule, so the rule is NOT_APPLICABLE');
  assert.equal(run({ registerFacts: [] })['derived.eprRegisterOperatingFirstMarketCount'], null, 'no record about the register: not known');
  assert.equal(run({ statuses: [status('PL', 'applied')] })[key], null, 'no number recorded');
  assert.equal(run({ statuses: [registered('PL')] })[key], 0);
  assert.equal(run({ statuses: [status('PL', 'applied')], references: [{ ...reference('PL'), registrationReference: 'REF-1' }] })[key], 0, 'a number on the packaging reference counts');
});
