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

export const OPERATOR_ROLES = ['manufacturer', 'authorised_representative', 'importer', 'distributor', 'fulfilment_service_provider', 'supplier'];
export const DESIGNATION_BASES = ['own_name_or_trademark', 'modification'];
export const MANUFACTURER_DETAILS_LOCATIONS = ['on_packaging', 'in_code'];
export const IMPORTER_DETAILS_LOCATIONS = ['on_packaging', 'digital_data_carrier', 'accompanying_document'];
export const VALUE_QUALIFIERS = ['measured', 'below_detection_limit', 'declared'];
export const PFAS_ANALYSIS_TYPES = ['single_pfas', 'targeted_sum', 'total_fluorine', 'organic_fluorine'];
export const CLAIM_SCOPES = ['packaging_unit', 'part_of_packaging_unit', 'all_packaging_of_operator'];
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

// ---------------------------------------------------------------------------------------------------
// Field constructors.
//
// Types: text, textarea, date, country, uuid, operator (a chooser over the tenant's operators), number, integer,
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
const evidence = () => uuid('evidenceId');

const isValue = (name, expected) => (values) => values[name] === expected;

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
//          `child` (one packaging and one row of a parent register).
// `view`:  `rows` (a paginated list), `record` (one object), `document` (a generated Annex document).
// `current`: the list route takes `?current=true`, used for the "current only" filter.

export const REGISTER_GROUPS = ['parties', 'identification', 'substances', 'reuse', 'formats', 'documentation', 'corrective', 'duties'];

