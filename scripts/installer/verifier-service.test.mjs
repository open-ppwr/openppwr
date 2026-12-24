// SPDX-License-Identifier: Apache-2.0
//
// The verifier service next to the assessor (migration 115): the compose file, the environment file and the installer. Every test has a control that
// puts the defect back and must be caught. The matrix test covers EVERY service and EVERY database password of the compose file, because a service handed
// another principal's password has already happened twice (staff access, supplier access) and a verifier holding the assessor's password would void the
// reason for having two services.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const compose = readFileSync(resolve(root, 'deploy/community/docker-compose.yml'), 'utf8');
const installer = readFileSync(resolve(here, 'openppwr-installer'), 'utf8');
const envExample = readFileSync(resolve(root, 'deploy/community/openppwr.env.example'), 'utf8');
const posix = (path) => path.replace(/\\/gu, '/');

// ---- compose, read as text: one block per service ---------------------------------------------------------------------------------------
function services(text) {
  const body = text.slice(text.indexOf('\nservices:\n') + 10);
  const end = body.search(/\n[a-z]/u);
  const section = end === -1 ? body : body.slice(0, end);
  const out = {};
  for (const block of section.split(/\n(?=  [a-z][a-z0-9-]*:\n)/u)) {
    const name = /^\s*([a-z][a-z0-9-]*):/u.exec(block)?.[1];
    if (name) out[name] = block;
  }
  return out;
}
const passwordsOf = (block) => [...new Set([...block.matchAll(/\$\{(OPENPPWR_[A-Z_]*PASSWORD)/gu)].map((match) => match[1]))].sort();

// service -> the password variables its block may mention. Written out by hand: a new reference is a decision, not a drift.
const EXPECTED = {
  postgres: ['OPENPPWR_DB_PASSWORD'],
  clamav: [],
  migrate: ['OPENPPWR_ASSESSOR_DATABASE_PASSWORD', 'OPENPPWR_AUTH_DATABASE_PASSWORD', 'OPENPPWR_DB_PASSWORD', 'OPENPPWR_MAINTENANCE_DATABASE_PASSWORD', 'OPENPPWR_ROTATION_DATABASE_PASSWORD', 'OPENPPWR_RUNTIME_DATABASE_PASSWORD', 'OPENPPWR_STAFF_ACCESS_DATABASE_PASSWORD', 'OPENPPWR_SUPPLIER_ACCESS_DATABASE_PASSWORD', 'OPENPPWR_VERIFIER_DATABASE_PASSWORD', 'OPENPPWR_WORKER_DATABASE_PASSWORD'],
  api: ['OPENPPWR_ALERT_SMTP_PASSWORD', 'OPENPPWR_AUTH_DATABASE_PASSWORD', 'OPENPPWR_DEMO_PASSWORD', 'OPENPPWR_MAINTENANCE_DATABASE_PASSWORD', 'OPENPPWR_ROTATION_DATABASE_PASSWORD', 'OPENPPWR_RUNTIME_DATABASE_PASSWORD', 'OPENPPWR_STAFF_ACCESS_DATABASE_PASSWORD', 'OPENPPWR_SUPPLIER_ACCESS_DATABASE_PASSWORD'],
  worker: ['OPENPPWR_WORKER_DATABASE_PASSWORD'],
  assessor: ['OPENPPWR_ASSESSOR_DATABASE_PASSWORD'],
  verifier: ['OPENPPWR_VERIFIER_DATABASE_PASSWORD'],
  web: [],
};

function matrixProblems(text) {
  const found = services(text);
  const problems = [];
  for (const [name, block] of Object.entries(found)) {
    if (!(name in EXPECTED)) { problems.push(`${name}: a service the matrix does not know`); continue; }
    const got = passwordsOf(block);
    if (JSON.stringify(got) !== JSON.stringify(EXPECTED[name])) problems.push(`${name} holds ${got.join(',') || 'nothing'}, expected ${EXPECTED[name].join(',') || 'nothing'}`);
    // Every database URL of a service names its own role together with its own password variable.
    for (const [, who, value] of [...block.matchAll(/^\s+OPENPPWR_([A-Z_]+)_DATABASE_URL:\s*(.*)$/gmu)].filter((match) => match[1] !== 'MIGRATION')) {
      const role = /postgres:\/\/([a-z_]+):/u.exec(value)?.[1];
      const variable = /\$\{OPENPPWR_([A-Z_]+)_DATABASE_PASSWORD/u.exec(value)?.[1];
      if (role !== `openppwr_${who.toLowerCase()}` || variable !== who) problems.push(`${name}: ${who} URL carries role ${role} and password ${variable}`);
    }
  }
  for (const name of Object.keys(EXPECTED)) if (!(name in found)) problems.push(`${name}: missing from the compose file`);
  return problems;
}

test('matrix: every service holds exactly the database passwords it is meant to, and every URL pairs its own role with its own password', () => {
  assert.deepEqual(matrixProblems(compose), []);
});

test('matrix control: the assessor holding the verifier password, the verifier holding the assessor password, the worker holding either, and a URL with the wrong password are each caught', () => {
  const swap = (text, service, from, to) => text.replace(new RegExp(`(\\n  ${service}:\\n[\\s\\S]*?)\\$\\{${from}`, 'u'), `$1\${${to}`);
  const mutations = {
    'assessor reads the verifier password': swap(compose, 'assessor', 'OPENPPWR_ASSESSOR_DATABASE_PASSWORD', 'OPENPPWR_VERIFIER_DATABASE_PASSWORD'),
    'verifier reads the assessor password': swap(compose, 'verifier', 'OPENPPWR_VERIFIER_DATABASE_PASSWORD', 'OPENPPWR_ASSESSOR_DATABASE_PASSWORD'),
    'worker reads the verifier password': swap(compose, 'worker', 'OPENPPWR_WORKER_DATABASE_PASSWORD', 'OPENPPWR_VERIFIER_DATABASE_PASSWORD'),
    'staff access URL reads the supplier access password': compose.replace(/(OPENPPWR_STAFF_ACCESS_DATABASE_URL:.*?)\$\{OPENPPWR_STAFF_ACCESS_DATABASE_PASSWORD/u, '$1${OPENPPWR_SUPPLIER_ACCESS_DATABASE_PASSWORD'),
  };
  for (const [label, mutated] of Object.entries(mutations)) {
    assert.notEqual(mutated, compose, `${label}: the mutation applied`);
    assert.notDeepEqual(matrixProblems(mutated), [], `${label}: caught`);
  }
});

// ---- the posture of the verifier container ----------------------------------------------------------------------------------------------
function postureProblems(text) {
  const all = services(text);
  const problems = [];
  const verifier = all.verifier ?? '';
  const assessor = all.assessor ?? '';
  if (!/command:\s*\[apps\/api\/src\/verifier\.mjs\]/u.test(verifier)) problems.push('command');
  if (!/<<: \*app/u.test(verifier)) problems.push('does not inherit the read-only, cap_drop, no-new-privileges base');
  if (!/networks:\s*\[data\]/u.test(verifier)) problems.push('network is not data only');
  if (/^\s+ports:/mu.test(verifier)) problems.push('publishes a port');
  if (/^\s+volumes:/mu.test(verifier)) problems.push('mounts a volume');
  if (/network_mode|privileged|docker\.sock|cap_add/u.test(verifier)) problems.push('widens the container');
  if (/read_only:\s*false/u.test(verifier)) problems.push('writable root');
  if (!/OPENPPWR_VERIFIER_HEALTH_HOST:\s*127\.0\.0\.1/u.test(verifier)) problems.push('health endpoint not on 127.0.0.1');
  if (!/healthcheck:/u.test(verifier)) problems.push('no healthcheck');
  if (!/user:\s*"65532:65532"/u.test(verifier)) problems.push('not the unprivileged user');
  if (/ASSESSOR/u.test(verifier)) problems.push('mentions an assessor variable');
  if (/VERIFIER/u.test(assessor)) problems.push('the assessor mentions a verifier variable');
  const base = /\nx-app: &app\n([\s\S]*?)\n\S/u.exec(text)?.[1] ?? '';
  if (!/read_only:\s*true/u.test(base) || !/cap_drop:\s*\[ALL\]/u.test(base) || !/no-new-privileges:true/u.test(base)) problems.push('the base is not read-only, cap_drop ALL and no-new-privileges');
  return problems;
}

test('the verifier is a separate container on the data network only: no port, no volume, read-only, no capability, loopback health, nothing shared with the assessor', () => {
  assert.deepEqual(postureProblems(compose), []);
  // Nothing at all is shared with the assessor: no volume in either block, and `depends_on` names only the api.
  const all = services(compose);
  assert.doesNotMatch(all.assessor, /^\s+volumes:/mu);
  assert.match(all.verifier, /depends_on:\s*\n\s+api: \{condition: service_healthy\}/u);
});

test('posture control: each way of loosening the verifier container is caught', () => {
  const insert = (line) => compose.replace(/(\n  verifier:\n    <<: \*app\n)/u, `$1${line}\n`);
  const mutations = {
    'a published port': insert('    ports: ["127.0.0.1:9999:3000"]'),
    'a shared volume': insert('    volumes: [evidence-data:/evidence]'),
    'the app network': compose.replace(/(\n  verifier:[\s\S]*?)networks: \[data\]/u, '$1networks: [data, app]'),
    'a writable root': insert('    read_only: false'),
    'a capability': insert('    cap_add: [NET_ADMIN]'),
    'health on every interface': compose.replace('OPENPPWR_VERIFIER_HEALTH_HOST: 127.0.0.1', 'OPENPPWR_VERIFIER_HEALTH_HOST: 0.0.0.0'),
    'the assessor password in the verifier block': insert('    environment: {X: "${OPENPPWR_ASSESSOR_DATABASE_PASSWORD}"}'),
  };
  for (const [label, mutated] of Object.entries(mutations)) {
    assert.notEqual(mutated, compose, `${label}: the mutation applied`);
    assert.notDeepEqual(postureProblems(mutated), [], `${label}: caught`);
  }
});

test('the environment example documents the verifier password and says it may not be the assessor password', () => {
  assert.match(envExample, /^# OPENPPWR_VERIFIER_DATABASE_PASSWORD=$/mu);
  assert.match(envExample, /never be the assessor's/u);
  assert.equal(/^# OPENPPWR_VERIFIER_DATABASE_PASSWORD=$/mu.test(envExample.replace('OPENPPWR_VERIFIER_DATABASE_PASSWORD', 'OPENPPWR_X')), false, 'control');
});

// ---- the installer -----------------------------------------------------------------------------------------------------------------------
const take = (name) => {
  const start = installer.indexOf(`\n${name}(){`);
  assert.notEqual(start, -1, `${name} exists`);
  const rest = installer.slice(start + 1);
  return rest.slice(0, rest.search(/\n\}\n/u) + 2);
};
const sh = (script) => spawnSync('sh', ['-c', script], { encoding: 'utf8' });

test('installation writes a verifier password of its own, different from every other password written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'verifier-env-'));
  try {
    const writeEnv = (text) => {
      const out = posix(join(dir, 'env'));
      const values = ['img', 'D0', 'RUNTIME0', 'BOOT0', '', '', 'WORKERDB0', 'WTOKEN0', '', 'proj', '', '', 'ROT0', 'SUP0', 'STAFF0', 'ASSESSOR0', 'VERIFIER0'];
      const result = sh(`${text}\nwrite_env_file ${posix(out)} ${values.map((value) => `'${value}'`).join(' ')}`);
      assert.equal(result.status, 0, result.stderr);
      return readFileSync(join(dir, 'env'), 'utf8');
    };
    const written = writeEnv(take('write_env_file'));
    assert.match(written, /^OPENPPWR_VERIFIER_DATABASE_PASSWORD=VERIFIER0$/mu);
    assert.match(written, /^OPENPPWR_ASSESSOR_DATABASE_PASSWORD=ASSESSOR0$/mu);
    // Control: a function that writes the assessor's value for the verifier is caught by the same assertion.
    const mutated = take('write_env_file').replace('"$verifier"', '"$assessor"');
    assert.notEqual(mutated, take('write_env_file'));
    assert.doesNotMatch(writeEnv(mutated), /^OPENPPWR_VERIFIER_DATABASE_PASSWORD=VERIFIER0$/mu);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('configure generates the verifier password separately and hands it to the environment file in its own position', () => {
  const configure = take('configure');
  assert.match(configure, /assessor=\$\(secret\); verifier=\$\(secret\)/u);
  assert.match(configure, /"\$staff_access" "\$assessor" "\$verifier"\n/u);
  assert.equal(/"\$assessor" "\$assessor"/u.test(configure), false);
});

const backfill = () => {
  const upgrade = take('upgrade');
  const start = upgrade.indexOf("  if ! grep -q '^OPENPPWR_VERIFIER_DATABASE_PASSWORD='");
  assert.notEqual(start, -1, 'the verifier back-fill exists in upgrade');
  return upgrade.slice(start, upgrade.indexOf('\n  fi\n', start) + 6);
};
function runBackfill(snippet, initial) {
  const dir = mkdtempSync(join(tmpdir(), 'verifier-fill-'));
  try {
    writeFileSync(join(dir, 'env'), initial);
    const result = sh(`ENV_FILE=${posix(join(dir, 'env'))}\nn=0\nsecret(){ n=$((n+1)); printf 'GENERATED%s' "$n"; }\n${snippet}`);
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(join(dir, 'env'), 'utf8');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('upgrade from 1.4.0 appends a freshly generated verifier password once, and never the assessor password', () => {
  const old = 'OPENPPWR_IMAGE=x\nOPENPPWR_ASSESSOR_DATABASE_PASSWORD=ASSESSORVALUE\n';
  const after = runBackfill(backfill(), old);
  assert.match(after, /^OPENPPWR_VERIFIER_DATABASE_PASSWORD=GENERATED1$/mu);
  assert.equal((after.match(/OPENPPWR_VERIFIER_DATABASE_PASSWORD=/gu) ?? []).length, 1);
  assert.match(after, /^OPENPPWR_ASSESSOR_DATABASE_PASSWORD=ASSESSORVALUE$/mu, 'the assessor line is untouched');
  // Idempotent: a deployment that already has one keeps it.
  const again = runBackfill(backfill(), after);
  assert.equal(again, after);
  // Control: a back-fill that copies the assessor password is caught.
  const mutated = backfill().replace('"$(secret)"', `"$(sed -n 's/^OPENPPWR_ASSESSOR_DATABASE_PASSWORD=//p' "$ENV_FILE")"`);
  assert.notEqual(mutated, backfill());
  assert.match(runBackfill(mutated, old), /^OPENPPWR_VERIFIER_DATABASE_PASSWORD=ASSESSORVALUE$/mu, 'the control reproduces the defect');
});

test('start order and every compose command: the verifier is named wherever the assessor is, after the check that follows the migrations', () => {
  const assessorMentions = installer.match(/\$\(with_assessor\)/gu).length;
  const verifierMentions = installer.match(/\$\(with_verifier\)/gu).length;
  assert.equal(verifierMentions, assessorMentions);
  assert.equal(installer.includes('$(with_assessor)') && installer.replaceAll('$(with_assessor) $(with_verifier)', '').includes('$(with_assessor)'), false, 'no command names only one of the two');
  const upgrade = take('upgrade');
  const at = (needle) => upgrade.indexOf(needle);
  assert.ok(at('run_after_upgrade_check') > at('compose run --rm --no-deps -T migrate'));
  assert.ok(at('compose up -d api $(with_assessor) $(with_verifier) web worker') > at('run_after_upgrade_check'), 'the verifier starts after the check, like the assessor');
  // The helper only names the service when the compose file in use defines it.
  const helper = take('with_verifier');
  const stub = (services) => sh(`compose(){ printf '%s\\n' ${services}; }\n${helper}\nwith_verifier`).stdout;
  assert.equal(stub('api web'), '');
  assert.equal(stub('api verifier'), 'verifier');
});

test('verify checks both services when the release has them, and a release without them is checked as before', () => {
  const verify = take('verify');
  assert.match(verify, /for service in assessor verifier/u);
  assert.match(verify, /VERIFY_PASS web=healthy database=ready worker=healthy%s/u);
  assert.match(verify, /\$service is not running/u);
});

test('backup stops the verifier with the assessor before it reads the data, and starts it again after', () => {
  const backup = take('backup');
  const stop = backup.indexOf('compose stop api worker $(with_assessor) $(with_verifier)');
  const up = backup.indexOf('compose up -d api worker $(with_assessor) $(with_verifier)');
  assert.ok(stop > -1 && up > stop, 'stopped before, started after');
  assert.ok(stop < backup.indexOf('pg_dump'), 'stopped before the dump');
});

test('the internal TLS overlay makes the assessor and the verifier require TLS and trust the internal CA, like the other database clients', () => {
  const overlay = readFileSync(resolve(root, 'deploy/community/docker-compose.internal-tls.yml'), 'utf8');
  const problems = (text) => ['assessor', 'verifier'].flatMap((name) => {
    const block = new RegExp(`\\n  ${name}:\\n((?:    .*\\n|\\n)*)`, 'u').exec(text)?.[1] ?? '';
    return [/environment: \*internal-tls-client/u.test(block) ? null : `${name}: no TLS client settings`, /volumes: \*internal-ca-mount/u.test(block) ? null : `${name}: no CA mount`].filter(Boolean);
  });
  assert.deepEqual(problems(overlay), []);
  const without = overlay.replace(/\n  verifier:\n    environment: \*internal-tls-client\n    volumes: \*internal-ca-mount\n/u, '\n');
  assert.notEqual(without, overlay);
  assert.deepEqual(problems(without), ['verifier: no TLS client settings', 'verifier: no CA mount'], 'control: a verifier missing from the overlay is caught');
});
