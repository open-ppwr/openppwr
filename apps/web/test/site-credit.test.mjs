// SPDX-License-Identifier: Apache-2.0
//
// D-AI-112: the credit line of every footer is the same English text and link in every language, a plain link without a logo or an outside request.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);
const { SiteCredit, CREDIT_TEXT, CREDIT_URL } = await import('../src/SiteCredit.jsx');

test('the credit is an English link, marked lang="en", with rel noopener, and nothing else', () => {
  const html = renderToStaticMarkup(createElement(SiteCredit));
  assert.equal(CREDIT_TEXT, 'Developed by Attentus sp. z o.o.');
  assert.match(html, /lang="en"/u);
  assert.ok(html.includes(`href="${CREDIT_URL}"`) && CREDIT_URL === 'https://attentus.pl/en/');
  assert.match(html, /rel="noopener"/u);
  assert.doesNotMatch(html, /<img|<script|<link|src=/u);
});

test('both footers of the product use it, and the dictionaries do not carry the text (it is not translated)', () => {
  for (const file of ['Site.jsx', 'Surfaces.jsx']) assert.match(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), /<SiteCredit ?\/>/u, file);
  assert.equal(readFileSync(new URL('../src/i18n.js', import.meta.url), 'utf8').includes('Developed by'), false);
});
