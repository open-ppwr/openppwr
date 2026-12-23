import assert from 'node:assert/strict';
import test from 'node:test';
import { FORMAT_CLASS_ROWS,
  computeMassBalance, computeRecycledShare, computeVolumeRelation, convert, canApprove, compareVersions, massBalanceTolerance, normaliseQuantity,
  computeDocumentationRetention, computeTechnicalDocumentationCompleteness, computeFailingFindings, computeCorrectiveMeasures,
  computeAuthorityRequests, computeSupplierInformation, computeAuthorisedRepresentative, mandateScopeLawful, computeOperatorVerifications,
  computeDeemedManufacturer, resolveMicroEnterpriseStatus, computeChainOfCustody, computeSubstancesAssessment, computeManufacturerDetails, computeReuseConditions,
  computeRecycledContentCategory, computePlasticPresence, computeProhibitedFormats, REUSE_CONDITION_KINDS, computeChangeReassessment, ANNEX_VII_ELEMENTS, IMPORTER_VERIFICATION_KINDS, DISTRIBUTOR_VERIFICATION_KINDS,
} from '../src/index.mjs';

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

// ---------------------------------------------------------------------------------------------------------
// Derived inputs of Articles 15 to 21. Every function has a test for the true case, the false case, and the
// property the product rests on: a missing record is null, never false and never 0.
// ---------------------------------------------------------------------------------------------------------

test('Article 15(3): single-use is kept 5 years and reusable 10 years from placing on the market, not a flat 5', () => {
  const single = computeDocumentationRetention({ documentation: { reusability: 'single_use', placedOnMarketOn: '2026-03-15', retainUntil: '2031-03-15' } });
  const reusable = computeDocumentationRetention({ documentation: { reusability: 'reusable', placedOnMarketOn: '2026-03-15', retainUntil: '2036-03-15' } });
  assert.deepEqual([single.observed, single.retainUntil], [true, '2031-03-15']);
  assert.deepEqual([reusable.observed, reusable.retainUntil], [true, '2036-03-15']);
  // A leap day clamps to 28 February, as the generated column does.
  assert.equal(computeDocumentationRetention({ documentation: { reusability: 'single_use', placedOnMarketOn: '2028-02-29', retainUntil: null } }).retainUntil, '2033-02-28');
});

test('Article 15(3): a retention date shorter than the period for reusable packaging is false', () => {
  const flatFive = computeDocumentationRetention({ documentation: { reusability: 'reusable', placedOnMarketOn: '2026-03-15', retainUntil: '2031-03-15' } });
  assert.equal(flatFive.observed, false);
  assert.equal(flatFive.status, 'RETENTION_SHORTER_THAN_ARTICLE_15_3');
});

test('Article 15(3): a missing record, date or reusability is null, never false', () => {
  assert.equal(computeDocumentationRetention({}).observed, null);
  assert.equal(computeDocumentationRetention({ documentation: { reusability: 'reusable', placedOnMarketOn: null } }).observed, null);
  assert.equal(computeDocumentationRetention({ documentation: { reusability: null, placedOnMarketOn: '2026-03-15' } }).observed, null);
  assert.equal(computeDocumentationRetention({ documentation: { reusability: 'indefinite', placedOnMarketOn: '2026-03-15' } }).observed, null);
});

const completeDocumentation = () => ({
  id: 'doc-2', version: 2, applicableRequirementsStatement: 'x', riskAnalysisOfNonConformity: 'x', generalDescription: 'x', intendedUse: 'x',
  conceptualDesignDescription: 'x', materialsOfComponentsDescription: 'x', drawingsExplanations: 'x', standardsNotAppliedSolutionsDescription: null,
  assessmentsDescription: 'x', manufacturingControlDescription: 'x',
});
const completeParts = () => ({
  drawings: [{ drawingKind: 'manufacturing_drawing', reference: 'DWG-1' }],
  standards: [{ reference: 'EN 13427' }],
  testReports: [{ reportReference: 'TR-1' }],
});

test('Annex VII: every listed element recorded gives true, and the element list is the whole annex', () => {
  const result = computeTechnicalDocumentationCompleteness({ documentation: completeDocumentation(), ...completeParts() });
  assert.equal(result.complete, true);
  assert.deepEqual(result.missing, []);
  assert.equal(ANNEX_VII_ELEMENTS.length, 12);
});

test('Annex VII: a missing element is false and is named; solutions adopted stand in for a standards list', () => {
  const noReports = computeTechnicalDocumentationCompleteness({ documentation: completeDocumentation(), ...completeParts(), testReports: [] });
  assert.equal(noReports.complete, false);
  assert.deepEqual(noReports.missing, ['test_reports']);
  const noStandards = computeTechnicalDocumentationCompleteness({ documentation: completeDocumentation(), ...completeParts(), standards: [] });
  assert.deepEqual(noStandards.missing, ['specifications_list']);
  const solutions = computeTechnicalDocumentationCompleteness({
    documentation: { ...completeDocumentation(), standardsNotAppliedSolutionsDescription: 'own method' }, ...completeParts(), standards: [],
  });
  assert.equal(solutions.complete, true);
});

test('Annex VII: no documentation record is null for completeness and for the declaration', () => {
  const result = computeTechnicalDocumentationCompleteness({});
  assert.equal(result.complete, null);
  assert.equal(result.signed, null);
  assert.equal(result.missing, null);
});

test('Article 39 and Annex VIII: the latest declaration of the current documentation needs a dated, named signature', () => {
  const documentation = completeDocumentation();
  const declarations = [{ id: 'd1', documentationId: 'doc-1', version: 1 }, { id: 'd2', documentationId: 'doc-2', version: 1 }];
  const signed = computeTechnicalDocumentationCompleteness({
    documentation, declarations, signatures: [{ declarationId: 'd2', dateOfIssue: '2026-05-01', signatoryName: 'A. Signer' }],
  });
  assert.equal(signed.signed, true);
  // A signature on the declaration of the previous documentation version does not cover the current one.
  const stale = computeTechnicalDocumentationCompleteness({
    documentation, declarations, signatures: [{ declarationId: 'd1', dateOfIssue: '2026-05-01', signatoryName: 'A. Signer' }],
  });
  assert.equal(stale.signed, false);
  const unsigned = computeTechnicalDocumentationCompleteness({ documentation, declarations, signatures: [{ declarationId: 'd2', dateOfIssue: null, signatoryName: 'A. Signer' }] });
  assert.equal(unsigned.signed, false);
  const noDeclarationForCurrent = computeTechnicalDocumentationCompleteness({ documentation, declarations: [declarations[0]], signatures: [] });
  assert.equal(noDeclarationForCurrent.signed, false);
});

test('failing findings start at the first FAIL of the unbroken run, and a rule that passes now has none', () => {
  const results = [
    { ruleId: 'R1', outcome: 'PASS', evaluatedAt: '2026-01-01T10:00:00Z' },
    { ruleId: 'R1', outcome: 'FAIL', evaluatedAt: '2026-02-01T10:00:00Z' },
    { ruleId: 'R1', outcome: 'FAIL', evaluatedAt: '2026-03-01T10:00:00Z' },
    { ruleId: 'R2', outcome: 'FAIL', evaluatedAt: '2026-01-05T10:00:00Z' },
    { ruleId: 'R2', outcome: 'PASS', evaluatedAt: '2026-02-05T10:00:00Z' },
    { ruleId: 'RX', outcome: 'FAIL', evaluatedAt: '2026-03-02T10:00:00Z' },
  ];
  assert.deepEqual(computeFailingFindings({ results, excludeRuleIds: ['RX'] }), [{ ruleId: 'R1', failingSince: '2026-02-01', lastPassBefore: '2026-01-01' }]);
  assert.deepEqual(computeFailingFindings({ results: results.filter((row) => row.ruleId === 'R2') }), []);
  assert.equal(computeFailingFindings({ results: [] }), null);
});

