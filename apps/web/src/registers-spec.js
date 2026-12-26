// SPDX-License-Identifier: Apache-2.0
//
// The registers of operator duties, described as data.
//
// The API exposes more than twenty registers (migrations 045-056). One screen per register would have been
// twenty copies of the same list, form and correction logic, each drifting from the others. This module holds the
// *description* of every register - which routes it uses, which role may write it, which fields the API accepts -
// and `Registers.jsx` renders any description. Adding a register is adding an entry here and its labels in
// `registers-copy.js`; nothing else changes.
//
// Three rules shape every entry and are checked by `test/registers.test.mjs` against the API source itself:
//
//   1. Append-only. A register has no edit and no delete. A correction is a new entry whose `supersedesId` names the
//      one it replaces. The description therefore has no `update` or `remove` and the renderer has no such control.
//   2. The permission is the API's. `write.permission` is the permission the route checks, and the renderer draws
//      the form only for a role that holds it - the project's recurring defect was a button that answered 403.
//   3. Only fields the API accepts. The API refuses an unknown field, `tenantId` included. Every `name` below is read
//      back from the service source by the test, so a field the API does not accept cannot be added here silently.
//
// A route template uses the API's own placeholders: `:id` (the packaging, or the operator for operator-scoped
// registers), `:claimId`, `:measureId`, `:requestId`.

// ---------------------------------------------------------------------------------------------------
// Closed value sets. Mirrors of the constants in the API services; the test imports those and compares.

import { EXCHANGE_ROUTES } from './exchange-logic.js';
import { DOCUMENT_UPLOAD_ROUTES } from './document-upload-logic.js';
import {
  EPR_REGISTRATION_REGISTERS, EPR_STATUS_ORGANISATION_FIELDS, EPR_STATUS_REGISTRATION_COLUMNS, EPR_STATUS_REGISTRATION_FIELDS,
} from './registers-spec-epr-registration.js';
import { PREPARED_ACTS_REGISTERS } from './registers-spec-prepared-acts.js';
import { DECLARED_REGISTERS } from './registers-spec-declared-records.js';
import { AWAITING_ACT_REGISTERS } from './registers-spec-awaiting-acts.js';
import { ACT_INDEPENDENT_REGISTERS } from './registers-spec-act-independent.js';

export const OPERATOR_ROLES = ['manufacturer', 'authorised_representative', 'importer', 'distributor', 'fulfilment_service_provider', 'supplier'];
export const DESIGNATION_BASES = ['own_name_or_trademark', 'modification'];
export const MANUFACTURER_DETAILS_LOCATIONS = ['on_packaging', 'in_code', 'accompanying_document'];
export const IMPORTER_DETAILS_LOCATIONS = ['on_packaging', 'digital_data_carrier', 'accompanying_document'];
export const VALUE_QUALIFIERS = ['measured', 'below_detection_limit', 'declared'];
export const PFAS_ANALYSIS_TYPES = ['single_pfas', 'targeted_sum', 'total_fluorine', 'organic_fluorine'];
export const CLAIM_SCOPES = ['packaging_unit', 'part_of_packaging_unit', 'all_packaging_of_operator'];
export const CLAIM_PROPERTIES = ['heavy_metals', 'pfas', 'recycled_content', 'industrial_compostability', 'home_compostability',
  'recyclability', 'reusability', 'minimisation', 'empty_space', 'substances_of_concern', 'other'];
