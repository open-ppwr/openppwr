// SPDX-License-Identifier: Apache-2.0
// The inputs of one manufacturing plant in one year (unit test, no database).
import assert from 'node:assert/strict';
import test from 'node:test';
import { PLANT_SUBJECT_INPUT_NAMES, computePlantYearSubjectInputs, dutyReachedForYear, MISSING_PLANT_PRODUCTION } from '../src/subject-inputs-plant.mjs';

const OPERATOR = '11111111-1111-4111-8111-111111111111';
const plants = [{ operatorId: OPERATOR, plantCode: 'P1' }, { operatorId: OPERATOR, plantCode: 'P2' }];
const profile = (plastic, recycled, over = {}) => ({ category: 'other_plastic', plasticMassG: String(plastic), recycledPlasticMassG: String(recycled), ...over });
const row = (packagingId, plantCode, calendarYear, unitsProduced = 1) => ({ packagingId, plantCode, calendarYear, unitsProduced });
const ACT = { enteredIntoForceOn: '2027-01-01' };
const run = (over = {}) => computePlantYearSubjectInputs({ plants, act: ACT, ...over });
const only = (result) => [...result.subjects.values()];

test('two packagings at 20 % and 40 % in equal quantities give 30 % for the plant and year, with the method named', () => {
  const result = run({
    production: [row('A', 'P1', 2030, 100), row('B', 'P1', 2030, 100)],
    profiles: new Map([['A', profile(10, 2)], ['B', profile(10, 4)]]), packagingIds: ['A', 'B'],
  });
  const [entry] = only(result);
  assert.equal(result.subjects.size, 1);
  assert.equal(entry.inputs['subject.recycledContentPresentD'], true);
  assert.equal(entry.inputs['subject.recycledContentAverage71D'], 30);
  assert.match(entry.notice, /not the method of the implementing act of Article 7\(8\)/u);
  assert.deepEqual(entry.packagingIds, ['A', 'B']);
});

test('a plant with no production in a year has no subject; the same plant in another year has one', () => {
  const result = run({ production: [row('A', 'P1', 2031)], profiles: new Map([['A', profile(10, 3)]]), packagingIds: ['A'] });
  assert.deepEqual(only(result).map((entry) => `${entry.subject.plantCode}:${entry.subject.year}`), ['P1:2031']);
});

test('a packaging with no production row is named, never dropped and never given a plant', () => {
  const result = run({ production: [row('A', 'P1', 2030)], profiles: new Map([['A', profile(10, 3)]]), packagingIds: ['A', 'Z'] });
  assert.deepEqual(result.unassigned, [{ packagingId: 'Z', country: null, missing: MISSING_PLANT_PRODUCTION }]);
});

test('no act under Article 7(8): the duty input is null (UNKNOWN), never true', () => {
  const result = run({ act: null, production: [row('A', 'P1', 2030)], profiles: new Map([['A', profile(10, 1)]]), packagingIds: ['A'] });
  const [entry] = only(result);
  assert.equal(entry.inputs['subject.recycledContentDutyReached71'], null);
  assert.equal(entry.reasons['subject.recycledContentDutyReached71'], 'implementing_act_not_in_force');
  assert.equal(entry.inputs['subject.recycledContentDutyReached72'], false, 'before 2040 the second paragraph does not apply');
});

test('the duty year: before the date of the text false, from the date true, a year that straddles the act date null', () => {
  assert.equal(dutyReachedForYear({ paragraph: 71, year: 2029, act: ACT }).reached, false);
  assert.equal(dutyReachedForYear({ paragraph: 71, year: 2030, act: ACT }).reached, true);
  assert.equal(dutyReachedForYear({ paragraph: 71, year: 2031, act: { enteredIntoForceOn: '2029-06-01' } }).reached, false, '2032-06-01 is after the end of 2031');
  assert.equal(dutyReachedForYear({ paragraph: 71, year: 2031, act: { enteredIntoForceOn: '2029-06-01' } }).reason, 'year_before_the_date_of_the_act');
  assert.equal(dutyReachedForYear({ paragraph: 71, year: 2032, act: { enteredIntoForceOn: '2029-06-01' } }).reached, null);
  assert.equal(dutyReachedForYear({ paragraph: 71, year: 2032, act: { enteredIntoForceOn: '2029-06-01' } }).reason, 'the_date_of_the_act_falls_inside_the_year');
  assert.throws(() => dutyReachedForYear({ paragraph: 70, year: 2030, act: ACT }), TypeError);
});

