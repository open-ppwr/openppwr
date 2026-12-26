// SPDX-License-Identifier: Apache-2.0
// Fictional example entries for the registers of migrations 120 to 132 and the environmental claim property of migration 124,
// for the ACME demonstration tenant. Pure data with fixed dates: no clock, no randomness, no environment.
//
// Everything here is invented. Organisations use reserved example.* domains; persons are obvious placeholders.
// Nothing here is a compliance position: the registers only record what a person states.

const STATED = '2026-01-15';
const REPORT = 'ACME-LAB-2026-001 (fictional test report)';
const YEAR = 2025;

export const ACME_OPERATORS = Object.freeze([
  {
    key: 'producer-de', roles: ['manufacturer'],
    body: { legalName: 'ACME Packaging Europe GmbH', contactEmail: 'compliance@acme-eu.example', address: { line: 'Beispielstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE' } },
  },
  {
    key: 'producer-pl', roles: ['manufacturer'],
    body: { legalName: 'ACME Packaging Polska Sp. z o.o.', contactEmail: 'zgodnosc@acme-pl.example', address: { line: 'ul. Przykladowa 2', postalCode: '61-001', city: 'Poznan', countryCode: 'PL' } },
  },
  {
    key: 'distributor-fr', roles: ['distributor'],
    body: { legalName: 'ACME Distribution France SAS', contactEmail: 'compliance@acme-fr.example', address: { line: '3 rue Exemple', postalCode: '75001', city: 'Paris', countryCode: 'FR' } },
  },
  {
    key: 'retailer-cz', roles: ['distributor'],
    body: { legalName: 'ACME Retail Czechia s.r.o.', contactEmail: 'compliance@acme-cz.example', address: { line: 'Vzorova 4', postalCode: '110 00', city: 'Prague', countryCode: 'CZ' } },
  },
]);

// The packaging the substance records hang on, its first component and its technical documentation.
export const ACME_DOCUMENTED = Object.freeze({
  packagingId: 'ACME-PKG-001',
  componentId: 'ACME-CMP-001',
  manufacturer: 'producer-de',
  technicalDocumentation: { reusability: 'single_use', placedOnMarketOn: '2026-01-10', testReports: [{ reference: REPORT }] },
  heavyMetalResult: { componentId: 'ACME-CMP-001', metal: 'lead', value: 5, valueUnit: 'mg/kg', valueQualifier: 'measured', measuredOn: '2026-01-10' },
  pfasResult: { componentId: 'ACME-CMP-001', sampleId: 'ACME-SAMPLE-001', analysisType: 'total_fluorine', value: 20, valueUnit: 'mg/kg', valueQualifier: 'measured', measuredOn: '2026-01-10' },
  reportReference: REPORT,
  statedOn: STATED,
});

export const ACME_CLAIM = Object.freeze({
  packagingId: 'ACME-PKG-001',
  body: { claimText: 'Contains recycled plastic (fictional example claim).', regulatedProperty: 'recycled_content', scope: 'packaging_unit' },
});

const onPackaging = (packagingId, body) => Object.freeze({ packagingId, body: Object.freeze(body) });
const ofOperator = (operator, body) => Object.freeze({ operator, body: Object.freeze(body) });
const language = (packagingId, recordKind, languageCode, extra = {}) => onPackaging(packagingId, { recordKind, languageCode, applies: true, statedOn: STATED, ...extra });
const mark = (packagingId, markReference, markKind, description, concerns) => onPackaging(packagingId, { markReference, markKind, description, concerns, present: true, likelyToMislead: false, statedOn: STATED });
const design = (parameter, itemReference, extra) => onPackaging('ACME-PKG-001', { parameter, itemReference, present: true, statedOn: STATED, ...extra });
const process = (packagingId, componentId, extra) => onPackaging(packagingId, { componentId, postConsumer: true, statedOn: STATED, ...extra });
const salesPart = (operator, countryCode, part, reusable, other) => ofOperator(operator, { countryCode, calendarYear: YEAR, part, measure: 'sales_units', reusableInSystemQuantity: reusable, otherQuantity: other });
const poolMember = (member) => ofOperator('distributor-fr', { poolCode: 'ACME-POOL-01', countryCode: 'DE', calendarYear: YEAR, member, included: true, statedOn: STATED });
const reuseReport = (operator, countryCode, extra) => ofOperator(operator, { countryCode, reportingYear: YEAR, ...extra });

