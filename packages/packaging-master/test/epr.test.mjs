// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ANNEX_II_CATEGORY_NUMBERS, ANNEX_IX_MATERIALS, computeAnnualStatement, computeEprRuleInputs, computeUnitComposition, coveredDays,
  csvCell, quoteCsvField, formatMass, mapMaterialFamily, parseCsv, parseDecimal, periodsOverlap, statementToCsvRows, STATEMENT_CSV_COLUMNS, toCsv,
} from '../src/epr.mjs';

const count = (componentId, massG, family, quantityBase = 1) => ({ componentId, quantityKind: 'count', quantityBase, componentMassG: massG, materialFamily: family, isPlastic: null });
const row = (id, packagingId, countryCode, periodStart, periodEnd, quantity, quantityUnit = 'piece', source = 'erp_extract') => ({ id, packagingId, countryCode, periodStart, periodEnd, quantity, quantityUnit, source });

// The hand-computed example. P1: one unit = 10 g paper + 2.5 g plastic. P2: 8 g glass + 2 g aluminium, quantity stated in kg.
const PACKAGING = {
  P1: { lines: [count('A', '10', 'paper'), count('B', '2.5', 'plastic')], annexIICategory: 3 },
  P2: { lines: [count('C', '8', 'glass'), count('D', '2', 'aluminium')], annexIICategory: 1 },
};
const QUANTITIES = [
  row('q1', 'P1', 'DE', '2026-01-01', '2026-06-30', '10000.000'),
  row('q2', 'P1', 'DE', '2026-07-01', '2026-12-31', '5000'),
  row('q3', 'P1', 'FR', '2026-01-01', '2026-12-31', '2000'),
  row('q4', 'P2', 'DE', '2026-01-01', '2026-12-31', '100', 'kg'),
];

const cellOf = (statement, country, material, category) => statement.rows.find((item) => item.countryCode === country && item.materialGroup === material && item.annexIICategory === category);

test('the annual statement equals the hand-computed example, in kg and in t', () => {
  const statement = computeAnnualStatement({ year: 2026, quantities: QUANTITIES, packaging: PACKAGING });
  // DE: P1 15 000 units -> paper 150 000 g = 150 kg, plastic 37 500 g = 37.5 kg; P2 100 kg -> glass 80 kg, aluminium 20 kg.
  assert.deepEqual(cellOf(statement, 'DE', 'paper_cardboard', 3), { countryCode: 'DE', materialGroup: 'paper_cardboard', annexIICategory: 3, massKg: '150.000000', massT: '0.150000000', quantityRows: 2 });
  assert.equal(cellOf(statement, 'DE', 'plastic', 3).massKg, '37.500000');
  assert.equal(cellOf(statement, 'DE', 'plastic', 3).massT, '0.037500000');
  assert.equal(cellOf(statement, 'DE', 'glass', 1).massKg, '80.000000');
  assert.equal(cellOf(statement, 'DE', 'aluminium', 1).massKg, '20.000000');
  // FR: 2 000 units -> paper 20 kg, plastic 5 kg.
  assert.equal(cellOf(statement, 'FR', 'paper_cardboard', 3).massKg, '20.000000');
  assert.equal(cellOf(statement, 'FR', 'plastic', 3).massKg, '5.000000');
  // Totals: DE 150 + 37.5 + 80 + 20 = 287.5 kg = 0.2875 t; FR 25 kg.
  const de = statement.totalsByCountry.find((item) => item.countryCode === 'DE');
  assert.deepEqual([de.massKg, de.massT], ['287.500000', '0.287500000']);
  assert.equal(statement.totalsByCountry.find((item) => item.countryCode === 'FR').massKg, '25.000000');
  // The same grand total through the other two views.
  const sum = (items) => items.filter((item) => item.countryCode === 'DE').reduce((total, item) => total + Number(item.massKg), 0);
  assert.equal(sum(statement.byMaterial), 287.5);
  assert.equal(sum(statement.byCategory), 287.5);
  assert.equal(statement.unresolved.length, 0);
  assert.equal(statement.complete, true);
  assert.equal(statement.format, 'openppwr-epr-working-format-1');
  assert.match(statement.notice.en, /Article 44\(14\)/u);
  assert.match(statement.notice.de, /REQUIRES HUMAN DE REGULATORY REVIEW/u);
});

