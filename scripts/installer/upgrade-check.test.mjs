// SPDX-License-Identifier: Apache-2.0
//
// The installer side of the check before the upgrade to 2.0.0 (the check itself is packages/database/src/upgrade-check.mjs and is
// measured on a database in packages/database/test/upgrade-check.integration.test.mjs).
//
// Three properties, each measured by running the installer's own functions in /bin/sh against a stub `docker`:
//
//   1. `upgrade` runs the check before it does anything else, and a blocker (or a check that could not finish, or a container that
//      says nothing) ends it with nothing taken and nothing changed: no backup, no environment file edit, no previous-generation
//      state, no compose refresh.
//   2. There is no way past a blocker: the command takes the image and nothing else, and no function on the path reads an option, an
//      environment switch or a second argument. This is read from the source, and the reading is itself shown to be able to fail.
//   3. `upgrade-check` is a read: it asks the container for the report, writes only the report, and calls nothing that stops,
//      starts, dumps or recreates anything.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// OPENPPWR_INSTALLER_UNDER_TEST lets a mutated copy of the installer be measured by this same file (a test that cannot fail proves nothing).
const installerPath = process.env.OPENPPWR_INSTALLER_UNDER_TEST || fileURLToPath(new URL('./openppwr-installer', import.meta.url));
const repositoryRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const source = readFileSync(installerPath, 'utf8');
const posix = (path) => path.replace(/\\/gu, '/');
const NEW_IMAGE = 'openppwr:2.0.0-test';

function functionBody(text, name) {
  const start = text.indexOf(`\n${name}(){`);
  assert.notEqual(start, -1, `function ${name} not found`);
  const rest = text.slice(start + 1);
  const end = rest.search(/\n\}\n/u);
  assert.notEqual(end, -1, `end of function ${name} not found`);
  return rest.slice(0, end + 2);
}

