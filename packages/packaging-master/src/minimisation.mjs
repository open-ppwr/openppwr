// Article 10 and Annex IV of Regulation (EU) 2025/40: packaging minimisation.
//
// Official English text:
//
//   Article 10(1)  "By 1 January 2030, the manufacturer or importer shall ensure that the packaging placed on the market is
//                  designed so that its weight and volume is reduced to the minimum necessary to ensure its functionality
//                  [...]"
//   Article 10(2)  "[...] shall ensure that packaging which does not comply with the performance criteria set out in Annex IV
//                  of this Regulation and packaging with characteristics that aim only to increase the perceived volume of
//                  the product, including double walls, false bottoms and unnecessary layers, is not placed on the market,
//                  unless: (a) the packaging design is protected by a Community design [...] or by design rights [...] or its
//                  shape is a trademark [...], the design rights and trademarks are protected before 11 February 2025, and
//                  the application of the requirements under this Article would affect the packaging design in a way that it
//                  would alter its novelty or its individual character, or would affect the trademark in a way that the
//                  trademark is no longer capable of distinguishing the marked product from those of other undertakings; or
//                  (b) the packaged product or beverage benefits from a geographical indication protected under Union law
//                  [...] or is covered by a quality scheme as referred to in Regulation (EU) 2024/1143."
//   Article 10(4)  compliance "shall be demonstrated in the technical documentation referred to in Annex VII": (a) an
//                  explanation of the specifications, standards and conditions used; (b) per performance criterion, the design
//                  requirement that prevents further reduction; (c) any test results, studies or other sources.
//                  "For reusable packaging, the assessment [...] shall take into account the characteristics of reusable
//                  packaging, and in the first place the requirements set out in Article 11."
//   Annex IV       Part A: eight performance criteria. Part B: the assessment explained in the technical documentation, with at
//                  least (a) the outcome and the calculation of the minimum necessary weight and volume, with the variations
//                  between production batches; (b) per criterion, the design requirement, the method used to identify it and
//                  the reasons; "all reduction opportunities with a given packaging material shall be investigated";
//                  "substitution of one packaging material with another shall not be considered sufficient"; (c) test results,
//                  market research or studies.
//
// What the date of Article 10(2) is, is not clear from the text: paragraph 1 says "By 1 January 2030", paragraph 2 names no
// date, Article 71 applies the Regulation from 12 August 2026, and Article 70(1)(b) keeps Article 9(1) and (2) of Directive
// 94/62/EC (the essential requirements) in force until 31 December 2029. This file therefore gives no FAIL on the apparent
// feature before 1 January 2030 and the report to the owner carries the question as a legal one.
//
// No threshold appears anywhere in the text: the "harmonised standards" of Article 10(3) may give maximum weights and volumes
// later. Nothing here compares a weight or a volume with a limit. A completeness rule says whether the record is whole, and
// only a recorded apparent feature without an exception is a failure.

import { dateOnly, dayOf, statedBy, currentRows } from './reuse-systems.mjs';

export const MINIMISATION_CRITERIA = Object.freeze([
  'product_protection',
  'manufacturing_processes',
  'logistics',
  'packaging_functionality',
  'information_requirements',
  'hygiene_and_safety',
  'legal_requirements',
  'recycled_content_recyclability_reuse',
]);

// Article 10(2) as the first date on which the text certainly applies; see the note above.
export const ART_10_FAIL_NOT_BEFORE = '2030-01-01';
// Exception (a): "protected before 11 February 2025".
export const DESIGN_PROTECTION_CUTOFF = '2025-02-11';

const filled = (value) => typeof value === 'string' && value.trim().length > 0;

