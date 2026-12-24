// SPDX-License-Identifier: Apache-2.0
//
// Gate: the web interface calls version 2 of the API and names no other version.
//
// Version 1 leaves the API in 2.0.0. A file of `apps/web` that still holds a path under the retired prefix is a call that
// will answer 410, or a document that tells a reader to make one. The gate reads every text file of the web application
// (sources, server, scripts, tests, the shell, the style sheet) and reports each line that holds the retired prefix as a
// path (`/v1/…`) or as a quoted bare prefix (`'/v1'`).
//
//   node scripts/validation/web-v2-gate.mjs        exit 1 and one line per finding: file, line, the text of the line
//
// The negative control is `web-v2-gate.test.mjs`: it writes a tree with one retired call into a temporary directory and
// expects exactly that finding, and expects none for the same tree without it.

import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const WEB_ROOT = resolve('apps/web');
// Directories that hold generated or foreign files, not the application.
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'downloads', 'test-results', 'playwright-report']);
const TEXT_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.json', '.html', '.css', '.md', '.txt', '.svg']);

// The retired prefix: a path under it, or the bare prefix written as a string.
const RETIRED = new RegExp(String.raw`\/v1\/|['"` + '`' + String.raw`]\/v1['"` + '`' + String.raw`]`, 'u');

export async function collectFiles(root = WEB_ROOT) {
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) await walk(join(directory, entry.name));
      } else if (entry.isFile() && TEXT_EXTENSIONS.has(extname(entry.name))) files.push(join(directory, entry.name));
    }
  }
  await walk(root);
  return files.sort();
}

// Pure: the findings of one file's text.
export function retiredReferences(text) {
  const found = [];
  text.split(/\r?\n/u).forEach((line, index) => {
    if (RETIRED.test(line)) found.push({ line: index + 1, text: line.trim().slice(0, 160) });
  });
  return found;
}

export async function findings(root = WEB_ROOT) {
  const out = [];
  const files = await collectFiles(root);
  for (const file of files) {
    for (const item of retiredReferences(await readFile(file, 'utf8'))) out.push({ file: relative(root, file).replaceAll('\\', '/'), ...item });
  }
  return { checked: files.length, findings: out };
}

async function main() {
  const { checked, findings: found } = await findings();
  if (checked === 0) { console.error('WEB_V2_GATE_FAIL no file was read: the gate measured nothing'); process.exit(1); }
  for (const item of found) console.error(`WEB_V2_GATE_FAIL apps/web/${item.file}:${item.line}: ${item.text}`);
  if (found.length > 0) { console.error(`WEB_V2_GATE_FAIL ${found.length} line(s) in ${checked} files name the retired API version`); process.exit(1); }
  console.log(`WEB_V2_GATE_PASS ${checked} files, no path under the retired API version`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
