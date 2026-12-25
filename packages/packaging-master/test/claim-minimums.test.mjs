import assert from 'node:assert/strict';
import test from 'node:test';
import { CLAIM_PROPERTIES, compareClaimWithMinimum, computeClaimMinimumComparison } from '../src/claim-minimums.mjs';

const AT = '2031-03-01T12:00:00.000Z';
const verdict = (property, record, at = AT) => compareClaimWithMinimum({ property, at, record });

test('heavy metals: below 100 mg/kg exceeds the minimum, 100 and above the limit do not, a derogated or missing sum is unknown', () => {
  assert.equal(verdict('heavy_metals', { heavyMetals: { sumMgPerKg: 99.9, limitSatisfied: true } }), 'beyond');
  assert.equal(verdict('heavy_metals', { heavyMetals: { sumMgPerKg: 100, limitSatisfied: true } }), 'not_beyond');
  assert.equal(verdict('heavy_metals', { heavyMetals: { sumMgPerKg: null, limitSatisfied: false } }), 'not_beyond', 'a recorded exceedance without a full sum');
  assert.equal(verdict('heavy_metals', { heavyMetals: { sumMgPerKg: 150, limitSatisfied: true } }), 'unknown');
  assert.equal(verdict('heavy_metals', { heavyMetals: {} }), 'unknown');
});

test('PFAS: binds food-contact packaging only; one figure at the limit decides, all three are needed to exceed', () => {
  const all = { foodContact: true, singleMaxPpb: 1, targetedSumPpb: 1, totalPpm: 1 };
  assert.equal(verdict('pfas', { pfas: all }), 'beyond');
  assert.equal(verdict('pfas', { pfas: { foodContact: true, singleMaxPpb: 25 } }), 'not_beyond');
  assert.equal(verdict('pfas', { pfas: { ...all, totalPpm: null } }), 'unknown');
  assert.equal(verdict('pfas', { pfas: { ...all, foodContact: false } }), 'no_requirement');
  assert.equal(verdict('pfas', { pfas: { ...all, foodContact: null } }), 'unknown');
});

test('recycled content: nothing to compare before 2030, unknown until the date is read as reached, above the percentage exceeds', () => {
  const record = (average, over = {}) => ({ recycledContent: { category: 'other_plastic', reached71: true, average71: average, ...over } });
  assert.equal(verdict('recycled_content', record(90), '2029-12-31T00:00:00Z'), 'no_requirement');
  assert.equal(verdict('recycled_content', record(90, { reached71: null })), 'unknown');
  assert.equal(verdict('recycled_content', record(35.1)), 'beyond');
  assert.equal(verdict('recycled_content', record(35)), 'not_beyond', 'the percentage itself is the minimum');
  assert.equal(verdict('recycled_content', record(null)), 'unknown');
  assert.equal(verdict('recycled_content', record(50, { category: 'excluded_medical' })), 'no_requirement');
  assert.equal(verdict('recycled_content', record(50, { category: null })), 'unknown');
  assert.equal(verdict('recycled_content', record(50, { reached72: true, average72: 50 }), '2040-02-01T00:00:00Z'), 'not_beyond', '65 % from 2040');
});

test('compostability: for the formats of Article 9(1) it is the minimum from 12 February 2028', () => {
  const record = (formatApplies, homeRequiredMarketCount = null) => ({ compostability: { formatApplies, homeRequiredMarketCount } });
  assert.equal(verdict('industrial_compostability', record(true)), 'not_beyond');
  assert.equal(verdict('industrial_compostability', record(true), '2028-02-11T00:00:00Z'), 'no_requirement');
  assert.equal(verdict('industrial_compostability', record(false)), 'no_requirement');
  assert.equal(verdict('industrial_compostability', record(null)), 'unknown');
  assert.equal(verdict('home_compostability', record(true, 0)), 'beyond');
  assert.equal(verdict('home_compostability', record(true, 1)), 'not_beyond');
  assert.equal(verdict('home_compostability', record(true, null)), 'unknown');
});

test('nothing is invented: properties without a figure are not comparable, a claim with no property is unknown', () => {
  for (const property of ['recyclability', 'reusability', 'minimisation', 'empty_space', 'substances_of_concern', 'other']) assert.equal(verdict(property, {}), 'not_comparable');
  assert.equal(verdict(null, {}), 'unknown');
  assert.equal(CLAIM_PROPERTIES.length, 11);
});

test('a finding is not hidden by another claim that cannot be decided; zero only when every comparable claim exceeds', () => {
  const record = { heavyMetals: { sumMgPerKg: 120, limitSatisfied: false }, pfas: { foodContact: null } };
  const claims = (...properties) => properties.map((regulated_property) => ({ regulated_property }));
  assert.deepEqual(computeClaimMinimumComparison({ claims: claims('heavy_metals', 'pfas', null), at: AT, record }),
    { verdicts: ['not_beyond', 'unknown', 'unknown'], comparableCount: 3, notBeyondCount: 1 });
  assert.equal(computeClaimMinimumComparison({ claims: claims('pfas'), at: AT, record }).notBeyondCount, null);
  assert.equal(computeClaimMinimumComparison({ claims: claims('recyclability'), at: AT, record }).comparableCount, 0);
  assert.equal(computeClaimMinimumComparison({ claims: [], at: AT }).notBeyondCount, 0);
});
