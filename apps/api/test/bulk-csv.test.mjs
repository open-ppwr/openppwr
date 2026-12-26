// Reading a bulk CSV file against a register description (apps/api/src/bulk-csv.mjs), and the register descriptions of
// apps/api/src/bulk-registers.mjs. No database. Each rule has a case that must pass and a case that must be refused.
//
//   cd apps/api && node ../../scripts/testing/run-unit-tests.mjs test/bulk-csv.test.mjs

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BULK_LIMITS, columnOfError, readBulkCsv, templateCsv } from '../src/bulk-csv.mjs';
import { BULK_REGISTERS, bulkRegister, describeBulkRegister } from '../src/bulk-registers.mjs';
import { BULK_MESSAGES } from '../src/bulk-messages.mjs';

const spec = bulkRegister('packaging-markets');
// The registers of migrations 120-132.
const ADDED_KEYS = ['substance-report-links', 'language-records', 'innovative-decisions', 'packaging-marks', 'recorded-infringements', 'recycling-design-statements',
  'recycling-process-statements', 'beverage-sales-parts', 'distributor-pools', 'distributor-pool-members', 'reuse-report-submissions', 'producer-draft-particulars', 'draft-report-categories',
  // Migrations 130-132.
  'component-separability', 'label-statements', 'data-carriers', 'sales-area-exemptions'];
const code = (fn) => { try { fn(); } catch (error) { return error; } return null; };

test('a well-formed file becomes one request body per row, with empty cells left out', () => {
  const read = readBulkCsv('packaging_id,country_code,market_role,withdrawn_on\r\nPKG-1,DE,,\r\nPKG-2,FR,importer,2026-01-31\r\n', spec);
  assert.equal(read.errors.length, 0);
  assert.deepEqual(read.rows.map((row) => row.body), [
    { packagingId: 'PKG-1', countryCode: 'DE' },
    { packagingId: 'PKG-2', countryCode: 'FR', marketRole: 'importer', withdrawnOn: '2026-01-31' },
  ]);
  assert.deepEqual(read.rows.map((row) => row.line), [2, 3]);
});

test('RFC 4180: quoted commas, doubled quotes and line breaks inside a field stay in the field', () => {
  const read = readBulkCsv('packaging_id,element,element_kind,medium\r\n"PKG,1","say ""x""\r\nnext",batch,on_packaging\r\n', bulkRegister('packaging-identification'));
  assert.equal(read.errors.length, 0);
  assert.equal(read.rows[0].body.packagingId, 'PKG,1');
  assert.equal(read.rows[0].body.element, 'say "x"\r\nnext');
});

test('negative: an unterminated quote is a syntax refusal naming the record, not a shifted column', () => {
  const error = code(() => readBulkCsv('packaging_id,country_code\r\n"PKG-1,DE\r\n', spec));
  assert.equal(error.code, 'BULK_IMPORT_INVALID');
  assert.ok(error.rowErrors.length >= 1);
  assert.equal(error.rowErrors[0].code, 'BULK_CSV_SYNTAX_INVALID');
});

test('header: unknown column, duplicated column and missing required column are refused', () => {
  assert.equal(code(() => readBulkCsv('packaging_id,country_code,colour\r\nP,DE,red\r\n', spec)).code, 'BULK_HEADER_INVALID');
  assert.equal(code(() => readBulkCsv('packaging_id,country_code,country_code\r\nP,DE,DE\r\n', spec)).code, 'BULK_HEADER_INVALID');
  assert.equal(code(() => readBulkCsv('packaging_id\r\nP\r\n', spec)).code, 'BULK_HEADER_INVALID');
  assert.equal(code(() => readBulkCsv('', spec)).code, 'BULK_IMPORT_INVALID');
});

test('a row of the wrong width is a row error with its line, and the other rows are still read', () => {
  const read = readBulkCsv('packaging_id,country_code\r\nP1,DE\r\nP2\r\nP3,FR,extra\r\n', spec);
  assert.equal(read.rows.length, 1);
  assert.deepEqual(read.errors.map((error) => [error.row, error.code]), [[3, 'BULK_ROW_WIDTH_INVALID'], [4, 'BULK_ROW_WIDTH_INVALID']]);
  assert.equal(read.rowsChecked, 3);
});

test('limits: over the row limit and over the byte limit are refused before any row is read', () => {
  const header = 'packaging_id,country_code\r\n';
  const rows = (n) => header + Array.from({ length: n }, (_, i) => `P${i},DE\r\n`).join('');
  assert.equal(readBulkCsv(rows(BULK_LIMITS.maxRows), spec).rows.length, BULK_LIMITS.maxRows);
  const tooMany = code(() => readBulkCsv(rows(BULK_LIMITS.maxRows + 1), spec));
  assert.equal(tooMany.code, 'BULK_IMPORT_TOO_LARGE');
  assert.equal(tooMany.status, 413);
  assert.equal(code(() => readBulkCsv(header + 'P,' + 'x'.repeat(100), spec, { limits: { ...BULK_LIMITS, maxBytes: 50 } })).code, 'BULK_IMPORT_TOO_LARGE');
});

test('the template is the header only, in column order, so an unedited template imports nothing', () => {
  for (const register of BULK_REGISTERS) {
    const text = templateCsv(register);
    assert.equal(text, `${register.columns.map((item) => item.name).join(',')}\r\n`);
    assert.equal(readBulkCsv(text, register).rows.length, 0);
  }
});

test('a service message naming a field is attributed to the CSV column of that field', () => {
  assert.deepEqual(columnOfError(spec, 'Field "countryCode" is not a country.'), { field: 'countryCode', column: 'country_code' });
  assert.deepEqual(columnOfError(spec, 'Something else.'), { field: null, column: null });
  assert.equal(columnOfError(spec, 'Field "nonsense" is bad.').column, null);
});

test('register descriptions: every register, required columns, permission named, no internal names leaked', () => {
  assert.deepEqual(BULK_REGISTERS.map((register) => register.key).sort(), ['art91-formats', 'chain-of-custody', 'home-composting', 'home-composting-requirements', 'industrial-compostability', 'operator-verifications', 'packaging-identification', 'packaging-markets', 'packaging-operators', 'plant-production', 'transport-annual-units',
    ...ADDED_KEYS].sort());
  for (const register of BULK_REGISTERS) {
    const described = describeBulkRegister(register);
    assert.equal(described.columns[0].name, ['operator_id', 'component_id'].find((name) => name === described.columns[0].name) ?? 'packaging_id');
    assert.equal(described.columns[0].required, true);
    assert.match(described.permission, /^(packaging:write|gap:manage)$/u);
    assert.deepEqual(Object.keys(described), ['key', 'title', 'permission', 'columns']);
    assert.equal(bulkRegister(register.key), register);
  }
  assert.equal(bulkRegister('identities'), null);
  assert.equal(bulkRegister('__proto__'), null);
});

test('messages: every locale carries the same codes, and the same placeholders', () => {
  const codes = Object.keys(BULK_MESSAGES.en).sort();
  for (const locale of ['pl', 'de']) {
    assert.deepEqual(Object.keys(BULK_MESSAGES[locale]).sort(), codes, locale);
    for (const key of codes) assert.equal(BULK_MESSAGES[locale][key].includes('{field}'), BULK_MESSAGES.en[key].includes('{field}'), `${locale} ${key}`);
  }
});
