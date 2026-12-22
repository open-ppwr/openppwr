// Every source file of this package must be syntax-checked by the build, lint and typecheck scripts.
//
// The scripts used to name the files one by one, and that enumeration had already drifted: src/rule-service.mjs
// - which loads rule packages, resolves the rules in force and verifies package signatures - had never been
// checked by any of the three. Nothing reported it, because the failure of an enumeration is silent: the
// scripts still pass, they simply check less than they appear to. The same shape had cost a demo reset on a
// live deployment and had put a stale migration level into the release workflow, all on the same day.
//
// So the scripts no longer enumerate. They call scripts/validation/syntax-check.mjs, which reads the directory,
// and this test asserts the property that makes that trustworthy: each script delegates to that checker, the
// checker is pointed at src, and running it really does check every file that is there. The last part matters
// most - a checker aimed at the wrong directory, or one that silently finds nothing, would pass just as
// quietly as the enumeration did, which is why the checker itself fails on an empty directory.

import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const CHECKER = 'scripts/validation/syntax-check.mjs';
const manifest = JSON.parse(readFileSync(`${PACKAGE_DIR}package.json`, 'utf8'));

const sourceFiles = readdirSync(`${PACKAGE_DIR}src`).filter((name) => name.endsWith('.mjs')).sort();

test('the source directory is not empty, so the rest of this file is measuring something', () => {
  assert.ok(sourceFiles.length >= 10, `expected the package to hold source files, found ${sourceFiles.length}`);
});

for (const script of ['build', 'lint', 'typecheck']) {
  test(`${script} delegates to the directory-reading syntax checker and points it at src`, () => {
    const command = manifest.scripts[script];
    assert.ok(command, `the ${script} script is missing`);
    assert.ok(command.includes(CHECKER), `${script} must call ${CHECKER}, found: ${command}`);
    assert.match(command, /syntax-check\.mjs\s+src(\s|$)/u, `${script} must check src, found: ${command}`);
    // A named source file in the command means somebody started enumerating again.
    assert.equal(
      (command.match(/src\/[A-Za-z0-9._-]+\.mjs/gu) ?? []).length,
      0,
      `${script} names individual files again, which is the drift this test exists to stop: ${command}`,
    );
  });
}

test('the checker reports the same number of files the directory holds', () => {
  const output = execFileSync(process.execPath, [CHECKER, 'apps/api/src'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const reported = Number(/files=(\d+)/u.exec(output)?.[1]);
  assert.equal(reported, sourceFiles.length, `the checker reported ${reported} files, the directory holds ${sourceFiles.length}`);
});

test('NEGATIVE: the checker fails on a file that does not parse, and on a directory with nothing in it', () => {
  const base = mkdtempSync(join(tmpdir(), 'openppwr-syntax-'));
  const broken = join(base, 'broken');
  mkdirSync(broken);
  writeFileSync(join(broken, 'broken.mjs'), 'export const unterminated = (\n');
  const empty = join(base, 'empty');
  mkdirSync(empty);

  for (const [directory, reason] of [[broken, 'a file that does not parse'], [empty, 'a directory with no source in it']]) {
    assert.throws(
      () => execFileSync(process.execPath, [CHECKER, directory], { cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe' }),
      `the checker accepted ${reason}`,
    );
  }
});
