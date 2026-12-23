import { isComponentIdentifier } from '../src/recycled-content-plants-service.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPackagingProfile } from '../src/recycled-content-plants-service.mjs';
import { computePlantYearAverage, derivePlantAverageInput } from '../../../packages/packaging-master/src/plant-average.mjs';

const line = (componentId, mass, isPlastic, recycledContentPct = null) => ({ componentId, quantityKind: 'mass', quantityBase: mass, componentMassG: null, isPlastic, polymerCode: isPlastic ? 'PP' : null, recycledContentPct, materialRecycledContentPct: null });
const profileOf = (lines, declaredMassG = 100) => buildPackagingProfile({ lines, declaredMassG, singleUseBeverageBottle: false, contactSensitivity: 'not_sensitive', annexIICategory: 1 });

test('Article 7(5)(b): a plastic part below 5 % of the unit weight is outside the plant average', () => {
  // Glass 60 g, PP 36 g with 35 % recycled content, PE 4 g with none: the PE part is 4 % of the unit and is left out.
  const profile = profileOf([line('glass', 60, false), line('pp', 36, true, 35), line('pe', 4, true, 0)]);
  assert.equal(profile.plasticMassG, 36);
  assert.equal(profile.recycledPlasticMassG, 12.6);
  const average = computePlantYearAverage({ plantCode: 'P1', calendarYear: 2031, production: [{ packagingId: 'a', plantCode: 'P1', calendarYear: 2031, unitsProduced: 10 }], profiles: { a: profile } });
  assert.equal(average.items[0].averageValue, 35);
  // Negative control: a plastic part of exactly 5 % counts.
  const five = profileOf([line('glass', 60, false), line('pp', 35, true, 35), line('pe', 5, true, 0)]);
  assert.equal(five.plasticMassG, 40);
});

test('Article 7(5)(b): a packaging whose plastic parts are all below 5 % is left out of the average, not counted as zero', () => {
  const profile = profileOf([line('glass', 97, false), line('pe', 3, true, 0)]);
  assert.equal(profile.noQualifyingPlastic, true);
  const average = computePlantYearAverage({ plantCode: 'P1', calendarYear: 2031, production: [{ packagingId: 'a', plantCode: 'P1', calendarYear: 2031, unitsProduced: 10 }], profiles: { a: profile } });
  assert.deepEqual(average.items, []);
  assert.equal(average.excluded.length, 1);
  assert.equal(average.complete, true);
});

test('a figure just below the threshold is not rounded up to it', () => {
  // 349.999997 g of 1000 g is 34.9999997 %: rounded to six places it reads 35.000000, which would meet the 35 % minimum.
  const profile = { category: 'other_plastic', categoryReason: null, plasticMassG: 1000, recycledPlasticMassG: 349.999997, massReason: null, annexIICategory: 1 };
  const result = computePlantYearAverage({ plantCode: 'P1', calendarYear: 2031, production: [{ packagingId: 'a', plantCode: 'P1', calendarYear: 2031, unitsProduced: 1 }], profiles: { a: profile } });
  const input = derivePlantAverageInput({ packagingId: 'a', category: 'other_plastic', annexIICategory: 1, perPlant: [{ result }], thresholdPercent: 35 });
  assert.ok(input.value < 35, `the compared figure is ${input.value}`);
  const exactly = computePlantYearAverage({ plantCode: 'P1', calendarYear: 2031, production: [{ packagingId: 'a', plantCode: 'P1', calendarYear: 2031, unitsProduced: 1 }], profiles: { a: { ...profile, recycledPlasticMassG: 350 } } });
  assert.equal(derivePlantAverageInput({ packagingId: 'a', category: 'other_plastic', annexIICategory: 1, perPlant: [{ result: exactly }], thresholdPercent: 35 }).value, 35, 'control: exactly 35 stays 35');
});

test('a component identifier with a control character is refused, an ordinary one is kept', () => {
  assert.equal(isComponentIdentifier('CMP-001/ä ß'), true);
  for (const bad of ['', 'a'.repeat(129), 'a\u0000b', 'a\nb', 'a\tb', 'a\u007fb', 'a\u2028b', null, 7]) assert.equal(isComponentIdentifier(bad), false, JSON.stringify(bad));
});
