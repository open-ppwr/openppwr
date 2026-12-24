// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the rule-package list, the rule withdrawal and the scan queue. The shapes are the ones `listRulePackages`
// and `withdrawRule` (`rule-service.mjs`), `listScanJobs` and `requeueDeadScanJob` (`evidence-service.mjs`) build. The lists are not
// paged in `/v1` (one `{ items }` answer), so they are plain records here too.
//
// Not covered, and why: `POST /v1/rule-packages` answers 201 for a package that was loaded and 200 for one that already was, and a
// contract entry holds one success status; `GET /v1/rules` returns the `requiredInputs`, `checks` and `applicability` of the rule
// format, which another stream is changing (subject kinds, wave 2), so its schema belongs to that stream.

import { TIMESTAMP, UUID, closed, enumOf, nullable, nullableText, recordDescriptor, text } from './v2-contract-s4b-kit.mjs';
import { array } from './v2-shapes.mjs';

const SUPPORT_STATES = ['SUPPORTED', 'SUPPORT_EXPIRED', 'UNMAINTAINED'];

const RULE_PACKAGE = closed({
  packageId: text(256, { minLength: 1 }), packageVersion: text(64, { minLength: 1 }), schemaVersion: text(32, { minLength: 1 }), issuer: text(256, { minLength: 1 }),
  jurisdiction: text(64, { minLength: 1 }), issuedAt: TIMESTAMP, digest: text(128, { minLength: 1 }), signatureState: enumOf(['unsigned', 'verified']),
  signatureKeySha256: nullableText(128), ruleCount: { type: 'integer', minimum: 1 }, importedAt: TIMESTAMP,
  state: enumOf(SUPPORT_STATES), supportedUntil: nullable(TIMESTAMP), daysSinceSupportEnded: { type: ['integer', 'null'], minimum: 0 },
});

export const S4B_RULES_SCANS_DESCRIPTORS = Object.freeze({
  'GET /v2/rule-packages': recordDescriptor({
    summary: 'List the rule packages loaded for this deployment, newest import first, with the package signature and whether the package is still maintained',
    permission: 'read', schema: closed({ items: array(RULE_PACKAGE) }),
  }),
  'POST /v2/rules/:ruleId/versions/:version/withdraw': recordDescriptor({
    summary: 'Withdraw one rule version: it leaves force, what it said stays readable, and a version that was already withdrawn answers with changed false',
    permission: 'rules:manage', bodyAllowedUnread: true,
    schema: closed({ ruleId: text(256, { minLength: 1 }), version: text(64, { minLength: 1 }), lifecycleStatus: enumOf(['withdrawn']), changed: { type: 'boolean' } }),
    errors: [400, 401, 404, 413, 429],
  }),
  // GET /v1/scan-jobs is replaced by the paged `GET /v2/scan-jobs` (`jobs-v2-routes.mjs`).
  'POST /v2/scan-jobs/:id/requeue': recordDescriptor({
    summary: 'Put one stopped scan job back in the queue with both retry budgets reset; only a job that requires attention can be requeued',
    permission: 'scan:requeue', paramFormats: { id: 'uuid' },
    schema: closed({ jobId: UUID, evidenceId: UUID, status: enumOf(['pending']), attempts: { type: 'integer', minimum: 0, maximum: 0 }, infrastructureAttempts: { type: 'integer', minimum: 0, maximum: 0 } }),
    errors: [400, 401, 404, 409, 429],
  }),
});
