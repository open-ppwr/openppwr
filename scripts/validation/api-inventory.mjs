#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// The route inventory and the OpenAPI document of `/v2`, generated from the code.
//
// Why it builds the application and does not read source text. Routes are registered inside loops, from route modules
// and through helper functions; a text search found 165 matches against 270 registered routes. The only complete list of
// the routes an instance serves is the one the framework holds after `createApp` returns, so that is what is read. No
// database is touched: the pool is an inert stand-in, which is enough because registering a route runs no query.
//
//   node scripts/validation/api-inventory.mjs            prints a summary
//   node scripts/validation/api-inventory.mjs --write    writes docs/api/openapi-v2.json
//
// `docs/api/openapi-v2.json` is the contract: built from the `ROUTE_CONTRACT` of every `/v2` module.
// `docs/api/routes-v1.json` is the list (method, path, permission) of the `/v1` routes of the last release that had them. Since 2.0.0 it is
// a frozen record, not generated: the application no longer has the routes. The replacement table and the gate of the 410 answers read it.

import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../apps/api/src/app.mjs';
import { ERROR_RESPONSE_SCHEMA, contractEntries, pathParameters } from '../../apps/api/src/api-version.mjs';
import { buildV1Modules, buildV2Modules } from '../../apps/api/src/route-modules.mjs';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const OPENAPI_PATH = resolve(ROOT, 'docs/api/openapi-v2.json');
export const ROUTES_V1_PATH = resolve(ROOT, 'docs/api/routes-v1.json');
// The version the `/v2` contract carries while it may still change. Fala 5 replaces it with the release version.
export const CONTRACT_VERSION = '2.1.0';

const STATUS_TEXT = Object.freeze({
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content',
  400: 'The request is malformed or a value is outside its limits', 401: 'No valid credential', 403: 'Forbidden',
  404: 'Not found, or the caller lacks the permission', 409: 'Conflicts with the current state', 410: 'Gone',
  413: 'The request body is too large', 415: 'Unsupported media type', 422: 'A value is well-formed and not accepted',
  423: 'Locked', 429: 'Rate limit reached', 500: 'Internal error', 503: 'Not available',
});

// The permissions a handler names, read from its source. Literal names are exact; a name held in a variable cannot be
// resolved without running the handler, and is reported as `dynamic` instead of being guessed.
export function permissionsOfHandler(handler) {
  const source = Function.prototype.toString.call(handler?.handler ?? handler);
  const literals = new Set();
  let dynamic = false;
  for (const match of source.matchAll(/(?:requirePermission|isAllowed)\(\s*[^,()]+(?:\([^)]*\))?\s*,\s*([^,)]+)/gu)) {
    const argument = match[1].trim();
    const literal = /^(['"`])([a-z][a-z:-]*)\1$/u.exec(argument);
    if (literal) literals.add(literal[2]); else dynamic = true;
  }
  return { literals: [...literals].sort(), dynamic };
}

// Every route the application holds, with the permission read from its handlers.
export function collectRoutes(app) {
  const routes = [];
  for (const layer of app.router?.stack ?? []) {
    const route = layer.route;
    if (!route || typeof route.path !== 'string') continue;
    const literals = new Set();
    let dynamic = false;
    for (const step of route.stack) {
      if (step.handle?.statesContractPermission === true) continue;
      const found = permissionsOfHandler(step.handle);
      found.literals.forEach((name) => literals.add(name));
      dynamic ||= found.dynamic;
    }
    for (const method of Object.keys(route.methods ?? {}).filter((name) => route.methods[name])) {
      routes.push({ method, path: route.path, permissions: [...literals].sort(), dynamic });
    }
  }
  return routes.sort((left, right) => (left.path === right.path ? left.method.localeCompare(right.method) : left.path.localeCompare(right.path)));
}

// The application as the server builds it, minus the database. `v1Modules`/`v2Modules` exist so a test can mount a
// deliberately broken module and show the gate refuses it.
export function buildInventoryApp({ v1Modules = buildV1Modules({}), v2Modules = buildV2Modules({}) } = {}) {
  return createApp({ pool: {}, bootstrapToken: `inventory-${randomUUID()}`, routeModules: v1Modules, v2Modules });
}

const operationId = (method, path) => `${method}${path.replace(/\{([^}]+)\}/gu, '_$1').replace(/[^A-Za-z0-9_]+/gu, '_')}`.replace(/_+/gu, '_').replace(/_$/u, '');
const openApiPath = (path) => path.replace(/:([A-Za-z][A-Za-z0-9]*)/gu, '{$1}');

function parametersOf(entry) {
  const parameters = [];
  for (const name of pathParameters(entry.path)) {
    const schema = entry.request.params?.properties?.[name] ?? { type: 'string' };
    parameters.push({ name, in: 'path', required: true, schema });
  }
  const query = entry.request.query;
  for (const [name, schema] of Object.entries(query?.properties ?? {})) {
    parameters.push({ name, in: 'query', required: (query.required ?? []).includes(name), schema });
  }
  for (const header of entry.requestHeaders ?? []) {
    parameters.push({ name: header.name, in: 'header', required: header.required, description: header.description, schema: { type: 'string' } });
  }
  return parameters;
}

// The media types of a request body. JSON has the schema of the contract; every other type is a file or text and is a string.
function requestBodyOf(entry) {
  const types = entry.requestContentTypes ?? (entry.request.body ? ['application/json'] : []);
  if (types.length === 0) return {};
  const content = {};
  for (const type of types) {
    if (type === 'application/json') content[type] = { schema: entry.request.body ?? { type: 'object', additionalProperties: true, description: 'A JSON document the import reads row by row; every row that is not accepted is named in the answer.' } };
    else if (type === 'multipart/form-data') content[type] = { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } }, required: ['file'], additionalProperties: true, description: 'One file part, then the text fields the summary names.' } };
    else content[type] = { schema: { type: 'string' } };
  }
  return { requestBody: { required: true, content } };
}

