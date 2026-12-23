// Articles 26 and 27 and Annex VI, Parts A and B, of Regulation (EU) 2025/40: what an operator states about the re-use
// system a reusable packaging circulates in, and what can and cannot be concluded from it.
//
// Official English text (Official Journal L, 2025/40, 22.1.2025):
//
//   Article 26(1)  "Economic operators who make reusable packaging available on the territory of a Member State for the
//                  first time shall ensure that a system is in place in that Member State for the re-use of that packaging
//                  which includes an incentive to ensure the collection of that packaging and which meets the requirements
//                  laid down in Annex VI. Those economic operators shall be considered to comply with this paragraph where
//                  they make use of existing re-use systems that are already in place in the Member States."
//   Article 26(2)  "[...] the manufacturer shall request the relevant written confirmations from system participants set
//                  out in Annex VI."
//   Article 27(1)  participate in one or more re-use systems that comply with Part A of Annex VI;
//   Article 27(2)  reconditioning "in accordance with Part B of Annex VI prior to offering it again for use by end users";
//   Article 27(4)  closed loop systems: "required to return the packaging to one or more of the collection points".
//   Annex VI, Part A, point 1, last two subparagraphs: "The open loop systems which do not have a system operator shall be
//                  exempt from points (b)(i), (e), (f) and (h). Open loop systems established prior to the entry into
//                  force of this Regulation shall be exempt from the requirements under points (a), (b)(i) and (ii), (e),
//                  (f) and (h)."  The Regulation entered into force on 11 February 2025 (twentieth day after publication).
//
// What this file does not do. It judges nothing about whether a system really meets a point: the operator states it
// ("met" or "not met") and this file counts the statements. Point 1(c) of Part A refers to the minimum number of rotations
// "set out in the delegated act adopted pursuant to Article 11(2)", which does not exist; that point is never decided
// here, whatever was stated for it. A missing statement is UNKNOWN (null), never "not met".
//
// The result of a count is shared by every rule that reads it: a number >= 1 is a recorded fact against the packaging
// (FAIL), 0 is a complete and favourable record (PASS), and null is "cannot be decided" (UNKNOWN).

import { EU_MEMBER_STATES } from './index.mjs';

// ---------------------------------------------------------------------------------------------------------
// Shared helpers of the four modules written for the re-use and minimisation registers.

export function currentRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const replaced = new Set(list.map((row) => row?.supersedesId ?? null).filter(Boolean));
  return list.filter((row) => row && !replaced.has(row.id));
}

export function dateOnly(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.valueOf())) return null;
    const pad = (n) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

export function dayOf(at) {
  const instant = at instanceof Date ? at : new Date(at);
  return Number.isNaN(instant.valueOf()) ? new Date().toISOString().slice(0, 10) : instant.toISOString().slice(0, 10);
}

// Rows the operator had stated on the assessment day: a statement dated later is not a statement about that day.
export function statedBy(rows, day, field = 'statedOn') {
  return currentRows(rows).filter((row) => {
    const on = dateOnly(row?.[field] ?? null);
    return on !== null && on <= day;
  });
}

// The unit of every count the rules read: a number >= 1 is a fact against the packaging, 0 is a complete favourable
// record, null cannot be decided. `unmet` counts recorded facts, `unresolved` the things that could not be established.
export const verdictCount = (unmet, unresolved) => (unmet > 0 ? unmet : (unresolved > 0 ? null : 0));

export const ENTRY_INTO_FORCE = '2025-02-11';

// ---------------------------------------------------------------------------------------------------------
// The points of Annex VI that a system states, and which kind of system each belongs to.