test('a quantity without an approved BOM, a line without mass or a volume line is UNRESOLVED with a reason, never zero', () => {
  const packaging = {
    ...PACKAGING,
    NOBOM: { lines: null, annexIICategory: null },
    EMPTY: { lines: [], annexIICategory: null },
    VOL: { lines: [count('A', '10', 'paper'), { componentId: 'V', quantityKind: 'volume', quantityBase: '5', componentMassG: '1', materialFamily: 'plastic', isPlastic: null }], annexIICategory: null },
    NOMASS: { lines: [count('A', '10', 'paper'), count('X', null, 'glass')], annexIICategory: null },
    NOUNIT: { lines: [{ componentId: 'U', quantityKind: null, quantityBase: null, componentMassG: '3', materialFamily: 'paper', isPlastic: null }], annexIICategory: null },
    METAL: { lines: [count('M', '4', 'metal')], annexIICategory: null },
  };
  const quantities = [
    row('a', 'NOBOM', 'DE', '2026-01-01', '2026-12-31', '100'),
    row('b', 'EMPTY', 'DE', '2026-01-01', '2026-12-31', '100'),
    row('c', 'VOL', 'DE', '2026-01-01', '2026-12-31', '100'),
    row('d', 'NOMASS', 'DE', '2026-01-01', '2026-12-31', '100'),
    row('e', 'NOUNIT', 'DE', '2026-01-01', '2026-12-31', '100'),
    row('f', 'METAL', 'DE', '2026-01-01', '2026-12-31', '100'),
    row('g', 'NOBOM', 'DE', '2026-01-01', '2026-12-31', '5', 'kg'),
  ];
  // Each packaging has its own, so the periods of one do not overlap another's.
  const statement = computeAnnualStatement({ year: 2026, quantities, packaging });
  const reasonOf = (quantityId, componentId = undefined) => statement.unresolved.filter((item) => item.quantityId === quantityId && (componentId === undefined || item.componentId === componentId)).map((item) => item.reason);
  assert.deepEqual(reasonOf('a'), ['bom_not_approved']);
  assert.deepEqual(reasonOf('b'), ['bom_has_no_lines']);
  assert.deepEqual(reasonOf('c', 'V'), ['volume_line_without_density']);
  assert.deepEqual(reasonOf('d', 'X'), ['line_mass_missing']);
  assert.deepEqual(reasonOf('e'), ['line_unit_not_stated']);
  // "metal" is steel or aluminium: the mass is known (4 g x 100 = 0.4 kg), the material is not.
  const metal = statement.unresolved.find((item) => item.quantityId === 'f');
  assert.equal(metal.reason, 'material_family_unmapped');
  assert.equal(metal.knownMassKg, '0.400000');
  assert.deepEqual(reasonOf('g'), ['bom_not_approved']);
  // What did resolve (the paper lines of VOL and NOMASS: 100 x 10 g = 1 kg each) is counted; nothing unresolved is added as 0.
  const paper = statement.byMaterial.find((item) => item.materialGroup === 'paper_cardboard');
  assert.equal(paper.massKg, '2.000000');
  assert.equal(statement.complete, false);
  assert.ok(statement.unresolved.every((item) => item.reason));
});

test('Article 44(8) and 29(13) indicators: true, false or null with the reason, as information', () => {
  const below = computeAnnualStatement({ year: 2026, quantities: QUANTITIES, packaging: PACKAGING });
  const de = below.indicators.find((item) => item.countryCode === 'DE');
  assert.equal(de.art44_8_lessThanTenTonnes, true);
  assert.equal(de.art29_13_atMostOneThousandKg, true);
  // 287.5 kg is a floor when something is unresolved: below the limits is then not determinable.
  const open = computeAnnualStatement({ year: 2026, quantities: [...QUANTITIES, row('z', 'GONE', 'DE', '2026-01-01', '2026-12-31', '10')], packaging: PACKAGING });
  const deOpen = open.indicators.find((item) => item.countryCode === 'DE');
  assert.equal(deOpen.art44_8_lessThanTenTonnes, null);
  assert.equal(deOpen.art44_8_reason, 'unresolved_masses_present');
  // A period that does not cover the year is also not determinable.
  const partial = computeAnnualStatement({ year: 2026, quantities: [row('p', 'P1', 'DE', '2026-01-01', '2026-03-31', '100')], packaging: PACKAGING });
  assert.equal(partial.indicators[0].art44_8_lessThanTenTonnes, null);
  assert.equal(partial.indicators[0].art44_8_reason, 'period_not_fully_covered');
  assert.equal(partial.complete, false);
  // Already above a limit with items unresolved: the answer is false, because unresolved masses only add.
  const big = computeAnnualStatement({ year: 2026, quantities: [row('b1', 'P1', 'DE', '2026-01-01', '2026-12-31', '1000000'), row('b2', 'GONE', 'DE', '2026-01-01', '2026-12-31', '1')], packaging: PACKAGING });
  // 1 000 000 units x 12.5 g = 12 500 kg > 10 t and > 1 000 kg.
  assert.equal(big.indicators[0].art44_8_lessThanTenTonnes, false);
  assert.equal(big.indicators[0].art29_13_atMostOneThousandKg, false);
  // Boundaries: exactly 10 t is NOT "less than 10 tonnes"; exactly 1 000 kg IS "not more than 1 000 kg".
  const ten = computeAnnualStatement({ year: 2026, quantities: [row('t', 'P1', 'DE', '2026-01-01', '2026-12-31', '800000')], packaging: PACKAGING });
  assert.equal(ten.totalsByCountry[0].massKg, '10000.000000');
  assert.equal(ten.indicators[0].art44_8_lessThanTenTonnes, false);
  const thousand = computeAnnualStatement({ year: 2026, quantities: [row('t', 'P1', 'DE', '2026-01-01', '2026-12-31', '80000')], packaging: PACKAGING });
  assert.equal(thousand.totalsByCountry[0].massKg, '1000.000000');
  assert.equal(thousand.indicators[0].art29_13_atMostOneThousandKg, true);
});

