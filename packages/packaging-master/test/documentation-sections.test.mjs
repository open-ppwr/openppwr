import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeClaimsDocumentation, computeMinimisationDocumentation, computeReuseConditionsDocumentation, computeReuseSystemDescription, documentationInputs,
  REUSE_CONDITION_KINDS,
} from '../src/documentation-sections.mjs';
import { MINIMISATION_CRITERIA } from '../src/minimisation.mjs';

const AT = new Date('2030-06-01T12:00:00.000Z');
const assessment = { assessedOn: '2030-01-10', assessmentMethodDescription: 'Annex IV method', testResultsDescription: 'compression test', evidenceId: 'ev-1' };
const criteria = MINIMISATION_CRITERIA.map((criterion, i) => ({ id: `c${i}`, criterion, designRequirementDescription: `requirement ${criterion}` }));

test('Article 10(4): no assessment is null; points (a), (b), (c) each decide; a complete record is true', () => {
  assert.equal(computeMinimisationDocumentation({ at: AT }).complete, null, 'no record, no verdict');
  const whole = computeMinimisationDocumentation({ assessment, criteria, at: AT });
  assert.equal(whole.complete, true);
  assert.deepEqual(whole.elements.map((e) => e.status), ['PROVIDED', 'PROVIDED', 'PROVIDED']);
  assert.equal(computeMinimisationDocumentation({ assessment: { ...assessment, assessmentMethodDescription: null }, criteria, at: AT }).complete, null, '(a)');
  const partial = computeMinimisationDocumentation({ assessment, criteria: criteria.slice(1), at: AT });
  assert.equal(partial.complete, null, '(b)');
  assert.deepEqual(partial.elements[1].criteriaMissing, [MINIMISATION_CRITERIA[0]]);
  assert.equal(computeMinimisationDocumentation({ assessment: { ...assessment, testResultsDescription: null, evidenceId: null }, criteria, at: AT }).complete, null, '(c) no result and no file');
  assert.equal(computeMinimisationDocumentation({ assessment: { ...assessment, testResultsDescription: null }, criteria, at: AT, acceptedEvidenceIds: [] }).complete, null, '(c) the file is not usable');
  assert.equal(computeMinimisationDocumentation({ assessment: { ...assessment, testResultsDescription: null }, criteria, at: AT, acceptedEvidenceIds: ['ev-1'] }).complete, true, '(c) a usable file replaces the description');
  assert.equal(computeMinimisationDocumentation({ assessment: { ...assessment, assessedOn: '2031-01-01' }, criteria, at: AT }).complete, null, 'an assessment dated later is no record on the day');
});

test('Article 11(3): a condition stated as met needs its document; nothing recorded is null; a stated-not-met condition is not this rule\'s finding', () => {
  const met = (kind, over = {}) => ({ id: kind, conditionKind: kind, conditionMet: true, statedOn: '2030-01-01', evidenceId: `ev-${kind}`, ...over });
  const all = REUSE_CONDITION_KINDS.map((kind) => met(kind));
  assert.equal(computeReuseConditionsDocumentation({ reusable: true, at: AT }).complete, null);
  assert.equal(computeReuseConditionsDocumentation({ reusable: false, conditions: all, at: AT }).complete, null, 'only reusable packaging');
  assert.equal(computeReuseConditionsDocumentation({ reusable: true, conditions: all, at: AT }).complete, true);
  assert.equal(computeReuseConditionsDocumentation({ reusable: true, conditions: [...all.slice(1), met(REUSE_CONDITION_KINDS[0], { evidenceId: null })], at: AT }).complete, null, 'met without a document');
  assert.equal(computeReuseConditionsDocumentation({ reusable: true, conditions: all.slice(0, 3), at: AT }).complete, null, 'three recorded with documents, six not recorded');
  assert.equal(computeReuseConditionsDocumentation({ reusable: true, conditions: [met(REUSE_CONDITION_KINDS[0], { conditionMet: false, evidenceId: null })], at: AT }).complete, null, 'not met is the finding of Article 11(1)');
  assert.equal(computeReuseConditionsDocumentation({ reusable: true, conditions: all, at: AT, acceptedEvidenceIds: [] }).complete, null, 'the files are not usable');
});

