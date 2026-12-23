// Statements, exclusions and notifications the K1 rules read, as pure calculations over what an operator stated
// (migrations 077 and 078). Convention of the package: a missing statement is null, never false; a statement of `false` is a
// recorded fact; nothing is concluded from the packaging itself.
//
//   * packaging_statements           one yes-or-no statement per packaging and provision (Articles 12, 15(7), 18(4), 24(4), 35, 36(2), 39(2))
//   * annex_vii_element_exclusions   an Annex VII element stated not to apply, with the reason
//   * innovative_packaging_notifications   Article 6(10)
//   * the declaration's date against the latest change that requires a re-assessment (Article 39(2): "continuously updated")

const currentRows = (rows) => {
  const list = Array.isArray(rows) ? rows : [];
  const replaced = new Set(list.map((row) => row?.supersedesId ?? null).filter(Boolean));
  return list.filter((row) => row && !replaced.has(row.id));
};
const dayOf = (at) => {
  const instant = at instanceof Date ? at : new Date(at);
  return Number.isNaN(instant.valueOf()) ? new Date().toISOString().slice(0, 10) : instant.toISOString().slice(0, 10);
};
const statedDay = (value) => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.valueOf())) return null;
    const pad = (n) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/u.test(value) ? value.slice(0, 10) : null;
};

export const PACKAGING_STATEMENT_KINDS = Object.freeze([
  // Added by migration 081 (review R1b).
  'art_17_2_e_manufacturer_acts_contrary', 'art_12_1_deposit_system_art_50_1',
  // Added by migration 080 (second review).
  'art_12_1_deposit_label_placed', 'art_17_2_a_representative_keeps_declaration_and_documentation_available', 'art_17_2_b_representative_cooperates_on_non_compliance',
  'art_17_2_c_representative_provides_information_on_reasoned_request', 'art_17_2_e_representative_terminates_mandate_if_manufacturer_acts_contrary',
  'art_18_2_importer_doubts_conformity_before_placing', 'art_18_2_importer_withheld_until_conformity', 'art_55_2_information_up_to_date_and_by_listed_means',
  'art_24_4_empty_space_minimum_necessary', 'art_15_7_information_clear_legible_not_confusable', 'art_18_4_importer_information_clear_legible_not_confusable',
  'art_12_8_marks_reviewed_not_misleading', 'art_12_1_deposit_system_packaging', 'art_35_test_methods_reliable_reproducible',
  'art_36_2_tests_by_accredited_body', 'art_39_2_declaration_languages_cover_markets_of_placing',
  'art_4_4_shown_at_trade_fair_or_similar_event', 'art_4_4_visible_sign_and_not_for_sale_until_conformity', 'art_5_5c_fluorine_proof_requested', 'art_5_5c_fluorine_proof_provided_on_request', 'art_5_6_metals_and_pfas_compliance_in_technical_documentation', 'art_7_6_recycled_content_demonstrated_in_technical_information', 'art_16_2_contact_sensitive_union_act_documentation_provided', 'art_19_3_distributor_doubts_conformity_before_making_available', 'art_19_3_distributor_withheld_until_conformity',
]);

// Statement kind -> the rule input that carries it. The deposit-system fact (12(1)) and the accredited-testing fact (36(2)) are
// recorded and shown in the snapshot but no rule compares them: 12(10) and 36(2) give a permission and a presumption, not a duty.
export const STATEMENT_INPUTS = Object.freeze({
  art_24_4_empty_space_minimum_necessary: 'derived.emptySpaceMinimumNecessaryStated',
  art_15_7_information_clear_legible_not_confusable: 'derived.manufacturerInformationLegibleStated',
  art_18_4_importer_information_clear_legible_not_confusable: 'derived.importerInformationLegibleStated',
  art_12_8_marks_reviewed_not_misleading: 'derived.marksNotMisleadingStated',
  art_12_1_deposit_system_packaging: 'derived.depositSystemPackagingStated',
  art_35_test_methods_reliable_reproducible: 'derived.testMethodsReliableStated',
  art_36_2_tests_by_accredited_body: 'derived.testsByAccreditedBodyStated',
  art_39_2_declaration_languages_cover_markets_of_placing: 'derived.declarationLanguagesCoverMarketsStated',
  art_4_4_shown_at_trade_fair_or_similar_event: 'derived.shownAtTradeFairStated',
  art_4_4_visible_sign_and_not_for_sale_until_conformity: 'derived.tradeFairSignAndNotForSaleStated',
  art_5_5c_fluorine_proof_requested: 'derived.fluorineProofRequestedStated',
  art_5_5c_fluorine_proof_provided_on_request: 'derived.fluorineProofProvidedStated',
  art_5_6_metals_and_pfas_compliance_in_technical_documentation: 'derived.metalsPfasInTechnicalDocumentationStated',
  art_7_6_recycled_content_demonstrated_in_technical_information: 'derived.recycledContentDemonstratedStated',
  art_16_2_contact_sensitive_union_act_documentation_provided: 'derived.contactSensitiveActDocumentationStated',
  art_19_3_distributor_doubts_conformity_before_making_available: 'derived.distributorDoubtsConformityStated',
  art_19_3_distributor_withheld_until_conformity: 'derived.distributorWithheldUntilConformityStated',
  art_12_1_deposit_label_placed: 'derived.depositLabelPlacedStated',
  art_17_2_e_manufacturer_acts_contrary: 'derived.manufacturerActsContraryStated',
  art_12_1_deposit_system_art_50_1: 'derived.depositSystemArt501Stated',
  art_17_2_a_representative_keeps_declaration_and_documentation_available: 'derived.representativeKeepsDocumentationStated',
  art_17_2_b_representative_cooperates_on_non_compliance: 'derived.representativeCooperatesStated',
  art_17_2_c_representative_provides_information_on_reasoned_request: 'derived.representativeProvidesInformationStated',
  art_17_2_e_representative_terminates_mandate_if_manufacturer_acts_contrary: 'derived.representativeTerminatesMandateStated',
  art_18_2_importer_doubts_conformity_before_placing: 'derived.importerDoubtsConformityStated',
  art_18_2_importer_withheld_until_conformity: 'derived.importerWithheldUntilConformityStated',
  art_55_2_information_up_to_date_and_by_listed_means: 'derived.endUserInformationUpToDateStated',
});