test('Article 15(8): only a failing rule based on Articles 5 to 12 is a finding', () => {
  const articles = { from: 5, to: 12 };
  const fail = (ruleId, legalArticle) => ({ ruleId, legalArticle, outcome: 'FAIL', evaluatedAt: '2026-09-01T00:00:00Z' });
  const ids = (results) => computeFailingFindings({ results, articles })?.map((finding) => finding.ruleId) ?? null;
  assert.deepEqual(ids([fail('A5', 'Article 5'), fail('A12', 'Article 12(9)'), fail('A4', 'Article 4'), fail('A13', 'Article 13'), fail('A18', 'Article 18'), fail('NONE', null)]), ['A12', 'A5']);
  // Results exist, but none of them can tell whether Articles 5 to 12 are met: not established, not zero.
  assert.equal(ids([fail('A18', 'Article 18'), fail('NONE', null)]), null);
  // Control: without the range the same Article 18 failure is a finding, so the filter is what removes it.
  assert.equal(computeFailingFindings({ results: [fail('A18', 'Article 18')] }).length, 1);
});

const measure = (over = {}) => ({ id: 'm1', measureTakenOn: '2026-02-10', ...over });
const notification = (over = {}) => ({ measureId: 'm1', authorityMemberState: 'PL', informedOfNonCompliance: true, informedOfMeasures: true, ...over });

test('Article 15(8): a measure taken on or after the finding began is recorded; one before it is not', () => {
  const findings = [{ ruleId: 'R1', failingSince: '2026-02-01' }];
  assert.equal(computeCorrectiveMeasures({ measures: [measure()], findings }).recorded, true);
  assert.equal(computeCorrectiveMeasures({ measures: [measure({ measureTakenOn: '2026-02-01' })], findings }).recorded, true);
  assert.equal(computeCorrectiveMeasures({ measures: [measure({ measureTakenOn: '2026-01-31' })], findings }).recorded, false);
  assert.equal(computeCorrectiveMeasures({ measures: [], findings }).recorded, null, 'an absent record is not a finding');
});

test('Article 7(5)(b) (B6): a plastic part below 5 % of the unit weight is left out of the recycled share', () => {
  // 50 g HDPE bottle at 35 % recycled, 2 g PP label at 0 %: the label is 3.8 % of 52 g.
  const lines = [
    { componentId: 'BOTTLE', quantityKind: 'mass', quantityBase: 50, isPlastic: true, recycledContentPct: 35 },
    { componentId: 'LABEL', quantityKind: 'mass', quantityBase: 2, isPlastic: true, recycledContentPct: 0 },
  ];
  const result = computeRecycledShare({ lines });
  assert.equal(result.recycledSharePlasticExcludingMinorParts, 35);
  assert.equal(Math.round(result.recycledSharePlastic * 100) / 100, 33.65, 'the whole-plastic figure is unchanged for the other inputs');
  // Control: a 3 g label is 5.66 % and counts.
  const heavier = computeRecycledShare({ lines: [lines[0], { ...lines[1], quantityBase: 3 }] });
  assert.ok(heavier.recycledSharePlasticExcludingMinorParts < 35);
  // Paper in the unit counts in the weight against which 5 % is measured.
  const withPaper = computeRecycledShare({ lines: [...lines, { componentId: 'BOX', quantityKind: 'mass', quantityBase: 100, isPlastic: false }] });
  assert.equal(withPaper.recycledSharePlasticExcludingMinorParts, 35);
});

test('Article 15(8) (B4): the measure is compared with the date of non-conformity of its own entry; an old measure does not close a later finding', () => {
  // Identified 1 December, measure 2 December, the product first evaluated a FAIL on 10 December: acted at once.
  const first = [{ ruleId: 'R1', failingSince: '2026-12-10', lastPassBefore: null }];
  const early = measure({ nonconformityIdentifiedOn: '2026-12-01', measureTakenOn: '2026-12-02' });
  assert.equal(computeCorrectiveMeasures({ measures: [early], findings: first }).recorded, true);
  // Control: without the entry's own date the measure still precedes the finding and is not accepted.
  assert.equal(computeCorrectiveMeasures({ measures: [{ ...early, nonconformityIdentifiedOn: undefined }], findings: first }).recorded, false);
  // An identification AFTER the finding began, with a measure before it, is impossible by the schema and is not accepted.
  assert.equal(computeCorrectiveMeasures({ measures: [{ ...early, nonconformityIdentifiedOn: '2026-12-11' }], findings: first }).recorded, false);
  // The rule passed on 1 February, failed again on 1 June: the January measure belongs to the earlier episode.
  const later = [{ ruleId: 'R1', failingSince: '2026-06-01', lastPassBefore: '2026-02-01' }];
  const old = measure({ nonconformityIdentifiedOn: '2026-01-01', measureTakenOn: '2026-01-05' });
  assert.equal(computeCorrectiveMeasures({ measures: [old], findings: later }).recorded, false);
  assert.equal(computeCorrectiveMeasures({ measures: [old, measure({ id: 'm2', nonconformityIdentifiedOn: '2026-05-30', measureTakenOn: '2026-06-02' })], findings: later }).recorded, true);
});

test('Article 15(8): no assessment, nothing failing, or an undated measure is null, never false', () => {
  assert.equal(computeCorrectiveMeasures({ measures: [measure()], findings: null }).recorded, null);
  assert.equal(computeCorrectiveMeasures({ measures: [measure()], findings: [] }).recorded, null);
  assert.equal(computeCorrectiveMeasures({ measures: [measure({ measureTakenOn: null })], findings: [{ ruleId: 'R1', failingSince: '2026-02-01' }] }).recorded, null);
});

test('Article 15(8): the count is a real 0 with no measure, and a corrected measure counts once', () => {
  assert.equal(computeCorrectiveMeasures({}).count, 0);
  assert.equal(computeCorrectiveMeasures({ measures: [measure({ id: 'm1' }), measure({ id: 'm2', supersedesId: 'm1' })] }).count, 1);
});

test('Article 15(8): every measure needs a notification naming both facts for every market', () => {
  const base = { measures: [measure()], markets: ['PL'] };
  assert.equal(computeCorrectiveMeasures({ ...base, notifications: [notification()] }).informed, true);
  assert.equal(computeCorrectiveMeasures({ ...base, notifications: [] }).informed, null);
  assert.equal(computeCorrectiveMeasures({ ...base, notifications: [notification({ authorityMemberState: 'DE' })] }).informed, null);
  assert.equal(computeCorrectiveMeasures({ ...base, notifications: [notification({ informedOfMeasures: false })] }).informed, false);
  assert.equal(computeCorrectiveMeasures({ ...base, markets: ['PL', 'DE'], notifications: [notification()] }).informed, null);
  assert.equal(computeCorrectiveMeasures({ ...base, markets: ['PL', 'DE'], notifications: [notification({ informedOfMeasures: false })] }).informed, false, 'a stated deficiency outweighs an absent one');
});

test('Article 15(8): no measure, or a market that is not an ISO code, leaves the notification null', () => {
  assert.equal(computeCorrectiveMeasures({ measures: [], markets: ['PL'] }).informed, null);
  assert.equal(computeCorrectiveMeasures({ measures: [measure()], markets: null, notifications: [notification()] }).informed, null);
  assert.equal(computeCorrectiveMeasures({ measures: [measure()], markets: ['Poland'], notifications: [notification()] }).informed, null);
});

const request = (over = {}) => ({ id: 'r1', receivedOn: '2026-06-01', responseDueOn: '2026-06-11', ...over });
const response = (over = {}) => ({ requestId: 'r1', respondedOn: '2026-06-10', completeness: 'complete', ...over });

test('Article 15(10): a response on the due date is in time, a late one or an open one past due is not', () => {
  const at = new Date('2026-07-01T00:00:00Z');
  assert.equal(computeAuthorityRequests({ requests: [request()], responses: [response({ respondedOn: '2026-06-11' })], at }).inTime, true);
  assert.equal(computeAuthorityRequests({ requests: [request()], responses: [response({ respondedOn: '2026-06-12' })], at }).inTime, false);
  assert.equal(computeAuthorityRequests({ requests: [request()], responses: [], at }).inTime, false);
});

