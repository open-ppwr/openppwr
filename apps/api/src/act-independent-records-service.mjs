// SPDX-License-Identifier: Apache-2.0
//
// The registers of migrations 130 to 132: facts the text of the Regulation names without a delegated or implementing act (Article 6(9),
// second subparagraph, Article 12 and Article 29(11)). No rule reads them, no figure is compared with a limit and no exemption is decided.

import { defineRegister, operatorScope, packagingScope } from './append-only-register.mjs';
import { registerAppendOnlyRoutes } from './reuse-route-kit.mjs';
import {
  DATA_CARRIER_PLACEMENTS, DATA_CARRIER_TYPES, LABEL_KINDS, LABEL_PLACEMENTS, TRIP_CALCULATIONS,
} from '../../../packages/packaging-master/src/act-independent-records.mjs';

const statedOn = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };
const evidence = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };
const text = (name, column, max, extra = {}) => ({ name, column, type: 'text', max, ...extra });
const flag = (name, column, extra = {}) => ({ name, column, type: 'boolean', ...extra });
const choice = (name, column, values, extra = {}) => ({ name, column, type: 'enum', values, ...extra });
const when = (test, detail) => ({ appliesWhen: test, notApplicableDetail: detail });

const componentsOfPackaging = (client, tenantId, packagingId, componentIds) => client.query(
  `SELECT DISTINCT l.component_id FROM boms b JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
    WHERE b.tenant_id = $1 AND b.packaging_id = $2 AND l.component_id = ANY($3)`,
  [tenantId, packagingId, componentIds],
);

const SEPARABLE = when((values) => values.separableUnderStress === true, 'it is stated of a component that can become separated');

// Migration 130, Article 6(9), second subparagraph.
export const componentSeparabilityStatements = defineRegister({
  prefix: 'COMPONENT_SEPARABILITY',
  table: 'packaging_component_separability_statements',
  entityType: 'packaging_component_separability_statement',
  subject: 'packaging and component',
  audit: { recorded: 'packaging.component_separability_recorded', corrected: 'packaging.component_separability_corrected' },
  scope: packagingScope,
  fields: [
    text('componentId', 'component_id', 128, { required: true }),
    flag('separableUnderStress', 'separable_under_stress', { required: true }),
    flag('separableInTransport', 'separable_in_transport', SEPARABLE),
    flag('separableInSorting', 'separable_in_sorting', SEPARABLE),
    text('separatesFromComponentId', 'separates_from_component_id', 128, SEPARABLE),
    text('basisDescription', 'basis_description', 1000),
    statedOn, evidence,
  ],
  identity: ['componentId'],
  originalKey: ['componentId'],
  auditFields: ['separableUnderStress', 'separableInTransport', 'separableInSorting', 'statedOn'],
  filters: [],
  validate(values, { fail: failWith }) {
    if (values.separableInTransport === false && values.separableInSorting === false) {
      throw failWith('FIELD_INVALID', 'Fields "separableInTransport" and "separableInSorting" are both false although "separableUnderStress" is true.');
    }
    if (values.separatesFromComponentId !== null && values.separatesFromComponentId === values.componentId) {
      throw failWith('FIELD_INVALID', 'Field "separatesFromComponentId" names the component itself.');
    }
  },
  async check(client, { identity, scope, input, fail: failWith }) {
    const named = [['componentId', input.componentId], ['separatesFromComponentId', input.separatesFromComponentId]].filter(([, value]) => value !== null);
    const found = await componentsOfPackaging(client, identity.tenantId, scope.columns.packaging_id, named.map(([, value]) => value));
    const known = new Set(found.rows.map((row) => row.component_id));
    for (const [name, value] of named) {
      if (!known.has(value)) throw failWith('REFERENCE_NOT_FOUND', `Field "${name}" names no component of a bill of materials of this packaging.`);
    }
  },
});

const PRESENT = when((values) => values.present === true, 'it is stated of a label or data carrier that is there');

// Migration 131, Article 12(1), (2), (4) and (5).
export const packagingLabelStatements = defineRegister({
  prefix: 'LABEL_STATEMENT',
  table: 'packaging_label_statements',
  entityType: 'packaging_label_statement',
  subject: 'packaging and kind of label',
  audit: { recorded: 'packaging.label_statement_recorded', corrected: 'packaging.label_statement_corrected' },
  scope: packagingScope,
  fields: [
    choice('labelKind', 'label_kind', LABEL_KINDS, { required: true }),
    flag('present', 'present', { required: true }),
    choice('placement', 'placement', LABEL_PLACEMENTS, PRESENT),
    text('placementReason', 'placement_reason', 1000, when((values) => values.placement !== null && values.placement !== 'packaging', 'it is stated of a placement other than the packaging')),
    flag('visiblyLegiblyFirmly', 'visibly_legibly_firmly', PRESENT),
    flag('availableBeforeOnlinePurchase', 'available_before_online_purchase'),
    text('languageCodes', 'language_codes', 120, { pattern: /^[a-z]{2}(,[a-z]{2}){0,29}$/u, patternDetail: 'must be ISO 639-1 codes separated by commas, for example "pl,de"' }),
    flag('distinguishedAtPointOfSale', 'distinguished_at_point_of_sale', when((values) => values.labelKind === 'reusable', 'it is stated of the reusability label')),
    statedOn, evidence,
  ],
  identity: ['labelKind'],
  originalKey: ['labelKind'],
  auditFields: ['labelKind', 'present', 'placement', 'statedOn'],
  filters: [{ param: 'labelKind', column: 'label_kind', type: 'enum', values: LABEL_KINDS }],
});

