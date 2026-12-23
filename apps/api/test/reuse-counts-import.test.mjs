// The beverage sales import is one transaction: a refused row rolls the whole file back and is named by its line, and a dry run
// refuses what the import would refuse (a subject twice in the file, a subject already recorded), then rolls back.
//
// No database: the register and the connection are stand-ins that record what was asked of them. The register's own checks
// (a subject that already has a record) are the register's tests; what is tested here is what the import does with their answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { beverageSales, importBeverageSalesCsv } from '../src/reuse-counts-service.mjs';

const NOW = new Date('2027-06-01T12:00:00Z');
const HEADER = 'country_code,calendar_year,beverage_class,measure,reusable_in_system_quantity,other_quantity';
const identity = { tenantId: 'T', actorId: 'A' };
const csv = (...rows) => `${[HEADER, ...rows].join('\n')}\n`;

function fakes({ refuseLines = {}, existing = new Set() } = {}) {
  const log = [];
  const client = {
    async query(sql) {
      log.push(String(sql).trim().split(/\s+/u).slice(0, 3).join(' '));
      return { rows: [{ ok: 1 }], rowCount: 1 };
    },
    release() {},
  };
  const pool = { connect: async () => client };
  let lineOfCall = 0;
  const register = {
    parse: (body, options) => beverageSales.parse(body, options),
    async record(_pool, _identity, _operator, body, { client: given }) {
      assert.equal(given, client, 'every row is recorded on the one connection of the one transaction');
      lineOfCall += 1;
      const key = `${body.countryCode}|${body.calendarYear}|${body.beverageClass}|${body.measure}`;
      if (existing.has(key)) throw Object.assign(new Error('This subject already has a record.'), { code: 'BEVERAGE_SALES_ALREADY_RECORDED', status: 409 });
      if (refuseLines[lineOfCall]) throw Object.assign(new Error('refused'), { code: refuseLines[lineOfCall], status: 422 });
      log.push(`RECORD ${key}`);
      return { id: `id-${lineOfCall}` };
    },
  };
  return { pool, register, log, ended: () => ({ committed: log.includes('COMMIT'), rolledBack: log.includes('ROLLBACK') }) };
}

test('a refused fifth row rolls the whole file back: nothing committed, the refused line is named, no row is reported as written', async () => {
  const f = fakes({ refuseLines: { 5: 'BEVERAGE_SALES_ALREADY_RECORDED' } });
  const rows = Array.from({ length: 5 }, (_, i) => `DE,${2030 + i},alcoholic,sales_units,1,2`);
  await assert.rejects(
    importBeverageSalesCsv(f.pool, identity, 'op', csv(...rows), { now: NOW, register: f.register }),
    (error) => error.code === 'BULK_IMPORT_REJECTED' && error.status === 422 && error.rowErrors.length === 1 && error.rowErrors[0].row === 6 && error.rowErrors[0].code === 'BEVERAGE_SALES_ALREADY_RECORDED' && error.alreadyRecorded === undefined,
  );
  assert.deepEqual(f.ended(), { committed: false, rolledBack: true });
});

test('every refused row is named, not only the first', async () => {
  const f = fakes({ refuseLines: { 2: 'BEVERAGE_SALES_ALREADY_RECORDED', 4: 'BEVERAGE_SALES_REFERENCE_NOT_FOUND' } });
  const rows = Array.from({ length: 4 }, (_, i) => `DE,${2030 + i},alcoholic,sales_units,1,2`);
  await assert.rejects(
    importBeverageSalesCsv(f.pool, identity, 'op', csv(...rows), { now: NOW, register: f.register }),
    (error) => error.rowErrorsTotal === 2 && error.rowErrors.map((item) => item.row).join() === '3,5',
  );
  assert.equal(f.ended().committed, false);
});

test('a subject twice in the file is refused in a dry run, naming both lines', async () => {
  const f = fakes();
  await assert.rejects(
    importBeverageSalesCsv(f.pool, identity, 'op', csv('DE,2030,alcoholic,sales_units,1,2', 'DE,2031,alcoholic,sales_units,1,2', 'DE,2030,alcoholic,sales_units,5,6'), { dryRun: true, now: NOW, register: f.register }),
    (error) => error.code === 'BULK_IMPORT_REJECTED' && error.rowErrors.length === 1 && error.rowErrors[0].row === 4 && /line 2/u.test(error.rowErrors[0].message) && error.rowErrors[0].code === 'BEVERAGE_SALES_DUPLICATE_IN_FILE',
  );
  assert.deepEqual(f.log.filter((entry) => entry.startsWith('RECORD')), [], 'nothing was even tried: the duplicate is found before the database');
});