test('Article 15(10): a request still open and not yet due does not make the answer false', () => {
  const at = new Date('2026-06-05T00:00:00Z');
  assert.equal(computeAuthorityRequests({ requests: [request()], responses: [], at }).inTime, true);
  // The due day itself is still in time.
  assert.equal(computeAuthorityRequests({ requests: [request()], responses: [], at: new Date('2026-06-11T12:00:00Z') }).inTime, true);
  assert.equal(computeAuthorityRequests({ requests: [request()], responses: [], at: new Date('2026-06-12T00:00:00Z') }).inTime, false);
});

test('Article 15(10): no request is null with a count of 0; no response leaves completeness null', () => {
  const none = computeAuthorityRequests({});
  assert.deepEqual([none.count, none.inTime, none.complete], [0, null, null]);
  const open = computeAuthorityRequests({ requests: [request()], at: new Date('2026-06-05T00:00:00Z') });
  assert.deepEqual([open.count, open.complete], [1, null]);
});

test('Article 15(10): one partial response makes completeness false', () => {
  assert.equal(computeAuthorityRequests({ requests: [request()], responses: [response()], at: new Date('2026-07-01') }).complete, true);
  assert.equal(computeAuthorityRequests({ requests: [request()], responses: [response({ completeness: 'partial' })], at: new Date('2026-07-01') }).complete, false);
});

const art16 = (over = {}) => ({ supplierId: 'S1', type: 'SUPPLIER_ART16_INFORMATION', status: 'accepted', scanStatus: 'clean', expiresAt: null, ...over });

const changeEntry = (over = {}) => ({ id: 'c1', changedAt: '2026-05-10', reassessmentRequired: true, reassessmentAssessmentId: 'a1', ...over });
const reassessmentRun = (over = {}) => ({ id: 'a1', evaluatedAt: '2026-05-10T08:00:00Z', ...over });

test('Article 15(4): every required re-assessment linked to a run dated on or after the change is true', () => {
  const result = computeChangeReassessment({ changes: [changeEntry()], assessments: [reassessmentRun()] });
  assert.deepEqual(result, { count: 1, linked: true });
  assert.equal(computeChangeReassessment({ changes: [changeEntry()], assessments: [reassessmentRun({ evaluatedAt: '2026-06-01T00:00:00Z' })] }).linked, true);
});

test('Article 15(4): NEGATIVE CONTROL - no link, or a run dated before the change, is false, and one bad entry outweighs good ones', () => {
  assert.equal(computeChangeReassessment({ changes: [changeEntry({ reassessmentAssessmentId: null })], assessments: [] }).linked, null, 'E4: no link yet is UNKNOWN, not a failure');
  assert.equal(computeChangeReassessment({ changes: [changeEntry()], assessments: [reassessmentRun({ evaluatedAt: '2026-05-09T23:59:59Z' })] }).linked, false);
  const mixed = computeChangeReassessment({
    changes: [changeEntry(), changeEntry({ id: 'c2', reassessmentAssessmentId: null })], assessments: [reassessmentRun()],
  });
  assert.deepEqual(mixed, { count: 2, linked: null }, 'one linked in time and one still to come');
  const bad = computeChangeReassessment({
    changes: [changeEntry({ reassessmentAssessmentId: 'old' }), changeEntry({ id: 'c2', reassessmentAssessmentId: null })], assessments: [reassessmentRun({ id: 'old', evaluatedAt: '2026-05-09T23:59:59Z' })],
  });
  assert.deepEqual(bad, { count: 2, linked: false }, 'one recorded failure outweighs one still to come');
});

test('Article 15(4): an empty log is a count of 0 and no answer; entries needing no re-assessment do not count; a corrected entry counts once', () => {
  assert.deepEqual(computeChangeReassessment({}), { count: 0, linked: null });
  assert.deepEqual(computeChangeReassessment({ changes: [changeEntry({ reassessmentRequired: false, reassessmentAssessmentId: null })] }), { count: 0, linked: null });
  const corrected = computeChangeReassessment({
    changes: [changeEntry({ id: 'c1', reassessmentAssessmentId: null }), changeEntry({ id: 'c2', supersedesId: 'c1' })], assessments: [reassessmentRun()],
  });
  assert.deepEqual(corrected, { count: 1, linked: true });
});

test('Article 15(4): a linked run whose date is unknown, or a change without a date, is null, never false', () => {
  assert.equal(computeChangeReassessment({ changes: [changeEntry()], assessments: [] }).linked, null);
  assert.equal(computeChangeReassessment({ changes: [changeEntry()], assessments: [reassessmentRun({ evaluatedAt: null })] }).linked, null);
  assert.equal(computeChangeReassessment({ changes: [changeEntry({ changedAt: null })], assessments: [reassessmentRun()] }).linked, null);
  // A definite false still wins over an unknown.
  assert.equal(computeChangeReassessment({ changes: [changeEntry(), changeEntry({ id: 'c2', reassessmentAssessmentId: null })], assessments: [] }).linked, null);
});

test('Article 16(1): every supplier needs accepted, clean, unexpired evidence of the Article 16 type', () => {
  const at = new Date('2026-07-01T00:00:00Z');
  assert.equal(computeSupplierInformation({ componentSupplierIds: ['S1', 'S2', 'S1'], evidence: [art16(), art16({ supplierId: 'S2', expiresAt: '2027-01-01T00:00:00Z' })], at }), true);
  assert.equal(computeSupplierInformation({ componentSupplierIds: ['S1', 'S2'], evidence: [art16()], at }), null);
  assert.equal(computeSupplierInformation({ componentSupplierIds: ['S1', 'S2'], evidence: [art16({ status: 'rejected' })], at }), false);
  assert.equal(computeSupplierInformation({ componentSupplierIds: ['S1'], evidence: [art16({ expiresAt: '2026-06-30T00:00:00Z' })], at }), false);
  assert.equal(computeSupplierInformation({ componentSupplierIds: ['S1'], evidence: [art16({ status: 'pending' })], at }), null);
  assert.equal(computeSupplierInformation({ componentSupplierIds: ['S1'], evidence: [art16({ type: 'OTHER' })], at }), null);
  assert.equal(computeSupplierInformation({ componentSupplierIds: ['S1'], evidence: [art16({ scanStatus: 'infected' })], at }), false);
});

test('Article 16(1): no components, or a component without a supplier, is null', () => {
  assert.equal(computeSupplierInformation({ componentSupplierIds: [], evidence: [art16()] }), null);
  assert.equal(computeSupplierInformation({ componentSupplierIds: ['S1', null], evidence: [art16()] }), null);
});

const roleLinks = (...roles) => roles.map(([role, operatorId]) => ({ role, operatorId }));
const mandate = (over = {}) => ({
  representedOperatorId: 'M', representativeOperatorId: 'AR', writtenMandateReference: 'M-1', validFrom: '2026-01-01', validTo: null,
  scope: 'Keep the declaration and the technical documentation at the disposal of the authorities.', ...over,
});

test('Article 17: designation is true with a representative role, false without one, null with no roles recorded', () => {
  assert.equal(computeAuthorisedRepresentative({ operators: roleLinks(['manufacturer', 'M'], ['authorised_representative', 'AR']) }).designated, true);
  assert.equal(computeAuthorisedRepresentative({ operators: roleLinks(['manufacturer', 'M']) }).designated, false);
  assert.deepEqual(computeAuthorisedRepresentative({}), { designated: null, mandateCurrent: null, scopeLawful: null });
});

test('Article 17(1) and (2): a mandate in force with a written reference is current; an expired or unreferenced one is false', () => {
  const operators = roleLinks(['authorised_representative', 'AR'], ['manufacturer', 'M']);
  const at = new Date('2026-07-01T00:00:00Z');
  assert.equal(computeAuthorisedRepresentative({ operators, mandates: [mandate()], at }).mandateCurrent, true);
  assert.equal(computeAuthorisedRepresentative({ operators, mandates: [mandate({ validTo: '2026-06-30' })], at }).mandateCurrent, false);
  assert.equal(computeAuthorisedRepresentative({ operators, mandates: [mandate({ validFrom: '2026-08-01' })], at }).mandateCurrent, false);
  assert.equal(computeAuthorisedRepresentative({ operators, mandates: [mandate({ writtenMandateReference: ' ' })], at }).mandateCurrent, false);
});