test('arithmetic is exact: no floating point drift, rounding only when an aggregate is written out', () => {
  // 0.1 g x 3 units, three times: 0.9 g. A float sum would give 0.30000000000000004 on the way.
  const packaging = { F: { lines: [count('A', '0.1', 'glass')], annexIICategory: null } };
  const quantities = [row('1', 'F', 'DE', '2026-01-01', '2026-01-31', '3'), row('2', 'F', 'DE', '2026-02-01', '2026-02-28', '3'), row('3', 'F', 'DE', '2026-03-01', '2026-03-31', '3')];
  const statement = computeAnnualStatement({ year: 2026, quantities, packaging });
  assert.equal(statement.rows[0].massKg, '0.000900');
  assert.equal(statement.rows[0].massT, '0.000000900');
  assert.deepEqual(formatMass(5n * 10n ** 11n), { kg: '0.000001', t: '0.000000001' }); // 0.5 mg rounds up to 1 mg
  assert.deepEqual(formatMass(4n * 10n ** 11n), { kg: '0.000000', t: '0.000000000' });
  assert.equal(parseDecimal('1.23456789', 6), null); // more decimals than the scale is refused, not truncated
  assert.equal(parseDecimal('1.230000', 6), 1230000n);
  assert.equal(parseDecimal(0.1, 6), 100000n);
  assert.equal(parseDecimal('abc', 3), null);
});

test('a recorded zero adds nothing and is not unresolved; another year and another country are excluded', () => {
  const statement = computeAnnualStatement({
    year: 2026, countryCode: 'DE', packaging: PACKAGING,
    quantities: [row('zero', 'P1', 'DE', '2026-01-01', '2026-12-31', '0'), row('old', 'P1', 'DE', '2025-01-01', '2025-12-31', '999'), row('fr', 'P1', 'FR', '2026-01-01', '2026-12-31', '999')],
  });
  assert.equal(statement.rows.length, 0);
  assert.equal(statement.unresolved.length, 0);
  assert.equal(statement.quantityRowsUsed, 1);
  assert.throws(() => computeAnnualStatement({ year: 1999 }), (error) => error.code === 'EPR_YEAR_INVALID');
});

test('estimates are flagged', () => {
  const statement = computeAnnualStatement({ year: 2026, quantities: [row('e', 'P1', 'DE', '2026-01-01', '2026-12-31', '10', 'piece', 'estimate')], packaging: PACKAGING });
  assert.equal(statement.includesEstimates, true);
  assert.equal(computeAnnualStatement({ year: 2026, quantities: QUANTITIES, packaging: PACKAGING }).includesEstimates, false);
});

test('materials: the seven of Annex IX and an explicit refusal to guess', () => {
  assert.equal(ANNEX_IX_MATERIALS.length, 7);
  assert.equal(ANNEX_II_CATEGORY_NUMBERS.length, 22);
  assert.deepEqual(mapMaterialFamily('Paper'), { material: 'paper_cardboard', reason: null });
  assert.deepEqual(mapMaterialFamily('paper/cardboard'), { material: 'paper_cardboard', reason: null });
  assert.deepEqual(mapMaterialFamily('Aluminum'), { material: 'aluminium', reason: null });
  assert.deepEqual(mapMaterialFamily('steel'), { material: 'ferrous_metal', reason: null });
  assert.deepEqual(mapMaterialFamily('textile'), { material: 'other', reason: null });
  assert.deepEqual(mapMaterialFamily('metal'), { material: null, reason: 'material_family_unmapped' });
  assert.deepEqual(mapMaterialFamily('composite'), { material: null, reason: 'material_family_unmapped' });
  assert.deepEqual(mapMaterialFamily('', null), { material: null, reason: 'material_family_unmapped' });
  assert.deepEqual(mapMaterialFamily('composite', true), { material: 'plastic', reason: null }); // stated plastic
  assert.deepEqual(mapMaterialFamily('paper', true), { material: null, reason: 'material_family_conflict' });
  assert.deepEqual(mapMaterialFamily('plastic', false), { material: null, reason: 'material_family_conflict' });
});

