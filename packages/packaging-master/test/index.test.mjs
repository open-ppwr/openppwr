import assert from 'node:assert/strict';
import test from 'node:test';
import { computeMassBalance, computeRecycledShare, computeVolumeRelation, convert, canApprove, compareVersions, massBalanceTolerance, normaliseQuantity } from '../src/index.mjs';

test('unit conversion is deterministic', () => {
  assert.equal(convert(1, 'kg', 'g'), 1000);
  assert.equal(convert(2500, 'ml', 'l'), 2.5);
  assert.throws(() => convert(1, 'kg', 'l'), /UNIT_CONVERSION_NOT_SUPPORTED/u);
});

test('a quantity normalises to the base of its kind, and an unknown unit is refused', () => {
  assert.deepEqual(normaliseQuantity(2, 'piece'), { base: 2, kind: 'count', unit: 'piece' });
  assert.deepEqual(normaliseQuantity(1.5, 'kg'), { base: 1500, kind: 'mass', unit: 'kg' });
  assert.deepEqual(normaliseQuantity(250, 'ml'), { base: 250, kind: 'volume', unit: 'ml' });
  assert.throws(() => normaliseQuantity(1, 'dozen'), (error) => error.code === 'QUANTITY_UNIT_UNSUPPORTED');
  assert.throws(() => normaliseQuantity(0, 'piece'), (error) => error.code === 'QUANTITY_INVALID');
});

test('a tolerance of zero is refused, because it would produce a permanent alarm', () => {
  assert.throws(() => massBalanceTolerance({ ratio: 0 }), (error) => error.code === 'MASS_BALANCE_TOLERANCE_INVALID');
  assert.throws(() => massBalanceTolerance({ floorG: 0 }), (error) => error.code === 'MASS_BALANCE_TOLERANCE_INVALID');
  assert.deepEqual(massBalanceTolerance(), { ratio: 0.005, floorG: 0.1 });
});

const countLine = (componentId, quantityBase, componentMassG) => ({ componentId, quantityKind: 'count', quantityBase, componentMassG });

test('a bill of materials matching the declared mass balances', () => {
  const result = computeMassBalance({ declaredMassG: 26, lines: [countLine('CMP-1', 2, 10), countLine('CMP-2', 1, 6)] });
  assert.equal(result.status, 'BALANCED');
  assert.equal(result.computedMassG, 26);
  assert.equal(result.varianceG, 0);
  assert.equal(result.varianceRatio, 0);
  assert.deepEqual(result.linesWithoutMass, []);
});

test('a line stated by mass is the mass, and is not multiplied by the per-piece figure', () => {
  // Adhesive, lacquer, ink: a "piece" of them does not exist. Multiplying the quantity by `components.mass_g`
  // would be arithmetic across two different kinds of number.
  const result = computeMassBalance({ declaredMassG: 12, lines: [countLine('CMP-1', 1, 10), { componentId: 'CMP-GLUE', quantityKind: 'mass', quantityBase: 2, componentMassG: 999 }] });
  assert.equal(result.status, 'BALANCED');
  assert.equal(result.computedMassG, 12);
});

test('a difference beyond tolerance is reported with its direction', () => {
  const heavier = computeMassBalance({ declaredMassG: 100, lines: [countLine('CMP-1', 1, 106)] });
  assert.equal(heavier.status, 'OUT_OF_TOLERANCE');
  assert.equal(heavier.varianceG, 6);
  assert.equal(heavier.allowedVarianceG, 0.5);

  const lighter = computeMassBalance({ declaredMassG: 100, lines: [countLine('CMP-1', 1, 94)] });
  assert.equal(lighter.status, 'OUT_OF_TOLERANCE');
  assert.equal(lighter.varianceG, -6, 'the sign says whether a component is missing or surplus');
  assert.equal(lighter.varianceRatio, 0.06);
});

test('the tolerance has a floor and a ratio, and each one decides at its own end of the range', () => {
  // A light packaging: 0.5% of 2 g is 0.01 g, far below what a label is weighed at, so the floor decides.
  const light = computeMassBalance({ declaredMassG: 2, lines: [countLine('CMP-1', 1, 2.08)] });
  assert.equal(light.allowedVarianceG, 0.1);
  assert.equal(light.status, 'BALANCED');

  // A heavy one: a flat 0.1 g would be noise, so the ratio decides.
  const heavy = computeMassBalance({ declaredMassG: 4000, lines: [countLine('CMP-1', 1, 4015)] });
  assert.equal(heavy.allowedVarianceG, 20);
  assert.equal(heavy.status, 'BALANCED');
  assert.equal(computeMassBalance({ declaredMassG: 4000, lines: [countLine('CMP-1', 1, 4025)] }).status, 'OUT_OF_TOLERANCE');
});