export function computeStatementInputs({ facts = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const stated = new Map();
  for (const row of currentRows(facts)) {
    const on = statedDay(row.statedOn);
    if (on === null || on > day || typeof row.statementValue !== 'boolean') continue;
    stated.set(row.statementKind, row.statementValue);
  }
  const inputs = {};
  for (const [kind, input] of Object.entries(STATEMENT_INPUTS)) inputs[input] = stated.has(kind) ? stated.get(kind) : null;
  return inputs;
}

// Annex VII lists its elements "wherever applicable, at least". An element the manufacturer states does not apply, with a
// reason, is not missing; an exclusion without a reason is ignored (the table refuses it, and this function does too).
//   base      the result of computeTechnicalDocumentationCompleteness (`missing` is null when there is no documentation)
//   returns   { complete, missing, excluded } with complete null when there is no documentation to judge
export function computeDocumentationWithExclusions({ base = null, exclusions = [], at = new Date() } = {}) {
  if (!base || !Array.isArray(base.missing)) return { complete: null, missing: null, excluded: [] };
  const day = dayOf(at);
  const excluded = [];
  for (const row of currentRows(exclusions)) {
    const on = statedDay(row.statedOn);
    if (on === null || on > day) continue;
    if (typeof row.justification !== 'string' || row.justification.trim().length === 0) continue;
    excluded.push(row.element);
  }
  const missing = base.missing.filter((element) => !excluded.includes(element));
  // Annex VII: "wherever applicable, at least". An element with no record and no stated exclusion may simply not apply, so it is a gap (null),
  // never a failure; only a complete list gives true.
  return { complete: missing.length === 0 ? true : null, missing, excluded: base.missing.filter((element) => excluded.includes(element)) };
}

// Article 6(10): innovative packaging "may be made available on the market up to 5 years from the end of the calendar year in
// which it was placed on the market"; the operator "shall notify the competent authority before the innovative packaging is
// placed on the market" and the notification "shall include a timeline".
//   count                 notifications recorded (0 or 1 current)
//   notifiedBeforePlacing true / false; null when either date is not stated
//   timelineIncluded      the operator's statement; null when not stated
//   periodEnd             31 December of the placing year plus five years; null when the placing date is not stated
//   withinPeriod          true while the assessment day is on or before periodEnd; null when periodEnd is unknown
export function computeInnovativeNotification({ notifications = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const rows = currentRows(notifications).filter((row) => { const on = statedDay(row.statedOn); return on !== null && on <= day; });
  if (!rows.length) return { count: 0, notifiedBeforePlacing: null, timelineIncluded: null, periodEnd: null, withinPeriod: null };
  const row = rows[rows.length - 1];
  const placed = statedDay(row.placedOnMarketOn ?? null);
  const notified = statedDay(row.notifiedOn ?? null);
  const periodEnd = placed ? `${Number(placed.slice(0, 4)) + 5}-12-31` : null;
  return {
    count: 1,
    notifiedBeforePlacing: placed && notified ? notified < placed : null,
    timelineIncluded: typeof row.timelineIncluded === 'boolean' ? row.timelineIncluded : null,
    periodEnd,
    withinPeriod: periodEnd ? day <= periodEnd : null,
  };
}

// Article 39(2): the declaration is "continuously updated". Where a change is recorded as requiring a re-assessment, a
// declaration issued before that change does not reflect it. true: the latest declaration is dated on or after the latest such
// change; false: before it; null: no change requires a re-assessment, or a date is missing.
export function computeDeclarationAfterChange({ changes = [], issuedOn = [] } = {}) {
  const required = currentRows(changes).filter((change) => change.reassessmentRequired === true);
  if (!required.length) return null;
  const changedDays = required.map((change) => statedDay(change.changedAt ?? null));
  if (changedDays.includes(null)) return null;
  const issued = (Array.isArray(issuedOn) ? issuedOn : []).map(statedDay).filter(Boolean).sort();
  if (!issued.length) return null;
  const latestChange = changedDays.slice().sort().at(-1);
  return issued.at(-1) >= latestChange;
}

// Article 67(5): the items of Part B of the Annex to Directive (EU) 2019/904 as that paragraph amends it. A classification only.
export const DIRECTIVE_2019_904_PART_B_ITEMS = Object.freeze([
  'point_7_food_containers_eps_xps', 'point_8_beverage_containers_eps_xps', 'point_9_cups_for_beverages_eps_xps',
  'point_10_shrink_wrap_for_luggage_airports_train_stations', 'point_11_chips_of_polystyrene_and_other_plastics', 'point_12_multipack_plastic_rings_grouped_packaging',
]);

const all3 = (values) => (values.includes(false) ? false : (values.includes(null) ? null : true));

// Articles 58(1) and 60(1): a measure ORDERED by a market surveillance authority, within "a period prescribed by the market
// surveillance authorities which is reasonable" (58(1)) or "a reasonable period prescribed" (60(1)(a)). The text sets no number of days;
// the deadline is the authority's. Articles 58(4) and 60(3) put on the operator the duty to see that the measures are taken for all
// packaging it made available throughout the Union.
//   basis    'article_58_non_compliance' | 'article_60_risk_although_compliant'
//   count    ordered measures of that basis
//   inTime   true: every one taken on or before its deadline. false: one taken after its deadline, or still not taken after it.
//            null: a measure has no deadline stated, or is not taken yet and the deadline has not passed.
export function computeOrderedMeasures({ measures = [], basis, at = new Date() } = {}) {
  const day = dayOf(at);
  const ordered = currentRows(measures).filter((measure) => measure.authorityOrderBasis === basis);
  if (!ordered.length) return { count: 0, inTime: null };
  const outcomes = ordered.map((measure) => {
    const deadline = statedDay(measure.authorityDeadlineOn ?? null);
    const taken = statedDay(measure.measureTakenOn ?? null);
    if (!deadline) return null;
    if (taken) return taken <= deadline;
    return day > deadline ? false : null;
  });
  return { count: ordered.length, inTime: all3(outcomes) };
}

// Article 44(12): the producer "shall, without undue delay, notify the competent authority of any changes to the information
// contained in the registration". The change is what a person STATES (the day it happened, and the day the authority was notified); a
// corrected status row is not read as a change, because a correction can fix a typing error and its record date is not the date of the
// change. The registers of Article 44(1) do not exist before the implementing act of Article 44(14) is adopted, so this duty can never
// be shown as breached: the answer is true or null.
//   changes         standing rows of epr_registration_change_notifications: { id, supersedesId, operatorId, countryCode, changedOn, notifiedOn }
//   marketCountries the Member States in which the packaging is made available (the registration of a State concerns that State only);
//                   null or empty with a change recorded for the producer: the packaging's markets are unknown, so the count is null
//   count           changes of the producer in a market of the packaging on or before the assessment day; null: markets unknown
//   notified        true: every such change has a notification dated on or after it. null: otherwise (not yet notified, or dated before the change)
export function computeEprRegistrationChanges({ changes = [], marketCountries = null, at = new Date() } = {}) {
  const day = dayOf(at);
  const standing = currentRows(changes).filter((row) => { const on = statedDay(row.changedOn ?? null); return on !== null && on <= day; });
  if (!standing.length) return { count: 0, notified: null };
  const markets = Array.isArray(marketCountries) ? marketCountries : [];
  if (!markets.length) return { count: null, notified: null };
  const own = standing.filter((row) => markets.includes(row.countryCode));
  if (!own.length) return { count: 0, notified: null };
  const outcomes = own.map((row) => {
    const changedOn = statedDay(row.changedOn);
    const notifiedOn = statedDay(row.notifiedOn ?? null);
    return notifiedOn !== null && notifiedOn <= day && notifiedOn >= changedOn ? true : null;
  });
  return { count: own.length, notified: all3(outcomes) };
}

// Article 19(6): the distributor shall provide the authority on a request with the information and documentation. The text sets NO
// period, so the 10 days of Articles 15(10), 17(2)(d) and 18(8) are not carried over, and no answer, however late or partial, is a breach
// that can be seen: a request with no complete answer is open (null), a request with a complete answer is answered (true). Never false.
//   requests   standing requests of the role: { id, supersedesId }
//   responses  standing responses: { id, supersedesId, requestId, completeness }
export function computeDistributorResponses({ requests = [], responses = [] } = {}) {
  const live = currentRows(requests);
  const answers = currentRows(responses);
  if (!live.length) return { count: 0, complete: null };
  const done = live.map((request) => answers.some((answer) => answer.requestId === request.id && answer.completeness === 'complete'));
  return { count: live.length, complete: done.every(Boolean) ? true : null };
}