test('mass lines count as grams, and the composition is not complete with one unknown line', () => {
  const composition = computeUnitComposition([{ componentId: 'M', quantityKind: 'mass', quantityBase: '7.5', componentMassG: null, materialFamily: 'wood', isPlastic: null }]);
  assert.equal(composition.unitMassGs, 7500000n * 10n ** 6n);
  const partial = computeUnitComposition([count('A', '1', 'paper'), count('B', null, 'paper')]);
  assert.equal(partial.unitMassGs, null);
  assert.equal(partial.reason, 'line_mass_missing');
  assert.equal(computeUnitComposition(null).reason, 'bom_not_approved');
});

test('periods overlap on shared days, and coverage counts the union of days', () => {
  assert.equal(periodsOverlap({ periodStart: '2026-01-01', periodEnd: '2026-06-30' }, { periodStart: '2026-06-30', periodEnd: '2026-12-31' }), true);
  assert.equal(periodsOverlap({ periodStart: '2026-01-01', periodEnd: '2026-06-30' }, { periodStart: '2026-07-01', periodEnd: '2026-12-31' }), false);
  assert.deepEqual(coveredDays([{ periodStart: '2026-01-01', periodEnd: '2026-06-30' }, { periodStart: '2026-07-01', periodEnd: '2026-12-31' }], 2026), { coveredDays: 365, daysInYear: 365 });
  assert.equal(coveredDays([{ periodStart: '2026-01-01', periodEnd: '2026-03-31' }, { periodStart: '2026-03-01', periodEnd: '2026-04-30' }], 2026).coveredDays, 120);
  assert.equal(coveredDays([], 2028).daysInYear, 366);
});

// ---------------------------------------------------------------------------------------------------
// CSV

test('csv: RFC 4180 quoting and CRLF', () => {
  const csv = toCsv([{ key: 'a', header: 'a' }, { key: 'b', header: 'b' }], [{ a: 'x,y', b: 'say "hi"' }, { a: 'two\nlines', b: null }]);
  assert.equal(csv, 'a,b\r\n"x,y","say ""hi"""\r\n"two\nlines",\r\n');
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.records.map((record) => record.fields), [['a', 'b'], ['x,y', 'say "hi"'], ['two\nlines', '']]);
});

