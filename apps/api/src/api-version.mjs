// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` API: path prefixes, the route contract every `/v2` module declares, and the registration that holds a
// module to its contract.
//
// A `/v2` route module exports two things: `registerXxxRoutes(app, deps)` and a constant `ROUTE_CONTRACT`, a list of
// entries built with `defineRouteContract`. `src/route-modules.mjs` lists the pair in `V2_ROUTE_MODULES`; `createApp`
// mounts each through `registerV2Modules`, after every `/v1` route and before the error responder, so authentication,
// rate limiting, security headers, correlation ids and error mapping apply to `/v2` with the same code as to `/v1`.
//
// What registration enforces, at start-up, with no database:
//   - a module registers only the method and path pairs its contract lists, and every pair the contract lists;
//   - every path is under `/v2/`;
//   - a module does not mount middleware (`use`) or route groups (`route`), because a route registered that way would
//     escape the contract;
//   - the rate-limit class named by an entry exists.
// The contract itself is checked when it is defined: every schema is inside the subset of `contract-schema.mjs` and is
// closed, so a response that grows or loses a field is a violation rather than a silent change.

import { DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { schemaProblems } from './contract-schema.mjs';

export const API_PREFIX_V2 = '/v2';
export const ROUTE_METHODS = Object.freeze(['get', 'post', 'put', 'patch', 'delete']);
const BODY_METHODS = Object.freeze(['post', 'put', 'patch']);
const ENTRY_KEYS = Object.freeze(['method', 'path', 'summary', 'permission', 'alternativePermissions', 'access', 'limitClass', 'bodyLimit', 'requestContentTypes', 'requestHeaders', 'request', 'response', 'otherResponses', 'errors']);
// How a route without a permission is reached: `public` needs no credential, `identity` needs a valid credential of any role.
export const ROUTE_ACCESS = Object.freeze(['public', 'identity']);
// Media types a request body may be sent in, when it is not (only) JSON: a CSV file, a multipart upload.
const REQUEST_MEDIA_TYPE = /^[a-z]+\/[a-z0-9.+-]+$/u;
const REQUEST_HEADER_NAME = /^[a-z][a-z0-9-]*$/u;
const REQUEST_KEYS = Object.freeze(['params', 'query', 'body']);
const RESPONSE_KEYS = Object.freeze(['status', 'schema', 'contentType']);
const DEFAULT_ERROR_STATUSES = Object.freeze([400, 401, 404, 429]);
const ALLOWED_ERROR_STATUSES = Object.freeze([400, 401, 403, 404, 409, 410, 413, 415, 422, 423, 429, 500, 503]);

export const V2_PAGE_LIMIT_DEFAULT = 100;
export const V2_PAGE_LIMIT_MAX = 500;
const CURSOR_MAX_LENGTH = 1024;

// The error body every `/v2` refusal carries (`errorResponder`): a code chosen by this codebase and a message. The optional
// members are the ones the responder adds for specific codes.
export const ERROR_RESPONSE_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    error: {
      type: 'object',
      properties: {
        code: { type: 'string', pattern: '^[A-Z][A-Z0-9_]*$' },
        message: { type: 'string' },
        retryAfterSeconds: { type: 'integer', minimum: 1 },
        // A request under the removed `/v1`: the `/v2` route that replaces the one asked for, "METHOD /v2/path".
        replacement: { type: 'string' },
        // A refused CSV import: how many rows were read, how many were refused and the first of them (see the import routes).
        rowsChecked: { type: ['integer', 'null'], minimum: 0 },
        rowErrorsTotal: { type: 'integer', minimum: 0 },
        rowErrors: { type: 'array', items: { type: 'object', properties: { row: { type: ['integer', 'null'], minimum: 0 }, field: { type: ['string', 'null'] }, source: { type: ['string', 'null'] }, column: { type: ['string', 'null'] }, code: { type: 'string' }, message: { type: 'string' }, firstLine: { type: 'integer', minimum: 1 } }, required: ['row', 'code', 'message'], additionalProperties: false } },
        missingItems: { type: 'array', items: { type: 'object', properties: { ref: { type: 'string' }, label: { type: 'string' } }, required: ['ref', 'label'], additionalProperties: false } },
      },
      required: ['code', 'message'],
      additionalProperties: false,
    },
  },
  required: ['error'],
  additionalProperties: false,
});

