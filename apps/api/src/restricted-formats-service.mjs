// Write and read paths for the restricted format registers (migration 061).
//
// Regulation (EU) 2025/40, as read from the official text and quoted in migration 061:
//
//   Article 25(1)   from 1 January 2030 economic operators shall not place on the market packaging in the formats and
//                   for the uses listed in Annex V.
//   Article 25(2)   Member States may maintain restrictions adopted BEFORE 1 January 2025 on packaging in those formats
//                   made from materials not listed in Annex V.
//   Article 25(4)   Member States may allow micro-enterprises to place on the market packaging in the formats and for the
//                   uses listed in point 3 of Annex V where it has been demonstrated that it is not technically feasible
//                   not to use such packaging or to obtain access to infrastructure that is necessary for a re-use system.
//   Annex V         six rows; row 2 carries exemptions a Member State may set for six stated reasons.
//
// What this file holds, and what it does not decide:
//
//   * A classification states which row of Annex V the operator says the packaging format falls in (or that none does)
//     and the features that decide the row. A feature belongs to one row only: a row 3 packaging cannot carry a row 6
//     exception. The table holds this as CHECK constraints; the service states it with a code first. No limit is applied
//     (1,5 kg and 15 microns stay in the text): the raw number is stored for a rule to read.
//   * A derogation is a statement about a market of the packaging: the Member State's instrument, the period it holds
//     and, for Article 25(4), the micro-enterprise the allowance names. `derogationEffect` is computed by the database
//     from the kind (`national_restriction` for 25(2), `placing_on_market_permitted` for 25(4) and the exemption of
//     Annex V point 2); no request sets it. A restriction maintained under Article 25(2) must have been adopted before
//     1 January 2025, and the instrument date is only for that kind.
//   * Nothing here decides whether the packaging may be placed on the market. That is the assessment's business.
//
// The mechanics (strict input, correction by a new row, one original, audit, 405) live in `append-only-register.mjs`.

import { defineRegister, packagingScope, resolveMarket } from './append-only-register.mjs';

export const FORMAT_CLASSES = Object.freeze([
  'annex_v_1_single_use_plastic_grouped',
  'annex_v_2_fresh_fruit_vegetables_unprocessed',
  'annex_v_3_horeca_filled_and_consumed_on_premises',
  'annex_v_4_horeca_individual_portions',
  'annex_v_5_accommodation_individual_booking',
  'annex_v_6_very_lightweight_carrier_bag',
  'not_listed_in_annex_v',
]);
export const DEROGATION_KINDS = Object.freeze(['art_25_2_maintained_restriction', 'art_25_4_micro_enterprise_allowance', 'annex_v_point_2_exemption']);
export const EXEMPTION_REASONS = Object.freeze([
  'avoid_water_loss', 'avoid_turgidity_loss', 'avoid_microbiological_hazard', 'avoid_physical_shock', 'avoid_oxidation',
  'avoid_commingling_organic_with_non_organic',
]);

const onlyFor = (formatClass) => (values) => values.formatClass === formatClass;
const row1 = onlyFor('annex_v_1_single_use_plastic_grouped');
const row2 = onlyFor('annex_v_2_fresh_fruit_vegetables_unprocessed');
const row3 = onlyFor('annex_v_3_horeca_filled_and_consumed_on_premises');
const row4 = onlyFor('annex_v_4_horeca_individual_portions');
const row5 = onlyFor('annex_v_5_accommodation_individual_booking');
const row6 = onlyFor('annex_v_6_very_lightweight_carrier_bag');
const feature = (name, column, appliesWhen, extra = {}) => ({ name, column, type: 'boolean', appliesWhen, notApplicableDetail: 'this feature belongs to another row of Annex V', ...extra });