test('csv: a cell a spreadsheet would run as a formula is neutralised, a plain number is not', () => {
  for (const hostile of ['=1+1', '+1', '-1+1', '@SUM(A1)', '\t=1', '\r=1']) assert.ok(csvCell(hostile).replace(/^"/u, '').startsWith("'"), hostile);
  assert.equal(csvCell('=HYPERLINK("http://example.invalid")'), `"'=HYPERLINK(""http://example.invalid"")"`);
  assert.equal(csvCell('12.500000', { numeric: true }), '12.500000');
  assert.equal(csvCell('-5', { numeric: true }), "'-5"); // a numeric column that is not a plain number is guarded too
  assert.equal(csvCell('safe'), 'safe');
  assert.equal(csvCell(null), '');
  // End to end: a packaging id typed as a formula comes out as text.
  const statement = computeAnnualStatement({ year: 2026, quantities: [row('u', '=cmd|calc', 'DE', '2026-01-01', '2026-12-31', '1')], packaging: {} });
  const out = toCsv(STATEMENT_CSV_COLUMNS, statementToCsvRows(statement));
  assert.ok(out.includes("'=cmd|calc"));
  assert.ok(!/(^|,)=cmd/u.test(out));
});

test('csv: the reader refuses malformed input and keeps record numbers', () => {
  assert.deepEqual(parseCsv('a,"b').errors.map((error) => error.code), ['CSV_UNTERMINATED_QUOTE']);
  assert.deepEqual(parseCsv('a,"b"x\n').errors.map((error) => error.code), ['CSV_TEXT_AFTER_QUOTE']);
  assert.deepEqual(parseCsv('a,b"c\n').errors.map((error) => error.code), ['CSV_QUOTE_IN_UNQUOTED_FIELD']);
  assert.equal(parseCsv('x'.repeat(10) + '\n', { maxFieldLength: 5 }).errors[0].code, 'CSV_FIELD_TOO_LONG');
  assert.equal(parseCsv('a\nb\nc\nd\n', { maxRecords: 2 }).errors[0].code, 'CSV_TOO_MANY_RECORDS');
  const parsed = parseCsv('\uFEFFh1,h2\r\n\r\n1,2\r\n"3\n4",5');
  assert.deepEqual(parsed.records.map((record) => [record.line, record.fields]), [[1, ['h1', 'h2']], [3, ['1', '2']], [4, ['3\n4', '5']]]);
});

// ---------------------------------------------------------------------------------------------------
// Inputs of the draft rules

const PRODUCER = 'op-1';
const MARKETS = [{ countryCode: 'DE', marketRole: 'first_market', withdrawnOn: null }, { countryCode: 'FR', marketRole: 'subsequent_market', withdrawnOn: null }];
const REFS = [{ countryCode: 'DE', producerOperatorId: PRODUCER, registrationReference: null }];
const AT = new Date('2026-12-22T00:00:00Z');
const DE_ONLY = [MARKETS[0]]; // one market with its producer linked: a market without a linked producer is an unknown, which has its own tests below

test('rule inputs, Article 44: a missing registration number is UNKNOWN (null), a recorded one is 0, never a positive count', () => {
  const missing = computeEprRuleInputs({ markets: MARKETS, references: REFS, statuses: [], at: AT });
  assert.equal(missing.inputs['derived.eprFirstMarketCount'], 1);
  assert.equal(missing.inputs['derived.eprFirstMarketRegistrationMissingCount'], null);
  assert.ok(missing.reasons.some((reason) => reason.reason === 'no_registration_number_recorded' && reason.countryCode === 'DE'));
  const recorded = computeEprRuleInputs({ markets: MARKETS, references: REFS, statuses: [{ operatorId: PRODUCER, countryCode: 'DE', basis: 'art_3_1_15_b', registrationNumber: 'DE-123' }], at: AT });
  assert.equal(recorded.inputs['derived.eprFirstMarketRegistrationMissingCount'], 0);
  // A number on the packaging's own EPR reference counts as well.
  const byReference = computeEprRuleInputs({ markets: MARKETS, references: [{ countryCode: 'DE', producerOperatorId: null, registrationReference: 'REF-1' }], at: AT });
  assert.equal(byReference.inputs['derived.eprFirstMarketRegistrationMissingCount'], 0);
  // No market with a stated role: not determinable, not "zero first markets".
  const unstated = computeEprRuleInputs({ markets: [{ countryCode: 'DE', marketRole: null, withdrawnOn: null }], at: AT });
  assert.equal(unstated.inputs['derived.eprFirstMarketCount'], null);
  assert.equal(unstated.inputs['derived.eprFirstMarketRegistrationMissingCount'], null);
  // A withdrawn market is not a market any more.
  const withdrawn = computeEprRuleInputs({ markets: [{ countryCode: 'DE', marketRole: 'first_market', withdrawnOn: '2026-01-01' }], at: AT });
  assert.equal(withdrawn.inputs['derived.eprFirstMarketCount'], 0);
});

test('rule inputs, Article 45(3): the mandate is required only where a person stated basis (c) or (d); missing is UNKNOWN', () => {
  const statusD = { operatorId: PRODUCER, countryCode: 'DE', basis: 'art_3_1_15_d', registrationNumber: 'X' };
  const without = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [statusD], at: AT });
  assert.equal(without.inputs['derived.eprRepresentativeRequiredCountryCount'], 1);
  assert.equal(without.inputs['derived.eprRepresentativeMandateMissingCount'], null);
  const mandate = { representedOperatorId: PRODUCER, representativeOperatorId: 'rep', countryCode: 'DE', validFrom: '2026-08-12', validTo: null };
  const covered = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [statusD], mandates: [mandate], at: AT });
  assert.equal(covered.inputs['derived.eprRepresentativeMandateMissingCount'], 0);
  const expired = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [statusD], mandates: [{ ...mandate, validTo: '2026-10-01' }], at: AT });
  assert.equal(expired.inputs['derived.eprRepresentativeMandateMissingCount'], null);
  const basisB = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [{ ...statusD, basis: 'art_3_1_15_b' }], at: AT });
  assert.equal(basisB.inputs['derived.eprRepresentativeRequiredCountryCount'], 0);
  // Nothing recorded about the producer: not "no mandate needed".
  const noStatus = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [], at: AT });
  assert.equal(noStatus.inputs['derived.eprRepresentativeRequiredCountryCount'], null);
  // The adopted-but-unpublished suspension for producers under one tonne is not coded: a small producer is not exempted here.
  const small = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [statusD], at: AT });
  assert.equal(small.inputs['derived.eprRepresentativeMandateMissingCount'], null);
});

