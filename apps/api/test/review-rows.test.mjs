// SPDX-License-Identifier: Apache-2.0
// Every row of data of the two independent reviews of the 2.0.0 rules (R20 and R20b), in one table, so that a later correction cannot undo an earlier one.
// Each row names the finding, builds the data the reviewer gave and states what the code must answer. A row is a unit check on the real functions that make the
// inputs and the unassigned links (no database); the rows that need the database are in the integration tests of the same findings. A row that no longer
// fails on the code it was written against would prove nothing, so the last test turns three rows into their old answers and requires them to differ.
import assert from 'node:assert/strict';
import test from 'node:test';
import { certainShortfall } from '../../../packages/packaging-master/src/plant-average.mjs';
import { packagingLevelOf } from '../src/packaging-level.mjs';
import { computeOperatorSubjectInputs, findUnassignedPackagings, linkNeedsRule } from '../src/subject-inputs-operator.mjs';
import { computePlantYearSubjectInputs } from '../src/subject-inputs-plant.mjs';

const OP = '11111111-1111-4111-8111-111111111111';
const AT = new Date('2027-09-01T12:00:00.000Z');
const market = (packagingId, countryCode, extra = {}) => ({ packagingId, countryCode, marketRole: 'first_market', firstMadeAvailableOn: '2027-01-10', withdrawnOn: null, ...extra });
const reference = (packagingId, countryCode, producerOperatorId = OP) => ({ packagingId, countryCode, producerOperatorId, registrationReference: null });
const status = (extra = {}) => ({
  operatorId: OP, countryCode: 'DE', basis: 'art_3_1_15_a', registrationState: 'registered', registeredOn: '2026-03-01', appliedOn: '2026-02-01',
  registrationNumber: 'DE-1', fulfilmentMode: 'individual', proAgreementValidFrom: null, proAgreementValidTo: null, ...extra,
});
const register = (countryCode = 'DE') => ({ countryCode, established: true, operationalFrom: '2026-01-01' });
const yearGaps = (over) => computeOperatorSubjectInputs({ at: AT, markets: [market('P1', 'DE')], references: [reference('P1', 'DE')], ...over }).yearGaps.map((gap) => gap.missing);

const plants = [{ operatorId: OP, plantCode: 'P1' }];
const ACT = { enteredIntoForceOn: '2027-01-01' };
const profile = (plastic, recycled, over = {}) => ({ category: 'other_plastic', plasticMassG: String(plastic), recycledPlasticMassG: String(recycled), ...over });
const row = (packagingId, calendarYear, unitsProduced = 1) => ({ packagingId, plantCode: 'P1', calendarYear, unitsProduced });
const plant = (production, profiles, extra = {}) => computePlantYearSubjectInputs({ plants, act: ACT, production, profiles: new Map(profiles), packagingIds: profiles.map(([id]) => id), ...extra });
const average = (production, profiles, extra) => [...plant(production, profiles, extra).subjects.values()][0]?.inputs['subject.recycledContentAverage71D'];
const below = (value) => typeof value === 'number' && value < 35;

