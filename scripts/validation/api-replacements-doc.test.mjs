// Negative controls for the replacements table gate: a removed entry, an entry for a route that does not exist, a fate that
// is not one of the five and a hand-edited document must each fail it, next to the committed table that must pass.
//
//   node --test scripts/validation/api-replacements-doc.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { DOCUMENTS, TABLE_PATH, documentFindings, renderDocument, runCheck, tableFindings } from './api-replacements-doc.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const table = JSON.parse(readFileSync(TABLE_PATH, 'utf8'));
const v1Routes = JSON.parse(readFileSync(resolve(ROOT, 'docs/api/routes-v1.json'), 'utf8')).routes;
const openapi = JSON.parse(readFileSync(resolve(ROOT, 'docs/api/openapi-v2.json'), 'utf8'));
const check = (candidate) => tableFindings({ table: candidate, v1Routes, openapi });
const withRoutes = (routes) => ({ ...table, routes });

test('the committed table and documents pass', async () => {
  const { findings } = await runCheck();
  assert.deepEqual(findings, []);
  assert.equal(table.routes.length, v1Routes.length);
});

test('a removed entry fails the gate and names the route', () => {
  const victim = table.routes[Math.floor(table.routes.length / 2)];
  const findings = check(withRoutes(table.routes.filter((entry) => entry !== victim)));
  assert.equal(findings.length, 1);
  assert.match(findings[0], new RegExp(`${victim.method} ${victim.v1.replace(/[/:]/gu, '.')} is a /v1 route with no entry`, 'u'));
});

test('a duplicated entry, an entry for no route and an unknown fate each fail', () => {
  assert.match(check(withRoutes([...table.routes, table.routes[0]])).join('\n'), /has 2 entries/u);
  assert.match(check(withRoutes([...table.routes, { method: 'GET', v1: '/v1/nothing', fate: 'removed', reason: 'There is no such route.' }])).join('\n'), /\/v1 has no such route/u);
  assert.match(check(withRoutes(table.routes.map((entry, index) => (index === 0 ? { ...entry, fate: 'gone' } : entry)))).join('\n'), /fate "gone"/u);
});

test('a "same" route that /v2 does not serve, a replacement that does not exist and a missing reason each fail', () => {
  const same = table.routes.findIndex((entry) => entry.fate === 'same');
  const replaced = table.routes.findIndex((entry) => entry.fate === 'replaced');
  const removed = table.routes.findIndex((entry) => entry.fate === 'removed');
  const alter = (index, change) => withRoutes(table.routes.map((entry, position) => (position === index ? { ...entry, ...change } : entry)));
  assert.match(check(alter(same, { v2: '/v2/nothing' })).join('\n'), /is not served/u);
  assert.match(check(alter(replaced, { replacedBy: 'GET /v2/nothing' })).join('\n'), /which is not served/u);
  assert.match(check(alter(removed, { reason: '' })).join('\n'), /states no reason/u);
});

test('a route whose /v2 twin is served cannot be recorded as removed or deferred', () => {
  const same = table.routes.findIndex((entry) => entry.fate === 'same');
  const findings = check(withRoutes(table.routes.map((entry, index) => (index === same ? { method: entry.method, v1: entry.v1, fate: 'deferred', reason: 'Wrongly recorded as not yet served.' } : entry))));
  assert.match(findings.join('\n'), /is "deferred" and its \/v2 twin is served/u);
});

test('a hand-edited or missing document fails; the three languages differ', () => {
  const texts = Object.fromEntries(Object.keys(DOCUMENTS).map((locale) => [locale, renderDocument(table, locale)]));
  assert.equal(new Set(Object.values(texts)).size, 3);
  const readEdited = (path) => (path === DOCUMENTS.pl ? texts.pl.replace('Zamienniki', 'Zmienniki') : texts[Object.keys(DOCUMENTS).find((locale) => DOCUMENTS[locale] === path)]);
  assert.equal(documentFindings({ table, readDocument: readEdited }).length, 1);
  assert.equal(documentFindings({ table, readDocument: () => null }).length, 3);
});
