// SPDX-License-Identifier: Apache-2.0
//
// The descriptors of the `/v1` routes that `/v2` mirrors and whose handlers carry no descriptor of their own. The routes of the
// registers are described by the registers themselves (`v2-shapes.mjs`); the routes written by hand are described here, each from
// the code that builds its answer. See `v2-mirror.mjs` for what a descriptor holds and what mirroring does.
//
// A hand-written route is listed here only when its answer is known from the code that builds it. The others are `deferred` in
// `docs/api/v1-to-v2.json` and are not mounted under `/v2` with a schema made up for them.

import { EVIDENCE_DESCRIPTORS } from './v2-contract-evidence.mjs';
import { OPERATOR_DESCRIPTORS } from './v2-contract-operators.mjs';
import { CATALOG_DESCRIPTORS } from './v2-contract-catalog.mjs';
import { SYSTEM_DESCRIPTORS } from './v2-contract-system.mjs';
import { FORMAT_DESCRIPTORS } from './v2-contract-formats.mjs';
import { REST_DESCRIPTORS } from './v2-contract-rest.mjs';
import { COMPUTED_DESCRIPTORS } from './v2-contract-computed.mjs';
import { RULES_DESCRIPTORS } from './v2-contract-rules.mjs';
import { PACKAGING_N_Z_DESCRIPTORS } from './v2-contract-packaging-n-z.mjs';
import { S4B_HANDOVER_OPERATORS_DESCRIPTORS, S4B_OPERATORS_DESCRIPTORS } from './v2-contract-s4b-operators.mjs';
import { S4B_CORRECTIVE_DESCRIPTORS } from './v2-contract-s4b-corrective.mjs';
import { S4B_CLAIMS_DESCRIPTORS } from './v2-contract-s4b-claims.mjs';
import { S4B_REGISTERS_DESCRIPTORS } from './v2-contract-s4b-registers.mjs';
import { S4B_RULES_SCANS_DESCRIPTORS } from './v2-contract-s4b-rules-scans.mjs';
import { S4B_SUPPLIER_ACCESS_DESCRIPTORS } from './v2-contract-s4b-supplier-access.mjs';
import { S4B_ACT_CRITERIA_DESCRIPTORS } from './v2-contract-s4b-act-criteria.mjs';
import { S4B_MINIMISATION_DESCRIPTORS } from './v2-contract-s4b-minimisation.mjs';
import { S4B_RECYCLED_CONTENT_DESCRIPTORS } from './v2-contract-s4b-recycled-content.mjs';
import { UUID, TIMESTAMP, TEXT_ID, array, closed, nullable, text } from './v2-shapes.mjs';

const PERMISSION_NAME = text(64, { minLength: 1 });

// One file per group of routes, each exporting its own descriptors; the groups are joined here.
export const MIRROR_DESCRIPTORS = Object.freeze({
  ...EVIDENCE_DESCRIPTORS,
  ...OPERATOR_DESCRIPTORS,
  ...CATALOG_DESCRIPTORS,
  ...SYSTEM_DESCRIPTORS,
  ...PACKAGING_N_Z_DESCRIPTORS,
  ...FORMAT_DESCRIPTORS,
  ...REST_DESCRIPTORS,
  ...COMPUTED_DESCRIPTORS,
  ...RULES_DESCRIPTORS,
  ...S4B_OPERATORS_DESCRIPTORS,
  ...S4B_HANDOVER_OPERATORS_DESCRIPTORS,
  ...S4B_CORRECTIVE_DESCRIPTORS,
  ...S4B_CLAIMS_DESCRIPTORS,
  ...S4B_REGISTERS_DESCRIPTORS,
  ...S4B_RULES_SCANS_DESCRIPTORS,
  ...S4B_SUPPLIER_ACCESS_DESCRIPTORS,
  ...S4B_ACT_CRITERIA_DESCRIPTORS,
  ...S4B_MINIMISATION_DESCRIPTORS,
  ...S4B_RECYCLED_CONTENT_DESCRIPTORS,
  'GET /v2/version': {
    summary: 'Read the build the service runs and whether the database is at the migration level the build declares',
    access: 'public',
    response: {
      status: 200,
      schema: closed({
        product: TEXT_ID, version: TEXT_ID, revision: TEXT_ID, revisionShort: TEXT_ID, builtAt: TEXT_ID, channel: TEXT_ID,
        imageDigest: TEXT_ID, migrationLevel: TEXT_ID, docsVersion: TEXT_ID, appliedMigrationLevel: TEXT_ID,
        migrationLevelVerified: { type: 'boolean' },
      }),
    },
  },
  'GET /v2/permissions': {
    summary: 'Read the permissions every role holds, from the registry that enforces them',
    access: 'public',
    response: { status: 200, schema: closed({ roles: array(closed({ role: TEXT_ID, permissions: array(PERMISSION_NAME) })) }) },
  },
  'GET /v2/session': {
    summary: 'Read the identity of the credential that made the request and the permissions of its role',
    access: 'identity',
    response: {
      status: 200,
      schema: closed({
        tenantId: UUID, actorId: UUID, role: TEXT_ID, supplierId: nullable(UUID), permissions: array(PERMISSION_NAME), expiresAt: nullable(TIMESTAMP),
      }),
    },
  },
});
