// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the packaging routes whose segment after `:id/` starts with n to z and that are written by hand in `app.mjs`
// or in the service modules: PFAS results, the substance facts, the reuse conditions, declarations, system obligations and targets,
// the substance assessments with their entries, and the technical documentation. The shapes come from the code that builds each answer
// (`pfasDto`, `factsDto`, `computeReuseSystemObligations`, `computeReuseTargets`, `buildTechnicalDocumentation`); a register describes
// itself. The operators and the operator verifications are written and tested in `v2-contract-s4b-operators.mjs`.

import { CONCENTRATION_UNITS } from '@openppwr/packaging-domain';
import { reuseConditions, reuseDeclarations } from './producer-facts-service.mjs';
import { substanceEntries, substancesAssessments } from './substances-of-concern-service.mjs';
import {
  CRYSTAL_GLASS_VALUES, FOOD_CONTACT_BASES, PFAS_ANALYSIS_TYPES, VALUE_QUALIFIERS,
} from './substance-service.mjs';
import { REUSE_REQUIREMENT_POINTS } from '../../../packages/packaging-master/src/reuse-systems.mjs';
import { TRANSPORT_FLOWS, TRANSPORT_FORMATS } from '../../../packages/packaging-master/src/reuse-targets.mjs';
import { CURRENT_QUERY, READ_ERRORS, WRITE_ERRORS, boolOrNull, nullableText, nullableUuid, pageDescriptor, recordDescriptor, writeDescriptor } from './v2-contract-s4b-kit.mjs';
import { DAY, TEXT_ID, TIMESTAMP, UUID, array, closed, enumOf, integer, mapOf, nullable, registerRouteDescriptor, text } from './v2-shapes.mjs';

const NULLABLE_DAY = nullable(DAY);
const NULLABLE_NUMBER = { type: ['number', 'null'] };
const UNIT = enumOf(CONCENTRATION_UNITS);
const AT_QUERY = Object.freeze({ at: { type: 'string', format: 'date', description: 'The assessment day, YYYY-MM-DD; today when left out.' } });
const ASSESSMENT_PARAMS = Object.freeze({ assessmentId: 'uuid' });

// ---------------------------------------------------------------------------------------------------
// PFAS results (append-only: a correction is a new result naming the one it replaces)

const PFAS_RESULT = closed({
  id: UUID, packagingId: TEXT_ID, componentId: text(256, { nullable: true }), sampleId: text(128, { minLength: 1 }),
  analysisType: enumOf(PFAS_ANALYSIS_TYPES), substanceName: text(200, { nullable: true }), casNumber: text(32, { nullable: true }),
  value: NULLABLE_NUMBER, valueUnit: UNIT, valueQualifier: enumOf(VALUE_QUALIFIERS), detectionLimit: NULLABLE_NUMBER,
  expandedUncertainty: NULLABLE_NUMBER, includesPolymericPfas: boolOrNull, laboratoryAccredited: boolOrNull,
  evidenceId: nullableUuid, measuredOn: NULLABLE_DAY, expiresOn: NULLABLE_DAY, supersedesId: nullableUuid,
  superseded: { type: 'boolean' }, recordedBy: UUID, createdAt: TIMESTAMP,
});

const PFAS_REQUEST = closed({
  componentId: text(256, { nullable: true }), sampleId: text(128, { minLength: 1 }), analysisType: enumOf(PFAS_ANALYSIS_TYPES),
  substanceName: text(200, { nullable: true }), casNumber: text(32, { nullable: true }),
  value: NULLABLE_NUMBER, valueUnit: UNIT, valueQualifier: enumOf(VALUE_QUALIFIERS), detectionLimit: NULLABLE_NUMBER,
  expandedUncertainty: NULLABLE_NUMBER, includesPolymericPfas: boolOrNull, laboratoryAccredited: boolOrNull,
  evidenceId: nullableUuid, measuredOn: NULLABLE_DAY, expiresOn: NULLABLE_DAY, supersedesId: nullableUuid,
}, {
  optional: ['componentId', 'substanceName', 'casNumber', 'value', 'detectionLimit', 'expandedUncertainty', 'includesPolymericPfas',
    'laboratoryAccredited', 'evidenceId', 'measuredOn', 'expiresOn', 'supersedesId'],
});

// ---------------------------------------------------------------------------------------------------
// Food contact and crystal glass facts of one packaging