test('rule inputs, Article 55: PRO fulfilment ends the producer duty; a recorded "not provided" is the only way to a positive count', () => {
  const status = { operatorId: PRODUCER, countryCode: 'DE', basis: 'art_3_1_15_b', registrationNumber: 'X', fulfilmentMode: 'individual' };
  const provided = (item) => ({ operatorId: PRODUCER, countryCode: 'DE', item, state: 'provided' });
  const complete = ['a_prevention_role', 'b_reuse_arrangements', 'c_separate_collection', 'e_discarding_impact'].map((suffix) => provided(`art_55_1_${suffix}`));
  const ok = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: complete, compostable: false, at: AT });
  assert.equal(ok.inputs['derived.eprEndUserInformationDutyCountryCount'], 1);
  assert.equal(ok.inputs['derived.eprEndUserInformationNotProvidedCount'], 0); // (d) not yet applicable in 2026, (f) recorded as not applicable (not compostable)
  assert.equal(computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: complete, at: AT }).inputs['derived.eprEndUserInformationNotProvidedCount'], null, 'compostability not recorded: UNKNOWN');
  const open = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: complete.slice(0, 2), at: AT });
  assert.equal(open.inputs['derived.eprEndUserInformationNotProvidedCount'], null);
  const failing = computeEprRuleInputs({ compostable: false, markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: [...complete.slice(0, 3), { operatorId: PRODUCER, countryCode: 'DE', item: 'art_55_1_e_discarding_impact', state: 'not_provided' }], at: AT });
  assert.equal(failing.inputs['derived.eprEndUserInformationNotProvidedCount'], 1);
  // From 12 August 2028 point (d) is required too.
  const later = computeEprRuleInputs({ compostable: false, markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: complete, at: new Date('2028-09-01T00:00:00Z') });
  assert.equal(later.inputs['derived.eprEndUserInformationNotProvidedCount'], null);
  // A PRO with a valid agreement owes the information instead of the producer.
  const pro = { ...status, fulfilmentMode: 'producer_responsibility_organisation', proAgreementValidFrom: '2026-01-01', proAgreementValidTo: '2027-12-31' };
  const entrusted = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [pro], endUserInfo: [], at: AT });
  assert.equal(entrusted.inputs['derived.eprEndUserInformationDutyCountryCount'], 0);
  const lapsed = computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [{ ...pro, proAgreementValidTo: '2026-06-30' }], endUserInfo: [], at: AT });
  assert.equal(lapsed.inputs['derived.eprEndUserInformationDutyCountryCount'], 1);
  // No producer linked to the market: nothing can be said.
  const none = computeEprRuleInputs({ markets: DE_ONLY, references: [], statuses: [], at: AT });
  assert.equal(none.inputs['derived.eprEndUserInformationDutyCountryCount'], null);
  assert.equal(none.inputs['derived.eprEndUserInformationNotProvidedCount'], null);
});

// ---- Review R1 (W4, W5): a missing record is never a fact ---------------------------------------------
const inputsOf = (arguments_) => computeEprRuleInputs({ at: AT, ...arguments_ }).inputs;

test('R1 W5, Article 44: markets without a stated role, or no market at all, are unknown, never "no first market"', () => {
  const noRole = inputsOf({ markets: [{ countryCode: 'PL', marketRole: 'subsequent_market', withdrawnOn: null }, { countryCode: 'DE', marketRole: null, withdrawnOn: null }] });
  assert.equal(noRole['derived.eprFirstMarketCount'], null, 'DE may be the first market');
  assert.equal(inputsOf({ markets: [] })['derived.eprFirstMarketCount'], null, 'an empty register of markets says nothing');
  const known = inputsOf({ markets: [{ countryCode: 'PL', marketRole: 'subsequent_market', withdrawnOn: null }] });
  assert.equal(known['derived.eprFirstMarketCount'], 0, 'every role stated and none first: a real zero');
  const mixed = inputsOf({ markets: [{ countryCode: 'DE', marketRole: 'first_market', withdrawnOn: null }, { countryCode: 'PL', marketRole: null, withdrawnOn: null }], references: [{ countryCode: 'DE', producerOperatorId: PRODUCER, registrationReference: 'R' }] });
  assert.equal(mixed['derived.eprFirstMarketCount'], 1);
  assert.equal(mixed['derived.eprFirstMarketRegistrationMissingCount'], null, 'the unstated market may need a registration too');
});

