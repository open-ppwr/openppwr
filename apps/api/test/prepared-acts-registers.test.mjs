// Unit tests of the registers of migrations 093 to 096 that need no database: what each register accepts and refuses before a
// row is written, the coercion of CSV cells, and the dry run of the beverage sales import. The database side (constraints, row
// level security, the empty dictionary) is `prepared-acts-registers.integration.test.mjs`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { art91Formats, homeCompostability, industrialCompostability, COMPOSTABILITY_BULK_REGISTERS, recordNoneOfTheFormats } from '../src/compostability-service.mjs';
import { manufacturingPlants, plantProduction, recycledOrigins, componentKinds, PLANT_BULK_REGISTERS } from '../src/recycled-content-plants-service.mjs';
import { beverageSales, finalDistributorFacts, importBeverageSalesCsv, transportAnnualUnits, REUSE_COUNT_BULK_REGISTERS } from '../src/reuse-counts-service.mjs';
import { packagingActAssessments } from '../src/act-criteria-service.mjs';
import { coerceCsvBody } from '../src/prepared-acts-kit.mjs';

const NOW = new Date('2027-06-01T12:00:00Z');
const refuses = (register, body, code) => assert.throws(() => register.parse(body, { now: NOW }), (error) => error.code === code, `${code} for ${JSON.stringify(body)}`);
const EVIDENCE = '11111111-1111-4111-8111-111111111111';

test('Article 9(1) formats: "none" is both false; one stated flag is enough; neither is refused', () => {
  assert.doesNotThrow(() => art91Formats.parse({ beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: false, statedOn: '2027-05-01' }, { now: NOW }));
  assert.doesNotThrow(() => art91Formats.parse({ stickyLabelFruitVegetables: true, statedOn: '2027-05-01' }, { now: NOW }));
  refuses(art91Formats, { statedOn: '2027-05-01' }, 'ART91_FORMAT_FIELD_REQUIRED');
  refuses(art91Formats, { stickyLabelFruitVegetables: 'false', statedOn: '2027-05-01' }, 'ART91_FORMAT_FIELD_INVALID');
  refuses(art91Formats, { stickyLabelFruitVegetables: false, statedOn: '2027-05-01', packagingId: 'x' }, 'ART91_FORMAT_FIELD_UNKNOWN');
  refuses(art91Formats, { stickyLabelFruitVegetables: false, statedOn: '2027-07-01' }, 'ART91_FORMAT_DATE_IN_FUTURE');
});

test('industrial composting: "compatible" needs the standard and the file; "not compatible" needs neither', () => {
  assert.doesNotThrow(() => industrialCompostability.parse({ compatible: false, statedOn: '2027-05-01' }, { now: NOW }));
  assert.doesNotThrow(() => industrialCompostability.parse({ compatible: true, standardReference: 'a standard', evidenceId: EVIDENCE, statedOn: '2027-05-01' }, { now: NOW }));
  refuses(industrialCompostability, { compatible: true, evidenceId: EVIDENCE, statedOn: '2027-05-01' }, 'INDUSTRIAL_COMPOSTABILITY_FIELD_REQUIRED');
  refuses(industrialCompostability, { compatible: true, standardReference: 'a standard', statedOn: '2027-05-01' }, 'INDUSTRIAL_COMPOSTABILITY_FIELD_REQUIRED');
  refuses(industrialCompostability, { statedOn: '2027-05-01' }, 'INDUSTRIAL_COMPOSTABILITY_FIELD_REQUIRED');
});

test('home composting needs a Member State code; a lower-case code is refused', () => {
  refuses(homeCompostability, { compatible: false, statedOn: '2027-05-01' }, 'HOME_COMPOSTABILITY_FIELD_REQUIRED');
  refuses(homeCompostability, { countryCode: 'de', compatible: false, statedOn: '2027-05-01' }, 'HOME_COMPOSTABILITY_FIELD_INVALID');
  assert.doesNotThrow(() => homeCompostability.parse({ countryCode: 'DE', compatible: false, statedOn: '2027-05-01' }, { now: NOW }));
});

