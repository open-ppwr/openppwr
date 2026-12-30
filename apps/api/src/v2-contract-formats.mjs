// SPDX-License-Identifier: Apache-2.0
//
// The routes whose `/v1` answer comes in more than one format, and the request media types and headers a client needs to call a route.
//
// A contract entry names one answer and one media type. Where `/v1` chooses the format with a parameter (`?format=pdf`) or a field of
// the body (`"format": "pdf"`), `/v2` has one route per format: the JSON route is the mirror of the `/v1` route, and each other format
// is a variant with its own path (`.../technical-documentation.pdf`), its own media type and no format parameter. A variant runs the
// very same `/v1` handler with the format fixed by the path (`v2-mirror.mjs`), so the output is the `/v1` output byte for byte.
// `docs/api/v1-capabilities.json` lists what each `/v1` route offers, and the gate checks that `/v2` offers all of it.

import { CURRENT_QUERY } from './v2-contract-s4b-kit.mjs';
import { WHOLE_NUMBER, array, closed, enumOf, integer, mapOf, nullable, text } from './v2-shapes.mjs';

// The JSON working report (`buildWorkingReport` in `packages/dossier/src/working-report.mjs`): its members are the ones that function builds.
const ID = text(256, { minLength: 1 });
const NID = text(256, { nullable: true });
const WHEN = text(64, { nullable: true });
const STANDING = enumOf(['in_force', 'historical']);
const VERSION = WHOLE_NUMBER;
const LABELLED = closed({ name: text(256), label: text(2000), note: text(2000) }, { optional: ['note'] });
const WORKING_REPORT = closed({
  documentKind: enumOf(['working_report']), frozen: { type: 'boolean' }, reviewSnapshotId: { type: 'null' }, complete: { type: 'boolean' },
  schema: enumOf(['openppwr.working-report/1.0.0']), notice: closed({ en: text(1000), pl: text(1000), de: text(1000) }),
  review: text(128, { nullable: true }), reportId: ID, generatedAt: text(64), generatorVersion: text(128), locale: enumOf(['en', 'pl', 'de']),
  organization: closed({ name: NID, disclaimer: text(4000, { nullable: true }) }),
  scope: closed({ packagingTotal: integer(0), packagingIds: nullable(array(ID)), ruleIds: nullable(array(ID)), packagingIdsNotFound: array(ID) }),
  summary: closed({
    packagingInReport: integer(0), results: integer(0), resultsInForce: integer(0), outcomes: mapOf(integer(0), 'The number of results in force per outcome.'),
    fail: integer(0), unknown: integer(0), openGaps: integer(0), openGapsWithoutOwner: integer(0), missingAssessments: integer(0),
    staleAssessments: integer(0), historicalResults: integer(0), toComplete: integer(0), evidenceOutstanding: integer(0),
    operatorRecords: integer(0),
  }),
  freezeReadiness: closed({
    ready: { type: 'boolean' }, refusalCode: text(128, { nullable: true }), packagingCount: integer(0), rulesInForce: integer(0), expectedAssessments: integer(0),
    missingAssessments: integer(0), blockingOutcomes: integer(0), openGaps: integer(0), staleAssessments: integer(0), noRulesInForce: { type: 'boolean' },
  }),
  packaging: array(closed({ id: ID, name: NID, packagingType: NID, country: NID, supplierId: NID, supplierName: NID })),
  results: array(closed({
    packagingId: ID, packagingName: NID, ruleId: ID, ruleVersion: VERSION, standing: STANDING, standingReason: NID, outcome: text(32), evaluatedAt: WHEN,
    explanation: array(text(4000)), missingInputs: array(LABELLED),
    missingEvidence: array(closed({ type: text(256), label: text(2000) })),
  })),
  missingAssessments: array(closed({ packagingId: ID, ruleId: ID, ruleVersion: VERSION })),
  staleAssessments: array(closed({ packagingId: ID })),
  gaps: array(closed({ id: ID, packagingId: ID, ruleId: ID, ruleVersion: VERSION, status: text(64), ownerId: NID, standing: STANDING, updatedAt: WHEN })),
  toComplete: array(closed({
    kind: enumOf(['input', 'evidence', 'assessment', 'reassess']), packagingId: ID, ruleId: NID, ruleVersion: nullable(VERSION), code: text(256), label: text(2000), note: text(2000, { nullable: true }),
    registers: array(closed({ id: text(256), name: text(256) })), evidence: { type: 'boolean' }, data: { type: 'boolean' },
  })),
  evidenceOutstanding: array(closed({
    packagingId: ID, supplierId: NID, supplierName: NID, evidenceType: text(256), evidenceLabel: text(2000), ruleId: ID, ruleVersion: VERSION, state: text(64),
  })),
  rulesInForce: array(closed({ ruleId: ID, version: VERSION, sourceReference: NID, effectiveFrom: WHEN, effectiveTo: WHEN })),
  upcomingRules: array(closed({ ruleId: ID, version: VERSION, sourceReference: NID, effectiveFrom: WHEN })),
  operatorRecords: array(closed({
    register: text(64), title: text(256), record: mapOf({ type: ['string', 'number', 'boolean', 'null'] }, 'The fields of the register entry; a statement of the operator, not a result.'),
    withheldFields: array(text(64)),
    references: mapOf({ type: 'string' }, 'The names, at the time of reading, of the operator, supplier, packaging and component identifiers the record carries.'),
  }, { optional: ['withheldFields', 'references'] })),
  truncated: { type: 'boolean' },
});

