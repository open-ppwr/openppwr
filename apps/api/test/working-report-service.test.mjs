// The request, the places and the register table of the working report. No database: the gathering is covered by the integration test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { errorMessage } from '../src/error-messages.mjs';
import { ROUTE_MODULES } from '../src/route-modules.mjs';
import {
  acquireWorkingReportSlot, readWorkingReportRequest, registerWorkingReportRoutes, workingReportsInFlight,
} from '../src/working-report-service.mjs';
import { REGISTER_NAMES, RULE_REGISTERS, registerFor } from '../src/working-report-registers.mjs';

const identity = (n = 1, tenant = 'T1') => ({ tenantId: tenant, actorId: `A${n}` });
const refused = (code, status = 400) => (error) => error.code === code && error.status === status;

test('the route module is mounted', () => {
  assert.ok(ROUTE_MODULES.includes(registerWorkingReportRoutes));
});

test('the request: defaults, bounds, unknown fields, shapes', () => {
  assert.deepEqual(readWorkingReportRequest({}, 'pl-PL'), { format: 'pdf', locale: 'pl', packagingIds: null, ruleIds: null });
  assert.deepEqual(readWorkingReportRequest({ format: 'csv', locale: 'de', packagingIds: ['b', 'a', 'a'], ruleIds: ['R'] }), { format: 'csv', locale: 'de', packagingIds: ['a', 'b'], ruleIds: ['R'] });
  assert.throws(() => readWorkingReportRequest({ format: 'zip' }), refused('WORKING_REPORT_FIELD_INVALID'));
  assert.throws(() => readWorkingReportRequest({ format: 'pdf', snapshot: true }), refused('WORKING_REPORT_FIELD_UNKNOWN'));
  assert.throws(() => readWorkingReportRequest({ locale: 'fr' }), refused('WORKING_REPORT_FIELD_INVALID'));
  assert.throws(() => readWorkingReportRequest({ packagingIds: 'a' }), refused('WORKING_REPORT_FIELD_INVALID'), 'a string is not a list');
  assert.throws(() => readWorkingReportRequest({ packagingIds: [] }), refused('WORKING_REPORT_FIELD_INVALID'));
  assert.throws(() => readWorkingReportRequest({ packagingIds: [1] }), refused('WORKING_REPORT_FIELD_INVALID'));
  assert.throws(() => readWorkingReportRequest({ ruleIds: ['a\u0000b'] }), refused('WORKING_REPORT_FIELD_INVALID'));
  assert.throws(() => readWorkingReportRequest({ ruleIds: Array.from({ length: 201 }, (_, i) => `R${i}`) }), refused('WORKING_REPORT_FIELD_INVALID'));
  assert.throws(() => readWorkingReportRequest([]), refused('WORKING_REPORT_FIELD_INVALID'));
  assert.throws(() => readWorkingReportRequest(null), refused('WORKING_REPORT_FIELD_INVALID'));
});

test('the places: per account, per tenant, in total; a released place is free again; a place is released once', () => {
  const caps = { maxConcurrent: 3, maxPerTenant: 2, maxPerAccount: 1 };
  const a = acquireWorkingReportSlot(identity(1), caps);
  assert.throws(() => acquireWorkingReportSlot(identity(1), caps), (e) => e.code === 'WORKING_REPORT_BUSY' && e.status === 429 && e.retryAfterSeconds === 10, 'one per account');
  const b = acquireWorkingReportSlot(identity(2), caps);
  assert.throws(() => acquireWorkingReportSlot(identity(3), caps), refused('WORKING_REPORT_BUSY', 429), 'two per tenant');
  const c = acquireWorkingReportSlot(identity(1, 'T2'), caps);
  assert.throws(() => acquireWorkingReportSlot(identity(2, 'T2'), { ...caps, maxConcurrent: 3, maxPerTenant: 5 }), refused('WORKING_REPORT_BUSY', 429), 'three in total');
  assert.equal(workingReportsInFlight(), 3);
  a.release(); a.release();
  assert.equal(workingReportsInFlight(), 2, 'double release frees one place');
  assert.doesNotThrow(() => acquireWorkingReportSlot(identity(1), caps).release());
  b.release(); c.release();
  assert.equal(workingReportsInFlight(), 0);
});

test('messages exist in three languages', () => {
  for (const code of ['WORKING_REPORT_FIELD_INVALID', 'WORKING_REPORT_FIELD_UNKNOWN', 'WORKING_REPORT_TOO_LARGE', 'WORKING_REPORT_BUSY']) {
    const texts = ['en', 'pl', 'de'].map((l) => errorMessage(l, code, 'x'));
    assert.equal(new Set(texts).size, 3, code);
    assert.ok(texts.every((t) => t !== 'x'));
  }
});

test('registers: every rule of the screen table is in the report table, with names in three languages (no drift)', async () => {
  const web = await import(pathToFileURL(new URL('../../web/src/results-logic.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1')).href);
  for (const [rule, target] of Object.entries(web.RULE_TARGETS)) {
    const known = RULE_REGISTERS[rule];
    if (!target.registers.length && !target.evidence && !target.data && !target.masterData) continue;
    assert.ok(known, `${rule} is missing from working-report-registers.mjs`);
    for (const id of known.registers) {
      assert.ok(REGISTER_NAMES[id]?.en && REGISTER_NAMES[id]?.pl && REGISTER_NAMES[id]?.de, `${id} has no names`);
      assert.ok(!REGISTER_NAMES[id].en.startsWith('rg_'), `${id}: name is a key`);
    }
  }
  assert.deepEqual(registerFor('NO-SUCH-RULE', 'pl'), { registers: [], evidence: false, data: false });
});

test('the PDF is never drawn in the thread of the API: the service calls the isolated renderer and not the in-process one (R4-01)', () => {
  const source = readFileSync(new URL('../src/working-report-service.mjs', import.meta.url), 'utf8');
  assert.match(source, /renderWorkingReportPdfIsolated/u);
  assert.doesNotMatch(source, /\brenderWorkingReportPdf\b|renderWorkingReportPdfWithMeta/u);
});

test('the worker errors have messages in three languages', () => {
  for (const code of ['WORKING_REPORT_TIMED_OUT', 'WORKING_REPORT_RENDER_FAILED']) {
    const texts = ['en', 'pl', 'de'].map((l) => errorMessage(l, code, 'x'));
    assert.equal(new Set(texts).size, 3, code);
  }
});

test('the route has its own rate limit kind, not the export one (R4)', () => {
  const source = readFileSync(new URL('../src/working-report-service.mjs', import.meta.url), 'utf8');
  assert.match(source, /rateLimit\('workingReport'\)/u);
  assert.doesNotMatch(source, /rateLimit\('bulkExport'\)/u);
});