export const formatClassifications = defineRegister({
  prefix: 'FORMAT_CLASSIFICATION',
  table: 'packaging_format_classifications',
  entityType: 'packaging_format_classification',
  subject: 'packaging',
  audit: { recorded: 'packaging.format_classification_recorded', corrected: 'packaging.format_classification_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'formatClass', column: 'format_class', type: 'enum', values: FORMAT_CLASSES, required: true },
    { name: 'statedOn', column: 'stated_on', type: 'date', required: true },
    // Row 1.
    feature('groupedForConveniencePurchase', 'grouped_for_convenience_purchase', row1),
    feature('groupedNecessaryForHandling', 'grouped_necessary_for_handling', row1),
    // Row 2. The mass is the raw number in grams; the limit of the text is a rule's business.
    feature('unprocessedFreshFruitVegetables', 'unprocessed_fresh_fruit_vegetables', row2),
    { name: 'prepackedContentMassG', column: 'prepacked_content_mass_g', type: 'number', min: 0, exclusiveMin: true, max: 99999999999, scale: 3, appliesWhen: row2, notApplicableDetail: 'this feature belongs to another row of Annex V' },
    // Row 3.
    feature('filledAndConsumedOnPremises', 'filled_and_consumed_on_premises', row3),
    feature('horecaEstablishmentHasDrinkingWater', 'horeca_establishment_has_drinking_water', row3),
    // Row 4.
    feature('individualPortionCondiment', 'individual_portion_condiment', row4),
    feature('providedWithTakeawayReadyFood', 'provided_with_takeaway_ready_food', row4),
    feature('medicalIndividualisedCareSetting', 'medical_individualised_care_setting', row4),
    // Row 5.
    feature('accommodationIndividualBookingOnly', 'accommodation_individual_booking_only', row5),
    // Row 6. The thickness is the raw number in microns.
    { name: 'wallThicknessMicrons', column: 'wall_thickness_microns', type: 'number', min: 0, exclusiveMin: true, max: 99999, scale: 3, appliesWhen: row6, notApplicableDetail: 'this feature belongs to another row of Annex V' },
    feature('requiredForHygiene', 'required_for_hygiene', row6),
    feature('looseFoodWastagePrevention', 'loose_food_wastage_prevention', row6),
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  // The table keeps no "one original" rule: a packaging can be stated in more than one row, and a correction replaces
  // one statement of the same packaging.
  auditFields: ['formatClass', 'statedOn'],
  filters: [{ param: 'formatClass', column: 'format_class', type: 'enum', values: FORMAT_CLASSES }],
});

const is252 = (values) => values.derogationKind === 'art_25_2_maintained_restriction';
const is254 = (values) => values.derogationKind === 'art_25_4_micro_enterprise_allowance';
const isPoint2 = (values) => values.derogationKind === 'annex_v_point_2_exemption';
// Dates of a Member State's instrument may be older than the product's own range and may lie in the future.
const INSTRUMENT_DATE = { type: 'date', dateMin: '1900-01-01', dateMax: '2100-12-31', allowFuture: true };

export const formatDerogations = defineRegister({
  prefix: 'FORMAT_DEROGATION',
  table: 'packaging_format_derogations',
  entityType: 'packaging_format_derogation',
  subject: 'packaging, country and kind of derogation',
  audit: { recorded: 'packaging.format_derogation_recorded', corrected: 'packaging.format_derogation_corrected' },
  scope: packagingScope,
  fields: [
    // Optional: when omitted the standing market of the packaging in `countryCode` is used.
    { name: 'marketId', column: 'market_id', type: 'uuid' },
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'derogationKind', column: 'derogation_kind', type: 'enum', values: DEROGATION_KINDS, required: true },
    { name: 'annexVRow', column: 'annex_v_row', type: 'integer', min: 1, max: 6, required: true },
    { name: 'memberStateInstrumentReference', column: 'member_state_instrument_reference', type: 'text', max: 500 },
    { name: 'instrumentAdoptedOn', column: 'instrument_adopted_on', ...INSTRUMENT_DATE, appliesWhen: is252, notApplicableDetail: 'only Article 25(2) records the date the instrument was adopted' },
    { name: 'inForceFrom', column: 'in_force_from', ...INSTRUMENT_DATE },
    { name: 'inForceTo', column: 'in_force_to', ...INSTRUMENT_DATE },
    { name: 'restrictedMaterialDescription', column: 'restricted_material_description', type: 'text', max: 500, appliesWhen: is252, notApplicableDetail: 'only Article 25(2) describes the restricted material' },
    { name: 'microEnterpriseOperatorId', column: 'micro_enterprise_operator_id', type: 'uuid', ref: 'economic_operators', appliesWhen: is254, requiredWhen: is254, notApplicableDetail: 'only Article 25(4) names a micro-enterprise' },
    { name: 'technicallyInfeasibleToAvoid', column: 'technically_infeasible_to_avoid', type: 'boolean', appliesWhen: is254, notApplicableDetail: 'only Article 25(4) states technical infeasibility' },
    { name: 'technicallyInfeasibleToAccessReuseInfrastructure', column: 'technically_infeasible_to_access_reuse_infrastructure', type: 'boolean', appliesWhen: is254, notApplicableDetail: 'only Article 25(4) states technical infeasibility' },
    { name: 'exemptionReason', column: 'exemption_reason', type: 'enum', values: EXEMPTION_REASONS, appliesWhen: isPoint2, requiredWhen: isPoint2, notApplicableDetail: 'only the exemption of Annex V point 2 names a reason' },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  identity: ['countryCode', 'derogationKind'],
  originalKey: ['countryCode', 'derogationKind', 'annexVRow', 'exemptionReason'],
  derived: [{ name: 'derogationEffect', column: 'derogation_effect' }],
  auditFields: ['marketId', 'countryCode', 'derogationKind', 'annexVRow', 'exemptionReason', 'microEnterpriseOperatorId', 'instrumentAdoptedOn', 'inForceFrom', 'inForceTo'],
  filters: [
    { param: 'countryCode', column: 'country_code', type: 'country' },
    { param: 'derogationKind', column: 'derogation_kind', type: 'enum', values: DEROGATION_KINDS },
  ],
  extraCodes: ['MARKET_MISMATCH', 'ROW_KIND_MISMATCH', 'ADOPTED_AFTER_CUTOFF'],
  validate(values, { fail: failWith }) {
    // Article 25(4) is about point 3 of Annex V and the exemption of Annex V point 2 is about row 2.
    if ((is254(values) && values.annexVRow !== 3) || (isPoint2(values) && values.annexVRow !== 2)) {
      throw failWith('ROW_KIND_MISMATCH', `Field "annexVRow" does not match the kind of derogation: Article 25(4) concerns row 3 of Annex V and the exemption of Annex V point 2 concerns row 2.`);
    }
    // Article 25(2): restrictions "adopted before 1 January 2025".
    if (is252(values) && values.instrumentAdoptedOn !== null && values.instrumentAdoptedOn >= '2025-01-01') {
      throw failWith('ADOPTED_AFTER_CUTOFF', 'Field "instrumentAdoptedOn" is on or after 1 January 2025; Article 25(2) maintains restrictions adopted before that date.');
    }
    if (values.inForceFrom !== null && values.inForceTo !== null && values.inForceTo < values.inForceFrom) {
      throw failWith('PERIOD_INVALID', 'Field "inForceTo" is earlier than "inForceFrom"; a derogation cannot end before it starts.');
    }
  },
  async check(client, { identity, scope, input, fail: failWith }) {
    input.marketId = await resolveMarket(client, identity.tenantId, scope.columns.packaging_id, input.countryCode, input.marketId, failWith);
  },
});

export const FORMAT_REGISTERS = Object.freeze({ formatClassifications, formatDerogations });
