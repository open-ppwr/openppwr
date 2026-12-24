// SPDX-License-Identifier: Apache-2.0
//
// The routes of `/v1` that `/v2` carries over unchanged ("same" in the replacement table), mounted under `/v2` with a contract.
//
// What "same" means here, exactly:
//   * the logic is the `/v1` handler, the very function: nothing is copied, so a fix to a handler is a fix to both routes;
//   * the rate limit is the `/v1` middleware of the route (the same class and the same buckets), and the body parser is the
//     `/v1` one; the contract states both, read from the route (`limitClass` on the limiter, `bodyLimit` on the parser), so
//     the contract cannot say a limit the route does not have;
//   * the permission is checked first, from the contract, before anything else is read: a role the contract does not name is
//     answered exactly as `requirePermission` answers it (404, RESOURCE_NOT_FOUND) and the handler never runs. The handler
//     checks its own permission again; `test/v2-mirror.test.mjs` proves both agree for every route and every role;
//   * a list is paged with a cursor (`limit` and `cursor`; the answer has `items`, `limit`, `nextCursor`) over the same
//     `limit` and `offset` the `/v1` handler takes, so the page a cursor names is the page `/v1` returns for that offset;
//   * a query parameter the contract does not name is refused with 400 and the name of the parameter, where `/v1` ignores it.
//
// What it does not do: change a status, a field or an error code. A route whose `/v2` form differs is not mirrored; it is
// written as its own `/v2` module and the replacement table names it (docs/api/v1-to-v2.json).
//
// Nothing here knows a route by name. A route is mirrored when it has a descriptor: either the handler carries one
// (`handler.mirror`, set by the helpers that mount registers) or `v2-mirror-routes.mjs` lists it. A route without a descriptor
// is not mounted under `/v2`, and the gate (`scripts/validation/api-contract-gate.mjs`) requires the replacement table to say
// why.

import {
  API_PREFIX_V2, PAGE_QUERY_SCHEMA, decodeCursor, defineRouteContract, encodeCursor, pageSchema, parsePageQuery, pathParameters, queryGuard, routeKey, v2Module,
} from './api-version.mjs';
import { isAllowed } from './permissions.mjs';

const DEFAULT_MIRROR_STATUSES = Object.freeze([400, 401, 404, 429]);
const METHODS = Object.freeze(['get', 'post', 'put', 'patch', 'delete']);

const bytesText = (limit) => {
  if (typeof limit === 'number') return `${limit}b`;
  if (typeof limit === 'string') return limit.toLowerCase();
  return '100kb';
};

// `express.json` and `express.raw` remember the limit they were built with, so the contract can state it from the route.
export function taggedExpress(library) {
  const tag = (factory, kind) => (options) => Object.assign(factory(options), { bodyKind: kind, bodyLimit: bytesText(options?.limit) });
  const wrapped = (...args) => library(...args);
  return Object.assign(wrapped, library, { json: tag(library.json, 'json'), raw: tag(library.raw, 'raw'), text: tag(library.text, 'text') });
}

// A rate limiter whose middleware names its class even when the limiter is a stand-in that does not.
export function taggedRateLimiter(limiter) {
  return (operation) => {
    const middleware = limiter(operation);
    if (typeof middleware.limitClass === 'string') return middleware;
    const named = (request, response, next) => middleware(request, response, next);
    named.limitClass = operation;
    return named;
  };
}

// Every `/v1` route of the application with what the mirror reads from it. Only routes registered through `app.get/post/...`
// with a path string are seen; that is every route this application has (the inventory counts the same way).
export function readRegistryRoutes(app) {
  const routes = new Map();
  for (const layer of app.router?.stack ?? []) {
    const route = layer.route;
    if (!route || typeof route.path !== 'string' || !route.path.startsWith(`${API_PREFIX_V2}/`)) continue;
    const handles = route.stack.map((step) => step.handle);
    const final = handles.at(-1);
    const parser = handles.find((handle) => typeof handle.bodyLimit === 'string');
    const limiter = handles.find((handle) => typeof handle.limitClass === 'string');
    for (const method of METHODS.filter((name) => route.methods?.[name])) {
      routes.set(routeKey(method, route.path), {
        method, path: route.path, handles,
        limitClass: limiter?.limitClass ?? null,
        bodyLimit: parser?.bodyLimit ?? null,
        bodyKind: parser?.bodyKind ?? null,
        mirror: final?.mirror ?? null,
      });
    }
  }
  return routes;
}

