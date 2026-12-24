// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the routes that answer a computed view: the EPR annual statement, the report variant and the inputs of the
// registration and of the draft rules, the counts of re-use, the duties of a site, the points of Annex VI, the compostability of a
// packaging, and the two CSV imports. Each shape is read from the function that builds the answer (`computeAnnualStatement`,
// `reportVariant`, `computeRegistrationInputs`, `computeEprRuleInputs`, `computeTransportUnits`, `computeBeverageSales`,
// `computeSiteDuties`, `computeAnnexViPoints`, `compostabilityResult`, `recordNoneOfTheFormats`).

import { ART_9_1_FORMATS } from '../../../packages/packaging-master/src/compostability.mjs';
import { BEVERAGE_CLASSES, BEVERAGE_MEASURES, TRANSPORT_TARGETS } from '../../../packages/packaging-master/src/reuse-counts.mjs';
import { REUSE_REQUIREMENT_POINTS } from '../../../packages/packaging-master/src/reuse-systems.mjs';
import { SITE_DUTY_KINDS } from '../../../packages/packaging-master/src/site-duties.mjs';
import { READ_ERRORS, WRITE_ERRORS, recordDescriptor, writeDescriptor } from './v2-contract-s4b-kit.mjs';
import { DAY, TEXT_ID, UUID, array, closed, enumOf, integer, nullable, text } from './v2-shapes.mjs';

const COUNTRY = { type: 'string', pattern: '^[A-Z]{2}$' };
const NOTICE = closed({ en: text(2000, { minLength: 1 }), pl: text(2000, { minLength: 1 }), de: text(2000, { minLength: 1 }) });
const AT_QUERY = Object.freeze({ at: { type: 'string', format: 'date', description: 'The assessment day, YYYY-MM-DD; today when left out.' } });
const MASS = { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)?$' };
const BOOL_OR_NULL = { type: ['boolean', 'null'] };
const COUNT = { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 0 }] };
const REASON = text(128, { minLength: 1 });
const ROW_STATUS = enumOf(['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE', 'INFORMATION']);
const SCALE = { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)?$' };

// ---------------------------------------------------------------------------------------------------
// The EPR annual statement (JSON; the CSV is the .csv route)

const MASS_PAIR = { massKg: MASS, massT: MASS };
const STATEMENT = closed({
  format: enumOf(['openppwr-epr-working-format-1']), notice: NOTICE, year: integer(2000, 2100), countryCode: nullable(COUNTRY),
  rows: array(closed({ countryCode: COUNTRY, materialGroup: text(64, { minLength: 1 }), annexIICategory: nullable(integer(0, 1000)), ...MASS_PAIR, quantityRows: integer(1) })),
  byMaterial: array(closed({ countryCode: COUNTRY, materialGroup: text(64, { minLength: 1 }), ...MASS_PAIR })),
  byCategory: array(closed({ countryCode: COUNTRY, annexIICategory: nullable(integer(0, 1000)), ...MASS_PAIR })),
  totalsByCountry: array(closed({ countryCode: COUNTRY, ...MASS_PAIR })),
  unresolved: array(closed({
    countryCode: COUNTRY, packagingId: TEXT_ID, quantityId: nullable(UUID), componentId: nullable(TEXT_ID), reason: REASON,
    knownMassKg: nullable(MASS), knownMassT: nullable(MASS),
  })),
  coverage: array(closed({ countryCode: COUNTRY, packagingId: TEXT_ID, coveredDays: integer(0, 366), daysInYear: integer(365, 366), fullYear: { type: 'boolean' } })),
  includesEstimates: { type: 'boolean' },
  indicators: array(closed({
    countryCode: COUNTRY, resolvedLowerBoundKg: MASS, art44_8_lessThanTenTonnes: BOOL_OR_NULL, art44_8_reason: nullable(REASON),
    art29_13_atMostOneThousandKg: BOOL_OR_NULL, art29_13_reason: nullable(REASON), scope: enumOf(['recorded_quantities_of_the_request_only']),
  })),
  quantityRowsUsed: integer(0), complete: { type: 'boolean' }, noQuantityRecorded: { type: 'boolean' },
});

const STATEMENT_QUERY = Object.freeze({
  year: { type: 'string', pattern: '^[0-9]{4}$', description: 'The calendar year, 2000 to 2100 (required).' },
  countryCode: { type: 'string', pattern: '^[A-Z]{2}$' },
  producerOperatorId: { type: 'string', format: 'uuid' },
});

