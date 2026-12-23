import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MINIMISATION_CRITERIA, computeApparentVolumeFeature, computeMinimisation, computeMinimisationCompleteness, exceptionA, exceptionB, minimisationInputs,
} from '../src/minimisation.mjs';

const AFTER = new Date('2030-03-01T12:00:00.000Z');
const BEFORE = new Date('2026-12-22T12:00:00.000Z');
let counter = 0;
const assessment = (extra = {}) => ({
  id: 'a1', supersedesId: null, assessedOn: '2026-11-01', minimumWeightG: 18.5, minimumVolumeCm3: 420, calculationDescription: 'Mass of the thinnest tested wall times area.',
  batchVariationDescription: 'Wall thickness varies +-3 % between batches.', assessmentMethodDescription: 'Internal method; fictional standard.', evidenceId: 'e1',
  reusableArt11TakenIntoAccount: null, perceivedVolumeFeature: false, designOrTrademarkProtected: null, designOrTrademarkProtectedOn: null,
  requirementsWouldAlterDesignOrTrademark: null, geographicalIndicationOrQualityScheme: null, ...extra,
});
const criterion = (name, extra = {}) => ({
  id: `c${counter += 1}`, supersedesId: null, criterion: name, designRequirementDescription: 'Drop test needs this wall.', identificationMethodDescription: 'Drop test series.',
  reasonsDescription: 'Thinner walls crack.', reductionOpportunitiesInvestigated: true, reliesOnMaterialSubstitutionOnly: false, ...extra,
});
const allCriteria = () => MINIMISATION_CRITERIA.map((name) => criterion(name));

test('there are exactly the eight performance criteria of Annex IV Part A', () => {
  assert.equal(MINIMISATION_CRITERIA.length, 8);
  assert.equal(new Set(MINIMISATION_CRITERIA).size, 8);
});

test('PASS: a whole record (all eight criteria, calculation, variation, method, evidence) is complete', () => {
  const result = computeMinimisation({ assessment: assessment(), criteria: allCriteria(), at: AFTER });
  assert.equal(result.complete, true);
  assert.deepEqual(result.missing, []);
  assert.equal(minimisationInputs(result)['derived.minimisationAssessmentComplete'], true);
  assert.equal(minimisationInputs(result)['derived.minimisationApparentFeatureUnexceptedCount'], 0);
});

test('UNKNOWN, never FAIL: an incomplete record names what is missing and complete is null', () => {
  const noAssessment = computeMinimisation({ assessment: null, criteria: [], at: AFTER });
  assert.equal(noAssessment.complete, null);
  assert.deepEqual(noAssessment.missing, ['assessment']);
  const partial = computeMinimisation({ assessment: assessment({ batchVariationDescription: null, evidenceId: null }), criteria: allCriteria().slice(0, 7), at: AFTER });
  assert.equal(partial.complete, null);
  assert.deepEqual(partial.missing.sort(), ['batch_variation', 'criteria', 'evidence']);
  assert.deepEqual(partial.criteriaMissing, ['recycled_content_recyclability_reuse']);
  assert.equal(minimisationInputs(partial)['derived.minimisationAssessmentComplete'], null);
});

test('a criterion whose reduction was only a material substitution is not complete (Annex IV Part B, point (b))', () => {
  const criteria = allCriteria();
  criteria[2] = criterion('logistics', { reliesOnMaterialSubstitutionOnly: true });
  const result = computeMinimisationCompleteness({ assessment: assessment(), criteria, at: AFTER });
  assert.equal(result.complete, null);
  assert.deepEqual(result.substitutionOnly, ['logistics']);
  assert.deepEqual(result.criteriaMissing, ['logistics']);
});

test('a criterion whose reduction opportunities were not all investigated, or that is not stated either way, is not complete', () => {
  const notInvestigated = allCriteria();
  notInvestigated[0] = criterion('product_protection', { reductionOpportunitiesInvestigated: false });
  assert.equal(computeMinimisationCompleteness({ assessment: assessment(), criteria: notInvestigated, at: AFTER }).complete, null);
  const unstated = allCriteria();
  unstated[0] = criterion('product_protection', { reliesOnMaterialSubstitutionOnly: null });
  assert.equal(computeMinimisationCompleteness({ assessment: assessment(), criteria: unstated, at: AFTER }).complete, null);
});

test('reusable packaging: the record has to say that Article 11 was taken into account (Article 10(4), last subparagraph)', () => {
  assert.equal(computeMinimisationCompleteness({ assessment: assessment(), criteria: allCriteria(), reusable: true, at: AFTER }).complete, null);
  assert.equal(computeMinimisationCompleteness({ assessment: assessment({ reusableArt11TakenIntoAccount: true }), criteria: allCriteria(), reusable: true, at: AFTER }).complete, true);
  assert.equal(computeMinimisationCompleteness({ assessment: assessment(), criteria: allCriteria(), reusable: false, at: AFTER }).complete, true, 'not required for packaging that is not reusable');
});

