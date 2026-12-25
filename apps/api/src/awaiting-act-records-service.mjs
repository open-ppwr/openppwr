// SPDX-License-Identifier: Apache-2.0
//
// The registers of migrations 126 to 129: data a person states for duties whose criterion or method waits for a Commission act. No rule
// reads them, nothing is compared with a threshold and nothing is computed. The fields taken from the published draft of the implementing
// act of Article 44(14) carry its reference in every answer (`draftReference`): they may change with the adopted act.

import { defineRegister, fail, operatorScope, packagingScope } from './append-only-register.mjs';
import { registerAppendOnlyRoutes } from './reuse-route-kit.mjs';
import {
  BEVERAGE_SALES_PARTS, DESIGN_FIELD_PARAMETERS, DESIGN_PARAMETERS, DRAFT_REPORT_CATEGORY_CODES, EU_MEMBER_STATES, PERSON_TYPES, REUSE_REPORT_STATES,
} from '../../../packages/packaging-master/src/awaiting-act-records.mjs';
import { BEVERAGE_MEASURES } from '../../../packages/packaging-master/src/reuse-counts.mjs';

const statedOn = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };
const evidence = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };
const country = { name: 'countryCode', column: 'country_code', type: 'country', required: true };
const year = (name, column) => ({ name, column, type: 'integer', min: 2000, max: 2100, required: true });
const text = (name, column, max, extra = {}) => ({ name, column, type: 'text', max, ...extra });
const flag = (name, column, extra = {}) => ({ name, column, type: 'boolean', ...extra });
const percent = (name, column, extra = {}) => ({ name, column, type: 'number', min: 0, max: 100, scale: 2, ...extra });
const quantity = (name, column) => ({ name, column, type: 'number', min: 0, max: 1e12, scale: 3, required: true });
const draftDerived = [{ name: 'draftReference', column: 'draft_reference' }];

// A component named by a record about a packaging is one of a bill of materials of that packaging.
async function requireComponentOfPackaging(client, tenantId, packagingId, componentId, failWith) {
  if (componentId === null) return;
  const found = await client.query(
    `SELECT 1 FROM boms b JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
      WHERE b.tenant_id = $1 AND b.packaging_id = $2 AND l.component_id = $3 LIMIT 1`,
    [tenantId, packagingId, componentId],
  );
  if (!found.rowCount) throw failWith('REFERENCE_NOT_FOUND', 'Field "componentId" names no component of a bill of materials of this packaging.');
}

const checkComponent = (client, { identity, scope, input, fail: failWith }) =>
  requireComponentOfPackaging(client, identity.tenantId, scope.columns.packaging_id, input.componentId, failWith);

const onParameters = (field) => (values) => DESIGN_FIELD_PARAMETERS[field].includes(values.parameter);
const designFact = (field) => ({ ...field, appliesWhen: onParameters(field.name), notApplicableDetail: 'it belongs to another parameter' });

// Migration 126, Annex II, Table 4.
export const recyclingDesignStatements = defineRegister({
  prefix: 'RECYCLING_DESIGN',
  table: 'packaging_recycling_design_statements',
  entityType: 'packaging_recycling_design_statement',
  subject: 'packaging, parameter and element',
  audit: { recorded: 'packaging.recycling_design_recorded', corrected: 'packaging.recycling_design_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'parameter', column: 'parameter', type: 'enum', values: DESIGN_PARAMETERS, required: true },
    text('itemReference', 'item_reference', 128, { required: true }),
    flag('present', 'present', { required: true }),
    text('componentId', 'component_id', 128),
    text('description', 'description', 1000),
    designFact(text('materialDescription', 'material_description', 300)),
    designFact(text('adhesiveType', 'adhesive_type', 300)),
    designFact(percent('coveragePercent', 'coverage_percent')),
    designFact(flag('separableByEndUser', 'separable_by_end_user')),
    designFact(flag('separableInProcessing', 'separable_in_processing')),
    designFact(flag('firmlyAttached', 'firmly_attached')),
    designFact(flag('washableAdhesive', 'washable_adhesive')),
    designFact(flag('containsSubstancesOfConcern', 'contains_substances_of_concern')),
    statedOn, evidence,
  ],
  identity: ['parameter', 'itemReference'],
  originalKey: ['parameter', 'itemReference'],
  auditFields: ['parameter', 'present', 'statedOn'],
  filters: [{ param: 'parameter', column: 'parameter', type: 'enum', values: DESIGN_PARAMETERS }],
  check: checkComponent,
});