// The query every `/v2` list accepts. `cursor` is opaque: a client passes back exactly what `nextCursor` returned.
export const PAGE_QUERY_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: V2_PAGE_LIMIT_MAX, description: `Page size, default ${V2_PAGE_LIMIT_DEFAULT}.` },
    cursor: { type: 'string', maxLength: CURSOR_MAX_LENGTH, description: 'Opaque. Pass back the value of nextCursor of the previous page.' },
  },
  additionalProperties: false,
});

// The shape of every `/v2` list answer: the page, the size asked for and the cursor of the next page (null on the last).
export function pageSchema(itemSchema) {
  return {
    type: 'object',
    properties: {
      items: { type: 'array', items: itemSchema },
      limit: { type: 'integer', minimum: 1, maximum: V2_PAGE_LIMIT_MAX },
      nextCursor: { type: ['string', 'null'], maxLength: CURSOR_MAX_LENGTH },
    },
    required: ['items', 'limit', 'nextCursor'],
    additionalProperties: false,
  };
}

function cursorError() {
  return Object.assign(new Error('The cursor is not valid.'), { code: 'CURSOR_INVALID', status: 400 });
}

// A cursor is `base64url(JSON)` of a plain object the module chooses (for example `{ after: '<id>' }`). It carries no
// tenant data that RLS does not already scope and is not a credential; it is opaque to clients by convention, not secret.
export function encodeCursor(position) {
  if (position === null || typeof position !== 'object' || Array.isArray(position)) throw new TypeError('A cursor position must be a plain object.');
  const text = Buffer.from(JSON.stringify(position), 'utf8').toString('base64url');
  if (text.length > CURSOR_MAX_LENGTH) throw new RangeError('The cursor position is too large.');
  return text;
}

export function decodeCursor(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > CURSOR_MAX_LENGTH || !/^[A-Za-z0-9_-]+$/u.test(text)) throw cursorError();
  try {
    const position = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    if (position === null || typeof position !== 'object' || Array.isArray(position)) throw cursorError();
    return position;
  } catch {
    throw cursorError();
  }
}

// Reads `limit` and `cursor` from a query. A value outside the range or an array form (`limit[]=1`) is refused, never clamped.
export function parsePageQuery(query) {
  const raw = query?.limit;
  let limit = V2_PAGE_LIMIT_DEFAULT;
  if (raw !== undefined) {
    const value = typeof raw === 'string' && /^[0-9]{1,4}$/u.test(raw) ? Number(raw) : NaN;
    if (!(value >= 1 && value <= V2_PAGE_LIMIT_MAX)) throw Object.assign(new Error(`limit must be a whole number between 1 and ${V2_PAGE_LIMIT_MAX}.`), { code: 'PAGINATION_INVALID', status: 400 });
    limit = value;
  }
  const rawCursor = query?.cursor;
  if (rawCursor !== undefined && typeof rawCursor !== 'string') throw cursorError();
  return { limit, position: rawCursor === undefined ? null : decodeCursor(rawCursor) };
}

export const routeKey = (method, path) => `${String(method).toUpperCase()} ${path}`;
export const pathParameters = (path) => [...path.matchAll(/:([A-Za-z][A-Za-z0-9]*)/gu)].map((match) => match[1]);

const fail = (message) => new TypeError(`ROUTE_CONTRACT: ${message}`);

