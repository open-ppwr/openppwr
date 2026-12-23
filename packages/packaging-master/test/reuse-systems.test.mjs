import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACT_DEPENDENT_POINTS, REUSE_REQUIREMENT_POINTS, computeAnnexViPoints, computeReuseSystemObligations, pointExemption, requiredPoints, reuseSystemInputs,
} from '../src/reuse-systems.mjs';

const AT = new Date('2026-12-22T12:00:00.000Z');
const stated = '2026-10-01';
let counter = 0;
const requirement = (point, isMet = true, extra = {}) => ({ id: `r${counter += 1}`, supersedesId: null, requirementPoint: point, isMet, statedOn: stated, ...extra });
const allMet = (loopType) => {
  const wanted = requiredPoints(loopType);
  return [...wanted.partA, ...wanted.partB, 'art_27_4_return_to_collection_points']
    .filter((point) => !(point in ACT_DEPENDENT_POINTS) && (point !== 'art_27_4_return_to_collection_points' || loopType === 'closed_loop'))
    .map((point) => requirement(point));
};
const market = (countryCode, extra = {}) => ({ id: `m${counter += 1}`, supersedesId: null, countryCode, usesExistingSystem: null, hasCollectionIncentive: true, statedOn: stated, ...extra });
const confirmation = (status, extra = {}) => ({ id: `c${counter += 1}`, supersedesId: null, confirmationStatus: status, requestedOn: stated, ...extra });
const base = (extra = {}) => ({
  reusable: true, system: { loopType: 'closed_loop' }, facts: [], marketRows: [market('DE')], requirements: allMet('closed_loop'),
  confirmations: [confirmation('received')], packagingMarkets: ['DE'], at: AT, ...extra,
});

test('the vocabulary: the points of Annex VI Part A and Part B, each named once', () => {
  assert.equal(new Set(REUSE_REQUIREMENT_POINTS).size, REUSE_REQUIREMENT_POINTS.length);
  assert.equal(REUSE_REQUIREMENT_POINTS.filter((p) => p.startsWith('part_a_1_')).length, 19, 'point 1: (a), (b)(i-iii), (c), (d)(i-ix), (e) to (i)');
  assert.equal(REUSE_REQUIREMENT_POINTS.filter((p) => p.startsWith('part_a_2_')).length, 3);
  assert.equal(REUSE_REQUIREMENT_POINTS.filter((p) => p.startsWith('part_a_3_')).length, 3);
  assert.equal(REUSE_REQUIREMENT_POINTS.filter((p) => p.startsWith('part_b_')).length, 8, 'Part B: 1, 2(a)-(f), 4');
});

test('requirements are chosen by the type of loop; an unstated loop type chooses none of point 2 or 3', () => {
  assert.ok(requiredPoints('closed_loop').partA.includes('part_a_2_c_take_back_from_collection_point'));
  assert.ok(!requiredPoints('closed_loop').partA.some((p) => p.startsWith('part_a_3_')));
  assert.ok(requiredPoints('open_loop').partA.includes('part_a_3_a_participant_decides_on_reuse'));
  assert.ok(!requiredPoints('open_loop').partA.some((p) => p.startsWith('part_a_2_')));
  const none = requiredPoints(null);
  assert.equal(none.loopSpecificUnresolved, true);
  assert.ok(!none.partA.some((p) => p.startsWith('part_a_2_') || p.startsWith('part_a_3_')));
});

test('PASS: every point stated as met for a closed loop system, markets covered, confirmations received', () => {
  const result = computeReuseSystemObligations(base());
  assert.equal(result.partA.verdict, 0);
  assert.equal(result.partB.verdict, 0);
  assert.equal(result.closedLoopReturn, 0);
  assert.equal(result.marketsWithoutIncentive.count, 0);
  assert.equal(result.confirmations.count, 0);
  const inputs = reuseSystemInputs(result);
  assert.equal(inputs['derived.reuseSystemPartAUnmetCount'], 0);
  assert.equal(inputs['derived.reuseSystemLoopType'], 'closed_loop');
});

test('point 1(c) is never decided, whatever was stated for it; the result says why', () => {
  const withMet = computeReuseSystemObligations(base({ requirements: [...allMet('closed_loop'), requirement('part_a_1_c_minimum_rotations', true)] }));
  assert.deepEqual(withMet.pendingActPoints, [{ point: 'part_a_1_c_minimum_rotations', reason: 'act_art_11_2_not_adopted' }]);
  assert.equal(withMet.partA.verdict, 0, 'the pending point neither fails nor blocks the other points');
  const withNotMet = computeReuseSystemObligations(base({ requirements: [...allMet('closed_loop'), requirement('part_a_1_c_minimum_rotations', false)] }));
  assert.equal(withNotMet.partA.verdict, 0, 'a statement against a minimum that does not exist is not a failure');
  const point = withNotMet.points.find((item) => item.point === 'part_a_1_c_minimum_rotations');
  assert.equal(point.status, 'UNKNOWN');
  assert.equal(point.statedMet, false, 'the statement is kept in the result');
});