const PROCESS_FACTS = ['postConsumer', 'installationName', 'installationReference', 'installationCountry', 'industrialEmissionsDirectiveApplies', 'thirdCountryEmissionRulesEquivalent', 'collectionStandardEquivalent', 'recyclingTechnology'];

// Migration 127, Article 7(3) and 7(9).
export const recyclingProcessStatements = defineRegister({
  prefix: 'RECYCLING_PROCESS',
  table: 'packaging_recycling_process_statements',
  entityType: 'packaging_recycling_process_statement',
  subject: 'packaging and component',
  audit: { recorded: 'packaging.recycling_process_recorded', corrected: 'packaging.recycling_process_corrected' },
  scope: packagingScope,
  fields: [
    text('componentId', 'component_id', 128, { required: true }),
    flag('postConsumer', 'post_consumer'),
    text('installationName', 'installation_name', 300),
    text('installationReference', 'installation_reference', 128),
    { name: 'installationCountry', column: 'installation_country', type: 'country' },
    flag('industrialEmissionsDirectiveApplies', 'industrial_emissions_directive_applies', {
      appliesWhen: (values) => EU_MEMBER_STATES.includes(values.installationCountry), notApplicableDetail: 'it is stated of an installation within the Union',
    }),
    flag('thirdCountryEmissionRulesEquivalent', 'third_country_emission_rules_equivalent', {
      appliesWhen: (values) => values.installationCountry !== null && !EU_MEMBER_STATES.includes(values.installationCountry), notApplicableDetail: 'it is stated of an installation in a third country',
    }),
    flag('collectionStandardEquivalent', 'collection_standard_equivalent'),
    text('recyclingTechnology', 'recycling_technology', 500),
    statedOn, evidence,
  ],
  identity: ['componentId'],
  originalKey: ['componentId'],
  auditFields: ['postConsumer', 'installationCountry', 'industrialEmissionsDirectiveApplies', 'thirdCountryEmissionRulesEquivalent', 'collectionStandardEquivalent', 'statedOn'],
  filters: [],
  validate(values, { fail: failWith }) {
    if (PROCESS_FACTS.every((name) => values[name] === null)) throw failWith('FIELD_REQUIRED', 'At least one fact about the recycling must be stated.');
  },
  check: checkComponent,
});

// Migration 128, Article 29(6) and (7).
export const beverageSalesParts = defineRegister({
  prefix: 'BEVERAGE_SALES_PART',
  table: 'beverage_sales_part_annual',
  entityType: 'beverage_sales_part_annual',
  subject: 'distributor, Member State, year, part and measure',
  audit: { recorded: 'operator.beverage_sales_part_recorded', corrected: 'operator.beverage_sales_part_corrected' },
  scope: operatorScope,
  fields: [
    country, year('calendarYear', 'calendar_year'),
    { name: 'part', column: 'part', type: 'enum', values: BEVERAGE_SALES_PARTS, required: true },
    { name: 'measure', column: 'measure', type: 'enum', values: BEVERAGE_MEASURES, required: true },
    quantity('reusableInSystemQuantity', 'reusable_in_system_quantity'),
    quantity('otherQuantity', 'other_quantity'),
    evidence,
  ],
  identity: ['countryCode', 'calendarYear', 'part', 'measure'],
  originalKey: ['countryCode', 'calendarYear', 'part', 'measure'],
  auditFields: ['countryCode', 'calendarYear', 'part', 'measure'],
  filters: [{ param: 'part', column: 'part', type: 'enum', values: BEVERAGE_SALES_PARTS }],
});

const poolCode = text('poolCode', 'pool_code', 64, { required: true });

