// Unit tests for the registers of migrations 057 to 061 that need no database: what a caller may send, the refusals the
// API makes before a constraint would, the texts of every code in EN, PL and DE, and that every audit action a register
// writes is registered by a migration (the engine names its actions through the specification, which the textual
// `audit-actions-registered.test.mjs` cannot see). The database half is exercised through HTTP in
// `ppwr-registers-2-api.integration.test.mjs`.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { errorMessageTemplate, REGISTER_PREFIXES } from '../src/error-messages.mjs';
import {
  BEVERAGE_BOTTLE_CODES, deemedManufacturerFacts, eprReferences, microEnterpriseStatements, parseBeverageBottleFact,
  PRODUCER_FACT_REGISTERS, rejectBeverageBottleRewrite, reuseConditions, reuseDeclarations, reuseSystems,
} from '../src/producer-facts-service.mjs';
import { formatClassifications, formatDerogations } from '../src/restricted-formats-service.mjs';
import { SUBSTANCE_REGISTERS, substanceEntries, substancesAssessments } from '../src/substances-of-concern-service.mjs';
import { rejectCustodyRewrite } from '../src/operator-service.mjs';

// The clock is injected everywhere: 2026-12-21 12:00 UTC.
const NOW = new Date('2026-12-21T12:00:00.000Z');
const LOCALES = ['en', 'pl', 'de'];
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

const registers = { ...PRODUCER_FACT_REGISTERS, ...SUBSTANCE_REGISTERS, formatClassifications, formatDerogations };
const parseWith = (register) => (body) => register.parse(body, { now: NOW });
const codeOf = (operation) => {
  try {
    operation();
  } catch (error) {
    return error.code;
  }
  return undefined;
};
const statusOf = (operation) => {
  try {
    operation();
  } catch (error) {
    return error.status;
  }
  return undefined;
};

// ---------------------------------------------------------------------------------------------------
// Every code has a text in every language; every action is registered

test('every code of every register has an EN, PL and DE text, and the prefixes agree with the message table', () => {
  assert.equal(Object.keys(registers).length, 10);
  const prefixes = Object.values(registers).map((register) => register.prefix).sort();
  assert.deepEqual([...new Set(prefixes)].sort(), prefixes, 'a prefix belongs to one register');
  for (const prefix of prefixes) assert.ok(REGISTER_PREFIXES.includes(prefix), `${prefix} is not in REGISTER_PREFIXES`);
  for (const register of Object.values(registers)) {
    for (const code of register.codes()) {
      for (const locale of LOCALES) {
        const text = errorMessageTemplate(locale, code);
        assert.equal(typeof text, 'string', `${code} has no ${locale} text`);
        assert.ok(text.trim().length > 10, `${code} ${locale} text is empty`);
        if (locale !== 'en') assert.notEqual(text, errorMessageTemplate('en', code), `${code} ${locale} is the English text`);
      }
    }
  }
  for (const code of [...BEVERAGE_BOTTLE_CODES, 'CUSTODY_REUSABILITY_CONFLICT', 'CUSTODY_RECORD_IMMUTABLE']) {
    for (const locale of LOCALES) assert.equal(typeof errorMessageTemplate(locale, code), 'string', `${code} ${locale}`);
  }
});

test('negative control: a code without a text is detected by the same check', () => {
  const missing = registers.reuseSystems.codes().concat(['REUSE_SYSTEM_NO_SUCH_CODE']).filter((code) => typeof errorMessageTemplate('de', code) !== 'string');
  assert.deepEqual(missing, ['REUSE_SYSTEM_NO_SUCH_CODE']);
});

test('every audit action a register writes is registered by a migration for the runtime principal', async () => {
  const directory = new URL('../../../packages/database/migrations/', import.meta.url);
  const sql = (await Promise.all((await readdir(directory)).filter((name) => name.endsWith('.sql')).map((name) => readFile(new URL(name, directory), 'utf8')))).join('\n');
  const registered = new Set([...sql.replace(/--[^\n]*/gu, '').matchAll(/INSERT INTO audit_action_registry\b([^;]*);/gu)]
    .flatMap((statement) => [...statement[1].matchAll(/'([a-z][a-z_]*(?:\.[a-z][a-z_]*)+)'/gu)].map((match) => match[1])));
  const used = Object.values(registers).flatMap((register) => [register.audit.recorded, register.audit.corrected]);
  assert.equal(used.length, 20);
  assert.deepEqual(used.filter((action) => !registered.has(action)), []);
  assert.ok(registered.has('packaging.substance_facts_recorded'), 'the beverage bottle fact is written under the action of migration 048');
  // The control: an action nobody registered is found.
  assert.deepEqual(['packaging.not_registered_anywhere'].filter((action) => !registered.has(action)), ['packaging.not_registered_anywhere']);
});

