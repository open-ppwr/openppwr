// The lists of results and gaps and the catalogue in version 2: the search `q`, the supplier filter, the explanation and the days since a
// corrective measure was identified on a gap, and the legacy block and the markets of a packaging in the catalogue.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/result-lists-v2.integration.test.mjs
//
// STATUS: written, NOT RUN against the final code unless the report says so.
//
// Each property has a control that can fail: a search that matches nothing returns nothing (and one that matches returns exactly those), the
// characters of LIKE are searched as text, the filter of another supplier returns none, and a packaging with no market has an empty list.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { drive, request } from './assessment-runs-harness.mjs';
import { startSubjectHarness } from './assessment-subjects-harness.mjs';

let h;
before(async () => {
  h = await startSubjectHarness('api-result-lists');
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
});
after(async () => { await h?.stop(); });

const ids = (page) => page.body.items.map((item) => item.packagingId).filter(Boolean);

test('q: the identifier and the name of the packaging and the rule are searched; no match is an empty page, not an error', async () => {
  const byId = await h.json('/v2/assessments?q=PS-007&subjectKind=packaging');
  assert.equal(byId.status, 200, JSON.stringify(byId.body));
  assert.ok(ids(byId).length > 0 && ids(byId).every((id) => id === 'PS-007'), `only the packaging asked for: ${ids(byId)}`);
  const byRule = await h.json('/v2/assessments?q=subj-packaging-rec&subjectKind=packaging&limit=200');
  assert.ok(byRule.body.items.length >= 50 && byRule.body.items.every((item) => item.ruleId === 'SUBJ-PACKAGING-RECYCLED'), 'a rule is found by a part of its identifier, in any case');
  const none = await h.json('/v2/assessments?q=nothing-like-this');
  assert.equal(none.status, 200);
  assert.deepEqual(none.body.items, []);
  // Control: without q the same page is not empty.
  assert.ok((await h.json('/v2/assessments?subjectKind=packaging')).body.items.length > 0);
  const gaps = await h.json('/v2/gaps?q=PKG-B');
  assert.ok(gaps.body.items.length > 0 && gaps.body.items.every((item) => item.packagingId === 'PKG-B'), 'only the gaps of the packaging asked for');
});

test('q: the characters of LIKE are text, an empty or a long value is a 400, and a second q is a 400', async () => {
  assert.deepEqual((await h.json('/v2/assessments?q=%25')).body.items, [], '"%" is searched as a percent sign, not as "everything"');
  assert.deepEqual((await h.json('/v2/assessments?q=_')).body.items, [], '"_" is searched as an underscore, not as "one character"');
  assert.equal((await h.json('/v2/assessments?q=')).status, 400);
  assert.equal((await h.json(`/v2/assessments?q=${'x'.repeat(101)}`)).status, 400);
  assert.equal((await h.json(`/v2/assessments?q=${'x'.repeat(100)}`)).status, 200, 'control: 100 characters are taken');
  assert.equal((await h.json('/v2/assessments?q=a&q=b')).status, 400);
});

test('the cursor of one query is refused by another shape of list, and a page of q continues with its cursor', async () => {
  const first = await h.json('/v2/assessments?q=PS-&subjectKind=packaging&limit=10');
  assert.equal(first.body.items.length, 10);
  assert.ok(first.body.nextCursor);
  const second = await h.json(`/v2/assessments?q=PS-&subjectKind=packaging&limit=10&cursor=${first.body.nextCursor}`);
  assert.equal(second.status, 200);
  assert.ok(second.body.items.every((item) => !first.body.items.some((seen) => seen.id === item.id)), 'the second page repeats nothing');
  assert.equal((await h.json(`/v2/gaps?cursor=${first.body.nextCursor}`)).status, 400, 'a cursor of the results is not a cursor of the gaps');
});

test('supplierId: the results of the packagings of one supplier; another supplier has none', async () => {
  const own = await h.json('/v2/assessments?supplierId=SUP-1&subjectKind=packaging&limit=200');
  assert.ok(own.body.items.length >= 50);
  const other = await h.json('/v2/assessments?supplierId=SUP-NOBODY&subjectKind=packaging');
  assert.deepEqual(other.body.items, []);
});

