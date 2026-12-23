// The re-use system rules (Articles 26 and 27) and the minimisation rules (Article 10) as merged into the K1 package
// `docs/examples/ppwr-k1-rule-package.json` (they were separate fragments until package 2026.12.8): valid as rule packages, free of
// collisions with the other K1 rules, and evaluated with the inputs the calculations of `packages/packaging-master` produce. Every
// rule is shown to PASS, to FAIL where the text allows a failure, and to be UNKNOWN when the operator has stated nothing.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateRulePackage } from '@openppwr/rule-packages';
import { evaluateRuleForPackaging } from '../src/assessment-service.mjs';
import { computeMinimisation, minimisationInputs } from '../../../packages/packaging-master/src/minimisation.mjs';
import { computeReuseSystemObligations, reuseSystemInputs } from '../../../packages/packaging-master/src/reuse-systems.mjs';

const read = async (name) => JSON.parse(await readFile(new URL(`../../../docs/examples/${name}`, import.meta.url), 'utf8'));
const k1 = await read('ppwr-k1-rule-package.json');
// The documentation rules of Articles 10(4) and 26(2) (review R1b) read inputs of the dossier loaders, not of these two calculations; they are proven in rules2.
const LATER_RULES = new Set(['PPWR-ART10-4-MINIMISATION-DOCUMENTED', 'PPWR-ART26-2-SYSTEM-DESCRIPTION-IN-DOCUMENTATION', 'PPWR-ART10-1-REDUCTION-OPPORTUNITIES-INVESTIGATED', 'PPWR-ART10-1-NOT-MATERIAL-SUBSTITUTION-ONLY']);
const subset = (prefixes) => ({ ...k1, rules: k1.rules.filter((rule) => !LATER_RULES.has(rule.ruleId) && prefixes.some((prefix) => rule.ruleId.startsWith(prefix))) });
const reuse = subset(['PPWR-ART26-', 'PPWR-ART27-']);
const minimisation = subset(['PPWR-ART10-']);
const engineRule = (rule) => ({ ...rule, id: rule.ruleId, status: rule.lifecycleStatus });
const ruleOf = (fragment, ruleId) => engineRule(fragment.rules.find((rule) => rule.ruleId === ruleId));
// A rule that names an evidence type (Article 10(1): the minimisation assessment file) needs a usable file of that type.
const fileOf = (rule) => rule.requiredEvidence.map((type) => ({ id: `file-${type}`, type, status: 'accepted', scanStatus: 'clean', expired: false }));
const outcome = (rule, input, at) => evaluateRuleForPackaging({ assessmentId: 'a', rule, input, evidence: fileOf(rule), at: new Date(at) }).outcome;

test('both fragments are valid rule packages, every rule is a draft awaiting legal review, and no id collides with the K1 package', () => {
  for (const fragment of [reuse, minimisation]) {
    assert.ok(validateRulePackage(fragment));
    for (const rule of fragment.rules) {
      assert.equal(rule.lifecycleStatus, 'draft');
      assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review');
      assert.match(rule.sourceReference, /DRAFT: no legal review/u);
      for (const check of rule.checks) assert.ok(rule.requiredInputs.includes(check.input), `${rule.ruleId}: ${check.input} is not declared`);
      for (const condition of rule.applicability.inputConditions ?? []) assert.ok(rule.requiredInputs.includes(condition.input), `${rule.ruleId}: ${condition.input} is not declared`);
    }
  }
  const ids = [...reuse.rules, ...minimisation.rules].map((rule) => rule.ruleId);
  assert.equal(new Set(ids).size, 7);
  const others = new Set(k1.rules.filter((rule) => !ids.includes(rule.ruleId) && !LATER_RULES.has(rule.ruleId)).map((rule) => rule.ruleId));
  for (const id of ids) assert.ok(!others.has(id), `${id} collides with another rule of the K1 package`);
  assert.deepEqual(reuse.rules.map((rule) => rule.effectiveFrom), Array(5).fill('2026-08-12'));
  assert.deepEqual(minimisation.rules.map((rule) => rule.effectiveFrom), ['2030-01-01', '2030-01-01']);
});

test('every input a rule reads is one the calculations produce', () => {
  const produced = new Set([...Object.keys(reuseSystemInputs(computeReuseSystemObligations({}))), ...Object.keys(minimisationInputs(computeMinimisation({})))]);
  for (const rule of [...reuse.rules, ...minimisation.rules]) {
    for (const name of rule.requiredInputs) assert.ok(name === 'reusable' || produced.has(name), `${rule.ruleId} reads ${name}, which no calculation produces`);
  }
});