// Migration 131, Article 12(1), third subparagraph, 12(2) and 12(5).
export const packagingDataCarriers = defineRegister({
  prefix: 'DATA_CARRIER',
  table: 'packaging_data_carriers',
  entityType: 'packaging_data_carrier',
  subject: 'packaging and data carrier',
  audit: { recorded: 'packaging.data_carrier_recorded', corrected: 'packaging.data_carrier_corrected' },
  scope: packagingScope,
  fields: [
    text('carrierReference', 'carrier_reference', 128, { required: true }),
    choice('carrierType', 'carrier_type', DATA_CARRIER_TYPES, { required: true }),
    flag('present', 'present', { required: true }),
    choice('placement', 'placement', DATA_CARRIER_PLACEMENTS, PRESENT),
    text('encodedAddress', 'encoded_address', 500),
    flag('componentDestinationInformation', 'component_destination_information'),
    flag('reuseSystemInformation', 'reuse_system_information'),
    flag('collectionPointInformation', 'collection_point_information'),
    flag('labelInformation', 'label_information'),
    flag('tripTracking', 'trip_tracking'),
    choice('tripCalculation', 'trip_calculation', TRIP_CALCULATIONS),
    flag('visiblyLegiblyFirmly', 'visibly_legibly_firmly', PRESENT),
    flag('sharedWithProductInformation', 'shared_with_product_information'),
    flag('easilyDistinguishable', 'easily_distinguishable', when((values) => values.sharedWithProductInformation === true, 'it is stated of a carrier shared with the product information')),
    flag('shownWithMarketing', 'shown_with_marketing'),
    flag('personalDataLimitedToAccess', 'personal_data_limited_to_access'),
    statedOn, evidence,
  ],
  identity: ['carrierReference'],
  originalKey: ['carrierReference'],
  auditFields: ['carrierType', 'present', 'placement', 'statedOn'],
  filters: [],
});

const EXEMPTION_FACTS = ['onIsland', 'islandPopulation', 'municipalityPopulationDensity', 'inPopulationCentreOver5000', 'exemptedByMemberState'];
const EXEMPTED = when((values) => values.exemptedByMemberState === true, 'it is stated of a sales area the Member State exempts');

// Migration 132, Article 29(11). The operator of the path is the final distributor.
export const salesAreaExemptionStatements = defineRegister({
  prefix: 'SALES_AREA_EXEMPTION',
  table: 'sales_area_exemption_statements',
  entityType: 'sales_area_exemption_statement',
  subject: 'distributor, Member State, year and sales area',
  audit: { recorded: 'operator.sales_area_exemption_recorded', corrected: 'operator.sales_area_exemption_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'calendarYear', column: 'calendar_year', type: 'integer', min: 2000, max: 2100, required: true },
    text('salesAreaReference', 'sales_area_reference', 128, { required: true }),
    flag('onIsland', 'on_island'),
    { name: 'islandPopulation', column: 'island_population', type: 'integer', min: 0, max: 2_000_000_000, ...when((values) => values.onIsland === true, 'it is stated of a sales area on an island') },
    { name: 'municipalityPopulationDensity', column: 'municipality_population_density', type: 'number', min: 0, max: 1e6, scale: 2 },
    flag('inPopulationCentreOver5000', 'in_population_centre_over_5000'),
    flag('exemptedByMemberState', 'exempted_by_member_state'),
    text('exemptionReference', 'exemption_reference', 300, EXEMPTED),
    flag('reusableBeveragesSold', 'reusable_beverages_sold', EXEMPTED),
    flag('takeBackArranged', 'take_back_arranged', when((values) => values.reusableBeveragesSold === true, 'it is stated of a distributor that sells in reusable packaging')),
    statedOn, evidence,
  ],
  identity: ['countryCode', 'calendarYear', 'salesAreaReference'],
  originalKey: ['countryCode', 'calendarYear', 'salesAreaReference'],
  auditFields: ['countryCode', 'calendarYear', 'exemptedByMemberState', 'takeBackArranged', 'statedOn'],
  filters: [],
  validate(values, { fail: failWith }) {
    if (EXEMPTION_FACTS.every((name) => values[name] === null)) throw failWith('FIELD_REQUIRED', 'At least one fact about the sales area or its exemption must be stated.');
  },
});

export const ACT_INDEPENDENT_REGISTERS = Object.freeze({
  componentSeparabilityStatements, packagingLabelStatements, packagingDataCarriers, salesAreaExemptionStatements,
});

export function registerActIndependentRecordRoutes(app, deps) {
  const packagingOf = (request) => deps.requirePkgId(request.params.id);
  const operatorOf = (request) => deps.requireUuid(request.params.id);
  const packaging = (path, register) => registerAppendOnlyRoutes(app, deps, { path: `/v2/packaging/:id/${path}`, register, scopeOf: packagingOf });
  packaging('component-separability-statements', componentSeparabilityStatements);
  packaging('label-statements', packagingLabelStatements);
  packaging('data-carriers', packagingDataCarriers);
  registerAppendOnlyRoutes(app, deps, { path: '/v2/economic-operators/:id/sales-area-exemption-statements', register: salesAreaExemptionStatements, scopeOf: operatorOf, permission: 'gap:manage' });
}