const VARIANT = closed({
  year: integer(2000, 2100), countryCode: COUNTRY, thresholdTonnes: { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)?$' }, thresholdSource: enumOf(['regulation', 'member_state_fact']),
  lessThanThreshold: BOOL_OR_NULL, reportKind: enumOf(['annex_ix_part_b_point_1', 'annex_ix_part_b_point_2'], { nullable: true }), reason: nullable(REASON),
  scope: enumOf(['recorded_quantities_of_the_request_only']), notice: NOTICE,
});

// ---------------------------------------------------------------------------------------------------
// The inputs of the registration rules and of the draft rules

const REGISTRATION_INPUT_NAMES = [
  'derived.eprRegisterOperatingFirstMarketCount', 'derived.eprRegisterOperatingRegistrationNumberMissingCount', 'derived.eprRegistrationNotAppliedCount',
  'derived.eprAvailabilityUnderRegisterCount', 'derived.eprMadeAvailableWhileUnregisteredCount', 'derived.eprApplicationCountryCount',
  'derived.eprApplicationInformationComplete', 'derived.eprReportingYearsDueCount', 'derived.eprAnnualReportsLateOrMissingCount',
  'derived.eprRegisteredChangeCount', 'derived.eprRegisteredChangesNotified',
];
const RULE_INPUT_NAMES = [
  'derived.eprAuthorisationDutyCount', 'derived.eprAuthorisationNotAppliedCount', 'derived.eprFirstMarketCount', 'derived.eprFirstMarketRegistrationMissingCount',
  'derived.eprRepresentativeRequiredCountryCount', 'derived.eprRepresentativeMandateMissingCount', 'derived.eprEndUserInformationDutyCountryCount',
  'derived.eprEndUserInformationNotProvidedCount',
];
const NAMED = (names, value) => closed(Object.fromEntries(names.map((name) => [name, value])));
const INPUT_REASON = closed({ input: text(128, { minLength: 1 }), countryCode: nullable(COUNTRY), reason: REASON, item: text(128), note: text(256) }, { optional: ['countryCode', 'item', 'note'] });

const REGISTRATION_INPUTS = closed({
  inputs: NAMED(REGISTRATION_INPUT_NAMES, { anyOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'integer', minimum: 0 }] }),
  reasons: array(INPUT_REASON), notice: NOTICE,
});
const RULE_INPUTS = closed({ inputs: NAMED(RULE_INPUT_NAMES, COUNT), reasons: array(INPUT_REASON) });

// ---------------------------------------------------------------------------------------------------
// Counts of re-use (pieces and quantities; the driver hands whole numbers over as text)

const UNITS = { anyOf: [{ type: 'string', pattern: '^[0-9]+$' }, { type: 'integer', minimum: 0 }] };
const NOT_READABLE = array(closed({ id: nullable(UUID), packagingId: nullable(TEXT_ID), reason: REASON }, { optional: ['packagingId'] }));
const REUSE_NOTICE = text(2000, { minLength: 1 });
const TRANSPORT = closed({
  byCountry: array(closed({ calendarYear: integer(2000, 2100), target: enumOf(TRANSPORT_TARGETS), countryCode: COUNTRY, reusableInSystemUnits: UNITS, otherUnits: UNITS, totalUnits: UNITS, packagingCount: integer(0) })),
  byYearAndTarget: array(closed({ calendarYear: integer(2000, 2100), target: enumOf(TRANSPORT_TARGETS), reusableInSystemUnits: UNITS, otherUnits: UNITS, totalUnits: UNITS, countries: array(COUNTRY) })),
  notReadable: NOT_READABLE, informationOnly: { type: 'boolean' }, notice: REUSE_NOTICE,
});
const BEVERAGE_TOTALS = closed({
  operatorId: UUID,
  byClass: array(closed({
    calendarYear: integer(2000, 2100), countryCode: COUNTRY, beverageClass: enumOf(BEVERAGE_CLASSES), measure: enumOf(BEVERAGE_MEASURES),
    reusableInSystemQuantity: SCALE, otherQuantity: SCALE, totalQuantity: SCALE,
  })),
  byCountryYearAndMeasure: array(closed({
    calendarYear: integer(2000, 2100), countryCode: COUNTRY, measure: enumOf(BEVERAGE_MEASURES), reusableInSystemQuantity: SCALE, otherQuantity: SCALE,
    totalQuantity: SCALE, beverageClasses: array(enumOf(BEVERAGE_CLASSES)), classesMissing: array(enumOf(BEVERAGE_CLASSES)),
  })),
  notReadable: array(closed({ id: nullable(UUID), reason: REASON })), informationOnly: { type: 'boolean' }, notice: REUSE_NOTICE,
  finalDistributor: closed({ items: array(closed({ calendarYear: integer(2000, 2100), salesAreaAtMost100m2: BOOL_OR_NULL })), informationOnly: { type: 'boolean' } }),
});