const AT = '2026-12-22T12:00:00Z';
const system = { id: 's1', loopType: 'closed_loop' };
const inputsOf = (extra = {}) => ({ reusable: true, ...reuseSystemInputs(computeReuseSystemObligations({ reusable: true, system, packagingMarkets: ['DE'], at: new Date(AT), ...extra })) });

test('Article 26(1): PASS with an incentive, PASS through an existing system, FAIL with neither, UNKNOWN with nothing stated', () => {
  const rule = ruleOf(reuse, 'PPWR-ART26-1-REUSE-SYSTEM-INCENTIVE');
  const market = (extra) => ({ id: 'm', countryCode: 'DE', statedOn: '2026-06-01', ...extra });
  assert.equal(outcome(rule, inputsOf({ marketRows: [market({ hasCollectionIncentive: true })] }), AT), 'PASS');
  assert.equal(outcome(rule, inputsOf({ marketRows: [market({ usesExistingSystem: true })] }), AT), 'PASS');
  assert.equal(outcome(rule, inputsOf({ marketRows: [market({ hasCollectionIncentive: false, usesExistingSystem: false })] }), AT), 'FAIL');
  assert.equal(outcome(rule, inputsOf({ marketRows: [] }), AT), 'UNKNOWN');
  assert.equal(outcome(rule, { ...inputsOf({ marketRows: [market({ hasCollectionIncentive: false, usesExistingSystem: false })] }), reusable: false }, AT), 'NOT_APPLICABLE');
});

test('Article 26(2) (review R1 W11): PASS once a request is recorded, whatever the answer; UNKNOWN while none is', () => {
  const rule = ruleOf(reuse, 'PPWR-ART26-2-PARTICIPANT-CONFIRMATIONS');
  const row = (status, extra = {}) => ({ id: status, participantOperatorId: 'p', participantAction: 'collects', confirmationStatus: status, requestedOn: '2026-06-01', ...extra });
  assert.equal(outcome(rule, inputsOf({ confirmations: [row('received', { confirmedOn: '2026-06-10' })] }), AT), 'PASS');
  assert.equal(outcome(rule, inputsOf({ confirmations: [row('refused')] }), AT), 'PASS', 'a refusal is a fact to show, not a manufacturer failure');
  assert.equal(outcome(rule, inputsOf({ confirmations: [row('requested')] }), AT), 'PASS', 'the request is what the text asks for');
  assert.equal(outcome(rule, inputsOf({ confirmations: [] }), AT), 'UNKNOWN');
});

test('Article 27(1) and (2): Part A and Part B follow the statements, and point 1(c) never decides', () => {
  const partA = ruleOf(reuse, 'PPWR-ART27-1-ANNEX-VI-PART-A-REQUIREMENTS');
  const partB = ruleOf(reuse, 'PPWR-ART27-2-RECONDITIONING-PART-B');
  const open = { id: 'o', loopType: 'open_loop' };
  const all = (loop, isMet, part) => {
    const probe = computeReuseSystemObligations({ reusable: true, system: loop, packagingMarkets: [], at: new Date(AT) });
    return probe.points.filter((point) => point.point.startsWith(part) && point.status === 'UNKNOWN' && point.point !== 'part_a_1_c_minimum_rotations')
      .map((point) => ({ id: point.point, requirementPoint: point.point, isMet, statedOn: '2026-06-01' }));
  };
  assert.equal(outcome(partA, inputsOf({ system: open, requirements: all(open, true, 'part_a') }), AT), 'PASS');
  assert.equal(outcome(partA, inputsOf({ system: open, requirements: all(open, false, 'part_a') }), AT), 'FAIL');
  assert.equal(outcome(partA, inputsOf({ system: open, requirements: [] }), AT), 'UNKNOWN');
  assert.equal(outcome(partB, inputsOf({ system: open, requirements: all(open, true, 'part_b') }), AT), 'PASS');
  assert.equal(outcome(partB, inputsOf({ system: open, requirements: all(open, false, 'part_b') }), AT), 'FAIL');
  assert.equal(outcome(partB, inputsOf({ system: open, requirements: [] }), AT), 'UNKNOWN');
  // Stating point 1(c) as not met changes nothing: the delegated act of Article 11(2) does not exist.
  const withRotations = [...all(open, true, 'part_a'), { id: 'r', requirementPoint: 'part_a_1_c_minimum_rotations', isMet: false, statedOn: '2026-06-01' }];
  assert.equal(outcome(partA, inputsOf({ system: open, requirements: withRotations }), AT), 'PASS');
});

