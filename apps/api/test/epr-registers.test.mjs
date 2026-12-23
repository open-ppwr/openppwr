// Unit tests of the EPR registers, messages and draft rules that need no database: what a caller may send, the texts of
// every code in EN, PL and DE, and what the three draft EPR rules of `docs/examples/ppwr-k1-rule-package.json` answer for the
// inputs `computeEprRuleInputs` produces. The database half is `epr-routes.integration.test.mjs`.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateRulePackage } from '@openppwr/rule-packages';
import { computeEprRuleInputs } from '../../../packages/packaging-master/src/epr.mjs';
import { evaluateRuleForPackaging } from '../src/assessment-service.mjs';
import { EPR_MESSAGES, EPR_REGISTER_PREFIXES, eprMessageTemplate } from '../src/epr-messages.mjs';
import { EPR_REGISTERS, endUserInformation, eprCategories, eprMandates, eprQuantities, eprTransfers, producerStatus } from '../src/epr-registers.mjs';
import { readQuantityCsv } from '../src/epr-service.mjs';
import { readStatementQuery } from '../src/epr-routes.mjs';

const NOW = new Date('2026-12-22T12:00:00.000Z');
const LOCALES = ['en', 'pl', 'de'];
const ID = '11111111-1111-4111-8111-111111111111';
const codeOf = (operation) => {
  try { operation(); } catch (error) { return error.code; }
  return undefined;
};
const parseWith = (register) => (body) => register.parse(body, { now: NOW });

// ---------------------------------------------------------------------------------------------------
// Texts

test('every code of every EPR register and of the import has an EN, PL and DE text, and the prefixes are the registers\'', () => {
  const prefixes = Object.values(EPR_REGISTERS).map((register) => register.prefix).sort();
  assert.deepEqual(prefixes, [...EPR_REGISTER_PREFIXES].sort());
  const codes = [
    ...Object.values(EPR_REGISTERS).flatMap((register) => register.codes()),
    'EPR_IMPORT_REJECTED', 'EPR_IMPORT_INVALID', 'EPR_IMPORT_TOO_LARGE', 'EPR_IMPORT_ROW_WIDTH_INVALID', 'EPR_YEAR_INVALID', 'EPR_FORMAT_INVALID', 'EPR_PRODUCER_NOT_FOUND',
  ];
  for (const code of codes) {
    for (const locale of LOCALES) {
      const text = eprMessageTemplate(locale, code);
      assert.equal(typeof text, 'string', `${code} has no ${locale} text`);
      assert.ok(text.trim().length > 10, `${code} ${locale} text is empty`);
      if (locale !== 'en') assert.notEqual(text, eprMessageTemplate('en', code), `${code} ${locale} is the English text`);
    }
  }
  assert.ok(Object.keys(EPR_MESSAGES.en).length >= 80);
});

test('negative control: a code without a text is detected by the same check', () => {
  const missing = eprQuantities.codes().concat(['EPR_QUANTITY_NO_SUCH_CODE']).filter((code) => typeof eprMessageTemplate('de', code) !== 'string');
  assert.deepEqual(missing, ['EPR_QUANTITY_NO_SUCH_CODE']);
});

// ---------------------------------------------------------------------------------------------------
// What a caller may send

test('quantity: only plain, bounded values are accepted', () => {
  const body = { countryCode: 'DE', periodStart: '2025-01-01', periodEnd: '2025-12-31', quantity: 12.5, quantityUnit: 'kg', source: 'pro_invoice' };
  const parsed = parseWith(eprQuantities)(body);
  assert.equal(parsed.quantity, 12.5);
  assert.equal(parsed.supersedesId, null);
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, quantity: 0 })), undefined, 'zero is a statement');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, quantity: -0.001 })), 'EPR_QUANTITY_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, quantity: Number.NaN })), 'EPR_QUANTITY_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, quantity: 1e13 })), 'EPR_QUANTITY_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, quantity: '12' })), 'EPR_QUANTITY_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, periodEnd: '2026-01-01' })), 'EPR_QUANTITY_PERIOD_CROSSES_YEAR');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, periodEnd: '2024-12-31' })), 'EPR_QUANTITY_PERIOD_INVALID');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, periodEnd: '2026-12-23', periodStart: '2026-12-01' })), 'EPR_QUANTITY_DATE_IN_FUTURE');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, periodStart: '2025-02-30' })), 'EPR_QUANTITY_DATE_INVALID');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, tenant_id: ID })), 'EPR_QUANTITY_FIELD_UNKNOWN');
  assert.equal(codeOf(() => parseWith(eprQuantities)({ ...body, sourceReference: 'bad\u0007control' })), 'EPR_QUANTITY_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(eprQuantities)(null)), 'REQUEST_BODY_INVALID');
  assert.equal(codeOf(() => parseWith(eprQuantities)([])), 'REQUEST_BODY_INVALID');
});

