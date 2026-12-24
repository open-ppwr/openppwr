// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the packaging routes that tie a packaging to the economic operators: the operator links, the chain of
// custody (Article 22), the operator verifications (Articles 18(2) and 19(2)) and the change log (Article 15(4)). The shapes are the
// ones `operator-service.mjs` (`linkDto`, `transferDto`, `retentionFor`) and `operator-duties-service.mjs` (`verificationDto`,
// `changeDto`) build; dates the services select as text are `date`, the others `date-time`. PUT and DELETE on these collections
// only refuse (405) and are not mirrored.

import {
  CUSTODY_REUSABILITY, DESIGNATION_BASES, IMPORTER_DETAILS_LOCATIONS, MANUFACTURER_DETAILS_LOCATIONS, OPERATOR_ROLES,
} from './operator-service.mjs';
import { CHANGE_KINDS, OPERATOR_ROLES as DUTY_ROLES, OUTCOMES, VERIFICATION_KINDS } from './operator-duties-service.mjs';
import {
  CURRENT_QUERY, DAY, TEXT_ID, TIMESTAMP, UUID, closed, enumOf, nullable, nullableDay, nullableText, nullableUuid, pageDescriptor, text, writeDescriptor,
} from './v2-contract-s4b-kit.mjs';

const ROLE = enumOf(OPERATOR_ROLES);
const nullableEnum = (values) => enumOf(values, { nullable: true });

const LINK = closed({
  id: UUID, packagingId: TEXT_ID, operatorId: UUID, operatorName: text(300, { minLength: 1 }), role: ROLE, validFrom: DAY, validTo: nullableDay,
  marking: nullable(closed({
    designationBasis: nullableEnum(DESIGNATION_BASES), typeNumber: nullableText(128), batchNumber: nullableText(128), serialNumber: nullableText(128),
    manufacturerDetailsLocation: nullableEnum(MANUFACTURER_DETAILS_LOCATIONS),
  })),
  importerDetailsLocation: nullableEnum(IMPORTER_DETAILS_LOCATIONS), createdAt: TIMESTAMP,
});

const LINK_REQUEST = closed({
  operatorId: UUID, role: ROLE, validFrom: DAY, validTo: nullableDay, designationBasis: nullableEnum(DESIGNATION_BASES),
  typeNumber: nullableText(128), batchNumber: nullableText(128), serialNumber: nullableText(128),
  manufacturerDetailsLocation: nullableEnum(MANUFACTURER_DETAILS_LOCATIONS), importerDetailsLocation: nullableEnum(IMPORTER_DETAILS_LOCATIONS),
}, { optional: ['validTo', 'designationBasis', 'typeNumber', 'batchNumber', 'serialNumber', 'manufacturerDetailsLocation', 'importerDetailsLocation'] });

const TRANSFER = closed({
  id: UUID, packagingId: TEXT_ID, fromOperatorId: UUID, fromOperatorName: text(300, { minLength: 1 }), toOperatorId: UUID, toOperatorName: text(300, { minLength: 1 }),
  transferredOn: DAY, documentReference: nullableText(200), reusability: nullableEnum(CUSTODY_REUSABILITY), retainUntil: nullableDay, createdAt: TIMESTAMP,
});

// Article 22(2): how long the records are kept, derived on read (`retentionFor`).
const RETENTION = closed({
  years: { type: ['integer', 'null'], minimum: 1, maximum: 100 },
  basis: enumOf(['packaging_reusable', 'packaging_not_reusable', 'packaging_reusable_not_stated']),
});

const VERIFICATION = closed({
  id: UUID, packagingId: TEXT_ID, operatorId: UUID, operatorRole: enumOf(DUTY_ROLES), verificationKind: enumOf(VERIFICATION_KINDS), provision: nullableText(64),
  verifiedOn: DAY, outcome: enumOf(OUTCOMES), evidenceId: nullableUuid, supersedesId: nullableUuid, superseded: { type: 'boolean' }, recordedBy: nullableUuid, createdAt: TIMESTAMP,
});

