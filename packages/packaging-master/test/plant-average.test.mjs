import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ART_7_2_APPLIES_FROM, RECYCLED_CONTENT_MINIMA, addMonths, computePlantYearAverage, computeRecycledContentActGate, derivePlantAverageInput, minimumPercent,
} from '../src/plant-average.mjs';

test('Article 7(2): the four 2040 figures are those of the text, each with its line', () => {
  const table = RECYCLED_CONTENT_MINIMA.art_7_2;
  assert.deepEqual(['contact_sensitive_pet', 'contact_sensitive_other_plastic', 'single_use_plastic_beverage_bottle', 'other_plastic'].map((key) => table[key].percent), [50, 25, 65, 65]);
  assert.deepEqual(['contact_sensitive_pet', 'contact_sensitive_other_plastic', 'single_use_plastic_beverage_bottle', 'other_plastic'].map((key) => table[key].line), [715, 717, 719, 721]);
  for (const entry of Object.values(table).filter((item) => typeof item.percent === 'number')) assert.ok(entry.quote.startsWith(`${entry.percent} %`), entry.quote);
  assert.equal(ART_7_2_APPLIES_FROM, '2040-01-01');
});

test('Article 7(1): the four 2030 figures are those of the text', () => {
  const table = RECYCLED_CONTENT_MINIMA.art_7_1;
  assert.deepEqual(['contact_sensitive_pet', 'contact_sensitive_other_plastic', 'single_use_plastic_beverage_bottle', 'other_plastic'].map((key) => table[key].percent), [30, 10, 30, 35]);
  assert.equal(minimumPercent('art_7_2', 'other_plastic'), 65);
  assert.equal(minimumPercent('art_7_2', 'no_such_category'), null);
  assert.equal(minimumPercent('art_9', 'other_plastic'), null);
});

test('addMonths keeps the day or clamps it to the last day of the month', () => {
  assert.equal(addMonths('2027-03-15', 36), '2030-03-15');
  assert.equal(addMonths('2027-02-28', 24), '2029-02-28');
  assert.equal(addMonths('2028-02-29', 12), '2029-02-28');
  assert.equal(addMonths('2027-11-30', 3), '2028-02-29');
  assert.equal(addMonths('not a date', 3), null);
});

test('the act gate: no act in force is UNKNOWN territory (null), never true and never false', () => {
  for (const paragraph of ['art_7_1', 'art_7_2']) {
    for (const act of [null, undefined, { enteredIntoForceOn: null }]) {
      const gate = computeRecycledContentActGate({ paragraph, act, at: new Date('2041-06-01T12:00:00Z') });
      assert.equal(gate.reached, null);
      assert.equal(gate.reason, 'implementing_act_not_in_force');
    }
  }
  assert.throws(() => computeRecycledContentActGate({ paragraph: 'art_7_3' }), /art_7_1 or art_7_2/u);
});

test('the act gate: art_7_1 is the later of 2030-01-01 and 3 years after the entry into force; art_7_2 the later of 2029-01-01 and 24 months', () => {
  const at = (day) => new Date(`${day}T12:00:00Z`);
  const early = { enteredIntoForceOn: '2026-12-31' };
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_1', act: early, at: at('2029-12-31') }).reached, null);
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_1', act: early, at: at('2030-01-01') }).reached, true);
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_1', act: early, at: at('2030-01-01') }).reachedOn, '2030-01-01');
  const late = { enteredIntoForceOn: '2028-06-15' };
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_1', act: late, at: at('2031-06-14') }).reached, null);
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_1', act: late, at: at('2031-06-15') }).reached, true);
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_2', act: early, at: at('2028-12-31') }).reached, null, 'before 2029-01-01');
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_2', act: early, at: at('2029-01-01') }).reached, true);
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_2', act: late, at: at('2030-06-14') }).reached, null);
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_2', act: late, at: at('2030-06-15') }).reached, true);
  assert.equal(computeRecycledContentActGate({ paragraph: 'art_7_2', act: late, at: at('2030-06-14') }).reason, 'before_date_set_by_act');
});

const profile = (extra = {}) => ({ category: 'other_plastic', annexIICategory: 1, plasticMassG: '10', recycledPlasticMassG: '4', ...extra });
const make = (packagingId, unitsProduced, plantCode = 'P1', calendarYear = 2040) => ({ packagingId, unitsProduced, plantCode, calendarYear });

test('the average is weighted by plastic mass times pieces and is exact', () => {
  // A: 1000 pieces, 10 g plastic, 4 g recycled -> 10000 / 4000. B: 3000 pieces, 5 g plastic, 3 g recycled -> 15000 / 9000.
  const result = computePlantYearAverage({
    plantCode: 'P1', calendarYear: 2040, production: [make('A', 1000), make('B', 3000)],
    profiles: { A: profile({ plasticMassG: '10', recycledPlasticMassG: '4' }), B: profile({ plasticMassG: '5', recycledPlasticMassG: '3' }) },
  });
  assert.equal(result.complete, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].weightedPlasticMassG, '25000');
  assert.equal(result.items[0].weightedRecycledMassG, '13000');
  assert.equal(result.items[0].averagePercent, '52.000000');
  assert.deepEqual(result.items[0].exact, { numerator: '13', denominator: '25' });
  assert.equal(result.items[0].units, '4000');
  assert.equal(result.informationOnly, true);
});