// Exception (a) of Article 10(2): the three limbs cumulatively.
//   true   protected, protected before 11 February 2025, and the requirements would alter the design or trademark
//   false  at least one limb is stated as not holding
//   null   no limb is false and at least one is not stated
export function exceptionA(assessment) {
  if (!assessment) return null;
  const protectedOn = dateOnly(assessment.designOrTrademarkProtectedOn ?? null);
  const limbs = [
    assessment.designOrTrademarkProtected ?? null,
    assessment.designOrTrademarkProtected === false ? false : (protectedOn === null ? null : protectedOn < DESIGN_PROTECTION_CUTOFF),
    assessment.requirementsWouldAlterDesignOrTrademark ?? null,
  ];
  if (limbs.some((limb) => limb === false)) return false;
  if (limbs.every((limb) => limb === true)) return true;
  return null;
}

// Exception (b): a geographical indication or a quality scheme.
export const exceptionB = (assessment) => (assessment ? (assessment.geographicalIndicationOrQualityScheme ?? null) : null);

// Whether the recorded feature that "aims only to increase the perceived volume" stands without an exception.
//   state 'none'        no such feature is stated
//         'excepted'    the feature is stated and exception (a) or (b) holds
//         'unexcepted'  the feature is stated and both exceptions are stated not to hold
//         null          not decidable (feature or exception facts not stated)
export function computeApparentVolumeFeature({ assessment = null, at = new Date() } = {}) {
  const day = dayOf(at);
  const a = exceptionA(assessment);
  const b = exceptionB(assessment);
  const feature = assessment?.perceivedVolumeFeature ?? null;
  let state = null;
  if (feature === false) state = 'none';
  else if (feature === true) {
    if (a === true || b === true) state = 'excepted';
    else if (a === false && b === false) state = 'unexcepted';
  }
  const beforeDate = day < ART_10_FAIL_NOT_BEFORE;
  let count = null;
  if (state === 'none' || state === 'excepted') count = 0;
  else if (state === 'unexcepted') count = beforeDate ? null : 1;
  return { state, exceptionA: a, exceptionB: b, count, reason: state === 'unexcepted' && beforeDate ? 'art_10_2_application_date_unresolved' : null };
}

