// SPDX-License-Identifier: Apache-2.0
//
// Keeps names that must never be published (customers, private products, personal handles) out of the public repository.
// The list itself is private: it is read from OPENPPWR_PRIVATE_NAMES or from `.work-private/private-names.txt` next to the
// main checkout, so linked worktrees find it too. This file holds no name.
//
//   node scripts/validation/private-names.mjs <directory> [text file ...]
//
// Exit 0: nothing found. Exit 1: a name was found. Exit 2: no list, so nothing was checked (never treated as a pass).

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

export function defaultListPath() {
  if (process.env.OPENPPWR_PRIVATE_NAMES) return resolve(process.env.OPENPPWR_PRIVATE_NAMES);
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return join(dirname(common), '.work-private', 'private-names.txt');
  } catch {
    return resolve('.work-private', 'private-names.txt');
  }
}

export function loadNames(path = defaultListPath()) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split(/\r?\n/u).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
}

// A name counts as a whole word: letters and digits around it make it a different word; `_`, `-`, `.`, `/` do not.
export function namePattern(names) {
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
}

// The entries of a ZIP, inflated, so that a name inside a shipped archive is found as well.
function zipTexts(bytes) {
  const texts = [];
  for (let at = 0; at + 30 <= bytes.length && bytes.readUInt32LE(at) === 0x04034b50;) {
    const method = bytes.readUInt16LE(at + 8);
    const size = bytes.readUInt32LE(at + 18);
    const nameLength = bytes.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + bytes.readUInt16LE(at + 28);
    const body = bytes.subarray(start, start + size);
    texts.push(bytes.subarray(at + 30, at + 30 + nameLength).toString('utf8'));
    try { texts.push((method === 8 ? inflateRawSync(body) : body).toString('utf8')); } catch { texts.push(body.toString('utf8')); }
    at = start + size;
  }
  return texts;
}

function walk(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '.git' || entry.name === 'node_modules') return [];
    const path = join(root, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

export function findNames(paths, names, root = process.cwd()) {
  const pattern = namePattern(names);
  const findings = [];
  for (const path of paths) {
    const label = relative(root, path).split('\\').join('/') || path;
    const bytes = readFileSync(path);
    const texts = [label, bytes.toString('utf8'), ...(/\.(zip|docx|xlsx)$/iu.test(path) ? zipTexts(bytes) : [])];
    if (texts.some((text) => pattern.test(text))) findings.push(label);
  }
  return findings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const names = loadNames();
  const [directory, ...extra] = process.argv.slice(2);
  if (!names.length || !directory || !statSync(directory).isDirectory()) {
    console.error(`PRIVATE_NAMES_NOT_CHECKED list=${defaultListPath()} names=${names.length}`);
    process.exit(2);
  }
  const root = resolve(directory);
  const findings = findNames([...walk(root), ...extra.map((file) => resolve(file))], names, root);
  if (findings.length) {
    for (const finding of findings) console.error(`PRIVATE_NAME_FOUND ${finding}`);
    process.exit(1);
  }
  console.log(`PRIVATE_NAMES_CLEAN names=${names.length}`);
}