const CSV_ROW_RECORD = closed({ row: integer(1), id: UUID });
const BEVERAGE_IMPORT_DONE = closed({ status: enumOf(['accepted']), dryRun: enumOf([false]), rowsChecked: integer(0), imported: integer(0), records: array(CSV_ROW_RECORD) });
const BEVERAGE_IMPORT_CHECKED = closed({ status: enumOf(['valid']), dryRun: enumOf([true]), rowsChecked: integer(0), imported: enumOf([0]) });
const QUANTITY_IMPORT_DONE = closed({ imported: integer(0), records: array(CSV_ROW_RECORD) });

// ---------------------------------------------------------------------------------------------------
// Duties of a site and the points of Annex VI

const SITE_DUTY = closed({
  duty: enumOf(SITE_DUTY_KINDS), article: text(64, { minLength: 1 }), from: DAY, endeavour: { type: 'boolean' }, status: ROW_STATUS, reason: nullable(REASON),
});
const SITE_RESULTS = closed({
  informationOnly: { type: 'boolean' }, operatorId: UUID, microEnterprise: BOOL_OR_NULL, siteCount: integer(0), overall: enumOf(['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE']),
  counts: closed({ PASS: integer(0), FAIL: integer(0), UNKNOWN: integer(0), NOT_APPLICABLE: integer(0), INFORMATION: integer(0) }),
  sites: array(closed({ siteReference: text(256, { minLength: 1 }), countryCode: COUNTRY, overall: enumOf(['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE']), duties: array(SITE_DUTY) })),
});
const ANNEX_VI_POINTS = closed({
  reuseSystemId: UUID, loopType: enumOf(['closed_loop', 'open_loop'], { nullable: true }), informationOnly: { type: 'boolean' },
  points: array(closed({
    point: enumOf(REUSE_REQUIREMENT_POINTS), part: enumOf(['part_a', 'part_b', 'art_27_4']),
    status: enumOf(['MET', 'NOT_MET', 'UNKNOWN', 'NOT_APPLICABLE', 'EXEMPT']), reason: nullable(REASON), statedMet: BOOL_OR_NULL,
  })),
});

// ---------------------------------------------------------------------------------------------------
// Compostability (Article 9): the result and the bulk statement "none of the formats"

const COMPOSTING_STATE = enumOf(['requirement_not_stated', 'not_required', 'statement_missing', 'incompatible', 'standard_not_named', 'evidence_not_citable', 'compatible']);
const HOME_MARKET = closed({ countryCode: COUNTRY, state: COMPOSTING_STATE, standardReference: text(512) }, { optional: ['standardReference'] });
const STANDARD = nullable(text(512, { minLength: 1 }));
const FORMAT_NAMES = enumOf(Object.keys(ART_9_1_FORMATS));
const COMPOSTABILITY = closed({
  packagingId: TEXT_ID, appliesFrom: DAY, inForce: { type: 'boolean' },
  format: closed({ applies: BOOL_OR_NULL, reason: nullable(REASON), formats: array(FORMAT_NAMES) }),
  industrial: closed({ stated: BOOL_OR_NULL, reason: nullable(REASON), standardReference: STANDARD, compatible: BOOL_OR_NULL, evidenceCitable: BOOL_OR_NULL }),
  home: closed({ perMarket: array(HOME_MARKET), incompatibleMarketCount: COUNT, requiredMarketCount: COUNT }),
  documentation: closed({ complete: BOOL_OR_NULL, missing: array(text(256, { minLength: 1 })) }),
  section: closed({
    title: text(128, { minLength: 1 }), printed: { type: 'boolean' }, formats: array(FORMAT_NAMES),
    industrial: nullable(closed({ compatible: BOOL_OR_NULL, standardReference: STANDARD, evidenceCitable: BOOL_OR_NULL, reason: nullable(REASON) })),
    homeMarkets: array(HOME_MARKET), complete: BOOL_OR_NULL, missing: array(text(256, { minLength: 1 })),
  }),
  informationOnly: { type: 'boolean' },
});
const NONE_OF_THE_FORMATS = closed({
  statedOn: DAY,
  results: array(closed({ packagingId: TEXT_ID, status: enumOf(['recorded', 'already_recorded', 'packaging_not_found']), recordId: UUID }, { optional: ['recordId'] })),
  recorded: integer(0, 200),
});