test('Article 17: a representative with no mandate record, or none designated, gives null for mandate and scope', () => {
  const noMandate = computeAuthorisedRepresentative({ operators: roleLinks(['authorised_representative', 'AR'], ['manufacturer', 'M']), mandates: [mandate({ representativeOperatorId: 'OTHER' })] });
  assert.deepEqual(noMandate, { designated: true, mandateCurrent: null, scopeLawful: null });
  const none = computeAuthorisedRepresentative({ operators: roleLinks(['manufacturer', 'M']), mandates: [mandate()] });
  assert.deepEqual([none.mandateCurrent, none.scopeLawful], [null, null]);
});

test('Article 17(2): the recorded statement decides, and the words of the scope never do', () => {
  const at = new Date('2026-07-01');
  const operators = roleLinks(['authorised_representative', 'AR'], ['manufacturer', 'M']);
  const lawful = (over) => computeAuthorisedRepresentative({ operators, mandates: [mandate(over)], at }).scopeLawful;
  // Both texts misled the search this statement replaced, one in each direction.
  for (const scope of ['Writes the technical documentation and keeps it.', 'Keeps the technical documentation drawn up by the manufacturer.', 'Przechowuje dokumentację.']) {
    assert.equal(lawful({ scope, excludesReservedTasks: true }), true, scope);
    assert.equal(lawful({ scope, excludesReservedTasks: false }), false, scope);
    assert.equal(lawful({ scope, excludesReservedTasks: null }), null, scope);
    assert.equal(lawful({ scope, excludesReservedTasks: undefined }), null, scope);
  }
});

test('Article 17(2): a statement that the scope contradicts is for a person, and a negated reference is no contradiction', () => {
  for (const scope of ['Obejmuje obowiązki z art. 15 ust. 1', 'Article 15(1)', 'Article 15, paragraph 1', 'Performs Article 15(1) without delay', 'Pflichten nach Art. 15 Abs. 1']) assert.equal(mandateScopeLawful({ scope, excludesReservedTasks: true }), null, scope);
  for (const scope of ['Nie obejmuje art. 15 ust. 1.', 'All tasks except Article 15(1).', 'Article 15(10) and 17(2)']) assert.equal(mandateScopeLawful({ scope, excludesReservedTasks: true }), true, scope);
});

test('Article 17(2): a later mandate between the same parties replaces the earlier statement; another manufacturer keeps its own', () => {
  const at = new Date('2026-07-01');
  const operators = roleLinks(['authorised_representative', 'AR'], ['manufacturer', 'M']);
  const judge = (...mandates) => computeAuthorisedRepresentative({ operators, mandates, at }).scopeLawful;
  const old = mandate({ validFrom: '2026-01-01', excludesReservedTasks: null });
  assert.equal(judge(old, mandate({ validFrom: '2026-02-01', excludesReservedTasks: true })), true);
  // A mandate from a manufacturer that is not linked to this packaging says nothing about it, in either direction.
  const good = mandate({ excludesReservedTasks: true });
  assert.equal(judge(good, mandate({ representedOperatorId: 'M2', excludesReservedTasks: false })), true);
  assert.equal(judge(old, mandate({ representedOperatorId: 'M2', excludesReservedTasks: true })), null);
  const expired = mandate({ validTo: '2026-03-01' });
  assert.equal(computeAuthorisedRepresentative({ operators, mandates: [expired, mandate({ representedOperatorId: 'M2' })], at }).mandateCurrent, false);
  assert.equal(computeAuthorisedRepresentative({ operators: roleLinks(['authorised_representative', 'AR']), mandates: [good], at }).mandateCurrent, null);
});

test('Article 15(10): an open request is UNKNOWN until it is due, a finding after; a complete answer closes earlier partial ones', () => {
  const partial = response({ completeness: 'partial', respondedOn: '2026-06-05' });
  const judge = (responses, at) => { const { inTime, complete } = computeAuthorityRequests({ requests: [request()], responses, at: new Date(at) }); return [inTime, complete]; };
  assert.deepEqual(judge([], '2026-06-12T12:00:00Z'), [false, false]);
  assert.deepEqual(judge([], '2026-06-11T12:00:00Z'), [true, null]);
  assert.deepEqual(judge([partial], '2026-06-07T12:00:00Z'), [true, null], 'a partial answer before the due date is not worse than none');
  assert.deepEqual(judge([partial], '2026-06-20T12:00:00Z'), [true, false]);
  assert.deepEqual(judge([partial, response()], '2026-06-20T12:00:00Z'), [true, true]);
  assert.deepEqual(judge([partial, response({ respondedOn: '2026-06-15' })], '2026-06-20T12:00:00Z'), [false, true]);
});

const importerVerifications = (over = {}) => IMPORTER_VERIFICATION_KINDS.map((kind) => ({
  operatorId: 'I', operatorRole: 'importer', verificationKind: kind, verifiedOn: '2026-02-01', outcome: 'confirmed', ...over,
}));
const importerLink = (over = {}) => ({
  role: 'importer', operatorId: 'I', legalName: 'Imp GmbH', registeredTradeName: 'Imp', addressLine: 'Str 1', city: 'Berlin', countryCode: 'DE', detailsLocation: 'on_packaging', ...over,
});

test('Article 18 and 19: designation follows the role links; no roles recorded is null', () => {
  const none = computeOperatorVerifications({});
  assert.deepEqual(Object.values(none), [null, null, null, null, null]);
  const some = computeOperatorVerifications({ operators: roleLinks(['manufacturer', 'M']) });
  assert.deepEqual([some.importerDesignated, some.distributorDesignated], [false, false]);
  assert.deepEqual([some.importerVerificationsRecorded, some.importerDetailsComplete, some.distributorVerificationsRecorded], [null, null, null]);
});

test('Article 18(2): four confirmed verifications made in time give true; an unconfirmed or late one gives false, a missing one null', () => {
  const operators = [importerLink()];
  const placedOnMarketOn = '2026-03-01';
  assert.equal(computeOperatorVerifications({ operators, verifications: importerVerifications(), placedOnMarketOn }).importerVerificationsRecorded, true);
  assert.equal(computeOperatorVerifications({ operators, verifications: importerVerifications().slice(0, 3), placedOnMarketOn }).importerVerificationsRecorded, null);
  // A second, uncorrected entry about one item: the latest statement decides, and a tie goes to the finding.
  const outcome = (extra) => computeOperatorVerifications({ operators, verifications: [...importerVerifications(), { ...importerVerifications()[1], ...extra }], placedOnMarketOn }).importerVerificationsRecorded;
  assert.equal(outcome({ outcome: 'not_confirmed', verifiedOn: '2026-02-10' }), false);
  assert.equal(outcome({ outcome: 'not_confirmed', verifiedOn: '2026-02-01' }), false);
  assert.equal(outcome({ outcome: 'not_confirmed', verifiedOn: '2026-01-10' }), true, 'put right and verified again');
  // Not confirmed on the day of the placing; the confirmation that came after it repairs nothing.
  const [first] = importerVerifications();
  const stood = [{ ...first, verifiedOn: '2026-02-20', outcome: 'not_confirmed' }, { ...first, verifiedOn: '2026-04-01' }];
  assert.equal(computeOperatorVerifications({ operators, verifications: [...importerVerifications(), ...stood], placedOnMarketOn }).importerVerificationsRecorded, false);
  const unconfirmed = importerVerifications(); unconfirmed[1].outcome = 'not_confirmed';
  assert.equal(computeOperatorVerifications({ operators, verifications: unconfirmed, placedOnMarketOn }).importerVerificationsRecorded, false);
  assert.equal(computeOperatorVerifications({ operators, verifications: importerVerifications({ verifiedOn: '2026-04-01' }), placedOnMarketOn }).importerVerificationsRecorded, false);
});

