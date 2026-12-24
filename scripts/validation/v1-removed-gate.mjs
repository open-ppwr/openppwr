#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// The gate of the removed `/v1`: the code of the API, the web server and the worker names no `/v1` path outside the 410 program.
//
//   node scripts/validation/v1-removed-gate.mjs
//
// A line that is code (not a comment) and holds `/v1` fails, except in the files that are the 410 program and its table of replacements
// (`apps/api/src/v1-removed.mjs`, the generated `v1-removed-table.mjs`), the text of the 410 message (`error-messages.mjs`), and the one line
// of `app.mjs` that mounts the program. The prose of the interface documentation (`apps/web/src/docs-content*.js`, `site-sections.js`) explains the move from `/v1`
// to `/v2` and is not code. Every path of `docs/api/routes-v1.json` answering 410 is proved by `apps/api/test/v1-removed.test.mjs`.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCANNED = ['apps/api/src', 'apps/web/src', 'apps/web/server.mjs', 'apps/web/public', 'apps/worker/src', 'apps/worker/server.mjs'];
const EXEMPT_FILES = new Set([
  'apps/api/src/v1-removed.mjs', 'apps/api/src/v1-removed-table.mjs', 'apps/api/src/error-messages.mjs',
]);
const EXEMPT_PATTERN = /^apps\/web\/src\/(?:docs-content[^/]*|site-sections)\.js$/u;
const EXTENSIONS = /\.(mjs|js|cjs|html|css)$/u;

function* walk(path) {
  let stat;
  try { stat = statSync(path); } catch { return; }
  if (stat.isFile()) { yield path; return; }
  for (const name of readdirSync(path)) {
    if (name === 'node_modules') continue;
    yield* walk(join(path, name));
  }
}

const isComment = (line) => /^\s*(\/\/|\*|\/\*)/u.test(line);

export function findings({ read = (file) => readFileSync(file, 'utf8'), files = SCANNED.flatMap((entry) => [...walk(resolve(ROOT, entry))]) } = {}) {
  const found = [];
  for (const file of files) {
    const name = relative(ROOT, file).replaceAll('\\', '/');
    if (!EXTENSIONS.test(name) || EXEMPT_FILES.has(name) || EXEMPT_PATTERN.test(name)) continue;
    read(file).split('\n').forEach((line, index) => {
      if (!/\/v1(?![A-Za-z0-9])/u.test(line) || isComment(line)) return;
      if (name === 'apps/api/src/app.mjs' && (line.includes('v1Removed()') || line.includes('./v1-removed.mjs'))) return;
      found.push(`${name}:${index + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  return found;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = findings();
  for (const finding of result) console.error(`V1_REMOVED_GATE FAIL ${finding}`);
  if (result.length) process.exit(1);
  console.log('V1_REMOVED_GATE PASS');
}