// Migration 128, Article 29(12). The operator of the path is the pool manager.
export const distributorPools = defineRegister({
  prefix: 'DISTRIBUTOR_POOL',
  table: 'distributor_pools',
  entityType: 'distributor_pool',
  subject: 'pool, Member State, year and beverage category',
  audit: { recorded: 'operator.distributor_pool_recorded', corrected: 'operator.distributor_pool_corrected' },
  scope: operatorScope,
  fields: [
    poolCode, country, year('calendarYear', 'calendar_year'),
    text('beverageCategory', 'beverage_category', 200, { required: true }),
    percent('marketSharePercent', 'market_share_percent'),
    flag('sameBrandName', 'same_brand_name'),
    text('contactPoint', 'contact_point', 500),
    statedOn,
  ],
  identity: ['poolCode', 'countryCode', 'calendarYear', 'beverageCategory'],
  originalKey: ['poolCode', 'countryCode', 'calendarYear', 'beverageCategory'],
  auditFields: ['countryCode', 'calendarYear', 'marketSharePercent', 'sameBrandName', 'statedOn'],
  filters: [],
});

export const distributorPoolMembers = defineRegister({
  prefix: 'DISTRIBUTOR_POOL_MEMBER',
  table: 'distributor_pool_members',
  entityType: 'distributor_pool_member',
  subject: 'pool, Member State, year and member',
  audit: { recorded: 'operator.distributor_pool_member_recorded', corrected: 'operator.distributor_pool_member_corrected' },
  scope: operatorScope,
  fields: [
    poolCode, country, year('calendarYear', 'calendar_year'),
    { name: 'memberOperatorId', column: 'member_operator_id', type: 'uuid', ref: 'economic_operators', required: true },
    flag('included', 'included', { required: true }),
    statedOn,
  ],
  identity: ['poolCode', 'countryCode', 'calendarYear', 'memberOperatorId'],
  originalKey: ['poolCode', 'countryCode', 'calendarYear', 'memberOperatorId'],
  auditFields: ['countryCode', 'calendarYear', 'memberOperatorId', 'included', 'statedOn'],
  filters: [],
  async check(client, { identity, scope, input, fail: failWith }) {
    const pool = await client.query(
      'SELECT 1 FROM distributor_pools WHERE tenant_id = $1 AND operator_id = $2 AND pool_code = $3 AND country_code = $4 AND calendar_year = $5 LIMIT 1',
      [identity.tenantId, scope.columns.operator_id, input.poolCode, input.countryCode, input.calendarYear],
    );
    if (!pool.rowCount) throw failWith('REFERENCE_NOT_FOUND', 'Field "poolCode" names no pool of this pool manager in this Member State and year; record the pool first.');
  },
});

// Migration 128, Article 31(1).
export const reuseReportSubmissions = defineRegister({
  prefix: 'REUSE_REPORT',
  table: 'reuse_report_submissions',
  entityType: 'reuse_report_submission',
  subject: 'operator, Member State and reporting year',
  audit: { recorded: 'operator.reuse_report_recorded', corrected: 'operator.reuse_report_corrected' },
  scope: operatorScope,
  fields: [
    country, year('reportingYear', 'reporting_year'),
    { name: 'submissionState', column: 'submission_state', type: 'enum', values: REUSE_REPORT_STATES, required: true },
    { name: 'submittedOn', column: 'submitted_on', type: 'date', appliesWhen: (values) => values.submissionState === 'submitted', requiredWhen: (values) => values.submissionState === 'submitted' },
    text('competentAuthority', 'competent_authority', 300),
    text('submissionReference', 'submission_reference', 128),
    evidence,
  ],
  identity: ['countryCode', 'reportingYear'],
  originalKey: ['countryCode', 'reportingYear'],
  auditFields: ['countryCode', 'reportingYear', 'submissionState', 'submittedOn'],
  filters: [],
  validate(values, { fail: failWith }) {
    // Article 31(2): the report is about a year that has ended.
    if (values.submittedOn !== null && values.submittedOn < `${values.reportingYear + 1}-01-01`) {
      throw failWith('PERIOD_INVALID', 'Field "submittedOn" is before the end of the reporting year.');
    }
  },
});