test('Article 18(2): an importer with no verification record is null, not false', () => {
  assert.equal(computeOperatorVerifications({ operators: [importerLink()], verifications: [] }).importerVerificationsRecorded, null);
  // A distributor's rows are not the importer's.
  const distributorRows = DISTRIBUTOR_VERIFICATION_KINDS.map((kind) => ({ operatorId: 'D', operatorRole: 'distributor', verificationKind: kind, verifiedOn: '2026-02-01', outcome: 'confirmed' }));
  assert.equal(computeOperatorVerifications({ operators: [importerLink()], verifications: distributorRows }).importerVerificationsRecorded, null);
});

test('Article 18(3): name, trade name or trademark, address and medium give true; missing parts give null (B5: not recorded is not a failure); no medium gives null', () => {
  const details = (over) => computeOperatorVerifications({ operators: [importerLink(over)] }).importerDetailsComplete;
  assert.equal(details({}), true);
  assert.equal(details({ registeredTradeName: null, trademark: 'IMP(R)' }), true);
  assert.equal(details({ registeredTradeName: null }), null);
  assert.equal(details({ addressLine: null }), null);
  assert.equal(details({ legalName: null }), null);
  assert.equal(details({ detailsLocation: null }), null);
  assert.equal(details({ legalName: null, registeredTradeName: null, addressLine: null, city: null, countryCode: null, detailsLocation: null }), null);
  // Links are append-only: a second link of the same importer adds the missing statement. Another importer's does not.
  const two = (operatorId) => computeOperatorVerifications({ operators: [importerLink({ detailsLocation: null }), importerLink({ operatorId })] }).importerDetailsComplete;
  assert.equal(two(importerLink().operatorId), true);
  assert.equal(two('ANOTHER'), null);
  // 'in_code' is a medium of Article 15(6), not of Article 18(3).
  assert.equal(details({ detailsLocation: 'in_code' }), null);
});

test('Article 19(2): three confirmed distributor verifications give true; a missing one or none gives null', () => {
  const rows = (over = {}) => DISTRIBUTOR_VERIFICATION_KINDS.map((kind) => ({ operatorId: 'D', operatorRole: 'distributor', verificationKind: kind, verifiedOn: '2026-02-01', outcome: 'confirmed', ...over }));
  const operators = [{ role: 'distributor', operatorId: 'D' }];
  assert.equal(computeOperatorVerifications({ operators, verifications: rows() }).distributorVerificationsRecorded, true);
  assert.equal(computeOperatorVerifications({ operators, verifications: rows().slice(1) }).distributorVerificationsRecorded, null);
  assert.equal(computeOperatorVerifications({ operators, verifications: [] }).distributorVerificationsRecorded, null);
  assert.equal(computeOperatorVerifications({ operators, verifications: rows() }).distributorDesignated, true);
  assert.equal(computeOperatorVerifications({ operators, verifications: rows({ verifiedOn: '2026-05-01' }), placedOnMarketOn: '2026-03-01' }).distributorVerificationsRecorded, true, 'made after the placing on the market and before making available');
  assert.equal(computeOperatorVerifications({ operators, verifications: rows({ outcome: 'not_confirmed' }) }).distributorVerificationsRecorded, false);
});

const reseller = (over = {}) => ({ role: 'importer', operatorId: 'I', designationBasis: 'own_name_or_trademark', isMicroEnterprise: false, countryCode: 'DE', ...over });

test('Article 21: placing under its own name or modifying makes the trigger true; only an explicit none makes it false', () => {
  const manufacturer = { role: 'manufacturer', operatorId: 'M' };
  assert.equal(computeDeemedManufacturer({ operators: [manufacturer, reseller()] }).trigger, true);
  assert.equal(computeDeemedManufacturer({ operators: [manufacturer, reseller({ designationBasis: 'modification' })] }).trigger, true);
  assert.equal(computeDeemedManufacturer({ operators: [manufacturer, reseller({ designationBasis: 'none' })] }).trigger, false);
});

test('Article 21: no roles, or no basis recorded for the importer or distributor, is null, not false', () => {
  assert.equal(computeDeemedManufacturer({}).trigger, null);
  assert.equal(computeDeemedManufacturer({ operators: [{ role: 'importer', operatorId: 'I' }] }).trigger, null);
  assert.equal(computeDeemedManufacturer({ operators: [reseller({ designationBasis: null })] }).assigned, null);
});

test('Article 21: the deemed manufacturer holds the manufacturer role itself, else the obligations are not assigned', () => {
  assert.equal(computeDeemedManufacturer({ operators: [{ role: 'manufacturer', operatorId: 'I' }, reseller()] }).assigned, true);
  assert.equal(computeDeemedManufacturer({ operators: [{ role: 'manufacturer', operatorId: 'M' }, reseller()] }).assigned, false);
});

test('Article 21 second subparagraph: a micro-enterprise reseller with a supplier in the Union passes the role to the supplier', () => {
  const chain = [{ fromOperatorId: 'S', toOperatorId: 'I', transferredOn: '2026-01-01', fromCountryCode: 'PL' }];
  const micro = (manufacturerId) => computeDeemedManufacturer({ operators: [{ role: 'manufacturer', operatorId: manufacturerId }, reseller({ isMicroEnterprise: true })], chain }).assigned;
  assert.equal(micro('S'), true);
  assert.equal(micro('I'), false);
  // A supplier outside the Union: the subrule does not apply and the reseller itself carries the role.
  const outside = [{ fromOperatorId: 'S', toOperatorId: 'I', transferredOn: '2026-01-01', fromCountryCode: 'CN' }];
  assert.equal(computeDeemedManufacturer({ operators: [{ role: 'manufacturer', operatorId: 'I' }, reseller({ isMicroEnterprise: true })], chain: outside }).assigned, true);
});

test('Article 21: unknown micro-enterprise status is null where the two readings disagree, and decided where they agree', () => {
  const chain = [{ fromOperatorId: 'S', toOperatorId: 'I', transferredOn: '2026-01-01', fromCountryCode: 'PL' }];
  const unknown = reseller({ isMicroEnterprise: null });
  assert.equal(computeDeemedManufacturer({ operators: [{ role: 'manufacturer', operatorId: 'I' }, unknown], chain }).assigned, null);
  const outside = [{ fromOperatorId: 'S', toOperatorId: 'I', transferredOn: '2026-01-01', fromCountryCode: 'CN' }];
  assert.equal(computeDeemedManufacturer({ operators: [{ role: 'manufacturer', operatorId: 'I' }, unknown], chain: outside }).assigned, true);
  assert.equal(computeDeemedManufacturer({ operators: [{ role: 'manufacturer', operatorId: 'M' }, unknown], chain: outside }).assigned, false);
});

test('the derived inputs never turn a missing record into 0 or false', () => {
  const nothing = [
    computeDocumentationRetention({}).observed,
    computeTechnicalDocumentationCompleteness({}).complete,
    computeTechnicalDocumentationCompleteness({}).signed,
    computeCorrectiveMeasures({}).recorded,
    computeCorrectiveMeasures({}).informed,
    computeAuthorityRequests({}).inTime,
    computeAuthorityRequests({}).complete,
    computeChangeReassessment({}).linked,
    computeSupplierInformation({}),
    ...Object.values(computeAuthorisedRepresentative({})),
    ...Object.values(computeOperatorVerifications({})),
    ...Object.values(computeDeemedManufacturer({})).filter((value) => value !== 0),
  ];
  assert.ok(nothing.every((value) => value === null), JSON.stringify(nothing));
});

// ---------------------------------------------------------------------------------------------------------
// Article 21 from the register (migration 057)
// ---------------------------------------------------------------------------------------------------------

