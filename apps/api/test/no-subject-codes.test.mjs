// The codes that the gap guard of migration 116 does not count as a judgement of the packaging are written once in the code (NO_SUBJECT_RESULT_CODES)
// and once in the migration: the two lists are the same. Control: a list with one code missing is not the same.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { NOT_APPLICABLE_REASONS, NO_SUBJECT_RESULT_CODES } from '../src/subject-sets.mjs';

const sql = readFileSync(new URL('../../../packages/database/migrations/116_gap_supersession_by_link.sql', import.meta.url), 'utf8');
const lists = [...sql.matchAll(/e ->> 'code' = ANY \(ARRAY\[([^\]]+)\]\)/gu)].map((match) => [...match[1].matchAll(/'([a-z_]+)'/gu)].map((code) => code[1]).sort());

test('the guard lists the same codes as the code, in both places', () => {
  assert.equal(lists.length, 2, 'the condition is written in two places');
  const expected = [...NO_SUBJECT_RESULT_CODES].sort();
  for (const list of lists) assert.deepEqual(list, expected);
  for (const reason of NOT_APPLICABLE_REASONS) assert.ok(expected.includes(reason));
});

test('negative control: a list that misses a reason is detected', () => {
  const shorter = lists[0].filter((code) => code !== 'exempt');
  assert.notDeepEqual(shorter, [...NO_SUBJECT_RESULT_CODES].sort());
});
