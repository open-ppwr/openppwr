// SPDX-License-Identifier: Apache-2.0
//
// What a request under `/v1` is answered with since 2.0.0: 410 Gone, and the name of the route that replaces the one asked for.
//
// The answer is the same for a record that exists and for one that does not, because it is built from the method and the shape of
// the path only: the route table below is read, the database is not, and no credential is read. A path under `/v1` that the table
// does not know is answered with the same 410 and no replacement. The table is generated from `docs/api/v1-to-v2.json`
// (`v1-removed-table.mjs`), so the answer and the table of replacements cannot disagree.

import { V1_REMOVED_ROUTES } from './v1-removed-table.mjs';

export const API_VERSION_REMOVED = 'API_VERSION_REMOVED';
export const V1_REMOVED_LIMIT_CLASS = 'apiVersionRemoved';

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

// A template such as `/v1/packaging/:id/markets` becomes a pattern with one segment per parameter. Templates with fewer parameters are
// tried first, so `/v1/imports/kinds` is not taken for `/v1/imports/:id`.
const COMPILED = Object.freeze(V1_REMOVED_ROUTES.map(([method, path, replacement]) => ({
  method,
  replacement,
  parameters: (path.match(/:[A-Za-z]+/gu) ?? []).length,
  pattern: new RegExp(`^${path.split('/').map((segment) => (segment.startsWith(':') ? '[^/]+' : escape(segment))).join('/')}$`, 'u'),
})).sort((left, right) => left.parameters - right.parameters));

// The replacement for one method and path, or null when the table has none. A path of the table asked with another method has none either.
export function replacementFor(method, path) {
  const verb = String(method).toUpperCase() === 'HEAD' ? 'GET' : String(method).toUpperCase();
  const clean = path.length > 1 ? path.replace(/\/+$/u, '') : path;
  const hit = COMPILED.find((route) => route.method === verb && route.pattern.test(clean));
  return hit?.replacement ?? null;
}

export const isV1Path = (path) => path === '/v1' || path.startsWith('/v1/');

// Express middleware: any `/v1` path, any method. Registered before authentication; it raises the 410 so the error responder
// shapes the body like every other refusal.
export function v1Removed() {
  return (request, _response, next) => {
    if (!isV1Path(request.path)) { next(); return; }
    const replacement = replacementFor(request.method, request.path);
    next(Object.assign(new Error('The /v1 API was removed in 2.0.0. Use the /v2 route named in "replacement", if one is given.'), {
      code: API_VERSION_REMOVED, status: 410, ...(replacement ? { replacement } : {}),
    }));
  };
}