const SUBSTANCE_FACTS = closed({
  packagingId: TEXT_ID, foodContact: boolOrNull, foodContactBasis: enumOf(FOOD_CONTACT_BASES, { nullable: true }),
  crystalGlass: enumOf(CRYSTAL_GLASS_VALUES, { nullable: true }), crystalGlassConditionsMet: boolOrNull,
  crystalGlassManufacturedOn: NULLABLE_DAY, updatedAt: TIMESTAMP,
});

const SUBSTANCE_FACTS_PATCH = closed({
  foodContact: boolOrNull, foodContactBasis: enumOf(FOOD_CONTACT_BASES, { nullable: true }),
  crystalGlass: enumOf(CRYSTAL_GLASS_VALUES, { nullable: true }), crystalGlassConditionsMet: boolOrNull,
  crystalGlassManufacturedOn: NULLABLE_DAY,
}, { optional: ['foodContact', 'foodContactBasis', 'crystalGlass', 'crystalGlassConditionsMet', 'crystalGlassManufacturedOn'] });

// ---------------------------------------------------------------------------------------------------
// Re-use system obligations (`computeReuseSystemObligations` and `reuseSystemInputs`)

const COUNT = integer(0, undefined, { nullable: true });
const WHOLE = integer(0);
const POINT = enumOf(REUSE_REQUIREMENT_POINTS);
const PART_VERDICT = closed({ unmetCount: WHOLE, unmetPoints: array(POINT), unresolvedPoints: array(POINT), verdict: COUNT });

const REUSE_SYSTEM_OBLIGATIONS = closed({
  packagingId: TEXT_ID, systemStated: { type: 'boolean' }, loopType: enumOf(['closed_loop', 'open_loop'], { nullable: true }),
  points: array(closed({
    point: POINT, part: enumOf(['part_a', 'part_b', 'art_27_4']),
    status: enumOf(['MET', 'NOT_MET', 'EXEMPT', 'UNKNOWN', 'NOT_APPLICABLE']), reason: text(128, { nullable: true }), statedMet: boolOrNull,
  })),
  marketsWithoutIncentive: closed({ countries: array(text(2, { minLength: 2 })), undetermined: array(text(2, { minLength: 2 })), count: COUNT }),
  confirmations: closed({ recorded: WHOLE, received: WHOLE, pending: WHOLE, refused: WHOLE, count: COUNT }),
  partA: PART_VERDICT, partB: PART_VERDICT, closedLoopReturn: COUNT,
  pendingActPoints: array(closed({ point: POINT, reason: text(128) })),
  inputs: closed({
    'derived.reuseSystemLoopType': enumOf(['closed_loop', 'open_loop'], { nullable: true }),
    'derived.reuseSystemMarketsWithoutIncentiveCount': COUNT,
    'derived.reuseSystemMarketsWithoutIncentive': nullable(array(text(2, { minLength: 2 }))),
    'derived.reuseSystemConfirmationsOutstandingCount': COUNT,
    'derived.reuseSystemPartAUnmetCount': COUNT,
    'derived.reuseSystemPartBUnmetCount': COUNT,
    'derived.reuseSystemClosedLoopReturnUnmetCount': COUNT,
  }),
});

// ---------------------------------------------------------------------------------------------------
// Re-use targets (`computeReuseTargets`): information only, no share is computed

const TARGET_RESULT = closed({
  flowKind: enumOf(TRANSPORT_FLOWS), transportFormat: enumOf(TRANSPORT_FORMATS), paragraph: enumOf(['29(1)', '29(2)', '29(3)'], { nullable: true }),
  appliesFrom: DAY, informationOnly: { type: 'boolean' }, shareComputed: { type: 'boolean' },
  scope: enumOf(['excluded_art_29_4', 'exempt_decision_2026_429', 'exempt_art_29_13', 'out_of_scope', 'in_scope', 'unknown']),
  reason: text(256, { nullable: true }), exclusions: array(text(32)),
  preview: enumOf(['MEETS_FROM_2030', 'DOES_NOT_MEET_FROM_2030', 'UNKNOWN', 'SHARE_TARGET_ONLY'], { nullable: true }),
}, { optional: ['exclusions'] });

const REUSE_TARGETS = closed({
  packagingId: TEXT_ID, classified: { type: 'boolean' }, appliesFrom: DAY, informationOnly: { type: 'boolean' },
  shares: closed({ art_29_1_forty_percent: { type: 'null' }, art_29_5_ten_percent: { type: 'null' }, reason: text(256) }),
  results: array(TARGET_RESULT),
  counts: mapOf(WHOLE, 'The number of classified flows per preview, or per scope where there is no preview.'),
});

