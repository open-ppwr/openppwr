// The sort of the list of gaps and its cursor: pure, no database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeCursor } from '../src/api-version.mjs';
import { readGapPage } from '../src/assessments-v2-routes.mjs';

const ID = 'GAP-0123456789ABCDEF01234567';
const T = '2026-12-23T07:33:50.123456Z';

test('the default sort takes the cursor of identifiers and refuses a cursor that names a sort', () => {
  assert.deepEqual(readGapPage({ limit: '5' }).sort, 'id');
  assert.deepEqual(readGapPage({ cursor: encodeCursor({ i: ID }) }).after, { id: ID });
  assert.throws(() => readGapPage({ cursor: encodeCursor({ i: ID, s: 'newest', t: T }) }), (error) => error.code === 'CURSOR_INVALID');
});

test('sort=newest carries the sort and the whole instant (microseconds) in its cursor and refuses a cursor of another sort', () => {
  const page = readGapPage({ sort: 'newest', cursor: encodeCursor({ i: ID, s: 'newest', t: T }) });
  assert.deepEqual(page.after, { id: ID, createdAt: T });
  assert.equal(page.sort, 'newest');
  assert.equal(readGapPage({ sort: 'newest' }).after ?? null, null);
  assert.throws(() => readGapPage({ sort: 'newest', cursor: encodeCursor({ i: ID }) }), (error) => error.code === 'CURSOR_INVALID');
  assert.throws(() => readGapPage({ sort: 'newest', cursor: encodeCursor({ i: ID, s: 'id', t: T }) }), (error) => error.code === 'CURSOR_INVALID');
  assert.throws(() => readGapPage({ sort: 'newest', cursor: encodeCursor({ i: ID, s: 'newest', t: 'yesterday' }) }), (error) => error.code === 'CURSOR_INVALID');
  assert.throws(() => readGapPage({ sort: 'oldest' }), (error) => error.code === 'QUERY_PARAMETER_INVALID');
});