// What a bypass would have to look like: an option parsed, a second argument read, a switch read from the environment.
function bypassFindings(text) {
  const findings = [];
  for (const name of ['upgrade', 'upgrade_check', 'run_upgrade_check']) {
    const body = functionBody(text, name).split('\n').filter((line) => !/^\s*#/u.test(line)).join('\n');
    if (/\$\{?[2-9]\b|\bshift\b|\bgetopts\b|case\s+"?\$\{?1\b/u.test(body)) findings.push(`${name} reads more than the image argument`);
    if (/--(force|skip|ignore|yes|no-check|allow|override)/iu.test(body)) findings.push(`${name} names a bypass option`);
    if (/OPENPPWR_(SKIP|FORCE|IGNORE|NO_CHECK|ALLOW|OVERRIDE)\w*/u.test(body)) findings.push(`${name} reads a bypass variable`);
  }
  const dispatch = text.slice(text.indexOf('case "$command" in'));
  if (!/upgrade-check\) upgrade_check "\$@";;/u.test(dispatch)) findings.push('upgrade-check is not dispatched');
  return findings;
}

let sandbox;
const runs = [];

// Runs `upgrade IMAGE` or `upgrade-check IMAGE` as the installer would, with its functions loaded from the real file and `docker`
// replaced by a stub that records every call and answers the check the way the scenario says.
function run({ command = 'upgrade', mode, image = NEW_IMAGE }) {
  const root = mkdtempSync(join(sandbox, 'root-'));
  for (const directory of ['secrets', 'state', 'backups']) mkdirSync(join(root, directory));
  const envText = 'OPENPPWR_COMPOSE_PROJECT=ucheck\nOPENPPWR_IMAGE=openppwr:1.4.0-old\nOPENPPWR_DB_PASSWORD=do-not-print-this\n';
  writeFileSync(join(root, 'secrets', 'openppwr.env'), envText);
  writeFileSync(join(root, 'docker-compose.yml'), 'name: old\n');
  const binary = join(root, 'bin');
  mkdirSync(binary);
  const log = join(root, 'calls.log');
  writeFileSync(join(binary, 'docker'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> "${posix(log)}"`,
    'case "$1" in',
    `  info) echo "${posix(root)}";;`,
    '  compose)',
    '    case "$*" in',
    `      *" run "*) printf 'IMAGE_SEEN=%s\\n' "$OPENPPWR_IMAGE" >> "${posix(log)}"`,
    '        case "$STUB_MODE" in',
    `          blocked) printf '%s\\n' '{"schema":"openppwr-upgrade-check-1","status":"blocked","blockers":[{"code":"B2"}]}'; echo 'B2 audit chain is broken' >&2; exit 2;;`,
    `          older) printf '%s\\n' '{"schema":"openppwr-upgrade-check-1","status":"blocked","blockers":[{"code":"B1","data":{"reason":"older"}}]}'; echo 'B1 older than 1.4.0' >&2; exit 2;;`,
    `          clear) printf '%s\\n' '{"schema":"openppwr-upgrade-check-1","status":"clear","blockers":[]}'; exit 0;;`,
    '          silent) exit 0;;',
    `          liar) printf '%s\\n' '{"schema":"openppwr-upgrade-check-1","status":"blocked","blockers":[{"code":"B3"}]}'; exit 0;;`,
    '          incomplete) echo "B5 not evaluated" >&2; exit 3;;',
    '          crash) echo "docker: image not found" >&2; exit 125;;',
    '        esac;;',
    '    esac;;',
    'esac',
    'exit 0',
  ].join('\n'));
  chmodSync(join(binary, 'docker'), 0o755);
  const script = [
    `OPENPPWR_INSTALLER_LIB=1 OPENPPWR_INSTALL_ROOT="${posix(root)}" . "${posix(installerPath)}"`,
    `SOURCE_ROOT="${posix(repositoryRoot)}"`,
    'need_root(){ :; }',
    // What must never happen before the check has passed. Each one records itself and stops the run, so the order is observable.
    `backup(){ echo BACKUP_CALLED >> "${posix(log)}"; exit 77; }`,
    command === 'upgrade' ? `upgrade ${image}` : `upgrade_check ${image}`,
  ].join('\n');
  const result = spawnSync('sh', ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, STUB_MODE: mode, PATH: `${binary}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}` },
  });
  const calls = readFileSync(log, 'utf8');
  const state = readdirSync(join(root, 'state')).sort();
  const envAfter = readFileSync(join(root, 'secrets', 'openppwr.env'), 'utf8');
  runs.push(root);
  return { ...result, calls, state, envUnchanged: envAfter === envText, backups: readdirSync(join(root, 'backups')), report: state.includes('upgrade-check.json') ? readFileSync(join(root, 'state', 'upgrade-check.json'), 'utf8') : null, root, composeUnchanged: readFileSync(join(root, 'docker-compose.yml'), 'utf8') === 'name: old\n' };
}

before(() => { sandbox = mkdtempSync(join(tmpdir(), 'openppwr-upgrade-check-')); });
after(() => { rmSync(sandbox, { recursive: true, force: true }); });

test('the stub shell is usable here (control for every test below)', () => {
  assert.equal(execFileSync('sh', ['-c', 'echo ok'], { encoding: 'utf8' }).trim(), 'ok');
});

test('a blocker ends `upgrade` before the backup, the environment file, the previous-generation state and the compose file are touched', () => {
  const result = run({ mode: 'blocked' });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /UPGRADE_CHECK_BLOCKED/u);
  assert.match(result.stderr, /the upgrade was refused by the check that precedes it/u);
  assert.match(result.stderr, /no backup was taken and nothing was changed/u);
  assert.doesNotMatch(result.calls, /BACKUP_CALLED/u, 'the backup was not reached');
  assert.equal(result.envUnchanged, true);
  assert.equal(result.composeUnchanged, true);
  assert.deepEqual(result.state, ['upgrade-check.json'], 'the report is the only thing written to the state directory');
  assert.deepEqual(result.backups, []);
  assert.ok(!/do-not-print-this/u.test(result.stdout + result.stderr), 'no secret of the environment file reaches the output');
  assert.match(result.report, /"status":"blocked"/u);
});

test('control: a clear check lets `upgrade` go on to the backup, and the check saw the NEW image, not the installed one', () => {
  const result = run({ mode: 'clear' });
  assert.equal(result.status, 77, `the stubbed backup stops the run there; ${result.stderr}`);
  assert.match(result.calls, /BACKUP_CALLED/u);
  assert.match(result.calls, new RegExp(`IMAGE_SEEN=${NEW_IMAGE}`, 'u'));
  assert.doesNotMatch(result.calls, /IMAGE_SEEN=openppwr:1\.4\.0-old/u);
  assert.match(result.stdout, /UPGRADE_CHECK_PASS/u);
  assert.ok(result.calls.indexOf('upgrade-check.mjs') < result.calls.indexOf('BACKUP_CALLED'), 'the check came first');
});

test('a check that could not finish, a container that says nothing, and a container whose exit code contradicts its report are all refusals', () => {
  for (const mode of ['incomplete', 'crash', 'silent', 'liar']) {
    const result = run({ mode });
    assert.equal(result.status, 3, `${mode}: ${result.stderr}`);
    assert.match(result.stderr, /UPGRADE_CHECK_FAILED/u, mode);
    assert.doesNotMatch(result.calls, /BACKUP_CALLED/u, mode);
    assert.equal(result.envUnchanged, true, mode);
    assert.deepEqual(result.state, [], `${mode}: no report is kept when the check did not answer`);
  }
});

test('an installation older than 1.4.0 is told to upgrade to 1.4.0 first', () => {
  const result = run({ mode: 'older' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /older than 1\.4\.0; upgrade to 1\.4\.0 first/u);
  assert.doesNotMatch(result.calls, /BACKUP_CALLED/u);
});

test('the check asks the container for a report and calls nothing that changes anything', () => {
  const result = run({ command: 'upgrade-check', mode: 'clear' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.state, ['upgrade-check.json']);
  assert.equal(result.envUnchanged, true);
  const calls = result.calls.split('\n').filter((line) => /^(compose|info|volume|exec)/u.test(line));
  assert.equal(calls.length, 2, `exactly the disk question and the check: ${calls.join(' | ')}`);
  assert.match(calls[0], /^info /u);
  assert.match(calls[1], /^compose .* run --rm --no-deps -T -e OPENPPWR_CHECK_FREE_BYTES=\d+ -v ucheck-evidence:\/var\/lib\/openppwr:ro migrate packages\/database\/src\/upgrade-check\.mjs$/u);
  assert.doesNotMatch(result.calls, / (up|stop|start|restart|down|exec|cp|pull|build)( |$)|pg_dump|pg_restore|volume (rm|create|prune)/mu, 'no verb that changes a container or a volume');
  const blocked = run({ command: 'upgrade-check', mode: 'blocked' });
  assert.equal(blocked.status, 2, 'the command exits with the code of the check');
});

test('there is no way past a blocker: the commands read the image and nothing else', () => {
  assert.deepEqual(bypassFindings(source), []);
  // The reading can fail: the same text with an option added to `upgrade` is caught, and so is one that reads a switch.
  const withOption = source.replace('upgrade(){\n  need_root; image=${1:-}; validate_image "$image"', 'upgrade(){\n  need_root; image=${1:-}; validate_image "$image"\n  case "${2:-}" in --force) return 0;; esac');
  assert.notEqual(withOption, source, 'control: the mutation applied');
  assert.ok(bypassFindings(withOption).length > 0);
  const withSwitch = source.replace('check_rc=0; run_upgrade_check', 'check_rc=0; [ "${OPENPPWR_SKIP_UPGRADE_CHECK:-}" = 1 ] || run_upgrade_check');
  assert.notEqual(withSwitch, source);
  assert.ok(bypassFindings(withSwitch).some((finding) => /bypass variable/u.test(finding)));
});

test('in `upgrade` the check is the first thing that can change or take anything', () => {
  const body = functionBody(source, 'upgrade');
  const check = body.indexOf('run_upgrade_check "$image"');
  assert.ok(check > 0);
  for (const later of ['backup "$upgrade_backup"', 'cp "$ENV_FILE"', '>> "$ENV_FILE"', 'sed -i', 'install -m', 'compose up', 'previous-backup', 'previous-compose']) {
    const at = body.indexOf(later);
    assert.ok(at === -1 || at > check, `${later} must come after the check`);
  }
  assert.ok(body.indexOf('validate_image') < check, 'the image is validated first, which costs nothing');
});

test('upgrade-check is in the usage line and the dispatch table', () => {
  assert.match(source, /usage: openppwr-installer [^']*\|upgrade-check IMAGE\|upgrade IMAGE\|/u);
  assert.match(source, /upgrade-check\) upgrade_check "\$@";;/u);
});

test('the same function never writes a report it did not receive', () => {
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  const result = run({ mode: 'blocked' });
  assert.equal(digest(result.report), digest('{"schema":"openppwr-upgrade-check-1","status":"blocked","blockers":[{"code":"B2"}]}\n'), 'the report on disk is exactly what the container printed on stdout');
});

// Found by the rehearsal of the upgrade (scripts/release/rehearse-upgrade.sh): the `migrate` service passed the SUPPLIER ACCESS password
// as the STAFF ACCESS password, so prepare.mjs refused the pair ("repeats the password") and every upgrade of a deployment that held a
// supplier access password stopped at the first migration. Each `NAME_PASSWORD: ${NAME_PASSWORD...}` line has to read its own variable.
test('in the migrate service every database password is read from the variable of the same name', () => {
  const compose = readFileSync(resolve(repositoryRoot, 'deploy/community/docker-compose.yml'), 'utf8');
  const start = compose.indexOf('\n  migrate:');
  const end = compose.indexOf('\n  api:', start);
  assert.ok(start > 0 && end > start, 'the migrate service was located');
  const lines = compose.slice(start, end).split('\n').filter((line) => /^\s+OPENPPWR_[A-Z_]+_PASSWORD:\s/u.test(line));
  assert.ok(lines.length >= 8, `the password lines were found (${lines.length})`);
  for (const line of lines) {
    const key = /^\s+(OPENPPWR_[A-Z_]+):/u.exec(line)[1];
    const refs = [...line.matchAll(/\$\{(OPENPPWR_[A-Z_]+)/gu)].map((match) => match[1]);
    assert.ok(refs.length > 0 && refs.every((ref) => ref === key), `${key} reads ${refs.join(',')}`);
  }
  // The check itself can fail: the defect that was found, put back, is caught.
  const mutated = lines.map((line) => line.replace(/OPENPPWR_STAFF_ACCESS_DATABASE_PASSWORD:-/u, 'OPENPPWR_SUPPLIER_ACCESS_DATABASE_PASSWORD:-'));
  assert.ok(mutated.some((line, index) => line !== lines[index]), 'control: the mutation applied');
  const caught = mutated.some((line) => { const key = /^\s+(OPENPPWR_[A-Z_]+):/u.exec(line)[1]; return [...line.matchAll(/\$\{(OPENPPWR_[A-Z_]+)/gu)].some((match) => match[1] !== key); });
  assert.equal(caught, true);
});

// The same defect in the other direction, found by the same rehearsal one step later: migrate was fixed, and the API still connected as
// openppwr_staff_access with the supplier access password, so the API restarted in a loop with "password authentication failed".
// Every `OPENPPWR_<X>_DATABASE_URL` of every service has to carry the role of <X> and the password variable of <X>.
test('every database URL of every service names its own role and its own password variable', () => {
  const compose = readFileSync(resolve(repositoryRoot, 'deploy/community/docker-compose.yml'), 'utf8');
  const urls = [...compose.matchAll(/^\s+OPENPPWR_([A-Z_]+)_DATABASE_URL:\s*(.*)$/gmu)];
  assert.ok(urls.length >= 7, `database URLs were found (${urls.length})`);
  for (const [, who, value] of urls.filter((match) => match[1] !== 'MIGRATION')) {
    const role = /postgres:\/\/([a-z_]+):/u.exec(value)?.[1];
    const password = /\$\{OPENPPWR_([A-Z_]+)_DATABASE_PASSWORD/u.exec(value)?.[1];
    assert.ok(role && password, `${who}: role and password variable are present`);
    assert.equal(role, `openppwr_${who.toLowerCase()}`, `${who}: role`);
    assert.equal(password, who, `${who}: password variable`);
  }
});

test('control: the staff access URL carrying the supplier access password is what the URL test catches', () => {
  const compose = readFileSync(resolve(repositoryRoot, 'deploy/community/docker-compose.yml'), 'utf8')
    .replace(/(OPENPPWR_STAFF_ACCESS_DATABASE_URL:.*?)\$\{OPENPPWR_STAFF_ACCESS_DATABASE_PASSWORD/u, '$1${OPENPPWR_SUPPLIER_ACCESS_DATABASE_PASSWORD');
  const line = /^\s+OPENPPWR_STAFF_ACCESS_DATABASE_URL:\s*(.*)$/mu.exec(compose)[1];
  assert.match(line, /\$\{OPENPPWR_SUPPLIER_ACCESS_DATABASE_PASSWORD/u, 'the mutation applied');
  assert.notEqual(/\$\{OPENPPWR_([A-Z_]+)_DATABASE_PASSWORD/u.exec(line)[1], 'STAFF_ACCESS');
});