// Annex IV, Part B: two statements an operator can record about a criterion that are themselves the finding, whatever else is missing.
//   "all reduction opportunities with a given packaging material shall be investigated"   -> recorded as not investigated
//   "substitution of one packaging material with another shall not be considered sufficient" -> reduction rests on substitution alone
// A count of rows the operator states in these terms, read from the criteria of an assessment that stands on the day. It needs no file and no
// complete record: a statement is a fact. null when no assessment stands or no criterion row exists; 0 only when all eight criteria are
// recorded and none of them says so; a number of 1 or more as soon as one row says so (a gap in the other criteria does not hide it).
export function computeMinimisationShortfalls({ assessment = null, criteria = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const on = dateOnly(assessment?.assessedOn ?? null);
  const none = { reductionNotInvestigatedCount: null, materialSubstitutionOnlyCount: null };
  if (!assessment || on === null || on > day) return none;
  const rows = statedBy(criteria, day).filter((row) => MINIMISATION_CRITERIA.includes(row.criterion));
  if (!rows.length) return none;
  const count = (field, bad, good) => {
    const unmet = rows.filter((row) => row[field] === bad).length;
    if (unmet > 0) return unmet;
    return MINIMISATION_CRITERIA.every((criterion) => rows.some((row) => row.criterion === criterion && row[field] === good)) ? 0 : null;
  };
  return {
    reductionNotInvestigatedCount: count('reductionOpportunitiesInvestigated', false, true),
    materialSubstitutionOnlyCount: count('reliesOnMaterialSubstitutionOnly', true, false),
  };
}

// Completeness of the record against Annex IV Part B and Article 10(4). `complete` is true or null, never false: an
// incomplete record is UNKNOWN, not a failure, and `missing` names what is absent so that a gap can say it.
//   acceptedEvidenceIds  the files that belong to THIS packaging and are accepted, clean and unexpired on the day. When given (an array or a Set),
//                        a file named by the assessment counts only if it is in it: a file of another packaging, a rejected or an expired one
//                        is not evidence for this record. When omitted the caller has not checked, and any named file counts as before.
export function computeMinimisationCompleteness({ assessment = null, criteria = [], reusable = null, acceptedEvidenceIds = null, at = new Date() } = {}) {
  const day = dayOf(at);
  const stated = assessment && (dateOnly(assessment.assessedOn) ?? '9999') <= day ? assessment : null;
  if (!stated) return { assessmentStated: false, complete: null, missing: ['assessment'], criteriaMissing: [...MINIMISATION_CRITERIA], substitutionOnly: [] };
  const missing = [];
  if (stated.minimumWeightG === null || stated.minimumWeightG === undefined) missing.push('minimum_weight');
  if (stated.minimumVolumeCm3 === null || stated.minimumVolumeCm3 === undefined) missing.push('minimum_volume');
  if (!filled(stated.calculationDescription)) missing.push('calculation');
  if (!filled(stated.batchVariationDescription)) missing.push('batch_variation');
  if (!filled(stated.assessmentMethodDescription)) missing.push('method_and_standards');
  const accepted = acceptedEvidenceIds === null || acceptedEvidenceIds === undefined ? null : new Set(acceptedEvidenceIds);
  if (!stated.evidenceId || (accepted !== null && !accepted.has(stated.evidenceId))) missing.push('evidence');
  if (reusable === true && stated.reusableArt11TakenIntoAccount !== true) missing.push('reusable_art_11');
  const byCriterion = new Map(currentRows(criteria).map((row) => [row.criterion, row]));
  const criteriaMissing = [];
  const substitutionOnly = [];
  for (const criterion of MINIMISATION_CRITERIA) {
    const row = byCriterion.get(criterion);
    const whole = row && filled(row.designRequirementDescription) && filled(row.identificationMethodDescription)
      && filled(row.reasonsDescription) && row.reductionOpportunitiesInvestigated === true && row.reliesOnMaterialSubstitutionOnly === false;
    if (row && row.reliesOnMaterialSubstitutionOnly === true) substitutionOnly.push(criterion);
    if (!whole) criteriaMissing.push(criterion);
  }
  if (criteriaMissing.length) missing.push('criteria');
  return { assessmentStated: true, complete: missing.length === 0 ? true : null, missing, criteriaMissing, substitutionOnly };
}

// Everything a rule reads, with the informational difference between the packaging's own mass or volume and the minimum the
// operator calculated. The difference is a number for the reader, never an input of a check.
export function computeMinimisation({ assessment = null, criteria = [], reusable = null, packagingMassG = null, packagingVolumeCm3 = null, acceptedEvidenceIds = null, at = new Date() } = {}) {
  const day = dayOf(at);
  const current = statedBy(assessment ? [assessment] : [], day, 'assessedOn')[0] ?? null;
  const completeness = computeMinimisationCompleteness({ assessment: current, criteria, reusable, acceptedEvidenceIds, at });
  const feature = computeApparentVolumeFeature({ assessment: current, at });
  const excess = (actual, minimum) => (actual === null || actual === undefined || minimum === null || minimum === undefined ? null : Number((Number(actual) - Number(minimum)).toFixed(3)));
  return {
    ...completeness,
    apparentFeature: feature,
    shortfalls: computeMinimisationShortfalls({ assessment: current, criteria, at }),
    weightExcessG: excess(packagingMassG, current?.minimumWeightG),
    volumeExcessCm3: excess(packagingVolumeCm3, current?.minimumVolumeCm3),
  };
}

export function minimisationInputs(result) {
  return {
    'derived.minimisationAssessmentComplete': result.complete,
    'derived.minimisationMissingElements': result.complete === true ? [] : result.missing,
    'derived.minimisationApparentFeatureUnexceptedCount': result.apparentFeature.count,
    'derived.minimisationReductionNotInvestigatedCount': result.shortfalls?.reductionNotInvestigatedCount ?? null,
    'derived.minimisationMaterialSubstitutionOnlyCount': result.shortfalls?.materialSubstitutionOnlyCount ?? null,
  };
}
