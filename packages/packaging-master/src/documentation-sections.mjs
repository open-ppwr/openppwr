// SPDX-License-Identifier: Apache-2.0
//
// The sections of the technical documentation that four provisions of Regulation (EU) 2025/40 name, built from data the registers already
// hold (review R1b / workstream RULES3, point 2):
//
//   Article 10(4)   packaging minimisation: the explanation of the specifications and standards used (point (a)), the design requirements per
//                   criterion that prevent a further reduction (point (b)), the test results, studies or other sources (point (c));
//   Article 11(3)   reusable packaging: compliance with the conditions of Article 11(1), points (a) to (i), "shall be demonstrated in the
//                   technical information concerning the packaging referred to in Annex VII";
//   Article 14      environmental claims: compliance with the two requirements "shall be demonstrated in the technical documentation";
//   Article 26(2)   reuse system: "the description of the system's compliance with requirements pursuant to paragraph 1 shall be drawn up as
//                   part of the technical documentation on reusable packaging".
//
// One function per provision. Each returns the elements the provision names, each as PROVIDED or MISSING, and a verdict that follows the rule of
// the whole package (a missing record is not a fact):
//
//   null    no record exists for the provision, or a record exists and an element the provision names is not recorded (no file, an expired or
//           unreviewed file, an empty description): the gap is named in `missing` and the rule is UNKNOWN. An element that is not recorded is not a
//           fact, and data that was correct under 1.2.0 (where these fields were optional) must not turn into a failure after an update (review R1c, B1)
//   true    a record exists and every element is present
//
// No function here returns false: the Regulation asks for the demonstration, and a demonstration that has not been recorded yet is open, never a
// breach found by the product. A failure needs a fact the operator states (as with Article 11(1), where a condition stated as not met is the
// finding of that rule).
//
// The functions are pure: the rows are camel-case objects as the `*_current` views give them, `acceptedEvidenceIds` is the set of files that belong to
// the packaging and are clean, accepted, unexpired and not replaced on the day (null = the caller did not check, and any named file counts).

import { MINIMISATION_CRITERIA, computeMinimisationShortfalls } from './minimisation.mjs';
import { ACT_DEPENDENT_POINTS, computeAnnexViPoints, currentRows, dateOnly, dayOf, statedBy } from './reuse-systems.mjs';

const filled = (value) => typeof value === 'string' && value.trim().length > 0;
const usable = (evidenceId, accepted) => Boolean(evidenceId) && (accepted === null || accepted === undefined || new Set(accepted).has(evidenceId));
const element = (id, ref, present, extra = {}) => ({ id, ref, status: present ? 'PROVIDED' : 'MISSING', ...extra });
const verdictOf = (recordExists, elements) => (recordExists && elements.every((entry) => entry.status === 'PROVIDED') ? true : null);

export const REUSE_CONDITION_KINDS = Object.freeze([
  'art_11_1_a_reuse_objective', 'art_11_1_b_rotations_designed', 'art_11_1_c_health_safety_hygiene', 'art_11_1_d_emptied_without_damage',
  'art_11_1_e_refill_keeps_quality_and_safety', 'art_11_1_f_reconditioning_annex_vi_part_b', 'art_11_1_g_labels_and_information',
  'art_11_1_h_handling_without_risk', 'art_11_1_i_recyclable_art_6',
]);