// A route of the registry is registered at the path it is served at, so its `/v2` path is its own.
export const v2PathOf = (path) => path;

function paramsSchema(path, formats = {}) {
  const names = pathParameters(path);
  if (names.length === 0) return undefined;
  const properties = {};
  for (const name of names) properties[name] = formats[name] === 'uuid' ? { type: 'string', format: 'uuid' } : { type: 'string', minLength: 1, maxLength: 256 };
  return { type: 'object', properties, required: names, additionalProperties: false };
}

function querySchema(descriptor) {
  const own = descriptor.request?.query;
  const paged = descriptor.paged !== undefined;
  const properties = { ...(paged ? PAGE_QUERY_SCHEMA.properties : {}), ...(own?.properties ?? {}) };
  if (Object.keys(properties).length === 0) return undefined;
  return { type: 'object', properties, ...(own?.required?.length ? { required: own.required } : {}), additionalProperties: false };
}

// One contract entry for one `/v1` route and its descriptor. The permission and the descriptor are stated by the author of the
// route; the limit class and the body limit are read from the route.
export function entryFor(route, descriptor) {
  const label = routeKey(route.method, route.path);
  if (route.limitClass === null) throw new TypeError(`${label} has no rate limit and cannot be mirrored; a route without one is not in the contract.`);
  const hasSchemaBody = descriptor.request?.body !== undefined;
  // A body with no JSON form (a CSV file, a multipart upload) is named by its media types and has no schema.
  const hasBody = hasSchemaBody || descriptor.requestContentTypes !== undefined;
  if (hasSchemaBody && route.bodyLimit === null) throw new TypeError(`${label} has a request body in its descriptor and no body parser on the route.`);
  if (!hasBody && route.bodyLimit !== null && descriptor.allowUnreadBody !== true) throw new TypeError(`${label} has a body parser and no request body in its descriptor.`);
  const request = {};
  const params = paramsSchema(route.path, descriptor.paramFormats);
  if (params) request.params = params;
  const query = querySchema(descriptor);
  if (query) request.query = query;
  if (hasSchemaBody) request.body = descriptor.request.body;
  const response = { ...(descriptor.response ?? { status: 200 }) };
  if (descriptor.paged !== undefined) {
    // `extra` names properties the `/v1` page carries besides `items` (a total, a notice); they stay in the answer and are in the contract.
    const page = pageSchema(descriptor.paged.item);
    // `optionalExtra` names the ones of `extra` that only some answers carry (a filter adds them): in the schema, not required.
    const extra = descriptor.paged.extra ?? {};
    const optionalExtra = descriptor.paged.optionalExtra ?? [];
    response.schema = { ...page, properties: { ...page.properties, ...extra }, required: [...page.required, ...Object.keys(extra).filter((name) => !optionalExtra.includes(name))] };
  }
  const entry = {
    method: route.method,
    path: descriptor.variant ? `${v2PathOf(route.path)}.${descriptor.variant.suffix}` : v2PathOf(route.path),
    summary: descriptor.summary,
    permission: descriptor.permission ?? null,
    ...(descriptor.alternativePermissions ? { alternativePermissions: descriptor.alternativePermissions } : {}),
    ...(descriptor.permission == null ? { access: descriptor.access } : {}),
    limitClass: route.limitClass,
    ...(hasBody && route.bodyLimit !== null ? { bodyLimit: route.bodyLimit } : {}),
    ...(descriptor.requestContentTypes ? { requestContentTypes: descriptor.requestContentTypes } : {}),
    ...(descriptor.requestHeaders ? { requestHeaders: descriptor.requestHeaders } : {}),
    request,
    response,
    ...(descriptor.otherResponses ? { otherResponses: descriptor.otherResponses } : {}),
    ...(descriptor.errors ? { errors: descriptor.errors } : { errors: [...DEFAULT_MIRROR_STATUSES] }),
  };
  return entry;
}

// ---------------------------------------------------------------------------------------------------
// Guards, in the order they run in front of the `/v1` handler

