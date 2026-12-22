// Unit tests for the logic of `packaging-markets-service.mjs` that needs no database: what a caller may send, and the
// refusals the API makes before a constraint of migration 056 would. The database half (append-only grants, the
// "one original" and "replace once" indexes, the supersede key across countries) is asserted by migration 056 when it
// is applied, and exercised through HTTP in `packaging-markets-api.integration.test.mjs`.
//
// Article 44(2): registration "in each Member State where they make packaging [...] available [...] for the first
// time". Articles 15(8), 18(6) and 19(5): the authority of each Member State in which the packaging was made available.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { errorMessage, errorMessageTemplate } from '../src/error-messages.mjs';
import {
  MARKET_ROLES,
  parsePackagingMarket,
  rejectPackagingMarketRewrite,
} from '../src/packaging-markets-service.mjs';

// The clock is injected everywhere: 2026-12-21 12:00 UTC.
const NOW = new Date('2026-12-21T12:00:00.000Z');
const PREVIOUS = '11111111-1111-4111-8111-111111111111';
const LOCALES = ['en', 'pl', 'de'];

function attempt(operation) {
  try {
    return { value: operation() };
  } catch (error) {
    return { error };
  }
}
const codeOf = (operation) => attempt(operation).error?.code;
const market = (overrides = {}) => ({ countryCode: 'FR', ...overrides });
const parse = (body) => parsePackagingMarket(body, { now: NOW });

test('a market states its country and nothing else is required; everything unstated is null, never defaulted', () => {
  const parsed = parse(market());
  assert.deepEqual(parsed, { countryCode: 'FR', marketRole: null, firstMadeAvailableOn: null, withdrawnOn: null, supersedesId: null });
  for (const empty of [null, '', undefined]) {
    const withEmpties = parse(market({ marketRole: empty, firstMadeAvailableOn: empty, withdrawnOn: empty, supersedesId: empty }));
    assert.equal(withEmpties.marketRole, null);
    assert.equal(withEmpties.firstMadeAvailableOn, null);
    assert.equal(withEmpties.withdrawnOn, null);
    assert.equal(withEmpties.supersedesId, null);
  }
});

test('the country is required and is exactly two capital letters: no lower-casing, no padding, no longer code', () => {
  assert.equal(codeOf(() => parse({})), 'PACKAGING_MARKET_FIELD_REQUIRED');
  assert.equal(codeOf(() => parse({ countryCode: '' })), 'PACKAGING_MARKET_FIELD_REQUIRED');
  assert.equal(codeOf(() => parse({ countryCode: null })), 'PACKAGING_MARKET_FIELD_REQUIRED');
  for (const countryCode of ['fr', 'Fr', ' FR', 'FRA', 'F', 'F1', 12, ['FR'], true]) {
    assert.equal(codeOf(() => parse({ countryCode })), 'PACKAGING_MARKET_FIELD_INVALID', JSON.stringify(countryCode));
  }
  // The register does not decide membership of the Union; the shape is the only check.
  assert.equal(parse({ countryCode: 'XX' }).countryCode, 'XX');
});

test('the two roles are accepted and any other value is refused', () => {
  assert.deepEqual([...MARKET_ROLES], ['first_market', 'subsequent_market']);
  for (const marketRole of MARKET_ROLES) assert.equal(parse(market({ marketRole })).marketRole, marketRole);
  for (const marketRole of ['main', 'FIRST_MARKET', 1, true]) {
    assert.equal(codeOf(() => parse(market({ marketRole }))), 'PACKAGING_MARKET_FIELD_INVALID', JSON.stringify(marketRole));
  }
});

test('dates: a date that does not exist, a date outside the range and a date in the future are refused', () => {
  for (const field of ['firstMadeAvailableOn', 'withdrawnOn']) {
    assert.equal(codeOf(() => parse(market({ [field]: '2026-02-30' }))), 'PACKAGING_MARKET_DATE_INVALID', field);
    assert.equal(codeOf(() => parse(market({ [field]: '1999-12-31' }))), 'PACKAGING_MARKET_DATE_INVALID', field);
    assert.equal(codeOf(() => parse(market({ [field]: '21.12.2026' }))), 'PACKAGING_MARKET_DATE_INVALID', field);
    assert.equal(codeOf(() => parse(market({ [field]: 20261201 }))), 'PACKAGING_MARKET_DATE_INVALID', field);
    assert.equal(codeOf(() => parse(market({ [field]: '2026-12-22' }))), 'PACKAGING_MARKET_DATE_IN_FUTURE', field);
    // The boundary: today is accepted.
    assert.equal(parse(market({ [field]: '2026-12-21' }))[field], '2026-12-21');
  }
});