// Each register: its path segment, the scope it hangs on, the fields that tell one record from another (so that a second run
// records nothing twice) and the rows. `member` in a pool member row is replaced by the identifier of that operator.
export const ACME_REGISTERS = Object.freeze([
  {
    register: 'language-records', scope: 'packaging', identity: ['recordKind', 'languageCode', 'countryCode', 'supplierId'],
    rows: [
      language('ACME-PKG-001', 'understood_by_manufacturer', 'de'),
      language('ACME-PKG-001', 'understood_by_manufacturer', 'en'),
      language('ACME-PKG-001', 'required_by_member_state', 'de', { countryCode: 'DE' }),
      language('ACME-PKG-001', 'supplier_information', 'de', { supplierId: 'ACME-SUP-001' }),
      language('ACME-PKG-001', 'technical_documentation', 'de'),
      language('ACME-PKG-001', 'declaration_of_conformity', 'de'),
      language('ACME-PKG-002', 'required_by_member_state', 'pl', { countryCode: 'PL' }),
    ],
  },
  {
    register: 'innovative-decisions', scope: 'packaging', identity: ['countryCode'],
    rows: [
      onPackaging('ACME-PKG-003', { countryCode: 'DE', decision: 'considered_not_innovative', decidedOn: '2026-01-12', statedOn: STATED }),
      onPackaging('ACME-PKG-003', { countryCode: 'FR', decision: 'considered_innovative', decidedOn: '2026-01-12', statedOn: STATED }),
      onPackaging('ACME-PKG-004', { countryCode: 'PL', decision: 'no_decision_received', statedOn: STATED }),
    ],
  },
  {
    register: 'marks', scope: 'packaging', identity: ['markReference'],
    rows: [
      mark('ACME-PKG-001', 'ACME-MARK-001', 'label', 'Fictional material composition label', 'packaging_characteristics'),
      mark('ACME-PKG-001', 'ACME-MARK-002', 'symbol', 'Fictional sorting symbol', 'waste_management_options'),
      mark('ACME-PKG-002', 'ACME-MARK-003', 'inscription', 'Fictional batch inscription', 'other'),
    ],
  },
  {
    register: 'recycling-design-statements', scope: 'packaging', identity: ['parameter', 'itemReference'],
    rows: [
      design('labels', 'ACME-LABEL-1', { componentId: 'ACME-CMP-001', materialDescription: 'Fictional paper label', adhesiveType: 'Fictional water-soluble adhesive', coveragePercent: 30, separableByEndUser: false, separableInProcessing: true }),
      design('closures_small_components', 'ACME-CAP-1', { componentId: 'ACME-CMP-033', materialDescription: 'Fictional plastic closure', firmlyAttached: true }),
      design('adhesives', 'ACME-GLUE-1', { materialDescription: 'Fictional hot-melt adhesive', washableAdhesive: true }),
      design('inks_lacquers_printing_coding', 'ACME-INK-1', { containsSubstancesOfConcern: false }),
    ],
  },
  {
    register: 'recycling-process-statements', scope: 'packaging', identity: ['componentId'],
    rows: [
      process('ACME-PKG-001', 'ACME-CMP-001', { installationName: 'Example Recycling Plant (fictional)', installationReference: 'ACME-REC-001', installationCountry: 'DE', industrialEmissionsDirectiveApplies: true }),
      process('ACME-PKG-002', 'ACME-CMP-002', { installationName: 'Sample Recycling Site (fictional)', installationCountry: 'PL', recyclingTechnology: 'Mechanical recycling (fictional)' }),
    ],
  },
  {
    register: 'draft-report-categories', scope: 'packaging', identity: ['componentId'],
    rows: [
      onPackaging('ACME-PKG-001', { componentId: 'ACME-CMP-001', categoryCode: '4.1', statedOn: STATED }),
      onPackaging('ACME-PKG-002', { categoryCode: '5.1', statedOn: STATED }),
    ],
  },
  {
    register: 'beverage-sales-parts', scope: 'operator', identity: ['countryCode', 'calendarYear', 'part', 'measure'],
    rows: [
      salesPart('distributor-fr', 'FR', 'art_29_7_a', 1200, 300),
      salesPart('distributor-fr', 'FR', 'own_brand', 400, 100),
      salesPart('retailer-cz', 'CZ', 'art_29_7_b', 250, 750),
    ],
  },
  {
    register: 'distributor-pools', scope: 'operator', identity: ['poolCode', 'countryCode', 'calendarYear', 'beverageCategory'],
    rows: [
      ofOperator('distributor-fr', { poolCode: 'ACME-POOL-01', countryCode: 'DE', calendarYear: YEAR, beverageCategory: 'Water (fictional pool)', marketSharePercent: 12.5, sameBrandName: false, contactPoint: 'pool@acme-fr.example', statedOn: STATED }),
    ],
  },
  { register: 'distributor-pool-members', scope: 'operator', identity: ['poolCode', 'countryCode', 'calendarYear', 'memberOperatorId'], rows: [poolMember('distributor-fr'), poolMember('retailer-cz')] },
  {
    register: 'reuse-report-submissions', scope: 'operator', identity: ['countryCode', 'reportingYear'],
    rows: [
      reuseReport('distributor-fr', 'FR', { submissionState: 'submitted', submittedOn: '2026-03-01', competentAuthority: 'Example Authority (fictional)', submissionReference: 'ACME-REUSE-2025-FR' }),
      reuseReport('retailer-cz', 'CZ', { submissionState: 'not_submitted' }),
    ],
  },
  {
    register: 'producer-draft-particulars', scope: 'operator', identity: ['countryCode'],
    rows: [
      ofOperator('producer-de', { countryCode: 'DE', personType: 'legal_person', streetName: 'Beispielstrasse', streetNumber: '1', contactPersonFirstName: 'Max', contactPersonLastName: 'Mustermann', contactPersonEmail: 'max.mustermann@acme-eu.example', contactPersonCountry: 'DE', statedOn: STATED }),
      ofOperator('producer-pl', { countryCode: 'PL', personType: 'legal_person', streetName: 'ul. Przykladowa', streetNumber: '2', contactPersonFirstName: 'Jan', contactPersonLastName: 'Przykladowy', contactPersonEmail: 'jan.przykladowy@acme-pl.example', contactPersonCountry: 'PL', statedOn: STATED }),
    ],
  },
  // Migrations 130 to 132: facts the text names without an act. No rule reads them.
  {
    register: 'component-separability-statements', scope: 'packaging', identity: ['componentId'],
    rows: [
      onPackaging('ACME-PKG-001', { componentId: 'ACME-CMP-001', separableUnderStress: false, basisDescription: 'Fictional handling trial', statedOn: STATED }),
    ],
  },
  {
    register: 'label-statements', scope: 'packaging', identity: ['labelKind'],
    rows: [
      onPackaging('ACME-PKG-001', { labelKind: 'material_composition', present: true, placement: 'packaging', visiblyLegiblyFirmly: true, languageCodes: 'de,en', statedOn: STATED }),
      onPackaging('ACME-PKG-002', { labelKind: 'reusable', present: false, statedOn: STATED }),
    ],
  },
  {
    register: 'data-carriers', scope: 'packaging', identity: ['carrierReference'],
    rows: [
      onPackaging('ACME-PKG-001', { carrierReference: 'ACME-QR-001', carrierType: 'qr_code', present: true, placement: 'packaging', encodedAddress: 'https://packaging.acme-eu.example/ACME-PKG-001', componentDestinationInformation: true, statedOn: STATED }),
    ],
  },
  {
    register: 'sales-area-exemption-statements', scope: 'operator', identity: ['countryCode', 'calendarYear', 'salesAreaReference'],
    rows: [
      ofOperator('retailer-cz', { countryCode: 'CZ', calendarYear: YEAR, salesAreaReference: 'ACME-SHOP-01 (fictional)', onIsland: false, municipalityPopulationDensity: 40, inPopulationCentreOver5000: false, exemptedByMemberState: false, statedOn: STATED }),
    ],
  },
]);

// Substance report links are built at run time, from the identifiers of the two results recorded above.
export const ACME_REPORT_LINK_KINDS = Object.freeze(['heavy_metal', 'pfas']);

export const ACME_REGISTER_COUNTS = Object.freeze({
  'economic-operators': ACME_OPERATORS.length,
  'technical-documentation': 1,
  'heavy-metal-results': 1,
  'pfas-results': 1,
  'environmental-claims': 1,
  'substance-report-links': ACME_REPORT_LINK_KINDS.length,
  ...Object.fromEntries(ACME_REGISTERS.map((entry) => [entry.register, entry.rows.length])),
});
