// SPDX-License-Identifier: Apache-2.0
//
// 1.1.1: the permanent "not a legal assessment" notice, the rules-in-force summary, and the neutral outcome
// labels. All of it is rendered through the shipped components in EN, PL and DE, without a browser.
//
// The labels are the regression that matters most: until 1.1.0 a PASS was shown to the user as "Compliant",
// "Zgodne" or "Konform" — a statement of legal compliance made by a product whose README says it does not
// certify anything, and made on the strength of a rule that had no basis in the Regulation.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);
const { CommunityWorkbench } = await import('../src/App.jsx');
const { ResultsNotice } = await import('../src/ResultsNotice.jsx');
const { summarizeRules } = await import('../src/results-notice.js');
const { enumLabel, resultsNoticeKeys, SUPPORTED_LOCALES, translate } = await import('../src/i18n.js');

const markup = (locale) => renderToStaticMarkup(createElement(CommunityWorkbench, { initialLocale: locale }));
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;');

test('every locale has every notice key, translated rather than echoed', () => {
  assert.deepEqual([...SUPPORTED_LOCALES], ['en', 'pl', 'de']);
  for (const locale of SUPPORTED_LOCALES) {
    for (const key of resultsNoticeKeys) {
      const text = translate(locale, key);
      assert.notEqual(text, key, `${locale}: ${key} is missing`);
      if (locale !== 'en') assert.notEqual(text, translate('en', key), `${locale}: ${key} is still the English text`);
    }
  }
});

test('the assessment screen and the dossier screen each carry the notice, in all three languages', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const html = markup(locale);
    assert.equal(html.split('data-testid="results-notice"').length - 1, 2, `${locale}: one notice on the assessment screen and one on the dossier screen`);
    assert.ok(html.includes(escape(translate(locale, 'resultsNotice'))), `${locale}: the notice text is rendered`);
    // Signed out, the count is not known and the notice says so; it never stays silent about it.
    assert.ok(html.includes(escape(translate(locale, 'rulesNoticeUnknown'))), `${locale}: the unknown-count state is rendered`);
  }
});

test('the notice states the number and status of rules in force, and the no-rule state in plain words', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const t = (key) => translate(locale, key);
    const none = renderToStaticMarkup(createElement(ResultsNotice, { t, summary: { inForce: 0, authoritative: 0, demonstration: 0 } }));
    assert.match(none, /data-testid="rules-notice-none"/u);
    assert.ok(none.includes(escape(t('rulesNoticeNone'))), locale);
    const some = renderToStaticMarkup(createElement(ResultsNotice, { t, summary: { inForce: 4, authoritative: 1, demonstration: 3 } }));
    assert.match(some, /data-testid="rules-notice-counts"/u);
    assert.ok(some.includes('<strong>4</strong>'), `${locale}: the count of rules in force`);
    assert.ok(some.includes(escape(t('rulesNoticeDemonstration'))) && some.includes(escape(t('rulesNoticeAuthoritative'))), `${locale}: both statuses are named`);
    assert.doesNotMatch(some, /rules-notice-none/u);
    // AR-AI-13: the notice says, in every language and in every state, that no legal review has taken place.
    for (const html of [none, some]) {
      assert.match(html, /data-testid="results-notice-legal"/u, locale);
      assert.ok(html.includes(escape(t('resultsNoticeLegal'))), locale);
    }
  }
});

test('rules are counted as authoritative only when approved; drafts are demonstration', () => {
  assert.deepEqual(summarizeRules([]), { inForce: 0, authoritative: 0, demonstration: 0 });
  assert.deepEqual(summarizeRules([
    { inForce: true, lifecycleStatus: 'draft' }, { inForce: true, lifecycleStatus: 'draft' },
    { inForce: true, lifecycleStatus: 'approved' }, { inForce: false, lifecycleStatus: 'withdrawn' }, { inForce: false, lifecycleStatus: 'draft' },
  ]), { inForce: 3, authoritative: 1, demonstration: 2 });
  assert.equal(summarizeRules(undefined), null, 'an answer that is not a list is "unknown", not "zero"');
});

test('no outcome label claims legal compliance, in any language', () => {
  const forbidden = /\b(non-?compliant|compliant)\b|niezgodn|zgodn|nicht konform|konform\b/iu;
  for (const locale of SUPPORTED_LOCALES) {
    for (const outcome of ['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE']) {
      const label = enumLabel(locale, outcome);
      assert.doesNotMatch(label, forbidden, `${locale}/${outcome}: "${label}" states compliance`);
    }
  }
  assert.equal(enumLabel('en', 'PASS'), 'Rule check met in the data');
  assert.equal(enumLabel('pl', 'FAIL'), 'Warunek reguły niespełniony w danych');
  assert.equal(enumLabel('de', 'PASS'), 'Regelprüfung in den Daten erfüllt');
});
