// SPDX-License-Identifier: Apache-2.0
//
// `rollback` removes the containers of a service the older compose file does not know (the assessor, from 2.0.0 on) before the older file is put
// back and the data restored; it touches only containers of this deployment's compose project. Measured by running the installer's own function in
// /bin/sh against a stub `docker` and `compose`; the negative controls run the same measurement against a mutated copy of the function.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('./openppwr-installer', import.meta.url)), 'utf8');
const start = source.indexOf('\nremove_services_unknown_to(){');
assert.notEqual(start, -1, 'remove_services_unknown_to exists in the installer');
const body = source.slice(start + 1, start + 1 + source.slice(start + 1).search(/\n\}\n/u) + 2);
const posix = (path) => path.replace(/\\/gu, '/');

function run(functionText, { services, olderServices, ownContainers = { assessor: 'cid-own' }, foreignContainers = { assessor: 'cid-foreign' } }) {
  const dir = mkdtempSync(join(tmpdir(), 'orphans-'));
  try {
    writeFileSync(join(dir, 'older.yml'), `services:\n${olderServices.map((name) => `  ${name}:\n    image: x\n`).join('')}`);
    writeFileSync(join(dir, 'env'), 'OPENPPWR_COMPOSE_PROJECT=mine\n');
    const script = `
ENV_FILE=${posix(join(dir, 'env'))}
compose() { [ "$1" = config ] && printf '%s\\n' ${services.join(' ')}; }
docker() {
  case "$1" in
    ps) # ps -aq --filter label=project --filter label=service
      project=$(printf '%s ' "$@" | sed -n 's/.*com.docker.compose.project=\\([^ ]*\\).*/\\1/p'); service=$(printf '%s ' "$@" | sed -n 's/.*com.docker.compose.service=\\([^ ]*\\).*/\\1/p')
      if [ "$project" = mine ]; then case "$service" in ${Object.entries(ownContainers).map(([s, c]) => `${s}) echo ${c};;`).join(' ')} esac
      else case "$service" in ${Object.entries(foreignContainers).map(([s, c]) => `${s}) echo ${c};;`).join(' ')} esac; fi;;
    rm) shift; printf 'REMOVED %s\\n' "$*" >> ${posix(join(dir, 'log'))};;
  esac
}
${functionText}
remove_services_unknown_to ${posix(join(dir, 'older.yml'))}
`;
    const result = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
    let log = ''; try { log = readFileSync(join(dir, 'log'), 'utf8'); } catch { /* nothing removed */ }
    return { status: result.status, log, stdout: result.stdout };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('a service the older compose file does not know is removed, from this project only', () => {
  const result = run(body, { services: ['postgres', 'api', 'assessor', 'web'], olderServices: ['postgres', 'api', 'web'] });
  assert.equal(result.status, 0);
  assert.equal(result.log.trim(), 'REMOVED -f cid-own');
  assert.match(result.stdout, /ROLLBACK_REMOVED service=assessor/u);
  assert.ok(!result.log.includes('cid-foreign'), 'a container of another project is not touched');
});

test('nothing is removed when the older compose file knows every service', () => {
  const result = run(body, { services: ['postgres', 'api', 'web'], olderServices: ['postgres', 'api', 'web'] });
  assert.equal(result.log, '');
});

test('negative controls: without the project filter the foreign container goes too; without the comparison a known service goes', () => {
  const noProject = body.replace(' --filter "label=com.docker.compose.project=$project"', '');
  assert.notEqual(noProject, body);
  assert.ok(run(noProject, { services: ['assessor'], olderServices: ['api'], ownContainers: {}, foreignContainers: { assessor: 'cid-foreign' } }).log.includes('cid-foreign'));
  const noCompare = body.replace('grep -q "^  $service:" "$older" && continue', ':');
  assert.notEqual(noCompare, body);
  assert.ok(run(noCompare, { services: ['api'], olderServices: ['api'], ownContainers: { api: 'cid-api' }, foreignContainers: {} }).log.includes('cid-api'));
});

test('rollback calls it before the older compose file is installed and before the data is restored', () => {
  const rollback = source.slice(source.indexOf('\nrollback(){'));
  const at = (needle) => rollback.indexOf(needle);
  assert.ok(at('remove_services_unknown_to "$STATE_DIR/previous-compose.yml"') > 0);
  assert.ok(at('remove_services_unknown_to') < at('install -m 0644 "$STATE_DIR/previous-compose.yml"'));
  assert.ok(at('remove_services_unknown_to') < at('OPENPPWR_CONFIRM_RESTORE=yes restore'));
});

test('a rollback to a release with neither the assessor nor the verifier removes both containers, and only those of this project', () => {
  const result = run(body, {
    services: ['postgres', 'api', 'assessor', 'verifier', 'web'], olderServices: ['postgres', 'api', 'web'],
    ownContainers: { assessor: 'cid-assessor', verifier: 'cid-verifier' }, foreignContainers: { assessor: 'cid-foreign-a', verifier: 'cid-foreign-v' },
  });
  assert.equal(result.status, 0);
  assert.deepEqual(result.log.trim().split('\n').sort(), ['REMOVED -f cid-assessor', 'REMOVED -f cid-verifier']);
  assert.match(result.stdout, /ROLLBACK_REMOVED service=verifier/u);
  // Control: the same measurement against a function that skips the verifier leaves its container running.
  const skipsVerifier = body.replace('grep -q "^  $service:" "$older" && continue', 'grep -q "^  $service:" "$older" && continue; [ "$service" = verifier ] && continue');
  assert.notEqual(skipsVerifier, body);
  assert.ok(!run(skipsVerifier, { services: ['api', 'assessor', 'verifier'], olderServices: ['api'], ownContainers: { assessor: 'cid-assessor', verifier: 'cid-verifier' }, foreignContainers: {} }).log.includes('cid-verifier'));
});