test('plants: a code longer than 64 characters, a zero or fractional piece count and a year outside the range are refused', () => {
  refuses(manufacturingPlants, { plantCode: 'P'.repeat(65), countryCode: 'DE' }, 'MANUFACTURING_PLANT_FIELD_INVALID');
  assert.equal(manufacturingPlants.parse({ plantCode: ' P1 ', countryCode: 'DE' }, { now: NOW }).plantCode, 'P1', 'surrounding spaces are trimmed, never stored');
  refuses(manufacturingPlants, { plantCode: 'P1' }, 'MANUFACTURING_PLANT_FIELD_REQUIRED');
  assert.doesNotThrow(() => manufacturingPlants.parse({ plantCode: 'P 1', countryCode: 'DE' }, { now: NOW }));
  refuses(plantProduction, { plantCode: 'P1', calendarYear: 2040, unitsProduced: 0 }, 'PLANT_PRODUCTION_FIELD_INVALID');
  refuses(plantProduction, { plantCode: 'P1', calendarYear: 2040, unitsProduced: 1.5 }, 'PLANT_PRODUCTION_FIELD_INVALID');
  refuses(plantProduction, { plantCode: 'P1', calendarYear: 1999, unitsProduced: 10 }, 'PLANT_PRODUCTION_FIELD_INVALID');
  refuses(plantProduction, { plantCode: 'P1', calendarYear: 2040 }, 'PLANT_PRODUCTION_FIELD_REQUIRED');
  assert.doesNotThrow(() => plantProduction.parse({ plantCode: 'P1', calendarYear: 2040, unitsProduced: 1000 }, { now: NOW }));
});

test('component facts: only the two kinds; an origin names at least one country', () => {
  refuses(componentKinds, { componentKind: 'both', statedOn: '2027-05-01' }, 'COMPONENT_KIND_FIELD_INVALID');
  assert.doesNotThrow(() => componentKinds.parse({ componentKind: 'integrated', statedOn: '2027-05-01' }, { now: NOW }));
  refuses(recycledOrigins, { statedOn: '2027-05-01' }, 'RECYCLED_ORIGIN_FIELD_REQUIRED');
  assert.doesNotThrow(() => recycledOrigins.parse({ collectedCountry: 'PL', statedOn: '2027-05-01' }, { now: NOW }));
});

test('counts: negative or fractional pieces, a third decimal place beyond three, an unknown target or class are refused; zero is a statement', () => {
  const base = { countryCode: 'DE', calendarYear: 2030, target: 'art_29_1', reusableInSystemUnits: 0, otherUnits: 0 };
  assert.doesNotThrow(() => transportAnnualUnits.parse(base, { now: NOW }));
  refuses(transportAnnualUnits, { ...base, otherUnits: -1 }, 'TRANSPORT_ANNUAL_UNITS_FIELD_INVALID');
  refuses(transportAnnualUnits, { ...base, otherUnits: 2.5 }, 'TRANSPORT_ANNUAL_UNITS_FIELD_INVALID');
  refuses(transportAnnualUnits, { ...base, target: 'art_29_6' }, 'TRANSPORT_ANNUAL_UNITS_FIELD_INVALID');
  const sale = { countryCode: 'DE', calendarYear: 2030, beverageClass: 'alcoholic', measure: 'volume_litres', reusableInSystemQuantity: 10.5, otherQuantity: 0 };
  assert.doesNotThrow(() => beverageSales.parse(sale, { now: NOW }));
  refuses(beverageSales, { ...sale, otherQuantity: 0.0005 }, 'BEVERAGE_SALES_FIELD_INVALID');
  refuses(beverageSales, { ...sale, beverageClass: 'wine' }, 'BEVERAGE_SALES_FIELD_INVALID');
  refuses(beverageSales, { ...sale, reusableInSystemQuantity: -0.001 }, 'BEVERAGE_SALES_FIELD_INVALID');
  refuses(finalDistributorFacts, { calendarYear: 2030, statedOn: '2027-05-01' }, 'FINAL_DISTRIBUTOR_FACT_FIELD_REQUIRED');
  assert.doesNotThrow(() => finalDistributorFacts.parse({ calendarYear: 2030, salesAreaAtMost100M2: true, statedOn: '2027-05-01' }, { now: NOW }));
});

test('act assessment: only the seven provisions; the act id has the dictionary shape', () => {
  const body = { actId: 'ACT-IMPL-12-6-7', provision: 'art_12_1_material_label', criterionReference: 'Article 3 of the act', criterionMet: true, statedOn: '2027-05-01' };
  assert.doesNotThrow(() => packagingActAssessments.parse(body, { now: NOW }));
  refuses(packagingActAssessments, { ...body, provision: 'art_6_1' }, 'ACT_ASSESSMENT_FIELD_INVALID');
  refuses(packagingActAssessments, { ...body, actId: 'any act' }, 'ACT_ASSESSMENT_FIELD_INVALID');
  refuses(packagingActAssessments, { ...body, criterionMet: undefined }, 'ACT_ASSESSMENT_FIELD_REQUIRED');
});