test('R1 W5, Article 45(3): a market without a producer or a status is never covered by another market\'s mandate', () => {
  const statusC = { operatorId: PRODUCER, countryCode: 'PL', basis: 'art_3_1_15_c', registrationNumber: 'X' };
  const mandate = { representedOperatorId: PRODUCER, representativeOperatorId: 'rep', countryCode: 'PL', validFrom: '2026-01-01', validTo: null };
  const markets = [{ countryCode: 'PL', marketRole: 'first_market', withdrawnOn: null }, { countryCode: 'DE', marketRole: 'subsequent_market', withdrawnOn: null }];
  const noStatusDe = inputsOf({ markets, references: [{ countryCode: 'PL', producerOperatorId: PRODUCER }, { countryCode: 'DE', producerOperatorId: PRODUCER }], statuses: [statusC], mandates: [mandate] });
  assert.equal(noStatusDe['derived.eprRepresentativeMandateMissingCount'], null, 'DE has no status: the PL mandate must not make this PASS');
  const noProducerDe = inputsOf({ markets, references: [{ countryCode: 'PL', producerOperatorId: PRODUCER }], statuses: [statusC], mandates: [mandate] });
  assert.equal(noProducerDe['derived.eprRepresentativeMandateMissingCount'], null, 'DE has no producer linked');
  const basisA = inputsOf({ markets, references: [{ countryCode: 'PL', producerOperatorId: PRODUCER }], statuses: [{ ...statusC, basis: 'art_3_1_15_a' }] });
  assert.equal(basisA['derived.eprRepresentativeRequiredCountryCount'], null, 'PL needs none, DE has no producer: not "none needed"');
  const allKnown = inputsOf({ markets, references: [{ countryCode: 'PL', producerOperatorId: PRODUCER }, { countryCode: 'DE', producerOperatorId: PRODUCER }], statuses: [statusC, { ...statusC, countryCode: 'DE', basis: 'art_3_1_15_a' }], mandates: [mandate] });
  assert.equal(allKnown['derived.eprRepresentativeMandateMissingCount'], 0, 'control: every market known and covered');
});

test('R1 W5, Article 55: a PRO with no agreement dates is not a valid agreement', () => {
  const pro = { operatorId: PRODUCER, countryCode: 'DE', basis: 'art_3_1_15_b', fulfilmentMode: 'producer_responsibility_organisation', proAgreementValidFrom: null, proAgreementValidTo: null };
  const result = inputsOf({ markets: DE_ONLY, references: REFS, statuses: [pro], endUserInfo: [] });
  assert.equal(result['derived.eprEndUserInformationDutyCountryCount'], null);
  assert.equal(result['derived.eprEndUserInformationNotProvidedCount'], null);
  const dated = inputsOf({ markets: DE_ONLY, references: REFS, statuses: [{ ...pro, proAgreementValidFrom: '2026-01-01' }], endUserInfo: [] });
  assert.equal(dated['derived.eprEndUserInformationDutyCountryCount'], 0, 'control: a dated, open agreement entrusts the duty');
});

test('R1 W4, Article 55(1): point (d) is read only from 12 August 2028; point (f) only for compostable packaging', () => {
  const status = { operatorId: PRODUCER, countryCode: 'DE', basis: 'art_3_1_15_b', registrationNumber: 'X', fulfilmentMode: 'individual' };
  const row = (suffix, state) => ({ operatorId: PRODUCER, countryCode: 'DE', item: `art_55_1_${suffix}`, state });
  const base = ['a_prevention_role', 'b_reuse_arrangements', 'c_separate_collection', 'e_discarding_impact'].map((suffix) => row(suffix, 'provided'));
  const dNot = [...base, row('d_label_meaning', 'not_provided')];
  const NC = { compostable: false };
  assert.equal(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: dNot, ...NC })['derived.eprEndUserInformationNotProvidedCount'], 0, '2026: (d) does not apply yet, so it cannot fail');
  assert.equal(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: dNot, ...NC, at: new Date('2028-08-12T00:00:00Z') })['derived.eprEndUserInformationNotProvidedCount'], 1, 'from the date it counts');
  assert.equal(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: dNot, ...NC, at: new Date('2028-08-11T00:00:00Z') })['derived.eprEndUserInformationNotProvidedCount'], 0, 'the day before');
  const fNot = [...base, row('f_compostable_packaging', 'not_provided')];
  assert.equal(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: fNot })['derived.eprEndUserInformationNotProvidedCount'], null, 'compostability unknown: a recorded "not provided" for (f) is not a violation and not a pass, it is UNKNOWN (review R1b N5)');
  assert.equal(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: base })['derived.eprEndUserInformationNotProvidedCount'], null, 'compostability unknown and no record for (f): UNKNOWN, never PASS');
  assert.equal(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: [...base, row('f_compostable_packaging', 'provided')] })['derived.eprEndUserInformationNotProvidedCount'], 0, 'compostability unknown but (f) provided: nothing is missing');
  assert.equal(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: base, compostable: false })['derived.eprEndUserInformationNotProvidedCount'], 0, 'not compostable and no record for (f): 0');
  assert.ok(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: base }) && computeEprRuleInputs({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: base }).reasons.some((entry) => entry.reason === 'compostability_not_recorded'), 'the reason is named');
  assert.equal(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: fNot, compostable: false })['derived.eprEndUserInformationNotProvidedCount'], 0, 'not compostable: (f) does not apply');
  assert.equal(inputsOf({ markets: DE_ONLY, references: REFS, statuses: [status], endUserInfo: fNot, compostable: true })['derived.eprEndUserInformationNotProvidedCount'], 1, 'compostable: (f) counts');
});

