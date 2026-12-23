// Registers of migrations 067 to 069: the extended producer responsibility (EPR) records of Regulation (EU) 2025/40.
//
//   Article 3(1)(15)   'producer': five points, (a) to (e); which one applies is stated by a person, never derived.
//   Article 44(2),(5),(7),(8), Annex IX   registration, the information of Part A, the annual quantities of Part B.
//   Article 45(3)      written mandate of an authorised representative for the EPR; 45(4), 45(7) information handed to
//                      online platforms and fulfilment service providers; 45(8) the producer answers for its accuracy.
//   Article 55(1),(2)  information to end users, points (a) to (f), by four means.
//   Annex II, Table 1  the 22 packaging categories.
//
// The implementing act of Article 44(14) (format of registration and reporting) is NOT adopted, so nothing here is a
// national register format; the suspension of Article 45(3) for small Union producers is not published in the Official
// Journal and is not modelled. The mechanics (strict input, correction by a new row, one original, audit, 405) live in
// `append-only-register.mjs`.

import { defineRegister, fail, operatorScope, packagingScope } from './append-only-register.mjs';
import { REGISTRATION_STATES } from '../../../packages/packaging-master/src/epr-registration.mjs';

export const PRODUCER_BASES = Object.freeze(['art_3_1_15_a', 'art_3_1_15_b', 'art_3_1_15_c', 'art_3_1_15_d', 'art_3_1_15_e']);
export const FULFILMENT_MODES = Object.freeze(['individual', 'producer_responsibility_organisation']);
export const TRANSFER_RECIPIENT_KINDS = Object.freeze(['online_platform', 'fulfilment_service_provider']);
export const END_USER_ITEMS = Object.freeze([
  'art_55_1_a_prevention_role', 'art_55_1_b_reuse_arrangements', 'art_55_1_c_separate_collection',
  'art_55_1_d_label_meaning', 'art_55_1_e_discarding_impact', 'art_55_1_f_compostable_packaging',
]);
export const END_USER_STATES = Object.freeze(['provided', 'not_provided']);
export const END_USER_PROVIDERS = Object.freeze(['producer', 'producer_responsibility_organisation', 'public_authority']);
export const END_USER_CHANNELS = Object.freeze(['electronic_communication', 'public_information', 'education_programmes_and_campaigns', 'signposting']);
export const QUANTITY_UNITS = Object.freeze(['piece', 'kg']);
export const QUANTITY_SOURCES = Object.freeze(['erp_extract', 'sales_records', 'supplier_statement', 'customs_declaration', 'pro_invoice', 'estimate', 'other_recorded']);

const EVIDENCE = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };
const PAST_OR_TODAY = { type: 'date' };
const PERIOD_BOUNDARY = { type: 'date', dateMin: '2000-01-01', dateMax: '2100-12-31', allowFuture: true };
const isPro = (values) => values.fulfilmentMode === 'producer_responsibility_organisation';

// ---------------------------------------------------------------------------------------------------
// Annex II category of a packaging

export const eprCategories = defineRegister({
  prefix: 'EPR_CATEGORY',
  table: 'packaging_epr_categories',
  entityType: 'packaging_epr_category',
  subject: 'packaging',
  audit: { recorded: 'packaging.epr_category_recorded', corrected: 'packaging.epr_category_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'annexIICategory', column: 'annex_ii_category', type: 'integer', min: 1, max: 22, required: true },
    EVIDENCE,
  ],
  identity: [],
  originalKey: [],
  auditFields: ['annexIICategory'],
});

// ---------------------------------------------------------------------------------------------------
// Quantities per packaging, Member State and period