// Article 10(4), points (a) to (c).
export function computeMinimisationDocumentation({ assessment = null, criteria = [], acceptedEvidenceIds = null, at = new Date() } = {}) {
  const day = dayOf(at);
  const assessedOn = dateOnly(assessment?.assessedOn ?? null);
  const stated = assessment && assessedOn !== null && assessedOn <= day ? assessment : null;
  const byCriterion = new Map(currentRows(criteria).map((row) => [row.criterion, row]));
  const criteriaMissing = MINIMISATION_CRITERIA.filter((criterion) => !filled(byCriterion.get(criterion)?.designRequirementDescription));
  const elements = [
    element('a', 'Article 10(4), point (a)', Boolean(stated) && filled(stated.assessmentMethodDescription)),
    element('b', 'Article 10(4), point (b)', Boolean(stated) && criteriaMissing.length === 0, { criteriaMissing: stated ? criteriaMissing : [...MINIMISATION_CRITERIA] }),
    element('c', 'Article 10(4), point (c)', Boolean(stated) && (filled(stated.testResultsDescription) || usable(stated.evidenceId, acceptedEvidenceIds))),
  ];
  // Annex IV, Part B (the content Article 10(4) points to): a statement that the reduction opportunities were not investigated, or that the
  // reduction rests on a substitution of material alone, is a recorded shortfall. The documentation is then not a demonstration of compliance,
  // so the verdict of the second input never reads PASS beside it.
  const shortfalls = stated ? computeMinimisationShortfalls({ assessment: stated, criteria, at }) : { reductionNotInvestigatedCount: null, materialSubstitutionOnlyCount: null };
  const shortfallRecorded = (shortfalls.reductionNotInvestigatedCount ?? 0) > 0 || (shortfalls.materialSubstitutionOnlyCount ?? 0) > 0;
  const complete = verdictOf(Boolean(stated), elements);
  return { recordStated: Boolean(stated), elements, complete, shortfallRecorded, completeWithoutShortfall: complete === true && !shortfallRecorded ? true : null };
}

// Article 11(3): each condition of Article 11(1) that the operator states as met is demonstrated by a document of the packaging. A condition stated
// as not met is a finding of the rule on Article 11(1), not of this one; a condition with no record leaves the verdict open (null) unless another
// recorded condition is already shown to lack its document.
export function computeReuseConditionsDocumentation({ conditions = [], reusable = null, acceptedEvidenceIds = null, at = new Date() } = {}) {
  if (reusable !== true) return { recordStated: false, elements: [], complete: null };
  const day = dayOf(at);
  const byKind = new Map(statedBy(conditions, day).map((row) => [row.conditionKind, row]));
  const elements = REUSE_CONDITION_KINDS.map((kind) => {
    const row = byKind.get(kind);
    return element(kind, `Article 11(1), point (${kind.split('_')[3]})`, Boolean(row) && row.conditionMet === true && usable(row.evidenceId, acceptedEvidenceIds), { recorded: Boolean(row), met: row ? row.conditionMet : null });
  });
  const lacking = elements.filter((entry) => entry.recorded && entry.met === true && entry.status === 'MISSING');
  const allRecordedMet = elements.every((entry) => entry.recorded && entry.met === true);
  // A condition stated as met whose document is missing, or a condition not yet recorded, leaves the verdict open: the file is a gap, not a fact.
  const complete = !lacking.length && allRecordedMet ? true : null;
  return { recordStated: byKind.size > 0, elements, complete };
}

// Article 14, second paragraph: every environmental claim in force carries the figures the two requirements need to be demonstrated (the minimum
// it exceeds, the criterion or method, the scope of point (b)) and the document that shows them.
export function computeClaimsDocumentation({ claims = [], acceptedEvidenceIds = null } = {}) {
  const scopes = ['packaging_unit', 'part_of_packaging_unit', 'all_packaging_of_operator'];
  const elements = [];
  for (const [index, claim] of claims.entries()) {
    const id = claim.id ?? String(index);
    elements.push(element(`${id}:minimum`, 'Article 14, point (a)', filled(claim.minimumRequirementReference), { claimId: id }));
    elements.push(element(`${id}:method`, 'Article 14, point (a)', filled(claim.criterionOrMethodReference), { claimId: id }));
    elements.push(element(`${id}:scope`, 'Article 14, point (b)', scopes.includes(claim.scope), { claimId: id }));
    elements.push(element(`${id}:evidence`, 'Article 14, second paragraph', usable(claim.evidenceId, acceptedEvidenceIds), { claimId: id }));
  }
  return { recordStated: claims.length > 0, claimCount: claims.length, elements, complete: verdictOf(claims.length > 0, elements) };
}