test('a dry run refuses a subject that is already recorded, and a clean dry run records through the transaction and rolls it back', async () => {
  const taken = fakes({ existing: new Set(['DE|2030|alcoholic|sales_units']) });
  await assert.rejects(
    importBeverageSalesCsv(taken.pool, identity, 'op', csv('DE,2030,alcoholic,sales_units,1,2'), { dryRun: true, now: NOW, register: taken.register }),
    (error) => error.rowErrors[0].row === 2 && error.rowErrors[0].code === 'BEVERAGE_SALES_ALREADY_RECORDED',
  );
  const clean = fakes();
  const result = await importBeverageSalesCsv(clean.pool, identity, 'op', csv('DE,2030,alcoholic,sales_units,1,2', 'DE,2030,non_alcoholic,volume_litres,0.5,1'), { dryRun: true, now: NOW, register: clean.register });
  assert.deepEqual([result.status, result.dryRun, result.imported], ['valid', true, 0]);
  assert.equal(clean.log.filter((entry) => entry.startsWith('RECORD')).length, 2, 'the rows went through the same recording as the import');
  assert.deepEqual(clean.ended(), { committed: false, rolledBack: true }, 'and were rolled back');
});

test('control: a clean import is one transaction that commits, with the row numbers of the records', async () => {
  const f = fakes();
  const result = await importBeverageSalesCsv(f.pool, identity, 'op', csv('DE,2030,alcoholic,sales_units,1,2', 'DE,2031,alcoholic,sales_units,1,2'), { now: NOW, register: f.register });
  assert.deepEqual([result.status, result.imported, result.records.map((r) => r.row).join()], ['accepted', 2, '2,3']);
  assert.equal(f.log.filter((entry) => entry === 'BEGIN').length, 1, 'one transaction for the whole file');
  assert.deepEqual(f.ended(), { committed: true, rolledBack: false });
});

// ---- R4b-01: the refused lines reach the caller of the route, in the language of the request -------------------------------------------------
import { registerReuseCountsRoutes } from '../src/reuse-counts-service.mjs';
import { errorMessage } from '../src/error-messages.mjs';

function importRoute() {
  const handlers = {};
  const app = { get() {}, post(path, ...chain) { handlers[path] = chain.at(-1); }, put() {}, patch() {}, delete() {} };
  const pass = () => (_request, _response, next) => next?.();
  registerReuseCountsRoutes(app, {
    express: { raw: pass, json: pass }, pool: { connect: async () => { throw new Error('the pool must not be used'); } }, rateLimit: pass, asyncRoute: (handler) => handler,
    requirePermission() {}, requirePkgId: (value) => value, requireUuid: (value) => value, withTenantTransaction: async () => ({}), isAllowed: () => true, parsePagination: () => ({}), scopeToOwn: () => null,
  });
  return handlers['/v1/economic-operators/:id/beverage-sales/import'];
}
async function call(text, language) {
  const out = {};
  const response = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
  const request = { identity, params: { id: 'op' }, query: { dryRun: 'true' }, body: Buffer.from(text), get: (name) => (name === 'accept-language' ? language : undefined) };
  await importRoute()(request, response);
  return out;
}

test('the route answers a refused file with 422 and the list of refused lines, in the language of the request', async () => {
  const text = csv('DE,2030,alcoholic,sales_units,1,2', 'DE,2031,alcoholic,sales_units,1,2', 'DE,2030,alcoholic,sales_units,5,6', 'DE,2031,alcoholic,sales_units,5,6');
  const en = await call(text, 'en');
  assert.equal(en.status, 422);
  assert.equal(en.body.error.code, 'BULK_IMPORT_REJECTED');
  assert.deepEqual(en.body.error.rowErrors.map((item) => [item.row, item.code, item.firstLine]), [[4, 'BEVERAGE_SALES_DUPLICATE_IN_FILE', 2], [5, 'BEVERAGE_SALES_DUPLICATE_IN_FILE', 3]]);
  assert.equal(en.body.error.rowErrorsTotal, 2);
  assert.match(en.body.error.rowErrors[0].message, /line 2/u);
  const pl = await call(text, 'pl');
  const de = await call(text, 'de');
  assert.match(pl.body.error.rowErrors[0].message, /wcześniejszym wierszu/u);
  assert.match(de.body.error.rowErrors[0].message, /früheren Zeile/u);
  assert.notEqual(pl.body.error.message, en.body.error.message);
  assert.equal(errorMessage('de', 'BEVERAGE_SALES_DUPLICATE_IN_FILE', 'x').includes('x'), false);
});

test('an error without a list of rows is passed on to the shared responder, not swallowed', async () => {
  await assert.rejects(call('country_code,unknown\nDE,1\n', 'en'), (error) => error.code === 'BULK_HEADER_INVALID');
});

test('an unexpected database error is not reported as a refused row: it leaves the import as it came, and nothing is written', async () => {
  const f = fakes();
  const deadlock = Object.assign(new Error('deadlock detected on relation "beverage_sales_annual"'), { code: '40P01' });
  f.register.record = async () => { throw deadlock; };
  await assert.rejects(importBeverageSalesCsv(f.pool, identity, 'op', csv('DE,2030,alcoholic,sales_units,1,2'), { now: NOW, register: f.register }), (error) => error === deadlock && error.rowErrors === undefined);
  assert.deepEqual(f.ended(), { committed: false, rolledBack: true });
});