export const IDENTIFICATION_KINDS = ['type_number', 'batch_number', 'serial_number', 'other_identifier'];
export const IDENTIFICATION_MEDIA = ['on_packaging', 'data_carrier', 'accompanying_document'];
export const FOOD_CONTACT_BASES = ['intended_use_record', 'supplier_declaration', 'producer_declaration'];
export const CRYSTAL_GLASS_VALUES = ['none', 'partial', 'entire'];
export const HEAVY_METALS = ['lead', 'cadmium', 'mercury', 'hexavalent_chromium'];
export const CONCENTRATION_UNITS = ['mg/kg', 'ppm', 'ug/kg', 'ppb', 'g/kg', 'percent_mass'];
export const MEASURE_KINDS = ['bring_into_conformity', 'withdrawal', 'recall'];
export const RESPONSE_COMPLETENESS = ['complete', 'partial'];
export const DELIVERY_FORMS = ['electronic', 'paper'];
export const DUTY_OPERATOR_ROLES = ['importer', 'distributor'];
export const OUTCOMES = ['confirmed', 'not_confirmed'];
export const CHANGE_KINDS = ['design', 'characteristics', 'harmonised_standard', 'common_specification', 'other_technical_specification'];
export const VERIFICATION_KINDS_BY_ROLE = {
  importer: ['art_18_2_a_assessment_and_documentation', 'art_18_2_b_labelling', 'art_18_2_c_accompanying_documents', 'art_18_2_d_manufacturer_marking'],
  distributor: ['art_19_2_a_producer_registered', 'art_19_2_b_labelling', 'art_19_2_c_manufacturer_and_importer_marking'],
};
export const VERIFICATION_KINDS = [...VERIFICATION_KINDS_BY_ROLE.importer, ...VERIFICATION_KINDS_BY_ROLE.distributor];
export const MARKET_ROLES = ['first_market', 'subsequent_market'];
export const REUSABILITY = ['single_use', 'reusable'];
export const AUTHORISATION_STATUSES = ['not_applied', 'applied', 'granted'];
export const AUTHORISATION_CHANGE_KINDS = ['application_information', 'authorisation_terms', 'permanent_cessation'];
export const AUTHORISATION_NOTIFICATION_STATES = ['notified', 'pending', 'not_made'];
export const DRAWING_KINDS = ['conceptual_design', 'manufacturing_drawing', 'scheme'];
export const SPECIFICATION_KINDS = ['harmonised_standard', 'common_specification', 'other_technical_specification'];
export const APPLIED_SCOPES = ['full', 'partial'];
export const DEEMED_MANUFACTURER_TRIGGERS = ['own_name_or_trademark', 'modification_of_placed_packaging'];
export const LOOP_TYPES = ['closed_loop', 'open_loop'];
export const REUSE_CONDITION_KINDS = ['art_11_1_a_reuse_objective', 'art_11_1_b_rotations_designed', 'art_11_1_c_health_safety_hygiene', 'art_11_1_d_emptied_without_damage', 'art_11_1_e_refill_keeps_quality_and_safety', 'art_11_1_f_reconditioning_annex_vi_part_b', 'art_11_1_g_labels_and_information', 'art_11_1_h_handling_without_risk', 'art_11_1_i_recyclable_art_6'];
export const ASSESSMENT_OUTCOMES = ['substances_identified', 'none_identified'];
export const FORMAT_CLASSES = ['annex_v_1_single_use_plastic_grouped', 'annex_v_2_fresh_fruit_vegetables_unprocessed', 'annex_v_3_horeca_filled_and_consumed_on_premises', 'annex_v_4_horeca_individual_portions', 'annex_v_5_accommodation_individual_booking', 'annex_v_6_very_lightweight_carrier_bag', 'not_listed_in_annex_v'];
export const DEROGATION_KINDS = ['art_25_2_maintained_restriction', 'art_25_4_micro_enterprise_allowance', 'annex_v_point_2_exemption'];
export const EXEMPTION_REASONS = ['avoid_water_loss', 'avoid_turgidity_loss', 'avoid_microbiological_hazard', 'avoid_physical_shock', 'avoid_oxidation', 'avoid_commingling_organic_with_non_organic'];
export const ANNEX_V_ROWS = ['1', '2', '3', '4', '5', '6'];
export const SIGNATURE_METHODS = ['handwritten_on_printout', 'qualified_electronic_signature', 'other_recorded_by_signatory'];
// Extended producer responsibility, re-use systems, minimisation, premises and transport packaging (migrations 067 to 073).
export const PRODUCER_BASES = ['art_3_1_15_a', 'art_3_1_15_b', 'art_3_1_15_c', 'art_3_1_15_d', 'art_3_1_15_e'];
export const FULFILMENT_MODES = ['individual', 'producer_responsibility_organisation'];
export const TRANSFER_RECIPIENT_KINDS = ['online_platform', 'fulfilment_service_provider'];
export const END_USER_ITEMS = ['art_55_1_a_prevention_role', 'art_55_1_b_reuse_arrangements', 'art_55_1_c_separate_collection', 'art_55_1_d_label_meaning', 'art_55_1_e_discarding_impact', 'art_55_1_f_compostable_packaging'];
export const END_USER_STATES = ['provided', 'not_provided'];
export const END_USER_PROVIDERS = ['producer', 'producer_responsibility_organisation', 'public_authority'];
export const END_USER_CHANNELS = ['electronic_communication', 'public_information', 'education_programmes_and_campaigns', 'signposting'];
export const DEROGATION_FACT_KINDS = ['glass_2001_171_reliance', 'glass_art4_no_intentional_introduction', 'glass_art4_excess_only_from_recycled_material', 'glass_art5_average_exceeds_200_ppm', 'glass_art5_report_submitted', 'crates_2009_292_reliance', 'crates_art2_closed_controlled_loop', 'crates_art3_controlled_recycling_process', 'crates_art3_input_only_from_crates_pallets_max_20_percent', 'crates_art3_no_intentional_introduction', 'crates_art3_excess_only_from_recycling', 'crates_art4_permanent_visible_identification', 'crates_art4_at_least_90_percent_returned', 'crates_art4_unsuitable_returns_disposed_or_recycled', 'crates_art5_inventory_and_record_keeping', 'crates_art5_annual_declaration_and_report', 'crates_art5_documentation_kept_4_years'];
export const EXEMPTION_GROUND_KINDS = ['art_6_11_a_immediate_packaging_medicinal', 'art_6_11_b_contact_sensitive_medical_device', 'art_6_11_c_contact_sensitive_in_vitro_diagnostic', 'art_6_11_d_outer_packaging_medicinal_quality', 'art_6_11_e_contact_sensitive_infant_formula_and_baby_food', 'art_6_11_f_dangerous_goods_transport', 'art_6_11_g_sales_packaging_lightweight_wood_cork_textile_rubber_ceramic_porcelain_wax', 'art_7_4_a_immediate_packaging_medicinal', 'art_7_4_b_contact_sensitive_plastic_medical_device', 'art_7_4_c_contact_sensitive_plastic_in_vitro_diagnostic', 'art_7_4_d_outer_packaging_medicinal_quality', 'art_7_4_e_compostable_plastic', 'art_7_4_f_dangerous_goods_transport', 'art_7_4_g_contact_sensitive_infant_food', 'art_7_4_h_medicinal_product_manufacturing_supplies', 'art_7_5_a_food_contact_recycled_content_threatens_health', 'art_12_11_a_no_space_due_to_other_labelling_requirements', 'art_12_11_b_labelling_could_jeopardise_safe_use', 'art_15_9_reusable_placed_on_market_before_11_february_2025', 'art_15_11_custom_made_transport_packaging_configurable_medical_devices', 'art_15_12_micro_enterprise_designer_with_union_supplier', 'art_29_4_a_dangerous_goods_transport', 'art_29_4_b_custom_designed_large_scale_machinery', 'art_29_4_c_flexible_food_contact_transport', 'art_29_4_d_cardboard_boxes', 'art_24_5_sales_packaging_used_as_ecommerce_packaging', 'art_24_5_reusable_packaging_within_system_of_re_use'];
export const PACKAGING_STATEMENT_KINDS = ['art_12_1_deposit_label_placed', 'art_17_2_a_representative_keeps_declaration_and_documentation_available', 'art_17_2_b_representative_cooperates_on_non_compliance', 'art_17_2_c_representative_provides_information_on_reasoned_request', 'art_17_2_e_representative_terminates_mandate_if_manufacturer_acts_contrary', 'art_18_2_importer_doubts_conformity_before_placing', 'art_18_2_importer_withheld_until_conformity', 'art_55_2_information_up_to_date_and_by_listed_means', 'art_24_4_empty_space_minimum_necessary', 'art_15_7_information_clear_legible_not_confusable', 'art_18_4_importer_information_clear_legible_not_confusable', 'art_12_8_marks_reviewed_not_misleading', 'art_12_1_deposit_system_packaging', 'art_35_test_methods_reliable_reproducible', 'art_36_2_tests_by_accredited_body', 'art_39_2_declaration_languages_cover_markets_of_placing', 'art_4_4_shown_at_trade_fair_or_similar_event', 'art_4_4_visible_sign_and_not_for_sale_until_conformity', 'art_5_5c_fluorine_proof_requested', 'art_5_5c_fluorine_proof_provided_on_request', 'art_5_6_metals_and_pfas_compliance_in_technical_documentation', 'art_7_6_recycled_content_demonstrated_in_technical_information', 'art_16_2_contact_sensitive_union_act_documentation_provided', 'art_19_3_distributor_doubts_conformity_before_making_available', 'art_19_3_distributor_withheld_until_conformity', 'art_17_2_e_manufacturer_acts_contrary', 'art_12_1_deposit_system_art_50_1'];
export const DIRECTIVE_2019_904_PART_B_ITEMS = ['point_7_food_containers_eps_xps', 'point_8_beverage_containers_eps_xps', 'point_9_cups_for_beverages_eps_xps', 'point_10_shrink_wrap_for_luggage_airports_train_stations', 'point_11_chips_of_polystyrene_and_other_plastics', 'point_12_multipack_plastic_rings_grouped_packaging'];
export const ANNEX_VII_ELEMENTS = ['applicable_requirements', 'risk_analysis', 'general_description', 'intended_use', 'conceptual_design', 'manufacturing_drawings', 'materials_of_components', 'drawings_explanations', 'specifications_list', 'assessments_description', 'test_reports', 'manufacturing_control'];
export const AUTHORITY_ORDER_BASES = ['article_58_non_compliance', 'article_60_risk_although_compliant'];
export const ACTING_ROLES = ['manufacturer', 'authorised_representative', 'importer', 'distributor'];
export const QUANTITY_UNITS = ['piece', 'kg'];
export const QUANTITY_SOURCES = ['erp_extract', 'sales_records', 'supplier_statement', 'customs_declaration', 'pro_invoice', 'estimate', 'other_recorded'];
export const CONFIRMATION_STATUSES = ['requested', 'received', 'refused'];
export const PARTICIPANT_ACTIONS = ['system_operator', 'collects', 'reconditions', 'distributes', 'transports', 'fills', 'packs', 'offers_to_end_users'];
export const REQUIREMENT_POINTS = ['part_a_1_a_governance_structure', 'part_a_1_b_i_objectives_can_be_met', 'part_a_1_b_ii_equal_access_operators', 'part_a_1_b_iii_equal_access_end_users', 'part_a_1_c_minimum_rotations', 'part_a_1_d_i_packaging_types_and_design', 'part_a_1_d_ii_products_intended', 'part_a_1_d_iii_handling_terms', 'part_a_1_d_iv_reconditioning_requirements', 'part_a_1_d_v_collection_requirements', 'part_a_1_d_vi_storage_requirements', 'part_a_1_d_vii_filling_requirements', 'part_a_1_d_viii_collection_incentives', 'part_a_1_d_ix_fair_access_rules', 'part_a_1_e_system_operator_controls', 'part_a_1_f_reporting_rules', 'part_a_1_g_agreed_specifications', 'part_a_1_h_fair_cost_benefit_distribution', 'part_a_1_i_epr_for_waste', 'part_a_2_a_reverse_logistics', 'part_a_2_b_collection_reconditioning_redistribution', 'part_a_2_c_take_back_from_collection_point', 'part_a_3_a_participant_decides_on_reuse', 'part_a_3_b_collection_reconditioning_redistribution_available', 'part_a_3_c_reconditioning_meets_part_b', 'part_b_1_no_risk_and_minimised_impact', 'part_b_2_a_condition_assessment', 'part_b_2_b_removal_of_damaged_components', 'part_b_2_c_conveyance_to_recovery', 'part_b_2_d_cleaning_and_washing', 'part_b_2_e_repair', 'part_b_2_f_fitness_for_purpose_inspection', 'part_b_4_meets_health_and_safety_requirements', 'art_27_4_return_to_collection_points'];
export const MINIMISATION_CRITERIA = ['product_protection', 'manufacturing_processes', 'logistics', 'packaging_functionality', 'information_requirements', 'hygiene_and_safety', 'legal_requirements', 'recycled_content_recyclability_reuse'];
export const SITE_DUTY_KINDS = ['art_28_1_refill_rules_informed', 'art_28_2_refill_station_information', 'art_28_2_refill_measuring_device', 'art_28_2_refill_price_excludes_container_weight', 'art_28_3_containers_not_free_of_charge', 'art_28_5_refill_area_endeavour', 'art_32_1_own_container_beverages', 'art_32_1_own_container_food', 'art_32_2_price_and_conditions', 'art_32_2_information_boards', 'art_33_1_reuse_option', 'art_33_2_information_boards', 'art_33_3_price_and_conditions', 'art_33_5_reuse_share_endeavour'];
export const SITE_DUTY_OUTCOMES = ['fulfilled', 'not_fulfilled', 'not_applicable'];
export const TRANSPORT_FORMATS = ['pallet', 'foldable_plastic_box', 'box', 'tray', 'plastic_crate', 'intermediate_bulk_container', 'pail', 'drum', 'canister', 'flexible_format', 'pallet_wrapping_or_strap', 'not_listed_in_art_29_1'];
export const TRANSPORT_FLOWS = ['between_own_sites', 'to_linked_or_partner_enterprise', 'to_other_operator_same_member_state', 'other_flow'];

