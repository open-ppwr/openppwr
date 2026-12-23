import assert from 'node:assert/strict';
import test from 'node:test';
import { REUSE_COUNTS_NOTICE, computeBeverageSales, computeFinalDistributorFacts, computeTransportUnits } from '../src/reuse-counts.mjs';

const unit = (extra = {}) => ({ id: `u${Math.random()}`, supersedesId: null, packagingId: 'P1', countryCode: 'DE', calendarYear: 2030, target: 'art_29_1', reusableInSystemUnits: 10, otherUnits: 30, ...extra });

test('pieces are added per year, target and country, and over the countries; no share is returned anywhere', () => {
  const result = computeTransportUnits({ rows: [
    unit({ id: 'a' }), unit({ id: 'b', packagingId: 'P2', reusableInSystemUnits: 5, otherUnits: 5 }), unit({ id: 'c', countryCode: 'PL', reusableInSystemUnits: 1, otherUnits: 2 }),
    unit({ id: 'd', target: 'art_29_5', reusableInSystemUnits: 7, otherUnits: 3 }),
  ] });
  assert.deepEqual(result.byCountry.map((cell) => `${cell.calendarYear}|${cell.target}|${cell.countryCode}|${cell.reusableInSystemUnits}|${cell.otherUnits}|${cell.totalUnits}|${cell.packagingCount}`), [
    '2030|art_29_1|DE|15|35|50|2', '2030|art_29_1|PL|1|2|3|1', '2030|art_29_5|DE|7|3|10|1',
  ]);
  assert.deepEqual(result.byYearAndTarget.map((total) => `${total.target}|${total.reusableInSystemUnits}|${total.otherUnits}|${total.totalUnits}|${total.countries.join(',')}`), ['art_29_1|16|37|53|DE,PL', 'art_29_5|7|3|10|DE']);
  const text = JSON.stringify(result);
  assert.ok(!/percent|share|ratio/iu.test(text.replace(REUSE_COUNTS_NOTICE, '')), 'no share, ratio or percentage key in the answer');
  assert.equal(result.informationOnly, true);
  assert.match(result.notice, /not equivalent units/u);
});

test('the sums are exact for numbers beyond a float (no rounding of pieces)', () => {
  const result = computeTransportUnits({ rows: [unit({ id: 'a', reusableInSystemUnits: '9007199254740993', otherUnits: '1' }), unit({ id: 'b', packagingId: 'P2', reusableInSystemUnits: '1', otherUnits: '0' })] });
  assert.equal(result.byCountry[0].reusableInSystemUnits, '9007199254740994');
  assert.equal(result.byCountry[0].totalUnits, '9007199254740995');
});

test('a year, a target or a country with no row is absent, never zero', () => {
  const result = computeTransportUnits({ rows: [unit({ id: 'a', calendarYear: 2031 })] });
  assert.deepEqual(result.byCountry.map((cell) => cell.calendarYear), [2031]);
  assert.equal(computeTransportUnits({ rows: [] }).byCountry.length, 0);
});

test('a zero is a recorded statement and stays a row; a corrected row replaces the one it names', () => {
  const zero = computeTransportUnits({ rows: [unit({ id: 'a', reusableInSystemUnits: 0, otherUnits: 0 })] });
  assert.equal(zero.byCountry[0].totalUnits, '0');
  const corrected = computeTransportUnits({ rows: [unit({ id: 'a', reusableInSystemUnits: 1 }), unit({ id: 'b', supersedesId: 'a', reusableInSystemUnits: 2, otherUnits: 3 })] });
  assert.equal(corrected.byCountry[0].reusableInSystemUnits, '2');
});

test('a row that cannot be read is named and not counted', () => {
  const result = computeTransportUnits({ rows: [unit({ id: 'a' }), unit({ id: 'bad', reusableInSystemUnits: -1 }), unit({ id: 'bad2', otherUnits: 1.5 }), unit({ id: 'bad3', target: 'art_29_9' })] });
  assert.deepEqual(result.notReadable.map((item) => item.id).sort(), ['bad', 'bad2', 'bad3']);
  assert.equal(result.byCountry[0].totalUnits, '40');
});

const sale = (extra = {}) => ({ id: `s${Math.random()}`, supersedesId: null, countryCode: 'DE', calendarYear: 2030, beverageClass: 'alcoholic', measure: 'sales_units', reusableInSystemQuantity: '10', otherQuantity: '90', ...extra });

test('beverages: classes are separate, the total over the classes is per country, year and measure, and a missing class is named, not zero', () => {
  const result = computeBeverageSales({ rows: [sale({ id: 'a' }), sale({ id: 'b', beverageClass: 'non_alcoholic', reusableInSystemQuantity: '5', otherQuantity: '5' }), sale({ id: 'c', measure: 'volume_litres', reusableInSystemQuantity: '0.1', otherQuantity: '0.2' })] });
  assert.equal(result.byClass.length, 3);
  const units = result.byCountryYearAndMeasure.find((total) => total.measure === 'sales_units');
  assert.deepEqual([units.reusableInSystemQuantity, units.otherQuantity, units.totalQuantity, units.classesMissing], ['15', '95', '110', []]);
  const litres = result.byCountryYearAndMeasure.find((total) => total.measure === 'volume_litres');
  assert.deepEqual([litres.reusableInSystemQuantity, litres.otherQuantity, litres.totalQuantity], ['0.1', '0.2', '0.3'], 'exact decimals');
  assert.deepEqual(litres.classesMissing, ['non_alcoholic']);
  assert.ok(!/percent|share|ratio/iu.test(JSON.stringify(result).replace(REUSE_COUNTS_NOTICE, '')));
});

test('beverages: litres and sales units are never added together; unreadable rows are named', () => {
  const result = computeBeverageSales({ rows: [sale({ id: 'a' }), sale({ id: 'b', measure: 'volume_litres' }), sale({ id: 'bad', otherQuantity: '-3' }), sale({ id: 'bad2', beverageClass: 'wine' })] });
  assert.equal(result.byCountryYearAndMeasure.length, 2);
  assert.deepEqual(result.notReadable.map((item) => item.id).sort(), ['bad', 'bad2']);
});

test('final distributor facts are listed as stated, with an unstated flag kept null', () => {
  const result = computeFinalDistributorFacts({ rows: [{ id: 'a', supersedesId: null, calendarYear: 2031, salesAreaAtMost100m2: true }, { id: 'b', supersedesId: null, calendarYear: 2030, salesAreaAtMost100m2: false }] });
  assert.deepEqual(result.items.map((item) => `${item.calendarYear}:${item.salesAreaAtMost100m2}`), ['2030:false', '2031:true']);
});
