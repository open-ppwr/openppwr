#!/usr/bin/env node
// Syntax-check every source file in the given directories, by reading the directory rather than by naming
// the files in a script.
//
// `node --check` takes one file, so a package script that wants to check a whole directory either enumerates
// the files - which is what rotted - or shells out to a loop, which does not behave the same on every machine
// this repository is worked on. This does the globbing in Node, so one script works on Windows, in CI, and in
// the container.
//
// Two files were missed by the enumerated form and both are load-bearing: packages/dossier/src/signature.mjs
// signs frozen dossiers, and apps/api/src/rule-service.mjs loads rule packages and verifies their Ed25519
// signatures. Neither had ever been syntax-checked by any gate. A syntax error in either would have reached
// a build, and the gate would have been green on the way there.

import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const directories = process.argv.slice(2);
if (directories.length === 0) {
  console.error('SYNTAX_CHECK_FAIL findings=1\nno directory was given; the check would have measured nothing');
  process.exit(1);
}

const failures = [];
let checked = 0;

for (const directory of directories) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    failures.push(`${directory} could not be read: ${error.code ?? error.message}`);
    continue;
  }
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.mjs')).map((entry) => entry.name);
  if (files.length === 0) {
    failures.push(`${directory} holds no .mjs file; a check that finds nothing passes for the wrong reason`);
    continue;
  }
  for (const file of files.sort()) {
    const path = join(directory, file);
    const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' });
    checked += 1;
    if (result.status !== 0) failures.push(`${path}\n${(result.stderr ?? '').trim()}`);
  }
}

if (failures.length > 0) {
  console.error(`SYNTAX_CHECK_FAIL findings=${failures.length}\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`SYNTAX_CHECK_PASS files=${checked} directories=${directories.length}`);
