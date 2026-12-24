// The computed views and the impact of a rule package: the requests, the cells and the screens (no browser, no API).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);
const logic = await import('../src/views-logic.js');
const { ViewsPanel, ImpactPanel } = await import('../src/ComputedViews.jsx');
const { SUPPORTED_LOCALES } = await import('../src/i18n.js');
const contract = JSON.parse(readFileSync(new URL('../../../docs/api/openapi-v2.json', import.meta.url), 'utf8'));

test('every view and the impact name a route and parameters the contract declares', () => {
  for (const spec of logic.VIEW_SPECS) {
    const operation = contract.paths[spec.route]?.get;
    assert.ok(operation, spec.route);
    const names = new Set(operation.parameters.map((item) => item.name));
    for (const name of [...spec.filters, 'limit', 'cursor']) assert.ok(names.has(name), `${spec.id}.${name}`);
  }
  const impact = contract.paths['/v2/rule-packages/{id}/impact'].get.parameters.map((item) => item.name);
  for (const name of ['limit', 'cursor', 'packageVersion']) assert.ok(impact.includes(name), name);
});

test('a view path keeps valid filters, upper-cases the country, says what it left out and asks the next page by cursor', () => {
  const ok = logic.viewPath('quantities', { operatorId: ' OP-1 ', country: 'pl', year: '2026' });
  assert.equal(ok.path, '/v2/views/quantities-by-operator-market-year?limit=50&operatorId=OP-1&country=PL&year=2026');
  assert.deepEqual(ok.ignored, []);
  const bad = logic.viewPath('quantities', { country: 'Poland', year: '26' }, { cursor: 'a b' });
  assert.equal(bad.path, '/v2/views/quantities-by-operator-market-year?limit=50&cursor=a%20b');
  assert.deepEqual(bad.ignored, ['country', 'year']);
  assert.equal(logic.viewPath('recycled', { q: 'plant one', plantCode: 'X' }).path, '/v2/views/recycled-share-by-plant-year?limit=50&plantCode=X&q=plant%20one');
  // Control: a filter the view does not take is not sent.
  assert.ok(!logic.viewPath('recycled', { operatorId: 'OP-1' }).path.includes('operatorId'));
  assert.equal(logic.impactPath('pkg/1', { version: '2.0', cursor: 'c' }), '/v2/rule-packages/pkg%2F1/impact?limit=100&packageVersion=2.0&cursor=c');
});

test('cells: a missing value is a dash and the recycled groups are listed with their units', () => {
  assert.equal(logic.viewCell('operatorId', null), '—');
  assert.equal(logic.viewCell('complete', false), 'false');
  assert.equal(logic.viewCell('groups', [{ category: 'A', averagePercent: '12.5', units: '10' }, { category: 'B', averagePercent: null, units: '2' }]), 'A: 12.5 % (10) · B: — (2)');
  assert.equal(logic.viewCell('groups', []), '—');
  const changed = logic.impactChanged({ subjectChange: null, comparison: { unchanged: 3, changed: 0, onlyBefore: 0, onlyAfter: 0 } });
  assert.equal(changed, false);
  assert.equal(logic.impactChanged({ subjectChange: { from: 'packaging', to: 'operator' }, comparison: null }), true);
});

test('both panels render in every language with labelled inputs and an information-only note', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const views = renderToStaticMarkup(createElement(ViewsPanel, { locale, api: async () => ({}) }));
    assert.match(views, /data-testid="views-show"/u);
    assert.match(views, /<label for="views-kind"/u);
    assert.match(views, /data-testid="views-note"/u);
    const impact = renderToStaticMarkup(createElement(ImpactPanel, { locale, api: async () => ({}), packageId: 'pkg', version: '1' }));
    assert.match(impact, /data-testid="impact-show"/u);
    assert.ok(!/>impact[A-Z]/u.test(impact), `${locale}: no raw key`);
  }
});