export const COMPUTED_DESCRIPTORS = Object.freeze({
  'GET /v2/epr/annual-statement': recordDescriptor({
    summary: 'The EPR annual statement of a calendar year as a JSON document of the working format; the CSV form is the .csv route',
    permission: 'read', query: STATEMENT_QUERY, schema: STATEMENT, errors: READ_ERRORS,
  }),
  'GET /v2/epr/report-variant': recordDescriptor({
    summary: 'Which annual report applies to a calendar year, Annex IX Part B point 1 or 2, with the threshold and its source; information only',
    permission: 'read', query: STATEMENT_QUERY,
    schema: closed({ year: integer(2000, 2100), variants: array(VARIANT) }), errors: READ_ERRORS,
  }),
  'GET /v2/packaging/:id/epr-registration-inputs': recordDescriptor({
    summary: 'The inputs of the registration rules of Article 44 for one packaging, with the reason of every input that is not determined',
    permission: 'read', query: AT_QUERY, schema: REGISTRATION_INPUTS, errors: READ_ERRORS,
  }),
  'GET /v2/packaging/:id/epr-rule-inputs': recordDescriptor({
    summary: 'The inputs of the draft rules of Articles 44 to 55 for one packaging, read from its standing records, with the reason of every input not determined',
    permission: 'read', schema: RULE_INPUTS, errors: READ_ERRORS,
  }),
  'POST /v2/market-quantities/import': {
    summary: 'Import the quantities made available from a text/csv document, all or nothing; a refusal lists the refused rows',
    permission: 'packaging:write', requestContentTypes: ['text/csv'], bodyLimit: 2 * 1024 * 1024,
    response: { status: 201, schema: QUANTITY_IMPORT_DONE }, errors: [400, 401, 413, 415, 422, 429],
  },
  'GET /v2/reuse-counts/transport': recordDescriptor({
    summary: 'The pieces of transport packaging per year, target and Member State, summed from the standing records; information only',
    permission: 'read', query: { year: { type: 'string', pattern: '^[0-9]{4}$', description: 'Only this calendar year, 2000 to 2100.' } }, schema: TRANSPORT, errors: [400, 401, 422, 429],
  }),
  'GET /v2/economic-operators/:id/beverage-sales/totals': recordDescriptor({
    summary: 'The beverage sales of an operator summed per class, Member State, year and measure, with the final-distributor facts; information only',
    permission: 'read', schema: BEVERAGE_TOTALS, errors: READ_ERRORS, paramFormats: { id: 'uuid' },
  }),
  'POST /v2/economic-operators/:id/beverage-sales/import': {
    summary: 'Import the beverage sales of an operator from a text/csv document, all or nothing; dryRun=true checks the file and writes nothing',
    permission: 'gap:manage', paramFormats: { id: 'uuid' }, requestContentTypes: ['text/csv'], bodyLimit: 1024 * 1024,
    requestHeaders: [{ name: 'accept-language', description: 'The language of the refusal messages: en, pl or de.', required: false }],
    request: { query: { properties: { dryRun: { type: 'string', enum: ['true', 'false'], description: 'true checks the file and answers 200; the default writes it and answers 201.' } } } },
    response: { status: 201, schema: BEVERAGE_IMPORT_DONE }, otherResponses: [{ status: 200, schema: BEVERAGE_IMPORT_CHECKED }],
    errors: [400, 401, 404, 413, 415, 422, 429],
  },
  'GET /v2/economic-operators/:id/site-duty-results': recordDescriptor({
    summary: 'The duties of Articles 28 and 32 for every premises of an operator, with the status and the reason of each; information only',
    permission: 'read', query: AT_QUERY, schema: SITE_RESULTS, errors: READ_ERRORS, paramFormats: { id: 'uuid' },
  }),
  'GET /v2/reuse-systems/:systemId/annex-vi-points': recordDescriptor({
    summary: 'The points of Annex VI for one re-use system, with the exemptions that apply and the reason of every status; information only',
    permission: 'read', query: AT_QUERY, schema: ANNEX_VI_POINTS, errors: READ_ERRORS, paramFormats: { systemId: 'uuid' },
  }),
  'GET /v2/packaging/:id/compostability': recordDescriptor({
    summary: 'The compostability of one packaging under Article 9: the format, the industrial and home composting statements, and what the documentation lacks',
    permission: 'read', query: AT_QUERY, schema: COMPOSTABILITY, errors: READ_ERRORS,
  }),
  'POST /v2/compostability/none-of-the-formats': writeDescriptor({
    summary: 'State for up to 200 packagings that none of the formats of Article 9(1) applies; a packaging that already has a statement keeps it',
    permission: 'packaging:write',
    body: closed({ packagingIds: array(TEXT_ID), statedOn: DAY, evidenceId: nullable(UUID) }, { optional: ['evidenceId'] }),
    schema: NONE_OF_THE_FORMATS, errors: WRITE_ERRORS,
  }),
});