const CHANGE = closed({
  id: UUID, packagingId: TEXT_ID, changedAt: DAY, changeKind: enumOf(CHANGE_KINDS), changeDescription: text(4000, { minLength: 1 }),
  conformityMayBeAffected: { type: 'boolean' }, reassessmentRequired: { type: 'boolean' }, reassessmentAssessmentId: nullableUuid,
  supersedesId: nullableUuid, superseded: { type: 'boolean' }, recordedBy: nullableUuid, createdAt: TIMESTAMP,
});

export const S4B_OPERATORS_DESCRIPTORS = Object.freeze({
  'GET /v2/packaging/:id/chain-of-custody': pageDescriptor({
    summary: 'List the transfers of one packaging between operators (Article 22); with operatorId, also the transfers into and out of that operator',
    permission: 'read', query: { operatorId: UUID },
    item: TRANSFER,
    extra: { packagingId: TEXT_ID, retention: RETENTION, operatorId: UUID, acquiredFrom: { type: 'array', items: TRANSFER }, suppliedTo: { type: 'array', items: TRANSFER } },
    optionalExtra: ['operatorId', 'acquiredFrom', 'suppliedTo'],
  }),
  'POST /v2/packaging/:id/chain-of-custody': writeDescriptor({
    summary: 'Record one transfer of the packaging from one operator to another; a transfer is recorded once and never changed',
    permission: 'packaging:write',
    body: closed({ fromOperatorId: UUID, toOperatorId: UUID, transferredOn: DAY, documentReference: nullableText(200), reusability: nullableEnum(CUSTODY_REUSABILITY) }, { optional: ['documentReference', 'reusability'] }),
    schema: closed({ ...TRANSFER.properties, retention: RETENTION }),
  }),
  'GET /v2/packaging/:id/change-log': pageDescriptor({
    summary: 'List the changes of the design or the characteristics of one packaging and the finding on each (Article 15(4)); current leaves out corrected ones',
    permission: 'read', query: CURRENT_QUERY, item: CHANGE,
  }),
  'POST /v2/packaging/:id/change-log': writeDescriptor({
    summary: 'Record one change and whether conformity may be affected, or correct an entry by naming it in supersedesId',
    permission: 'gap:manage',
    body: closed({
      changedAt: DAY, changeKind: enumOf(CHANGE_KINDS), changeDescription: text(4000, { minLength: 1 }), conformityMayBeAffected: { type: 'boolean' },
      reassessmentRequired: { type: 'boolean' }, reassessmentAssessmentId: nullableUuid, supersedesId: nullableUuid,
    }, { optional: ['reassessmentAssessmentId', 'supersedesId'] }),
    schema: CHANGE,
  }),
});

// Handed over to the stream that owns the packaging segments n to z (operators, operator-verifications): written and tested here before the split.
export const S4B_HANDOVER_OPERATORS_DESCRIPTORS = Object.freeze({
  'GET /v2/packaging/:id/operators': pageDescriptor({
    summary: 'List the economic operators linked to one packaging, with the period and the role of each link, optionally one role',
    permission: 'read', query: { role: ROLE }, item: LINK, extra: { packagingId: TEXT_ID },
  }),
  'POST /v2/packaging/:id/operators': writeDescriptor({
    summary: 'Link an economic operator to one packaging in a role it holds; the marking fields belong to the manufacturer link',
    permission: 'packaging:write', body: LINK_REQUEST, schema: LINK,
  }),
  'GET /v2/packaging/:id/operator-verifications': pageDescriptor({
    summary: 'List the verifications an importer or a distributor recorded for one packaging (Articles 18(2) and 19(2)); current leaves out corrected ones',
    permission: 'read', query: CURRENT_QUERY, item: VERIFICATION,
  }),
  'POST /v2/packaging/:id/operator-verifications': writeDescriptor({
    summary: 'Record one verification by an importer or a distributor, or correct one by naming it in supersedesId',
    permission: 'gap:manage',
    body: closed({
      operatorId: UUID, operatorRole: enumOf(DUTY_ROLES), verificationKind: enumOf(VERIFICATION_KINDS), verifiedOn: DAY, outcome: enumOf(OUTCOMES),
      evidenceId: nullableUuid, supersedesId: nullableUuid,
    }, { optional: ['evidenceId', 'supersedesId'] }),
    schema: VERIFICATION,
  }),
});