function validateEntry(entry, index) {
  const label = `entry ${index}${entry?.method && entry?.path ? ` (${routeKey(entry.method, entry.path)})` : ''}`;
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw fail(`${label} must be an object`);
  for (const key of Object.keys(entry)) if (!ENTRY_KEYS.includes(key)) throw fail(`${label} has unknown key "${key}"`);
  if (!ROUTE_METHODS.includes(entry.method)) throw fail(`${label} method must be one of ${ROUTE_METHODS.join(', ')}`);
  if (typeof entry.path !== 'string' || !entry.path.startsWith(`${API_PREFIX_V2}/`) || /\s|\/\/|\/$/u.test(entry.path)) throw fail(`${label} path must start with ${API_PREFIX_V2}/ and have no empty segment`);
  if (!/^[A-Za-z0-9/:_.-]+$/u.test(entry.path)) throw fail(`${label} path has characters outside the route alphabet`);
  if (typeof entry.summary !== 'string' || entry.summary.length < 5 || entry.summary.length > 200) throw fail(`${label} needs a summary of 5 to 200 characters`);
  if (entry.permission !== null && (typeof entry.permission !== 'string' || !/^[a-z][a-z-]*(:[a-z][a-z-]*)*$/u.test(entry.permission))) throw fail(`${label} permission must be a permission name such as "read" or "scope:action", or null for a route that needs none (then access says whether a credential is needed)`);
  if (entry.permission === null) {
    if (!ROUTE_ACCESS.includes(entry.access)) throw fail(`${label} has no permission and needs access "public" or "identity"`);
    if (entry.alternativePermissions !== undefined) throw fail(`${label} has no permission and cannot have alternativePermissions`);
  } else {
    if (entry.access !== undefined) throw fail(`${label} names a permission and cannot also set access`);
    for (const other of entry.alternativePermissions ?? []) {
      if (typeof other !== 'string' || !/^[a-z][a-z-]*(:[a-z][a-z-]*)*$/u.test(other) || other === entry.permission) throw fail(`${label} alternativePermissions must be other permission names`);
    }
  }
  if (typeof entry.limitClass !== 'string' || !(entry.limitClass in DEFAULT_RATE_LIMIT_RULES)) throw fail(`${label} limitClass "${entry.limitClass}" is not a rate-limit class`);
  const request = entry.request ?? {};
  for (const key of Object.keys(request)) if (!REQUEST_KEYS.includes(key)) throw fail(`${label} request has unknown key "${key}"`);
  if (BODY_METHODS.includes(entry.method)) {
    const hasBody = request.body !== undefined || entry.requestContentTypes !== undefined;
    // A body with a schema is read by a parser with a limit; a streamed upload (multipart) is bounded by the handler and has none to state.
    if (request.body !== undefined && !/^[1-9][0-9]*(b|kb|mb)$/iu.test(entry.bodyLimit ?? '')) throw fail(`${label} has a request body and needs a bodyLimit such as "16kb"`);
    if (entry.bodyLimit !== null && entry.bodyLimit !== undefined && !/^[1-9][0-9]*(b|kb|mb)$/iu.test(entry.bodyLimit)) throw fail(`${label} bodyLimit must look like "16kb"`);
    if (!hasBody && entry.bodyLimit !== null && entry.bodyLimit !== undefined) throw fail(`${label} has a bodyLimit and no request body`);
  } else if (request.body !== undefined || entry.requestContentTypes !== undefined || (entry.bodyLimit !== null && entry.bodyLimit !== undefined)) {
    throw fail(`${label} is a ${entry.method.toUpperCase()} route and cannot have a request body`);
  }
  if (entry.requestContentTypes !== undefined) {
    const types = entry.requestContentTypes;
    if (!Array.isArray(types) || types.length === 0 || types.some((type) => typeof type !== 'string' || !REQUEST_MEDIA_TYPE.test(type)) || new Set(types).size !== types.length) {
      throw fail(`${label} requestContentTypes must be a list of distinct media types such as "text/csv"`);
    }
    // A schema describes the JSON form of the body only; a body sent in JSON has one, and one with no JSON form has none.
    if (request.body !== undefined && !types.includes('application/json')) throw fail(`${label} has a body schema and does not list application/json in requestContentTypes`);
  }
  if (entry.requestHeaders !== undefined) {
    if (!Array.isArray(entry.requestHeaders) || entry.requestHeaders.length === 0) throw fail(`${label} requestHeaders must be a non-empty list`);
    const seenHeaders = new Set();
    for (const header of entry.requestHeaders) {
      if (header === null || typeof header !== 'object' || Object.keys(header).some((key) => !['name', 'description', 'required'].includes(key))) throw fail(`${label} a request header has name, description and required only`);
      if (typeof header.name !== 'string' || !REQUEST_HEADER_NAME.test(header.name) || seenHeaders.has(header.name)) throw fail(`${label} request header names are distinct lower-case names such as "idempotency-key"`);
      if (typeof header.description !== 'string' || header.description.length < 5 || typeof header.required !== 'boolean') throw fail(`${label} request header "${header.name}" needs a description and required true or false`);
      seenHeaders.add(header.name);
    }
  }
  const named = pathParameters(entry.path);
  if (request.params !== undefined) {
    const properties = request.params?.properties ?? {};
    if (JSON.stringify(Object.keys(properties).sort()) !== JSON.stringify([...named].sort())) throw fail(`${label} request.params must describe exactly the path parameters ${named.join(', ') || '(none)'}`);
  }
  for (const [key, schema] of Object.entries(request)) {
    const problems = schemaProblems(schema, `${label} request.${key}`);
    if (problems.length > 0) throw fail(problems.join('; '));
  }
  if (request.query !== undefined) {
    for (const [name, child] of Object.entries(request.query.properties ?? {})) {
      if (!['string', 'integer', 'number', 'boolean'].includes(child.type)) throw fail(`${label} query parameter "${name}" must be a scalar`);
    }
  }
  const successes = [entry.response, ...(entry.otherResponses ?? [])];
  if (entry.otherResponses !== undefined && (!Array.isArray(entry.otherResponses) || entry.otherResponses.length === 0)) throw fail(`${label} otherResponses must be a non-empty list`);
  if (new Set(successes.map((item) => item?.status)).size !== successes.length) throw fail(`${label} names a success status twice`);
  for (const response of successes) {
    if (response === null || typeof response !== 'object') throw fail(`${label} needs a response`);
    for (const key of Object.keys(response)) if (!RESPONSE_KEYS.includes(key)) throw fail(`${label} response has unknown key "${key}"`);
    if (!Number.isInteger(response.status) || response.status < 200 || response.status > 299) throw fail(`${label} response.status must be 2xx`);
    const contentType = response.contentType ?? 'application/json';
    if (contentType === 'application/json' && response.status !== 204) {
      const problems = schemaProblems(response.schema, `${label} response ${response.status} schema`);
      if (problems.length > 0) throw fail(problems.join('; '));
    } else if (response.schema !== undefined && response.schema !== null) {
      throw fail(`${label} a ${response.status === 204 ? 'no-content' : contentType} response has no JSON schema`);
    }
  }
  for (const status of entry.errors ?? []) if (!ALLOWED_ERROR_STATUSES.includes(status)) throw fail(`${label} errors lists status ${status}, which is not one the API answers with`);
}