test('the boundary belongs to the tolerance', () => {
  assert.equal(computeMassBalance({ declaredMassG: 100, lines: [countLine('CMP-1', 1, 100.5)] }).status, 'BALANCED');
  assert.equal(computeMassBalance({ declaredMassG: 100, lines: [countLine('CMP-1', 1, 100.51)] }).status, 'OUT_OF_TOLERANCE');
});

test('one line without a mass makes the whole balance indeterminate, and never zero', () => {
  // The state real data produces most often, and the one a two-valued result cannot express. A partial sum
  // compared against a declared mass looks like a data error while being a data absence.
  const result = computeMassBalance({ declaredMassG: 26, lines: [countLine('CMP-1', 2, 10), { componentId: 'CMP-2', quantityKind: 'count', quantityBase: 1, componentMassG: null }] });
  assert.equal(result.status, 'INDETERMINATE');
  assert.equal(result.indeterminateReason, 'line_mass_missing');
  assert.equal(result.varianceRatio, null, 'null is what a rule reads as missing; zero would read as balanced');
  assert.equal(result.varianceG, null);
  assert.deepEqual(result.linesWithoutMass, ['CMP-2'], 'identifiers, so an operator knows where to go');
});

test('a volume line without a density is indeterminate rather than ignored', () => {
  const result = computeMassBalance({ declaredMassG: 26, lines: [countLine('CMP-1', 2, 10), { componentId: 'CMP-INK', quantityKind: 'volume', quantityBase: 5, componentMassG: 2 }] });
  assert.equal(result.status, 'INDETERMINATE');
  assert.equal(result.indeterminateReason, 'volume_line_without_density');
});

test('a line written before units existed is indeterminate, not assumed to be pieces', () => {
  const result = computeMassBalance({ declaredMassG: 26, lines: [{ componentId: 'CMP-OLD', quantityKind: null, quantityBase: null, componentMassG: 10 }] });
  assert.equal(result.status, 'INDETERMINATE');
  assert.equal(result.indeterminateReason, 'line_unit_not_stated');
});

test('a missing declared mass is indeterminate, and the computed side is still reported', () => {
  const result = computeMassBalance({ declaredMassG: null, lines: [countLine('CMP-1', 2, 10)] });
  assert.equal(result.status, 'INDETERMINATE');
  assert.equal(result.indeterminateReason, 'declared_mass_missing');
  assert.equal(result.computedMassG, 20, 'what is known is still reported; what is unknown is null');
  assert.equal(result.varianceRatio, null);
});

test('a packaging with no bill of materials is indeterminate, not balanced at zero', () => {
  const result = computeMassBalance({ declaredMassG: 26, lines: [] });
  assert.equal(result.status, 'INDETERMINATE');
  assert.equal(result.indeterminateReason, 'no_lines');
  assert.equal(result.varianceRatio, null);
});

test('version comparison reports field and component changes', () => {
  const changes = compareVersions(
    { name: 'A', lines: [{ componentCode: 'X' }] },
    { name: 'B', lines: [{ componentCode: 'Y' }] },
  );
  assert.deepEqual(changes.filter((change) => change.field === 'name'), [{ field: 'name', from: 'A', to: 'B' }]);
  assert.equal(changes.filter((change) => change.field === 'component').length, 2);
});

test('approval requires a production classification and a review in progress', () => {
  assert.equal(canApprove({ dataClassification: 'PRODUCTION_APPROVED', status: 'in_review' }), true);
  assert.equal(canApprove({ dataClassification: 'DEMONSTRATION', status: 'in_review' }), false);
  assert.equal(canApprove({ dataClassification: 'PRODUCTION_APPROVED', status: 'draft' }), false);
});

test('a sales packaging uses its declared content volume', () => {
  const result = computeVolumeRelation({ volumeCm3: 1000, contentVolumeCm3: 750 });
  assert.equal(result.occupiedVolumeBasis, 'declared');
  assert.equal(result.emptySpaceRatio, 0.25);
  assert.equal(result.containmentRatio, 0.75);
  assert.equal(result.childCount, 0);
});

test('an empty packaging is a true state and produces a ratio of one', () => {
  const result = computeVolumeRelation({ volumeCm3: 1000, contentVolumeCm3: 0 });
  assert.equal(result.emptySpaceRatio, 1);
  assert.equal(result.containmentRatio, 0);
});

test('a grouped packaging computes the occupied volume from its composition, which outranks a declaration', () => {
  const result = computeVolumeRelation({
    volumeCm3: 10000,
    // Present and deliberately different: for a packaging that contains packaging the composition is the
    // authority, because it is derived from records that can be inspected.
    contentVolumeCm3: 1,
    children: [{ quantity: 6, volumeCm3: 1000 }, { quantity: 2, volumeCm3: 500 }],
  });
  assert.equal(result.occupiedVolumeBasis, 'computed_from_composition');
  assert.equal(result.childVolumeCm3, 7000);
  assert.equal(result.childCount, 8);
  assert.equal(result.emptySpaceRatio, 0.3);
});