test('R1 W15: a year with no quantity is not complete, and packaging on a market with no quantity row is listed as open', () => {
  assert.equal(computeAnnualStatement({ year: 2026 }).complete, false, 'no rows at all');
  assert.equal(computeAnnualStatement({ year: 2026 }).noQuantityRecorded, true);
  const lines = [count('c', '100', 'paper')];
  const row = { id: 'q1', packagingId: 'P1', countryCode: 'DE', periodStart: '2026-01-01', periodEnd: '2026-12-31', quantity: '10', quantityUnit: 'piece', source: 'recorded' };
  const full = computeAnnualStatement({ year: 2026, quantities: [row], packaging: { P1: { lines, annexIICategory: null } }, marketed: [{ countryCode: 'DE', packagingId: 'P1' }] });
  assert.equal(full.complete, true, 'control: a market with its quantity row is complete');
  const missing = computeAnnualStatement({ year: 2026, quantities: [row], packaging: { P1: { lines, annexIICategory: null } }, marketed: [{ countryCode: 'DE', packagingId: 'P1' }, { countryCode: 'DE', packagingId: 'P2' }] });
  assert.equal(missing.complete, false);
  assert.deepEqual(missing.unresolved.map((item) => [item.packagingId, item.reason]), [['P2', 'no_quantity_recorded_for_year']]);
});

test('R1 O4: a bill of materials that cannot be told for the period leaves the mass open', () => {
  const row = { id: 'q1', packagingId: 'P1', countryCode: 'DE', periodStart: '2026-01-01', periodEnd: '2026-12-31', quantity: '10', quantityUnit: 'piece', source: 'recorded' };
  const lines = [count('c', '100', 'paper')];
  const open = computeAnnualStatement({ year: 2026, quantities: [row], packaging: { P1: { lines, annexIICategory: null, bomUndetermined: true } } });
  assert.deepEqual(open.unresolved.map((item) => item.reason), ['bom_for_period_not_determined']);
  assert.equal(open.rows.length, 0, 'no mass is invented from a version that may not have been in force');
  assert.equal(open.complete, false);
});

test('csv: a field with a comma, a semicolon, a tab, a quote or a line break is always quoted, and the file reads back as written', () => {
  // A spreadsheet in a Polish or German locale splits at a semicolon: x;=SUM(1) would be two cells, the second a formula.
  for (const text of ['x;=SUM(1)', 'a;b', 'a,b', 'a\tb', 'a"b', 'a\rb', 'a\nb', ';']) {
    const cell = csvCell(text);
    assert.ok(cell.startsWith('"') && cell.endsWith('"'), JSON.stringify(text));
    assert.equal(quoteCsvField(text), text.replace(/^(.*)$/su, (value) => `"${value.replace(/"/gu, '""')}"`));
    const read = parseCsv(`h\r\n${cell}\r\n`);
    assert.deepEqual(read.errors, []);
    assert.equal(read.records[1].fields[0], text);
  }
  // Negative control: a plain field is not quoted, so the rule is not "quote everything".
  for (const text of ['plain', 'a b', "it's", '12.5']) assert.equal(quoteCsvField(text), text);
  assert.equal(toCsv([{ key: 'v', header: 'v' }], [{ v: 'x;=SUM(1)' }]), 'v\r\n"x;=SUM(1)"\r\n');
});