const DRAFT_TEXTS = [
  ['firstName', 'first_name', 120], ['lastName', 'last_name', 120],
  ['streetName', 'street_name', 200], ['streetNumber', 'street_number', 32], ['province', 'province', 120],
  ['otherIdentification', 'other_identification', 128],
  ['contactPersonFirstName', 'contact_person_first_name', 120], ['contactPersonLastName', 'contact_person_last_name', 120], ['contactPersonPhone', 'contact_person_phone', 64],
  ['contactPersonEmail', 'contact_person_email', 254], ['contactPersonStreetName', 'contact_person_street_name', 200], ['contactPersonStreetNumber', 'contact_person_street_number', 32],
  ['contactPersonPostalCode', 'contact_person_postal_code', 32], ['contactPersonCity', 'contact_person_city', 120], ['wasteManagementSystem', 'waste_management_system', 200],
];
const NATURAL_ONLY = ['firstName', 'lastName'];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u;

// Migration 129, DRAFT Annex I of the implementing act of Article 44(14). Personal data: nothing of it is copied into the audit chain.
export const producerDraftParticulars = defineRegister({
  prefix: 'PRODUCER_DRAFT_PARTICULARS',
  table: 'producer_draft_particulars',
  entityType: 'producer_draft_particulars',
  subject: 'operator and Member State',
  audit: { recorded: 'operator.producer_draft_particulars_recorded', corrected: 'operator.producer_draft_particulars_corrected' },
  scope: operatorScope,
  fields: [
    country,
    { name: 'personType', column: 'person_type', type: 'enum', values: PERSON_TYPES },
    ...DRAFT_TEXTS.map(([name, column, max]) => text(name, column, max, {
      ...(name === 'contactPersonEmail' ? { pattern: EMAIL, patternDetail: 'must be an e-mail address' } : {}),
      ...(NATURAL_ONLY.includes(name) ? { appliesWhen: (values) => values.personType === 'natural_person', notApplicableDetail: 'it is stated of a natural person' } : {}),
    })),
    { name: 'contactPersonCountry', column: 'contact_person_country', type: 'country' },
    statedOn,
  ],
  derived: draftDerived,
  identity: ['countryCode'],
  originalKey: ['countryCode'],
  auditFields: ['countryCode', 'statedOn'],
  filters: [],
});

// Migration 129, DRAFT Annex II Part A.
export const draftReportCategories = defineRegister({
  prefix: 'DRAFT_REPORT_CATEGORY',
  table: 'packaging_draft_report_categories',
  entityType: 'packaging_draft_report_category',
  subject: 'packaging and component',
  audit: { recorded: 'packaging.draft_report_category_recorded', corrected: 'packaging.draft_report_category_corrected' },
  scope: packagingScope,
  fields: [
    text('componentId', 'component_id', 128),
    { name: 'categoryCode', column: 'category_code', type: 'enum', values: DRAFT_REPORT_CATEGORY_CODES, required: true },
    statedOn,
  ],
  derived: draftDerived,
  identity: ['componentId'],
  originalKey: ['componentId'],
  auditFields: ['categoryCode', 'statedOn'],
  filters: [],
  check: checkComponent,
});

export const AWAITING_ACT_REGISTERS = Object.freeze({
  recyclingDesignStatements, recyclingProcessStatements, beverageSalesParts, distributorPools, distributorPoolMembers,
  reuseReportSubmissions, producerDraftParticulars, draftReportCategories,
});

export function registerAwaitingActRecordRoutes(app, deps) {
  const packagingOf = (request) => deps.requirePkgId(request.params.id);
  const operatorOf = (request) => deps.requireUuid(request.params.id);
  const packaging = (path, register) => registerAppendOnlyRoutes(app, deps, { path: `/v2/packaging/:id/${path}`, register, scopeOf: packagingOf });
  const operator = (path, register) => registerAppendOnlyRoutes(app, deps, { path: `/v2/economic-operators/:id/${path}`, register, scopeOf: operatorOf, permission: 'gap:manage' });
  packaging('recycling-design-statements', recyclingDesignStatements);
  packaging('recycling-process-statements', recyclingProcessStatements);
  packaging('draft-report-categories', draftReportCategories);
  operator('beverage-sales-parts', beverageSalesParts);
  operator('distributor-pools', distributorPools);
  operator('distributor-pool-members', distributorPoolMembers);
  operator('reuse-report-submissions', reuseReportSubmissions);
  operator('producer-draft-particulars', producerDraftParticulars);
}

export const AWAITING_ACT_ERROR_PREFIXES = Object.freeze(Object.values(AWAITING_ACT_REGISTERS).map((register) => register.prefix));
