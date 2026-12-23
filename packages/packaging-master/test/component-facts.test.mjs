import assert from 'node:assert/strict';
import test from 'node:test';
import { COMPONENT_KINDS, computeComponentKinds, computeRecycledOrigin } from '../src/component-facts.mjs';

test('the two kinds of Article 6(9) are named', () => assert.deepEqual([...COMPONENT_KINDS], ['integrated', 'separate']));

test('a component without a statement is listed, not defaulted to a kind', () => {
  const result = computeComponentKinds({
    componentIds: ['c1', 'c2', 'c3'],
    statements: [{ id: 's1', supersedesId: null, componentId: 'c1', componentKind: 'integrated' }, { id: 's2', supersedesId: null, componentId: 'c2', componentKind: 'separate' }],
  });
  assert.deepEqual(result.notStated, ['c3']);
  assert.deepEqual(result.integratedComponentIds, ['c1']);
  assert.deepEqual(result.separateComponentIds, ['c2']);
  assert.equal(result.items.find((item) => item.componentId === 'c3').componentKind, null);
});

test('a corrected statement replaces the one it names; a statement of another component does not leak', () => {
  const result = computeComponentKinds({
    componentIds: ['c1'],
    statements: [
      { id: 's1', supersedesId: null, componentId: 'c1', componentKind: 'integrated' },
      { id: 's2', supersedesId: 's1', componentId: 'c1', componentKind: 'separate' },
      { id: 's9', supersedesId: null, componentId: 'other', componentKind: 'integrated' },
    ],
  });
  assert.deepEqual(result.separateComponentIds, ['c1']);
  assert.deepEqual(result.integratedComponentIds, []);
});

test('origin: a half-stated origin is incomplete, an unstated one is not stated; no country is invented', () => {
  const result = computeRecycledOrigin({
    componentIds: ['c1', 'c2', 'c3'],
    statements: [{ id: 'o1', supersedesId: null, componentId: 'c1', collectedCountry: 'DE', recycledCountry: 'PL' }, { id: 'o2', supersedesId: null, componentId: 'c2', collectedCountry: 'DE', recycledCountry: null }],
  });
  assert.deepEqual(result.notStated, ['c3']);
  assert.deepEqual(result.incomplete, ['c2']);
  assert.equal(result.items[2].collectedCountry, null);
});