test('a withdrawal before the first availability is refused with its own code; the same day and a later day are accepted', () => {
  const refused = attempt(() => parse(market({ firstMadeAvailableOn: '2026-06-02', withdrawnOn: '2026-06-01' }))).error;
  assert.equal(refused.code, 'PACKAGING_MARKET_WITHDRAWN_BEFORE_AVAILABLE');
  assert.equal(refused.status, 422);
  assert.equal(parse(market({ firstMadeAvailableOn: '2026-06-01', withdrawnOn: '2026-06-01' })).withdrawnOn, '2026-06-01');
  assert.equal(parse(market({ firstMadeAvailableOn: '2026-06-01', withdrawnOn: '2026-07-01' })).withdrawnOn, '2026-07-01');
  // Only one of the two stated: nothing to compare, nothing refused, nothing invented.
  assert.equal(parse(market({ withdrawnOn: '2026-06-01' })).firstMadeAvailableOn, null);
});

test('an identifier that is not a UUID is refused, and a UUID is normalised to lower case', () => {
  assert.equal(codeOf(() => parse(market({ supersedesId: 'not-a-uuid' }))), 'PACKAGING_MARKET_FIELD_INVALID');
  assert.equal(codeOf(() => parse(market({ supersedesId: 12 }))), 'PACKAGING_MARKET_FIELD_INVALID');
  assert.equal(parse(market({ supersedesId: PREVIOUS.toUpperCase() })).supersedesId, PREVIOUS);
});

test('an unknown field is refused by name, and a tenant or an origin in the body is an unknown field', () => {
  const unknown = attempt(() => parse(market({ tenantId: PREVIOUS }))).error;
  assert.equal(unknown.code, 'PACKAGING_MARKET_FIELD_UNKNOWN');
  assert.match(unknown.message, /"tenantId"/u);
  for (const field of ['origin', 'recordedBy', 'packagingId', 'id']) {
    assert.equal(codeOf(() => parse(market({ [field]: 'x' }))), 'PACKAGING_MARKET_FIELD_UNKNOWN', field);
  }
});

test('a body that is not an object is refused', () => {
  for (const body of [null, 'text', 7, [], undefined]) {
    assert.equal(codeOf(() => parse(body)), 'REQUEST_BODY_INVALID');
  }
});

test('a rewrite is refused with its own code and 405, not left to answer 404', () => {
  const refusal = rejectPackagingMarketRewrite();
  assert.ok(refusal instanceof Error, 'the function returns the error; the route throws it');
  assert.equal(refusal.code, 'PACKAGING_MARKET_RECORD_IMMUTABLE');
  assert.equal(refusal.status, 405);
});

test('every code the service raises has three different texts in EN, PL and DE', async () => {
  const source = await readFile(new URL('../src/packaging-markets-service.mjs', import.meta.url), 'utf8');
  const codes = [...new Set([...source.matchAll(/'(PACKAGING_MARKET_[A-Z_]+)'/gu)].map((match) => match[1]))];
  assert.equal(codes.length, 12, `expected 12 codes, found ${codes.join(', ')}`);
  for (const code of codes) {
    const texts = LOCALES.map((locale) => errorMessageTemplate(locale, code));
    for (const [index, text] of texts.entries()) assert.equal(typeof text, 'string', `${code} has no ${LOCALES[index]} text`);
    assert.equal(new Set(texts).size, 3, `${code} repeats a text between languages`);
  }
});

test('the localised refusal keeps the field name', () => {
  assert.match(errorMessage('pl', 'PACKAGING_MARKET_FIELD_REQUIRED', 'Field "countryCode" is required.'), /countryCode/u);
  assert.match(errorMessage('de', 'PACKAGING_MARKET_WITHDRAWN_BEFORE_AVAILABLE', 'Field "withdrawnOn" is earlier than "firstMadeAvailableOn".'), /withdrawnOn/u);
});
