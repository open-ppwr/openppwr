// SPDX-License-Identifier: Apache-2.0
//
// Building blocks the `/v2` descriptors of the hand-written `/v1` routes share: the error sets, the shapes that recur and the two
// descriptor forms (a page, a record). A descriptor is read by the mirror (`v2-mirror.mjs`); the schemas it holds are closed.

import { DAY, TEXT_ID, TIMESTAMP, UUID, closed, enumOf, nullable, text } from './v2-shapes.mjs';

export const READ_ERRORS = Object.freeze([400, 401, 404, 429]);
export const WRITE_ERRORS = Object.freeze([400, 401, 404, 409, 413, 422, 429]);

export const nullableDay = nullable(DAY);
export const nullableUuid = nullable(UUID);
export const nullableText = (maxLength) => text(maxLength, { nullable: true });
export const boolOrNull = { type: ['boolean', 'null'] };

// `?current=true` leaves out the entries a correction replaced; any other value is ignored by the handler.
export const CURRENT_QUERY = Object.freeze({ current: { type: 'string', enum: ['true', 'false'], description: 'true lists only the entries nothing replaces.' } });

// A page of the `/v1` handlers is `{ items, limit, offset, hasMore, ...extra }`; the mirror turns it into the cursor page.
export function pageDescriptor({ summary, permission, alternativePermissions, query = {}, item, extra, optionalExtra, errors = READ_ERRORS, paramFormats }) {
  return {
    summary,
    permission,
    ...(alternativePermissions ? { alternativePermissions } : {}),
    ...(paramFormats ? { paramFormats } : {}),
    ...(Object.keys(query).length > 0 ? { request: { query: { properties: query } } } : {}),
    paged: { item, ...(extra ? { extra } : {}), ...(optionalExtra ? { optionalExtra } : {}) },
    response: { status: 200 },
    errors: [...errors],
  };
}

// One record answered as a body: a read (status 200) or a write (201 unless the route says otherwise).
export function recordDescriptor({ summary, permission, alternativePermissions, query, body, schema, status = 200, errors, paramFormats, bodyAllowedUnread }) {
  const request = {};
  if (query) request.query = { properties: query };
  if (body) request.body = body;
  return {
    summary,
    permission,
    ...(alternativePermissions ? { alternativePermissions } : {}),
    ...(paramFormats ? { paramFormats } : {}),
    ...(bodyAllowedUnread ? { allowUnreadBody: true } : {}),
    ...(Object.keys(request).length > 0 ? { request } : {}),
    response: { status, schema },
    errors: [...(errors ?? (body ? WRITE_ERRORS : READ_ERRORS))],
  };
}

export const writeDescriptor = (options) => recordDescriptor({ status: 201, ...options });

export { DAY, TEXT_ID, TIMESTAMP, UUID, closed, enumOf, nullable, text };
