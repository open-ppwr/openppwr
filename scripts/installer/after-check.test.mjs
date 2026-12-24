// SPDX-License-Identifier: Apache-2.0
//
// The check after the migrations (SPEC_2.0.0 section 7.2): `upgrade` runs it once the migrations are done; a difference, a check that could not finish and a
// container that says nothing all end the upgrade as FAILED with the way back. The function is run in /bin/sh against a stub `compose`; the negative controls
// run the same measurement against mutated copies of the function and of `upgrade`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('./openppwr-installer', import.meta.url)), 'utf8');
const posix = (path) => path.replace(/\\/gu, '/');
const take = (name) => {
  const start = source.indexOf(`\n${name}(){`);
  assert.notEqual(start, -1, `${name} exists`);
  const rest = source.slice(start + 1);
  return rest.slice(0, rest.search(/\n\}\n/u) + 2);
};
const body = take('run_after_upgrade_check');
const upgradeBody = take('upgrade');

function run(functionText, { stdout, exit }) {
  const dir = mkdtempSync(join(tmpdir(), 'after-'));
  try {
    writeFileSync(join(dir, 'env'), 'OPENPPWR_COMPOSE_PROJECT=mine\n');
    const script = `ENV_FILE=${posix(join(dir, 'env'))}; STATE_DIR=${posix(dir)}
compose() { printf '%s\\n' '${stdout}'; return ${exit}; }
${functionText}
run_after_upgrade_check some-image; echo "RC=$?"`;
    const result = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
    return { out: result.stdout, err: result.stderr };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('clear: exit 0 with a clear report passes', () => {
  const r = run(body, { stdout: '{"status":"clear"}', exit: 0 });
  assert.match(r.out, /UPGRADE_AFTER_CHECK_PASS/u); assert.match(r.out, /RC=0/u);
});

test('a difference (exit 2, status failed) fails the upgrade and names the way back', () => {
  const r = run(body, { stdout: '{"status":"failed"}', exit: 2 });
  assert.match(r.out, /RC=2/u);
  assert.match(r.err, /UPGRADE_AFTER_CHECK_FAILED/u); assert.match(r.err, /openppwr-installer rollback/u);
});

test('a container that exits 0 without a clear report, and a check that could not finish, are not a pass', () => {
  assert.match(run(body, { stdout: 'nothing useful', exit: 0 }).out, /RC=3/u);
  assert.match(run(body, { stdout: '{"status":"incomplete"}', exit: 3 }).out, /RC=3/u);
});

test('negative controls: a check that ignores the exit code, or a call that ignores the result, would let a difference through', () => {
  const ignoring = body.replace('return "$after_code"', 'return 0');
  assert.notEqual(ignoring, body);
  assert.match(run(ignoring, { stdout: '{"status":"failed"}', exit: 2 }).out, /RC=0/u, 'the control is able to fail the real test');
  const call = 'run_after_upgrade_check "$image" || fail';
  assert.ok(upgradeBody.includes(call), 'upgrade stops when the check fails');
  assert.ok(!upgradeBody.replace(call, 'run_after_upgrade_check "$image" || true; fail').includes(`${call}`));
});

test('upgrade runs it after the last compose up (the migrations) and before the verification and the UPGRADE_PASS line', () => {
  const at = (needle) => upgradeBody.lastIndexOf(needle);
  assert.ok(at('run_after_upgrade_check') > at('compose run --rm --no-deps -T migrate'));
  assert.ok(at('run_after_upgrade_check') < at('compose up -d api $(with_assessor) $(with_verifier) web worker'), 'api and web start only after the check');
  assert.ok(!/compose up -d [^\n]*\bapi\b/u.test(upgradeBody.slice(0, upgradeBody.indexOf('run_after_upgrade_check "$image"'))), 'nothing that serves traffic is started before the check');
  assert.ok(at('run_after_upgrade_check') < at('  verify'));
  assert.ok(at('run_after_upgrade_check') < at("printf 'UPGRADE_PASS"));
});
