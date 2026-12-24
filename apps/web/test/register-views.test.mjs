// SPDX-License-Identifier: Apache-2.0
//
// The navigation and the result views of the register panel: finding a register by role and provision, the display of a
// mass, the state of a duty whose date has not come, and the rule that the Article 29 preview carries no verdict.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);

const { REGISTERS } = await import('../src/registers-spec.js');
const index = await import('../src/registers-index.js');
const views = await import('../src/registers-views-logic.js');
const { Tree, ReasonText } = await import('../src/RegisterViews.jsx');
const { translate, SUPPORTED_LOCALES } = await import('../src/i18n.js');

const ids = (list) => list.map((item) => item.id);

test('every register has a role and a provision entry, and the index names no register that does not exist', () => {
  assert.deepEqual(REGISTERS.filter((item) => !index.REGISTER_INDEX[item.id]).map((item) => item.id), []);
  assert.deepEqual(Object.keys(index.REGISTER_INDEX).filter((id) => !REGISTERS.some((item) => item.id === id)), []);
});

test('a role narrows the list and a provision finds the registers that carry it', () => {
  const premises = ids(index.filterRegisters(REGISTERS, { role: 'premises' }));
  assert.ok(premises.includes('site-duty-statements'));
  assert.ok(!premises.includes('reuse-system-confirmations'));
  assert.deepEqual(ids(index.filterRegisters(REGISTERS, { query: 'Article 28' })), ['distribution-sites', 'site-duty-statements', 'site-duty-results']);
  assert.deepEqual(ids(index.filterRegisters(REGISTERS, { role: 'premises', query: 'art. 26' })), [], 'no premises register carries Article 26');
  assert.ok(ids(index.filterRegisters(REGISTERS, { query: 'załącznik VI' })).includes('annex-vi-points'));
});

test('the register on screen moves to the first match, and with no match there is none', () => {
  const matching = index.filterRegisters(REGISTERS, { role: 'premises', query: '28' });
  assert.equal(index.registerToShow(matching, 'reuse-system-confirmations'), 'distribution-sites', 'the open register does not match: the first match is shown');
  assert.equal(index.registerToShow(matching, 'site-duty-statements'), 'site-duty-statements', 'a register that still matches stays');
  assert.equal(index.registerToShow([], 'site-duty-statements'), null, 'nothing matches: no register is chosen');
});

test('provisions are written in the language of the screen', () => {
  assert.equal(index.localizeProvision('pl', 'Annex VI'), 'załącznik VI');
  assert.equal(index.localizeProvision('de', 'Annex II'), 'Anhang II');
  assert.equal(index.localizeProvision('pl', 'Art. 28(2)'), 'art. 28(2)');
  assert.equal(index.localizeProvision('en', 'Annex IX'), 'Annex IX');
});

test('a chooser keeps the chosen entry while the list is narrowed', () => {
  const items = [{ id: 'a', n: 'Alpha pack' }, { id: 'b', n: 'Beta box' }];
  assert.deepEqual(index.narrowChoices(items, 'beta', (x) => x.n, '').map((x) => x.id), ['b']);
  assert.deepEqual(index.narrowChoices(items, 'beta', (x) => x.n, 'a').map((x) => x.id), ['a', 'b']);
  assert.equal(index.narrowChoices(items, '', (x) => x.n, '').length, 2);
});

test('a mass is shown in the number format of the language, kilograms to 3 places and tonnes to 6, and never as zero', () => {
  assert.equal(views.formatMass('150.000000', 'kg', 'en'), '150');
  assert.equal(views.formatMass('1234.5678', 'kg', 'en'), '1,234.568');
  assert.equal(views.formatMass('1234.5678', 'kg', 'de'), '1.234,568');
  assert.equal(views.formatMass('0.187500000', 't', 'pl').replace(/\s/gu, ''), '0,1875');
  assert.match(views.formatMass('0.0004', 'kg', 'en'), /^< 0\.001$/u, 'a mass above zero is not shown as 0');
  assert.match(views.formatMass('0.0000004', 't', 'de'), /^< 0,000001$/u);
  assert.equal(views.formatMass('0', 'kg', 'en'), '0', 'a real zero is zero');
  assert.equal(views.formatMass(null, 'kg', 'en'), null, 'a mass that is not established stays empty');
});

test('a duty whose date has not come is "not yet in force", not "does not apply"', () => {
  assert.equal(views.dutyStatusKey({ status: 'NOT_APPLICABLE', reason: 'before_application_date' }), 'regSiteStatus_not_yet');
  assert.equal(views.dutyStatusKey({ status: 'NOT_APPLICABLE', reason: 'no_refill_offered' }), 'regSiteStatus_not_applicable');
  assert.equal(views.dutyStatusKey({ status: 'PASS', reason: null }), 'regSiteStatus_fulfilled');
  for (const locale of SUPPORTED_LOCALES) assert.notEqual(translate(locale, 'regSiteStatus_not_yet'), translate(locale, 'regSiteStatus_not_applicable'));
  assert.notEqual(translate('pl', 'regSiteStatus_not_yet'), translate('en', 'regSiteStatus_not_yet'));
});