test('FAIL: a point stated as not met gives the number of such points and names them', () => {
  const requirements = allMet('closed_loop').filter((r) => r.requirementPoint !== 'part_a_1_g_agreed_specifications');
  requirements.push(requirement('part_a_1_g_agreed_specifications', false), requirement('part_a_2_a_reverse_logistics', false, { id: 'dup' }));
  // The second statement above replaces nothing; two rows for one point are a data defect the register prevents, so only one is used here.
  const result = computeReuseSystemObligations(base({ requirements: requirements.filter((r) => r.id !== 'dup') }));
  assert.equal(result.partA.verdict, 1);
  assert.deepEqual(result.partA.unmetPoints, ['part_a_1_g_agreed_specifications']);
});

test('UNKNOWN: a missing statement is not "not met"', () => {
  const requirements = allMet('closed_loop').filter((r) => r.requirementPoint !== 'part_b_2_e_repair');
  const result = computeReuseSystemObligations(base({ requirements }));
  assert.equal(result.partB.verdict, null);
  assert.deepEqual(result.partB.unresolvedPoints, ['part_b_2_e_repair']);
  assert.equal(result.partA.verdict, 0, 'Part A is judged on its own');
});

test('a failure outranks an unknown in the same part (a recorded fact is not diluted)', () => {
  const requirements = allMet('closed_loop').filter((r) => r.requirementPoint !== 'part_b_2_e_repair' && r.requirementPoint !== 'part_b_2_f_fitness_for_purpose_inspection');
  requirements.push(requirement('part_b_2_f_fitness_for_purpose_inspection', false));
  assert.equal(computeReuseSystemObligations(base({ requirements })).partB.verdict, 1);
});

test('open loop without a system operator is exempt from (b)(i), (e), (f) and (h) even when not stated; a statement for an exempt point is ignored', () => {
  const requirements = allMet('open_loop').filter((r) => !['part_a_1_b_i_objectives_can_be_met', 'part_a_1_e_system_operator_controls', 'part_a_1_f_reporting_rules', 'part_a_1_h_fair_cost_benefit_distribution'].includes(r.requirementPoint));
  requirements.push(requirement('part_a_1_f_reporting_rules', false));
  const facts = [{ id: 'f1', supersedesId: null, hasSystemOperator: false, establishedBeforeEntryIntoForce: false, statedOn: stated }];
  const result = computeReuseSystemObligations(base({ system: { loopType: 'open_loop' }, facts, requirements }));
  assert.equal(result.partA.verdict, 0);
  assert.equal(result.points.find((p) => p.point === 'part_a_1_f_reporting_rules').status, 'EXEMPT');
  // Negative control: the same system WITH an operator is not exempt, and the statement against (f) counts.
  const withOperator = computeReuseSystemObligations(base({ system: { loopType: 'open_loop' }, facts: [{ ...facts[0], hasSystemOperator: true }], requirements }));
  assert.equal(withOperator.partA.verdict, 1);
  assert.ok(withOperator.partA.unmetPoints.includes('part_a_1_f_reporting_rules'));
});

test('an open loop system established before 11 February 2025 is also exempt from (a) and (b)(ii)', () => {
  assert.equal(pointExemption('part_a_1_a_governance_structure', { loopType: 'open_loop', establishedBeforeEntryIntoForce: true }), true);
  assert.equal(pointExemption('part_a_1_b_ii_equal_access_operators', { loopType: 'open_loop', establishedBeforeEntryIntoForce: true }), true);
  assert.equal(pointExemption('part_a_1_a_governance_structure', { loopType: 'open_loop', establishedBeforeEntryIntoForce: false, hasSystemOperator: false }), false, '(a) is not in the list for a system without operator');
  assert.equal(pointExemption('part_a_1_a_governance_structure', { loopType: 'closed_loop', establishedBeforeEntryIntoForce: true }), false, 'a closed loop system has no exemption');
  assert.equal(pointExemption('part_a_1_g_agreed_specifications', { loopType: 'open_loop', establishedBeforeEntryIntoForce: true, hasSystemOperator: false }), false, 'a point outside both lists is never exempt');
});

test('UNKNOWN: whether an exemption applies is not stated, so a "not met" statement for an exemptible point cannot decide', () => {
  const requirements = allMet('open_loop').filter((r) => r.requirementPoint !== 'part_a_1_e_system_operator_controls');
  requirements.push(requirement('part_a_1_e_system_operator_controls', false));
  const result = computeReuseSystemObligations(base({ system: { loopType: 'open_loop' }, facts: [], requirements }));
  assert.equal(result.partA.verdict, null);
  assert.ok(result.partA.unresolvedPoints.includes('part_a_1_e_system_operator_controls'));
  assert.equal(result.points.find((p) => p.point === 'part_a_1_e_system_operator_controls').reason, 'not_met_but_exemption_undecided');
});