test('PUT and DELETE: every register RETURNS a 405 error with its own code (the route throws it)', () => {
  for (const register of Object.values(registers)) {
    const refusal = register.rejectRewrite();
    assert.ok(refusal instanceof Error, 'the function returns the error; a function that threw it would not be throwable by the route');
    assert.equal(refusal.status, 405);
    assert.equal(refusal.code, `${register.prefix}_RECORD_IMMUTABLE`);
  }
  assert.equal(rejectBeverageBottleRewrite().status, 405);
  assert.equal(rejectCustodyRewrite().code, 'CUSTODY_RECORD_IMMUTABLE');
  assert.equal(rejectCustodyRewrite().status, 405);
});

// ---------------------------------------------------------------------------------------------------
// The shared rules, shown on one register and then on the others

test('a body that is not an object is refused with 400; an unknown field, tenantId and recordedBy included, with its own code', () => {
  const parse = parseWith(reuseSystems);
  for (const body of [null, [], 'text', 7]) {
    assert.equal(codeOf(() => parse(body)), 'REQUEST_BODY_INVALID');
    assert.equal(statusOf(() => parse(body)), 400);
  }
  for (const field of ['tenantId', 'recordedBy', 'id', 'createdAt', 'supersedes_id', 'seq']) {
    assert.equal(codeOf(() => parse({ systemName: 'S', [field]: ID })), 'REUSE_SYSTEM_FIELD_UNKNOWN', field);
  }
  assert.equal(codeOf(() => parse({ systemName: 'S', 'x\u0007y': 1 })), 'REUSE_SYSTEM_FIELD_UNKNOWN');
});

test('a statement of nothing is null: empty strings and null read the same, and nothing is defaulted', () => {
  const parsed = parseWith(reuseSystems)({ systemName: 'Deposit scheme', loopType: '', systemOperatorId: null, description: undefined });
  assert.deepEqual(parsed, { systemName: 'Deposit scheme', loopType: null, systemOperatorId: null, description: null, evidenceId: null, supersedesId: null });
  assert.equal(codeOf(() => parseWith(reuseSystems)({})), 'REUSE_SYSTEM_FIELD_REQUIRED');
  assert.equal(codeOf(() => parseWith(reuseSystems)({ systemName: '   ' })), 'REUSE_SYSTEM_FIELD_INVALID', 'a blank name is not a name');
});

test('field types are strict: no coercion of strings to numbers or booleans, no padding, no oversize text', () => {
  assert.equal(codeOf(() => parseWith(reuseSystems)({ systemName: 'S', loopType: 'both' })), 'REUSE_SYSTEM_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(reuseSystems)({ systemName: 'S'.repeat(301) })), 'REUSE_SYSTEM_FIELD_INVALID');
  assert.equal(parseWith(reuseSystems)({ systemName: 'S'.repeat(300) }).systemName.length, 300);
  assert.equal(codeOf(() => parseWith(reuseSystems)({ systemName: 'S\u0000' })), 'REUSE_SYSTEM_FIELD_INVALID', 'control characters');
  assert.equal(codeOf(() => parseWith(reuseSystems)({ systemName: 'S', systemOperatorId: 'not-a-uuid' })), 'REUSE_SYSTEM_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(reuseSystems)({ systemName: 'S', supersedesId: 'not-a-uuid' })), 'REUSE_SYSTEM_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(reuseConditions)({ conditionKind: 'art_11_1_a_reuse_objective', conditionMet: 'true', statedOn: '2026-01-01' })), 'REUSE_CONDITION_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(reuseDeclarations)({ rotationsDeclared: '5' })), 'REUSE_DECLARATION_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(reuseDeclarations)({ rotationsDeclared: 5.5 })), 'REUSE_DECLARATION_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(reuseDeclarations)({ rotationsDeclared: 0 })), 'REUSE_DECLARATION_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(reuseDeclarations)({ rotationsDeclared: 1000001 })), 'REUSE_DECLARATION_FIELD_INVALID');
  assert.equal(parseWith(reuseDeclarations)({ rotationsDeclared: 1000000 }).rotationsDeclared, 1000000);
});

