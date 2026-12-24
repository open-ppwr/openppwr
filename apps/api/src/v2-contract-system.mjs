// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the installation and administration routes written by hand in `app.mjs`: bootstrap, the demonstration
// accounts and reset, and the audit chain check. The shapes come from `bootstrap` and the handlers in `app.mjs` and from
// `verifyAuditChain` in `packages/database/src/index.mjs`.

import { TEXT_ID, TIMESTAMP, UUID, array, closed, mapOf, nullable, text } from './v2-shapes.mjs';


export const SYSTEM_DESCRIPTORS = Object.freeze({
  'POST /v2/bootstrap': {
    summary: 'Create the tenant and one identity per role, once; each credential is shown only here. The bootstrap token is the x-openppwr-bootstrap-token header',
    access: 'public',
    requestHeaders: [{ name: 'x-openppwr-bootstrap-token', description: 'The bootstrap token of the installation; without it, or with another, the route answers 401.', required: true }],
    request: { body: closed({ slug: text(128), name: text(300), disclaimer: text(2000) }, { optional: ['slug', 'name', 'disclaimer'] }) },
    response: {
      status: 201,
      schema: closed({
        tenantId: UUID, disclaimer: text(2000),
        identities: mapOf(closed({ id: UUID, token: text(512, { minLength: 1 }), supplierId: nullable(TEXT_ID) }), 'One identity per role, keyed by the role name.'),
      }),
    },
    errors: [400, 401, 409, 413, 429],
  },
  'GET /v2/demo/accounts': {
    summary: 'List the demonstration sign-in accounts and the published demonstration password; absent (404) unless the deployment is a demonstration',
    access: 'public',
    response: {
      status: 200,
      schema: closed({ password: text(256, { minLength: 1 }), accounts: array(closed({ role: TEXT_ID, email: text(320, { minLength: 3 }) })), resetAvailable: { type: 'boolean' } }),
    },
    errors: [404, 429],
  },
  'POST /v2/demo/reset': {
    summary: 'Erase the domain data of the demonstration tenant; absent (404) unless the deployment is a demonstration',
    permission: 'scan:requeue',
    response: {
      status: 200,
      schema: closed({ status: { type: 'string', enum: ['reset'] }, packagingRemaining: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'string', pattern: '^[0-9]+$' }] }, disclaimer: text(2000, { nullable: true }) }, { optional: ['disclaimer'] }),
    },
    errors: [401, 404, 429],
  },
  'GET /v2/audit/verify': {
    summary: 'Walk the audit chain of the tenant and report whether every event hashes to the one recorded; the cost grows with the history',
    permission: 'audit:verify',
    response: {
      status: 200,
      schema: {
        anyOf: [
          closed({ valid: { const: true }, count: { type: 'integer', minimum: 0 }, head: TEXT_ID, firstEventAt: nullable(TIMESTAMP), lastEventAt: nullable(TIMESTAMP) }, { optional: ['head'] }),
          closed({ valid: { const: false }, count: { type: 'integer', minimum: 0 }, failedEventId: UUID, firstEventAt: nullable(TIMESTAMP), lastEventAt: nullable(TIMESTAMP) }),
        ],
      },
    },
    errors: [401, 404, 429, 503],
  },
});
