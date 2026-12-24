// The workbench truncated at 100 rows and said nothing.
//
// A listing was called with no parameters, answered with a server-side cap and no word about the rest, and the result was
// rendered directly beneath a summary tile stating the true count — so a tenant with 480 packaging records read
// "Packaging 480" above a table of 100, with nothing explaining the difference and no request that could reach row 101.
//
// Every list of version 2 answers `{ items, limit, nextCursor }`. These functions are what the tables use: what a request asks
// for, what happens to the rows already on screen, and what the user is told about the gap between the two.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendPage, countLine, nextCursorOf, PAGE_SIZE, pagePath } from '../src/paging.js';

test('a listing request states the page it wants instead of accepting a silent truncation', () => {
  assert.equal(PAGE_SIZE, 100);
  assert.equal(pagePath('/v2/catalog/packaging'), '/v2/catalog/packaging?limit=100');
  assert.equal(pagePath('/v2/gaps'), '/v2/gaps?limit=100');
  // The next page carries the cursor of the previous answer, unchanged and encoded for a query string.
  assert.equal(pagePath('/v2/catalog/packaging', { cursor: 'abc' }), '/v2/catalog/packaging?limit=100&cursor=abc');
  assert.equal(pagePath('/v2/catalog/materials', { limit: 500, cursor: 'a b+c/d=' }), '/v2/catalog/materials?limit=500&cursor=a%20b%2Bc%2Fd%3D');
  // An existing query string is extended, not corrupted into a second '?'.
  assert.equal(pagePath('/v2/gaps?status=open', { cursor: 'k1' }), '/v2/gaps?status=open&limit=100&cursor=k1');
  // No offset is ever sent: version 2 has none.
  assert.equal(pagePath('/v2/gaps', { cursor: 'k1', offset: 40 }).includes('offset'), false);
});

test('the cursor of the next page is the one the answer carries, and nothing else', () => {
  assert.equal(nextCursorOf({ items: [], limit: 100, nextCursor: 'k2' }), 'k2');
  assert.equal(nextCursorOf({ items: [], limit: 100, nextCursor: null }), null);
  assert.equal(nextCursorOf({ items: [], limit: 100, nextCursor: '' }), null);
  // Negative control: the old envelope field is not read, so a screen cannot walk on a field the API no longer sends.
  assert.equal(nextCursorOf({ items: [], hasMore: true }), null);
  assert.equal(nextCursorOf({ items: [], pageInfo: { nextCursor: 'k3' } }), null);
  assert.equal(nextCursorOf(null), null);
  assert.equal(nextCursorOf({ nextCursor: 12 }), null);
});

test('a fetched page is added to the rows already held, in order', () => {
  const first = appendPage(null, [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(first.map((row) => row.id), ['a', 'b']);
  const second = appendPage(first, [{ id: 'c' }]);
  assert.deepEqual(second.map((row) => row.id), ['a', 'b', 'c']);
  // The held rows are not mutated, so a failed page cannot corrupt what the user is already looking at.
  assert.deepEqual(first.map((row) => row.id), ['a', 'b']);
  assert.deepEqual(appendPage(undefined, undefined), []);
  assert.deepEqual(appendPage([{ id: 'a' }], []).map((row) => row.id), ['a']);
});

test('the table states how much of the catalog it is showing, in the reader’s language', () => {
  // The exact case from the defect: the summary tile says 480, the table holds 100.
  assert.equal(countLine('en', { shown: 100, total: 480, hasMore: true }),
    'Showing 100 of 480 records. Further records exist beyond those shown.');
  assert.equal(countLine('pl', { shown: 100, total: 480, hasMore: true }),
    'Wyświetlono 100 z 480 rekordów. Poza wyświetlonymi istnieją kolejne rekordy.');
  assert.equal(countLine('de', { shown: 100, total: 480, hasMore: true }),
    'Angezeigt werden 100 von 480 Datensätzen. Über die angezeigten hinaus existieren weitere Datensätze.');
});

test('once every row is on screen the line stops claiming more exist', () => {
  assert.equal(countLine('en', { shown: 480, total: 480, hasMore: false }), 'Showing 480 of 480 records.');
  assert.equal(countLine('pl', { shown: 480, total: 480, hasMore: false }), 'Wyświetlono 480 z 480 rekordów.');
  assert.equal(countLine('de', { shown: 480, total: 480, hasMore: false }), 'Angezeigt werden 480 von 480 Datensätzen.');
});

test('with no known total the line reports what is shown rather than inventing a denominator', () => {
  // the gaps list returns a cursor but no count, so there is no honest "of N" to write.
  assert.equal(countLine('en', { shown: 100, hasMore: true }), 'Showing 100 records. Further records exist beyond those shown.');
  assert.equal(countLine('pl', { shown: 12, hasMore: false }), 'Wyświetlono 12 rekordów.');
  assert.equal(countLine('de', { shown: 12, total: undefined, hasMore: false }), 'Angezeigt werden 12 Datensätze.');
  for (const locale of ['en', 'pl', 'de']) {
    assert.equal(countLine(locale, { shown: 5, total: null, hasMore: false }).includes('null'), false);
    assert.equal(countLine(locale, { shown: 5, total: undefined, hasMore: false }).includes('undefined'), false);
    // No placeholder may survive into the rendered sentence.
    assert.equal(/\{(?:shown|total)\}/u.test(countLine(locale, { shown: 5, total: 9, hasMore: true })), false);
  }
});