export const eprQuantities = defineRegister({
  prefix: 'EPR_QUANTITY',
  table: 'packaging_market_quantities',
  entityType: 'packaging_market_quantity',
  subject: 'packaging and country',
  audit: { recorded: 'packaging.epr_quantity_recorded', corrected: 'packaging.epr_quantity_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'periodStart', column: 'period_start', ...PAST_OR_TODAY, required: true },
    { name: 'periodEnd', column: 'period_end', ...PAST_OR_TODAY, required: true },
    // Zero is a statement ("none were made available"); a quantity that is not stated is no row.
    { name: 'quantity', column: 'quantity', type: 'number', min: 0, max: 999999999999, scale: 3, required: true },
    { name: 'quantityUnit', column: 'quantity_unit', type: 'enum', values: QUANTITY_UNITS, required: true },
    { name: 'source', column: 'source', type: 'enum', values: QUANTITY_SOURCES, required: true },
    { name: 'sourceReference', column: 'source_reference', type: 'text', max: 500 },
    EVIDENCE,
  ],
  identity: ['countryCode'],
  auditFields: ['countryCode', 'periodStart', 'periodEnd', 'quantity', 'quantityUnit', 'source'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
  extraCodes: ['PERIOD_CROSSES_YEAR', 'PERIOD_OVERLAP'],
  validate(values, { fail: failWith }) {
    if (values.periodEnd < values.periodStart) {
      throw failWith('PERIOD_INVALID', 'Field "periodEnd" is earlier than "periodStart"; a period cannot end before it starts.');
    }
    if (values.periodStart.slice(0, 4) !== values.periodEnd.slice(0, 4)) {
      throw failWith('PERIOD_CROSSES_YEAR', 'Field "periodEnd" lies in another calendar year than "periodStart"; the reports are annual, so a period lies within one calendar year.');
    }
  },
  // Two standing rows of the same packaging and State never share a day: a correction REPLACES a row, an overlapping
  // addition would count the same units twice. The trigger of migration 067 is the backstop; this gives the caller the
  // refusal with a code of its own and takes the same lock first.
  async check(client, { identity, scope, input, fail: failWith }) {
    const packagingId = scope.columns.packaging_id;
    // A correction that names no row of this packaging and country, or a row that is already replaced, is refused by the
    // register with its own code (SUPERSEDES_MISMATCH, ALREADY_SUPERSEDED); the standing rows would otherwise be reported
    // here as an overlap, which hides the cause.
    if (input.supersedesId !== null) {
      const named = await client.query(
        `SELECT NOT EXISTS (SELECT 1 FROM packaging_market_quantities s WHERE s.tenant_id = q.tenant_id AND s.supersedes_id = q.id) AS standing
           FROM packaging_market_quantities q WHERE q.tenant_id = $1 AND q.id = $2 AND q.packaging_id = $3 AND q.country_code = $4`,
        [identity.tenantId, input.supersedesId, packagingId, input.countryCode],
      );
      if (!named.rowCount || named.rows[0].standing === false) return;
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${identity.tenantId}:${packagingId}:${input.countryCode}`]);
    const overlapping = await client.query(
      `SELECT 1 FROM packaging_market_quantities_current q
        WHERE q.tenant_id = $1 AND q.packaging_id = $2 AND q.country_code = $3 AND q.id IS DISTINCT FROM $4
          AND q.period_start <= $6::date AND $5::date <= q.period_end LIMIT 1`,
      [identity.tenantId, packagingId, input.countryCode, input.supersedesId, input.periodStart, input.periodEnd],
    );
    if (overlapping.rowCount) throw overlapError(failWith);
  },
});

function overlapError(failWith = (suffix, message, status) => fail(`EPR_QUANTITY_${suffix}`, message, status)) {
  return failWith('PERIOD_OVERLAP', 'The period overlaps a standing quantity of the same packaging and Member State; correct that quantity with "supersedesId" instead of adding another, which would count the same units twice.', 409);
}

// The exclusion violation the trigger raises when two writers race past the check.
export async function recordQuantity(pool, identity, packagingId, body, options) {
  try {
    return await eprQuantities.record(pool, identity, packagingId, body, options);
  } catch (error) {
    if (error?.code === '23P01') throw overlapError();
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------
// Producer status in one Member State

export const producerStatus = defineRegister({
  prefix: 'EPR_STATUS',
  table: 'producer_epr_status',
  entityType: 'producer_epr_status',
  subject: 'operator and country',
  audit: { recorded: 'economic_operator.epr_status_recorded', corrected: 'economic_operator.epr_status_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'basis', column: 'basis', type: 'enum', values: PRODUCER_BASES, required: true },
    { name: 'brandNames', column: 'brand_names', type: 'text', max: 1000 },
    { name: 'nationalIdentificationCode', column: 'national_identification_code', type: 'text', max: 128 },
    { name: 'taxIdentificationNumber', column: 'tax_identification_number', type: 'text', max: 64 },
    { name: 'registrationNumber', column: 'registration_number', type: 'text', max: 128 },
    { name: 'registeredOn', column: 'registered_on', ...PAST_OR_TODAY },
    { name: 'fulfilmentMode', column: 'fulfilment_mode', type: 'enum', values: FULFILMENT_MODES },
    { name: 'proName', column: 'pro_name', type: 'text', max: 300, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'proNationalIdentificationCode', column: 'pro_national_identification_code', type: 'text', max: 128, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'proAgreementValidFrom', column: 'pro_agreement_valid_from', ...PERIOD_BOUNDARY, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states the agreement period' },
    { name: 'proAgreementValidTo', column: 'pro_agreement_valid_to', ...PERIOD_BOUNDARY, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states the agreement period' },
    // Migration 091: the state of the registration and the items of Annex IX, Part A, that no earlier column held.
    { name: 'registrationState', column: 'registration_state', type: 'enum', values: REGISTRATION_STATES },
    { name: 'appliedOn', column: 'applied_on', ...PAST_OR_TODAY },
    { name: 'contactTelephone', column: 'contact_telephone', type: 'text', max: 64 },
    { name: 'representativeTelephone', column: 'representative_telephone', type: 'text', max: 64 },
    { name: 'proStreetAndNumber', column: 'pro_street_and_number', type: 'text', max: 300, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'proPostalCode', column: 'pro_postal_code', type: 'text', max: 32, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'proPlace', column: 'pro_place', type: 'text', max: 200, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'proCountryCode', column: 'pro_country_code', type: 'country', appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'proTelephone', column: 'pro_telephone', type: 'text', max: 64, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'proWebAddress', column: 'pro_web_address', type: 'text', max: 500, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'proEmail', column: 'pro_email', type: 'text', max: 320, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'proMandateReference', column: 'pro_mandate_reference', type: 'text', max: 300, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    { name: 'truthStatementOn', column: 'truth_statement_on', ...PAST_OR_TODAY, appliesWhen: isPro, notApplicableDetail: 'only a producer that entrusted a producer responsibility organisation states its details' },
    EVIDENCE,
  ],
  identity: ['countryCode'],
  originalKey: ['countryCode'],
  auditFields: ['countryCode', 'basis', 'fulfilmentMode', 'registeredOn', 'registrationState', 'appliedOn'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
  validate(values, { fail: failWith }) {
    if (values.registeredOn !== null && values.registrationNumber === null) {
      throw failWith('FIELD_REQUIRED', 'Field "registrationNumber" is required when "registeredOn" is stated.');
    }
    // Article 44(2) and (4): an application and a granted registration are different facts, and each state carries its own dates.
    const state = values.registrationState;
    if (state === 'registered') {
      if (values.registeredOn === null) throw failWith('FIELD_REQUIRED', 'Field "registeredOn" is required when "registrationState" is registered.');
      if (values.appliedOn !== null && values.appliedOn > values.registeredOn) throw failWith('PERIOD_INVALID', 'Field "appliedOn" is later than "registeredOn"; an application cannot follow the registration it led to.');
    } else if (state === 'applied') {
      if (values.appliedOn === null) throw failWith('FIELD_REQUIRED', 'Field "appliedOn" is required when "registrationState" is applied.');
      if (values.registeredOn !== null || values.registrationNumber !== null) throw failWith('FIELD_NOT_APPLICABLE', 'Fields "registeredOn" and "registrationNumber" describe a granted registration; with the state applied none is granted yet.');
    } else if (state === 'not_registered') {
      if (values.appliedOn !== null || values.registeredOn !== null || values.registrationNumber !== null) throw failWith('FIELD_NOT_APPLICABLE', 'A producer recorded as not registered has no application date, registration date or registration number.');
    } else if (values.appliedOn !== null) {
      throw failWith('FIELD_REQUIRED', 'Field "registrationState" is required when "appliedOn" is stated.');
    }
    if (values.proAgreementValidFrom !== null && values.proAgreementValidTo !== null && values.proAgreementValidTo < values.proAgreementValidFrom) {
      throw failWith('PERIOD_INVALID', 'Field "proAgreementValidTo" is earlier than "proAgreementValidFrom"; an agreement cannot end before it starts.');
    }
  },
});

// ---------------------------------------------------------------------------------------------------
// Written mandate of an authorised representative for the extended producer responsibility

export const eprMandates = defineRegister({
  prefix: 'EPR_MANDATE',
  table: 'epr_representative_mandates',
  entityType: 'epr_representative_mandate',
  subject: 'producer, country and representative',
  audit: { recorded: 'economic_operator.epr_mandate_recorded', corrected: 'economic_operator.epr_mandate_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'representativeOperatorId', column: 'representative_operator_id', type: 'uuid', ref: 'economic_operators', required: true },
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'writtenMandateReference', column: 'written_mandate_reference', type: 'text', max: 500, required: true },
    { name: 'validFrom', column: 'valid_from', ...PERIOD_BOUNDARY, required: true },
    { name: 'validTo', column: 'valid_to', ...PERIOD_BOUNDARY },
    EVIDENCE,
  ],
  identity: ['representativeOperatorId', 'countryCode'],
  originalKey: ['representativeOperatorId', 'countryCode', 'validFrom'],
  auditFields: ['representativeOperatorId', 'countryCode', 'validFrom', 'validTo'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
  extraCodes: ['REPRESENTATIVE_IS_PRODUCER', 'REPRESENTATIVE_COUNTRY_MISMATCH'],
  validate(values, { fail: failWith }) {
    if (values.validTo !== null && values.validTo < values.validFrom) {
      throw failWith('PERIOD_INVALID', 'Field "validTo" is earlier than "validFrom"; a mandate cannot end before it starts.');
    }
  },
  async check(client, { identity, scope, input, fail: failWith }) {
    if (input.representativeOperatorId === scope.columns.operator_id) {
      throw failWith('REPRESENTATIVE_IS_PRODUCER', 'Field "representativeOperatorId" names the producer itself; the authorised representative is another operator.');
    }
    // Article 3(1)(20): the representative is "established in the Member State" of the mandate. Refused only when the
    // representative's recorded country is known and differs; an unknown country is not a mismatch.
    const found = await client.query('SELECT country_code FROM economic_operators WHERE tenant_id = $1 AND id = $2', [identity.tenantId, input.representativeOperatorId]);
    const country = found.rows[0]?.country_code ?? null;
    if (country !== null && country !== input.countryCode) {
      throw failWith('REPRESENTATIVE_COUNTRY_MISMATCH', 'Field "countryCode" differs from the recorded country of the representative; Article 3(1), point (20) requires it to be established in the Member State of the mandate.');
    }
  },
});

// ---------------------------------------------------------------------------------------------------
// Information handed to online platforms and fulfilment service providers

const isFulfilment = (values) => values.recipientKind === 'fulfilment_service_provider';

export const eprTransfers = defineRegister({
  prefix: 'EPR_TRANSFER',
  table: 'epr_data_transfers',
  entityType: 'epr_data_transfer',
  subject: 'producer, kind of recipient and country',
  audit: { recorded: 'economic_operator.epr_data_transfer_recorded', corrected: 'economic_operator.epr_data_transfer_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'recipientKind', column: 'recipient_kind', type: 'enum', values: TRANSFER_RECIPIENT_KINDS, required: true },
    { name: 'recipientName', column: 'recipient_name', type: 'text', max: 300, required: true },
    { name: 'recipientOperatorId', column: 'recipient_operator_id', type: 'uuid', ref: 'economic_operators' },
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'transferredOn', column: 'transferred_on', ...PAST_OR_TODAY, required: true },
    { name: 'contractReference', column: 'contract_reference', type: 'text', max: 500, appliesWhen: isFulfilment, notApplicableDetail: 'a contract is concluded with a fulfilment service provider (Article 45(7))' },
    { name: 'registrationReference', column: 'registration_reference', type: 'text', max: 128 },
    { name: 'selfCertifiedOn', column: 'self_certified_on', ...PAST_OR_TODAY },
    { name: 'selfCertifiedBy', column: 'self_certified_by', type: 'text', max: 300 },
    EVIDENCE,
  ],
  identity: ['recipientKind', 'countryCode'],
  auditFields: ['recipientKind', 'countryCode', 'transferredOn'],
  filters: [
    { param: 'countryCode', column: 'country_code', type: 'country' },
    { param: 'recipientKind', column: 'recipient_kind', type: 'enum', values: TRANSFER_RECIPIENT_KINDS },
  ],
  extraCodes: ['NOTHING_STATED', 'RECIPIENT_IS_PRODUCER'],
  validate(values, { fail: failWith }) {
    if ((values.selfCertifiedOn === null) !== (values.selfCertifiedBy === null)) {
      throw failWith('FIELD_REQUIRED', `Field "${values.selfCertifiedOn === null ? 'selfCertifiedOn' : 'selfCertifiedBy'}" is required: the self-certification of Article 45(4)(b) is recorded with its date and its signatory, or not at all.`);
    }
    if (values.registrationReference === null && values.selfCertifiedOn === null) {
      throw failWith('NOTHING_STATED', 'A transfer states a registration reference, a self-certification or both; this one states neither.');
    }
  },
  async check(client, { scope, input, fail: failWith }) {
    if (input.recipientOperatorId !== null && input.recipientOperatorId === scope.columns.operator_id) {
      throw failWith('RECIPIENT_IS_PRODUCER', 'Field "recipientOperatorId" names the producer itself; the recipient is another operator.');
    }
  },
});

// ---------------------------------------------------------------------------------------------------
// Information made available to end users

const isProvided = (values) => values.state === 'provided';

export const endUserInformation = defineRegister({
  prefix: 'EPR_END_USER_INFO',
  table: 'epr_end_user_information',
  entityType: 'epr_end_user_information',
  subject: 'producer, country, item and means',
  audit: { recorded: 'economic_operator.epr_end_user_information_recorded', corrected: 'economic_operator.epr_end_user_information_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'item', column: 'item', type: 'enum', values: END_USER_ITEMS, required: true },
    { name: 'state', column: 'state', type: 'enum', values: END_USER_STATES, required: true },
    { name: 'providedBy', column: 'provided_by', type: 'enum', values: END_USER_PROVIDERS },
    { name: 'channel', column: 'channel', type: 'enum', values: END_USER_CHANNELS, appliesWhen: isProvided, requiredWhen: isProvided, notApplicableDetail: 'a means is recorded only for information that is provided' },
    {
      name: 'informationUrl', column: 'information_url', type: 'text', max: 2048, appliesWhen: isProvided,
      pattern: /^https?:\/\/[^\s/?#]+([/?#]\S*)?$/u, patternDetail: 'must be a web address starting with http:// or https://',
      notApplicableDetail: 'an address is recorded only for information that is provided',
    },
    { name: 'informationUpdatedOn', column: 'information_updated_on', ...PAST_OR_TODAY, appliesWhen: isProvided, notApplicableDetail: 'an update date is recorded only for information that is provided' },
    EVIDENCE,
  ],
  identity: ['countryCode', 'item'],
  originalKey: ['countryCode', 'item', 'channel'],
  auditFields: ['countryCode', 'item', 'state', 'providedBy', 'channel'],
  filters: [
    { param: 'countryCode', column: 'country_code', type: 'country' },
    { param: 'item', column: 'item', type: 'enum', values: END_USER_ITEMS },
  ],
});

export const EPR_REGISTERS = Object.freeze({ eprCategories, eprQuantities, producerStatus, eprMandates, eprTransfers, endUserInformation });