const AT = '2027-06-01T00:00:00Z';
const resellerLink = { role: 'importer', operatorId: 'I', countryCode: 'DE' };
const manufacturerLink = (id = 'M', over = {}) => ({ role: 'manufacturer', operatorId: id, countryCode: 'PL', ...over });
const ownName = { id: 'f1', operatorId: 'I', triggerKind: 'own_name_or_trademark', occurredOn: '2027-01-01', modificationCouldAffectCompliance: null };
const microStatement = (over = {}) => ({ id: 's1', operatorId: 'I', isMicroEnterprise: false, validFrom: '2027-01-01', validTo: '2027-12-31', ...over });

test('Article 21 register: a recorded own-name fact triggers; the count is a real number', () => {
  const result = computeDeemedManufacturer({ operators: [manufacturerLink('I'), resellerLink], facts: [ownName], microStatements: [microStatement()], at: AT });
  assert.deepEqual(result, { trigger: true, assigned: true, factCount: 1 });
  assert.equal(computeDeemedManufacturer({ operators: [manufacturerLink('M'), resellerLink], facts: [ownName], microStatements: [microStatement()], at: AT }).assigned, false);
});

test('Article 21 register: a modification triggers only where the operator states it could affect compliance', () => {
  const fact = (couldAffect) => ({ id: 'f2', operatorId: 'I', triggerKind: 'modification_of_placed_packaging', occurredOn: '2027-01-01', modificationCouldAffectCompliance: couldAffect });
  const ops = [manufacturerLink('M'), resellerLink];
  assert.equal(computeDeemedManufacturer({ operators: ops, facts: [fact(true)], at: AT }).trigger, true);
  assert.equal(computeDeemedManufacturer({ operators: ops, facts: [fact(false)], at: AT }).trigger, false);
  assert.equal(computeDeemedManufacturer({ operators: ops, facts: [fact(null)], at: AT }).trigger, null);
});

test('Article 21 register: no importer or distributor and no fact is false; an importer with nothing stated is null; a future fact is not counted', () => {
  assert.equal(computeDeemedManufacturer({ operators: [manufacturerLink()], at: AT }).trigger, false);
  assert.equal(computeDeemedManufacturer({ operators: [manufacturerLink(), resellerLink], at: AT }).trigger, null);
  const future = { ...ownName, occurredOn: '2027-09-01' };
  const result = computeDeemedManufacturer({ operators: [manufacturerLink(), resellerLink], facts: [future], at: AT });
  assert.equal(result.trigger, null);
  assert.equal(result.factCount, 0);
  assert.equal(computeDeemedManufacturer({}).factCount, 0);
});

test('Article 21 register: a corrected fact is counted once', () => {
  const corrected = { ...ownName, id: 'f1b', supersedesId: 'f1' };
  assert.equal(computeDeemedManufacturer({ operators: [manufacturerLink('I'), resellerLink], facts: [ownName, corrected], at: AT }).factCount, 1);
});

test('Article 21 register: the micro-enterprise statement moves the obligation to the supplier in the Union', () => {
  const chain = [{ fromOperatorId: 'S', toOperatorId: 'I', transferredOn: '2027-02-01' }];
  const operators = (manufacturerId) => [manufacturerLink(manufacturerId), resellerLink, { role: 'supplier', operatorId: 'S', countryCode: 'PL' }];
  const micro = microStatement({ isMicroEnterprise: true });
  assert.equal(computeDeemedManufacturer({ operators: operators('S'), chain, facts: [ownName], microStatements: [micro], at: AT }).assigned, true);
  assert.equal(computeDeemedManufacturer({ operators: operators('I'), chain, facts: [ownName], microStatements: [micro], at: AT }).assigned, false);
  assert.equal(computeDeemedManufacturer({ operators: operators('I'), chain, facts: [ownName], microStatements: [microStatement()], at: AT }).assigned, true);
});

test('micro-enterprise status: the covering statement decides; a missing end date, a gap or a conflict is null', () => {
  const at = (statements) => resolveMicroEnterpriseStatus({ statements, operatorId: 'I', at: AT });
  assert.equal(at([microStatement({ isMicroEnterprise: true })]), true);
  assert.equal(at([microStatement({ isMicroEnterprise: false })]), false);
  assert.equal(at([microStatement({ validTo: null })]), null);
  assert.equal(at([microStatement({ validFrom: '2028-01-01', validTo: '2028-12-31' })]), null);
  assert.equal(at([microStatement({ id: 'a', isMicroEnterprise: true }), microStatement({ id: 'b', isMicroEnterprise: false })]), null);
  assert.equal(at([]), null);
  assert.equal(resolveMicroEnterpriseStatus({ statements: [microStatement()], operatorId: null, at: AT }), null);
});

// ---------------------------------------------------------------------------------------------------------
// Article 22
// ---------------------------------------------------------------------------------------------------------

const transfer = (over = {}) => ({ id: 't1', fromOperatorId: 'M', toOperatorId: 'I', transferredOn: '2027-02-01', reusability: 'single_use', retainUntil: '2032-02-01', ...over });

test('Article 22: no transfer is null; a transfer to every importer is recorded; a missing one is null (a gap, not a finding)', () => {
  assert.deepEqual(computeChainOfCustody({ transfers: [], operators: [resellerLink], at: AT }), { recorded: null, retentionObserved: null, retentionOfSupplierInformationObserved: null, transferCount: 0 });
  assert.equal(computeChainOfCustody({ transfers: [transfer()], operators: [resellerLink], reusable: false, at: AT }).recorded, true);
  assert.equal(computeChainOfCustody({ transfers: [transfer({ toOperatorId: 'X' })], operators: [resellerLink], reusable: false, at: AT }).recorded, null);
  assert.equal(computeChainOfCustody({ transfers: [transfer({ transferredOn: '2028-02-01' })], operators: [resellerLink], at: AT }).transferCount, 0);
});

test('Article 22: retention is observed at 5 / 10 years, false when the packaging is reusable but the period is 5, null when not stated', () => {
  const run = (row, reusable) => computeChainOfCustody({ transfers: [row], operators: [], reusable, at: AT }).retentionObserved;
  assert.equal(run(transfer(), false), true);
  assert.equal(run(transfer({ reusability: 'reusable', retainUntil: '2037-02-01' }), true), true);
  assert.equal(run(transfer(), true), false);
  assert.equal(run(transfer({ reusability: null, retainUntil: null }), false), null);
  assert.equal(run(transfer({ retainUntil: '2031-01-31' }), false), false);
  assert.equal(run(transfer(), null), true);
  // Article 22(2) names the information of paragraph 1(a) only: a transfer to someone who is not linked to the packaging is not judged, however short its period.
  const outside = computeChainOfCustody({ transfers: [transfer({ toOperatorId: 'OUTSIDE', retainUntil: '2027-03-01' })], operators: [resellerLink], reusable: false, at: AT });
  assert.equal(outside.retentionOfSupplierInformationObserved, null);
  assert.equal(outside.retentionObserved, false, 'the released input still judges every transfer');
  assert.equal(computeChainOfCustody({ transfers: [transfer({ retainUntil: '2027-03-01' })], operators: [resellerLink], reusable: false, at: AT }).retentionOfSupplierInformationObserved, false);
});

// ---------------------------------------------------------------------------------------------------------
// Article 5(1)
// ---------------------------------------------------------------------------------------------------------

const assessment = (over = {}) => ({ id: 'a1', seq: 1, assessedOn: '2027-03-01', outcome: 'none_identified', measuresDescription: null, evidenceId: 'e1', ...over });
const evidenceFile = (over = {}) => ({ id: 'e1', type: 'SUBSTANCES_OF_CONCERN_ASSESSMENT', status: 'accepted', scanStatus: 'clean', expiresAt: null, ...over });

test('Article 15(6) (B3): no stated place is UNKNOWN, a document accompanying the product is a place, an incomplete address is false', () => {
  const link = { legalName: 'M', addressLine: 'x', city: 'c', countryCode: 'DE', detailsLocation: null, singlePointOfContact: true };
  const run = (over) => computeManufacturerDetails({ links: [{ ...link, ...over }] }).complete;
  assert.equal(run({}), null);
  assert.equal(run({ detailsLocation: 'accompanying_document' }), true);
  assert.equal(run({ detailsLocation: 'on_packaging' }), true);
  assert.equal(run({ addressLine: null }), false);
  assert.equal(run({ detailsLocation: 'on_the_moon' }), false);
});

