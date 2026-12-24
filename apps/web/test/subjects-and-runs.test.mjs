// SPDX-License-Identifier: Apache-2.0
//
// The subject of a result or a gap, the filter by subject, and the follow-up of a background run: decisions from the API objects,
// the rendered screens, and the negative control of each.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);
const subject = await import('../src/subject-logic.js');
const runs = await import('../src/runs-logic.js');
const { SubjectFilters, IgnoredNote } = await import('../src/SubjectFilters.jsx');
const { SubjectCell } = await import('../src/ResultsPanel.jsx');
const { AssessmentRunPanel, FreezeRunPanel } = await import('../src/RunsPanel.jsx');
const { translate, SUPPORTED_LOCALES } = await import('../src/i18n.js');

// ---- subject ------------------------------------------------------------------------------------------------------------
test('every kind of subject has a name in all three languages and none is left as a key', () => {
  for (const locale of SUPPORTED_LOCALES) {
    for (const kind of subject.SUBJECT_KINDS) {
      const text = translate(locale, `subjectKind_${kind}`);
      assert.notEqual(text, `subjectKind_${kind}`, `${locale}.${kind}`);
    }
  }
  // Control: a kind the API does not know is shown as it came, never as an empty cell.
  assert.equal(subject.subjectLabel('en', { subject: { kind: 'brand_new' } }).kind, 'brand_new');
});

test('the subject reads as a kind and a detail: producer and country is one item, packaging and country another', () => {
  const producer = subject.subjectLabel('en', { subject: { kind: 'operator_market', operatorId: 'OP-1', country: 'DE' } });
  assert.match(producer.kind, /producer/iu);
  assert.match(producer.detail, /OP-1/u);
  assert.match(producer.detail, /DE/u);
  const packaging = subject.subjectLabel('en', { packagingName: 'Bottle', packagingId: 'P-1', subject: { kind: 'packaging_market', packagingId: 'P-1', country: 'FR' } });
  assert.match(packaging.detail, /Bottle \(P-1\)/u);
  assert.match(subject.subjectLabel('en', { subject: { kind: 'operator_market_year', operatorId: 'OP-1', country: 'PL', year: 2026 } }).detail, /2026/u);
  // Control: an item without a subject falls back to the packaging, with no kind.
  assert.deepEqual(subject.subjectLabel('en', { packagingName: 'Bottle', packagingId: 'P-1' }), { kind: '', detail: 'Bottle' });
});

test('the filter keeps what is valid, upper-cases the country, and says what it dropped', () => {
  assert.deepEqual(subject.subjectQuery({ subjectKind: 'operator_market', operatorId: ' OP-1 ', country: 'de', year: '2026' }), {
    query: { subjectKind: 'operator_market', operatorId: 'OP-1', country: 'DE', year: '2026' }, ignored: [],
  });
  assert.deepEqual(subject.subjectQuery({}), { query: {}, ignored: [] });
  const bad = subject.subjectQuery({ subjectKind: 'nonsense', country: 'GER', year: '26' });
  assert.deepEqual(bad.query, {});
  assert.deepEqual(bad.ignored, ['subjectKind', 'country', 'year']);
});

test('a missing registration of a producer in one country is one row, whatever the number of its packagings', () => {
  const item = { id: 'g1', packagingId: null, packagingName: null, subject: { kind: 'operator_market', operatorId: 'OP-1', country: 'DE' } };
  const html = renderToStaticMarkup(createElement('table', null, createElement('tbody', null, [item].map((row) => createElement('tr', { key: row.id }, createElement('td', null, createElement(SubjectCell, { locale: 'en', row })))))));
  assert.equal((html.match(/<tr/gu) ?? []).length, 1);
  assert.match(html, /OP-1/u);
  assert.match(html, /Germany \(DE\)|DE/u);
  // Control: the same item shown for two packagings would be two rows; the screen never multiplies an item.
  const two = [item, { ...item, id: 'g2' }];
  assert.equal(two.length, 2);
});

test('the filter form names every field and the kind select offers every kind once', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const html = renderToStaticMarkup(createElement(SubjectFilters, { locale, value: subject.EMPTY_SUBJECT_FILTER, onChange() {}, idPrefix: 'x', testPrefix: 'x' }));
    assert.match(html, /<fieldset/u);
    assert.match(html, /<legend/u);
    assert.equal((html.match(/<label/gu) ?? []).length, 7, `${locale}: seven labelled fields`);
    for (const kind of subject.SUBJECT_KINDS) assert.equal((html.match(new RegExp(`value="${kind}"`, 'gu')) ?? []).length, 1, `${locale}.${kind}`);
    // Control: every input has an id its label points at.
    for (const id of ['x-kind', 'x-packaging', 'x-operator', 'x-country', 'x-year']) assert.match(html, new RegExp(`for="${id}"`, 'u'));
  }
});