test('dates: the calendar is checked, the range is checked, and a date of something that happened is not in the future', () => {
  const body = (statedOn) => ({ conditionKind: 'art_11_1_a_reuse_objective', conditionMet: true, statedOn });
  const parse = parseWith(reuseConditions);
  assert.equal(parse(body('2026-12-21')).statedOn, '2026-12-21');
  assert.equal(codeOf(() => parse(body('2026-02-30'))), 'REUSE_CONDITION_DATE_INVALID');
  assert.equal(codeOf(() => parse(body('21.12.2026'))), 'REUSE_CONDITION_DATE_INVALID');
  assert.equal(codeOf(() => parse(body('1999-12-31'))), 'REUSE_CONDITION_DATE_INVALID');
  assert.equal(codeOf(() => parse(body('2101-01-01'))), 'REUSE_CONDITION_DATE_INVALID');
  assert.equal(codeOf(() => parse(body('2026-12-22'))), 'REUSE_CONDITION_DATE_IN_FUTURE');
  assert.equal(codeOf(() => parse(body(20261221))), 'REUSE_CONDITION_DATE_INVALID');
  assert.equal(codeOf(() => parse({ conditionKind: 'art_11_1_a_reuse_objective', conditionMet: true })), 'REUSE_CONDITION_FIELD_REQUIRED');
});

// ---------------------------------------------------------------------------------------------------
// Article 21

const deemed = (overrides = {}) => ({ operatorId: ID, operatorRole: 'importer', triggerKind: 'own_name_or_trademark', ...overrides });