test('Article 27(4): only a closed loop system is judged, and only on the statement of the return point', () => {
  const rule = ruleOf(reuse, 'PPWR-ART27-4-CLOSED-LOOP-RETURN');
  const point = (isMet) => ({ id: 'p', requirementPoint: 'art_27_4_return_to_collection_points', isMet, statedOn: '2026-06-01' });
  assert.equal(outcome(rule, inputsOf({ requirements: [point(true)] }), AT), 'PASS');
  assert.equal(outcome(rule, inputsOf({ requirements: [point(false)] }), AT), 'FAIL');
  assert.equal(outcome(rule, inputsOf({ requirements: [] }), AT), 'UNKNOWN');
  assert.equal(outcome(rule, inputsOf({ system: { id: 'o', loopType: 'open_loop' }, requirements: [point(false)] }), AT), 'NOT_APPLICABLE');
});

const MET = { reductionOpportunitiesInvestigated: true, reliesOnMaterialSubstitutionOnly: false };
const whole = { assessedOn: '2026-06-01', minimumWeightG: 20, minimumVolumeCm3: 500, calculationDescription: 'c', batchVariationDescription: 'b', assessmentMethodDescription: 'm', testResultsDescription: 't', evidenceId: 'e1' };
const criteria = ['product_protection', 'manufacturing_processes', 'logistics', 'packaging_functionality', 'information_requirements', 'hygiene_and_safety', 'legal_requirements', 'recycled_content_recyclability_reuse']
  .map((criterion) => ({ id: criterion, criterion, designRequirementDescription: 'd', identificationMethodDescription: 'i', reasonsDescription: 'r', statedOn: '2026-06-01', ...MET }));
const minimisationInputsAt = (extra, at) => ({ ...minimisationInputs(computeMinimisation({ reusable: false, at: new Date(at), ...extra })) });
const FROM_2030 = '2030-03-01T12:00:00Z';

test('Article 10(1): PASS with a whole assessment, UNKNOWN with a partial one or none, never a failure, and not in force before 2030', () => {
  const rule = ruleOf(minimisation, 'PPWR-ART10-1-MINIMISATION-ASSESSMENT-COMPLETE');
  assert.equal(outcome(rule, minimisationInputsAt({ assessment: whole, criteria }, FROM_2030), FROM_2030), 'PASS');
  assert.equal(outcome(rule, minimisationInputsAt({ assessment: whole, criteria: criteria.slice(0, 7) }, FROM_2030), FROM_2030), 'UNKNOWN');
  assert.equal(outcome(rule, minimisationInputsAt({ assessment: { ...whole, minimumWeightG: null }, criteria }, FROM_2030), FROM_2030), 'UNKNOWN');
  assert.equal(outcome(rule, minimisationInputsAt({}, FROM_2030), FROM_2030), 'UNKNOWN');
  assert.equal(outcome(rule, minimisationInputsAt({ assessment: whole, criteria }, AT), AT), 'NOT_APPLICABLE', 'effective from 1 January 2030');
});

test('Article 10(2): FAIL only for a recorded feature without an exception, PASS with an exception or without the feature, UNKNOWN when unstated, nothing before 2030', () => {
  const rule = ruleOf(minimisation, 'PPWR-ART10-2-NO-APPARENT-VOLUME-FEATURE');
  const feature = { ...whole, perceivedVolumeFeature: true, designOrTrademarkProtected: false, geographicalIndicationOrQualityScheme: false };
  assert.equal(outcome(rule, minimisationInputsAt({ assessment: feature }, FROM_2030), FROM_2030), 'FAIL');
  assert.equal(outcome(rule, minimisationInputsAt({ assessment: { ...feature, geographicalIndicationOrQualityScheme: true } }, FROM_2030), FROM_2030), 'PASS');
  assert.equal(outcome(rule, minimisationInputsAt({ assessment: { ...feature, perceivedVolumeFeature: false } }, FROM_2030), FROM_2030), 'PASS');
  assert.equal(outcome(rule, minimisationInputsAt({ assessment: { ...whole, perceivedVolumeFeature: null } }, FROM_2030), FROM_2030), 'UNKNOWN');
  assert.equal(outcome(rule, minimisationInputsAt({ assessment: feature }, '2029-12-31T12:00:00Z'), '2029-12-31T12:00:00Z'), 'NOT_APPLICABLE', 'no failure before 1 January 2030');
});