test('an undetermined packaging makes the plant incomplete: no category is absent, and a shortfall no gap can lift stays recorded', () => {
  const production = [row('A', 'P1', 2030), row('U', 'P1', 2030)];
  // U: its plastic mass is known (10 g), its recycled share is not. At 100 % it would give (1 + 10) / 20 = 55 %, so the shortfall is not certain.
  const unknownShare = profile(10, null, { recycledPlasticMassG: null, massReason: 'recycled_share_not_stated' });
  const [entry] = only(run({ production, profiles: new Map([['A', profile(10, 1)], ['U', unknownShare]]), packagingIds: ['A', 'U'] }));
  assert.equal(entry.inputs['subject.recycledContentPresentA'], null, 'U could be of category A');
  assert.equal(entry.inputs['subject.recycledContentPresentD'], true);
  assert.equal(entry.inputs['subject.recycledContentAverage71D'], null, 'U could lift the average to the minimum');
  assert.deepEqual(entry.undetermined.map((item) => item.packagingId), ['U']);
  // a gap that cannot lift the average: 1 000 pieces at 1 % and one piece of unknown share
  const heavy = [row('A', 'P1', 2030, 1000), row('U', 'P1', 2030, 1)];
  const [shortfall] = only(run({ production: heavy, profiles: new Map([['A', profile(10, 0.1)], ['U', unknownShare]]), packagingIds: ['A', 'U'] }));
  assert.equal(shortfall.inputs['subject.recycledContentAverage71D'], 1, 'even with the gap at 100 % the group stays below 35 %');
  // a packaging of unknown mass has no bound
  const [noBound] = only(run({ production, profiles: new Map([['A', profile(10, 1)]]), packagingIds: ['A', 'U'] }));
  assert.equal(noBound.inputs['subject.recycledContentAverage71D'], null);
  // control: a known average above the minimum is not read while the plant is incomplete
  const high = only(run({ production, profiles: new Map([['A', profile(10, 9)], ['U', unknownShare]]), packagingIds: ['A', 'U'] }))[0];
  assert.equal(high.inputs['subject.recycledContentAverage71D'], null);
});

test('the review case, point (d), 2030: A at 20 % (1 piece) and B of unknown share (1 000 000 pieces) is UNKNOWN; with B entered at 80 % the average is read', () => {
  const unknownShare = profile(10, null, { recycledPlasticMassG: null, massReason: 'recycled_share_not_stated' });
  const production = [row('A', 'P1', 2030, 1), row('B', 'P1', 2030, 1000000)];
  const [before] = only(run({ production, profiles: new Map([['A', profile(10, 2)], ['B', unknownShare]]), packagingIds: ['A', 'B'] }));
  assert.equal(before.inputs['subject.recycledContentAverage71D'], null);
  // Review R20b-02, case 4: both at a known share but with no group of Table 1 of Annex II recorded, they may be two groups, and A alone is below the minimum: never a PASS on the pooled figure.
  const [grouplessBoth] = only(run({ production, profiles: new Map([['A', profile(10, 2)], ['B', profile(10, 8)]]), packagingIds: ['A', 'B'] }));
  assert.equal(grouplessBoth.inputs['subject.recycledContentAverage71D'], null, 'two packagings with no group recorded are not one group');
  const [after] = only(run({ production, profiles: new Map([['A', profile(10, 2, { annexIICategory: 9 })], ['B', profile(10, 8, { annexIICategory: 9 })]]), packagingIds: ['A', 'B'] }));
  assert.ok(after.inputs['subject.recycledContentAverage71D'] >= 35, 'the average with B at 80 %, both in group 9, is above the minimum');
});