export const REUSE_REQUIREMENT_POINTS = Object.freeze([
  // Part A, point 1: all re-use systems.
  'part_a_1_a_governance_structure',
  'part_a_1_b_i_objectives_can_be_met',
  'part_a_1_b_ii_equal_access_operators',
  'part_a_1_b_iii_equal_access_end_users',
  'part_a_1_c_minimum_rotations',
  'part_a_1_d_i_packaging_types_and_design',
  'part_a_1_d_ii_products_intended',
  'part_a_1_d_iii_handling_terms',
  'part_a_1_d_iv_reconditioning_requirements',
  'part_a_1_d_v_collection_requirements',
  'part_a_1_d_vi_storage_requirements',
  'part_a_1_d_vii_filling_requirements',
  'part_a_1_d_viii_collection_incentives',
  'part_a_1_d_ix_fair_access_rules',
  'part_a_1_e_system_operator_controls',
  'part_a_1_f_reporting_rules',
  'part_a_1_g_agreed_specifications',
  'part_a_1_h_fair_cost_benefit_distribution',
  'part_a_1_i_epr_for_waste',
  // Part A, point 2: closed loop systems.
  'part_a_2_a_reverse_logistics',
  'part_a_2_b_collection_reconditioning_redistribution',
  'part_a_2_c_take_back_from_collection_point',
  // Part A, point 3: open loop systems.
  'part_a_3_a_participant_decides_on_reuse',
  'part_a_3_b_collection_reconditioning_redistribution_available',
  'part_a_3_c_reconditioning_meets_part_b',
  // Part B: reconditioning (point 3 of Part B, "where necessary", is a condition and not stated as a point).
  'part_b_1_no_risk_and_minimised_impact',
  'part_b_2_a_condition_assessment',
  'part_b_2_b_removal_of_damaged_components',
  'part_b_2_c_conveyance_to_recovery',
  'part_b_2_d_cleaning_and_washing',
  'part_b_2_e_repair',
  'part_b_2_f_fitness_for_purpose_inspection',
  'part_b_4_meets_health_and_safety_requirements',
  // Article 27(4): not a point of Annex VI.
  'art_27_4_return_to_collection_points',
]);

const PART_A_GENERAL = REUSE_REQUIREMENT_POINTS.filter((point) => point.startsWith('part_a_1_'));
const PART_A_CLOSED = REUSE_REQUIREMENT_POINTS.filter((point) => point.startsWith('part_a_2_'));
const PART_A_OPEN = REUSE_REQUIREMENT_POINTS.filter((point) => point.startsWith('part_a_3_'));
const PART_B = REUSE_REQUIREMENT_POINTS.filter((point) => point.startsWith('part_b_'));

// The point that waits for a delegated act: Annex VI Part A point 1(c) and Article 11(2).
export const ACT_DEPENDENT_POINTS = Object.freeze({ part_a_1_c_minimum_rotations: 'act_art_11_2_not_adopted' });

const EXEMPT_WITHOUT_OPERATOR = Object.freeze([
  'part_a_1_b_i_objectives_can_be_met', 'part_a_1_e_system_operator_controls', 'part_a_1_f_reporting_rules', 'part_a_1_h_fair_cost_benefit_distribution',
]);
const EXEMPT_ESTABLISHED_BEFORE = Object.freeze([
  'part_a_1_a_governance_structure', 'part_a_1_b_i_objectives_can_be_met', 'part_a_1_b_ii_equal_access_operators',
  'part_a_1_e_system_operator_controls', 'part_a_1_f_reporting_rules', 'part_a_1_h_fair_cost_benefit_distribution',
]);

export function partOf(point) {
  if (point.startsWith('part_a_')) return 'part_a';
  if (point.startsWith('part_b_')) return 'part_b';
  return 'art_27_4';
}

// Whether a point of point 1 is exempt for this system: true / false / null (the facts that decide it are not stated).
// Only open loop systems have exemptions; a closed loop system has none, and a system whose loop type is not stated may
// still turn out to be an open loop one.
export function pointExemption(point, { loopType = null, hasSystemOperator = null, establishedBeforeEntryIntoForce = null } = {}) {
  const exemptible = EXEMPT_WITHOUT_OPERATOR.includes(point) || EXEMPT_ESTABLISHED_BEFORE.includes(point);
  if (!exemptible) return false;
  if (loopType === 'closed_loop') return false;
  const without = EXEMPT_WITHOUT_OPERATOR.includes(point);
  const before = EXEMPT_ESTABLISHED_BEFORE.includes(point);
  // Each exemption: true (applies), false (does not), null (not decidable yet).
  const byOperator = !without ? false : (loopType === null ? null : (hasSystemOperator === false ? true : (hasSystemOperator === true ? false : null)));
  const byAge = !before ? false : (loopType === null ? null : (establishedBeforeEntryIntoForce === true ? true : (establishedBeforeEntryIntoForce === false ? false : null)));
  if (byOperator === true || byAge === true) return true;
  if (byOperator === null || byAge === null) return null;
  return false;
}

