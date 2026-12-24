// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the supplier accounts and of what a supplier still owes (`supplier-access-service.mjs`). The shapes are
// the ones `listSupplierAccounts`, the credential operations of `createSupplierAccess` and `listMissingEvidence` build.
//
// `GET /v1/suppliers/:supplierId/evidence-requests` also answers CSV and plain text (`format=csv|text`): `/v2` serves them on the
// routes `.csv` and `.txt` of the same path (`v2-contract-formats.mjs`); this entry is the JSON answer.

import {
  TEXT_ID, TIMESTAMP, UUID, closed, enumOf, recordDescriptor, text, writeDescriptor, WRITE_ERRORS, READ_ERRORS,
} from './v2-contract-s4b-kit.mjs';
import { array, integer } from './v2-shapes.mjs';

const VALID_DAYS = { type: ['integer', 'null'], minimum: 1, maximum: 365, description: 'How many days the credential is valid; 90 when left out.' };
const SUPPLIER_PARAMS = {};

const ACCOUNT = closed({
  identityId: UUID, displayName: text(256), active: { type: 'boolean' }, status: enumOf(['active', 'expired', 'blocked']),
  credentialExpiresAt: TIMESTAMP, createdAt: TIMESTAMP,
});

const MISSING = closed({
  requirement_id: text(64, { minLength: 1 }), packaging_id: TEXT_ID, packaging_name: text(512), supplier_id: TEXT_ID, supplier_name: text(512),
  evidence_type: text(256), rule_id: text(256), rule_version: text(64), state: enumOf(['not_provided', 'rejected_or_expired']),
});

export const S4B_SUPPLIER_ACCESS_DESCRIPTORS = Object.freeze({
  'GET /v2/suppliers/:supplierId/accounts': recordDescriptor({
    summary: 'List the accounts of one supplier with their state (active, expired or blocked) and how many accounts a supplier may hold',
    permission: 'credential:rotate', paramFormats: SUPPLIER_PARAMS,
    schema: closed({ supplierId: TEXT_ID, supplierName: text(512), supplierStatus: text(64), maxActiveAccounts: integer(1, 1000), items: array(ACCOUNT) }),
    errors: READ_ERRORS,
  }),
  'POST /v2/suppliers/:supplierId/accounts': writeDescriptor({
    summary: 'Create one account for a supplier and show its credential once; the role is always the supplier role and cannot be chosen',
    permission: 'credential:rotate',
    body: closed({ displayName: text(120, { minLength: 1 }), validDays: VALID_DAYS }, { optional: ['validDays'] }),
    schema: closed({
      identityId: UUID, supplierId: TEXT_ID, role: enumOf(['supplier_user']), displayName: text(120, { minLength: 1 }), credential: text(512, { minLength: 1 }),
      expiresAt: TIMESTAMP, shownOnce: { type: 'boolean' },
    }),
    errors: WRITE_ERRORS,
  }),
  'POST /v2/supplier-accounts/:id/block': recordDescriptor({
    summary: 'Block one supplier account and end its sessions',
    permission: 'credential:rotate', paramFormats: { id: 'uuid' },
    schema: closed({ identityId: UUID, blocked: { type: 'boolean' }, revokedSessions: integer(0) }),
    errors: [400, 401, 404, 429],
  }),
  'POST /v2/supplier-accounts/:id/renew': recordDescriptor({
    summary: 'Renew the credential of one supplier account, unblocking it if it was blocked, and show the new credential once',
    permission: 'credential:rotate', paramFormats: { id: 'uuid' },
    body: closed({ validDays: VALID_DAYS }, { optional: ['validDays'] }),
    schema: closed({
      identityId: UUID, credential: text(512, { minLength: 1 }), expiresAt: TIMESTAMP, wasBlocked: { type: 'boolean' }, revokedSessions: integer(0), shownOnce: { type: 'boolean' },
    }),
    errors: WRITE_ERRORS,
  }),
  'GET /v2/suppliers/:supplierId/evidence-requests': recordDescriptor({
    summary: 'List the documents one supplier still owes, as JSON; staff read any supplier and a supplier account reads its own',
    permission: 'read', alternativePermissions: ['read-own'],
    query: { lang: enumOf(['en', 'pl', 'de']) },
    schema: closed({ supplierId: TEXT_ID, supplierName: text(512), truncated: { type: 'boolean' }, items: array(MISSING) }),
    errors: READ_ERRORS,
  }),
});