test('Article 21: the two triggers and the two roles are the only words; a description and a judgement belong to the modification trigger', () => {
  const parse = parseWith(deemedManufacturerFacts);
  const own = parse(deemed());
  assert.equal(own.occurredOn, null);
  assert.equal(own.modificationDescription, null);
  assert.equal(own.modificationCouldAffectCompliance, null, 'not stated is neither could nor could not');
  assert.equal(codeOf(() => parse(deemed({ operatorRole: 'manufacturer' }))), 'DEEMED_MANUFACTURER_FACT_FIELD_INVALID');
  assert.equal(codeOf(() => parse(deemed({ operatorRole: 'distributor' }))), undefined);
  assert.equal(codeOf(() => parse(deemed({ triggerKind: 'resale' }))), 'DEEMED_MANUFACTURER_FACT_FIELD_INVALID');
  for (const field of ['operatorId', 'operatorRole', 'triggerKind']) {
    const body = deemed();
    delete body[field];
    assert.equal(codeOf(() => parse(body)), 'DEEMED_MANUFACTURER_FACT_FIELD_REQUIRED', field);
  }
  assert.equal(codeOf(() => parse(deemed({ modificationDescription: 'Re-labelled' }))), 'DEEMED_MANUFACTURER_FACT_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parse(deemed({ modificationCouldAffectCompliance: false }))), 'DEEMED_MANUFACTURER_FACT_FIELD_NOT_APPLICABLE', 'false is a statement too, and it does not belong here');
  const modification = parse(deemed({ triggerKind: 'modification_of_placed_packaging', modificationDescription: 'Re-labelled', modificationCouldAffectCompliance: false, occurredOn: '2026-03-01' }));
  assert.equal(modification.modificationCouldAffectCompliance, false);
  assert.equal(codeOf(() => parse(deemed({ occurredOn: '2027-01-01' }))), 'DEEMED_MANUFACTURER_FACT_DATE_IN_FUTURE');
});

test('Article 21 second subparagraph: the statement holds in both directions and for a period', () => {
  const parse = parseWith(microEnterpriseStatements);
  assert.equal(parse({ isMicroEnterprise: false, validFrom: '2025-02-11' }).isMicroEnterprise, false, 'false is accepted: "not a micro-enterprise" is a statement');
  assert.equal(codeOf(() => parse({ validFrom: '2025-02-11' })), 'MICRO_ENTERPRISE_STATEMENT_FIELD_REQUIRED');
  assert.equal(codeOf(() => parse({ isMicroEnterprise: true })), 'MICRO_ENTERPRISE_STATEMENT_FIELD_REQUIRED');
  assert.equal(parse({ isMicroEnterprise: true, validFrom: '2025-02-11' }).validTo, null, 'no end stated is null, not "still valid"');
  assert.equal(codeOf(() => parse({ isMicroEnterprise: true, validFrom: '2025-02-11', validTo: '2025-02-10' })), 'MICRO_ENTERPRISE_STATEMENT_PERIOD_INVALID');
  assert.equal(parse({ isMicroEnterprise: true, validFrom: '2025-02-11', validTo: '2025-02-11' }).validTo, '2025-02-11', 'a one-day period is a period');
  assert.equal(parse({ isMicroEnterprise: true, validFrom: '2027-01-01' }).validFrom, '2027-01-01', 'a period may start later');
});

// ---------------------------------------------------------------------------------------------------
// Articles 11(1) and 12(9)

test('Article 11(1): the nine requirements are the whole list, and a requirement states true or false', () => {
  const parse = parseWith(reuseConditions);
  const kinds = reuseConditions.fields.find((field) => field.name === 'conditionKind').values;
  assert.equal(kinds.length, 9);
  for (const conditionKind of kinds) assert.equal(parse({ conditionKind, conditionMet: false, statedOn: '2026-01-01' }).conditionMet, false);
  assert.equal(codeOf(() => parse({ conditionKind: 'art_11_1_j_something', conditionMet: true, statedOn: '2026-01-01' })), 'REUSE_CONDITION_FIELD_INVALID');
  assert.equal(codeOf(() => parse({ conditionKind: kinds[0], statedOn: '2026-01-01' })), 'REUSE_CONDITION_FIELD_REQUIRED', 'there is no "unknown": an unstated requirement has no row');
  assert.equal(codeOf(() => parse({ conditionKind: kinds[0], conditionMet: null, statedOn: '2026-01-01' })), 'REUSE_CONDITION_FIELD_REQUIRED');
});

test('Article 11(1)(b): a declaration states a system, a number or both, and nothing else', () => {
  const parse = parseWith(reuseDeclarations);
  assert.equal(codeOf(() => parse({})), 'REUSE_DECLARATION_NOTHING_STATED');
  assert.equal(codeOf(() => parse({ rotationsDeclared: null, reuseSystemId: '' })), 'REUSE_DECLARATION_NOTHING_STATED');
  assert.deepEqual(parse({ rotationsDeclared: 10 }).reuseSystemId, null);
  assert.equal(parse({ reuseSystemId: ID }).rotationsDeclared, null);
  assert.equal(codeOf(() => parse({ rotationsDeclared: 10, minimumRotations: 5 })), 'REUSE_DECLARATION_FIELD_UNKNOWN', 'no minimum is stored: Article 11(2) is not adopted');
});

test('Article 12(9): a reference states a registration, an identification or both; the country is two capital letters', () => {
  const parse = parseWith(eprReferences);
  assert.equal(codeOf(() => parse({ countryCode: 'DE' })), 'EPR_REFERENCE_NOTHING_STATED');
  assert.equal(codeOf(() => parse({ registrationReference: 'REG-1' })), 'EPR_REFERENCE_FIELD_REQUIRED');
  for (const countryCode of ['de', 'DEU', 'D', 'D1', 49, ['DE']]) {
    assert.equal(codeOf(() => parse({ countryCode, registrationReference: 'R' })), 'EPR_REFERENCE_FIELD_INVALID', JSON.stringify(countryCode));
  }
  assert.equal(parse({ countryCode: 'DE', identifiedByDataCarrier: false }).identifiedByDataCarrier, false, 'false is stated, not missing');
  assert.equal(codeOf(() => parse({ countryCode: 'DE', registrationReference: 'R'.repeat(129) })), 'EPR_REFERENCE_FIELD_INVALID');
  assert.equal(parse({ countryCode: 'DE', registrationReference: '  R-1  ' }).registrationReference, 'R-1', 'text is stored trimmed, as the table counts it');
});

test('Article 7(1): the beverage bottle fact is true, false or null, and nothing else', () => {
  assert.equal(parseBeverageBottleFact({ singleUseBeverageBottle: true }), true);
  assert.equal(parseBeverageBottleFact({ singleUseBeverageBottle: false }), false);
  assert.equal(parseBeverageBottleFact({ singleUseBeverageBottle: null }), null, 'null puts the fact back to "not stated"');
  assert.equal(codeOf(() => parseBeverageBottleFact({})), 'BEVERAGE_BOTTLE_FACT_FIELD_REQUIRED');
  assert.equal(codeOf(() => parseBeverageBottleFact({ singleUseBeverageBottle: 'yes' })), 'BEVERAGE_BOTTLE_FACT_FIELD_INVALID');
  assert.equal(codeOf(() => parseBeverageBottleFact({ singleUseBeverageBottle: 1 })), 'BEVERAGE_BOTTLE_FACT_FIELD_INVALID');
  assert.equal(codeOf(() => parseBeverageBottleFact({ singleUseBeverageBottle: true, tenantId: ID })), 'BEVERAGE_BOTTLE_FACT_FIELD_UNKNOWN');
  assert.equal(codeOf(() => parseBeverageBottleFact([])), 'REQUEST_BODY_INVALID');
});

// ---------------------------------------------------------------------------------------------------
// Article 5(1)

test('Article 5(1): an assessment has a date, an outcome from two words and no future date', () => {
  const parse = parseWith(substancesAssessments);
  assert.equal(parse({ assessedOn: '2026-12-01', outcome: 'none_identified' }).measuresDescription, null);
  assert.equal(codeOf(() => parse({ assessedOn: '2026-12-01', outcome: 'minimised' })), 'SUBSTANCES_ASSESSMENT_FIELD_INVALID');
  assert.equal(codeOf(() => parse({ outcome: 'none_identified' })), 'SUBSTANCES_ASSESSMENT_FIELD_REQUIRED');
  assert.equal(codeOf(() => parse({ assessedOn: '2026-12-01' })), 'SUBSTANCES_ASSESSMENT_FIELD_REQUIRED');
  assert.equal(codeOf(() => parse({ assessedOn: '2027-12-01', outcome: 'none_identified' })), 'SUBSTANCES_ASSESSMENT_DATE_IN_FUTURE');
  assert.equal(codeOf(() => parse({ assessedOn: '2026-12-01', outcome: 'none_identified', measuresDescription: 'x'.repeat(4001) })), 'SUBSTANCES_ASSESSMENT_FIELD_INVALID');
});

test('Article 5(1): an entry has a name, identifiers of the right shape, and a concentration together with its unit', () => {
  const parse = parseWith(substanceEntries);
  assert.equal(codeOf(() => parse({})), 'SUBSTANCE_OF_CONCERN_FIELD_REQUIRED');
  const base = { substanceName: 'Formaldehyde' };
  assert.deepEqual(parse({ ...base, casNumber: '50-00-0', ecNumber: '200-001-8', concentrationValue: 12.5, concentrationUnit: 'mg/kg' }).casNumber, '50-00-0');
  for (const casNumber of ['50000', '50-00-00', 'AB-00-0', '1-00-0', '50-00-0 ']) {
    // A trailing space is trimmed, so only the others are refused.
    const expected = casNumber === '50-00-0 ' ? undefined : 'SUBSTANCE_OF_CONCERN_FIELD_INVALID';
    assert.equal(codeOf(() => parse({ ...base, casNumber })), expected, casNumber);
  }
  assert.equal(codeOf(() => parse({ ...base, ecNumber: '200-001' })), 'SUBSTANCE_OF_CONCERN_FIELD_INVALID');
  assert.equal(codeOf(() => parse({ ...base, concentrationValue: 5 })), 'SUBSTANCE_OF_CONCERN_AMOUNT_INCOMPLETE');
  assert.equal(codeOf(() => parse({ ...base, concentrationUnit: 'ppm' })), 'SUBSTANCE_OF_CONCERN_AMOUNT_INCOMPLETE');
  assert.equal(parse({ ...base, concentrationValue: 0, concentrationUnit: 'ppm' }).concentrationValue, 0, 'zero is a concentration');
  assert.equal(codeOf(() => parse({ ...base, concentrationValue: -1, concentrationUnit: 'ppm' })), 'SUBSTANCE_OF_CONCERN_FIELD_INVALID');
  assert.equal(codeOf(() => parse({ ...base, concentrationValue: '5', concentrationUnit: 'ppm' })), 'SUBSTANCE_OF_CONCERN_FIELD_INVALID');
  assert.equal(codeOf(() => parse({ ...base, concentrationValue: 0.1234567, concentrationUnit: 'ppm' })), 'SUBSTANCE_OF_CONCERN_FIELD_INVALID', 'more than six decimals would be rounded in silence');
  assert.equal(codeOf(() => parse({ ...base, concentrationValue: 1, concentrationUnit: 'lb' })), 'SUBSTANCE_OF_CONCERN_FIELD_INVALID');
});

// ---------------------------------------------------------------------------------------------------
// Article 25 and Annex V

const classification = (overrides = {}) => ({ formatClass: 'annex_v_6_very_lightweight_carrier_bag', statedOn: '2026-12-01', ...overrides });

test('Annex V: a feature belongs to its own row, and the raw numbers are stored without a limit being applied', () => {
  const parse = parseWith(formatClassifications);
  const bag = parse(classification({ wallThicknessMicrons: 14.5, requiredForHygiene: false, looseFoodWastagePrevention: true }));
  assert.equal(bag.wallThicknessMicrons, 14.5);
  assert.equal(parse(classification({ wallThicknessMicrons: 20 })).wallThicknessMicrons, 20, 'the 15 micron limit is a rule, not a column');
  assert.equal(parse(classification({ formatClass: 'annex_v_2_fresh_fruit_vegetables_unprocessed', prepackedContentMassG: 2000 })).prepackedContentMassG, 2000, 'the 1,5 kg limit is a rule, not a column');
  assert.equal(parse(classification({ formatClass: 'not_listed_in_annex_v' })).wallThicknessMicrons, null);
  // One feature of every other row, on the wrong row.
  const wrong = [
    ['annex_v_6_very_lightweight_carrier_bag', { groupedForConveniencePurchase: true }],
    ['annex_v_1_single_use_plastic_grouped', { prepackedContentMassG: 100 }],
    ['annex_v_2_fresh_fruit_vegetables_unprocessed', { filledAndConsumedOnPremises: true }],
    ['annex_v_3_horeca_filled_and_consumed_on_premises', { individualPortionCondiment: false }],
    ['annex_v_4_horeca_individual_portions', { accommodationIndividualBookingOnly: true }],
    ['annex_v_5_accommodation_individual_booking', { wallThicknessMicrons: 10 }],
    ['not_listed_in_annex_v', { requiredForHygiene: true }],
  ];
  for (const [formatClass, extra] of wrong) {
    assert.equal(codeOf(() => parse(classification({ formatClass, ...extra }))), 'FORMAT_CLASSIFICATION_FIELD_NOT_APPLICABLE', `${formatClass} ${Object.keys(extra)[0]}`);
  }
  assert.equal(codeOf(() => parse(classification({ formatClass: 'annex_v_7_other' }))), 'FORMAT_CLASSIFICATION_FIELD_INVALID');
  assert.equal(codeOf(() => parse(classification({ wallThicknessMicrons: 0 }))), 'FORMAT_CLASSIFICATION_FIELD_INVALID');
  assert.equal(codeOf(() => parse(classification({ wallThicknessMicrons: -3 }))), 'FORMAT_CLASSIFICATION_FIELD_INVALID');
  assert.equal(codeOf(() => parse(classification({ statedOn: '2027-01-01' }))), 'FORMAT_CLASSIFICATION_DATE_IN_FUTURE');
});

const derogation = (overrides = {}) => ({
  countryCode: 'FR', derogationKind: 'art_25_2_maintained_restriction', annexVRow: 1, memberStateInstrumentReference: 'Decree 2020-1', ...overrides,
});

test('Article 25: a derogation is of one of three kinds, each with its own row and its own fields', () => {
  const parse = parseWith(formatDerogations);
  const maintained = parse(derogation({ instrumentAdoptedOn: '2020-02-10', inForceFrom: '2021-01-01', restrictedMaterialDescription: 'paper' }));
  assert.equal(maintained.instrumentAdoptedOn, '2020-02-10');
  assert.equal(parse(derogation({ instrumentAdoptedOn: '1999-01-01' })).instrumentAdoptedOn, '1999-01-01', 'an instrument may be older than the product range');
  assert.equal(codeOf(() => parse(derogation({ instrumentAdoptedOn: '2025-01-01' }))), 'FORMAT_DEROGATION_ADOPTED_AFTER_CUTOFF');
  assert.equal(parse(derogation({ instrumentAdoptedOn: '2024-12-31' })).instrumentAdoptedOn, '2024-12-31');

  const micro = { derogationKind: 'art_25_4_micro_enterprise_allowance', annexVRow: 3, microEnterpriseOperatorId: ID };
  assert.equal(parse(derogation({ ...micro, technicallyInfeasibleToAvoid: true })).technicallyInfeasibleToAvoid, true);
  assert.equal(parse(derogation(micro)).technicallyInfeasibleToAccessReuseInfrastructure, null, 'not stated is null');
  assert.equal(codeOf(() => parse(derogation({ ...micro, microEnterpriseOperatorId: undefined }))), 'FORMAT_DEROGATION_FIELD_REQUIRED');
  assert.equal(codeOf(() => parse(derogation({ ...micro, annexVRow: 2 }))), 'FORMAT_DEROGATION_ROW_KIND_MISMATCH');
  assert.equal(codeOf(() => parse(derogation({ ...micro, restrictedMaterialDescription: 'paper' }))), 'FORMAT_DEROGATION_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parse(derogation({ ...micro, instrumentAdoptedOn: '2020-01-01' }))), 'FORMAT_DEROGATION_FIELD_NOT_APPLICABLE');

  const exemption = { derogationKind: 'annex_v_point_2_exemption', annexVRow: 2, exemptionReason: 'avoid_oxidation' };
  assert.equal(parse(derogation(exemption)).exemptionReason, 'avoid_oxidation');
  assert.equal(codeOf(() => parse(derogation({ ...exemption, exemptionReason: undefined }))), 'FORMAT_DEROGATION_FIELD_REQUIRED');
  assert.equal(codeOf(() => parse(derogation({ ...exemption, exemptionReason: 'cost' }))), 'FORMAT_DEROGATION_FIELD_INVALID');
  assert.equal(codeOf(() => parse(derogation({ ...exemption, annexVRow: 3 }))), 'FORMAT_DEROGATION_ROW_KIND_MISMATCH');
  assert.equal(codeOf(() => parse(derogation({ exemptionReason: 'avoid_oxidation' }))), 'FORMAT_DEROGATION_FIELD_NOT_APPLICABLE', 'a reason belongs to the exemption of point 2');
  assert.equal(codeOf(() => parse(derogation({ ...micro, microEnterpriseOperatorId: ID, derogationKind: 'art_25_2_maintained_restriction' }))), 'FORMAT_DEROGATION_FIELD_NOT_APPLICABLE');

  assert.equal(codeOf(() => parse(derogation({ annexVRow: 7 }))), 'FORMAT_DEROGATION_FIELD_INVALID');
  assert.equal(codeOf(() => parse(derogation({ annexVRow: '1' }))), 'FORMAT_DEROGATION_FIELD_INVALID');
  assert.equal(codeOf(() => parse(derogation({ inForceFrom: '2026-01-01', inForceTo: '2025-12-31' }))), 'FORMAT_DEROGATION_PERIOD_INVALID');
  assert.equal(parse(derogation({ inForceFrom: '2030-01-01' })).inForceFrom, '2030-01-01', 'a period may lie in the future');
  assert.equal(codeOf(() => parse(derogation({ derogationEffect: 'national_restriction' }))), 'FORMAT_DEROGATION_FIELD_UNKNOWN', 'the effect is computed by the database, never sent');
});

test('a correction names what it replaces by identifier; the rest of the body is a statement of its own', () => {
  const parsed = parseWith(reuseConditions)({ conditionKind: 'art_11_1_b_rotations_designed', conditionMet: true, statedOn: '2026-01-01', supersedesId: OTHER_ID.toUpperCase() });
  assert.equal(parsed.supersedesId, OTHER_ID, 'an identifier is stored in lower case');
  assert.equal(parsed.evidenceId, null, 'a field a correction does not repeat is not carried over');
});
