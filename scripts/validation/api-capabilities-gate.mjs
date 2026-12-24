// SPDX-License-Identifier: Apache-2.0
//
// Gate: a /v1 route the replacements table calls `same` loses no answer format, no query parameter, no body field, no request media
// type and no request header in /v2.
//
// A route the table calls `replaced` is checked too when its capability names the route that replaces it (`v2`): what it offers must be
// offered there, with `queryAs` for a parameter that changed its name (dryRun -> mode), `responseFields` for what the answer must show,
// and `importKinds` for a file the unified import must take (kind and media types).
//
// What /v1 offers is read from `docs/api/v1-capabilities.json` (written from the handlers). What /v2 offers is read from the contract
// entries: the query, the media types and the headers of the entry that mirrors the route, and the media type of every variant
// (an entry whose path is the path of the mirror plus `.txt`, `.pdf`, `.csv` or `.json`).
//
//   node scripts/validation/api-capabilities-gate.mjs        exit 1 and one line per finding
//
// The negative control is `api-capabilities-gate.test.mjs`: it removes a variant, a parameter, a media type and a header from a
// passing contract and expects a finding for each.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inventory } from './api-inventory.mjs';
import { IMPORT_KINDS } from '../../apps/api/src/import-kinds.mjs';

export const CAPABILITIES_PATH = resolve('docs/api/v1-capabilities.json');
export const TABLE_PATH = resolve('docs/api/v1-to-v2.json');
const VARIANT_SUFFIX = /\.(txt|pdf|csv|json)$/u;

const keyOf = (method, path) => `${String(method).toUpperCase()} ${path}`;
const contentTypeOf = (entry) => (entry.response.contentType ?? 'application/json').split(';')[0].trim();

function hasResponseField(schema, path) {
  if (schema === null || typeof schema !== 'object') return false;
  if (Array.isArray(schema.anyOf)) return schema.anyOf.some((branch) => hasResponseField(branch, path));
  if (path.length === 0) return true;
  const [head, ...rest] = path;
  if (head === 'items') return hasResponseField(schema.properties?.items?.items, rest);
  return hasResponseField(schema.properties?.[head], rest);
}

export function capabilityFindings({ capabilities, table, entries }) {
  const findings = [];
  const fateOf = new Map(table.map((row) => [keyOf(row.method, row.v1), row.fate]));
  const byKey = new Map(entries.map((entry) => [keyOf(entry.method, entry.path), entry]));
  for (const capability of capabilities) {
    const v1Key = capability.route;
    const fate = fateOf.get(v1Key);
    if (fate === undefined) { findings.push(`${v1Key} is in v1-capabilities.json and not in the replacements table`); continue; }
    if (fate !== 'same' && !(fate === 'replaced' && capability.v2)) continue;
    const [method, v1Path] = v1Key.split(' ');
    const v2Path = fate === 'same' ? v1Path.replace('/v1/', '/v2/') : capability.v2.split(' ')[1];
    const twin = byKey.get(keyOf(method, v2Path));
    if (!twin) { findings.push(`${v1Key} is "${fate}" and has no /v2 entry ${v2Path}`); continue; }
    const variants = entries.filter((entry) => entry.method === twin.method && entry.path.startsWith(`${v2Path}.`) && VARIANT_SUFFIX.test(entry.path));
    const everyEntry = [twin, ...variants];
    // Every entry that runs the route, the mirror and each variant, takes every parameter the /v1 route takes.
    for (const entry of everyEntry) {
      for (const name of capability.query ?? []) {
        const asName = capability.queryAs?.[name] ?? name;
        if (!(asName in (entry.request.query?.properties ?? {}))) findings.push(`${v1Key} accepts the query parameter "${name}" and ${keyOf(entry.method, entry.path)} does not take "${asName}"`);
      }
      for (const name of capability.bodyFields ?? []) {
        if (!(name in (entry.request.body?.properties ?? {}))) findings.push(`${v1Key} accepts the body field "${name}" and ${keyOf(entry.method, entry.path)} does not`);
      }
    }
    // A field of the answer. `items.x` is a field of one item of a list; an item that is one of several shapes (anyOf) is searched in each.
    for (const name of capability.responseFields ?? []) {
      if (!everyEntry.some((entry) => hasResponseField(entry.response.schema, name.split('.')))) findings.push(`${v1Key} shows "${name}" in its answer and the /v2 answer has no field of that name`);
    }
    for (const wanted of capability.importKinds ?? []) {
      const kind = IMPORT_KINDS.find((item) => item.kind === wanted.kind);
      if (!kind) { findings.push(`${v1Key} is carried by the import kind "${wanted.kind}" and the unified import has no such kind`); continue; }
      for (const type of wanted.contentTypes ?? []) if (!(kind.contentTypes ?? [kind.contentType]).includes(type)) findings.push(`${v1Key} takes ${type} and the import kind "${wanted.kind}" does not`);
    }
    const served = new Set(everyEntry.map(contentTypeOf));
    for (const format of capability.formats ?? []) {
      if (!served.has(format.contentType)) findings.push(`${v1Key} answers ${format.contentType} (${format.selectedBy}) and no /v2 route does`);
    }
    for (const type of capability.requestContentTypes ?? []) {
      if (!everyEntry.some((entry) => (entry.requestContentTypes ?? []).includes(type))) findings.push(`${v1Key} takes a ${type} body and the /v2 entry does not name it in requestContentTypes`);
    }
    for (const header of capability.headers ?? []) {
      if (!everyEntry.some((entry) => (entry.requestHeaders ?? []).some((item) => item.name === header))) findings.push(`${v1Key} reads the header "${header}" and the /v2 entry does not name it in requestHeaders`);
    }
  }
  return findings;
}

export async function runCapabilitiesGate(options) {
  const built = inventory(options);
  const capabilities = JSON.parse(await readFile(CAPABILITIES_PATH, 'utf8')).routes;
  const table = JSON.parse(await readFile(TABLE_PATH, 'utf8')).routes;
  return { findings: capabilityFindings({ capabilities, table, entries: built.entries }), checked: capabilities.length };
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  const { findings, checked } = await runCapabilitiesGate();
  for (const finding of findings) console.error(`API_CAPABILITIES_GATE FAIL ${finding}`);
  if (findings.length > 0) { console.error(`API_CAPABILITIES_GATE FAIL ${findings.length} finding(s)`); process.exit(1); }
  console.log(`API_CAPABILITIES_GATE PASS routes=${checked}`);
}