test('Article 5(1): no assessment is null; an accepted file is true; a rejected, missing or wrong-typed file is false; a pending one is null', () => {
  const run = (over) => computeSubstancesAssessment({ assessments: over.assessments ?? [assessment()], items: over.items ?? [], evidence: over.evidence ?? [evidenceFile()], at: AT });
  assert.equal(run({ assessments: [] }), null);
  assert.equal(run({}), true);
  assert.equal(run({ evidence: [evidenceFile({ status: 'rejected' })] }), false);
  assert.equal(run({ evidence: [] }), false);
  assert.equal(run({ evidence: [evidenceFile({ type: 'OTHER' })] }), false);
  assert.equal(run({ assessments: [assessment({ evidenceId: null })] }), null);
  assert.equal(run({ evidence: [evidenceFile({ status: 'pending' })] }), null);
  assert.equal(run({ evidence: [evidenceFile({ expiresAt: '2027-01-01T00:00:00Z' })] }), false);
  assert.equal(run({ assessments: [assessment({ assessedOn: '2027-09-01' })] }), null);
});

test('Article 5(1): "substances identified" needs named substances and a measure', () => {
  const identified = assessment({ outcome: 'substances_identified', measuresDescription: 'replaced' });
  const run = (assessments, items) => computeSubstancesAssessment({ assessments, items, evidence: [evidenceFile()], at: AT });
  assert.equal(run([identified], [{ id: 'i1', assessmentId: 'a1' }]), true);
  assert.equal(run([identified], []), false);
  assert.equal(run([{ ...identified, measuresDescription: null }], [{ id: 'i1', assessmentId: 'a1' }]), false);
});

// ---------------------------------------------------------------------------------------------------------
// Article 11(1)
// ---------------------------------------------------------------------------------------------------------

const allConditions = (met = true) => REUSE_CONDITION_KINDS.map((kind, index) => ({ id: `c${index}`, conditionKind: kind, conditionMet: met, statedOn: '2027-01-01' }));

test('Article 11(1): nine conditions recorded as met is true; an unmet one is false; a missing one or none is null', () => {
  assert.equal(REUSE_CONDITION_KINDS.length, 9);
  assert.equal(computeReuseConditions({ conditions: [], at: AT }).allMet, null);
  assert.equal(computeReuseConditions({ conditions: allConditions(), at: AT }).allMet, true);
  assert.equal(computeReuseConditions({ conditions: allConditions().slice(1), at: AT }).allMet, null);
  const unmet = allConditions();
  unmet[3] = { ...unmet[3], conditionMet: false };
  assert.equal(computeReuseConditions({ conditions: unmet, at: AT }).allMet, false);
});

// ---------------------------------------------------------------------------------------------------------
// Article 7(1)
// ---------------------------------------------------------------------------------------------------------

const plasticBomLine = (polymerCode, mass, over = {}) => ({ isPlastic: true, polymerCode, quantityKind: 'mass', quantityBase: mass, ...over });
const paperLine = (mass) => ({ isPlastic: false, polymerCode: null, quantityKind: 'mass', quantityBase: mass });

test('Article 7(1): the category follows bottle, contact sensitivity and PET; exclusions come from the bill of materials', () => {
  const category = (input) => computeRecycledContentCategory(input).category;
  const base = { totalMassG: 20, singleUseBeverageBottle: false, contactSensitivity: 'contact-sensitive' };
  assert.equal(category({ ...base, lines: [plasticBomLine('PET', 20)] }), 'contact_sensitive_pet');
  assert.equal(category({ ...base, lines: [plasticBomLine('PP', 20)] }), 'contact_sensitive_other_plastic');
  assert.equal(category({ ...base, contactSensitivity: 'non-sensitive', lines: [plasticBomLine('PP', 20)] }), 'other_plastic');
  assert.equal(category({ ...base, singleUseBeverageBottle: true, lines: [plasticBomLine('PET', 20)] }), 'single_use_plastic_beverage_bottle');
  assert.equal(category({ ...base, lines: [paperLine(20)] }), 'excluded_no_plastic_part');
  assert.equal(category({ ...base, totalMassG: 100, lines: [plasticBomLine('PP', 4), paperLine(96)] }), 'excluded_plastic_below_5_percent');
});

test('Article 7(1): what the data does not settle is null with a reason', () => {
  const run = (over) => computeRecycledContentCategory({ totalMassG: 20, singleUseBeverageBottle: false, contactSensitivity: 'contact-sensitive', lines: [plasticBomLine('PET', 20)], ...over });
  assert.equal(run({ lines: [] }).category, null);
  assert.equal(run({ singleUseBeverageBottle: null }).reason, 'single_use_beverage_bottle_not_stated');
  assert.equal(run({ contactSensitivity: 'maybe' }).reason, 'contact_sensitivity_not_established');
  assert.equal(run({ contactSensitivity: null }).category, null);
  assert.equal(run({ totalMassG: null }).reason, 'total_mass_not_established');
  assert.equal(run({ lines: [plasticBomLine('', 20)] }).reason, 'pet_major_component_not_established');
  assert.equal(run({ lines: [{ isPlastic: null, quantityKind: 'mass', quantityBase: 20 }] }).reason, 'plastic_status_not_stated');
  assert.equal(computePlasticPresence({ lines: [] }), null);
  assert.equal(computePlasticPresence({ lines: [paperLine(1)] }), false);
  assert.equal(computePlasticPresence({ lines: [paperLine(1), plasticBomLine('PP', 1)] }), true);
});

// ---------------------------------------------------------------------------------------------------------
// Article 25 / Annex V
// ---------------------------------------------------------------------------------------------------------

const row2 = (over = {}) => ({ id: 'c1', formatClass: 'annex_v_2_fresh_fruit_vegetables_unprocessed', unprocessedFreshFruitVegetables: true, prepackedContentMassG: 1000, ...over });
const exemption = (country, over = {}) => ({ id: `d-${country}`, countryCode: country, kind: 'annex_v_point_2_exemption', effect: 'placing_on_market_permitted', annexVRow: 2, inForceFrom: '2030-01-01', inForceTo: '2031-12-31', ...over });
const formats = (over) => computeProhibitedFormats({ classifications: [row2()], derogations: [], markets: ['DE', 'FR'], reusable: false, plasticPresent: true, microStatements: [], at: '2030-06-01T00:00:00Z', ...over });

test('Article 25: an undecided row of Annex V is not hidden by an exempted one', () => {
  const exempt = { id: 'x', countryCode: 'DE', annexVRow: 2, kind: 'annex_v_point_2_exemption', effect: 'placing_on_market_permitted', inForceFrom: '2029-01-01', inForceTo: '2031-01-01' };
  const row1 = (necessary) => ({ id: 'r1', formatClass: Object.keys(FORMAT_CLASS_ROWS).find((name) => FORMAT_CLASS_ROWS[name] === 1), groupedForConveniencePurchase: true, groupedNecessaryForHandling: necessary });
  const count = (necessary) => formats({ classifications: [row2(), row1(necessary)], derogations: [exempt], markets: ['DE'] }).unexemptedMarketCount;
  assert.equal(formats({ derogations: [exempt], markets: ['DE'] }).unexemptedMarketCount, 0, 'control: row 2 alone is exempted');
  assert.equal(count(null), null);
  assert.equal(count(false), 1);
  assert.equal(count(true), 0);
  assert.deepEqual(formats({ markets: ['CH', 'DE'] }).unexemptedMarkets, ['DE'], 'Annex V binds in the Member States');
});

