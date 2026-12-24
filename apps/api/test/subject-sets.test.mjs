import test from 'node:test';
import assert from 'node:assert/strict';
import { SUBJECT_KEY_SEPARATOR } from '@openppwr/assessment';
import { MISSING_MARKET, MISSING_PLANT_YEAR_SUBJECTS, chunkKeyOf, packagingMarketCountries, parseChunkKey, splitChunkKeys, subjectSetOf, unassignedByPackaging } from '../src/subject-sets.mjs';
import { packagingMarketInput } from '../src/subject-inputs.mjs';

const OP_A = '0a1b2c3d-0000-4000-8000-00000000000a';
const OP_B = '0a1b2c3d-0000-4000-8000-00000000000b';
const packagings = [
  { id: 'P-2', country: 'PL', markets: ['DE', 'PL'] },
  { id: 'P-1', country: 'PL', markets: ['PL'] },
  { id: 'P-3', country: null, markets: [] },
];
const marketOfOperator = new Map([
  [`${OP_A}${SUBJECT_KEY_SEPARATOR}PL`, { subject: { operatorId: OP_A, country: 'PL' }, inputs: {} }],
  [`${OP_A}${SUBJECT_KEY_SEPARATOR}DE`, { subject: { operatorId: OP_A, country: 'DE' }, inputs: {} }],
  [`${OP_B}${SUBJECT_KEY_SEPARATOR}PL`, { subject: { operatorId: OP_B, country: 'PL' }, inputs: {} }],
]);
const operator = { operator: new Map(), operator_market: marketOfOperator, operator_market_year: new Map(), unassigned: { operator: [], operator_market: [{ packagingId: 'P-2', country: 'DE', missing: 'producer_operator' }], operator_market_year: [] } };

test('the set of packaging is every packaging, in identifier order', () => {
  const set = subjectSetOf('packaging', { packagings });
  assert.deepEqual(set.subjects.map((item) => item.key), ['P-1', 'P-2', 'P-3']);
  assert.deepEqual(set.unassigned, []);
});

test('the set of packaging on a market is every country the engine reads; a packaging with no market is named, not dropped', () => {
  const set = subjectSetOf('packaging_market', { packagings });
  assert.deepEqual(set.subjects.map((item) => item.subject), [
    { packagingId: 'P-1', country: 'PL' }, { packagingId: 'P-2', country: 'DE' }, { packagingId: 'P-2', country: 'PL' },
  ]);
  assert.deepEqual(set.unassigned, [{ packagingId: 'P-3', country: null, missing: MISSING_MARKET }]);
  // Control: the main country is a market even when `markets` does not list it, and a null country is not one.
  assert.deepEqual(packagingMarketCountries({ country: 'FR', markets: ['PL'] }), ['FR', 'PL']);
  assert.deepEqual(packagingMarketCountries({ country: null, markets: [] }), []);
});

test('a producer on two markets is two subjects, whatever the number of its packagings', () => {
  const set = subjectSetOf('operator_market', { packagings, operator });
  assert.equal(set.subjects.length, 3);
  assert.deepEqual(set.unassigned, [{ packagingId: 'P-2', country: 'DE', missing: 'producer_operator' }]);
  // Negative control: the same data judged per packaging has one subject for every packaging, which is the model this one replaces.
  assert.equal(subjectSetOf('packaging', { packagings }).subjects.length, 3);
  assert.notEqual(set.subjects.length, 0);
});

test('plant_year has no subject in this release: every packaging is named as without one', () => {
  const set = subjectSetOf('plant_year', { packagings });
  assert.equal(set.supported, false);
  assert.deepEqual(set.subjects, []);
  assert.deepEqual(set.unassigned.map((item) => item.missing), [MISSING_PLANT_YEAR_SUBJECTS, MISSING_PLANT_YEAR_SUBJECTS, MISSING_PLANT_YEAR_SUBJECTS]);
});

test('an unknown kind is refused', () => {
  assert.throws(() => subjectSetOf('nonsense', { packagings }), { code: 'SUBJECT_KIND_UNKNOWN' });
});

test('the keys of a chunk: a packaging is its own identifier and every other subject carries its kind', () => {
  assert.equal(chunkKeyOf('packaging', { packagingId: 'P-1' }), 'P-1');
  const text = chunkKeyOf('operator_market', { operatorId: OP_A, country: 'PL' });
  assert.deepEqual(parseChunkKey(text), { kind: 'operator_market', key: `${OP_A}${SUBJECT_KEY_SEPARATOR}PL` });
  assert.deepEqual(parseChunkKey('P-1'), { kind: 'packaging', key: 'P-1' });
  assert.equal(parseChunkKey(`nonsense${SUBJECT_KEY_SEPARATOR}x`), null);
  const split = splitChunkKeys(['P-1', text, 'P-2']);
  assert.deepEqual(split.packagingIds, ['P-1', 'P-2']);
  assert.deepEqual([...split.subjects.get('operator_market')], [`${OP_A}${SUBJECT_KEY_SEPARATOR}PL`]);
  assert.throws(() => splitChunkKeys([`nonsense${SUBJECT_KEY_SEPARATOR}x`]), { code: 'CHUNK_KEY_INVALID' });
});

test('the unassigned packagings are grouped per packaging with the kind and the missing link', () => {
  const found = unassignedByPackaging([subjectSetOf('packaging_market', { packagings }), subjectSetOf('operator_market', { packagings, operator })]);
  assert.deepEqual(found.get('P-3'), [{ kind: 'packaging_market', country: null, missing: MISSING_MARKET }]);
  assert.deepEqual(found.get('P-2'), [{ kind: 'operator_market', country: 'DE', missing: 'producer_operator' }]);
  assert.equal(found.get('P-1'), undefined);
});

test('the input of a packaging on a market reads that market alone', () => {
  const input = packagingMarketInput({ packagingId: 'P-2', country: 'PL', markets: ['DE', 'PL'], recycledContentPct: 12 }, { packagingId: 'P-2', country: 'DE' });
  assert.deepEqual(input, { packagingId: 'P-2', country: 'DE', markets: ['DE'], recycledContentPct: 12 });
});
