#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Moves the `/v1` routes that `/v2` now serves from `deferred` to `same`, and the refusal-only PUT and DELETE routes of a
// register whose GET and POST are served to `removed`, in `docs/api/v1-to-v2.json`. It changes nothing else: a route already
// `same`, `replaced`, `removed` or `pending-s1` keeps its entry, so a decision recorded by hand is never overwritten.
//
//   node scripts/validation/api-replacements-sync.mjs [--check]
//
// Run `npm run contract:generate` first: the table is compared with `docs/api/openapi-v2.json`.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { servedRoutes } from './api-replacements-doc.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REMOVED_REASON = 'Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces.';

export function synchronise(table, served) {
  const changes = [];
  const routes = table.routes.map((entry) => {
    if (entry.fate !== 'deferred') return entry;
    const v2 = entry.v1.replace('/v1/', '/v2/');
    if (served.has(`${entry.method} ${v2}`)) { changes.push(`${entry.method} ${entry.v1} -> same`); return { method: entry.method, v1: entry.v1, fate: 'same', v2 }; }
    if ((entry.method === 'PUT' || entry.method === 'DELETE') && served.has(`GET ${v2}`) && served.has(`POST ${v2}`)) {
      changes.push(`${entry.method} ${entry.v1} -> removed`);
      return { method: entry.method, v1: entry.v1, fate: 'removed', reason: REMOVED_REASON };
    }
    return entry;
  });
  return { table: { ...table, routes }, changes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = resolve(ROOT, 'docs/api/v1-to-v2.json');
  const table = JSON.parse(readFileSync(path, 'utf8'));
  const openapi = JSON.parse(readFileSync(resolve(ROOT, 'docs/api/openapi-v2.json'), 'utf8'));
  const { table: next, changes } = synchronise(table, servedRoutes(openapi));
  if (process.argv.includes('--check')) {
    if (changes.length) { for (const change of changes) console.error(`API_REPLACEMENTS_SYNC OUT OF DATE ${change}`); process.exit(1); }
    console.log('API_REPLACEMENTS_SYNC PASS');
  } else {
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
    for (const change of changes) console.log(change);
    console.log(`API_REPLACEMENTS_SYNC changed=${changes.length}`);
  }
}