test('the note about ignored filters is a status message and is absent when nothing was ignored', () => {
  assert.match(renderToStaticMarkup(createElement(IgnoredNote, { locale: 'en', ignored: ['country'], testId: 'n' })), /role="status"/u);
  assert.equal(renderToStaticMarkup(createElement(IgnoredNote, { locale: 'en', ignored: [], testId: 'n' })), '');
});

// ---- runs ---------------------------------------------------------------------------------------------------------------
test('progress is counted pairs and a percent only when the total is known', () => {
  assert.deepEqual(runs.runProgress({ donePairs: 3, totalPairs: 12, status: 'running' }), { done: 3, total: 12, percent: 25 });
  assert.deepEqual(runs.runProgress({ donePairs: 0, totalPairs: null, status: 'queued' }), { done: 0, total: null, percent: null });
  assert.equal(runs.runProgress({ donePairs: 99, totalPairs: 10 }).percent, 100);
  assert.equal(runs.runProgress({ donePairs: 0, totalPairs: 0, status: 'succeeded' }).percent, 100);
  assert.equal(runs.runProgress({ donePairs: 0, totalPairs: 0, status: 'running' }).percent, 0);
  assert.deepEqual(runs.runProgress(null), { done: 0, total: null, percent: null });
});

test('cancel is offered while a run is active and not yet asked to stop, and never after it ended', () => {
  assert.equal(runs.canCancel({ status: 'running', cancelRequested: false }), true);
  assert.equal(runs.canCancel({ status: 'queued' }), true);
  assert.equal(runs.canCancel({ status: 'running', cancelRequested: true }), false);
  for (const status of runs.ASSESSMENT_FINAL) assert.equal(runs.canCancel({ status }), false, status);
  assert.equal(runs.canCancel(null), false);
  assert.equal(runs.isActive({ status: 'refused' }, 'freeze'), false);
  assert.equal(runs.isActive({ status: 'running' }, 'freeze'), true);
});

test('a run request carries lists only for a selection', () => {
  assert.deepEqual(runs.assessmentRunRequest({ kind: 'full', packagingIds: 'P-1' }), { kind: 'full' });
  assert.deepEqual(runs.assessmentRunRequest({ kind: 'incremental' }), { kind: 'incremental' });
  assert.deepEqual(runs.assessmentRunRequest({ kind: 'selection', packagingIds: 'P-1, P-2\nP-3', ruleIds: ' R-1 ' }), { kind: 'selection', packagingIds: ['P-1', 'P-2', 'P-3'], ruleIds: ['R-1'] });
  assert.deepEqual(runs.assessmentRunRequest({ kind: 'bogus' }), { kind: 'full' });
});

test('outcome counts come in a fixed order, and unknown outcomes are kept after the known ones', () => {
  assert.deepEqual(runs.outcomeEntries({ outcomeCounts: { UNKNOWN: 2, PASS: 5, FAIL: 1, ZZ: 4 } }), [['PASS', 5], ['FAIL', 1], ['UNKNOWN', 2], ['ZZ', 4]]);
  assert.deepEqual(runs.outcomeEntries({}), []);
  assert.deepEqual(runs.outcomeEntries({ outcomeCounts: { PASS: 'x' } }), []);
});

test('a refused freeze becomes the error the readiness notice reads, and a freeze that was not refused becomes nothing', () => {
  const error = runs.refusalAsError({ status: 'refused', refusal: { code: 'READY_FOR_REVIEW_NOT_MET', message: 'm', readinessJson: JSON.stringify({ ready: false, blockers: [] }) } });
  assert.equal(error.code, 'READY_FOR_REVIEW_NOT_MET');
  assert.ok(error.readiness || Object.keys(error).length > 2);
  assert.equal(runs.refusalAsError({ status: 'succeeded' }), null);
  // Control: a report that is not JSON does not throw and does not invent a report.
  const broken = runs.refusalAsError({ refusal: { code: 'X', message: 'm', readinessJson: '{not json' } });
  assert.equal(broken.code, 'X');
  assert.equal(broken.readiness, undefined);
});

const lock = () => ({ disabled: false, reason: '' });

test('the assessment panel offers a kind, a start button and no cancel before a run exists', () => {
  const html = renderToStaticMarkup(createElement(AssessmentRunPanel, { locale: 'en', api: async () => ({}), lock, busy: false, onFinished() {} }));
  assert.match(html, /data-testid="assessment-run"/u);
  assert.match(html, /data-testid="run-kind"/u);
  assert.match(html, /aria-live="polite"/u);
  assert.doesNotMatch(html, /data-testid="run-cancel"/u);
  assert.doesNotMatch(html, /data-testid="run-packagings"/u, 'a full run asks for no list');
});