test('one child of unknown volume makes the whole relation indeterminate', () => {
  const result = computeVolumeRelation({ volumeCm3: 10000, children: [{ quantity: 6, volumeCm3: 1000 }, { quantity: 2, volumeCm3: null }] });
  assert.equal(result.childVolumeCm3, null);
  assert.equal(result.emptySpaceRatio, null, 'a partial sum would look like a very empty packaging');
  assert.equal(result.containmentRatio, null);
  assert.equal(result.childCount, 8, 'the count is still known and still reported');
});

test('a missing enclosing volume is null, never zero', () => {
  const result = computeVolumeRelation({ volumeCm3: null, contentVolumeCm3: 750 });
  assert.equal(result.emptySpaceRatio, null);
  assert.equal(result.volumeCm3, null);
});

test('a packaging with neither a content volume nor a composition is indeterminate', () => {
  assert.equal(computeVolumeRelation({ volumeCm3: 1000 }).emptySpaceRatio, null);
  assert.equal(computeVolumeRelation({}).emptySpaceRatio, null);
});

test('children that do not fit produce a containment ratio above one and a negative empty space', () => {
  // A data error, not a non-conformity: reported as its own quantity so a rule can raise its own finding
  // rather than borrowing the empty-space verdict.
  const result = computeVolumeRelation({ volumeCm3: 1000, children: [{ quantity: 3, volumeCm3: 400 }] });
  assert.equal(result.containmentRatio, 1.2);
  assert.equal(result.emptySpaceRatio, -0.2);
});

const plasticLine = (componentId, quantityBase, componentMassG, recycled) => ({ componentId, quantityKind: 'count', quantityBase, componentMassG, isPlastic: true, materialRecycledContentPct: recycled });

test('the recycled share is computed over the plastic part, not over the whole packaging', () => {
  const result = computeRecycledShare({ lines: [
    plasticLine('CMP-PET', 1, 100, 50),
    { componentId: 'CMP-PAPER', quantityKind: 'count', quantityBase: 1, componentMassG: 900, isPlastic: false, materialRecycledContentPct: 0 },
  ] });
  assert.equal(result.status, 'COMPUTED');
  assert.equal(result.plasticMassG, 100, 'the paper sleeve is not in the denominator');
  assert.equal(result.recycledPlasticMassG, 50);
  assert.equal(result.recycledSharePlastic, 50);
});

test('a component-level share outranks the material it is made of', () => {
  const result = computeRecycledShare({ lines: [
    { ...plasticLine('CMP-A', 1, 100, 10), recycledContentPct: 80 },
  ] });
  assert.equal(result.recycledSharePlastic, 80);
});

test('a material whose plastic status nobody stated makes the result indeterminate', () => {
  // Not false. Assuming "not plastic" removes mass from the denominator of the one figure Article 7 is
  // about, and the assumption would be invisible afterwards.
  const result = computeRecycledShare({ lines: [plasticLine('CMP-A', 1, 100, 50), { componentId: 'CMP-B', quantityKind: 'count', quantityBase: 1, componentMassG: 50, materialRecycledContentPct: 0 }] });
  assert.equal(result.status, 'INDETERMINATE');
  assert.equal(result.indeterminateReason, 'plastic_status_not_stated');
  assert.equal(result.recycledSharePlastic, null);
  assert.deepEqual(result.linesWithoutData, ['CMP-B']);
});

test('a plastic component with no recycled share stated at either level is indeterminate, not zero', () => {
  const result = computeRecycledShare({ lines: [plasticLine('CMP-A', 1, 100, 50), { componentId: 'CMP-B', quantityKind: 'count', quantityBase: 1, componentMassG: 100, isPlastic: true }] });
  assert.equal(result.status, 'INDETERMINATE');
  assert.equal(result.indeterminateReason, 'recycled_share_not_stated');
});

test('a packaging with no plastic has no plastic share, which is not a share of zero', () => {
  const result = computeRecycledShare({ lines: [{ componentId: 'CMP-PAPER', quantityKind: 'count', quantityBase: 1, componentMassG: 900, isPlastic: false }] });
  assert.equal(result.status, 'NOT_APPLICABLE');
  assert.equal(result.plasticMassG, 0);
  assert.equal(result.recycledSharePlastic, null, 'zero would place it at the bottom of a scale it is not on');
});

test('a line supplied by mass contributes its mass, not its mass times a per-piece figure', () => {
  const result = computeRecycledShare({ lines: [{ componentId: 'CMP-RESIN', quantityKind: 'mass', quantityBase: 200, componentMassG: 999, isPlastic: true, materialRecycledContentPct: 25 }] });
  assert.equal(result.plasticMassG, 200);
  assert.equal(result.recycledSharePlastic, 25);
});