test('Article 14: each claim carries the minimum, the method, the scope and a document', () => {
  const claim = { id: 'k1', minimumRequirementReference: 'Art. 7', criterionOrMethodReference: 'EN 13430', scope: 'packaging_unit', evidenceId: 'ev-1' };
  assert.equal(computeClaimsDocumentation({}).complete, null);
  assert.equal(computeClaimsDocumentation({ claims: [claim] }).complete, true);
  for (const field of ['minimumRequirementReference', 'criterionOrMethodReference', 'scope', 'evidenceId']) {
    assert.equal(computeClaimsDocumentation({ claims: [claim, { ...claim, id: 'k2', [field]: null }] }).complete, null, field);
  }
  assert.equal(computeClaimsDocumentation({ claims: [claim], acceptedEvidenceIds: [] }).complete, null, 'unusable file');
});

test('Article 26(2): the description needs the basis of every point stated as met and the incentive of every market', () => {
  const system = { id: 's1', loopType: 'closed_loop' };
  const point = (requirementPoint, over = {}) => ({ id: requirementPoint, requirementPoint, isMet: true, basisDescription: 'basis', statedOn: '2030-01-01', ...over });
  assert.equal(computeReuseSystemDescription({ reusable: true, at: AT }).complete, null, 'no system');
  assert.equal(computeReuseSystemDescription({ reusable: true, system, at: AT }).complete, null, 'nothing stated');
  const lacking = computeReuseSystemDescription({ reusable: true, system, requirements: [point('part_a_1_a_governance_structure', { basisDescription: null })], at: AT });
  assert.equal(lacking.complete, null);
  assert.deepEqual(lacking.elements.filter((e) => e.status === 'MISSING').map((e) => e.id), ['part_a_1_a_governance_structure']);
  const market = (over = {}) => ({ countryCode: 'DE', statedOn: '2030-01-01', usesExistingSystem: false, hasCollectionIncentive: true, incentiveDescription: 'deposit of 0.25', ...over });
  assert.equal(computeReuseSystemDescription({ reusable: true, system, marketRows: [market({ incentiveDescription: null })], packagingMarkets: ['DE'], at: AT }).complete, null);
  assert.equal(computeReuseSystemDescription({ reusable: true, system, marketRows: [market({ usesExistingSystem: true, incentiveDescription: null })], packagingMarkets: ['DE'], at: AT }).elements[0].status, 'PROVIDED');
});

test('documentationInputs names the missing elements only when the verdict is not true', () => {
  const none = { complete: null, elements: [] };
  const ok = { complete: true, elements: [{ id: 'a', status: 'PROVIDED' }] };
  const bad = { complete: false, elements: [{ id: 'a', status: 'PROVIDED' }, { id: 'b', status: 'MISSING' }] };
  const out = documentationInputs({ minimisation: ok, reuseConditions: none, claims: bad, reuseSystem: none });
  assert.equal(out['derived.minimisationDocumentationComplete'], true);
  assert.deepEqual(out['derived.minimisationDocumentationMissing'], []);
  assert.equal(out['derived.environmentalClaimsDocumentationComplete'], false);
  assert.deepEqual(out['derived.environmentalClaimsDocumentationMissing'], ['b']);
  assert.equal(out['derived.reuseConditionsDocumentationComplete'], null);
});

// Review R1c, B1: data that was correct under 1.2.0 (nine conditions stated as met, the file field optional and empty; a claim stated without a
// file; a point stated as met without a description; an assessment without a test-results entry) is never a failure after the update, and the gap is named.
test('R1c B1: data in the shape of release 1.2.0 gives null with the gap named, never false', () => {
  const noFile = REUSE_CONDITION_KINDS.map((conditionKind) => ({ id: conditionKind, conditionKind, conditionMet: true, statedOn: '2026-09-01', evidenceId: null }));
  const reuse = computeReuseConditionsDocumentation({ reusable: true, conditions: noFile, at: AT });
  assert.equal(reuse.complete, null);
  assert.equal(documentationInputs({ minimisation: { complete: null, elements: [] }, reuseConditions: reuse, claims: { complete: null, claimCount: 0, elements: [] }, reuseSystem: { complete: null, elements: [] } })['derived.reuseConditionsDocumentationMissing'].length, 9);
  const claim = { id: 'k1', claimText: 'Better than the minimum', scope: 'packaging_unit', minimumRequirementReference: 'Annex II', criterionOrMethodReference: 'EN 13430', evidenceId: 'file-gone' };
  assert.equal(computeClaimsDocumentation({ claims: [claim], acceptedEvidenceIds: [] }).complete, null, 'a named file that expired or was rejected');
  assert.equal(computeClaimsDocumentation({ claims: [{ ...claim, evidenceId: null }] }).complete, null, 'a claim without a file');
});
