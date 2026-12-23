// SPDX-License-Identifier: Apache-2.0
//
// The readiness message of a refused freeze, and the mark of rules that are no longer in force.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);

const logic = await import('../src/readiness-logic.js');
const { ReadinessNotice } = await import('../src/Readiness.jsx');
const { RuleCell } = await import('../src/ResultsPanel.jsx');
const { ruleStanding } = await import('../src/results-logic.js');
const { translate, SUPPORTED_LOCALES } = await import('../src/i18n.js');
const { readinessCopyKeys } = await import('../src/readiness-copy.js');

const refusal = {
  error: { code: 'READY_FOR_REVIEW_BLOCKED', readiness: {
    packagingCount: 32, rulesInForce: [{ ruleId: 'R-1', version: '1.0.0' }], noRulesInForce: false, expectedAssessments: 32,
    missingAssessments: { count: 25, items: [{ packagingId: 'P-1', ruleId: 'R-1', ruleVersion: '1.0.0' }], truncated: true },
    blockingOutcomes: { count: 1, items: [{ packagingId: 'P-2', ruleId: 'R-1', ruleVersion: '1.0.0', outcome: 'FAIL' }], truncated: false },
    openGaps: { count: 1, items: [{ id: 'gap-7', packagingId: 'P-2', ruleId: 'R-1', ruleVersion: '1.0.0', status: 'open' }], truncated: false },
  } },
};

test('the readiness of a refused freeze is read with exact counts', () => {
  const readiness = logic.readinessOf(refusal);
  assert.equal(readiness.total, 27);
  assert.equal(readiness.missing.truncated, true);
  assert.equal(readiness.gaps.items[0].id, 'gap-7');
  // Control: an error without readiness, and no error at all, give nothing to show.
  assert.equal(logic.readinessOf({ error: { code: 'INTERNAL_ERROR' } }), null);
  assert.equal(logic.readinessOf(null), null);
  assert.equal(logic.readinessOf({ error: { readiness: 'x' } }), null);
});

test('the notice names every list with its count, the truncation, and a jump per line', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const html = renderToStaticMarkup(createElement(ReadinessNotice, { locale, readiness: logic.readinessOf(refusal) }));
    assert.match(html, /data-testid="readiness-gaps"/u);
    assert.match(html, /data-testid="readiness-missing"/u);
    assert.match(html, /data-testid="readiness-blocking"/u);
    assert.match(html, /href="#gap-gap-7"|href="#gaps"/u);
    assert.match(html, new RegExp(translate(locale, 'rdTitle')));
    assert.match(html, /25/u);
  }
  // Control: an empty list draws no block, and no readiness draws nothing.
  const clean = logic.readinessOf({ error: { readiness: { packagingCount: 1, rulesInForce: [], noRulesInForce: true, expectedAssessments: 0 } } });
  const html = renderToStaticMarkup(createElement(ReadinessNotice, { locale: 'en', readiness: clean }));
  assert.doesNotMatch(html, /readiness-gaps|readiness-missing|readiness-blocking/u);
  assert.match(html, /data-testid="readiness-no-rules"/u);
  assert.equal(renderToStaticMarkup(createElement(ReadinessNotice, { locale: 'en', readiness: null })), '');
});

test('a gap anchor never carries characters that break an address', () => {
  assert.equal(logic.gapAnchor('a b/<c>'), 'gap-abc');
});

test('a withdrawn, replaced or not yet applicable rule is marked, and a rule in force is not', () => {
  assert.equal(ruleStanding({ lifecycleStatus: 'withdrawn', inForce: false }), 'withdrawn');
  assert.equal(ruleStanding({ lifecycleStatus: 'active', inForce: false, effectiveFrom: '2020-01-01' }, '2026-12-22'), 'historical');
  assert.equal(ruleStanding({ lifecycleStatus: 'active', inForce: false, effectiveFrom: '2030-01-01' }, '2026-12-22'), 'notYet');
  assert.equal(ruleStanding({ lifecycleStatus: 'active', inForce: true, effectiveFrom: '2020-01-01' }), null);
  assert.equal(ruleStanding(undefined), null);
});

test('the mark appears beside the rule of a result and says it is kept for the record', () => {
  const rules = new Map([['R-1@1.0.0', { lifecycleStatus: 'withdrawn', inForce: false, legalBasis: { article: 'Article 7', paragraph: '1' } }], ['R-2@1.0.0', { lifecycleStatus: 'active', inForce: true }]]);
  const old = renderToStaticMarkup(createElement(RuleCell, { locale: 'pl', row: { rule_id: 'R-1', rule_version: '1.0.0' }, rules }));
  assert.match(old, /data-standing="withdrawn"/u);
  assert.match(old, /Wycofana, historyczna/u);
  const current = renderToStaticMarkup(createElement(RuleCell, { locale: 'pl', row: { rule_id: 'R-2', rule_version: '1.0.0' }, rules }));
  assert.doesNotMatch(current, /data-standing/u);
});

test('every readiness text exists in three languages', () => {
  for (const key of readinessCopyKeys) for (const locale of SUPPORTED_LOCALES) assert.notEqual(translate(locale, key), key, `${locale}.${key}`);
  assert.equal(translate('pl', 'rdStanding_notYet'), 'Jeszcze nie obowiązuje');
});

test('a stale refusal lists the packaging records and jumps to the assessment; a refusal without staleness shows no such list', () => {
  const stale = { error: { code: 'READY_FOR_REVIEW_STALE', readiness: {
    packagingCount: 2, rulesInForce: [], noRulesInForce: false, expectedAssessments: 2,
    missingAssessments: { count: 0, items: [], truncated: false }, blockingOutcomes: { count: 0, items: [], truncated: false },
    openGaps: { count: 0, items: [], truncated: false }, staleAssessments: { count: 2, items: ['ACME-PKG-007', 'ACME-PKG-009'], truncated: false },
  } } };
  const readiness = logic.readinessOf(stale);
  assert.equal(readiness.stale.count, 2);
  assert.equal(readiness.total, 2);
  for (const locale of SUPPORTED_LOCALES) {
    const html = renderToStaticMarkup(createElement(ReadinessNotice, { locale, readiness }));
    assert.match(html, /data-testid="readiness-stale"/u);
    assert.match(html, /ACME-PKG-007/u);
    assert.match(html, /href="#assessment"/u);
  }
  const plain = logic.readinessOf(refusal);
  assert.equal(plain.stale.count, 0);
  assert.doesNotMatch(renderToStaticMarkup(createElement(ReadinessNotice, { locale: 'en', readiness: plain })), /readiness-stale/u);
});
