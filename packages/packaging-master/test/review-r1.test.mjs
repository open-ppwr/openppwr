// Review R1 of package 2026.12.10: the calculations behind findings W7, W8, W10, W13, W14, O1 and the distributor's answers (W1).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeContactSensitivePackaging, computeHeavyMetals, computePfas, computeRecycledContentCategory,
} from '../src/index.mjs';
import { computeHeavyMetalsLimitSatisfied } from '../src/derogations.mjs';
import { computeMinimisationCompleteness } from '../src/minimisation.mjs';
import { computeDistributorResponses } from '../src/statements.mjs';

const plastic = (polymerCode, mass) => ({ isPlastic: true, polymerCode, quantityKind: 'mass', quantityBase: mass });
const glass = (mass) => ({ isPlastic: false, polymerCode: null, quantityKind: 'mass', quantityBase: mass });

test('W7: when every plastic part is below 5 % of the whole unit, Article 7(5)(b) leaves the packaging out', () => {
  // 90 g glass, 4 g PP, 4 g PE: each part is 4.08 %, together 8.16 %.
  const result = computeRecycledContentCategory({ totalMassG: 98, singleUseBeverageBottle: false, contactSensitivity: 'non-sensitive', lines: [glass(90), plastic('PP', 4), plastic('PE', 4)] });
  assert.equal(result.category, 'excluded_plastic_below_5_percent');
  const oneAbove = computeRecycledContentCategory({ totalMassG: 98, singleUseBeverageBottle: false, contactSensitivity: 'non-sensitive', lines: [glass(80), plastic('PP', 14), plastic('PE', 4)] });
  assert.equal(oneAbove.category, 'other_plastic', 'control: a part at or above 5 % brings the duty back');
});

test('W8: an unmet condition of Decision 2001/171/EC does not close the open crystal-glass derogation', () => {
  const unmet = { state: 'conditions_not_met' };
  assert.equal(computeHeavyMetalsLimitSatisfied({ sumMgPerKg: 5000, crystalEnforceable: null, derogation: unmet }), null);
  assert.equal(computeHeavyMetalsLimitSatisfied({ sumMgPerKg: 5000, crystalEnforceable: true, derogation: unmet }), false, 'control: crystal settled, the limit applies');
});

test('O1: lead alone above the limit is an exceedance although the sum is unknown', () => {
  const lead = { componentId: 'C', metal: 'lead', value: 5000, valueUnit: 'mg/kg', valueQualifier: 'measured' };
  const metals = computeHeavyMetals({ componentIds: ['C'], results: [lead] });
  assert.equal(metals.sumMgPerKg, null);
  assert.equal(metals.exceedsLimit, true);
  assert.equal(computeHeavyMetalsLimitSatisfied({ sumMgPerKg: null, exceedsLimit: true, crystalEnforceable: null }), null, 'open crystal derogation: UNKNOWN');
  assert.equal(computeHeavyMetalsLimitSatisfied({ sumMgPerKg: null, exceedsLimit: true, crystalEnforceable: true }), false, 'settled: the exceedance is a fact');
  const small = computeHeavyMetals({ componentIds: ['C'], results: [{ ...lead, value: 3 }] });
  assert.equal(small.exceedsLimit, null, 'a small measured part does not say the sum is within the limit');
  assert.equal(computeHeavyMetalsLimitSatisfied({ sumMgPerKg: null, exceedsLimit: null }), null);
});

test('W10: the proof duty of Article 5(5)(c) reads total fluorine itself, not the PFAS figure', () => {
  const fluorine = (value, extra = {}) => ({ sampleId: 'S', analysis_type: 'total_fluorine', value, valueUnit: 'mg/kg', valueQualifier: 'measured', ...extra });
  assert.equal(computePfas({ foodContact: true, results: [fluorine(80)] }).totalFluorinePpm, 80);
  assert.equal(computePfas({ foodContact: true, results: [fluorine(80)] }).totalPpm, null, 'the PFAS figure stays unknown: total fluorine is only an upper bound of it');
  const withOrganic = computePfas({ foodContact: true, results: [fluorine(80), { sampleId: 'S', analysis_type: 'organic_fluorine', value: 10, valueUnit: 'mg/kg', valueQualifier: 'measured' }] });
  assert.equal(withOrganic.totalFluorinePpm, 80, 'an organic-fluorine result does not hide the total');
  assert.equal(computePfas({ foodContact: true, results: [fluorine(40)] }).totalFluorinePpm, 40);
  assert.equal(computePfas({ foodContact: true, results: [] }).totalFluorinePpm, null);
  assert.equal(computePfas({ foodContact: null, results: [fluorine(80)] }).totalFluorinePpm, null);
});

test('W13: contact sensitivity comes from food contact or the record, and an unstated one is null', () => {
  assert.equal(computeContactSensitivePackaging({ foodContact: false, contactSensitivity: 'contact-sensitive' }), true);
  assert.equal(computeContactSensitivePackaging({ foodContact: true, contactSensitivity: null }), true);
  assert.equal(computeContactSensitivePackaging({ foodContact: false, contactSensitivity: 'non-sensitive' }), false);
  assert.equal(computeContactSensitivePackaging({ foodContact: false, contactSensitivity: null }), null);
  assert.equal(computeContactSensitivePackaging({ foodContact: null, contactSensitivity: 'non-sensitive' }), null);
});

test('W14: the evidence a minimisation assessment names counts only when it is among this packaging\'s accepted files', () => {
  const assessment = { assessedOn: '2030-01-01', minimumWeightG: 10, minimumVolumeCm3: 10, calculationDescription: 'x', batchVariationDescription: 'x', assessmentMethodDescription: 'x', evidenceId: 'F1' };
  const missing = (acceptedEvidenceIds) => computeMinimisationCompleteness({ assessment, criteria: [], acceptedEvidenceIds, at: new Date('2030-06-01') }).missing;
  assert.ok(!missing(undefined).includes('evidence'), 'not checked by the caller: as before');
  assert.ok(!missing(['F1']).includes('evidence'));
  assert.ok(missing(['F2']).includes('evidence'), 'a file of another packaging, or a rejected or expired one');
  assert.ok(missing([]).includes('evidence'));
});

test('W1: a distributor\'s answer is complete only when every request has a complete answer; it is never false', () => {
  const request = (id) => ({ id });
  const answer = (requestId, completeness) => ({ requestId, completeness });
  assert.equal(computeDistributorResponses({ requests: [request('a')], responses: [answer('a', 'complete')] }).complete, true);
  assert.equal(computeDistributorResponses({ requests: [request('a')], responses: [answer('a', 'partial')] }).complete, null);
  assert.equal(computeDistributorResponses({ requests: [request('a'), request('b')], responses: [answer('b', 'partial')] }).complete, null);
  assert.equal(computeDistributorResponses({ requests: [request('a'), request('b')], responses: [answer('a', 'complete')] }).complete, null);
  assert.equal(computeDistributorResponses({ requests: [], responses: [] }).count, 0);
});