test('the review case, group of Table 1 of Annex II: a packaging with no recorded group is not a group of its own', () => {
  const production = [row('A', 'P1', 2030, 1), row('B', 'P1', 2030, 1000000)];
  const withGroup = (id, plastic, recycled, group) => [id, profile(plastic, recycled, { annexIICategory: group })];
  const [before] = only(run({ production, profiles: new Map([withGroup('A', 10, 2, 9), withGroup('B', 10, 8, null)]), packagingIds: ['A', 'B'] }));
  assert.equal(before.inputs['subject.recycledContentAverage71D'], null, 'B could belong to the group of A');
  const [after] = only(run({ production, profiles: new Map([withGroup('A', 10, 2, 9), withGroup('B', 10, 8, 9)]), packagingIds: ['A', 'B'] }));
  assert.ok(after.inputs['subject.recycledContentAverage71D'] >= 35);
  // control: a packaging with no group that is too small to lift the group leaves the shortfall recorded
  const [certain] = only(run({ production: [row('A', 'P1', 2030, 1000000), row('B', 'P1', 2030, 1)], profiles: new Map([withGroup('A', 10, 2, 9), withGroup('B', 10, 8, null)]), packagingIds: ['A', 'B'] }));
  assert.equal(certain.inputs['subject.recycledContentAverage71D'], 20);
});

test('a packaging recorded as outside Article 7 is not in the average; a plant of it alone has no figure and no category', () => {
  const production = [row('A', 'P1', 2030), row('X', 'P1', 2030)];
  const profiles = new Map([['A', profile(10, 4)], ['X', profile(10, 0)]]);
  const [entry] = only(run({ production, profiles, exemptIds: new Set(['X']), packagingIds: ['A', 'X'] }));
  assert.equal(entry.inputs['subject.recycledContentAverage71D'], 40);
  const [alone] = only(run({ production: [row('X', 'P1', 2030)], profiles, exemptIds: new Set(['X']), packagingIds: ['X'] }));
  assert.equal(alone.inputs['subject.recycledContentPresentD'], false);
  assert.equal(alone.inputs['subject.recycledContentAverage71D'], null);
});

test('a production row of a plant the tenant does not hold makes no subject', () => {
  const result = run({ production: [row('A', 'P9', 2030)], profiles: new Map([['A', profile(10, 3)]]), packagingIds: ['A'] });
  assert.equal(result.subjects.size, 0);
  assert.equal(result.unassigned.length, 1);
});

test('every input of the kind is produced, and only those', () => {
  const [entry] = only(run({ production: [row('A', 'P1', 2030)], profiles: new Map([['A', profile(10, 3)]]), packagingIds: ['A'] }));
  assert.deepEqual(Object.keys(entry.inputs).sort(), [...PLANT_SUBJECT_INPUT_NAMES].sort());
});

test('the inputs of the module are exactly the contract inputs of the kind plant_year', async () => {
  const { readFileSync } = await import('node:fs');
  const contract = JSON.parse(readFileSync(new URL('../../../packages/rule-packages/src/rule-input-contract.json', import.meta.url), 'utf8'));
  const own = contract.inputs.filter((input) => (input.subjectKinds ?? []).includes('plant_year')).map((input) => input.name).sort();
  assert.deepEqual(own, [...PLANT_SUBJECT_INPUT_NAMES].sort());
});

test('the subject set of plant_year: supported with plant data, the stub without it', async () => {
  const { subjectSetPlantYear } = await import('../src/subject-sets.mjs');
  const plant = computePlantYearSubjectInputs({ plants, act: ACT, production: [row('A', 'P1', 2030)], profiles: new Map([['A', profile(10, 3)]]), packagingIds: ['A', 'Z'] });
  const set = subjectSetPlantYear({ packagings: [{ id: 'A' }, { id: 'Z' }], plant });
  assert.equal(set.supported, true);
  assert.deepEqual(set.subjects.map((item) => item.subject), [{ operatorId: OPERATOR, plantCode: 'P1', year: 2030 }]);
  assert.deepEqual(set.unassigned.map((item) => item.packagingId), ['Z']);
  const stub = subjectSetPlantYear({ packagings: [{ id: 'A' }] });
  assert.equal(stub.supported, false);
  assert.equal(stub.unassigned[0].missing, 'plant_year_subjects');
});

const AT_2031 = new Date('2031-09-15T00:00:00.000Z');