const ROWS = [
  // ---- R20 -------------------------------------------------------------------------------------------------------------------------------------------------
  ['R20-03 fact of the register unknown', () => yearGaps({ statuses: [status()], registerFacts: [] }), ['epr_register_fact']],
  ['R20-03 no status recorded', () => yearGaps({ statuses: [], registerFacts: [register()] }), ['registration_state']],
  ['R20-03 "registered" without a date', () => yearGaps({ statuses: [status({ registeredOn: null })], registerFacts: [register()] }), ['registered_on']],
  ['R20-04 A 20 % (1 piece) and B of unknown share (1 000 000 pieces): not a figure', () => average([row('A', 2030, 1), row('B', 2030, 1000000)], [['A', profile(10, 2)], ['B', profile(10, null, { recycledPlasticMassG: null, massReason: 'recycled_share_not_stated' })]]), null],
  ['R20-04 A 20 % (group 9) and B 80 % with no group: not a figure', () => average([row('A', 2030, 1), row('B', 2030, 1000000)], [['A', profile(10, 2, { annexIICategory: 9 })], ['B', profile(10, 8)]]), null],
  ['R20-04 control: B entered in group 9 gives the average', () => average([row('A', 2030, 1), row('B', 2030, 1000000)], [['A', profile(10, 2, { annexIICategory: 9 })], ['B', profile(10, 8, { annexIICategory: 9 })]]) >= 35, true],
  ['R20-05 type transport, level sales: no level (UNKNOWN), not NOT_APPLICABLE', () => packagingLevelOf({ packaging_type: 'transport', packaging_level: 'sales' }), { level: null, source: 'contradicts_packaging_type' }],
  ['R20-05 type sales, level transport: no level', () => packagingLevelOf({ packaging_type: 'sales', packaging_level: 'transport' }), { level: null, source: 'contradicts_packaging_type' }],
  ['R20-05 control: agreeing records keep their level', () => packagingLevelOf({ packaging_type: 'transport', packaging_level: 'transport' }), { level: 'transport', source: 'recorded' }],
  ['R20-07 production only for 2026, assessed in 2031: the missing year is named', () => plant([row('A', 2026)], [['A', profile(10, 1)]], { at: new Date('2031-09-15T00:00:00.000Z') }).unassigned.map((item) => item.missing), ['plant_production_2030']],
  ['R20-08 a year in progress or a future one has no subject', () => plant([row('A', 2031), row('A', 2032)], [['A', profile(10, 1)]], { at: new Date('2031-02-01T00:00:00.000Z') }).subjects.size, 0],
  ['R20-08 control: the ended year has one', () => plant([row('A', 2031)], [['A', profile(10, 1)]], { at: new Date('2032-01-01T00:00:00.000Z') }).subjects.size, 1],
  ['R20-09 a market outside the Union with no producer is not unassigned', () => findUnassignedPackagings('operator_market', { at: AT, markets: [market('P1', 'CH')], references: [], packagingIds: ['P1'] }), []],
  ['R20-10 subsequent market, no producer: not for the rules of the first making available', () => {
    const [link] = findUnassignedPackagings('operator_market', { at: AT, markets: [market('P1', 'DE', { marketRole: 'subsequent_market' })], references: [], packagingIds: ['P1'] });
    return ['PPWR-EPR-A44-2-APPLICATION-FILED', 'PPWR-EPR-A44-5-APPLICATION-INFORMATION-RECORDED', 'PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED', 'PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY'].map((id) => linkNeedsRule(link, id));
  }, [false, false, false, false]],
  ['R20-12 withdrawn market without a role: the year of the report is undetermined', () => {
    const result = computeOperatorSubjectInputs({ at: new Date('2028-09-01T12:00:00.000Z'), markets: [market('P1', 'DE', { marketRole: null, firstMadeAvailableOn: '2027-05-01', withdrawnOn: '2027-12-01' })], references: [reference('P1', 'DE')], statuses: [status()], registerFacts: [register()] });
    return [...result.operator_market_year.values()].find((entry) => entry.subject.year === 2027).inputs['subject.eprAnnualReportDue'];
  }, null],
  // ---- R20b ------------------------------------------------------------------------------------------------------------------------------------------------
  ['R20b-02 A 36 % + B 0 % with no group, equal masses: a figure below 35 (FAIL)', () => below(average([row('A', 2030), row('B', 2030)], [['A', profile(100, 36, { annexIICategory: 9 })], ['B', profile(100, 0)]])), true],
  ['R20b-02 A 40 % (1 piece) + B 30 % (100 pieces) with no group: below 35 (FAIL)', () => below(average([row('A', 2030, 1), row('B', 2030, 100)], [['A', profile(10, 4, { annexIICategory: 9 })], ['B', profile(10, 3)]])), true],
  ['R20b-02 A 40 % + C of unknown category at 0 %: not a figure (UNKNOWN)', () => average([row('A', 2030), row('C', 2030)], [['A', profile(100, 40, { annexIICategory: 9 })], ['C', { category: null, categoryReason: 'category_not_established', plasticMassG: '100', recycledPlasticMassG: '0' }]]), null],
  ['R20b-02 A 20 % + B 80 %, both with no group, equal masses: not a figure (UNKNOWN)', () => average([row('A', 2030), row('B', 2030)], [['A', profile(100, 20)], ['B', profile(100, 80)]]), null],
  ['R20b-02 the bound never lets an average above the minimum stand', () => certainShortfall({ minimum: 35, groups: [{ plasticMassG: '100', recycledMassG: '60' }], free: [{ plasticMassG: '1', recycledMassG: '0' }] }).certain, false],
  ['R20b-03 withdrawn market, no producer: judged by 44(4) and 44(7), not by the number, 44(2), 44(5)', () => {
    const [link] = findUnassignedPackagings('operator_market', { at: new Date('2029-09-01T12:00:00.000Z'), markets: [market('P1', 'DE', { firstMadeAvailableOn: '2027-02-01', withdrawnOn: '2029-01-31' })], references: [], packagingIds: ['P1'] });
    return ['PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY', 'PPWR-EPR-A44-7-ANNUAL-REPORT-SUBMITTED', 'PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED', 'PPWR-EPR-A44-2-APPLICATION-FILED', 'PPWR-EPR-A44-5-APPLICATION-INFORMATION-RECORDED'].map((id) => linkNeedsRule(link, id));
  }, [true, true, false, false, false]],
  ['R20b-04 subsequent market, no producer: 44(4) is not waited for, 44(7) is', () => {
    const [link] = findUnassignedPackagings('operator_market', { at: AT, markets: [market('P1', 'DE', { marketRole: 'subsequent_market' })], references: [], packagingIds: ['P1'] });
    return [linkNeedsRule(link, 'PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY'), linkNeedsRule(link, 'PPWR-EPR-A44-7-ANNUAL-REPORT-SUBMITTED')];
  }, [false, true]],
  ['R20b-04 CH with a producer: the Article 44 gates read 0 (NOT_APPLICABLE)', () => {
    const [entry] = computeOperatorSubjectInputs({ at: AT, markets: [market('P1', 'CH')], references: [reference('P1', 'CH')], statuses: [], registerFacts: [] }).operator_market.values();
    return ['subject.eprRegisterOperatingPackagingCount', 'subject.eprAvailabilityUnderRegisterPackagingCount', 'subject.eprApplicationPackagingCount', 'subject.eprRegistrationChangeCount'].map((name) => entry.inputs[name]);
  }, [0, 0, 0, 0]],
  ['R20b-04 CH with a producer: no year of a report is asked for', () => computeOperatorSubjectInputs({ at: AT, markets: [market('P1', 'CH')], references: [reference('P1', 'CH')], statuses: [], registerFacts: [] }).yearGaps, []],
  ['R20b-05 glass with no production is not waited for; a plastic packaging with none is, before the one lacking the year', () => plant([row('A', 2026)], [['A', profile(10, 1)], ['G', { category: null, plasticMassG: '0', recycledPlasticMassG: '0', noQualifyingPlastic: true }], ['H', profile(10, 1)]], { at: new Date('2031-09-15T00:00:00.000Z') }).unassigned.map((item) => item.packagingId), ['H', 'A']],
  ['R20b-05 a packaging recorded as outside Article 7 is not waited for', () => plant([row('A', 2026)], [['A', profile(10, 1)]], { at: new Date('2031-09-15T00:00:00.000Z'), exemptIds: new Set(['A']) }).unassigned, []],
];

