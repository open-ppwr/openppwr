#!/usr/bin/env node
// Run the unit tests of one package: every test file that does not need a database.
//
// Why this is a script and not a shell one-liner. npm has no script-shell configured here, so on Windows the
// scripts run through cmd.exe and on Linux through sh. A command substitution such as
// `node --test $(ls test/*.test.mjs | grep -v '\.integration\.')` therefore means two different things on the
// two machines this repository is built on: it selects the unit tests in CI and it passes a literal `$(ls` to
// node on the developer's machine. Measured on 2026-12-21: the substitution produced `wc: unknown option -- )`
// under cmd.exe, and the enumerated script it replaced had been hiding the problem by naming files by hand.
//
// That enumeration was also the only thing keeping unit and integration tests apart. The split was never
// enforced by anything: it lived in a list somebody maintained. Two database-backed tests had already drifted
// to the unit side of it - apps/api/test/bootstrap-rule.test.mjs and demo-accounts.test.mjs - and were renamed
// when this script exposed them by trying to run them without a database.
//
// The convention is now load-bearing and checked: a test that needs a database is named *.integration.test.mjs
// and runs through scripts/testing/run-integration-tests.mjs, which provisions one. Everything else runs here.

import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const directory = process.argv[2] ?? 'test';

let entries;
try {
  entries = await readdir(directory, { withFileTypes: true });
} catch (error) {
  console.error(`UNIT_TESTS_FAIL the directory ${directory} could not be read: ${error.code ?? error.message}`);
  process.exit(1);
}

const files = entries
  .filter((entry) => entry.isFile() && entry.name.endsWith('.test.mjs') && !entry.name.includes('.integration.'))
  .map((entry) => join(directory, entry.name))
  .sort();

if (files.length === 0) {
  // A run with nothing to run must not pass. That failure mode - a green gate that measured nothing - has cost
  // this project more than any red one.
  console.error(`UNIT_TESTS_FAIL no unit test was found in ${directory}; the run would have measured nothing`);
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