// Validates and freezes a module's contract. Duplicate method and path pairs are refused.
export function defineRouteContract(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw fail('a contract is a non-empty list');
  const seen = new Set();
  entries.forEach((entry, index) => {
    validateEntry(entry, index);
    const key = routeKey(entry.method, entry.path);
    if (seen.has(key)) throw fail(`${key} is declared twice`);
    seen.add(key);
  });
  const frozen = entries.map((entry) => Object.freeze({
    ...entry,
    bodyLimit: entry.bodyLimit ?? null,
    request: Object.freeze({ ...(entry.request ?? {}) }),
    errors: Object.freeze([...(entry.errors ?? DEFAULT_ERROR_STATUSES)]),
  }));
  return Object.freeze(frozen);
}

// One `/v2` module: its name, its registration function and its contract.
export function v2Module({ name, register, contract }) {
  if (typeof name !== 'string' || name.length === 0) throw new TypeError('A v2 module needs a name.');
  if (typeof register !== 'function') throw new TypeError(`The v2 module "${name}" needs a register function.`);
  if (!Array.isArray(contract) || contract.length === 0) throw new TypeError(`The v2 module "${name}" needs a route contract.`);
  return Object.freeze({ name, register, contract });
}

// The query of a route is the list its contract declares, and nothing else: a parameter the contract does not know (a misspelt filter such as
// `outcom=FAIL`) is refused with its name, because answering the whole list would tell the caller it had been narrowed. One guard for every
// GET route of every module, put in front of the handler by `contractedApp`; the mirror of the former routes uses the same function.
export function queryGuard(entry) {
  const allowed = new Set(Object.keys(entry.request?.query?.properties ?? {}));
  return (request, _response, next) => {
    const unknown = Object.keys(request.query ?? {}).find((name) => !allowed.has(name));
    if (unknown === undefined) { next(); return; }
    // The name is echoed, bounded and stripped to printable ASCII: it is text the caller chose, going into an answer.
    const shown = unknown.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?');
    next(Object.assign(new Error(`Field "${shown}" is not accepted by this endpoint.`), { code: 'QUERY_PARAMETER_UNKNOWN', status: 400, field: shown }));
  };
}

