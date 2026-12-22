#!/usr/bin/env node
// Runs the test files under scripts/, found by reading the tree rather than by naming them.
//
// Why this replaced a hand-written list
//
//   `release:image:validate` named nine test files. The tree held fifteen. The six it did not name were run by
//   nothing at all, and nobody would have found out, because a test that no runner invokes reports no failure.
//   Among them were the demonstration reset, the installer seeding, the internal TLS sidecars, the release
//   manifest, and the two gates written on 2026-12-21 — one of which carries seventy-five tests and had never
//   been executed by any script.
//
//   The reachability gate did not catch it either: its population is the npm workspaces, and scripts/ is not a
//   workspace, so it reported every test file reachable while six here were orphaned. A gate measuring the
//   wrong population is the failure this repository keeps meeting; both halves are fixed in this change.
//
// The split follows the same convention as the workspaces: a file named `*.integration.test.mjs` needs a
// database and is left to the integration run, everything else runs here. The convention is load-bearing, so
// a new DB-backed test is included by naming it, not by editing a list.

import { readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, relative, resolve } from 'node:path';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPTS = join(ROOT, 'scripts');

export function findTestFiles(directory, walk = { readdirSync, statSync }) {
  const found = [];
  for (const entry of walk.readdirSync(directory).sort()) {
    if (entry === 'node_modules') continue;
    const path = join(directory, entry);
    if (walk.statSync(path).isDirectory()) {
      found.push(...findTestFiles(path, walk));
      continue;
    }
    if (entry.endsWith('.test.mjs')) found.push(path);
  }
  return found;
}

export const isIntegration = (path) => path.endsWith('.integration.test.mjs');

function main() {
  const all = findTestFiles(SCRIPTS);
  const unit = all.filter((path) => !isIntegration(path));

  // An empty result is a failure, not a quiet success: that is precisely how the hand-written list hid six
  // files, and how a mistyped directory would hide all of them.
  if (unit.length === 0) {
    process.stdout.write(`SCRIPT_TESTS_FAIL no test files found under ${relative(ROOT, SCRIPTS)}\n`);
    process.exit(1);
  }

  const result = spawnSync(process.execPath, ['--test', ...unit], { stdio: 'inherit', cwd: ROOT });
  if (result.status !== 0) {
    process.stdout.write(`SCRIPT_TESTS_FAIL files=${unit.length} skipped_integration=${all.length - unit.length}\n`);
    process.exit(result.status ?? 1);
  }
  process.stdout.write(`SCRIPT_TESTS_PASS files=${unit.length} skipped_integration=${all.length - unit.length}\n`);
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) main();