test('producer status: the five points of Article 3(1)(15) and nothing else; PRO details only with a PRO', () => {
  const base = { countryCode: 'FR', basis: 'art_3_1_15_c' };
  for (const letter of ['a', 'b', 'c', 'd', 'e']) assert.equal(codeOf(() => parseWith(producerStatus)({ ...base, basis: `art_3_1_15_${letter}` })), undefined);
  assert.equal(codeOf(() => parseWith(producerStatus)({ ...base, basis: 'art_3_1_15_f' })), 'EPR_STATUS_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(producerStatus)({ ...base, proName: 'X' })), 'EPR_STATUS_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parseWith(producerStatus)({ ...base, fulfilmentMode: 'individual', proAgreementValidTo: '2026-01-01' })), 'EPR_STATUS_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parseWith(producerStatus)({ ...base, fulfilmentMode: 'producer_responsibility_organisation', proName: 'X', proAgreementValidFrom: '2026-02-01', proAgreementValidTo: '2026-01-01' })), 'EPR_STATUS_PERIOD_INVALID');
  assert.equal(codeOf(() => parseWith(producerStatus)({ ...base, registeredOn: '2025-01-01' })), 'EPR_STATUS_FIELD_REQUIRED');
  assert.equal(codeOf(() => parseWith(producerStatus)({ ...base, registeredOn: '2026-12-23', registrationNumber: 'N' })), 'EPR_STATUS_DATE_IN_FUTURE');
  // No format is imposed on the registration number (the act of Article 44(14) is not adopted).
  assert.equal(codeOf(() => parseWith(producerStatus)({ ...base, registrationNumber: 'any text 12/34 \u00e4' })), undefined);
});