// The application a module sees. Only the five route methods are available, each restricted to the module's own contract.
function contractedApp(app, module) {
  const declared = new Map(module.contract.map((entry) => [routeKey(entry.method, entry.path), entry]));
  const registered = new Set();
  const forbidden = (name) => () => { throw new TypeError(`The v2 module "${module.name}" called app.${name}(); a route outside its contract is not allowed.`); };
  const proxy = {
    use: forbidden('use'), all: forbidden('all'), route: forbidden('route'), param: forbidden('param'), set: forbidden('set'),
  };
  for (const method of ROUTE_METHODS) {
    proxy[method] = (path, ...handlers) => {
      if (typeof path !== 'string') throw new TypeError(`The v2 module "${module.name}" registered a route whose path is not a string.`);
      const key = routeKey(method, path);
      if (!declared.has(key)) throw new TypeError(`The v2 module "${module.name}" registered ${key}, which is not in its ROUTE_CONTRACT.`);
      if (registered.has(key)) throw new TypeError(`The v2 module "${module.name}" registered ${key} twice.`);
      if (handlers.length === 0) throw new TypeError(`The v2 module "${module.name}" registered ${key} without a handler.`);
      registered.add(key);
      // After the first handler (the rate limit), before the rest: a request over the limit is refused as before, an unknown parameter never reaches the handler.
      if (method === 'get') return app[method](path, handlers[0], queryGuard(declared.get(key)), ...handlers.slice(1));
      return app[method](path, ...handlers);
    };
  }
  return { proxy, missing: () => [...declared.keys()].filter((key) => !registered.has(key)) };
}

export function registerV2Modules(app, modules, deps) {
  const names = new Set();
  const all = new Set();
  for (const module of modules) {
    if (module === null || typeof module !== 'object' || typeof module.register !== 'function' || !Array.isArray(module.contract)) {
      throw new TypeError('A v2 module is the object returned by v2Module({ name, register, contract }).');
    }
    if (names.has(module.name)) throw new TypeError(`The v2 module name "${module.name}" is used twice.`);
    names.add(module.name);
    for (const entry of module.contract) {
      const key = routeKey(entry.method, entry.path);
      if (all.has(key)) throw new TypeError(`${key} is declared by two v2 modules.`);
      all.add(key);
    }
    const { proxy, missing } = contractedApp(app, module);
    module.register(proxy, deps);
    const absent = missing();
    if (absent.length > 0) throw new TypeError(`The v2 module "${module.name}" declares ${absent.join(', ')} in its ROUTE_CONTRACT and did not register it.`);
  }
}

// Every contract entry of a module list, in declaration order; the generator and the gate read routes through this.
export function contractEntries(modules) {
  return modules.flatMap((module) => module.contract.map((entry) => ({ module: module.name, ...entry })));
}
