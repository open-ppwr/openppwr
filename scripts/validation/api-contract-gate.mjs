#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` contract gate.
//
//   node scripts/validation/api-contract-gate.mjs
//
// It fails when:
//   - a route under `/v2/` exists in the application and has no `ROUTE_CONTRACT` entry;
//   - a contract entry has no route in the application;
//   - an entry names a permission the registry does not hold, or one the handler provably does not check;
//   - `docs/api/openapi-v2.json` differs from the document generated from the code (a hand edit, or a contract changed
//     without regenerating);
//
// The contract of `/v2` may still change while it is a draft (`CONTRACT_VERSION` in `api-inventory.mjs`). When `/v2` is
// declared stable, this gate also compares the generated document with the one of the previous release and refuses
// removals and type changes; that comparison is not present yet, and the gate does not claim it.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PERMISSION_CATALOGUE } from '../../apps/api/src/permissions.mjs';
import { OPENAPI_PATH, inventory, readIfPresent } from './api-inventory.mjs';

const v2Path = (path) => path.startsWith('/v2/');
const keyOf = (method, path) => `${String(method).toUpperCase()} ${path}`;

// Route and entry comparison. `routes` is what `collectRoutes` read; `entries` is what the contracts declare.
const CONDITIONAL_PERMISSION = new Set(['POST /v2/identities/:id/rotate-credential']);

export function contractFindings({ routes, entries, catalogue = PERMISSION_CATALOGUE }) {
  const findings = [];
  const served = routes.filter((route) => v2Path(route.path));
  const declared = new Map(entries.map((entry) => [keyOf(entry.method, entry.path), entry]));
  const servedKeys = new Set(served.map((route) => keyOf(route.method, route.path)));
  for (const route of served) {
    const key = keyOf(route.method, route.path);
    const entry = declared.get(key);
    if (!entry) { findings.push(`${key} is served and has no ROUTE_CONTRACT entry`); continue; }
    const read = route;
    const stated = [...new Set([entry.permission, ...(entry.alternativePermissions ?? [])].filter((name) => name !== null))].sort();
    // Rotating a credential: one's own is always allowed, another's needs credential:rotate. The handler names the permission only on the second
    // branch, so the contract says access "identity" and the route checks the rule itself; the exemption holds only for an entry that says so.
    const conditional = CONDITIONAL_PERMISSION.has(key);
    if (conditional && !(entry.permission === null && entry.access === 'identity')) findings.push(`${key} checks its permission conditionally and must declare access "identity" and no permission`);
    if (read && read.permissions.length > 0 && !read.dynamic && !conditional && JSON.stringify(read.permissions) !== JSON.stringify(stated)) {
      findings.push(`${key} declares permission ${stated.join(', ') || '(none)'} and its handler checks ${read.permissions.join(', ')}`);
    }
  }
  for (const [key, entry] of declared) {
    if (!servedKeys.has(key)) findings.push(`${key} has a ROUTE_CONTRACT entry and no route in the application`);
    if (entry.permission !== null && !(entry.permission in catalogue)) findings.push(`${key} names permission ${entry.permission}, which the permission registry does not hold`);
  }
  return findings;
}

// A generated file and the committed one must be byte-identical. The first differing line is named so the failure says where.
export function fileFindings({ expected, actual, path, command = 'npm run contract:generate' }) {
  if (actual === null) return [`${path} does not exist; run ${command}`];
  if (actual === expected) return [];
  const left = expected.split('\n');
  const right = actual.split('\n');
  let line = 0;
  while (line < left.length && line < right.length && left[line] === right[line]) line += 1;
  return [`${path} differs from the generated document at line ${line + 1} (generated: ${JSON.stringify(left[line] ?? '<end>')}; committed: ${JSON.stringify(right[line] ?? '<end>')}); run ${command} and commit the result, and never edit it by hand`];
}

export async function runGate(options) {
  const built = inventory(options);
  const findings = [
    ...contractFindings({ routes: built.routes, entries: built.entries }),
    ...fileFindings({ expected: built.openapi, actual: await readIfPresent(OPENAPI_PATH), path: OPENAPI_PATH }),
  ];
  return { findings, routes: built.routes.filter((route) => v2Path(route.path)).length, entries: built.entries.length };
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  const { findings, routes, entries } = await runGate();
  for (const finding of findings) console.error(`API_CONTRACT_GATE FAIL ${finding}`);
  if (findings.length > 0) {
    console.error(`API_CONTRACT_GATE FAIL ${findings.length} finding(s)`);
    process.exit(1);
  }
  console.log(`API_CONTRACT_GATE PASS v2Routes=${routes} contractEntries=${entries}`);
}
