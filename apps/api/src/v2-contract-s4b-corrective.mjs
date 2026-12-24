// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the corrective-measure, authority-request and market routes of one packaging (Articles 15(8), 15(10) and the
// market register of migration 056). The shapes are the ones `measureDto`, `notificationDto`, `requestDto`, `responseDto`
// (`corrective-measures-service.mjs`) and `marketDto` (`packaging-markets-service.mjs`) build. The collections only refuse PUT and
// DELETE (405), and those routes are not mirrored.

import {
  ACTING_ROLES, AUTHORITY_ORDER_BASES, DELIVERY_FORMS, MEASURE_KINDS, RESPONSE_COMPLETENESS, RESPONSE_PERIOD_DAYS,
} from './corrective-measures-service.mjs';
import { MARKET_ROLES } from './packaging-markets-service.mjs';
import {
  CURRENT_QUERY, DAY, TEXT_ID, TIMESTAMP, UUID, closed, enumOf, nullableDay, nullableText, nullableUuid, pageDescriptor, text, writeDescriptor,
} from './v2-contract-s4b-kit.mjs';

const MEMBER_STATE = { type: 'string', pattern: '^[A-Z]{2}$' };
const nullableEnum = (values) => enumOf(values, { nullable: true });
const LANGUAGES = { type: ['array', 'null'], items: { type: 'string', pattern: '^[a-z]{2,3}$' }, minItems: 1, maxItems: 24 };
const LANGUAGES_REQUEST = LANGUAGES;
const UUID_PARAMS = { measureId: 'uuid', requestId: 'uuid' };
const DAYS = { type: 'integer' };
const NULLABLE_DAYS = { type: ['integer', 'null'] };

const MEASURE = closed({
  id: UUID, packagingId: TEXT_ID, nonconformityDescription: text(4000, { minLength: 1 }), requirementReference: nullableText(500), nonconformityIdentifiedOn: DAY,
  measureKind: enumOf(MEASURE_KINDS), measureDescription: nullableText(4000), measureTakenOn: nullableDay, affectedScopeDescription: nullableText(2000),
  actingOperatorId: nullableUuid, actingRole: nullableEnum(ACTING_ROLES), authorityOrderBasis: nullableEnum(AUTHORITY_ORDER_BASES), authorityDeadlineOn: nullableDay,
  evidenceId: nullableUuid, supersedesId: nullableUuid, superseded: { type: 'boolean' }, recordedBy: nullableUuid, createdAt: TIMESTAMP,
  daysFromFindingToMeasure: NULLABLE_DAYS, authorityNotifiedOn: nullableDay, daysFromFindingToNotification: NULLABLE_DAYS,
  notifiedMemberStates: { type: ['array', 'null'], items: MEMBER_STATE },
});

const NOTIFICATION = closed({
  id: UUID, measureId: UUID, packagingId: TEXT_ID, authorityMemberState: MEMBER_STATE, authorityName: nullableText(300), notifiedOn: DAY, notificationReference: nullableText(500),
  informedOfNonCompliance: { type: 'boolean' }, informedOfMeasures: { type: 'boolean' }, evidenceId: nullableUuid, supersedesId: nullableUuid,
  superseded: { type: 'boolean' }, recordedBy: nullableUuid, createdAt: TIMESTAMP,
});

// Where the request stands against the ten days of Article 15(10) (`assessAuthorityRequest`); null on a request a correction replaced.
const REQUEST_STATUS = closed({
  status: enumOf(['answered_in_time', 'answered_late', 'overdue_no_complete_response_recorded', 'open']), dueOn: DAY, firstResponseOn: nullableDay, answeredOn: nullableDay,
  daysToAnswer: NULLABLE_DAYS, answeredInTime: { type: ['boolean', 'null'] }, daysRemaining: NULLABLE_DAYS,
});

const REQUEST = closed({
  id: UUID, packagingId: TEXT_ID, receivedOn: DAY, authorityName: text(300, { minLength: 1 }), authorityMemberState: MEMBER_STATE, requestReference: nullableText(500),
  subjectDescription: text(4000, { minLength: 1 }), requestReasons: nullableText(4000), authorityLanguages: LANGUAGES, actingRole: nullableEnum(ACTING_ROLES),
  responsePeriodDays: { type: 'integer', minimum: 1, maximum: 365, description: `The period of Article 15(10); ${RESPONSE_PERIOD_DAYS} days unless the register holds another.` },
  responseDueOn: DAY, supersedesId: nullableUuid, superseded: { type: 'boolean' }, recordedBy: nullableUuid, createdAt: TIMESTAMP,
  response: { anyOf: [REQUEST_STATUS, { type: 'null' }] },
});

const RESPONSE = closed({
  id: UUID, requestId: UUID, packagingId: TEXT_ID, respondedOn: DAY, completeness: enumOf(RESPONSE_COMPLETENESS), deliveryForm: enumOf(DELIVERY_FORMS), responseLanguages: LANGUAGES,
  description: text(4000, { minLength: 1 }), evidenceId: nullableUuid, supersedesId: nullableUuid, superseded: { type: 'boolean' }, recordedBy: nullableUuid, createdAt: TIMESTAMP,
});

const MARKET = closed({
  id: UUID, packagingId: TEXT_ID, countryCode: MEMBER_STATE, marketRole: nullableEnum(MARKET_ROLES), firstMadeAvailableOn: nullableDay, withdrawnOn: nullableDay,
  origin: enumOf(['recorded', 'backfilled_from_packaging_country', 'backfilled_from_legacy_country_2_0_0']), supersedesId: nullableUuid, superseded: { type: 'boolean' }, active: { type: 'boolean' },
  recordedBy: nullableUuid, createdAt: TIMESTAMP,
});