// ---------------------------------------------------------------------------------------------------
// Field constructors.
//
// Types: text, textarea, date, country, uuid (hidden links only), assessment, evidenceFile, mandate, substanceResult (a chooser over the recorded results), operator (a chooser over the tenant's operators), number, integer,
// enum, tri (yes / no / not established), languages, group (a nested object), list (a repeatable nested object).
//
// `tri` is the three-valued boolean. The API never coerces: `false` is a statement, `null` or absent is "not
// established", and a form that collapsed the two would write a statement nobody made. In a PATCH (`patch: true`)
// the control has a fourth option, "leave unchanged", because "not sent" and "sent as null" differ there.

const field = (name, type, options = {}) => ({ name, type, ...options });
const text = (name, options) => field(name, 'text', options);
const area = (name, options) => field(name, 'textarea', options);
const date = (name, options) => field(name, 'date', options);
const country = (name, options) => field(name, 'country', options);
const uuid = (name, options) => field(name, 'uuid', options);
const operator = (name, options) => field(name, 'operator', options);
const number = (name, options) => field(name, 'number', options);
const integer = (name, options) => field(name, 'integer', options);
const choice = (name, options_, options) => field(name, 'enum', { options: options_, ...options });
const tri = (name, options) => field(name, 'tri', options);
const languages = (name, options) => field(name, 'languages', options);
const group = (name, fields, options) => field(name, 'group', { fields, ...options });
const list = (name, fields, options) => field(name, 'list', { fields, ...options });
// The correction link. Never typed by a person: it is set when a row is chosen for correction.
const supersedes = () => field('supersedesId', 'uuid', { hidden: true });
// The three identifiers a person used to type are chosen from lists: `assessment` (recent assessments of the
// packaging), `evidenceFile` (uploaded evidence) and `mandate` (recorded mandates). `documentation` and `reuseSystem`
// below were already choosers.
const evidence = () => ({ ...uuid('evidenceId'), type: 'evidenceFile' });

const isValue = (name, expected) => (values) => values[name] === expected;
const isPro = isValue('fulfilmentMode', 'producer_responsibility_organisation');

// ---------------------------------------------------------------------------------------------------
// Column constructors for the read side. `fact: true` marks a column whose absence means "not established"
// and is shown as such; a plain text or identifier column shows a dash when empty, because an empty note is not an
// unestablished fact.

const col = (name, type = 'text', options = {}) => ({ name, type, ...options });
const stateColumns = [col('superseded', 'state')];

// ---------------------------------------------------------------------------------------------------
// The registers.
//
// `scope`: `tenant` (no target), `operator` (one economic operator), `packaging` (one packaging),
//          `reuseSystem` (one re-use system, route placeholder `:systemId`),
//          `child` (one packaging and one row of a parent register).
// `view`:  `rows` (a paginated list), `record` (one object), `document` (a generated Annex document),
//          `custom` (a read-only result view drawn by `RegisterViews.jsx`; `custom` names which one).
// `current`: the list route takes `?current=true`, used for the "current only" filter.

export const REGISTER_GROUPS = ['parties', 'identification', 'epr', 'substances', 'reuse', 'minimisation', 'premises', 'formats', 'documentation', 'corrective', 'duties'];

