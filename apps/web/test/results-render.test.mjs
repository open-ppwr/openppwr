// SPDX-License-Identifier: Apache-2.0
//
// Rendered output of the results screens: the fix links of a result, the notice and the three download buttons of an
// Annex document.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);
const { FixLinks, MissingCell, ReasonCell } = await import('../src/ResultsPanel.jsx');
const { DocumentView } = await import('../src/Registers.jsx');
const { REGISTER_BY_ID } = await import('../src/registers-spec.js');
const { translate } = await import('../src/i18n.js');

const noop = () => {};

test('a heavy-metals result links to the heavy-metals register and the evidence step', () => {
  const html = renderToStaticMarkup(createElement(FixLinks, { locale: 'en', ruleId: 'PPWR-K1-A5-4-HEAVY-METALS', packagingId: 'PKG-1', onOpenRegister: noop, onGoStep: noop, testId: 'fix' }));
  assert.match(html, /data-testid="fix-heavy-metals"/u);
  assert.match(html, /data-testid="fix-evidence"/u);
  assert.doesNotMatch(html, /fix-reason/u);
});

test('a recycled-content result says the share comes from the bill of materials, in Polish', () => {
  const html = renderToStaticMarkup(createElement(FixLinks, { locale: 'pl', ruleId: 'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC', packagingId: 'PKG-1', onOpenRegister: noop, onGoStep: noop, testId: 'fix' }));
  assert.match(html, /data-testid="fix-reason"/u);
  assert.match(html, /zestawienia materiałowego/u);
  assert.match(html, /data-testid="fix-data"/u);
});

test('reason and missing cells show the translated explanation and what is missing', () => {
  const row = { outcome: 'FAIL', messages: ['Brak deklaracji'], explanationJson: JSON.stringify([{ passed: false }]), missingInputs: [{ name: 'substances.heavyMetals', label: 'substances.heavyMetals' }], missingEvidence: ['REQ-1'] };
  const reason = renderToStaticMarkup(createElement(ReasonCell, { locale: 'pl', row }));
  assert.match(reason, /Brak deklaracji/u);
  const missing = renderToStaticMarkup(createElement(MissingCell, { locale: 'pl', row }));
  assert.match(missing, /substances\.heavyMetals/u);
  assert.match(missing, /REQ-1/u);
  assert.match(renderToStaticMarkup(createElement(MissingCell, { locale: 'pl', row: {} })), /Niczego nie brakuje/u);
});

const view = (doc, download) => renderToStaticMarkup(createElement(DocumentView, {
  t: (key) => translate('de', key), locale: 'de', register: REGISTER_BY_ID.get('declaration'), state: { doc }, download,
}));

test('an unsigned or incomplete declaration is marked blocking on screen, and the three downloads are offered', () => {
  const html = view({ kind: 'eu-declaration-of-conformity', status: 'COMPLETE_UNSIGNED', gaps: [], version: 2, text: 'x', locale: 'de' }, noop);
  assert.match(html, /data-testid="reg-doc-banner" data-level="blocking"/u);
  for (const format of ['pdf', 'json', 'text']) assert.match(html, new RegExp(`data-testid="reg-doc-download-${format}"`, 'u'));
  assert.match(html, /Nicht unterschrieben/u);
});

test('a complete signed declaration is not marked blocking; without a download handler no buttons are drawn', () => {
  const html = view({ kind: 'eu-declaration-of-conformity', status: 'COMPLETE_SIGNED', gaps: [], version: 2, text: 'x', locale: 'de' }, undefined);
  assert.match(html, /data-level="ok"/u);
  assert.doesNotMatch(html, /reg-doc-download-pdf/u);
});