// Article 26(2): the description of the system's compliance. It is drawn up from the statements of the system: for each Member State where the
// packaging is made available, the incentive (or the use of an existing system), and for each point of Annex VI that the operator states as met,
// the basis of the statement. A point or a market with no statement, or a stated one without its description, leaves the verdict open (null).
export function computeReuseSystemDescription({ reusable = null, system = null, facts = null, marketRows = [], requirements = [], packagingMarkets = [], at = new Date() } = {}) {
  if (reusable !== true || system === null) return { recordStated: false, elements: [], complete: null };
  const day = dayOf(at);
  const currentFacts = statedBy(facts ?? [], day)[0] ?? null;
  const points = computeAnnexViPoints({ loopType: system.loopType ?? null, facts: currentFacts, requirements, at });
  const byPoint = new Map(statedBy(requirements, day).map((row) => [row.requirementPoint, row]));
  const marketByCountry = new Map(statedBy(marketRows, day).map((row) => [row.countryCode, row]));
  const elements = [];
  let unresolved = 0;
  for (const point of points) {
    // Only the points of Annex VI; a point that waits for an act of the Commission (Article 11(2)) and Article 27(4) are not part of this description.
    if (point.status === 'NOT_APPLICABLE' || point.status === 'EXEMPT' || point.point in ACT_DEPENDENT_POINTS || !/^part_[ab]$/u.test(point.part)) continue;
    const row = byPoint.get(point.point);
    if (!row) { unresolved += 1; continue; }
    if (point.status === 'MET') elements.push(element(point.point, 'Article 26(2), Annex VI', filled(row.basisDescription), { part: point.part }));
  }
  for (const country of [...new Set(packagingMarkets)].sort()) {
    const row = marketByCountry.get(country);
    if (!row) { unresolved += 1; continue; }
    if (row.usesExistingSystem === true) { elements.push(element(`market:${country}`, 'Article 26(1) and (2)', true, { country })); continue; }
    if (row.hasCollectionIncentive === true) elements.push(element(`market:${country}`, 'Article 26(1) and (2)', filled(row.incentiveDescription), { country }));
    else unresolved += 1;
  }
  const lacking = elements.some((entry) => entry.status === 'MISSING');
  const complete = !lacking && elements.length > 0 && unresolved === 0 ? true : null;
  return { recordStated: elements.length > 0, elements, complete };
}

// The four inputs the rules of Articles 10(4), 11(3), 14 and 26(2) read, and the lists the document names.
export function documentationInputs({ minimisation, reuseConditions, claims, reuseSystem }) {
  const missing = (result) => (result.complete === true ? [] : result.elements.filter((entry) => entry.status === 'MISSING').map((entry) => entry.id));
  return {
    'derived.minimisationDocumentationComplete': minimisation.complete,
    'derived.minimisationDocumentationWithoutShortfall': 'completeWithoutShortfall' in minimisation ? minimisation.completeWithoutShortfall : minimisation.complete,
    'derived.minimisationDocumentationMissing': [...missing(minimisation), ...(minimisation.shortfallRecorded ? ['annex_iv_shortfall_recorded'] : [])],
    'derived.reuseConditionsDocumentationComplete': reuseConditions.complete,
    'derived.reuseConditionsDocumentationMissing': missing(reuseConditions),
    'derived.environmentalClaimsRecordedCount': claims.claimCount,
    'derived.environmentalClaimsDocumentationComplete': claims.complete,
    'derived.environmentalClaimsDocumentationMissing': missing(claims),
    'derived.reuseSystemDescriptionComplete': reuseSystem.complete,
    'derived.reuseSystemDescriptionMissing': missing(reuseSystem),
  };
}