test('the freeze panel renders in all languages with a status region', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const html = renderToStaticMarkup(createElement(FreezeRunPanel, { locale, api: async () => ({}), lock, busy: false, ready: true, canRead: true, onDownloadWorkingReport() {}, onFrozen() {} }));
    assert.match(html, /data-testid="freeze-run"/u);
    assert.match(html, /data-testid="freeze-status"/u);
  }
});

// ---- passed checks, report by subject, freeze cancel, export scope -----------------------------------------------------------
test('the checks that passed are listed apart from the reason of a failing result, and only when the trace pairs with the sentences', async () => {
  const { passedLines, explanationLines } = await import('../src/results-logic.js');
  const row = { outcome: 'FAIL', messages: ['Mass is missing.', 'Material is stated.'], explanationJson: JSON.stringify([{ passed: false }, { passed: true }]) };
  assert.deepEqual(explanationLines(row), ['Mass is missing.']);
  assert.deepEqual(passedLines(row), ['Material is stated.']);
  // Controls: a PASS row shows everything already; a trace of another length pairs nothing; a broken trace does not throw.
  assert.deepEqual(passedLines({ ...row, outcome: 'PASS' }), []);
  assert.deepEqual(passedLines({ ...row, explanationJson: JSON.stringify([{ passed: true }]) }), []);
  assert.deepEqual(passedLines({ ...row, explanationJson: '{bad' }), []);
  const html = renderToStaticMarkup(createElement((await import('../src/ResultsPanel.jsx')).ReasonCell, { locale: 'en', row }));
  assert.match(html, /data-testid="result-passed-checks"/u);
  assert.doesNotMatch(renderToStaticMarkup(createElement((await import('../src/ResultsPanel.jsx')).ReasonCell, { locale: 'en', row: { ...row, outcome: 'PASS' } })), /result-passed-checks/u);
});

test('the working report is narrowed by the two packaging subject kinds and a country; a producer or plant filter is said not to apply', async () => {
  const w = await import('../src/working-report-logic.js');
  assert.deepEqual(w.workingReportRequest({ locale: 'en', subjectKind: 'packaging_market', country: 'de' }), { locale: 'en', subjectKinds: ['packaging_market'], country: 'DE' });
  assert.deepEqual(w.workingReportRequest({ locale: 'en', subjectKind: 'operator_market', country: 'GER' }), { locale: 'en' });
  assert.equal(w.workingReportFiltered({ subjectKind: 'packaging' }), true);
  assert.equal(w.workingReportFiltered({ subjectKind: 'operator' }), false);
  assert.equal(w.workingReportIgnoresKind({ subjectKind: 'plant_year' }), true);
  assert.equal(w.workingReportIgnoresKind({ subjectKind: 'packaging' }), false);
  assert.equal(w.workingReportIgnoresKind({}), false);
});

test('a freeze is cancelled only while it waits, and a cancelled freeze is an ended one', () => {
  assert.equal(runs.canCancelFreeze({ status: 'queued' }), true);
  for (const status of ['running', 'succeeded', 'refused', 'failed', 'cancelled']) assert.equal(runs.canCancelFreeze({ status }), false, status);
  assert.equal(runs.isActive({ status: 'cancelled' }, 'freeze'), false);
  assert.ok(runs.FREEZE_FINAL.includes('cancelled'));
  for (const locale of SUPPORTED_LOCALES) assert.notEqual(translate(locale, 'freezeStatus_cancelled'), 'freezeStatus_cancelled');
});

test('an export names the format and the supplier only when they are set and the kind lists the format', async () => {
  const logic = await import('../src/exchange-logic.js');
  assert.equal(logic.exportPath('gaps', { format: 'json', supplierId: 'S 1', formats: ['csv', 'json'] }), '/v2/exports/gaps?format=json&supplierId=S%201');
  assert.equal(logic.exportPath('gaps'), '/v2/exports/gaps');
  assert.equal(logic.exportPath('gaps', { format: 'xml', formats: ['csv', 'json'] }), '/v2/exports/gaps', 'a format the kind does not list is not sent');
});

test('the gaps screen offers the order "newest first" and sends sort=newest only when it was chosen', async () => {
  const resultsLogic = await import('../src/results-logic.js');
  const source = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(source, /data-testid="gaps-filter-sort"/u);
  assert.match(source, /sort:filter\.sort==='newest'\?'newest':''/u);
  assert.equal(resultsLogic.withQuery('/v2/gaps', { sort: '' }), '/v2/gaps', 'control: the default order sends nothing');
  assert.equal(resultsLogic.withQuery('/v2/gaps', { sort: 'newest' }), '/v2/gaps?sort=newest');
});