export const REGISTERS = [
  // ---- Parties -------------------------------------------------------------------------------------
  {
    id: 'operators', group: 'parties', scope: 'tenant', view: 'rows',
    list: { route: '/v2/economic-operators' },
    columns: [col('legalName'), col('address', 'address'), col('contactEmail'), col('roles', 'roles', { fact: true }), col('producerRegistry', 'registry', { fact: true }), col('externalIdentifier', 'id')],
    write: {
      method: 'POST', route: '/v2/economic-operators', permission: 'packaging:write',
      fields: [
        text('legalName', { required: true }), text('registeredTradeName'), text('trademark'),
        group('address', [text('line'), text('postalCode'), text('city'), country('countryCode')]),
        text('contactEmail', { inputType: 'email' }), text('websiteUrl', { inputType: 'url' }),
        text('producerRegistryNumber'), country('producerRegistryCountry'), text('externalIdentifier'), text('supplierId'),
      ],
    },
  },
  {
    id: 'operator-roles', group: 'parties', scope: 'operator', view: 'rows',
    list: { route: '/v2/economic-operators', derive: 'roles' },
    columns: [col('role', 'enum')],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/roles', permission: 'packaging:write',
      fields: [
        choice('role', OPERATOR_ROLES, { required: true }),
        group('mandate', [
          operator('representedOperatorId', { required: true }), area('scope', { required: true }),
          text('writtenMandateReference', { required: true }), date('validFrom', { required: true }), date('validTo'), tri('excludesReservedTasks'),
        ], { required: true, showIf: isValue('role', 'authorised_representative') }),
      ],
    },
  },
  {
    id: 'operator-mandates', group: 'parties', scope: 'operator', view: 'rows',
    list: { route: '/v2/economic-operators', derive: 'mandates' },
    columns: [col('representedOperatorName'), col('representativeOperatorName'), col('scope'), col('writtenMandateReference'), col('excludesReservedTasks', 'tri', { fact: true }), col('validFrom', 'date'), col('validTo', 'date', { fact: true })],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/mandates', permission: 'packaging:write',
      fields: [
        operator('representedOperatorId', { required: true }), area('scope', { required: true }),
        text('writtenMandateReference', { required: true }), date('validFrom', { required: true }), date('validTo'), tri('excludesReservedTasks'),
      ],
    },
  },
  {
    id: 'contact-point', group: 'parties', scope: 'operator', view: 'rows',
    list: { route: '/v2/economic-operators/:id/contact-point', derive: 'history' },
    columns: [col('singlePointOfContact', 'tri'), col('createdAt', 'datetime')],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/contact-point', permission: 'packaging:write',
      fields: [tri('singlePointOfContact', { required: true })],
    },
  },
  {
    id: 'packaging-operators', group: 'parties', scope: 'packaging', view: 'rows',
    list: { route: '/v2/packaging/:id/operators' },
    columns: [col('operatorName'), col('role', 'enum'), col('validFrom', 'date'), col('validTo', 'date', { fact: true }), col('marking', 'marking', { fact: true }), col('importerDetailsLocation', 'enum', { fact: true })],
    write: {
      method: 'POST', route: '/v2/packaging/:id/operators', permission: 'packaging:write',
      fields: [
        operator('operatorId', { required: true }), choice('role', OPERATOR_ROLES, { required: true }),
        date('validFrom', { required: true }), date('validTo'),
        choice('designationBasis', DESIGNATION_BASES, { showIf: isValue('role', 'manufacturer') }),
        text('typeNumber', { showIf: isValue('role', 'manufacturer') }),
        text('batchNumber', { showIf: isValue('role', 'manufacturer') }),
        text('serialNumber', { showIf: isValue('role', 'manufacturer') }),
        choice('manufacturerDetailsLocation', MANUFACTURER_DETAILS_LOCATIONS, { showIf: isValue('role', 'manufacturer') }),
        choice('importerDetailsLocation', IMPORTER_DETAILS_LOCATIONS, { showIf: isValue('role', 'importer') }),
      ],
    },
  },
  {
    id: 'chain-of-custody', group: 'parties', scope: 'packaging', view: 'rows',
    list: { route: '/v2/packaging/:id/chain-of-custody' },
    columns: [col('fromOperatorName'), col('toOperatorName'), col('transferredOn', 'date'), col('documentReference', 'id'), col('reusability', 'enum', { fact: true }), col('retainUntil', 'date', { fact: true })],
    write: {
      method: 'POST', route: '/v2/packaging/:id/chain-of-custody', permission: 'packaging:write',
      fields: [operator('fromOperatorId', { required: true }), operator('toOperatorId', { required: true }), date('transferredOn', { required: true }), text('documentReference'), choice('reusability', REUSABILITY)],
    },
  },
  {
    id: 'markets', group: 'parties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/markets' },
    columns: [col('countryCode'), col('marketRole', 'enum', { fact: true }), col('firstMadeAvailableOn', 'date', { fact: true }), col('withdrawnOn', 'date', { fact: true }), col('origin', 'enum'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/markets', permission: 'gap:manage', correction: true,
      fields: [country('countryCode', { required: true }), choice('marketRole', MARKET_ROLES), date('firstMadeAvailableOn'), date('withdrawnOn'), supersedes()],
    },
  },

  // ---- Identification ------------------------------------------------------------------------------
  {
    id: 'identification', group: 'identification', scope: 'packaging', view: 'rows',
    list: { route: '/v2/packaging/:id/identification' },
    columns: [col('element', 'id'), col('elementKind', 'enum'), col('medium', 'enum'), col('accompanyingDocumentReason', 'text')],
    write: {
      method: 'POST', route: '/v2/packaging/:id/identification', permission: 'packaging:write',
      fields: [
        text('element', { required: true }), choice('elementKind', IDENTIFICATION_KINDS, { required: true }),
        choice('medium', IDENTIFICATION_MEDIA, { required: true }),
        text('accompanyingDocumentReason', { showIf: isValue('medium', 'accompanying_document') }),
      ],
    },
  },

  // ---- Substances ----------------------------------------------------------------------------------
  {
    id: 'substance-facts', group: 'substances', scope: 'packaging', view: 'record',
    list: { route: '/v2/packaging/:id/substance-facts' },
    columns: [col('foodContact', 'tri'), col('foodContactBasis', 'enum', { fact: true }), col('crystalGlass', 'enum', { fact: true }), col('crystalGlassConditionsMet', 'tri'), col('crystalGlassManufacturedOn', 'date', { fact: true })],
    // The one register that is a record rather than a log: the API updates the packaging's own facts in place and
    // audits the change. It is a PATCH, so "not sent" and "sent as not established" are different things.
    write: {
      method: 'PATCH', route: '/v2/packaging/:id/substance-facts', permission: 'packaging:write', patch: true,
      fields: [
        tri('foodContact', { patch: true }), choice('foodContactBasis', FOOD_CONTACT_BASES, { patch: true }),
        choice('crystalGlass', CRYSTAL_GLASS_VALUES, { patch: true }), tri('crystalGlassConditionsMet', { patch: true }),
        date('crystalGlassManufacturedOn', { patch: true }),
      ],
    },
  },
  {
    id: 'heavy-metals', group: 'substances', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/heavy-metal-results' },
    columns: [col('componentId', 'id'), col('metal', 'enum'), col('value', 'result'), col('valueQualifier', 'enum'), col('measuredOn', 'date', { fact: true }), col('expiresOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/heavy-metal-results', permission: 'packaging:write', correction: true,
      fields: [
        text('componentId', { required: true }), choice('metal', HEAVY_METALS, { required: true }),
        choice('valueQualifier', VALUE_QUALIFIERS, { required: true }), number('value'), choice('valueUnit', CONCENTRATION_UNITS, { required: true }),
        number('detectionLimit'), date('measuredOn'), date('expiresOn'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'pfas', group: 'substances', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/pfas-results' },
    columns: [col('sampleId', 'id'), col('analysisType', 'enum'), col('substanceName', 'text'), col('value', 'result'), col('valueQualifier', 'enum'), col('laboratoryAccredited', 'tri'), col('measuredOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/pfas-results', permission: 'packaging:write', correction: true,
      fields: [
        text('sampleId', { required: true }), choice('analysisType', PFAS_ANALYSIS_TYPES, { required: true }),
        text('componentId'),
        text('substanceName', { showIf: isValue('analysisType', 'single_pfas') }),
        text('casNumber', { showIf: isValue('analysisType', 'single_pfas') }),
        choice('valueQualifier', VALUE_QUALIFIERS, { required: true }), number('value'), choice('valueUnit', CONCENTRATION_UNITS, { required: true }),
        number('detectionLimit'), number('expandedUncertainty'),
        tri('includesPolymericPfas'), tri('laboratoryAccredited'),
        date('measuredOn'), date('expiresOn'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'claims', group: 'substances', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/environmental-claims' },
    columns: [col('claimText', 'text'), col('characteristic', 'text'), col('scope', 'enum', { fact: true }), col('regulatedProperty', 'enum', { fact: true }), col('declaredBeyondMinimum', 'tri'), col('withdrawn', 'withdrawn'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/environmental-claims', permission: 'packaging:write', correction: true,
      fields: [
        area('claimText', { required: true }), text('characteristic'), choice('scope', CLAIM_SCOPES),
        text('partReference', { showIf: isValue('scope', 'part_of_packaging_unit') }),
        choice('regulatedProperty', CLAIM_PROPERTIES), tri('declaredBeyondMinimum'), text('minimumRequirementReference'), text('criterionOrMethodReference'), evidence(), supersedes(),
      ],
    },
    // A withdrawal is its own POST, not a DELETE: the claim stays on the record and reads as withdrawn.
    actions: [
      {
        id: 'withdrawal', method: 'POST', route: '/v2/packaging/:id/environmental-claims/:claimId/withdrawal', permission: 'packaging:write',
        rowParam: 'claimId', fields: [area('reason', { required: true })],
        applies: (row) => !row.superseded && !row.withdrawn,
      },
    ],
  },
  {
    id: 'claims-reviews', group: 'substances', scope: 'packaging', view: 'rows',
    list: { route: '/v2/packaging/:id/claims-reviews' },
    columns: [col('reviewedBy', 'id'), col('reviewedAt', 'datetime')],
    // An attestation with an empty body: the person and the time come from the sign-in and the clock.
    write: { method: 'POST', route: '/v2/packaging/:id/claims-reviews', permission: 'gap:manage', fields: [], emptyBody: true },
  },

  // ---- Documentation -------------------------------------------------------------------------------
  {
    id: 'technical-documentation', group: 'documentation', scope: 'packaging', view: 'document',
    list: { route: '/v2/packaging/:id/technical-documentation' },
    write: {
      method: 'POST', route: '/v2/packaging/:id/technical-documentation', permission: 'packaging:write',
      fields: [
        operator('manufacturerOperatorId', { required: true }),
        group('authorisedRepresentative', [operator('operatorId', { required: true }), { ...uuid('mandateId', { required: true }), type: 'mandate' }]),
        group('fields', [
          area('applicableRequirementsStatement'), area('riskAnalysisOfNonConformity'), area('generalDescription'), area('intendedUse'),
          area('conceptualDesignDescription'), area('materialsOfComponentsDescription'), area('drawingsExplanations'),
          area('standardsNotAppliedSolutionsDescription'), area('assessmentsDescription'), area('manufacturingControlDescription'),
        ]),
        list('drawings', [choice('kind', DRAWING_KINDS, { required: true }), text('reference', { required: true }), evidence()]),
        list('standards', [
          choice('kind', SPECIFICATION_KINDS, { required: true }), text('reference', { required: true }),
          choice('appliedScope', APPLIED_SCOPES), text('appliedParts'),
        ]),
        list('testReports', [text('reference', { required: true }), evidence()]),
        choice('reusability', REUSABILITY), date('placedOnMarketOn'),
      ],
    },
  },
  {
    id: 'declaration', group: 'documentation', scope: 'packaging', view: 'document',
    list: { route: '/v2/packaging/:id/declaration-of-conformity' },
    write: {
      method: 'POST', route: '/v2/packaging/:id/declaration-of-conformity', permission: 'gap:manage',
      fields: [
        { ...uuid('documentationId', { required: true }), type: 'documentation' }, operator('manufacturerOperatorId', { required: true }),
        operator('authorisedRepresentativeOperatorId'),
        group('fields', [
          text('declarationNumber'), text('packagingUniqueIdentification'), area('packagingDescription'), area('otherUnionActsReference'),
          text('notifiedBodyName', { showIf: isValue('notifiedBodyApplicable', 'true') }),
          text('notifiedBodyAddress', { showIf: isValue('notifiedBodyApplicable', 'true') }),
          text('notifiedBodyNumber', { showIf: isValue('notifiedBodyApplicable', 'true') }),
          area('notifiedBodyIntervention', { showIf: isValue('notifiedBodyApplicable', 'true') }),
          area('notifiedBodyCertificateDetails', { showIf: isValue('notifiedBodyApplicable', 'true') }),
          area('additionalInformation'),
        ]),
        // The API accepts `true` or no statement here; `false` is refused because it is not a statement.
        tri('otherUnionActsNoneApplicable', { noFalse: true }),
        tri('notifiedBodyApplicable'), tri('manufacturerConfirmsConformityDemonstrated'),
      ],
    },
  },
  {
    id: 'declaration-signatures', group: 'documentation', scope: 'packaging', view: 'document',
    list: { route: '/v2/packaging/:id/declaration-of-conformity' },
    write: {
      method: 'POST', route: '/v2/packaging/:id/declaration-of-conformity/signatures', permission: 'gap:manage',
      fields: [
        integer('version', { required: true, min: 1 }), text('signedOnBehalfOf', { required: true }), text('placeOfIssue', { required: true }),
        date('dateOfIssue', { required: true }), text('signatoryName', { required: true }), text('signatoryFunction', { required: true }),
        choice('signatureMethod', SIGNATURE_METHODS, { required: true }), text('signatureReference'),
      ],
    },
  },

  // ---- Corrective measures and authority requests ----------------------------------------------------
  {
    id: 'corrective-measures', group: 'corrective', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/corrective-measures' },
    columns: [col('nonconformityDescription', 'text'), col('measureKind', 'enum'), col('nonconformityIdentifiedOn', 'date'), col('measureTakenOn', 'date', { fact: true }), col('authorityNotifiedOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/corrective-measures', permission: 'gap:manage', correction: true,
      fields: [
        area('nonconformityDescription', { required: true }), text('requirementReference'), date('nonconformityIdentifiedOn', { required: true }),
        choice('measureKind', MEASURE_KINDS, { required: true }), area('measureDescription'), date('measureTakenOn'),
        area('affectedScopeDescription'), operator('actingOperatorId'), choice('actingRole', ACTING_ROLES),
        choice('authorityOrderBasis', AUTHORITY_ORDER_BASES), date('authorityDeadlineOn'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'measure-notifications', group: 'corrective', scope: 'child', view: 'rows', current: true,
    parent: { register: 'corrective-measures', param: 'measureId', label: 'nonconformityDescription' },
    list: { route: '/v2/packaging/:id/corrective-measures/:measureId/notifications' },
    columns: [col('authorityMemberState'), col('authorityName', 'text'), col('notifiedOn', 'date'), col('informedOfNonCompliance', 'tri'), col('informedOfMeasures', 'tri'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/corrective-measures/:measureId/notifications', permission: 'gap:manage', correction: true,
      fields: [
        country('authorityMemberState', { required: true }), text('authorityName'), date('notifiedOn', { required: true }), text('notificationReference'),
        tri('informedOfNonCompliance', { required: true }), tri('informedOfMeasures', { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'authority-requests', group: 'corrective', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/authority-requests' },
    columns: [col('authorityName', 'text'), col('authorityMemberState'), col('receivedOn', 'date'), col('responseDueOn', 'date'), col('response', 'requestStatus', { fact: true }), ...stateColumns],
    // The response deadline is never a field: it follows from the date of receipt and the schema computes it.
    write: {
      method: 'POST', route: '/v2/packaging/:id/authority-requests', permission: 'gap:manage', correction: true,
      fields: [
        date('receivedOn', { required: true }), text('authorityName', { required: true }), country('authorityMemberState', { required: true }),
        text('requestReference'), area('subjectDescription', { required: true }), area('requestReasons'), languages('authorityLanguages'), choice('actingRole', ACTING_ROLES), supersedes(),
      ],
    },
  },
  {
    id: 'authority-responses', group: 'corrective', scope: 'child', view: 'rows', current: true,
    parent: { register: 'authority-requests', param: 'requestId', label: 'subjectDescription' },
    list: { route: '/v2/packaging/:id/authority-requests/:requestId/responses' },
    columns: [col('respondedOn', 'date'), col('completeness', 'enum'), col('deliveryForm', 'enum'), col('responseLanguages', 'languages', { fact: true }), col('description', 'text'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/authority-requests/:requestId/responses', permission: 'gap:manage', correction: true,
      fields: [
        date('respondedOn', { required: true }), choice('completeness', RESPONSE_COMPLETENESS, { required: true }),
        choice('deliveryForm', DELIVERY_FORMS, { required: true }), languages('responseLanguages'), area('description', { required: true }), evidence(), supersedes(),
      ],
    },
  },

  // ---- Importer, distributor, change log -------------------------------------------------------------
  {
    id: 'operator-verifications', group: 'duties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/operator-verifications' },
    columns: [col('operatorId', 'operatorRef'), col('operatorRole', 'enum'), col('verificationKind', 'enum'), col('verifiedOn', 'date'), col('outcome', 'enum'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/operator-verifications', permission: 'gap:manage', correction: true,
      fields: [
        operator('operatorId', { required: true }), choice('operatorRole', DUTY_OPERATOR_ROLES, { required: true }),
        // The list of kinds depends on the role: the API refuses a kind that belongs to the other one.
        choice('verificationKind', VERIFICATION_KINDS, { required: true, optionsBy: 'operatorRole', optionsMap: VERIFICATION_KINDS_BY_ROLE }),
        date('verifiedOn', { required: true }), choice('outcome', OUTCOMES, { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'change-log', group: 'duties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/change-log' },
    columns: [col('changedAt', 'date'), col('changeKind', 'enum'), col('changeDescription', 'text'), col('conformityMayBeAffected', 'tri'), col('reassessmentRequired', 'tri'), col('reassessmentAssessmentId', 'id'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/change-log', permission: 'gap:manage', correction: true,
      fields: [
        date('changedAt', { required: true }), choice('changeKind', CHANGE_KINDS, { required: true }), area('changeDescription', { required: true }),
        tri('conformityMayBeAffected', { required: true }), tri('reassessmentRequired', { required: true }),
        { ...uuid('reassessmentAssessmentId', { showIf: isValue('reassessmentRequired', 'true') }), type: 'assessment' }, supersedes(),
      ],
    },
  },

  // ---- Articles 21, 22, 11, 12(9), 7, 5(1), 25 and Annex V (migrations 057 to 061) -------------------------------
  {
    id: 'deemed-manufacturer-facts', group: 'parties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/deemed-manufacturer-facts' },
    columns: [col('operatorId', 'operatorRef'), col('operatorRole', 'enum'), col('triggerKind', 'enum'), col('occurredOn', 'date', { fact: true }), col('modificationCouldAffectCompliance', 'tri'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/deemed-manufacturer-facts', permission: 'gap:manage', correction: true,
      fields: [
        operator('operatorId', { required: true }), choice('operatorRole', DUTY_OPERATOR_ROLES, { required: true }),
        choice('triggerKind', DEEMED_MANUFACTURER_TRIGGERS, { required: true }), date('occurredOn'),
        area('modificationDescription', { showIf: isValue('triggerKind', 'modification_of_placed_packaging') }),
        tri('modificationCouldAffectCompliance', { showIf: isValue('triggerKind', 'modification_of_placed_packaging') }),
        evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'micro-enterprise-statements', group: 'parties', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/micro-enterprise-statements' },
    columns: [col('isMicroEnterprise', 'tri'), col('validFrom', 'date'), col('validTo', 'date', { fact: true }), col('basisReference', 'text'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/micro-enterprise-statements', permission: 'gap:manage', correction: true,
      fields: [tri('isMicroEnterprise', { required: true }), date('validFrom', { required: true }), date('validTo'), text('basisReference'), evidence(), supersedes()],
    },
  },
  {
    id: 'epr-references', group: 'identification', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/epr-references' },
    columns: [col('countryCode'), col('producerOperatorId', 'operatorRef', { fact: true }), col('registrationReference', 'text', { fact: true }), col('identifiedByDataCarrier', 'tri'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/epr-references', permission: 'packaging:write', correction: true,
      fields: [
        // The market is found from the country when it is not named; no screen asks a person for a market identifier.
        field('marketId', 'uuid', { hidden: true }), country('countryCode', { required: true }), operator('producerOperatorId'),
        text('registrationReference'), tri('identifiedByDataCarrier'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'beverage-bottle-fact', group: 'substances', scope: 'packaging', view: 'record',
    list: { route: '/v2/packaging/:id/beverage-bottle-fact' },
    columns: [col('singleUseBeverageBottle', 'tri')],
    write: {
      method: 'PATCH', route: '/v2/packaging/:id/beverage-bottle-fact', permission: 'packaging:write', patch: true,
      fields: [tri('singleUseBeverageBottle', { patch: true })],
    },
  },
  {
    id: 'substances-assessments', group: 'substances', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/substances-assessments' },
    columns: [col('assessedOn', 'date'), col('outcome', 'enum'), col('assessorOperatorId', 'operatorRef', { fact: true }), col('measuresDescription', 'text'), col('substances', 'substances'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/substances-assessments', permission: 'packaging:write', correction: true,
      fields: [date('assessedOn', { required: true }), operator('assessorOperatorId'), choice('outcome', ASSESSMENT_OUTCOMES, { required: true }), area('measuresDescription'), evidence(), supersedes()],
    },
  },
  {
    id: 'substance-entries', group: 'substances', scope: 'child', view: 'rows', current: true,
    parent: { register: 'substances-assessments', param: 'assessmentId', label: 'assessedOn' },
    list: { route: '/v2/packaging/:id/substances-assessments/:assessmentId/items' },
    columns: [col('substanceName', 'text'), col('casNumber', 'text', { fact: true }), col('ecNumber', 'text', { fact: true }), col('componentId', 'text'), col('concentrationValue', 'amount', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/substances-assessments/:assessmentId/items', permission: 'packaging:write', correction: true,
      fields: [
        text('substanceName', { required: true }), text('casNumber'), text('ecNumber'), text('componentId'),
        number('concentrationValue'), choice('concentrationUnit', CONCENTRATION_UNITS), supersedes(),
      ],
    },
  },
  {
    id: 'reuse-systems', group: 'reuse', scope: 'tenant', view: 'rows', current: true,
    list: { route: '/v2/reuse-systems' },
    columns: [col('systemName', 'text'), col('loopType', 'enum', { fact: true }), col('systemOperatorId', 'operatorRef', { fact: true }), col('description', 'text'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/reuse-systems', permission: 'packaging:write', correction: true,
      fields: [text('systemName', { required: true }), choice('loopType', LOOP_TYPES), operator('systemOperatorId'), area('description'), evidence(), supersedes()],
    },
  },
  {
    id: 'reuse-declarations', group: 'reuse', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/reuse-declarations' },
    columns: [col('reuseSystemId', 'reuseSystemRef', { fact: true }), col('rotationsDeclared', 'text', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/reuse-declarations', permission: 'packaging:write', correction: true,
      fields: [{ ...uuid('reuseSystemId'), type: 'reuseSystem' }, integer('rotationsDeclared'), evidence(), supersedes()],
    },
  },
  {
    id: 'reuse-conditions', group: 'reuse', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/reuse-conditions' },
    columns: [col('conditionKind', 'enum'), col('conditionMet', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/reuse-conditions', permission: 'packaging:write', correction: true,
      fields: [choice('conditionKind', REUSE_CONDITION_KINDS, { required: true }), tri('conditionMet', { required: true }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'format-classifications', group: 'formats', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/format-classifications' },
    columns: [col('formatClass', 'enum'), col('statedOn', 'date'), col('formatFeatures', 'formatFeatures'), ...stateColumns],
    // Only the features of the chosen row are asked for and sent; the others stay unestablished, because the API refuses
    // a feature that belongs to another row of Annex V.
    write: {
      method: 'POST', route: '/v2/packaging/:id/format-classifications', permission: 'packaging:write', correction: true,
      fields: [
        choice('formatClass', FORMAT_CLASSES, { required: true }), date('statedOn', { required: true }),
        tri('groupedForConveniencePurchase', { showIf: isValue('formatClass', 'annex_v_1_single_use_plastic_grouped') }), tri('groupedNecessaryForHandling', { showIf: isValue('formatClass', 'annex_v_1_single_use_plastic_grouped') }),
        tri('unprocessedFreshFruitVegetables', { showIf: isValue('formatClass', 'annex_v_2_fresh_fruit_vegetables_unprocessed') }), number('prepackedContentMassG', { showIf: isValue('formatClass', 'annex_v_2_fresh_fruit_vegetables_unprocessed') }),
        tri('filledAndConsumedOnPremises', { showIf: isValue('formatClass', 'annex_v_3_horeca_filled_and_consumed_on_premises') }), tri('horecaEstablishmentHasDrinkingWater', { showIf: isValue('formatClass', 'annex_v_3_horeca_filled_and_consumed_on_premises') }),
        tri('individualPortionCondiment', { showIf: isValue('formatClass', 'annex_v_4_horeca_individual_portions') }), tri('providedWithTakeawayReadyFood', { showIf: isValue('formatClass', 'annex_v_4_horeca_individual_portions') }), tri('medicalIndividualisedCareSetting', { showIf: isValue('formatClass', 'annex_v_4_horeca_individual_portions') }),
        tri('accommodationIndividualBookingOnly', { showIf: isValue('formatClass', 'annex_v_5_accommodation_individual_booking') }),
        number('wallThicknessMicrons', { showIf: isValue('formatClass', 'annex_v_6_very_lightweight_carrier_bag') }), tri('requiredForHygiene', { showIf: isValue('formatClass', 'annex_v_6_very_lightweight_carrier_bag') }), tri('looseFoodWastagePrevention', { showIf: isValue('formatClass', 'annex_v_6_very_lightweight_carrier_bag') }),
        evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'format-derogations', group: 'formats', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/format-derogations' },
    columns: [col('countryCode'), col('derogationKind', 'enum'), col('annexVRow', 'text'), col('derogationEffect', 'enum'), col('inForceFrom', 'date', { fact: true }), col('inForceTo', 'date', { fact: true }), ...stateColumns],
    // A derogation is a statement of a Member State. `derogationEffect` is computed by the database from the kind and never sent.
    write: {
      method: 'POST', route: '/v2/packaging/:id/format-derogations', permission: 'gap:manage', correction: true,
      fields: [
        field('marketId', 'uuid', { hidden: true }), country('countryCode', { required: true }), choice('derogationKind', DEROGATION_KINDS, { required: true }),
        choice('annexVRow', ANNEX_V_ROWS, { required: true, asInteger: true }), text('memberStateInstrumentReference'),
        date('instrumentAdoptedOn', { showIf: isValue('derogationKind', 'art_25_2_maintained_restriction') }),
        date('inForceFrom'), date('inForceTo'),
        text('restrictedMaterialDescription', { showIf: isValue('derogationKind', 'art_25_2_maintained_restriction') }),
        operator('microEnterpriseOperatorId', { required: true, showIf: isValue('derogationKind', 'art_25_4_micro_enterprise_allowance') }),
        tri('technicallyInfeasibleToAvoid', { showIf: isValue('derogationKind', 'art_25_4_micro_enterprise_allowance') }),
        tri('technicallyInfeasibleToAccessReuseInfrastructure', { showIf: isValue('derogationKind', 'art_25_4_micro_enterprise_allowance') }),
        choice('exemptionReason', EXEMPTION_REASONS, { required: true, showIf: isValue('derogationKind', 'annex_v_point_2_exemption') }),
        evidence(), supersedes(),
      ],
    },
  },

  // ---- Extended producer responsibility (migrations 067 to 069; routes of `epr-routes.mjs`) --------------------------
  {
    id: 'epr-categories', group: 'epr', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/epr-categories' },
    columns: [col('annexIICategory', 'text'), col('evidenceId', 'id', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/epr-categories', permission: 'packaging:write', correction: true,
      fields: [integer('annexIICategory', { required: true, min: 1 }), evidence(), supersedes()],
    },
  },
  {
    id: 'market-quantities', group: 'epr', scope: 'packaging', view: 'rows', current: true, extras: 'quantity-import',
    list: { route: '/v2/packaging/:id/market-quantities' },
    columns: [col('countryCode'), col('periodStart', 'date'), col('periodEnd', 'date'), col('quantity', 'text'), col('quantityUnit', 'enum'), col('source', 'enum'), ...stateColumns],
    extraRoutes: ['POST /v2/market-quantities/import'],
    write: {
      method: 'POST', route: '/v2/packaging/:id/market-quantities', permission: 'packaging:write', correction: true,
      fields: [
        country('countryCode', { required: true }), date('periodStart', { required: true }), date('periodEnd', { required: true }),
        number('quantity', { required: true, min: 0 }), choice('quantityUnit', QUANTITY_UNITS, { required: true }), choice('source', QUANTITY_SOURCES, { required: true }),
        text('sourceReference'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'epr-status', group: 'epr', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/epr-status' },
    columns: [col('countryCode'), col('basis', 'enum'), col('registrationNumber', 'text', { fact: true }), col('registeredOn', 'date', { fact: true }), col('fulfilmentMode', 'enum', { fact: true }), ...EPR_STATUS_REGISTRATION_COLUMNS, ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/epr-status', permission: 'gap:manage', correction: true,
      fields: [
        country('countryCode', { required: true }), choice('basis', PRODUCER_BASES, { required: true }), text('brandNames'),
        text('nationalIdentificationCode'), text('taxIdentificationNumber'), text('registrationNumber'), date('registeredOn'),
        ...EPR_STATUS_REGISTRATION_FIELDS,
        choice('fulfilmentMode', FULFILMENT_MODES),
        text('proName', { showIf: isPro }), text('proNationalIdentificationCode', { showIf: isPro }),
        date('proAgreementValidFrom', { showIf: isPro }), date('proAgreementValidTo', { showIf: isPro }),
        ...EPR_STATUS_ORGANISATION_FIELDS,
        evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'epr-mandates', group: 'epr', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/epr-mandates' },
    columns: [col('representativeOperatorId', 'operatorRef'), col('countryCode'), col('writtenMandateReference', 'text'), col('validFrom', 'date'), col('validTo', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/epr-mandates', permission: 'gap:manage', correction: true,
      fields: [
        operator('representativeOperatorId', { required: true }), country('countryCode', { required: true }), text('writtenMandateReference', { required: true }),
        date('validFrom', { required: true }), date('validTo'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'epr-change-notifications', group: 'epr', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/registration-change-notifications' },
    columns: [col('countryCode'), col('changedOn', 'date'), col('notifiedOn', 'date'), col('notificationKind', 'enum'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/registration-change-notifications', permission: 'gap:manage', correction: true,
      fields: [country('countryCode', { required: true }), date('changedOn', { required: true }), date('notifiedOn'), choice('notificationKind', ['changed_information', 'permanent_cessation']), evidence(), supersedes()],
    },
  },
  // ---- Registers added by migrations 082 to 084 ------------------------------------------
  {
    id: 'own-name-arrangements', group: 'parties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/own-name-arrangements' },
    columns: [col('brandOwnerOperatorId', 'operatorRef'), col('supplierOperatorId', 'operatorRef'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/own-name-arrangements', permission: 'packaging:write', correction: true,
      fields: [operator('brandOwnerOperatorId', { required: true }), operator('supplierOperatorId', { required: true }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'importer-retention-records', group: 'duties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/importer-retention-records' },
    columns: [col('importerOperatorId', 'operatorRef'), col('reusability', 'enum'), col('placedOnMarketOn', 'date'), col('declarationCopyHeld', 'tri'), col('documentationAccessEnsured', 'tri'), col('keptUntil', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/importer-retention-records', permission: 'packaging:write', correction: true,
      fields: [
        operator('importerOperatorId', { required: true }), choice('reusability', REUSABILITY, { required: true }), date('placedOnMarketOn', { required: true }),
        tri('declarationCopyHeld', { required: true }), tri('documentationAccessEnsured', { required: true }), date('keptUntil', { required: true }),
        date('statedOn', { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'recipient-completeness-statements', group: 'parties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/recipient-completeness-statements' },
    columns: [col('operatorId', 'operatorRef'), col('recipientsComplete', 'tri'), col('basisDescription', 'text'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/recipient-completeness-statements', permission: 'packaging:write', correction: true,
      fields: [operator('operatorId', { required: true }), tri('recipientsComplete', { required: true }), area('basisDescription'), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'epr-authorisations', group: 'epr', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/epr-authorisations' },
    columns: [col('countryCode'), col('authorisationStatus', 'enum'), col('authorityName', 'text'), col('authorisationReference', 'text'), col('appliedOn', 'date', { fact: true }), col('grantedOn', 'date', { fact: true }), col('validUntil', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/epr-authorisations', permission: 'gap:manage', correction: true,
      fields: [
        country('countryCode', { required: true }), choice('authorisationStatus', AUTHORISATION_STATUSES, { required: true }),
        text('authorityName'), text('authorisationReference', { showIf: isValue('authorisationStatus', 'granted') }),
        date('appliedOn', { showIf: (values) => values.authorisationStatus === 'applied' || values.authorisationStatus === 'granted' }),
        date('grantedOn', { showIf: isValue('authorisationStatus', 'granted') }), date('validUntil', { showIf: isValue('authorisationStatus', 'granted') }),
        evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'epr-authorisation-changes', group: 'epr', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/epr-authorisation-changes' },
    columns: [col('countryCode'), col('changeKind', 'enum'), col('changedOn', 'date'), col('notificationState', 'enum'), col('notifiedOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/epr-authorisation-changes', permission: 'gap:manage', correction: true,
      fields: [
        country('countryCode', { required: true }), choice('changeKind', AUTHORISATION_CHANGE_KINDS, { required: true }), date('changedOn', { required: true }),
        choice('notificationState', AUTHORISATION_NOTIFICATION_STATES, { required: true }), date('notifiedOn', { showIf: isValue('notificationState', 'notified') }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'epr-data-transfers', group: 'epr', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/epr-data-transfers' },
    columns: [col('recipientKind', 'enum'), col('recipientName', 'text'), col('countryCode'), col('transferredOn', 'date'), col('registrationReference', 'text', { fact: true }), col('selfCertifiedOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/epr-data-transfers', permission: 'gap:manage', correction: true,
      fields: [
        choice('recipientKind', TRANSFER_RECIPIENT_KINDS, { required: true }), text('recipientName', { required: true }), operator('recipientOperatorId'),
        country('countryCode', { required: true }), date('transferredOn', { required: true }),
        text('contractReference', { showIf: isValue('recipientKind', 'fulfilment_service_provider') }),
        text('registrationReference'), date('selfCertifiedOn'), text('selfCertifiedBy'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'epr-end-user-information', group: 'epr', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/epr-end-user-information' },
    columns: [col('countryCode'), col('item', 'enum'), col('state', 'enum'), col('providedBy', 'enum', { fact: true }), col('channel', 'enum', { fact: true }), col('informationUpdatedOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/epr-end-user-information', permission: 'gap:manage', correction: true,
      fields: [
        country('countryCode', { required: true }), choice('item', END_USER_ITEMS, { required: true }), choice('state', END_USER_STATES, { required: true }),
        choice('providedBy', END_USER_PROVIDERS),
        choice('channel', END_USER_CHANNELS, { required: true, showIf: isValue('state', 'provided') }),
        text('informationUrl', { inputType: 'url', showIf: isValue('state', 'provided') }),
        date('informationUpdatedOn', { showIf: isValue('state', 'provided') }),
        evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'epr-annual-statement', group: 'epr', scope: 'tenant', view: 'custom', custom: 'epr-statement',
    list: { route: '/v2/epr/annual-statement' },
    columns: [],
  },
  {
    id: 'epr-rule-inputs', group: 'epr', scope: 'packaging', view: 'custom', custom: 'result-tree',
    list: { route: '/v2/packaging/:id/epr-rule-inputs' },
    columns: [],
  },

  // ---- Re-use systems, minimisation, premises and transport packaging (migrations 070 to 073) --------------------------
  {
    id: 'reuse-system-facts', group: 'reuse', scope: 'reuseSystem', view: 'rows', current: true,
    list: { route: '/v2/reuse-systems/:systemId/facts' },
    columns: [col('hasSystemOperator', 'tri'), col('establishedBeforeEntryIntoForce', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/reuse-systems/:systemId/facts', permission: 'packaging:write', correction: true,
      fields: [tri('hasSystemOperator'), tri('establishedBeforeEntryIntoForce'), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'reuse-system-markets', group: 'reuse', scope: 'reuseSystem', view: 'rows', current: true,
    list: { route: '/v2/reuse-systems/:systemId/markets' },
    columns: [col('countryCode'), col('usesExistingSystem', 'tri'), col('hasCollectionIncentive', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/reuse-systems/:systemId/markets', permission: 'packaging:write', correction: true,
      fields: [
        country('countryCode', { required: true }), tri('usesExistingSystem'), tri('hasCollectionIncentive'),
        area('incentiveDescription', { showIf: isValue('hasCollectionIncentive', 'true') }), date('statedOn', { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'reuse-system-requirements', group: 'reuse', scope: 'reuseSystem', view: 'rows', current: true,
    list: { route: '/v2/reuse-systems/:systemId/requirements' },
    columns: [col('requirementPoint', 'enum'), col('isMet', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/reuse-systems/:systemId/requirements', permission: 'packaging:write', correction: true,
      fields: [choice('requirementPoint', REQUIREMENT_POINTS, { required: true }), tri('isMet', { required: true }), area('basisDescription'), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'reuse-system-confirmations', group: 'reuse', scope: 'reuseSystem', view: 'rows', current: true,
    list: { route: '/v2/reuse-systems/:systemId/confirmations' },
    columns: [col('participantOperatorId', 'operatorRef'), col('participantAction', 'enum'), col('confirmationStatus', 'enum'), col('requestedOn', 'date'), col('confirmedOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/reuse-systems/:systemId/confirmations', permission: 'packaging:write', correction: true,
      fields: [
        operator('participantOperatorId', { required: true }), choice('participantAction', PARTICIPANT_ACTIONS, { required: true }),
        choice('confirmationStatus', CONFIRMATION_STATUSES, { required: true }), date('requestedOn', { required: true }),
        date('confirmedOn', { required: true, showIf: isValue('confirmationStatus', 'received') }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'reuse-system-obligations', group: 'reuse', scope: 'packaging', view: 'custom', custom: 'result-tree',
    list: { route: '/v2/packaging/:id/reuse-system-obligations' },
    columns: [],
  },
  {
    id: 'annex-vi-points', group: 'reuse', scope: 'reuseSystem', view: 'custom', custom: 'result-tree',
    list: { route: '/v2/reuse-systems/:systemId/annex-vi-points' },
    columns: [],
  },
  {
    id: 'transport-classifications', group: 'reuse', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/transport-classifications' },
    columns: [col('flowKind', 'enum'), col('transportFormat', 'enum'), col('transportUse', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/transport-classifications', permission: 'packaging:write', correction: true,
      fields: [
        choice('flowKind', TRANSPORT_FLOWS, { required: true }), choice('transportFormat', TRANSPORT_FORMATS, { required: true }), tri('transportUse'),
        tri('palletStabilisationUse', { showIf: isValue('transportFormat', 'pallet_wrapping_or_strap') }), tri('dangerousGoods'), tri('customDesignedMachinery'),
        tri('flexibleFoodFeedContact', { showIf: isValue('transportFormat', 'flexible_format') }), tri('cardboardBox', { showIf: isValue('transportFormat', 'box') }),
        tri('microEnterprise'), tri('atMostOneThousandKg'),
        date('statedOn', { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'reuse-targets', group: 'reuse', scope: 'packaging', view: 'custom', custom: 'reuse-targets',
    list: { route: '/v2/packaging/:id/reuse-targets' },
    columns: [],
  },
  {
    id: 'minimisation-assessments', group: 'minimisation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/minimisation-assessments' },
    columns: [col('assessedOn', 'date'), col('minimumWeightG', 'text', { fact: true }), col('minimumVolumeCm3', 'text', { fact: true }), col('perceivedVolumeFeature', 'tri'), col('designOrTrademarkProtected', 'tri'), col('geographicalIndicationOrQualityScheme', 'tri'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/minimisation-assessments', permission: 'packaging:write', correction: true,
      fields: [
        date('assessedOn', { required: true }), number('minimumWeightG', { min: 0 }), number('minimumVolumeCm3', { min: 0 }),
        area('calculationDescription'), area('batchVariationDescription'), area('assessmentMethodDescription'), area('testResultsDescription'),
        tri('perceivedVolumeFeature'), area('perceivedVolumeFeatureDescription', { showIf: isValue('perceivedVolumeFeature', 'true') }),
        tri('designOrTrademarkProtected'),
        text('designOrTrademarkReference', { showIf: isValue('designOrTrademarkProtected', 'true') }),
        date('designOrTrademarkProtectedOn', { showIf: isValue('designOrTrademarkProtected', 'true') }),
        tri('requirementsWouldAlterDesignOrTrademark', { showIf: isValue('designOrTrademarkProtected', 'true') }),
        tri('geographicalIndicationOrQualityScheme'),
        text('geographicalIndicationReference', { showIf: isValue('geographicalIndicationOrQualityScheme', 'true') }),
        tri('reusableArt11TakenIntoAccount'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'minimisation-criteria', group: 'minimisation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/minimisation-criteria' },
    columns: [col('criterion', 'enum'), col('designRequirementDescription', 'text'), col('reductionOpportunitiesInvestigated', 'tri'), col('reliesOnMaterialSubstitutionOnly', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/minimisation-criteria', permission: 'packaging:write', correction: true,
      fields: [
        choice('criterion', MINIMISATION_CRITERIA, { required: true }), area('designRequirementDescription'), area('identificationMethodDescription'), area('reasonsDescription'),
        tri('reductionOpportunitiesInvestigated'), tri('reliesOnMaterialSubstitutionOnly'), date('statedOn', { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'minimisation-result', group: 'minimisation', scope: 'packaging', view: 'custom', custom: 'result-tree',
    list: { route: '/v2/packaging/:id/minimisation' },
    columns: [],
  },
  {
    id: 'distribution-sites', group: 'premises', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/distribution-sites' },
    columns: [col('siteReference', 'id'), col('countryCode'), col('horecaSector', 'tri'), col('salesAreaM2', 'text', { fact: true }), col('makesBeveragesTakeAway', 'tri'), col('makesReadyFoodTakeAway', 'tri'), col('offersRefill', 'tri'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/distribution-sites', permission: 'packaging:write', correction: true,
      fields: [
        text('siteReference', { required: true }), country('countryCode', { required: true }), tri('horecaSector'), number('salesAreaM2', { min: 0 }),
        tri('makesBeveragesTakeAway'), tri('makesReadyFoodTakeAway'), tri('offersRefill'), date('statedOn', { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'site-duty-statements', group: 'premises', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v2/economic-operators/:id/site-duty-statements' },
    columns: [col('siteReference', 'id'), col('dutyKind', 'enum'), col('outcome', 'enum'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/economic-operators/:id/site-duty-statements', permission: 'gap:manage', correction: true,
      fields: [
        text('siteReference', { required: true }), choice('dutyKind', SITE_DUTY_KINDS, { required: true }), choice('outcome', SITE_DUTY_OUTCOMES, { required: true }),
        date('rulesUpdatedOn', { showIf: isValue('dutyKind', 'art_28_1_refill_rules_informed') }), date('statedOn', { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'site-duty-results', group: 'premises', scope: 'operator', view: 'custom', custom: 'site-duty-results',
    list: { route: '/v2/economic-operators/:id/site-duty-results' },
    columns: [],
  },
  {
    id: 'heavy-metal-derogation-facts', group: 'substances', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/heavy-metal-derogation-facts' },
    columns: [col('factKind', 'enum'), col('factValue', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/heavy-metal-derogation-facts', permission: 'packaging:write', correction: true,
      fields: [choice('factKind', DEROGATION_FACT_KINDS, { required: true }), tri('factValue', { required: true }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'exemption-facts', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/exemption-facts' },
    columns: [col('groundKind', 'enum'), col('applies', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/exemption-facts', permission: 'packaging:write', correction: true,
      fields: [choice('groundKind', EXEMPTION_GROUND_KINDS, { required: true }), tri('applies', { required: true }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'statements', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/statements' },
    columns: [col('statementKind', 'enum'), col('statementValue', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/statements', permission: 'packaging:write', correction: true,
      fields: [choice('statementKind', PACKAGING_STATEMENT_KINDS, { required: true }), tri('statementValue', { required: true }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'annex-vii-exclusions', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/annex-vii-exclusions' },
    columns: [col('element', 'enum'), col('justification', 'text'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/annex-vii-exclusions', permission: 'packaging:write', correction: true,
      fields: [choice('element', ANNEX_VII_ELEMENTS, { required: true }), area('justification', { required: true }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'innovative-notification', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/innovative-notification' },
    columns: [col('placedOnMarketOn', 'date', { fact: true }), col('notifiedOn', 'date', { fact: true }), col('timelineIncluded', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/innovative-notification', permission: 'packaging:write', correction: true,
      fields: [date('placedOnMarketOn'), date('notifiedOn'), tri('timelineIncluded'), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'directive-2019-904', group: 'formats', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/directive-2019-904-classifications' },
    columns: [col('partBItem', 'enum'), col('applies', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/directive-2019-904-classifications', permission: 'packaging:write', correction: true,
      fields: [choice('partBItem', DIRECTIVE_2019_904_PART_B_ITEMS, { required: true }), tri('applies', { required: true }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  // Migrations 090-096: registration records of Article 44, compostability, plants, re-use counts, act criteria.
  { id: 'epr-registration-inputs', group: 'epr', scope: 'packaging', view: 'custom', custom: 'result-tree', list: { route: '/v2/packaging/:id/epr-registration-inputs' }, columns: [] },
  { id: 'component-facts', group: 'documentation', scope: 'packaging', view: 'custom', custom: 'result-tree', list: { route: '/v2/packaging/:id/component-facts' }, columns: [] },
  ...EPR_REGISTRATION_REGISTERS,
  ...PREPARED_ACTS_REGISTERS,
  ...DECLARED_REGISTERS,
  ...AWAITING_ACT_REGISTERS,
  ...ACT_INDEPENDENT_REGISTERS,
];

export const REGISTER_BY_ID = new Map(REGISTERS.map((register) => [register.id, register]));

// ---------------------------------------------------------------------------------------------------
// The route inventory this description claims to cover. The test compares it with `app.mjs`.

// Routes of migrations 090-096 that have no register screen of their own, with the reason. Each is served and tested by the API; a screen
// needs a scope the register screens do not have yet (a component, a manufacturing plant, a year and a Member State as a query), or the
// record cannot be made at all in this release. The test of the routes keeps this list from growing unseen: a route in it that the API
// stops serving is reported.
export const ROUTES_WITHOUT_OWN_SCREEN = Object.freeze([
  'GET /v2/epr/report-variant', // information for a year and a Member State: a query form, not a register
  'POST /v2/compostability/none-of-the-formats', // the several-packagings form of Article 9(1) is the bulk import of the exchange screen
  'GET /v2/manufacturing-plants/:plantCode/recycled-content-average', // scope: one manufacturing plant
  'POST /v2/economic-operators/:id/beverage-sales/import', // the CSV import of the exchange screen
  'POST /v2/packaging/:id/act-assessments', // no act is adopted, so nothing can be recorded; the screen only lists
]);

export function declaredRoutes() {
  const routes = new Set();
  for (const register of REGISTERS) {
    routes.add(`GET ${register.list.route}`);
    // A document is the JSON of its route and, as files, the same route with `.pdf` and `.txt`.
    if (register.view === 'document') { routes.add(`GET ${register.list.route}.pdf`); routes.add(`GET ${register.list.route}.txt`); }
    if (register.write) routes.add(`${register.write.method} ${register.write.route}`);
    for (const extra of register.extraRoutes || []) routes.add(extra);
    for (const action of register.actions || []) routes.add(`${action.method} ${action.route}`);
  }
  // The data exchange screens (`Exchange.jsx`) use the bulk and master data routes; the supplier routes are checked on their own.
  // The upload of a document to a packaging or an operator (`DocumentUpload.jsx`) is shown under every register that cites a file.
  for (const route of DOCUMENT_UPLOAD_ROUTES) routes.add(route);
  for (const route of EXCHANGE_ROUTES) if (!route.includes('/suppliers/') && !route.includes('/supplier-accounts/')) routes.add(route);
  // The working report (`WorkingReportPanel.jsx`), offered at the results and at the refusal of the freeze.
  for (const format of ['pdf', 'json', 'csv']) routes.add(`POST /v2/working-reports.${format}`);
  for (const route of ROUTES_WITHOUT_OWN_SCREEN) routes.add(route);
  return routes;
}

// Every field name a form of this register can send, flattened, with the path to it. A nested name is
// `parent.child`; a list item is `parent[].child`.
export function fieldPaths(fields, prefix = '') {
  const paths = [];
  for (const item of fields) {
    const path = prefix ? `${prefix}.${item.name}` : item.name;
    if (item.type === 'group') paths.push(path, ...fieldPaths(item.fields, path));
    else if (item.type === 'list') paths.push(`${path}[]`, ...fieldPaths(item.fields, `${path}[]`));
    else paths.push(path);
  }
  return paths;
}
