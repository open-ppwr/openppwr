// The working report button: its explanation in three languages, the difference from the dossier, the lock reasons, the request body.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);

const { WorkingReportPanel } = await import('../src/WorkingReportPanel.jsx');
const { ReadinessNotice } = await import('../src/Readiness.jsx');
const { ResultsPanel } = await import('../src/ResultsPanel.jsx');
const logic = await import('../src/working-report-logic.js');
const { workingReportCopyKeys } = await import('../src/working-report-copy.js');
const { translate, SUPPORTED_LOCALES } = await import('../src/i18n.js');

const html = (locale, props = {}) => renderToStaticMarkup(createElement(WorkingReportPanel, { locale, ready: true, canRead: true, busy: false, onDownload() {}, ...props }));

test('three languages: every key has three different non-empty texts, and the panel says what the report is not', () => {
  for (const key of workingReportCopyKeys) {
    const texts = SUPPORTED_LOCALES.map((locale) => translate(locale, key));
    assert.ok(texts.every((text) => text && text !== key), key);
    if (!['wrFormat', 'wrFormatPdf', 'wrFormatJson', 'wrFormatCsv'].includes(key)) assert.equal(new Set(texts).size, 3, key);
  }
  assert.match(html('en'), /It is not the dossier/u);
  assert.match(html('pl'), /To nie jest dossier/u);
  assert.match(html('de'), /Es ist nicht das Dossier/u);
  for (const locale of SUPPORTED_LOCALES) assert.match(html(locale), /FAIL/u, 'the difference names the condition of the dossier');
});

test('the panel offers PDF, JSON and CSV and a download button; the scope sentence follows the filters', () => {
  const markup = html('en', { filtered: true });
  for (const format of ['PDF', 'JSON', 'CSV']) assert.match(markup, new RegExp(`<option value="${format.toLowerCase()}"[^>]*>${format}</option>`, 'u'));
  assert.match(markup, /Download working report/u);
  assert.match(markup, /filters above/u);
  assert.match(html('en', { filtered: false }), /all packaging records and all rules/u);
});

test('a locked panel says why: signed out, no read permission', () => {
  assert.match(html('en', { ready: false }), /disabled/u);
  assert.match(html('en', { canRead: false }), /disabled/u);
  assert.doesNotMatch(html('en'), /<button[^>]*disabled/u);
});

test('the refused freeze offers the working report; without the handler nothing is drawn', () => {
  const readiness = { packagingCount: 3, rulesInForce: [], noRulesInForce: false, expectedAssessments: 0, gaps: { count: 0, items: [], truncated: false }, missing: { count: 0, items: [], truncated: false }, stale: { count: 0, items: [], truncated: false }, blocking: { count: 0, items: [], truncated: false } };
  assert.match(renderToStaticMarkup(createElement(ReadinessNotice, { locale: 'pl', readiness, onDownloadWorkingReport() {} })), /data-testid="working-report-readiness-offered"/u);
  assert.doesNotMatch(renderToStaticMarkup(createElement(ReadinessNotice, { locale: 'pl', readiness })), /working-report/u);
});

test('the results screen carries the button when the handler is given', () => {
  const props = { locale: 'de', ready: true, canRead: true, api() {}, busy: false, rules: new Map(), onOpenRegister() {}, onGoStep() {} };
  assert.match(renderToStaticMarkup(createElement(ResultsPanel, { ...props, onDownloadWorkingReport() {} })), /data-testid="working-report-results"/u);
  assert.doesNotMatch(renderToStaticMarkup(createElement(ResultsPanel, props)), /working-report/u);
});

test('the request body: filters become lists, an empty filter is none; the format is the route and an unknown one falls back to pdf', () => {
  assert.deepEqual(logic.workingReportRequest({ locale: 'pl', packagingId: ' P-1 ', ruleId: '' }), { locale: 'pl', packagingIds: ['P-1'] });
  assert.equal(logic.workingReportPath('csv'), '/v2/working-reports.csv');
  assert.equal(logic.workingReportPath('json'), '/v2/working-reports.json');
  assert.equal(logic.workingReportPath('xml'), '/v2/working-reports.pdf');
  assert.deepEqual(logic.workingReportRequest({ locale: 'en', ruleId: 'R-1' }), { locale: 'en', ruleIds: ['R-1'] });
  assert.equal(logic.workingReportFiltered({ packagingId: '', ruleId: ' ' }), false);
  assert.equal(logic.workingReportFiltered({ packagingId: 'P' }), true);
  assert.equal(logic.workingReportFileName('attachment; filename="working-report-2026-12-22-INCOMPLETE.pdf"', 'pdf'), 'working-report-2026-12-22-INCOMPLETE.pdf');
  assert.match(logic.workingReportFileName(null, 'csv'), /INCOMPLETE\.csv$/u);
  assert.equal(logic.workingReportFailureKey('WORKING_REPORT_TOO_LARGE'), 'wrTooLarge');
  assert.equal(logic.workingReportFailureKey('X'), 'wrFailed');
});
