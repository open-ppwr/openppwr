import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveCompostabilityInputs, deriveRecycledContentPlantInputs } from '../src/prepared-acts-inputs.mjs';
import { computePlantYearAverage } from '../src/plant-average.mjs';

test('nothing recorded gives null for every compostability input, never false or zero', () => {
  assert.deepEqual(deriveCompostabilityInputs({}), {
    'derived.art91FormatApplies': null, 'derived.industrialCompostingCompatibilityStated': null, 'derived.homeCompostingRequiredMarketCount': null,
    'derived.homeCompostingIncompatibleMarketCount': null, 'derived.compostabilityDocumentationComplete': null,
  });
});

test('recorded values pass through unchanged', () => {
  const inputs = deriveCompostabilityInputs({ format: { applies: true }, industrial: { stated: false }, home: { requiredMarketCount: 2, incompatibleMarketCount: 0 }, documentation: { complete: true } });
  assert.deepEqual(Object.values(inputs), [true, false, 2, 0, true]);
});

const result = (recycled) => computePlantYearAverage({
  plantCode: 'P1', calendarYear: 2040, production: [{ packagingId: 'A', plantCode: 'P1', calendarYear: 2040, unitsProduced: 100 }],
  profiles: { A: { category: 'other_plastic', annexIICategory: 1, plasticMassG: '10', recycledPlasticMassG: recycled } },
});

test('recycled content inputs: act not in force gives a null gate with the reason, and the average is still computed (information)', () => {
  const out = deriveRecycledContentPlantInputs({ paragraph: 'art_7_2', packagingId: 'A', category: 'other_plastic', annexIICategory: 1, perPlant: [{ plantCode: 'P1', result: result('6') }], act: null, at: new Date('2041-01-01T00:00:00Z') });
  assert.equal(out.inputs['derived.recycledContentActDateReached72'], null);
  assert.equal(out.reasons.gate, 'implementing_act_not_in_force');
  assert.equal(out.inputs['derived.recycledContentPlantYearAverageLowest72'], 60);
});

test('recycled content inputs: act in force and date reached opens the gate; the 7(1) and 7(2) gates are separate inputs', () => {
  const act = { enteredIntoForceOn: '2027-01-15' };
  const at = new Date('2041-01-01T00:00:00Z');
  const second = deriveRecycledContentPlantInputs({ paragraph: 'art_7_2', packagingId: 'A', category: 'other_plastic', annexIICategory: 1, perPlant: [{ plantCode: 'P1', result: result('7') }], act, at });
  assert.equal(second.inputs['derived.recycledContentActDateReached72'], true);
  assert.equal(second.inputs['derived.recycledContentPlantYearAverageLowest72'], 70);
  const first = deriveRecycledContentPlantInputs({ paragraph: 'art_7_1', packagingId: 'A', category: 'other_plastic', annexIICategory: 1, perPlant: [], act, at: new Date('2029-12-31T00:00:00Z') });
  assert.equal(first.inputs['derived.recycledContentActDateReached71'], null);
  assert.equal(first.reasons.gate, 'before_date_set_by_act');
  assert.equal(first.inputs['derived.recycledContentPlantYearAverageLowest'], null);
  assert.equal(first.reasons.average, 'no_plant_production_recorded');
});

test('an excluded or undecided category has no minimum and no average', () => {
  for (const category of [null, 'excluded_no_plastic_part']) {
    const out = deriveRecycledContentPlantInputs({ paragraph: 'art_7_2', packagingId: 'A', category, perPlant: [{ plantCode: 'P1', result: result('6') }], act: null });
    assert.equal(out.inputs['derived.recycledContentPlantYearAverageLowest72'], null);
  }
});