test('production recorded only for 2026, assessed in 2031: the packaging is named with the last ended year it lacks (2030), and the year before the duty is not named', () => {
  const production = [row('A', 'P1', 2026)];
  const profiles = new Map([['A', profile(10, 1)]]);
  const result = run({ production, profiles, packagingIds: ['A'], at: AT_2031 });
  assert.deepEqual(result.unassigned, [{ packagingId: 'A', country: null, missing: 'plant_production_2030' }]);
  // control: assessed before the first year of the duty nothing is missing
  assert.deepEqual(run({ production, profiles, packagingIds: ['A'], at: new Date('2027-06-01T00:00:00.000Z') }).unassigned, []);
  // control: production recorded for the last ended year leaves nothing missing (the year in progress is not asked for: R20b-05)
  assert.deepEqual(run({ production: [row('A', 'P1', 2030)], profiles, packagingIds: ['A'], at: AT_2031 }).unassigned, []);
  // R20b-05: glass or any packaging with no plastic part of 5 % or more, or one recorded as outside Article 7, is not waited for
  const glass = new Map([['G', { category: null, plasticMassG: '0', recycledPlasticMassG: '0', noQualifyingPlastic: true }]]);
  assert.deepEqual(run({ production, profiles: new Map([...profiles, ...glass]), packagingIds: ['A', 'G'], at: AT_2031 }).unassigned.map((item) => item.packagingId), ['A'], 'only A is named; glass with no production is not');
  assert.deepEqual(run({ production, profiles, exemptIds: new Set(['A']), packagingIds: ['A'], at: AT_2031 }).unassigned, [], 'an exempt packaging is not named either');
});

test('a year in progress or in the future is not assessed (no subject, so the review can be completed); the last ended year is read', () => {
  const profiles = new Map([['A', profile(10, 1)]]);
  const read = (year, at) => only(run({ production: [row('A', 'P1', year, 1)], profiles, packagingIds: ['A'], at }))[0];
  assert.equal(read(2031, new Date('2031-02-01T00:00:00.000Z')), undefined, 'in progress: no subject, so no result that no run could complete');
  assert.equal(read(2032, new Date('2031-02-01T00:00:00.000Z')), undefined, 'future');
  assert.equal(read(2031, new Date('2032-01-01T00:00:00.000Z')).inputs['subject.recycledContentAverage71D'], 10, 'ended');
  assert.equal(read(2031, null).inputs['subject.recycledContentAverage71D'], 10, 'no date given: as before');
});

// Review R20b-02: a figure above the minimum is a PASS only from a complete set of data; on incomplete data only a shortfall every completion keeps may stand.
test('R20b-02: A 36 % + B 0 % with no group recorded is a shortfall (FAIL), not the 36 % of A', () => {
  const group = (id, plastic, recycled, annex) => [id, profile(plastic, recycled, { annexIICategory: annex })];
  const input = (production, profiles) => only(run({ production, profiles: new Map(profiles), packagingIds: profiles.map(([id]) => id) }))[0].inputs['subject.recycledContentAverage71D'];
  const equal = [row('A', 'P1', 2030, 1), row('B', 'P1', 2030, 1)];
  const one = input(equal, [group('A', 100, 36, 9), group('B', 100, 0, null)]);
  assert.ok(typeof one === 'number' && one < 35, `18 % in the same group, 0 % in another: below 35, got ${one}`);
  const heavy = input([row('A', 'P1', 2030, 1), row('B', 'P1', 2030, 100)], [group('A', 10, 4, 9), group('B', 10, 3, null)]);
  assert.ok(typeof heavy === 'number' && heavy < 35, `A 40 % (1 piece) and B 30 % (100 pieces): below 35, got ${heavy}`);
  // A 40 % and C of undetermined category at 0 %: C may lie outside the category: UNKNOWN, never the 40 % of A.
  const undetermined = input(equal, [group('A', 100, 40, 9), ['C', { category: null, categoryReason: 'category_not_established', plasticMassG: '100', recycledPlasticMassG: '0' }]]);
  assert.equal(undetermined, null);
  // control: with every group recorded and the data complete the figure is read as before
  assert.equal(input(equal, [group('A', 100, 36, 9), group('B', 100, 0, 8)]), 0);
  assert.equal(input(equal, [group('A', 100, 40, 9), group('B', 100, 40, 9)]), 40);
});