test('end-user information: the six items of Article 55(1); a means only for what is provided; web addresses only', () => {
  const provided = { countryCode: 'DE', item: 'art_55_1_a_prevention_role', state: 'provided', channel: 'signposting' };
  assert.equal(codeOf(() => parseWith(endUserInformation)(provided)), undefined);
  for (const suffix of ['a_prevention_role', 'b_reuse_arrangements', 'c_separate_collection', 'd_label_meaning', 'e_discarding_impact', 'f_compostable_packaging']) {
    assert.equal(codeOf(() => parseWith(endUserInformation)({ ...provided, item: `art_55_1_${suffix}` })), undefined, suffix);
  }
  assert.equal(codeOf(() => parseWith(endUserInformation)({ ...provided, item: 'art_55_1_g_other' })), 'EPR_END_USER_INFO_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(endUserInformation)({ ...provided, channel: undefined })), 'EPR_END_USER_INFO_FIELD_REQUIRED');
  assert.equal(codeOf(() => parseWith(endUserInformation)({ countryCode: 'DE', item: provided.item, state: 'not_provided', channel: 'signposting' })), 'EPR_END_USER_INFO_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parseWith(endUserInformation)({ countryCode: 'DE', item: provided.item, state: 'not_provided' })), undefined);
  for (const url of ['javascript:alert(1)', 'ftp://example.invalid/x', 'https://', 'https://exa mple.invalid', '//example.invalid', 'data:text/html,x']) {
    assert.equal(codeOf(() => parseWith(endUserInformation)({ ...provided, informationUrl: url })), 'EPR_END_USER_INFO_FIELD_INVALID', url);
  }
  for (const url of ['https://example.invalid', 'http://example.invalid/a?b=c#d']) assert.equal(codeOf(() => parseWith(endUserInformation)({ ...provided, informationUrl: url })), undefined, url);
});

test('transfers and mandates: what must be stated together, and what may not be', () => {
  const transfer = { recipientKind: 'online_platform', recipientName: 'Marketplace', countryCode: 'FR', transferredOn: '2025-03-01', registrationReference: 'R-1' };
  assert.equal(codeOf(() => parseWith(eprTransfers)(transfer)), undefined);
  assert.equal(codeOf(() => parseWith(eprTransfers)({ ...transfer, registrationReference: undefined })), 'EPR_TRANSFER_NOTHING_STATED');
  assert.equal(codeOf(() => parseWith(eprTransfers)({ ...transfer, selfCertifiedBy: 'A' })), 'EPR_TRANSFER_FIELD_REQUIRED');
  assert.equal(codeOf(() => parseWith(eprTransfers)({ ...transfer, selfCertifiedOn: '2025-03-01' })), 'EPR_TRANSFER_FIELD_REQUIRED');
  assert.equal(codeOf(() => parseWith(eprTransfers)({ ...transfer, selfCertifiedOn: '2025-03-01', selfCertifiedBy: 'A', registrationReference: undefined })), undefined);
  assert.equal(codeOf(() => parseWith(eprTransfers)({ ...transfer, contractReference: 'C' })), 'EPR_TRANSFER_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parseWith(eprTransfers)({ ...transfer, recipientKind: 'fulfilment_service_provider', contractReference: 'C' })), undefined);
  const mandate = { representativeOperatorId: ID, countryCode: 'FR', writtenMandateReference: 'M-1', validFrom: '2026-01-01' };
  assert.equal(codeOf(() => parseWith(eprMandates)(mandate)), undefined);
  assert.equal(codeOf(() => parseWith(eprMandates)({ ...mandate, writtenMandateReference: '   ' })), 'EPR_MANDATE_FIELD_INVALID');
  assert.equal(codeOf(() => parseWith(eprMandates)({ ...mandate, validTo: '2025-12-31' })), 'EPR_MANDATE_PERIOD_INVALID');
  assert.equal(codeOf(() => parseWith(eprMandates)({ ...mandate, representativeOperatorId: 'nope' })), 'EPR_MANDATE_FIELD_INVALID');
  // The date a mandate starts may lie ahead; the date a transfer happened may not.
  assert.equal(codeOf(() => parseWith(eprMandates)({ ...mandate, validFrom: '2027-01-01' })), undefined);
  assert.equal(codeOf(() => parseWith(eprTransfers)({ ...transfer, transferredOn: '2027-01-01' })), 'EPR_TRANSFER_DATE_IN_FUTURE');
  assert.equal(codeOf(() => parseWith(eprCategories)({ annexIICategory: 22 })), undefined);
  assert.equal(codeOf(() => parseWith(eprCategories)({ annexIICategory: 23 })), 'EPR_CATEGORY_FIELD_INVALID');
});

test('the audit action names are the ones migrations 067 to 069 register', async () => {
  const sql = (await Promise.all(['067_epr_quantities_and_categories', '068_epr_producer_status_and_mandates', '069_epr_transfers_and_end_user_information']
    .map((name) => readFile(new URL(`../../../packages/database/migrations/${name}.sql`, import.meta.url), 'utf8')))).join('\n');
  for (const register of Object.values(EPR_REGISTERS)) {
    for (const action of [register.audit.recorded, register.audit.corrected]) assert.ok(sql.includes(`'${action}'`), action);
  }
});

// ---------------------------------------------------------------------------------------------------
// Query and file reading

test('statement query: a year is required, arrays and objects are refused, nothing is read as absent', () => {
  assert.deepEqual(readStatementQuery({ year: '2025' }), { year: 2025, countryCode: null, producerOperatorId: null, format: 'json' });
  assert.deepEqual(readStatementQuery({ year: '2025', countryCode: 'DE', format: 'csv', producerOperatorId: ID.toUpperCase() }), { year: 2025, countryCode: 'DE', producerOperatorId: ID, format: 'csv' });
  for (const query of [{}, { year: '25' }, { year: '1999' }, { year: '2101' }, { year: '2025.5' }]) assert.equal(codeOf(() => readStatementQuery(query)), 'EPR_YEAR_INVALID', JSON.stringify(query));
  for (const query of [{ year: ['2025'] }, { year: { a: 1 } }]) assert.equal(codeOf(() => readStatementQuery(query)), 'EPR_FORMAT_INVALID', JSON.stringify(query));
  assert.equal(codeOf(() => readStatementQuery({ year: '2025', countryCode: 'de' })), 'EPR_FORMAT_INVALID');
  assert.equal(codeOf(() => readStatementQuery({ year: '2025', format: 'xlsx' })), 'EPR_FORMAT_INVALID');
});

test('import file: the header, the width and every value are read before anything is written', () => {
  const header = 'packaging_id,country_code,period_start,period_end,quantity,quantity_unit,source';
  const good = `${header}\r\nP1,DE,2025-01-01,2025-06-30,10,piece,erp_extract\r\n"P,2",DE,2025-07-01,2025-12-31,2.5,kg,estimate`;
  const read = readQuantityCsv(good, { now: NOW });
  assert.deepEqual(read.errors, []);
  assert.deepEqual(read.rows.map((row) => row.packagingId), ['P1', 'P,2']);
  assert.equal(read.rows[1].body.quantity, 2.5);
  const bad = readQuantityCsv(`${header}\r\nP1,DE,2025-01-01,2025-06-30,1e3,piece,erp_extract\r\nP1,DE,2025-01-01,2025-06-30,1,piece,erp_extract,extra\r\nP1,de,2025-01-01,2025-06-30,1,piece,erp_extract`, { now: NOW });
  assert.deepEqual(bad.errors.map((error) => [error.row, error.code]), [[2, 'EPR_QUANTITY_FIELD_INVALID'], [3, 'EPR_IMPORT_ROW_WIDTH_INVALID'], [4, 'EPR_QUANTITY_FIELD_INVALID']]);
  assert.equal(codeOf(() => readQuantityCsv(`${header},unknown\r\n`, { now: NOW })), 'EPR_IMPORT_INVALID');
  assert.equal(codeOf(() => readQuantityCsv('packaging_id\r\nP1', { now: NOW })), 'EPR_IMPORT_INVALID');
  assert.equal(codeOf(() => readQuantityCsv(`${header}\r\n"unterminated`, { now: NOW })), 'EPR_IMPORT_INVALID');
  assert.equal(codeOf(() => readQuantityCsv(`${header}\r\n${'P1,DE,2025-01-01,2025-01-02,1,piece,erp_extract\r\n'.repeat(5001)}`, { now: NOW })), 'EPR_IMPORT_TOO_LARGE');
  assert.equal(codeOf(() => readQuantityCsv(null, { now: NOW })), 'EPR_IMPORT_INVALID');
});

// ---------------------------------------------------------------------------------------------------
// The draft rules

const K1 = JSON.parse(await readFile(new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url), 'utf8'));
// The three rules of the original fragment; Article 44(12) (registration changes, 2026.12.10) is proven in packages/rule-packages/test/rules2-package.test.mjs.
const FRAGMENT = { ...K1, rules: K1.rules.filter((rule) => rule.ruleId.startsWith('PPWR-EPR-') && rule.version === '1.0.0' && !/^PPWR-EPR-A44-\d/u.test(rule.ruleId) && !rule.ruleId.startsWith('PPWR-EPR-A47-')) };
const RULES = Object.fromEntries(FRAGMENT.rules.map((rule) => [rule.ruleId, { ...rule, id: rule.ruleId, status: rule.lifecycleStatus }]));
const R44 = RULES['PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED'];
const R45 = RULES['PPWR-EPR-A45-3-REPRESENTATIVE-MANDATE-RECORDED'];
const R55 = RULES['PPWR-EPR-A55-END-USER-INFORMATION-RECORDED'];
const evaluate = (rule, inputs) => evaluateRuleForPackaging({ assessmentId: 'A-1', rule, input: inputs, at: NOW });

test('the fragment is a valid draft rule package that names its limits', () => {
  const validated = validateRulePackage(FRAGMENT);
  assert.equal(validated.rules.length, 3);
  for (const rule of FRAGMENT.rules) {
    assert.equal(rule.lifecycleStatus, 'draft');
    assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review');
    assert.equal(rule.effectiveFrom, '2026-08-12');
    assert.match(rule.sourceReference, /legal review/u);
  }
  for (const rule of [R44, R45]) assert.match(rule.sourceReference, /Article 44\(14\)/u, rule.ruleId);
  // The suspension of Article 45(3) is said not to be modelled, and no input could carry a tonnage that would switch it on.
  assert.match(R45.sourceReference, /not published in the Official Journal/u);
  assert.match(R45.sourceReference, /not coded as in force/u);
  for (const rule of FRAGMENT.rules) assert.ok(rule.requiredInputs.every((name) => !/tonne|kg|suspen/iu.test(name)), rule.ruleId);
  assert.match(R55.sourceReference, /2028-08-12/u);
});

test('Article 44: a missing registration number is UNKNOWN, a recorded one PASS, no first market NOT_APPLICABLE', () => {
  const markets = [{ countryCode: 'DE', marketRole: 'first_market', withdrawnOn: null }];
  const references = [{ countryCode: 'DE', producerOperatorId: ID, registrationReference: null }];
  const unknown = evaluate(R44, computeEprRuleInputs({ markets, references, at: NOW }).inputs);
  assert.equal(unknown.outcome, 'UNKNOWN');
  assert.deepEqual(unknown.missingInputs, ['derived.eprFirstMarketRegistrationMissingCount']);
  const pass = evaluate(R44, computeEprRuleInputs({ markets, references, statuses: [{ operatorId: ID, countryCode: 'DE', basis: 'art_3_1_15_a', registrationNumber: 'N-1' }], at: NOW }).inputs);
  assert.equal(pass.outcome, 'PASS');
  const none = evaluate(R44, computeEprRuleInputs({ markets: [{ countryCode: 'DE', marketRole: 'subsequent_market', withdrawnOn: null }], references, at: NOW }).inputs);
  assert.equal(none.outcome, 'NOT_APPLICABLE');
  const unstated = evaluate(R44, computeEprRuleInputs({ markets: [{ countryCode: 'DE', marketRole: null, withdrawnOn: null }], references, at: NOW }).inputs);
  assert.equal(unstated.outcome, 'UNKNOWN', 'no market role stated is not "no first market"');
  const nothing = evaluate(R44, computeEprRuleInputs({ at: NOW }).inputs);
  assert.notEqual(nothing.outcome, 'FAIL');
});

test('no combination of absent records can make Articles 44 or 45(3) FAIL', () => {
  const marketSets = [[], [{ countryCode: 'DE', marketRole: 'first_market' }], [{ countryCode: 'DE', marketRole: null }], [{ countryCode: 'DE', marketRole: 'first_market' }, { countryCode: 'FR', marketRole: 'first_market' }]];
  const referenceSets = [[], [{ countryCode: 'DE', producerOperatorId: ID, registrationReference: null }], [{ countryCode: 'DE', producerOperatorId: null, registrationReference: 'X' }]];
  const statusSets = [[], [{ operatorId: ID, countryCode: 'DE', basis: 'art_3_1_15_d', registrationNumber: null }], [{ operatorId: ID, countryCode: 'DE', basis: 'art_3_1_15_a', registrationNumber: 'N' }]];
  const mandateSets = [[], [{ representedOperatorId: ID, representativeOperatorId: 'R', countryCode: 'DE', validFrom: '2026-01-01', validTo: null }]];
  let evaluated = 0;
  for (const markets of marketSets) for (const references of referenceSets) for (const statuses of statusSets) for (const mandates of mandateSets) {
    const { inputs } = computeEprRuleInputs({ markets, references, statuses, mandates, at: NOW });
    for (const rule of [R44, R45]) {
      assert.notEqual(evaluate(rule, inputs).outcome, 'FAIL', JSON.stringify({ markets, references, statuses, mandates }));
      evaluated += 1;
    }
  }
  assert.equal(evaluated, 4 * 3 * 3 * 2 * 2);
  // Negative control: the rules CAN fail, when a positive count is supplied. The inputs above never carry one.
  assert.equal(evaluate(R44, { 'derived.eprFirstMarketCount': 1, 'derived.eprFirstMarketRegistrationMissingCount': 1 }).outcome, 'FAIL');
  assert.equal(evaluate(R45, { 'derived.eprRepresentativeRequiredCountryCount': 1, 'derived.eprRepresentativeMandateMissingCount': 1 }).outcome, 'FAIL');
});

test('Article 45(3): needed only where a person stated point (c) or (d); a recorded current mandate passes', () => {
  const markets = [{ countryCode: 'DE', marketRole: 'first_market' }];
  const references = [{ countryCode: 'DE', producerOperatorId: ID, registrationReference: null }];
  const statusD = { operatorId: ID, countryCode: 'DE', basis: 'art_3_1_15_d', registrationNumber: 'N' };
  assert.equal(evaluate(R45, computeEprRuleInputs({ markets, references, statuses: [statusD], at: NOW }).inputs).outcome, 'UNKNOWN');
  const mandate = { representedOperatorId: ID, representativeOperatorId: 'R', countryCode: 'DE', validFrom: '2026-01-01', validTo: null };
  assert.equal(evaluate(R45, computeEprRuleInputs({ markets, references, statuses: [statusD], mandates: [mandate], at: NOW }).inputs).outcome, 'PASS');
  assert.equal(evaluate(R45, computeEprRuleInputs({ markets, references, statuses: [{ ...statusD, basis: 'art_3_1_15_a' }], at: NOW }).inputs).outcome, 'NOT_APPLICABLE');
  assert.equal(evaluate(R45, computeEprRuleInputs({ markets, references, statuses: [], at: NOW }).inputs).outcome, 'UNKNOWN');
});

test('Article 55: FAIL only from a recorded "not provided"; a PRO with a valid agreement takes the duty away', () => {
  const markets = [{ countryCode: 'DE', marketRole: 'first_market' }];
  const references = [{ countryCode: 'DE', producerOperatorId: ID, registrationReference: null }];
  const status = { operatorId: ID, countryCode: 'DE', basis: 'art_3_1_15_a', registrationNumber: 'N', fulfilmentMode: 'individual' };
  const item = (suffix, state) => ({ operatorId: ID, countryCode: 'DE', item: `art_55_1_${suffix}`, state });
  const all = ['a_prevention_role', 'b_reuse_arrangements', 'c_separate_collection', 'e_discarding_impact'];
  // Point (f) concerns compostable packaging only (review R1b N5): `compostable: false` leaves it out, null leaves it open.
  const run = (statuses, endUserInfo, at = NOW, compostable = false) => evaluate(R55, computeEprRuleInputs({ markets, references, statuses, endUserInfo, compostable, at }).inputs);
  assert.equal(run([status], all.map((s) => item(s, 'provided'))).outcome, 'PASS');
  assert.equal(run([status], all.slice(0, 2).map((s) => item(s, 'provided'))).outcome, 'UNKNOWN');
  assert.equal(run([status], [...all.slice(0, 3).map((s) => item(s, 'provided')), item('e_discarding_impact', 'not_provided')]).outcome, 'FAIL');
  assert.equal(run([status], []).outcome, 'UNKNOWN', 'nothing recorded is not a failure');
  assert.equal(run([{ ...status, fulfilmentMode: 'producer_responsibility_organisation', proAgreementValidFrom: '2026-01-01', proAgreementValidTo: null }], []).outcome, 'NOT_APPLICABLE');
  assert.equal(run([status], all.map((s) => item(s, 'provided')), NOW, null).outcome, 'UNKNOWN', 'compostability not recorded: point (f) stays open, never a pass');
  // From 12 August 2028 point (d) is required as well.
  assert.equal(run([status], all.map((s) => item(s, 'provided')), new Date('2028-09-01T00:00:00Z')).outcome, 'UNKNOWN');
  assert.equal(run([status], [...all, 'd_label_meaning'].map((s) => item(s, 'provided')), new Date('2028-09-01T00:00:00Z')).outcome, 'PASS');
});