test('the Article 29 preview states information, a start date and no share, and uses no word of a verdict', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const keys = ['regTargetsNotice', 'regTargetsShares', 'regTargetsPreview_MEETS_FROM_2030', 'regTargetsPreview_DOES_NOT_MEET_FROM_2030', 'regTargetsPreview_UNKNOWN', 'regTargetsPreview_SHARE_TARGET_ONLY'];
    for (const key of keys) assert.notEqual(translate(locale, key), key, `${locale} ${key}`);
    assert.match(translate(locale, 'regTargetsNotice'), /\{date\}/u, 'the start date is stated');
    const text = keys.map((key) => translate(locale, key)).join(' ');
    assert.doesNotMatch(text, /\b(pass(es|ed)?|fail(s|ed)?|compliant|non-compliant|spełnia|nie spełnia|zgodn\w*|erfüllt nicht|konform|nicht konform)\b/iu, `${locale}: a verdict word`);
    assert.doesNotMatch(text, /%/u, `${locale}: no percentage`);
  }
});

test('the quantity import reports a refusal by row, column and code, and a file problem before sending', () => {
  const refusal = views.importRefusal({ code: 'EPR_IMPORT_REJECTED', status: 422, body: { error: { code: 'EPR_IMPORT_REJECTED', rowsChecked: 3, rowErrorsTotal: 2, rowErrors: [{ row: 2, field: 'quantity', code: 'EPR_QUANTITY_INVALID', message: 'x' }, { row: 3, field: 'packaging_id', code: 'PACKAGING_NOT_FOUND' }] } } });
  assert.deepEqual(refusal, { kind: 'rows', checked: 3, total: 2, shown: 2, rows: [{ row: 2, field: 'quantity', code: 'EPR_QUANTITY_INVALID' }, { row: 3, field: 'packaging_id', code: 'PACKAGING_NOT_FOUND' }] });
  assert.equal(views.importRefusal({ code: 'AUTHENTICATION_REQUIRED', status: 401 }).kind, 'other');
  assert.equal(views.importFileProblem(null), 'none');
  assert.equal(views.importFileProblem({ size: 0 }), 'empty');
  assert.equal(views.importFileProblem({ size: views.IMPORT_LIMITS.maxBytes + 1 }), 'tooLarge');
  assert.equal(views.importFileProblem({ size: 10 }), null);
  assert.equal(views.importTemplate().trim().split(',').length, 10);
});

test('the statement request carries only what is set, and a year outside 2000 to 2100 is refused before sending', () => {
  assert.equal(views.statementPath({ year: '2025', format: 'json' }), '/v2/epr/annual-statement?year=2025');
  assert.equal(views.statementPath({ year: '2025', countryCode: 'DE', producerOperatorId: 'p', format: 'csv' }), '/v2/epr/annual-statement.csv?year=2025&countryCode=DE&producerOperatorId=p');
  assert.equal(views.isStatementYear('1999'), false);
  assert.equal(views.isStatementYear('2025'), true);
  assert.equal(views.isCountryCode('de'), false);
  assert.equal(views.withAt('/x', '2026-02-30x'), '/x');
  assert.equal(views.withAt('/x', '2026-02-12'), '/x?at=2026-02-12');
});

test('a result is drawn with "not established" for null and the reason in the language of the screen', () => {
  const html = renderToStaticMarkup(createElement(Tree, { locale: 'pl', value: { hasSystemOperator: null, informationOnly: true } }));
  assert.match(html, /Nieustalone|nieustalon/iu);
  const reason = renderToStaticMarkup(createElement(ReasonText, { locale: 'de', reason: 'stated_not_fulfilled' }));
  assert.match(reason, /Pflicht/u);
  const unknown = renderToStaticMarkup(createElement(ReasonText, { locale: 'de', reason: 'some_new_code' }));
  assert.match(unknown, /<code>some_new_code<\/code>/u, 'a code without a text is shown as the code');
  const unresolved = renderToStaticMarkup(createElement(ReasonText, { locale: 'en', reason: 'applicability_unresolved_not_horeca' }));
  assert.match(unresolved, /hospitality/u);
});

// The API refuses a query parameter its contract does not declare (QUERY_PARAMETER_UNKNOWN), so the screen must not send one: the result views of the registers
// offer and send a date (`at`) only where the route of the register declares it.
test('the registers whose result view has no date are exactly the result routes whose contract has no `at`', async () => {
  const { readFileSync } = await import('node:fs');
  const { REGISTERS } = await import('../src/registers-spec.js');
  const contract = JSON.parse(readFileSync(new URL('../../../docs/api/openapi-v2.json', import.meta.url), 'utf8'));
  const queryOf = (route) => (contract.paths[route.replace(/:([A-Za-z]+)/gu, '{$1}')]?.get?.parameters ?? []).filter((item) => item.in === 'query').map((item) => item.name);
  const results = REGISTERS.filter((item) => item.view === 'custom' && item.custom === 'result-tree');
  assert.ok(results.length >= 9, `result registers: ${results.length}`);
  for (const item of results) {
    const known = contract.paths[item.list.route.replace(/:([A-Za-z]+)/gu, '{$1}')];
    assert.ok(known, `${item.id}: the route ${item.list.route} is in the contract`);
    assert.equal(queryOf(item.list.route).includes('at'), !views.RESULT_REGISTERS_WITHOUT_AT.includes(item.id), `${item.id}: date field and contract agree`);
  }
  // The annual statement: JSON is the route, CSV is a path suffix, and neither sends `format`.
  assert.deepEqual(queryOf('/v2/epr/annual-statement').sort(), ['countryCode', 'producerOperatorId', 'year']);
  assert.equal(views.statementPath({ year: '2025', format: 'csv' }).includes('format='), false);
});