const BOOLEAN_QUERY = (description) => ({ type: 'string', enum: ['true', 'false'], description });

export const S4B_CORRECTIVE_DESCRIPTORS = Object.freeze({
  'GET /v2/packaging/:id/corrective-measures': pageDescriptor({
    summary: 'List the corrective measures of one packaging with the notifications to the authority that still stand (Article 15(8)); current leaves out corrected ones',
    permission: 'read', query: CURRENT_QUERY, item: MEASURE,
  }),
  'POST /v2/packaging/:id/corrective-measures': writeDescriptor({
    summary: 'Record one corrective measure, or correct one by naming it in supersedesId; a measure is never changed or removed',
    permission: 'gap:manage',
    body: closed({
      nonconformityDescription: text(4000, { minLength: 1 }), requirementReference: nullableText(500), nonconformityIdentifiedOn: DAY, measureKind: enumOf(MEASURE_KINDS),
      measureDescription: nullableText(4000), measureTakenOn: nullableDay, affectedScopeDescription: nullableText(2000), actingOperatorId: nullableUuid,
      actingRole: nullableEnum(ACTING_ROLES), authorityOrderBasis: nullableEnum(AUTHORITY_ORDER_BASES), authorityDeadlineOn: nullableDay, evidenceId: nullableUuid, supersedesId: nullableUuid,
    }, { optional: ['requirementReference', 'measureDescription', 'measureTakenOn', 'affectedScopeDescription', 'actingOperatorId', 'actingRole', 'authorityOrderBasis', 'authorityDeadlineOn', 'evidenceId', 'supersedesId'] }),
    schema: MEASURE,
  }),
  'GET /v2/packaging/:id/corrective-measures/:measureId/notifications': pageDescriptor({
    summary: 'List the notifications to the market surveillance authority recorded for one corrective measure and the measures it replaced',
    permission: 'read', paramFormats: UUID_PARAMS, query: CURRENT_QUERY, item: NOTIFICATION,
  }),
  'POST /v2/packaging/:id/corrective-measures/:measureId/notifications': writeDescriptor({
    summary: 'Record that the authority of one Member State was informed of a non-compliance and of the measures, or correct a notification',
    permission: 'gap:manage', paramFormats: UUID_PARAMS,
    body: closed({
      authorityMemberState: MEMBER_STATE, authorityName: nullableText(300), notifiedOn: DAY, notificationReference: nullableText(500),
      informedOfNonCompliance: { type: 'boolean' }, informedOfMeasures: { type: 'boolean' }, evidenceId: nullableUuid, supersedesId: nullableUuid,
    }, { optional: ['authorityName', 'notificationReference', 'evidenceId', 'supersedesId'] }),
    schema: NOTIFICATION,
  }),
  'GET /v2/packaging/:id/authority-requests': pageDescriptor({
    summary: 'List the requests of national authorities for one packaging with their deadline and standing (Article 15(10)); current leaves out corrected ones',
    permission: 'read', query: CURRENT_QUERY, item: REQUEST,
  }),
  'POST /v2/packaging/:id/authority-requests': writeDescriptor({
    summary: 'Record one request of a national authority; the response deadline follows from the date of receipt and is never sent',
    permission: 'gap:manage',
    body: closed({
      receivedOn: DAY, authorityName: text(300, { minLength: 1 }), authorityMemberState: MEMBER_STATE, requestReference: nullableText(500), subjectDescription: text(4000, { minLength: 1 }),
      requestReasons: nullableText(4000), authorityLanguages: LANGUAGES_REQUEST, actingRole: nullableEnum(ACTING_ROLES), supersedesId: nullableUuid,
    }, { optional: ['requestReference', 'requestReasons', 'authorityLanguages', 'actingRole', 'supersedesId'] }),
    schema: REQUEST,
  }),
  'GET /v2/packaging/:id/authority-requests/:requestId/responses': pageDescriptor({
    summary: 'List the responses recorded for one authority request',
    permission: 'read', paramFormats: UUID_PARAMS, query: CURRENT_QUERY, item: RESPONSE,
  }),
  'POST /v2/packaging/:id/authority-requests/:requestId/responses': writeDescriptor({
    summary: 'Record one response to an authority request, or correct one by naming it in supersedesId',
    permission: 'gap:manage', paramFormats: UUID_PARAMS,
    body: closed({
      respondedOn: DAY, completeness: enumOf(RESPONSE_COMPLETENESS), deliveryForm: enumOf(DELIVERY_FORMS), responseLanguages: LANGUAGES_REQUEST,
      description: text(4000, { minLength: 1 }), evidenceId: nullableUuid, supersedesId: nullableUuid,
    }, { optional: ['responseLanguages', 'evidenceId', 'supersedesId'] }),
    schema: RESPONSE,
  }),
  'GET /v2/packaging/:id/markets': pageDescriptor({
    summary: 'List the Member States in which one packaging is made available; current leaves out corrected rows, active also those with a withdrawal',
    permission: 'read', query: { ...CURRENT_QUERY, active: BOOLEAN_QUERY('true lists only the markets the packaging is on now.') }, item: MARKET,
  }),
  'POST /v2/packaging/:id/markets': writeDescriptor({
    summary: 'Record one market of the packaging, or correct a row or record its withdrawal by naming it in supersedesId',
    permission: 'gap:manage',
    body: closed({
      countryCode: MEMBER_STATE, marketRole: nullableEnum(MARKET_ROLES), firstMadeAvailableOn: nullableDay, withdrawnOn: nullableDay, supersedesId: nullableUuid,
    }, { optional: ['marketRole', 'firstMadeAvailableOn', 'withdrawnOn', 'supersedesId'] }),
    schema: MARKET,
  }),
});