// ---------------------------------------------------------------------------------------------------
// Technical documentation (Annex VII): the JSON form; the text and PDF renderings stay on `/v1`

const DOCUMENT_ITEM = closed({
  ref: text(128, { minLength: 1 }), label: text(2000, { minLength: 1 }), status: enumOf(['PROVIDED', 'MISSING']),
  value: text(100_000, { nullable: true }), entries: array(text(2000)), optional: { type: 'boolean' }, note: text(2000),
}, { optional: ['entries', 'optional', 'note'] });

const OPERATOR_PARTY = nullable(closed({ id: UUID, name: text(300, { minLength: 1 }), address: text(1000, { nullable: true }) }));

const TECHNICAL_DOCUMENTATION = closed({
  schema: enumOf(['openppwr.technical-documentation.v1']), kind: enumOf(['technical-documentation']),
  regulation: text(128), locale: enumOf(['en', 'pl', 'de']), status: enumOf(['COMPLETE', 'INCOMPLETE']), generatedAt: TIMESTAMP,
  packaging: closed({ id: TEXT_ID, name: text(512, { nullable: true }) }), version: integer(1), documentationId: UUID,
  manufacturer: OPERATOR_PARTY, authorisedRepresentative: OPERATOR_PARTY,
  retention: closed({ years: integer(1, undefined, { nullable: true }), placedOnMarketOn: NULLABLE_DAY, retainUntil: NULLABLE_DAY }),
  items: array(DOCUMENT_ITEM), gaps: array(closed({ ref: text(128, { minLength: 1 }), label: text(2000, { minLength: 1 }) })),
  regulatoryReview: text(128, { nullable: true }), disclaimer: text(2000), text: text(1_000_000),
});

const LONG_TEXT = text(20_000, { nullable: true });
const EVIDENCE_REFERENCE = nullableUuid;
const TECHNICAL_DOCUMENTATION_REQUEST = closed({
  manufacturerOperatorId: UUID,
  authorisedRepresentative: nullable(closed({ operatorId: UUID, mandateId: UUID })),
  fields: closed({
    applicableRequirementsStatement: LONG_TEXT, riskAnalysisOfNonConformity: LONG_TEXT, generalDescription: LONG_TEXT, intendedUse: LONG_TEXT,
    conceptualDesignDescription: LONG_TEXT, materialsOfComponentsDescription: LONG_TEXT, drawingsExplanations: LONG_TEXT,
    standardsNotAppliedSolutionsDescription: LONG_TEXT, assessmentsDescription: LONG_TEXT, manufacturingControlDescription: LONG_TEXT,
  }, {
    optional: ['applicableRequirementsStatement', 'riskAnalysisOfNonConformity', 'generalDescription', 'intendedUse', 'conceptualDesignDescription',
      'materialsOfComponentsDescription', 'drawingsExplanations', 'standardsNotAppliedSolutionsDescription', 'assessmentsDescription', 'manufacturingControlDescription'],
  }),
  drawings: array(closed({ kind: enumOf(['conceptual_design', 'manufacturing_drawing', 'scheme']), reference: text(500, { minLength: 1 }), evidenceId: EVIDENCE_REFERENCE }, { optional: ['evidenceId'] })),
  standards: array(closed({
    kind: enumOf(['harmonised_standard', 'common_specification', 'other_technical_specification']), reference: text(500, { minLength: 1 }),
    appliedScope: enumOf(['full', 'partial'], { nullable: true }), appliedParts: text(2000, { nullable: true }),
  }, { optional: ['appliedScope', 'appliedParts'] })),
  testReports: array(closed({ reference: text(500, { minLength: 1 }), evidenceId: EVIDENCE_REFERENCE }, { optional: ['evidenceId'] })),
  reusability: enumOf(['single_use', 'reusable'], { nullable: true }), placedOnMarketOn: NULLABLE_DAY,
}, { optional: ['authorisedRepresentative', 'fields', 'drawings', 'standards', 'testReports', 'reusability', 'placedOnMarketOn'] });

const RECORDED_DOCUMENTATION = closed({ id: UUID, version: integer(1), packagingId: TEXT_ID });