// The points a system of this loop type has to state under Part A and Part B. A loop type that is not stated yields the
// general points only, and `loopSpecificUnresolved` tells the caller that point 2 or 3 cannot be chosen.
export function requiredPoints(loopType) {
  const specific = loopType === 'closed_loop' ? PART_A_CLOSED : (loopType === 'open_loop' ? PART_A_OPEN : []);
  return { partA: [...PART_A_GENERAL, ...specific], partB: [...PART_B], loopSpecificUnresolved: loopType !== 'closed_loop' && loopType !== 'open_loop' };
}

// Statuses of every point of one system. `requirements` are the rows of the register (migration 070), `facts` the current
// row of the system facts, `at` the assessment day.
//
//   MET / NOT_MET   the operator's statement
//   EXEMPT          Annex VI Part A point 1 exempts this kind of system from the point (the statement, if any, is ignored)
//   UNKNOWN         no statement, or the exemption cannot be decided, or the point waits for an act (reason says which)
//   NOT_APPLICABLE  the point belongs to the other loop type
export function computeAnnexViPoints({ loopType = null, facts = null, requirements = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const stated = statedBy(requirements, day);
  const byPoint = new Map(stated.map((row) => [row.requirementPoint, row]));
  const exemptionFacts = {
    loopType: loopType ?? null,
    hasSystemOperator: facts?.hasSystemOperator ?? null,
    establishedBeforeEntryIntoForce: facts?.establishedBeforeEntryIntoForce ?? null,
  };
  const wanted = requiredPoints(loopType);
  const points = [];
  for (const point of REUSE_REQUIREMENT_POINTS) {
    const row = byPoint.get(point) ?? null;
    const record = (status, reason = null) => points.push({ point, part: partOf(point), status, reason, statedMet: row ? row.isMet : null });
    if (point === 'art_27_4_return_to_collection_points') {
      if (loopType === 'open_loop') { record('NOT_APPLICABLE', 'closed_loop_only'); continue; }
      if (loopType === null) { record('UNKNOWN', 'loop_type_not_stated'); continue; }
      if (!row) { record('UNKNOWN', 'not_stated'); continue; }
      record(row.isMet ? 'MET' : 'NOT_MET');
      continue;
    }
    if (point in ACT_DEPENDENT_POINTS) { record('UNKNOWN', ACT_DEPENDENT_POINTS[point]); continue; }
    const inA = wanted.partA.includes(point);
    const inB = wanted.partB.includes(point);
    if (!inA && !inB) {
      // A point 2 or 3 point of the other loop type, or a point that cannot be chosen yet.
      if (loopType === null) record('UNKNOWN', 'loop_type_not_stated');
      else record('NOT_APPLICABLE', loopType === 'closed_loop' ? 'open_loop_only' : 'closed_loop_only');
      continue;
    }
    const exemption = inA ? pointExemption(point, exemptionFacts) : false;
    if (exemption === true) { record('EXEMPT', 'annex_vi_part_a_point_1_exemption'); continue; }
    if (!row) { record('UNKNOWN', exemption === null ? 'not_stated_and_exemption_undecided' : 'not_stated'); continue; }
    if (row.isMet) { record('MET'); continue; }
    // A recorded "not met" stands only where no exemption could remove the point.
    if (exemption === null) record('UNKNOWN', 'not_met_but_exemption_undecided');
    else record('NOT_MET');
  }
  return points;
}

function partVerdict(points, part) {
  const inPart = points.filter((item) => item.part === part && item.status !== 'NOT_APPLICABLE' && !(item.point in ACT_DEPENDENT_POINTS));
  const unmet = inPart.filter((item) => item.status === 'NOT_MET');
  const unresolved = inPart.filter((item) => item.status === 'UNKNOWN');
  return { unmetCount: unmet.length, unmetPoints: unmet.map((item) => item.point), unresolvedPoints: unresolved.map((item) => item.point), verdict: verdictCount(unmet.length, unresolved.length) };
}

// Article 26(1): the Member States where the packaging is made available and a system with an incentive is in place.
function computeMarketCoverage({ markets = [], rows = [], day }) {
  const countries = [...new Set((Array.isArray(markets) ? markets : []).filter((code) => EU_MEMBER_STATES.includes(code)))].sort();
  if (!countries.length) return { countries, uncovered: [], undetermined: [], count: null };
  const byCountry = new Map(statedBy(rows, day).map((row) => [row.countryCode, row]));
  const uncovered = [];
  const undetermined = [];
  for (const country of countries) {
    const row = byCountry.get(country);
    if (!row) { undetermined.push(country); continue; }
    // "Considered to comply [...] where they make use of existing re-use systems", otherwise the incentive decides.
    if (row.usesExistingSystem === true || row.hasCollectionIncentive === true) continue;
    if (row.hasCollectionIncentive === false) uncovered.push(country);
    else undetermined.push(country);
  }
  return { countries, uncovered, undetermined, count: verdictCount(uncovered.length, undetermined.length) };
}

// Article 26(2): the written confirmations of the system participants.
function computeConfirmations({ rows = [], day }) {
  const stated = currentRows(rows).filter((row) => { const on = dateOnly(row.requestedOn); return on !== null && on <= day; });
  const refused = stated.filter((row) => row.confirmationStatus === 'refused').length;
  const pending = stated.filter((row) => row.confirmationStatus === 'requested').length;
  const received = stated.filter((row) => row.confirmationStatus === 'received').length;
  // The duty is to REQUEST the confirmations ("the manufacturer shall request the relevant written confirmations"), not to obtain them: a
  // participant's refusal, or an answer still awaited, is a fact to show and not a breach by the manufacturer. The count is 0 once a request is
  // recorded and null (UNKNOWN) while none is, so this input never answers FAIL.
  return { recorded: stated.length, received, pending, refused, count: stated.length === 0 ? null : 0 };
}

// Everything a rule reads about the system of one packaging.
//
//   reusable      the packaging's own statement (`packaging.reusable`); anything other than true leaves every value null,
//                 because the rules apply to reusable packaging and say so in their applicability
//   system        the current row of `reuse_systems` the packaging's declaration names, or null when none is stated
//   facts         current system facts, markets / requirements / confirmations the current rows of 070
//   packagingMarkets  the Member States where the packaging is made available on the assessment day
export function computeReuseSystemObligations({ reusable = null, system = null, facts = null, marketRows = [], requirements = [], confirmations = [], packagingMarkets = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const empty = {
    systemStated: system !== null, loopType: system?.loopType ?? null, points: [],
    marketsWithoutIncentive: { countries: [], undetermined: [], count: null }, confirmations: { recorded: 0, received: 0, pending: 0, refused: 0, count: null },
    partA: { unmetCount: 0, unmetPoints: [], unresolvedPoints: [], verdict: null }, partB: { unmetCount: 0, unmetPoints: [], unresolvedPoints: [], verdict: null },
    closedLoopReturn: null, pendingActPoints: [],
  };
  if (reusable !== true || system === null) return empty;
  const loopType = system.loopType ?? null;
  const currentFacts = statedBy(facts ?? [], day)[0] ?? null;
  const points = computeAnnexViPoints({ loopType, facts: currentFacts, requirements, at });
  const coverage = computeMarketCoverage({ markets: packagingMarkets, rows: marketRows, day });
  const returnPoint = points.find((item) => item.point === 'art_27_4_return_to_collection_points');
  let closedLoopReturn = null;
  if (loopType === 'closed_loop') closedLoopReturn = returnPoint.status === 'NOT_MET' ? 1 : (returnPoint.status === 'MET' ? 0 : null);
  return {
    systemStated: true, loopType, points,
    marketsWithoutIncentive: { countries: coverage.uncovered, undetermined: coverage.undetermined, count: coverage.count },
    confirmations: computeConfirmations({ rows: confirmations, day }),
    partA: partVerdict(points, 'part_a'),
    partB: partVerdict(points, 'part_b'),
    closedLoopReturn,
    pendingActPoints: points.filter((item) => item.point in ACT_DEPENDENT_POINTS).map((item) => ({ point: item.point, reason: item.reason })),
  };
}

// The inputs the K1 rules `PPWR-ART26-*` and `PPWR-ART27-*` of `docs/examples/ppwr-k1-rule-package.json` declares. Names follow the `derived.` namespace.
export function reuseSystemInputs(result) {
  return {
    'derived.reuseSystemLoopType': result.loopType ?? null,
    'derived.reuseSystemMarketsWithoutIncentiveCount': result.marketsWithoutIncentive.count,
    'derived.reuseSystemMarketsWithoutIncentive': result.marketsWithoutIncentive.count === null ? null : result.marketsWithoutIncentive.countries,
    'derived.reuseSystemConfirmationsOutstandingCount': result.confirmations.count,
    'derived.reuseSystemPartAUnmetCount': result.partA.verdict,
    'derived.reuseSystemPartBUnmetCount': result.partB.verdict,
    'derived.reuseSystemClosedLoopReturnUnmetCount': result.closedLoopReturn,
  };
}
