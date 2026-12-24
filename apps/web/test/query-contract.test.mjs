// SPDX-License-Identifier: Apache-2.0
//
// The API refuses a query parameter its contract does not declare (400 QUERY_PARAMETER_UNKNOWN), so what the screens send is checked against the
// published contract (docs/api/openapi-v2.json): every path the request builders produce, with every optional field filled, names only declared parameters.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as accounts from '../src/accounts-logic.js';
import * as exchange from '../src/exchange-logic.js';
import * as surveys from '../src/surveys-logic.js';
import * as views from '../src/views-logic.js';
import * as registers from '../src/registers-views-logic.js';
import { pagePath } from '../src/paging.js';

const contract = JSON.parse(readFileSync(new URL('../../../docs/api/openapi-v2.json', import.meta.url), 'utf8'));

function declaredFor(path) {
  const route = path.split('?')[0];
  const found = Object.entries(contract.paths).find(([pattern, item]) => item.get && new RegExp(`^${pattern.replace(/\{[^}]+\}/gu, '[^/]+')}$`, 'u').test(route));
  assert.ok(found, `${route} is a GET route of the contract`);
  return new Set((found[1].get.parameters ?? []).filter((item) => item.in === 'query').map((item) => item.name));
}
function assertDeclared(path) {
  const names = [...new URLSearchParams(path.split('?')[1] ?? '').keys()];
  const declared = declaredFor(path);
  for (const name of names) assert.ok(declared.has(name), `${path}: "${name}" is not declared by the contract`);
}

test('the computed views send only declared filters', () => {
  for (const spec of views.VIEW_SPECS) {
    const filters = Object.fromEntries(spec.filters.map((name) => [name, name === 'year' ? '2026' : name === 'country' ? 'DE' : 'x']));
    assertDeclared(views.viewPath(spec.id, filters, { cursor: 'c' }).path);
  }
  assertDeclared(views.impactPath('pkg', { version: '1', cursor: 'c' }));
});

test('accounts, surveys, exports, supplier requests and the annual statement send only declared parameters', () => {
  assertDeclared(accounts.accountsListPath('c'));
  assertDeclared(surveys.requestsPath({ status: 'open', cursor: 'c' }));
  assertDeclared(surveys.requestsPath({ status: 'open', cursor: 'c', own: true }));
  assertDeclared(surveys.templatesPath('c'));
  for (const format of ['json', 'csv', 'text']) assertDeclared(exchange.requestPath('SUP-1', { format, lang: 'pl' }));
  assertDeclared(registers.statementPath({ year: '2026', countryCode: 'DE', producerOperatorId: 'p', format: 'json' }));
  assertDeclared(registers.statementPath({ year: '2026', countryCode: 'DE', producerOperatorId: 'p', format: 'csv' }));
  assertDeclared(pagePath('/v2/gaps', { cursor: 'c' }));
});

test('the exports send format and supplier only for kinds whose route declares them', () => {
  const kinds = Object.keys(contract.paths).filter((path) => /^\/v2\/exports\/[^/]+$/u.test(path)).map((path) => path.split('/')[3]);
  assert.ok(kinds.length > 0, 'export kinds in the contract');
  for (const kind of kinds) {
    const declared = declaredFor(`/v2/exports/${kind}`);
    const path = exchange.exportPath(kind, { format: 'csv', supplierId: 'SUP-1' });
    for (const name of new URLSearchParams(path.split('?')[1] ?? '').keys()) assert.ok(declared.has(name), `${kind}: "${name}" is sent but the contract does not declare it (${[...declared].join(', ')})`);
  }
});
