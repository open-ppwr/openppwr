#!/usr/bin/env node
// Every test file must be reachable from a package script, or it is decoration.
//
// Why this gate exists. Four hand-maintained enumerations in this repository drifted on 2026-12-21: the
// tables a demo reset deletes (which broke the reset on a live deployment), the source files a lint script
// checks (rule-service.mjs, which loads and verifies signed rule packages, had never been checked), the
// version and migration level in the release workflow (044 against a tree holding 047), and this one. Each
// was correct when written. Each stopped being correct because something changed elsewhere and nothing
// compared the two.
//
// The file that made this gate worth writing is apps/api/test/error-messages-k1.test.mjs. It asserts that no
// user-facing message claims conformity with Regulation (EU) 2025/40 - a property this product relies on, and
// one that a documented decision to ship the German error text without regulatory review was weighed against.
// The file was never named in any script, so the property it guards was asserted only when somebody ran it by
// hand. A risk accepted on the strength of a test that no gate runs is not a measured property; it is a hope
// with a file name.
//
// packages/dossier/test/signature.test.mjs is the same shape: fifteen tests on artefact signing, committed
// and never wired in.
//
// Scripts reach files three ways and all three count: a bare `node --test` discovers everything, a glob
// such as `test/*.test.mjs` expands, and a literal file name matches itself. Integration tests are reached
// by their own runner and are matched the same way.

import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const findings = [];

const workspaces = [];
for (const group of ['packages', 'apps']) {
  for (const name of await readdir(new URL(`../../${group}`, import.meta.url))) workspaces.push(`${group}/${name}`);
}

let checked = 0;
let reachable = 0;

for (const workspace of workspaces) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(`${ROOT}${workspace}/package.json`, 'utf8'));
  } catch {
    continue;
  }

  let files;
  try {
    files = (await readdir(`${ROOT}${workspace}/test`)).filter((name) => name.endsWith('.test.mjs'));
  } catch {
    continue;
  }
  if (files.length === 0) continue;

  const scripts = Object.entries(manifest.scripts ?? {}).filter(([name]) => name.startsWith('test'));
  const commands = scripts.map(([, command]) => command).join(' \u0000 ');

  // A bare `node --test`, with no path after it, discovers every test under the package.
  const discoversAll = /node\s+--test(\s|$)(?![^\u0000]*test\/)/u.test(commands);
  // The two runners read the test directory themselves and split on the naming convention, so a file is
  // reached by whichever runner matches its name. They are checked by name here rather than by what they do,
  // which is exactly the kind of hand-maintained link this gate exists to catch - so the test beside this
  // gate asserts that both runners exist and that each one really runs the files its half of the split covers.
  const unitRunner = /run-unit-tests\.mjs/u.test(commands);
  const integrationRunner = /run-integration-tests\.mjs/u.test(commands);

  for (const file of files) {
    checked += 1;
    if (discoversAll) {
      reachable += 1;
      continue;
    }
    const named = commands.includes(`test/${file}`);
    const integration = file.includes('.integration.');
    const globbed = integration
      ? commands.includes('test/*.integration.test.mjs')
      : /test\/\*\.test\.mjs/u.test(commands);
    const byRunner = integration ? integrationRunner : unitRunner;
    if (named || globbed || byRunner) {
      reachable += 1;
      continue;
    }
    findings.push(`${workspace}/test/${file} is not reachable from any test script of ${manifest.name ?? workspace}`);
  }
}

if (checked === 0) {
  // A gate that finds nothing to measure passes vacuously, which is the failure mode this repository keeps
  // meeting. Say so instead.
  console.error('TEST_REACHABILITY_FAIL findings=1\nno test file was found at all; the gate measured nothing');
  process.exitCode = 1;
} else if (findings.length > 0) {
  console.error(`TEST_REACHABILITY_FAIL findings=${findings.length}\n${findings.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(`TEST_REACHABILITY_PASS files=${checked} reachable=${reachable} workspaces=${workspaces.length}`);
}