test('a loop type that is not stated: point 2 and 3 are UNKNOWN with their own reason and Article 27(4) is UNKNOWN', () => {
  const result = computeReuseSystemObligations(base({ system: { loopType: null }, requirements: allMet('closed_loop') }));
  assert.equal(result.partA.verdict, null);
  assert.equal(result.closedLoopReturn, null);
  assert.equal(result.points.find((p) => p.point === 'part_a_3_a_participant_decides_on_reuse').reason, 'loop_type_not_stated');
});

test('Article 27(4): only closed loop systems; a statement of not met is a fact against the packaging', () => {
  const requirements = [...allMet('closed_loop').filter((r) => r.requirementPoint !== 'art_27_4_return_to_collection_points'), requirement('art_27_4_return_to_collection_points', false)];
  assert.equal(computeReuseSystemObligations(base({ requirements })).closedLoopReturn, 1);
  assert.equal(computeReuseSystemObligations(base({ requirements: allMet('closed_loop').concat(requirement('art_27_4_return_to_collection_points')) })).closedLoopReturn, 0);
  assert.equal(computeReuseSystemObligations(base({ system: { loopType: 'open_loop' }, requirements: allMet('open_loop') })).closedLoopReturn, null);
  assert.equal(computeAnnexViPoints({ loopType: 'open_loop', requirements: [] }).find((p) => p.point === 'art_27_4_return_to_collection_points').status, 'NOT_APPLICABLE');
});

test('a packaging not stated as reusable, or with no system stated, gets no verdict at all', () => {
  for (const reusable of [false, null]) {
    const result = computeReuseSystemObligations(base({ reusable }));
    assert.equal(result.partA.verdict, null);
    assert.equal(result.marketsWithoutIncentive.count, null);
    assert.equal(result.confirmations.count, null);
  }
  const noSystem = computeReuseSystemObligations(base({ system: null }));
  assert.equal(noSystem.systemStated, false);
  assert.equal(reuseSystemInputs(noSystem)['derived.reuseSystemMarketsWithoutIncentiveCount'], null);
});

test('Article 26(1): every Member State needs a system with an incentive; an existing system is deemed to comply', () => {
  const two = (rows, markets = ['DE', 'FR']) => computeReuseSystemObligations(base({ marketRows: rows, packagingMarkets: markets })).marketsWithoutIncentive;
  assert.equal(two([market('DE'), market('FR')]).count, 0);
  const failing = two([market('DE'), market('FR', { hasCollectionIncentive: false })]);
  assert.equal(failing.count, 1);
  assert.deepEqual(failing.countries, ['FR']);
  const unknown = two([market('DE')]);
  assert.equal(unknown.count, null);
  assert.deepEqual(unknown.undetermined, ['FR']);
  assert.equal(two([market('DE'), market('FR', { hasCollectionIncentive: false, usesExistingSystem: true })]).count, 0, 'making use of an existing system is deemed compliance');
  assert.equal(two([market('DE'), market('FR', { hasCollectionIncentive: null })]).count, null, 'a row that states neither is not a statement');
  // A fact against one State outranks an unknown for another.
  assert.equal(two([market('FR', { hasCollectionIncentive: false })]).count, 1);
});

test('Article 26(1): only Member States are judged; a market outside them, or none, gives UNKNOWN', () => {
  assert.equal(computeReuseSystemObligations(base({ packagingMarkets: ['NO', 'CH'] })).marketsWithoutIncentive.count, null);
  assert.equal(computeReuseSystemObligations(base({ packagingMarkets: [] })).marketsWithoutIncentive.count, null);
  assert.equal(computeReuseSystemObligations(base({ packagingMarkets: ['NO', 'DE'] })).marketsWithoutIncentive.count, 0);
});

test('Article 26(2) (review R1 W11): the duty is to request; a refusal or an answer awaited is shown, never counted against the manufacturer', () => {
  const result = (rows) => computeReuseSystemObligations(base({ confirmations: rows })).confirmations;
  assert.equal(result([confirmation('received'), confirmation('received')]).count, 0);
  assert.equal(result([confirmation('received'), confirmation('refused')]).count, 0, 'a refusal is not a manufacturer failure');
  assert.equal(result([confirmation('received'), confirmation('refused')]).refused, 1, 'but it is shown');
  assert.equal(result([confirmation('received'), confirmation('requested')]).count, 0, 'a request was made');
  assert.equal(result([]).count, null, 'no request recorded: unknown');
});

test('a correction replaces its original, and a statement dated after the assessment day is not read', () => {
  const original = requirement('part_b_2_e_repair', false, { id: 'orig' });
  const corrected = requirement('part_b_2_e_repair', true, { supersedesId: 'orig' });
  const others = allMet('closed_loop').filter((r) => r.requirementPoint !== 'part_b_2_e_repair');
  assert.equal(computeReuseSystemObligations(base({ requirements: [...others, original, corrected] })).partB.verdict, 0);
  const future = requirement('part_b_2_e_repair', true, { statedOn: '2027-01-01' });
  assert.equal(computeReuseSystemObligations(base({ requirements: [...others, future] })).partB.verdict, null);
});
