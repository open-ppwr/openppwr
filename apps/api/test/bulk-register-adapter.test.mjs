// The CSV form of the registers of migrations 120-132 (`src/bulk-register-adapter.mjs`, `src/bulk-registers.mjs`). No database.
// Each rule has a case that must pass and a case that must be refused.

import assert from 'node:assert/strict';
import test from 'node:test';
import { appendOnlyBulk } from '../src/bulk-register-adapter.mjs';
import { readBulkCsv } from '../src/bulk-csv.mjs';
import { BULK_REGISTERS, bulkRegister } from '../src/bulk-registers.mjs';
import { exchangeResource } from '../src/bulk-export-service.mjs';
import { importKind } from '../src/import-kinds.mjs';
import { registerDeclaredRecordRoutes } from '../src/declared-records-service.mjs';
import { registerAwaitingActRecordRoutes } from '../src/awaiting-act-records-service.mjs';
import { registerActIndependentRecordRoutes } from '../src/act-independent-records-service.mjs';

// The single-row POST routes of the two modules: the fields they accept (which identify the register) and the permission they ask.
const fieldKey = (names) => names.filter((name) => !['supersedesId', 'packagingId', 'operatorId'].includes(name)).sort().join(',');
function routes() {
  const found = [];
  const app = { get() {}, put() {}, delete() {}, post(path, ...handlers) { found.push(handlers.at(-1).mirror); } };
  const nothing = () => () => {};
  const deps = { express: { json: nothing }, pool: null, rateLimit: nothing, asyncRoute: (handler) => handler, requirePermission() {}, parsePagination() {}, requirePkgId: (id) => id, requireUuid: (id) => id };
  registerDeclaredRecordRoutes(app, deps);
  registerAwaitingActRecordRoutes(app, deps);
  registerActIndependentRecordRoutes(app, deps);
  return found;
}

// What is missing or differs: a route whose register has no CSV description, or one that asks another permission.
function gaps(registers, described) {
  return registers.flatMap(({ fields, permission }) => {
    const spec = described.find((item) => item.exchange && fieldKey(item.columns.map((column) => column.field)) === fields);
    if (!spec) return [`${fields}: no CSV description`];
    return spec.permission === permission ? [] : [`${spec.key}: ${spec.permission} instead of ${permission}`];
  });
}

const routeRegisters = () => routes().map((mirror) => ({ fields: fieldKey(Object.keys(mirror.request.body.properties)), permission: mirror.permission }));

test('every register of the three modules has a CSV form with the permission of its single-row route', () => {
  const found = routeRegisters();
  assert.equal(found.length, 16);
  assert.equal(new Set(found.map((item) => item.fields)).size, 16);
  assert.deepEqual(gaps(found, BULK_REGISTERS), []);
});

test('negative control: a removed description and a route that asks another permission are reported', () => {
  const found = routeRegisters();
  assert.equal(gaps(found, BULK_REGISTERS.filter((spec) => spec.key !== 'packaging-marks')).length, 1);
  assert.equal(gaps(found.map((item) => ({ ...item, permission: 'gap:manage' })), BULK_REGISTERS).length, 10);
});

test('the columns follow the register, and a header with a column it does not have is refused', () => {
  const spec = bulkRegister('beverage-sales-parts');
  assert.deepEqual(spec.columns.map((column) => column.name), ['operator_id', 'country_code', 'calendar_year', 'part', 'measure', 'reusable_in_system_quantity', 'other_quantity', 'evidence_id', 'supersedes_id']);
  const header = spec.columns.map((column) => column.name).join(',');
  assert.equal(readBulkCsv(`${header}\r\n${'x,'.repeat(8)}\r\n`, spec).rows.length, 1);
  assert.throws(() => readBulkCsv(`${header},recorded_by\r\n`, spec), (error) => error.code === 'BULK_HEADER_INVALID');
  assert.throws(() => readBulkCsv(`${header},tenant_id\r\n`, spec), (error) => error.code === 'BULK_HEADER_INVALID');
});

test('a row reaches the register with typed values; a value that is not of the type and a scope that is no identifier are refused', async () => {
  const calls = [];
  const register = {
    prefix: 'SAMPLE',
    shape: { table: 'samples', scopeColumns: ['operator_id'], fields: [{ name: 'calendarYear', column: 'calendar_year', type: 'integer' }, { name: 'included', column: 'included', type: 'boolean' }, { name: 'share', column: 'share', type: 'number' }] },
    record: async (_pool, _identity, subject, body) => { calls.push([subject, body]); return { id: 'r' }; },
  };
  const spec = appendOnlyBulk({ key: 'samples', title: 'Samples', register });
  assert.equal(spec.permission, 'gap:manage');
  const operator = '11111111-1111-4111-8111-111111111111';
  await spec.record(null, {}, operator, { calendarYear: '2025', included: 'no', share: '12.5' });
  await spec.record(null, {}, operator, { calendarYear: '-1', included: 'maybe', share: '1,5' });
  assert.deepEqual(calls, [[operator, { calendarYear: 2025, included: false, share: 12.5 }], [operator, { calendarYear: '-1', included: 'maybe', share: '1,5' }]]);
  await assert.rejects(spec.record(null, {}, "1' OR '1'='1", {}), (error) => error.code === 'SAMPLE_FIELD_INVALID');
  assert.equal(calls.length, 2);
});

test('a register with a scope that has no CSV column is refused when it is described', () => {
  const register = { prefix: 'X', shape: { table: 'x', scopeColumns: ['site_id'], fields: [] } };
  assert.throws(() => appendOnlyBulk({ key: 'x', title: 'X', register }), /no CSV column/u);
});

test('the exchange export of a new register writes current rows of the tenant only', () => {
  const sql = exchangeResource(importKind('register:producer-draft-particulars')).inner().sql;
  assert.match(sql, /WHERE t\.tenant_id = \$1/u);
  assert.match(sql, /NOT EXISTS \(SELECT 1 FROM producer_draft_particulars later/u);
  assert.doesNotMatch(exchangeResource(importKind('register:recorded-infringements')).inner().sql, /NOT EXISTS/u);
});