test('a gap carries the explanation and the days since identified; an assessment carries both too', async () => {
  const gaps = await h.json('/v2/gaps?limit=50');
  assert.ok(gaps.body.items.length > 0, 'control: the run opened gaps');
  for (const gap of gaps.body.items) {
    assert.equal(typeof gap.explanationJson, 'string');
    assert.ok(Array.isArray(JSON.parse(gap.explanationJson)));
    assert.equal(gap.daysSinceIdentified, null, 'a rule that is not Article 18(6) or 19(5) has no day count');
  }
  const assessment = (await h.json('/v2/assessments?limit=1')).body.items[0];
  assert.equal(typeof assessment.explanationJson, 'string');
  assert.equal(assessment.daysSinceIdentified, null);
});

test('catalogue: a packaging has its legacy block and its markets; a packaging with no market has an empty list; the flat columns of 1.4.0 are still there', async () => {
  const page = await h.json('/v2/catalog/packaging?limit=200');
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const withMarket = page.body.items.find((item) => item.id === 'PS-000');
  assert.deepEqual(withMarket.markets.map((market) => market.countryCode), ['DE']);
  assert.equal(withMarket.marketsTotal, 1);
  assert.equal(withMarket.legacy.country, 'DE');
  assert.equal(withMarket.legacy.packagingType, 'sales');
  assert.equal(withMarket.country, 'DE', 'the flat column is kept');
  const without = page.body.items.find((item) => item.id === 'PKG-A');
  assert.deepEqual(without.markets, []);
  assert.equal(without.marketsTotal, 0);
  // Pages with a cursor, and a collection other than packaging has no block.
  const first = await h.json('/v2/catalog/packaging?limit=5');
  assert.equal(first.body.items.length, 5);
  const second = await h.json(`/v2/catalog/packaging?limit=5&cursor=${first.body.nextCursor}`);
  assert.ok(second.body.items.every((item) => item.id > first.body.items[4].id));
  assert.ok(!('legacy' in (await h.json('/v2/catalog/suppliers')).body.items[0]));
  assert.equal((await h.json('/v2/catalog/nope')).status, 404);
  const supplierRole = await h.json('/v2/catalog/packaging', { as: 'supplier_user' });
  const supplierV1 = await h.json('/v2/catalog/packaging', { as: 'supplier_user' });
  assert.equal(supplierRole.status, supplierV1.status, 'a supplier is answered as in /v2 (it holds read-own, not read)');
  assert.ok(supplierRole.status >= 400, 'control: the answer is a refusal');
});

test('gaps, sort=newest: pages follow the creation instant to the microsecond, gaps of one instant are cut at the page boundary without a repeat or a gap, and a cursor of the other sort is refused', async () => {
  const all = await h.json('/v2/gaps?sort=newest&limit=500');
  assert.equal(all.status, 200, JSON.stringify(all.body));
  const reference = all.body.items.map((item) => item.id);
  assert.ok(reference.length >= 4, 'control: the run opened several gaps');
  // The run records its gaps in one transaction: at least two of them carry the same instant, which is what a page boundary has to cut.
  const instants = (await h.admin('SELECT id, to_char(created_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.US"Z"\') AS t FROM gaps WHERE tenant_id=$1', [h.tenantId])).rows;
  const byInstant = new Map();
  for (const row of instants) byInstant.set(row.t, [...(byInstant.get(row.t) ?? []), row.id]);
  assert.ok([...byInstant.values()].some((group) => group.length >= 2), 'control: two gaps share one instant');
  const expected = [...instants].sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : a.id < b.id ? 1 : -1)).map((row) => row.id);
  assert.deepEqual(reference, expected.slice(0, reference.length), 'newest first, the identifier breaking a tie');
  for (const size of [1, 2, 3]) {
    const seen = [];
    let cursor = null;
    for (let pages = 0; pages < 500; pages += 1) {
      const page = await h.json(`/v2/gaps?sort=newest&limit=${size}${cursor ? `&cursor=${cursor}` : ''}`);
      assert.equal(page.status, 200, JSON.stringify(page.body));
      seen.push(...page.body.items.map((item) => item.id));
      cursor = page.body.nextCursor;
      if (!cursor) break;
    }
    assert.deepEqual(seen, reference, `page size ${size}: every gap once, in order`);
  }
  const firstNewest = await h.json('/v2/gaps?sort=newest&limit=1');
  const firstById = await h.json('/v2/gaps?limit=1');
  assert.equal((await h.json(`/v2/gaps?cursor=${firstNewest.body.nextCursor}`)).status, 400, 'a newest cursor is not a cursor of the default sort');
  assert.equal((await h.json(`/v2/gaps?sort=newest&cursor=${firstById.body.nextCursor}`)).status, 400, 'a default cursor is not a cursor of the newest sort');
  assert.equal((await h.json('/v2/gaps?sort=oldest')).status, 400);
});
