// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the environmental claims, claims reviews, heavy-metal results and identification elements of one
// packaging. The shapes are the ones `claimDto`, `reviewDto`, `heavyMetalDto` and `identificationDto` (`substance-service.mjs`)
// build. PUT and DELETE on these collections only refuse (405) and are not mirrored.

import { CLAIM_PROPERTIES, HEAVY_METALS, CONCENTRATION_UNITS } from '@openppwr/packaging-domain';
import {
  CLAIM_SCOPES, IDENTIFICATION_KINDS, IDENTIFICATION_MEDIA, VALUE_QUALIFIERS,
} from './substance-service.mjs';
import {
  CURRENT_QUERY, DAY, TEXT_ID, TIMESTAMP, UUID, closed, enumOf, nullable, nullableDay, nullableText, nullableUuid, pageDescriptor, text, writeDescriptor,
} from './v2-contract-s4b-kit.mjs';

const NULLABLE_NUMBER = { type: ['number', 'null'], minimum: 0 };
const NULLABLE_BOOLEAN = { type: ['boolean', 'null'] };
const UUID_PARAMS = { claimId: 'uuid' };

const CLAIM = closed({
  id: UUID, packagingId: TEXT_ID, claimText: text(2000, { minLength: 1 }), characteristic: nullableText(200), scope: enumOf(CLAIM_SCOPES, { nullable: true }),
  partReference: nullableText(200), declaredBeyondMinimum: NULLABLE_BOOLEAN, regulatedProperty: enumOf(CLAIM_PROPERTIES, { nullable: true }), minimumRequirementReference: nullableText(500), criterionOrMethodReference: nullableText(500),
  evidenceId: nullableUuid, supersedesId: nullableUuid, recordedBy: nullableUuid, createdAt: TIMESTAMP, superseded: { type: 'boolean' }, withdrawn: { type: 'boolean' },
  withdrawalReason: nullableText(2000), withdrawnAt: nullable(TIMESTAMP),
});

const REVIEW = closed({
  id: UUID, packagingId: TEXT_ID, reviewedBy: nullableUuid, reviewedAt: TIMESTAMP,
  claimCountAtReview: { type: 'integer', minimum: 0, description: 'Present only in the answer to the POST: the claims that still stood when the review was recorded.' },
}, { optional: ['claimCountAtReview'] });

const HEAVY_METAL = closed({
  id: UUID, packagingId: TEXT_ID, componentId: text(256, { minLength: 1 }), metal: enumOf(HEAVY_METALS), value: NULLABLE_NUMBER, valueUnit: enumOf(CONCENTRATION_UNITS),
  valueQualifier: enumOf(VALUE_QUALIFIERS), detectionLimit: NULLABLE_NUMBER, evidenceId: nullableUuid, measuredOn: nullableDay, expiresOn: nullableDay,
  supersedesId: nullableUuid, superseded: { type: 'boolean' }, recordedBy: nullableUuid, createdAt: TIMESTAMP,
});

const IDENTIFICATION = closed({
  id: UUID, packagingId: TEXT_ID, element: text(128, { minLength: 1 }), elementKind: enumOf(IDENTIFICATION_KINDS), medium: enumOf(IDENTIFICATION_MEDIA),
  accompanyingDocumentReason: nullableText(500), recordedBy: nullableUuid, createdAt: TIMESTAMP,
});

export const S4B_CLAIMS_DESCRIPTORS = Object.freeze({
  'GET /v2/packaging/:id/environmental-claims': pageDescriptor({
    summary: 'List the environmental claims made about one packaging, with whether each was corrected or withdrawn; current leaves out corrected claims',
    permission: 'read', query: CURRENT_QUERY, item: CLAIM,
  }),
  'POST /v2/packaging/:id/environmental-claims': writeDescriptor({
    summary: 'Record one environmental claim, or correct one by naming it in supersedesId; a claim is never changed or removed',
    permission: 'packaging:write',
    body: closed({
      claimText: text(2000, { minLength: 1 }), characteristic: nullableText(200), scope: enumOf(CLAIM_SCOPES, { nullable: true }), partReference: nullableText(200),
      declaredBeyondMinimum: NULLABLE_BOOLEAN, regulatedProperty: enumOf(CLAIM_PROPERTIES, { nullable: true }), minimumRequirementReference: nullableText(500), criterionOrMethodReference: nullableText(500), evidenceId: nullableUuid, supersedesId: nullableUuid,
    }, { optional: ['characteristic', 'scope', 'partReference', 'declaredBeyondMinimum', 'minimumRequirementReference', 'criterionOrMethodReference', 'evidenceId', 'supersedesId', 'regulatedProperty'] }),
    schema: CLAIM,
  }),
  'POST /v2/packaging/:id/environmental-claims/:claimId/withdrawal': writeDescriptor({
    summary: 'Withdraw one environmental claim: the claim stays on record and reads as withdrawn with the reason and the time',
    permission: 'packaging:write', paramFormats: UUID_PARAMS,
    body: closed({ reason: text(2000, { minLength: 1 }) }),
    schema: CLAIM,
  }),
  'GET /v2/packaging/:id/claims-reviews': pageDescriptor({
    summary: 'List the attestations that the claims register of one packaging was looked at, oldest first',
    permission: 'read', item: REVIEW,
  }),
  'POST /v2/packaging/:id/claims-reviews': writeDescriptor({
    summary: 'Attest that the claims register of one packaging was reviewed, including a register without claims; the person and the time come from the session',
    permission: 'gap:manage',
    body: closed({}),
    schema: REVIEW,
  }),
  'GET /v2/packaging/:id/heavy-metal-results': pageDescriptor({
    summary: 'List the heavy-metal test results of the components of one packaging (Article 5); current leaves out corrected results',
    permission: 'read', query: CURRENT_QUERY, item: HEAVY_METAL,
  }),
  'POST /v2/packaging/:id/heavy-metal-results': writeDescriptor({
    summary: 'Record one heavy-metal result of a component, or correct one by naming it in supersedesId; a result below the detection limit carries the limit and no value',
    permission: 'packaging:write',
    body: closed({
      componentId: text(256, { minLength: 1 }), metal: enumOf(HEAVY_METALS), value: NULLABLE_NUMBER, valueUnit: enumOf(CONCENTRATION_UNITS), valueQualifier: enumOf(VALUE_QUALIFIERS),
      detectionLimit: NULLABLE_NUMBER, evidenceId: nullableUuid, measuredOn: nullableDay, expiresOn: nullableDay, supersedesId: nullableUuid,
    }, { optional: ['value', 'detectionLimit', 'evidenceId', 'measuredOn', 'expiresOn', 'supersedesId'] }),
    schema: HEAVY_METAL,
  }),
  'GET /v2/packaging/:id/identification': pageDescriptor({
    summary: 'List the elements that identify one packaging (type, batch or serial number) and the medium that carries each (Article 15(5))',
    permission: 'read', item: IDENTIFICATION,
  }),
  'POST /v2/packaging/:id/identification': writeDescriptor({
    summary: 'Record one identifying element of a packaging and the medium that carries it',
    permission: 'packaging:write',
    body: closed({
      element: text(128, { minLength: 1 }), elementKind: enumOf(IDENTIFICATION_KINDS), medium: enumOf(IDENTIFICATION_MEDIA), accompanyingDocumentReason: nullableText(500),
    }, { optional: ['accompanyingDocumentReason'] }),
    schema: IDENTIFICATION,
  }),
});