test('a CSV cell is coerced only when it reads as the type; anything else is left for the register to refuse', () => {
  const body = coerceCsvBody({ a: 'true', b: 'No', c: 'maybe', d: '12', e: '12.5', f: '1.2345', g: '-3', h: '1e3' }, { booleans: ['a', 'b', 'c'], integers: ['d', 'e', 'g', 'h'], numbers: ['f'] });
  assert.deepEqual(body, { a: true, b: false, c: 'maybe', d: 12, e: '12.5', f: '1.2345', g: '-3', h: '1e3' });
});

test('bulk descriptors: the first column is packaging_id, every column has a field name the register knows', () => {
  const registers = { 'art91-formats': art91Formats, 'industrial-compostability': industrialCompostability, 'home-composting': homeCompostability, 'plant-production': plantProduction, 'transport-annual-units': transportAnnualUnits };
  for (const spec of [...COMPOSTABILITY_BULK_REGISTERS, ...PLANT_BULK_REGISTERS, ...REUSE_COUNT_BULK_REGISTERS]) {
    assert.equal(spec.columns[0].name, 'packaging_id', spec.key);
    const register = registers[spec.key];
    if (register === undefined) continue;
    const fields = register.fields.map((field) => field.name);
    for (const column of spec.columns.slice(1)) assert.ok(fields.includes(column.field), `${spec.key}: ${column.field}`);
    for (const field of register.fields) assert.ok(spec.columns.some((column) => column.field === field.name), `${spec.key} lacks ${field.name}`);
  }
});

test('beverage sales CSV: a file with a bad row is refused with the line numbers before the database is touched', async () => {
  const pool = { connect: async () => { throw new Error('the pool must not be used'); } };
  const header = 'country_code,calendar_year,beverage_class,measure,reusable_in_system_quantity,other_quantity';
  await assert.rejects(
    () => importBeverageSalesCsv(pool, {}, 'op', `${header}\nDE,2030,alcoholic,sales_units,10,90\nDE,2030,wine,sales_units,1,1\nDE,2030,alcoholic,volume_litres,-1,1\n`, { dryRun: false, now: NOW }),
    (error) => error.code === 'BULK_IMPORT_REJECTED' && error.rowErrorsTotal === 2 && error.rowErrors.map((item) => item.row).join() === '3,4',
  );
  await assert.rejects(() => importBeverageSalesCsv(pool, {}, 'op', 'country_code,unknown\nDE,1\n', { dryRun: true }), (error) => error.code === 'BULK_HEADER_INVALID');
});

test('"none of the formats" for several packagings refuses an empty list, a duplicate and an oversized list before any write', async () => {
  const pool = { connect: async () => { throw new Error('the pool must not be used'); } };
  for (const packagingIds of [[], ['A', 'A'], Array.from({ length: 201 }, (_, index) => `P${index}`), 'A', [''], [1]]) {
    await assert.rejects(() => recordNoneOfTheFormats(pool, {}, { packagingIds, statedOn: '2027-05-01' }), (error) => error.code === 'ART91_FORMAT_FIELD_INVALID');
  }
});

test('"none of the formats" with one file for several packagings is refused whole, before any write', async () => {
  const pool = { connect: async () => { throw new Error('the pool must not be used'); } };
  await assert.rejects(() => recordNoneOfTheFormats(pool, {}, { packagingIds: ['A', 'B'], statedOn: '2027-05-01', evidenceId: '00000000-0000-4000-8000-000000000001' }), (error) => error.code === 'ART91_FORMAT_FIELD_INVALID' && error.status === 422);
});

test('a plant code has no control character: NUL, tab and line break are refused, an ordinary code with national letters is kept (R4b-03)', () => {
  for (const code of ['A\u0000B', 'A\tB', 'A\nB', '\u0000', 'ABC\u0000', 'A\u007fB', 'A\u0085B']) {
    refuses(manufacturingPlants, { plantCode: code, countryCode: 'DE' }, 'MANUFACTURING_PLANT_FIELD_INVALID');
    refuses(plantProduction, { plantCode: code, calendarYear: 2030, unitsProduced: 1 }, 'PLANT_PRODUCTION_FIELD_INVALID');
  }
  for (const code of ['PLANT-1', 'Zakład Łódź 2', 'W 1']) assert.doesNotThrow(() => manufacturingPlants.parse({ plantCode: code, countryCode: 'DE' }, { now: NOW }), code);
});