test('an unweighted mean of the two packagings (35 %) differs: the weighting matters', () => {
  const result = computePlantYearAverage({
    plantCode: 'P1', calendarYear: 2040, production: [make('A', 1), make('B', 99)],
    profiles: { A: profile({ plasticMassG: '10', recycledPlasticMassG: '10' }), B: profile({ plasticMassG: '10', recycledPlasticMassG: '0' }) },
  });
  assert.equal(result.items[0].averagePercent, '1.000000');
});

test('a packaging with no established mass is NAMED with its reason and is never counted as zero', () => {
  const result = computePlantYearAverage({
    plantCode: 'P1', calendarYear: 2040, production: [make('A', 100), make('B', 100)],
    profiles: { A: profile(), B: profile({ plasticMassG: null, recycledPlasticMassG: null, massReason: 'recycled_share_not_stated' }) },
  });
  assert.deepEqual(result.undetermined, [{ packagingId: 'B', reason: 'recycled_share_not_stated' }]);
  assert.equal(result.complete, false);
  assert.equal(result.items[0].complete, false, 'no average of the plant is complete while one packaging is undetermined');
  // Control: counting B as zero would have produced 4 / 20 = 20 %, a figure that looks complete and is not.
  assert.equal(result.items[0].averagePercent, '40.000000', 'the named packaging is left out of the group, not counted as zero');
});

test('a packaging without a profile, with an unestablished category, or with bad units is named; an excluded packaging is listed apart', () => {
  const result = computePlantYearAverage({
    plantCode: 'P1', calendarYear: 2040,
    production: [make('A', 10), make('M', 10), make('C', 10), make('U', 0), make('X', 10), make('T', '12abc')],
    profiles: { A: profile(), C: profile({ category: null, categoryReason: 'contact_sensitivity_not_established' }), X: profile({ category: 'excluded_no_plastic_part' }), U: profile(), T: profile() },
  });
  assert.deepEqual(result.undetermined.map((item) => `${item.packagingId}:${item.reason}`).sort(), [
    'C:contact_sensitivity_not_established', 'M:packaging_profile_missing', 'T:units_not_a_positive_whole_number', 'U:units_not_a_positive_whole_number',
  ]);
  assert.deepEqual(result.excluded, [{ packagingId: 'X', reason: 'excluded_no_plastic_part' }]);
});

test('other plants and other years do not enter the average', () => {
  const result = computePlantYearAverage({
    plantCode: 'P1', calendarYear: 2040, production: [make('A', 10), make('A', 90, 'P2'), make('A', 90, 'P1', 2039)], profiles: { A: profile() },
  });
  assert.equal(result.items[0].units, '10');
});

test('groups are per category and per Annex II category', () => {
  const result = computePlantYearAverage({
    plantCode: 'P1', calendarYear: 2040, production: [make('A', 10), make('B', 10), make('C', 10)],
    profiles: { A: profile(), B: profile({ annexIICategory: 2 }), C: profile({ category: 'single_use_plastic_beverage_bottle' }) },
  });
  assert.equal(result.items.length, 3);
});

test('the figure for a packaging: the lowest complete plant average; a recorded shortfall is not hidden by an unknown plant', () => {
  const plant = (plantCode, recycled, undetermined = false) => ({
    plantCode,
    result: computePlantYearAverage({
      plantCode, calendarYear: 2040, production: [make('A', 100, plantCode), ...(undetermined ? [make('Z', 1, plantCode)] : [])],
      profiles: { A: profile({ plasticMassG: '10', recycledPlasticMassG: recycled }) },
    }),
  });
  const base = { packagingId: 'A', category: 'other_plastic', annexIICategory: 1, thresholdPercent: 65 };
  assert.deepEqual(derivePlantAverageInput({ ...base, perPlant: [plant('P1', '7'), plant('P2', '6')] }), { value: 60, reason: null });
  assert.equal(derivePlantAverageInput({ ...base, perPlant: [plant('P1', '7'), plant('P2', '6', true)] }).value, null, 'P2 unknown, P1 at 70 % above the minimum of 65 %: unknown');
  assert.deepEqual(derivePlantAverageInput({ ...base, perPlant: [plant('P1', '5'), plant('P2', '9', true)] }), { value: 50, reason: null });
  assert.deepEqual(derivePlantAverageInput({ ...base, perPlant: [] }), { value: null, reason: 'no_plant_production_recorded' });
  assert.equal(derivePlantAverageInput({ ...base, perPlant: [plant('P1', '5', true)] }).reason, 'plant_average_not_established');
  assert.throws(() => derivePlantAverageInput({ ...base, thresholdPercent: undefined, perPlant: [] }), /thresholdPercent/u);
});