export const REGISTERS = [
  // ---- Parties -------------------------------------------------------------------------------------
  {
    id: 'operators', group: 'parties', scope: 'tenant', view: 'rows',
    list: { route: '/v1/economic-operators' },
    columns: [col('legalName'), col('address', 'address'), col('contactEmail'), col('roles', 'roles', { fact: true }), col('producerRegistry', 'registry', { fact: true }), col('externalIdentifier', 'id')],
    write: {
      method: 'POST', route: '/v1/economic-operators', permission: 'packaging:write',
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
    list: { route: '/v1/economic-operators', derive: 'roles' },
    columns: [col('role', 'enum')],
    write: {
      method: 'POST', route: '/v1/economic-operators/:id/roles', permission: 'packaging:write',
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
    list: { route: '/v1/economic-operators', derive: 'mandates' },
    columns: [col('representedOperatorName'), col('representativeOperatorName'), col('scope'), col('writtenMandateReference'), col('excludesReservedTasks', 'tri', { fact: true }), col('validFrom', 'date'), col('validTo', 'date', { fact: true })],
    write: {
      method: 'POST', route: '/v1/economic-operators/:id/mandates', permission: 'packaging:write',
      fields: [
        operator('representedOperatorId', { required: true }), area('scope', { required: true }),
        text('writtenMandateReference', { required: true }), date('validFrom', { required: true }), date('validTo'), tri('excludesReservedTasks'),
      ],
    },
  },
  {
    id: 'contact-point', group: 'parties', scope: 'operator', view: 'rows',
    list: { route: '/v1/economic-operators/:id/contact-point', derive: 'history' },
    columns: [col('singlePointOfContact', 'tri'), col('createdAt', 'datetime')],
    write: {
      method: 'POST', route: '/v1/economic-operators/:id/contact-point', permission: 'packaging:write',
      fields: [tri('singlePointOfContact', { required: true })],
    },
  },
  {
    id: 'packaging-operators', group: 'parties', scope: 'packaging', view: 'rows',
    list: { route: '/v1/packaging/:id/operators' },
    columns: [col('operatorName'), col('role', 'enum'), col('validFrom', 'date'), col('validTo', 'date', { fact: true }), col('marking', 'marking', { fact: true }), col('importerDetailsLocation', 'enum', { fact: true })],
    write: {
      method: 'POST', route: '/v1/packaging/:id/operators', permission: 'packaging:write',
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
    list: { route: '/v1/packaging/:id/chain-of-custody' },
    columns: [col('fromOperatorName'), col('toOperatorName'), col('transferredOn', 'date'), col('documentReference', 'id'), col('reusability', 'enum', { fact: true }), col('retainUntil', 'date', { fact: true })],
    write: {
      method: 'POST', route: '/v1/packaging/:id/chain-of-custody', permission: 'packaging:write',
      fields: [operator('fromOperatorId', { required: true }), operator('toOperatorId', { required: true }), date('transferredOn', { required: true }), text('documentReference'), choice('reusability', REUSABILITY)],
    },
  },
  {
    id: 'markets', group: 'parties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/markets' },
    columns: [col('countryCode'), col('marketRole', 'enum', { fact: true }), col('firstMadeAvailableOn', 'date', { fact: true }), col('withdrawnOn', 'date', { fact: true }), col('origin', 'enum'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/markets', permission: 'gap:manage', correction: true,
      fields: [country('countryCode', { required: true }), choice('marketRole', MARKET_ROLES), date('firstMadeAvailableOn'), date('withdrawnOn'), supersedes()],
    },
  },

  // ---- Identification ------------------------------------------------------------------------------
  {
    id: 'identification', group: 'identification', scope: 'packaging', view: 'rows',
    list: { route: '/v1/packaging/:id/identification' },
    columns: [col('element', 'id'), col('elementKind', 'enum'), col('medium', 'enum'), col('accompanyingDocumentReason', 'text')],
    write: {
      method: 'POST', route: '/v1/packaging/:id/identification', permission: 'packaging:write',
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
    list: { route: '/v1/packaging/:id/substance-facts' },
    columns: [col('foodContact', 'tri'), col('foodContactBasis', 'enum', { fact: true }), col('crystalGlass', 'enum', { fact: true }), col('crystalGlassConditionsMet', 'tri'), col('crystalGlassManufacturedOn', 'date', { fact: true })],
    // The one register that is a record rather than a log: the API updates the packaging's own facts in place and
    // audits the change. It is a PATCH, so "not sent" and "sent as not established" are different things.
    write: {
      method: 'PATCH', route: '/v1/packaging/:id/substance-facts', permission: 'packaging:write', patch: true,
      fields: [
        tri('foodContact', { patch: true }), choice('foodContactBasis', FOOD_CONTACT_BASES, { patch: true }),
        choice('crystalGlass', CRYSTAL_GLASS_VALUES, { patch: true }), tri('crystalGlassConditionsMet', { patch: true }),
        date('crystalGlassManufacturedOn', { patch: true }),
      ],
    },
  },
  {
    id: 'heavy-metals', group: 'substances', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/heavy-metal-results' },
    columns: [col('componentId', 'id'), col('metal', 'enum'), col('value', 'result'), col('valueQualifier', 'enum'), col('measuredOn', 'date', { fact: true }), col('expiresOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/heavy-metal-results', permission: 'packaging:write', correction: true,
      fields: [
        text('componentId', { required: true }), choice('metal', HEAVY_METALS, { required: true }),
        choice('valueQualifier', VALUE_QUALIFIERS, { required: true }), number('value'), choice('valueUnit', CONCENTRATION_UNITS, { required: true }),
        number('detectionLimit'), date('measuredOn'), date('expiresOn'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'pfas', group: 'substances', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/pfas-results' },
    columns: [col('sampleId', 'id'), col('analysisType', 'enum'), col('substanceName', 'text'), col('value', 'result'), col('valueQualifier', 'enum'), col('laboratoryAccredited', 'tri'), col('measuredOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/pfas-results', permission: 'packaging:write', correction: true,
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
    list: { route: '/v1/packaging/:id/environmental-claims' },
    columns: [col('claimText', 'text'), col('characteristic', 'text'), col('scope', 'enum', { fact: true }), col('declaredBeyondMinimum', 'tri'), col('withdrawn', 'withdrawn'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/environmental-claims', permission: 'packaging:write', correction: true,
      fields: [
        area('claimText', { required: true }), text('characteristic'), choice('scope', CLAIM_SCOPES),
        text('partReference', { showIf: isValue('scope', 'part_of_packaging_unit') }),
        tri('declaredBeyondMinimum'), text('minimumRequirementReference'), text('criterionOrMethodReference'), evidence(), supersedes(),
      ],
    },
    // A withdrawal is its own POST, not a DELETE: the claim stays on the record and reads as withdrawn.
    actions: [
      {
        id: 'withdrawal', method: 'POST', route: '/v1/packaging/:id/environmental-claims/:claimId/withdrawal', permission: 'packaging:write',
        rowParam: 'claimId', fields: [area('reason', { required: true })],
        applies: (row) => !row.superseded && !row.withdrawn,
      },
    ],
  },
  {
    id: 'claims-reviews', group: 'substances', scope: 'packaging', view: 'rows',
    list: { route: '/v1/packaging/:id/claims-reviews' },
    columns: [col('reviewedBy', 'id'), col('reviewedAt', 'datetime')],
    // An attestation with an empty body: the person and the time come from the sign-in and the clock.
    write: { method: 'POST', route: '/v1/packaging/:id/claims-reviews', permission: 'gap:manage', fields: [], emptyBody: true },
  },

  // ---- Documentation -------------------------------------------------------------------------------
  {
    id: 'technical-documentation', group: 'documentation', scope: 'packaging', view: 'document',
    list: { route: '/v1/packaging/:id/technical-documentation' },
    write: {
      method: 'POST', route: '/v1/packaging/:id/technical-documentation', permission: 'packaging:write',
      fields: [
        operator('manufacturerOperatorId', { required: true }),
        group('authorisedRepresentative', [operator('operatorId', { required: true }), uuid('mandateId', { required: true })]),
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
    list: { route: '/v1/packaging/:id/declaration-of-conformity' },
    write: {
      method: 'POST', route: '/v1/packaging/:id/declaration-of-conformity', permission: 'gap:manage',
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
    list: { route: '/v1/packaging/:id/declaration-of-conformity' },
    write: {
      method: 'POST', route: '/v1/packaging/:id/declaration-of-conformity/signatures', permission: 'gap:manage',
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
    list: { route: '/v1/packaging/:id/corrective-measures' },
    columns: [col('nonconformityDescription', 'text'), col('measureKind', 'enum'), col('nonconformityIdentifiedOn', 'date'), col('measureTakenOn', 'date', { fact: true }), col('authorityNotifiedOn', 'date', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/corrective-measures', permission: 'gap:manage', correction: true,
      fields: [
        area('nonconformityDescription', { required: true }), text('requirementReference'), date('nonconformityIdentifiedOn', { required: true }),
        choice('measureKind', MEASURE_KINDS, { required: true }), area('measureDescription'), date('measureTakenOn'),
        area('affectedScopeDescription'), operator('actingOperatorId'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'measure-notifications', group: 'corrective', scope: 'child', view: 'rows', current: true,
    parent: { register: 'corrective-measures', param: 'measureId', label: 'nonconformityDescription' },
    list: { route: '/v1/packaging/:id/corrective-measures/:measureId/notifications' },
    columns: [col('authorityMemberState'), col('authorityName', 'text'), col('notifiedOn', 'date'), col('informedOfNonCompliance', 'tri'), col('informedOfMeasures', 'tri'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/corrective-measures/:measureId/notifications', permission: 'gap:manage', correction: true,
      fields: [
        country('authorityMemberState', { required: true }), text('authorityName'), date('notifiedOn', { required: true }), text('notificationReference'),
        tri('informedOfNonCompliance', { required: true }), tri('informedOfMeasures', { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'authority-requests', group: 'corrective', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/authority-requests' },
    columns: [col('authorityName', 'text'), col('authorityMemberState'), col('receivedOn', 'date'), col('responseDueOn', 'date'), col('response', 'requestStatus', { fact: true }), ...stateColumns],
    // The response deadline is never a field: it follows from the date of receipt and the schema computes it.
    write: {
      method: 'POST', route: '/v1/packaging/:id/authority-requests', permission: 'gap:manage', correction: true,
      fields: [
        date('receivedOn', { required: true }), text('authorityName', { required: true }), country('authorityMemberState', { required: true }),
        text('requestReference'), area('subjectDescription', { required: true }), area('requestReasons'), languages('authorityLanguages'), supersedes(),
      ],
    },
  },
  {
    id: 'authority-responses', group: 'corrective', scope: 'child', view: 'rows', current: true,
    parent: { register: 'authority-requests', param: 'requestId', label: 'subjectDescription' },
    list: { route: '/v1/packaging/:id/authority-requests/:requestId/responses' },
    columns: [col('respondedOn', 'date'), col('completeness', 'enum'), col('deliveryForm', 'enum'), col('responseLanguages', 'languages', { fact: true }), col('description', 'text'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/authority-requests/:requestId/responses', permission: 'gap:manage', correction: true,
      fields: [
        date('respondedOn', { required: true }), choice('completeness', RESPONSE_COMPLETENESS, { required: true }),
        choice('deliveryForm', DELIVERY_FORMS, { required: true }), languages('responseLanguages'), area('description', { required: true }), evidence(), supersedes(),
      ],
    },
  },

  // ---- Importer, distributor, change log -------------------------------------------------------------
  {
    id: 'operator-verifications', group: 'duties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/operator-verifications' },
    columns: [col('operatorId', 'operatorRef'), col('operatorRole', 'enum'), col('verificationKind', 'enum'), col('verifiedOn', 'date'), col('outcome', 'enum'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/operator-verifications', permission: 'gap:manage', correction: true,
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
    list: { route: '/v1/packaging/:id/change-log' },
    columns: [col('changedAt', 'date'), col('changeKind', 'enum'), col('changeDescription', 'text'), col('conformityMayBeAffected', 'tri'), col('reassessmentRequired', 'tri'), col('reassessmentAssessmentId', 'id'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/change-log', permission: 'gap:manage', correction: true,
      fields: [
        date('changedAt', { required: true }), choice('changeKind', CHANGE_KINDS, { required: true }), area('changeDescription', { required: true }),
        tri('conformityMayBeAffected', { required: true }), tri('reassessmentRequired', { required: true }),
        uuid('reassessmentAssessmentId', { showIf: isValue('reassessmentRequired', 'true') }), supersedes(),
      ],
    },
  },

  // ---- Articles 21, 22, 11, 12(9), 7, 5(1), 25 and Annex V (migrations 057 to 061) -------------------------------
  {
    id: 'deemed-manufacturer-facts', group: 'parties', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/deemed-manufacturer-facts' },
    columns: [col('operatorId', 'operatorRef'), col('operatorRole', 'enum'), col('triggerKind', 'enum'), col('occurredOn', 'date', { fact: true }), col('modificationCouldAffectCompliance', 'tri'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/deemed-manufacturer-facts', permission: 'gap:manage', correction: true,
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
    list: { route: '/v1/economic-operators/:id/micro-enterprise-statements' },
    columns: [col('isMicroEnterprise', 'tri'), col('validFrom', 'date'), col('validTo', 'date', { fact: true }), col('basisReference', 'text'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/economic-operators/:id/micro-enterprise-statements', permission: 'gap:manage', correction: true,
      fields: [tri('isMicroEnterprise', { required: true }), date('validFrom', { required: true }), date('validTo'), text('basisReference'), evidence(), supersedes()],
    },
  },
  {
    id: 'epr-references', group: 'identification', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/epr-references' },
    columns: [col('countryCode'), col('producerOperatorId', 'operatorRef', { fact: true }), col('registrationReference', 'text', { fact: true }), col('identifiedByDataCarrier', 'tri'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/epr-references', permission: 'packaging:write', correction: true,
      fields: [
        // The market is found from the country when it is not named; no screen asks a person for a market identifier.
        field('marketId', 'uuid', { hidden: true }), country('countryCode', { required: true }), operator('producerOperatorId'),
        text('registrationReference'), tri('identifiedByDataCarrier'), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'beverage-bottle-fact', group: 'substances', scope: 'packaging', view: 'record',
    list: { route: '/v1/packaging/:id/beverage-bottle-fact' },
    columns: [col('singleUseBeverageBottle', 'tri')],
    write: {
      method: 'PATCH', route: '/v1/packaging/:id/beverage-bottle-fact', permission: 'packaging:write', patch: true,
      fields: [tri('singleUseBeverageBottle', { patch: true })],
    },
  },
  {
    id: 'substances-assessments', group: 'substances', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/substances-assessments' },
    columns: [col('assessedOn', 'date'), col('outcome', 'enum'), col('assessorOperatorId', 'operatorRef', { fact: true }), col('measuresDescription', 'text'), col('substances', 'substances'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/substances-assessments', permission: 'packaging:write', correction: true,
      fields: [date('assessedOn', { required: true }), operator('assessorOperatorId'), choice('outcome', ASSESSMENT_OUTCOMES, { required: true }), area('measuresDescription'), evidence(), supersedes()],
    },
  },
  {
    id: 'substance-entries', group: 'substances', scope: 'child', view: 'rows', current: true,
    parent: { register: 'substances-assessments', param: 'assessmentId', label: 'assessedOn' },
    list: { route: '/v1/packaging/:id/substances-assessments/:assessmentId/items' },
    columns: [col('substanceName', 'text'), col('casNumber', 'text', { fact: true }), col('ecNumber', 'text', { fact: true }), col('componentId', 'text'), col('concentrationValue', 'amount', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/substances-assessments/:assessmentId/items', permission: 'packaging:write', correction: true,
      fields: [
        text('substanceName', { required: true }), text('casNumber'), text('ecNumber'), text('componentId'),
        number('concentrationValue'), choice('concentrationUnit', CONCENTRATION_UNITS), supersedes(),
      ],
    },
  },
  {
    id: 'reuse-systems', group: 'reuse', scope: 'tenant', view: 'rows', current: true,
    list: { route: '/v1/reuse-systems' },
    columns: [col('systemName', 'text'), col('loopType', 'enum', { fact: true }), col('systemOperatorId', 'operatorRef', { fact: true }), col('description', 'text'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/reuse-systems', permission: 'packaging:write', correction: true,
      fields: [text('systemName', { required: true }), choice('loopType', LOOP_TYPES), operator('systemOperatorId'), area('description'), evidence(), supersedes()],
    },
  },
  {
    id: 'reuse-declarations', group: 'reuse', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/reuse-declarations' },
    columns: [col('reuseSystemId', 'reuseSystemRef', { fact: true }), col('rotationsDeclared', 'text', { fact: true }), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/reuse-declarations', permission: 'packaging:write', correction: true,
      fields: [{ ...uuid('reuseSystemId'), type: 'reuseSystem' }, integer('rotationsDeclared'), evidence(), supersedes()],
    },
  },
  {
    id: 'reuse-conditions', group: 'reuse', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/reuse-conditions' },
    columns: [col('conditionKind', 'enum'), col('conditionMet', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/reuse-conditions', permission: 'packaging:write', correction: true,
      fields: [choice('conditionKind', REUSE_CONDITION_KINDS, { required: true }), tri('conditionMet', { required: true }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'format-classifications', group: 'formats', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/format-classifications' },
    columns: [col('formatClass', 'enum'), col('statedOn', 'date'), col('formatFeatures', 'formatFeatures'), ...stateColumns],
    // Only the features of the chosen row are asked for and sent; the others stay unestablished, because the API refuses
    // a feature that belongs to another row of Annex V.
    write: {
      method: 'POST', route: '/v1/packaging/:id/format-classifications', permission: 'packaging:write', correction: true,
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
    list: { route: '/v1/packaging/:id/format-derogations' },
    columns: [col('countryCode'), col('derogationKind', 'enum'), col('annexVRow', 'text'), col('derogationEffect', 'enum'), col('inForceFrom', 'date', { fact: true }), col('inForceTo', 'date', { fact: true }), ...stateColumns],
    // A derogation is a statement of a Member State. `derogationEffect` is computed by the database from the kind and never sent.
    write: {
      method: 'POST', route: '/v1/packaging/:id/format-derogations', permission: 'gap:manage', correction: true,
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
];

export const REGISTER_BY_ID = new Map(REGISTERS.map((register) => [register.id, register]));

// ---------------------------------------------------------------------------------------------------
// The route inventory this description claims to cover. The test compares it with `app.mjs`.

export function declaredRoutes() {
  const routes = new Set();
  for (const register of REGISTERS) {
    routes.add(`GET ${register.list.route}`);
    if (register.write) routes.add(`${register.write.method} ${register.write.route}`);
    for (const action of register.actions || []) routes.add(`${action.method} ${action.route}`);
  }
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