// A non-JSON answer is text or bytes; the schema says which, so a client generator does not guess.
function successContent(entry, contentType) {
  if (entry.response.schema) return { schema: entry.response.schema };
  if (contentType.startsWith('text/')) return { schema: { type: 'string' } };
  return { schema: { type: 'string', format: 'binary' } };
}

// The OpenAPI 3.1 document of the `/v2` contract. Deterministic: sorted, no timestamps, so a regenerated file is
// byte-identical to the committed one unless a contract changed.
export function renderOpenApi(entries) {
  const paths = {};
  for (const entry of [...entries].sort((left, right) => (left.path === right.path ? left.method.localeCompare(right.method) : left.path.localeCompare(right.path)))) {
    const responses = {};
    for (const success of [entry.response, ...(entry.otherResponses ?? [])]) {
      const type = success.contentType ?? 'application/json';
      responses[String(success.status)] = success.status === 204
        ? { description: STATUS_TEXT[204] }
        : { description: STATUS_TEXT[success.status] ?? 'Success', content: { [type]: successContent({ response: success }, type) } };
    }
    for (const status of [...entry.errors].sort((left, right) => left - right)) {
      responses[String(status)] = { description: STATUS_TEXT[status], content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } };
    }
    const operation = {
      operationId: operationId(entry.method, openApiPath(entry.path)),
      summary: entry.summary,
      tags: [entry.module ?? 'v2'],
      parameters: parametersOf(entry),
      ...requestBodyOf(entry),
      responses,
      ...(entry.access === 'public' ? { security: [] } : {}),
      'x-openppwr-permission': entry.permission,
      ...(entry.alternativePermissions?.length ? { 'x-openppwr-alternative-permissions': entry.alternativePermissions } : {}),
      ...(entry.access ? { 'x-openppwr-access': entry.access } : {}),
      'x-openppwr-rate-limit-class': entry.limitClass,
      'x-openppwr-body-limit': entry.bodyLimit,
    };
    if (operation.parameters.length === 0) delete operation.parameters;
    (paths[openApiPath(entry.path)] ??= {})[entry.method] = operation;
  }
  return `${JSON.stringify({
    openapi: '3.1.0',
    info: {
      title: 'OpenPPWR Community API',
      version: CONTRACT_VERSION,
      summary: 'The /v2 API. Generated from the route contracts of the code; do not edit by hand.',
      license: { name: 'Apache-2.0', identifier: 'Apache-2.0' },
    },
    servers: [{ url: '/' }],
    security: [{ bearerAuth: [] }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', description: 'A bearer credential issued by the product.' } },
      schemas: { ErrorResponse: ERROR_RESPONSE_SCHEMA },
    },
  }, null, 2)}\n`;
}

export function inventory(options) {
  const app = buildInventoryApp(options);
  const routes = collectRoutes(app);
  // The modules the application mounted: the `/v2` modules and the mirror of the `/v1` routes carried over unchanged.
  const entries = contractEntries(app.get('v2Modules') ?? []);
  return { routes, entries, openapi: renderOpenApi(entries) };
}

export async function readIfPresent(path) {
  try { return await readFile(path, 'utf8'); } catch { return null; }
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  const built = inventory();
  const v2Routes = built.routes.filter((route) => route.path.startsWith('/v2/'));
  if (process.argv.includes('--write')) {
    await writeFile(OPENAPI_PATH, built.openapi);
    console.log(`API_INVENTORY wrote ${OPENAPI_PATH}`);
  }
  console.log(`API_INVENTORY routes=${built.routes.length} v2=${v2Routes.length} contractEntries=${built.entries.length}`);
}