test('an assessment dated after the assessment day is not an assessment of that day', () => {
  const result = computeMinimisation({ assessment: assessment({ assessedOn: '2031-01-01' }), criteria: allCriteria(), at: AFTER });
  assert.equal(result.complete, null);
  assert.deepEqual(result.missing, ['assessment']);
});

test('apparent volume feature: none stated is a pass, not stated is unknown', () => {
  assert.equal(computeApparentVolumeFeature({ assessment: assessment({ perceivedVolumeFeature: false }), at: AFTER }).count, 0);
  assert.equal(computeApparentVolumeFeature({ assessment: assessment({ perceivedVolumeFeature: null }), at: AFTER }).count, null);
  assert.equal(computeApparentVolumeFeature({ assessment: null, at: AFTER }).count, null);
});

test('FAIL: a feature that only increases the perceived volume, with both exceptions stated not to hold, from 1 January 2030', () => {
  const row = assessment({ perceivedVolumeFeature: true, designOrTrademarkProtected: false, geographicalIndicationOrQualityScheme: false });
  const result = computeApparentVolumeFeature({ assessment: row, at: AFTER });
  assert.equal(result.state, 'unexcepted');
  assert.equal(result.count, 1);
});

test('no FAIL before 1 January 2030: the application date of Article 10(2) is not clear, so the same record is unknown, with the reason', () => {
  const row = assessment({ perceivedVolumeFeature: true, designOrTrademarkProtected: false, geographicalIndicationOrQualityScheme: false });
  const result = computeApparentVolumeFeature({ assessment: row, at: BEFORE });
  assert.equal(result.state, 'unexcepted');
  assert.equal(result.count, null);
  assert.equal(result.reason, 'art_10_2_application_date_unresolved');
  assert.equal(computeApparentVolumeFeature({ assessment: row, at: new Date('2029-12-31T23:00:00Z') }).count, null);
  assert.equal(computeApparentVolumeFeature({ assessment: row, at: new Date('2030-01-01T00:00:00Z') }).count, 1);
});

test('an exception is not assumed: with the facts of both exceptions missing the result is unknown, not FAIL', () => {
  const row = assessment({ perceivedVolumeFeature: true });
  const result = computeApparentVolumeFeature({ assessment: row, at: AFTER });
  assert.equal(result.state, null);
  assert.equal(result.count, null);
  const onlyOneStated = computeApparentVolumeFeature({ assessment: assessment({ perceivedVolumeFeature: true, geographicalIndicationOrQualityScheme: false }), at: AFTER });
  assert.equal(onlyOneStated.count, null, 'exception (a) is not stated, so the feature may still be excepted');
});

test('exception (a): all three limbs, and the protection must date from before 11 February 2025', () => {
  const holds = assessment({ designOrTrademarkProtected: true, designOrTrademarkProtectedOn: '2024-06-30', requirementsWouldAlterDesignOrTrademark: true });
  assert.equal(exceptionA(holds), true);
  assert.equal(exceptionA({ ...holds, designOrTrademarkProtectedOn: '2025-02-11' }), false, 'protected on the cut-off day is not before it');
  assert.equal(exceptionA({ ...holds, designOrTrademarkProtectedOn: '2025-02-10' }), true);
  assert.equal(exceptionA({ ...holds, requirementsWouldAlterDesignOrTrademark: false }), false);
  assert.equal(exceptionA({ ...holds, designOrTrademarkProtected: false }), false);
  assert.equal(exceptionA({ ...holds, requirementsWouldAlterDesignOrTrademark: null }), null);
  assert.equal(exceptionA(null), null);
  const excepted = computeApparentVolumeFeature({ assessment: { ...holds, perceivedVolumeFeature: true }, at: AFTER });
  assert.equal(excepted.state, 'excepted');
  assert.equal(excepted.count, 0);
});

test('exception (b): a geographical indication or a quality scheme excepts the feature', () => {
  assert.equal(exceptionB(assessment({ geographicalIndicationOrQualityScheme: true })), true);
  const result = computeApparentVolumeFeature({ assessment: assessment({ perceivedVolumeFeature: true, geographicalIndicationOrQualityScheme: true }), at: AFTER });
  assert.equal(result.count, 0);
  assert.equal(result.exceptionB, true);
});

test('the excess over the stated minimum is information for the reader and decides nothing', () => {
  const result = computeMinimisation({ assessment: assessment({ minimumWeightG: 18.5, minimumVolumeCm3: 420 }), criteria: allCriteria(), packagingMassG: 25, packagingVolumeCm3: 400, at: AFTER });
  assert.equal(result.weightExcessG, 6.5);
  assert.equal(result.volumeExcessCm3, -20);
  assert.equal(result.complete, true, 'a packaging above its own stated minimum is not a failure of this rule: the text gives no limit');
  assert.equal(computeMinimisation({ assessment: assessment(), criteria: [], packagingMassG: null, at: AFTER }).weightExcessG, null);
});