export const PACKAGING_N_Z_DESCRIPTORS = Object.freeze({
  'GET /v2/packaging/:id/pfas-results': pageDescriptor({
    summary: 'List the PFAS results recorded for one packaging; current leaves out results a correction replaced',
    permission: 'read', query: CURRENT_QUERY, item: PFAS_RESULT,
  }),
  'POST /v2/packaging/:id/pfas-results': writeDescriptor({
    summary: 'Record one PFAS result, or correct one by naming it in supersedesId; a result below the detection limit has a limit and no value',
    permission: 'packaging:write', body: PFAS_REQUEST, schema: PFAS_RESULT,
  }),
  'GET /v2/packaging/:id/substance-facts': recordDescriptor({
    summary: 'Read the food contact and crystal glass facts of one packaging; a fact never stated is null',
    permission: 'read', schema: SUBSTANCE_FACTS, errors: READ_ERRORS,
  }),
  'PATCH /v2/packaging/:id/substance-facts': recordDescriptor({
    summary: 'Change the facts sent and leave the others; a fact sent as null returns to not established, at least one fact is required',
    permission: 'packaging:write', body: SUBSTANCE_FACTS_PATCH, schema: SUBSTANCE_FACTS, errors: WRITE_ERRORS,
  }),
  'GET /v2/packaging/:id/reuse-system-obligations': recordDescriptor({
    summary: 'Read the Annex VI points and the Article 26 and 27 inputs of the re-use system the packaging declares, as of a day',
    permission: 'read', query: AT_QUERY, schema: REUSE_SYSTEM_OBLIGATIONS, errors: READ_ERRORS,
  }),
  'GET /v2/packaging/:id/reuse-targets': recordDescriptor({
    summary: 'Read the preview of the Article 29 re-use targets for the transport flows classified for one packaging; information only, no share is computed',
    permission: 'read', query: AT_QUERY, schema: REUSE_TARGETS, errors: READ_ERRORS,
  }),
  'GET /v2/packaging/:id/technical-documentation': recordDescriptor({
    summary: 'Read the Annex VII technical documentation as a JSON document, the latest version or the one named; text and PDF are the .txt and .pdf routes',
    permission: 'read',
    query: { version: { type: 'string', pattern: '^[1-9][0-9]{0,8}$' }, locale: enumOf(['en', 'pl', 'de']) },
    schema: TECHNICAL_DOCUMENTATION, errors: [400, 401, 404, 409, 422, 429],
  }),
  'POST /v2/packaging/:id/technical-documentation': writeDescriptor({
    summary: 'Record a new version of the technical documentation; a change is a new version, nothing is overwritten',
    permission: 'packaging:write', body: TECHNICAL_DOCUMENTATION_REQUEST, schema: RECORDED_DOCUMENTATION, errors: WRITE_ERRORS,
  }),
  'GET /v2/packaging/:id/reuse-declarations': registerRouteDescriptor(reuseDeclarations, { kind: 'list', permission: 'read', subject: 'packaging', name: 'reuse-declarations' }),
  'POST /v2/packaging/:id/reuse-declarations': registerRouteDescriptor(reuseDeclarations, { kind: 'record', permission: 'packaging:write', subject: 'packaging', name: 'reuse-declarations' }),
  'GET /v2/packaging/:id/reuse-conditions': registerRouteDescriptor(reuseConditions, { kind: 'list', permission: 'read', subject: 'packaging', name: 'reuse-conditions' }),
  'POST /v2/packaging/:id/reuse-conditions': registerRouteDescriptor(reuseConditions, { kind: 'record', permission: 'packaging:write', subject: 'packaging', name: 'reuse-conditions' }),
  'GET /v2/packaging/:id/substances-assessments': registerRouteDescriptor(substancesAssessments, { kind: 'list', permission: 'read', subject: 'packaging', name: 'substances-assessments' }),
  'POST /v2/packaging/:id/substances-assessments': registerRouteDescriptor(substancesAssessments, { kind: 'record', permission: 'packaging:write', subject: 'packaging', name: 'substances-assessments' }),
  'GET /v2/packaging/:id/substances-assessments/:assessmentId/items': {
    ...registerRouteDescriptor(substanceEntries, { kind: 'list', permission: 'read', subject: 'substances assessment', name: 'substances-assessment-items' }),
    paramFormats: ASSESSMENT_PARAMS,
  },
  'POST /v2/packaging/:id/substances-assessments/:assessmentId/items': {
    ...registerRouteDescriptor(substanceEntries, { kind: 'record', permission: 'packaging:write', subject: 'substances assessment', name: 'substances-assessment-items' }),
    paramFormats: ASSESSMENT_PARAMS,
  },
});