test('Article 25: an unexempted restricted format names every uncovered State; a partial derogation never passes', () => {
  assert.deepEqual(formats({}), { restricted: true, unexemptedMarkets: ['DE', 'FR'], unexemptedMarketCount: 2, undeterminedMarkets: [] });
  const partial = formats({ derogations: [exemption('FR')] });
  assert.deepEqual(partial.unexemptedMarkets, ['DE']);
  assert.equal(partial.unexemptedMarketCount, 1);
  assert.equal(formats({ derogations: [exemption('FR'), exemption('DE')] }).unexemptedMarketCount, 0);
});

test('Article 25: a national restriction, a lapsed period or an open end is never a permission', () => {
  assert.equal(formats({ derogations: [exemption('DE', { kind: 'art_25_2_maintained_restriction', effect: 'national_restriction' }), exemption('FR')] }).unexemptedMarketCount, 1);
  assert.deepEqual(formats({ derogations: [exemption('DE', { inForceTo: '2030-03-01' }), exemption('FR')] }).unexemptedMarkets, ['DE']);
  const open = formats({ derogations: [exemption('DE', { inForceTo: null }), exemption('FR')] });
  assert.equal(open.unexemptedMarketCount, null);
  assert.deepEqual(open.undeterminedMarkets, ['DE']);
  assert.equal(formats({ derogations: [exemption('DE', { inForceTo: null })] }).unexemptedMarketCount, 1);
});

test('Article 25: the format decides; reusable, not listed, and unstated features are handled', () => {
  assert.equal(formats({ reusable: true }).restricted, false);
  assert.equal(formats({ reusable: null }).restricted, null);
  assert.equal(formats({ classifications: [{ id: 'c', formatClass: 'not_listed_in_annex_v' }] }).unexemptedMarketCount, 0);
  assert.equal(formats({ classifications: [] }).unexemptedMarketCount, null);
  assert.equal(formats({ classifications: [row2({ prepackedContentMassG: 1500 })] }).restricted, false);
  assert.equal(formats({ classifications: [row2({ prepackedContentMassG: null })] }).restricted, null);
  assert.equal(formats({ markets: [] }).unexemptedMarketCount, null);
  assert.equal(formats({ plasticPresent: false }).restricted, false);
});

test('Article 25(4): the micro-enterprise allowance needs the status and one infeasibility limb', () => {
  const row3 = { id: 'c3', formatClass: 'annex_v_3_horeca_filled_and_consumed_on_premises', filledAndConsumedOnPremises: true, horecaEstablishmentHasDrinkingWater: true };
  const allowance = (over = {}) => ({ id: 'd', countryCode: 'DE', kind: 'art_25_4_micro_enterprise_allowance', effect: 'placing_on_market_permitted', annexVRow: 3, inForceFrom: '2030-01-01', inForceTo: '2031-12-31', microEnterpriseOperatorId: 'I', technicallyInfeasibleToAvoid: true, technicallyInfeasibleToAccessReuseInfrastructure: null, ...over });
  const statement = [microStatement({ isMicroEnterprise: true, validFrom: '2030-01-01', validTo: '2030-12-31' })];
  const run = (derogation, statements) => formats({ classifications: [row3], derogations: [derogation], markets: ['DE'], microStatements: statements }).unexemptedMarketCount;
  assert.equal(run(allowance(), statement), 0);
  assert.equal(run(allowance({ technicallyInfeasibleToAvoid: false, technicallyInfeasibleToAccessReuseInfrastructure: false }), statement), 1);
  assert.equal(run(allowance(), []), null);
  assert.equal(run(allowance(), [microStatement({ isMicroEnterprise: false, validFrom: '2030-01-01', validTo: '2030-12-31' })]), 1);
  // E8: the allowance reaches point 3 of Annex V only; the same record on row 4 covers nothing.
  const row4 = { id: 'c4', formatClass: 'annex_v_4_horeca_individual_portions' };
  const onRow4 = formats({ classifications: [row4], derogations: [allowance({ annexVRow: 4 })], markets: ['DE'], microStatements: statement });
  const withoutAllowance = formats({ classifications: [row4], derogations: [], markets: ['DE'], microStatements: statement });
  assert.equal(onRow4.unexemptedMarketCount, withoutAllowance.unexemptedMarketCount, 'a row-4 allowance is no derogation');
});

test('Articles 18(6) and 19(5): the days since the non-conformity was identified are shown for a measure not yet taken, with no verdict', () => {
  const at = new Date('2030-06-11T12:00:00Z');
  const open = computeCorrectiveMeasures({ measures: [{ id: 'm', nonconformityIdentifiedOn: '2030-06-01' }, { id: 'n', nonconformityIdentifiedOn: '2030-06-05' }], at });
  assert.equal(open.daysSinceIdentified, 10, 'the oldest open one');
  assert.equal(open.taken, null, 'no verdict: a measure with no day is a gap');
  assert.equal(computeCorrectiveMeasures({ measures: [{ id: 'm', nonconformityIdentifiedOn: '2030-06-01', measureTakenOn: '2030-06-02' }], at }).daysSinceIdentified, null, 'a measure taken needs no count');
  assert.equal(computeCorrectiveMeasures({ measures: [{ id: 'm', nonconformityIdentifiedOn: '2030-06-01' }] }).daysSinceIdentified, null, 'no day given');
});

test('Article 15(10): the calendar count of the released input is unchanged; the next-working-day input holds what no calendar of holidays can settle', () => {
  const at = new Date('2026-07-01T00:00:00Z');
  const saturday = () => request({ responseDueOn: '2026-06-13' });
  const run2 = (requests, responses, when = at) => computeAuthorityRequests({ requests, responses, at: when });
  // Saturday due day, answered Monday: late by the calendar count (the released input says so), not known by the next-working-day input.
  const monday = run2([saturday()], [response({ respondedOn: '2026-06-15' })]);
  assert.equal(monday.inTime, false);
  assert.equal(monday.inTimeByNextWorkingDay, null);
  assert.equal(run2([request({ responseDueOn: '2026-06-14' })], [response({ respondedOn: '2026-06-15' })]).inTimeByNextWorkingDay, null, 'Sunday');
  // Friday due day (25 December 2026 is a holiday in many States) answered Monday: not known, the product holds no calendar of holidays.
  assert.equal(run2([request({ responseDueOn: '2026-12-25' })], [response({ respondedOn: '2026-12-28' })]).inTimeByNextWorkingDay, null);
  assert.equal(run2([request({ responseDueOn: '2026-12-25' })], [response({ respondedOn: '2026-12-28' })]).inTime, false);
  // A weekday due day answered the next day: the same, because that day may be a holiday.
  assert.equal(run2([request()], [response({ respondedOn: '2026-06-12' })]).inTimeByNextWorkingDay, null);
  // On time is true in both, and later than the next working day is a breach in both.
  assert.equal(run2([saturday()], [response({ respondedOn: '2026-06-13' })]).inTimeByNextWorkingDay, true);
  assert.equal(run2([saturday()], [response({ respondedOn: '2026-06-16' })]).inTimeByNextWorkingDay, false);
  assert.equal(run2([saturday()], [response({ respondedOn: '2026-06-16' })]).inTime, false);
  // Still open: Sunday after the Saturday is not known, Tuesday is a breach.
  assert.equal(run2([saturday()], [], new Date('2026-06-14T10:00:00Z')).inTimeByNextWorkingDay, null);
  assert.equal(run2([saturday()], [], new Date('2026-06-16T00:00:00Z')).inTimeByNextWorkingDay, false);
  // The completeness input follows the same two readings.
  assert.equal(run2([saturday()], [], new Date('2026-06-14T10:00:00Z')).complete, false);
  assert.equal(run2([saturday()], [], new Date('2026-06-14T10:00:00Z')).completeByNextWorkingDay, null);
  // A breach on another request outweighs the unknown one.
  const second = request({ id: 'r2', receivedOn: '2026-05-01', responseDueOn: '2026-05-11' });
  assert.equal(run2([saturday(), second], [response({ respondedOn: '2026-06-15' }), response({ requestId: 'r2', respondedOn: '2026-05-20' })]).inTimeByNextWorkingDay, false);
});