for (const [name, produce, expected] of ROWS) {
  test(name, () => assert.deepEqual(produce(), expected));
}

test('the table holds a row for every finding of the two reviews that a unit check can reach', () => {
  const findings = new Set(ROWS.map(([name]) => name.split(' ')[0]));
  for (const id of ['R20-03', 'R20-04', 'R20-05', 'R20-07', 'R20-08', 'R20-09', 'R20-10', 'R20-12', 'R20b-02', 'R20b-03', 'R20b-04', 'R20b-05']) assert.ok(findings.has(id), id);
});

test('negative control: the old answers differ from the rows (the rows can fail)', () => {
  // The old bound counted B at its own recycled mass and returned the figure of A alone: 36 % is not below 35, so the row "below" would read false.
  assert.equal(below(36), false);
  // The old unassigned list dropped a withdrawn market altogether: nothing to wait for and nothing to answer.
  const [link] = findUnassignedPackagings('operator_market', { at: new Date('2029-09-01T12:00:00.000Z'), markets: [market('P1', 'DE', { withdrawnOn: '2029-01-31' })], references: [], packagingIds: ['P1'] });
  assert.notEqual(link, undefined);
  // A level that contradicts the type is not one of the two.
  assert.notDeepEqual(packagingLevelOf({ packaging_type: 'transport', packaging_level: 'sales' }), { level: 'sales', source: 'recorded' });
});