function permissionGuard(entry) {
  const names = [entry.permission, ...(entry.alternativePermissions ?? [])];
  const guard = (request, _response, next) => {
    // The same answer `requirePermission` gives: a role without the permission reads as a route that does not exist.
    if (names.some((name) => isAllowed(request.identity, name))) { next(); return; }
    next(Object.assign(new Error('Resource not found.'), { code: 'RESOURCE_NOT_FOUND', status: 404 }));
  };
  // The contract gate reads the permission a handler names from its source; this guard states the permission of the contract, so it is not read as one.
  guard.statesContractPermission = true;
  return guard;
}

// A variant is the `/v1` route asked for one format: the format is fixed by the path, so the handler is given it as the query it reads.
function variantGuard({ query, body }) {
  return (request, _response, next) => {
    Object.defineProperty(request, 'query', { value: { ...request.query, ...query }, configurable: true, enumerable: true, writable: true });
    if (body) request.body = { ...(request.body ?? {}), ...body };
    next();
  };
}

function readOffset(position) {
  const offset = position.offset;
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000_000 || Object.keys(position).length !== 1) {
    throw Object.assign(new Error('The cursor is not valid.'), { code: 'CURSOR_INVALID', status: 400 });
  }
  return offset;
}

// Turns `limit` and `cursor` into the `limit` and `offset` the `/v1` handler reads, and turns its page into the page of `/v2`.
function pagingAdapter() {
  return (request, response, next) => {
    try {
      const { limit, position } = parsePageQuery(request.query);
      const offset = position === null ? 0 : readOffset(position);
      const query = { ...request.query, limit: String(limit), offset: String(offset) };
      delete query.cursor;
      Object.defineProperty(request, 'query', { value: query, configurable: true, enumerable: true, writable: true });
      const original = response.json.bind(response);
      response.json = (body) => {
        if (body === null || typeof body !== 'object' || !Array.isArray(body.items) || typeof body.hasMore !== 'boolean') return original(body);
        const { items, limit: _limit, offset: _offset, hasMore, ...rest } = body;
        return original({ items, limit, nextCursor: hasMore ? encodeCursor({ offset: offset + limit }) : null, ...rest });
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}

// ---------------------------------------------------------------------------------------------------

// The mirror module for an application whose `/v1` routes are registered. `descriptors` maps `"METHOD /v1/path"` to the
// descriptors of routes whose handlers carry none.
export function buildMirror(app, descriptors = {}) {
  const routes = readRegistryRoutes(app);
  const mirrored = [];
  for (const [key, route] of routes) {
    const descriptor = route.mirror ?? descriptors[key];
    if (descriptor) mirrored.push({ route, descriptor, entry: entryFor(route, descriptor) });
  }
  // A variant is listed as `"METHOD /v1/path#name"`: the same route, one format of its answer, its own `/v2` path.
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (!key.includes('#')) continue;
    const route = routes.get(key.slice(0, key.indexOf('#')));
    if (!route) continue;
    if (!descriptor.variant?.suffix || !descriptor.variant?.query) throw new TypeError(`${key} is a variant and needs variant.suffix and variant.query.`);
    mirrored.push({ route, descriptor, entry: entryFor(route, descriptor) });
  }
  if (mirrored.length === 0) return null;
  const contract = defineRouteContract(mirrored.map((item) => item.entry));
  const publicRoutes = new Set(contract.filter((entry) => entry.access === 'public').map((entry) => routeKey(entry.method, entry.path)));
  const register = (target) => {
    mirrored.forEach(({ route, descriptor }, index) => {
      const entry = contract[index];
      const guards = [];
      if (entry.permission !== null) guards.push(permissionGuard(entry));
      guards.push(queryGuard(entry));
      if (descriptor.variant) guards.push(variantGuard(descriptor.variant));
      if (descriptor.paged !== undefined) guards.push(pagingAdapter());
      const handles = [...route.handles];
      // The handler is last; the guards sit between the limiter and the body parser (first) and the handler (last).
      handles.splice(handles.length - 1, 0, ...guards);
      target[entry.method](entry.path, ...handles);
    });
  };
  return { module: v2Module({ name: 'mirror', register, contract }), contract, publicRoutes };
}

// The path of the registry a `/v2` path stands for: the path itself, or the path without the `.suffix` of a variant (a format of the same route).
export function registryPathOf(v2Path, hasRoute = () => true) {
  if (hasRoute(v2Path)) return v2Path;
  const stripped = v2Path.replace(/\.[a-z]+$/u, '');
  return hasRoute(stripped) ? stripped : v2Path;
}

export { decodeCursor };