const ANNEX_QUERY = Object.freeze({
  version: { type: 'string', pattern: '^[1-9][0-9]{0,8}$', description: 'The version of the document; the latest when left out.' },
  locale: enumOf(['en', 'pl', 'de']),
});
const ANNEX_ERRORS = Object.freeze([400, 401, 404, 409, 422, 429]);

function variant({ summary, permission, alternativePermissions, suffix, fixed, contentType, query, body, requestHeaders, errors = ANNEX_ERRORS, status = 200, schema }) {
  return {
    summary, permission,
    ...(alternativePermissions ? { alternativePermissions } : {}),
    variant: { suffix, query: fixed.query ?? {}, ...(fixed.body ? { body: fixed.body } : {}) },
    request: { ...(query ? { query: { properties: query } } : {}), ...(body ? { body } : {}) },
    ...(requestHeaders ? { requestHeaders } : {}),
    response: { status, ...(contentType ? { contentType } : {}), ...(schema ? { schema } : {}) },
    errors: [...errors],
  };
}

const annexVariants = (route, noun, permission = 'read') => ({
  [`GET /v2/packaging/:id/${route}#text`]: variant({
    summary: `Read the ${noun} as plain text, the latest version or the one named`, permission, suffix: 'txt', fixed: { query: { format: 'text' } }, contentType: 'text/plain', query: ANNEX_QUERY,
  }),
  [`GET /v2/packaging/:id/${route}#pdf`]: variant({
    summary: `Read the ${noun} as a PDF file, the latest version or the one named`, permission, suffix: 'pdf', fixed: { query: { format: 'pdf' } }, contentType: 'application/pdf', query: ANNEX_QUERY,
  }),
});

const STATEMENT_QUERY = Object.freeze({
  year: { type: 'integer', minimum: 2000, maximum: 2100, description: 'The calendar year of the statement.' },
  countryCode: { type: 'string', pattern: '^[A-Z]{2}$' },
  producerOperatorId: { type: 'string', format: 'uuid' },
});

const WORKING_REPORT_BODY = {
  type: 'object',
  properties: {
    locale: enumOf(['en', 'pl', 'de']),
    packagingIds: { type: 'array', items: text(128, { minLength: 1 }), minItems: 1, maxItems: 500 },
    ruleIds: { type: 'array', items: text(128, { minLength: 1 }), minItems: 1, maxItems: 500 },
    subjectKinds: { type: 'array', items: { type: 'string', enum: ['packaging', 'packaging_market'] }, minItems: 1, maxItems: 2, description: 'Narrows the results and gaps to these subjects; default packaging. A packaging_market result opens its explanation with the country.' },
    country: { type: 'string', pattern: '^[A-Z]{2}$', description: 'Narrows the results and gaps of the market subject to one country.' },
  },
  additionalProperties: false,
};
const ACCEPT_LANGUAGE = Object.freeze([{ name: 'accept-language', description: 'The language of the report when "locale" is not in the body; the languages en, pl and de.', required: false }]);

export const FORMAT_DESCRIPTORS = Object.freeze({
  ...annexVariants('technical-documentation', 'Annex VII technical documentation'),
  ...annexVariants('declaration-of-conformity', 'EU declaration of conformity'),
  'GET /v2/epr/annual-statement#csv': variant({
    summary: 'Read the annual statement of the working format of one year as a CSV file; information only',
    permission: 'read', suffix: 'csv', fixed: { query: { format: 'csv' } }, contentType: 'text/csv', query: STATEMENT_QUERY, errors: [400, 401, 404, 429],
  }),
  'GET /v2/suppliers/:supplierId/evidence-requests#csv': variant({
    summary: 'Read what one supplier still owes as a CSV file',
    permission: 'read', alternativePermissions: ['read-own'], suffix: 'csv', fixed: { query: { format: 'csv' } }, contentType: 'text/csv', query: { lang: enumOf(['en', 'pl', 'de']) }, errors: [400, 401, 404, 429],
  }),
  'GET /v2/suppliers/:supplierId/evidence-requests#text': variant({
    summary: 'Read what one supplier still owes as a plain-text request in one language',
    permission: 'read', alternativePermissions: ['read-own'], suffix: 'txt', fixed: { query: { format: 'text' } }, contentType: 'text/plain',
    query: { lang: enumOf(['en', 'pl', 'de']) }, errors: [400, 401, 404, 429],
  }),
  'POST /v2/working-reports#json': variant({
    summary: 'Make the working report as a JSON document; not a declaration, nothing is stored',
    permission: 'read', suffix: 'json', fixed: { body: { format: 'json' } }, schema: WORKING_REPORT, body: WORKING_REPORT_BODY, requestHeaders: ACCEPT_LANGUAGE, errors: [400, 401, 404, 413, 429, 503],
  }),
  'POST /v2/working-reports#pdf': variant({
    summary: 'Make the working report as a PDF file; not a declaration, nothing is stored',
    permission: 'read', suffix: 'pdf', fixed: { body: { format: 'pdf' } }, contentType: 'application/pdf', body: WORKING_REPORT_BODY, requestHeaders: ACCEPT_LANGUAGE, errors: [400, 401, 404, 413, 429, 503],
  }),
  'POST /v2/working-reports#csv': variant({
    summary: 'Make the working report as a CSV file; not a declaration, nothing is stored',
    permission: 'read', suffix: 'csv', fixed: { body: { format: 'csv' } }, contentType: 'text/csv', body: WORKING_REPORT_BODY, requestHeaders: ACCEPT_LANGUAGE, errors: [400, 401, 404, 413, 429, 503],
  }),
});

export { CURRENT_QUERY };
