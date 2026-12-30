// SPDX-License-Identifier: Apache-2.0
//
// Internal TLS on a host that was set up before a release added a service. Two defects, both seen on a real stack:
//   1. the host-managed overlay gives api and worker the internal CA and gives the assessor and the verifier nothing (UNABLE_TO_VERIFY_LEAF_SIGNATURE);
//   2. the installer asked the web port over plain HTTP where that port speaks TLS (400).
// The first is measured on the configuration `docker compose config` really renders from the release compose file (skipped without Docker Compose);
// only `docker run` is replaced, by the host's node running the installer's own script. The second is measured with the real curl against a real TLS
// server (skipped without openssl). Every check has a control that puts the defect back.
//
//   node --test scripts/installer/internal-tls-clients.test.mjs

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { OWN_SIDECAR_NAME, handWrittenTls } from './hand-written-tls.fixture.mjs';

const installer = fileURLToPath(new URL('./openppwr-installer', import.meta.url));
const source = readFileSync(installer, 'utf8');
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
// `sh` here is the POSIX shell of the host (dash on Debian, the MSYS shell of Git on Windows); /c/... is how the latter spells C:\...
const posix = (path) => (process.platform === 'win32' ? path.replace(/^([A-Za-z]):/u, (_, d) => `/${d.toLowerCase()}`).replaceAll('\\', '/') : path);
const has = (command, args) => spawnSync(command, args, { encoding: 'utf8' }).status === 0;
const lib = (dir, text) => [`OPENPPWR_INSTALL_ROOT='${posix(dir)}'`, 'OPENPPWR_INSTALLER_LIB=1', text].join('\n');
const load = () => `. '${posix(installer)}'`;

// ---- 1. the CA reaches the assessor and the verifier -------------------------------------------------------------------------------------
const releaseCompose = readFileSync(resolve(root, 'deploy/community/docker-compose.yml'), 'utf8');
const releaseOverlay = readFileSync(resolve(root, 'deploy/community/docker-compose.internal-tls.yml'), 'utf8');
// The overlay as a host copied it before 2.0.0: no assessor, no verifier.
const oldOverlay = releaseOverlay.replace(/\n {2}assessor:\n {4}environment: \*internal-tls-client\n {4}volumes: \*internal-ca-mount\n/u, '\n')
  .replace(/\n {2}verifier:\n {4}environment: \*internal-tls-client\n {4}volumes: \*internal-ca-mount\n/u, '\n');
const noCompose = !has('docker', ['compose', 'version']) && 'Docker Compose is not available';

function installation(overlay, compose = releaseCompose) {
  const dir = mkdtempSync(join(tmpdir(), 'openppwr-tls-clients-'));
  mkdirSync(join(dir, 'state'));
  mkdirSync(join(dir, 'secrets'));
  writeFileSync(join(dir, 'docker-compose.yml'), compose);
  if (overlay) writeFileSync(join(dir, 'docker-compose.internal-tls.yml'), overlay);
  writeFileSync(join(dir, 'ca.crt'), 'test ca\n');
  const values = ['openppwr:test', 'D0', 'R0', 'B0', '', '', 'W0', 'T0', '', 'tlsclients', '', '', 'RO0', 'S0', 'ST0', 'A0', 'V0'];
  const written = spawnSync('sh', ['-c', lib(dir, `${load()}\nwrite_env_file "$ENV_FILE" ${values.map((v) => `'${v}'`).join(' ')}\nprintf 'OPENPPWR_INTERNAL_CA_FILE=%s\\n' '${join(dir, 'ca.crt').replaceAll('\\', '/')}' >> "$ENV_FILE"`)], { encoding: 'utf8' });
  assert.equal(written.status, 0, written.stderr);
  return dir;
}

const dockerStub = [
  'docker(){',
  '  case $1 in',
  '    compose) command docker "$@";;',
  '    run) printf "run %s\\n" "$*" >> "$ROOT/docker-run.log"; script=""; prev=""; for a in "$@"; do if [ "$prev" = -e ]; then script=$a; fi; prev=$a; done; node -e "$script";;',
  '    *) return 1;;',
  '  esac',
  '}',
].join('\n');

function sync(dir, mutate = (text) => text) {
  const result = spawnSync('sh', ['-c', lib(dir, [load(), mutate(''), dockerStub, 'sync_tls_clients', 'compose config --format json > "$ROOT/rendered.json"'].join('\n'))], { encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return { stdout: result.stdout, services: JSON.parse(readFileSync(join(dir, 'rendered.json'), 'utf8')).services };
}

function caProblems(services) {
  return ['assessor', 'verifier'].flatMap((name) => {
    const service = services[name] ?? {};
    const ca = service.environment?.NODE_EXTRA_CA_CERTS;
    return [
      ca === '/etc/ssl/internal-ca.crt' ? null : `${name}: no NODE_EXTRA_CA_CERTS`,
      service.environment?.PGSSLMODE === 'require' ? null : `${name}: TLS to the database is not required`,
      (service.volumes ?? []).some((v) => v.target === '/etc/ssl/internal-ca.crt' && v.read_only === true) ? null : `${name}: the CA is not mounted read only`,
    ].filter(Boolean);
  });
}

test('an overlay older than the assessor and the verifier: the sync copies the CA and the TLS settings of the worker to both', { skip: noCompose }, () => {
  assert.notEqual(oldOverlay, releaseOverlay, 'the fixture really lacks the two services');
  const dir = installation(oldOverlay);
  try {
    // Control: without the sync the rendered configuration has the defect.
    const before = spawnSync('sh', ['-c', lib(dir, [load(), 'compose config --format json'].join('\n'))], { encoding: 'utf8' });
    assert.equal(before.status, 0, before.stderr);
    assert.equal(caProblems(JSON.parse(before.stdout).services).length, 6, 'control: both services lack all three settings');

    const after = sync(dir);
    assert.deepEqual(caProblems(after.services), []);
    assert.equal((after.stdout.match(/TLS_CLIENT_SYNC service=/gu) ?? []).length, 2);
    // Only TLS settings are written: no password of the rendered configuration leaves the container.
    for (const name of ['assessor', 'verifier']) {
      const derived = readFileSync(join(dir, 'state', `tls-client-${name}.json`), 'utf8');
      assert.doesNotMatch(derived, /PASSWORD|DATABASE_URL|postgres:\/\//u);
      assert.deepEqual(Object.keys(JSON.parse(derived).services), [name]);
    }
    assert.match(readFileSync(join(dir, 'docker-run.log'), 'utf8'), /--network none --read-only --cap-drop ALL/u);
    // Running it again gives the same result and does not stack anything.
    assert.deepEqual(caProblems(sync(dir).services), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('nothing is derived where nothing is missing, and a default installation does not even start a container', { skip: noCompose }, () => {
  for (const overlay of [releaseOverlay, null]) {
    const dir = installation(overlay);
    try {
      const { stdout } = sync(dir);
      assert.doesNotMatch(stdout, /TLS_CLIENT_SYNC/u);
      assert.equal(existsSync(join(dir, 'state', 'tls-client-assessor.json')), false);
      assert.equal(existsSync(join(dir, 'docker-run.log')), overlay !== null);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('after a rollback to a release without the assessor the derived files are not named, so compose still works', { skip: noCompose }, () => {
  const dir = installation(oldOverlay);
  try {
    sync(dir);
    // A release before 2.0.0: the same file without the two services.
    const older = releaseCompose.replace(/\n {2}assessor:\n(?: {4}.*\n|\n| {2}#.*\n)*/u, '\n').replace(/\n {2}verifier:\n(?: {4}.*\n|\n| {2}#.*\n)*/u, '\n');
    assert.doesNotMatch(older, /^ {2}(assessor|verifier):/mu);
    writeFileSync(join(dir, 'docker-compose.yml'), older);
    const run = spawnSync('sh', ['-c', lib(dir, [load(), 'compose config --services'].join('\n'))], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.doesNotMatch(run.stdout, /assessor|verifier/u);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('upgrade and start derive the settings after the release compose file is in place and before a container is created from it', () => {
  const body = (name) => source.slice(source.indexOf(`\n${name}(){`), source.indexOf('\n}\n', source.indexOf(`\n${name}(){`)));
  const upgrade = body('upgrade');
  const at = upgrade.indexOf('\n  sync_tls_clients\n');
  assert.ok(at > upgrade.indexOf('docker-compose.yml" "$COMPOSE_FILE"'));
  assert.ok(at < upgrade.indexOf('compose up -d --wait postgres'));
  assert.ok(body('start').indexOf('sync_tls_clients') < body('start').indexOf('compose up -d'));
});

// ---- 1b. TLS written into docker-compose.yml by hand is not dropped by upgrade ------------------------------------------------------------
const handEdited = ['api', 'worker', 'web'].reduce((text, name) => {
  const start = text.indexOf(`\n  ${name}:\n`);
  const at = text.indexOf('\n    environment:\n', start) + '\n    environment:\n'.length;
  // web is no database client: the CA is all a host writes there.
  const mode = name === 'web' ? '' : '      PGSSLMODE: "require"\n';
  return `${text.slice(0, at)}${mode}      NODE_EXTRA_CA_CERTS: "/etc/ssl/internal-ca.crt"\n${text.slice(at)}`;
}, releaseCompose);

function keep(dir, sourceRoot = root) {
  return spawnSync('sh', ['-c', lib(dir, [load(), `SOURCE_ROOT='${posix(sourceRoot)}'`, dockerStub, 'require_tls_survives_upgrade', 'echo KEPT'].join('\n'))], { encoding: 'utf8' });
}

test('upgrade refuses, naming each setting, when TLS was written into docker-compose.yml and the new release would drop it', { skip: noCompose }, () => {
  const dir = installation(null, handEdited);
  try {
    const refused = keep(dir);
    assert.equal(refused.status, 99, `${refused.stdout}${refused.stderr}`);
    assert.doesNotMatch(refused.stdout, /KEPT/u);
    for (const name of ['api', 'worker', 'web']) {
      if (name !== 'web') assert.match(refused.stderr, new RegExp(`TLS_SETTING_WOULD_BE_LOST ${name}: PGSSLMODE`, 'u'));
      assert.match(refused.stderr, new RegExp(`TLS_SETTING_WOULD_BE_LOST ${name}: NODE_EXTRA_CA_CERTS`, 'u'));
    }
    assert.match(refused.stderr, /docker-compose\.internal-tls\.yml/u);
    assert.doesNotMatch(refused.stderr, /(?<![A-Za-z0-9])(?:D0|R0|W0)(?![A-Za-z0-9])/u, 'no value of the environment file is printed');
    // Control: the same hand edit with the overlay in place loses nothing.
    writeFileSync(join(dir, 'docker-compose.internal-tls.yml'), releaseOverlay);
    const moved = keep(dir);
    assert.equal(moved.status, 0, moved.stderr);
    assert.match(moved.stdout, /KEPT/u);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a default installation passes without starting a container, and upgrade asks before the backup', { skip: noCompose }, () => {
  const dir = installation(null);
  try {
    const result = keep(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(dir, 'docker-run.log')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const upgrade = source.slice(source.indexOf('\nupgrade(){'));
  assert.ok(upgrade.indexOf('require_tls_survives_upgrade') < upgrade.indexOf('backup "$upgrade_backup"'));
});

// ---- 1c. tls-adopt moves the hand-written settings into the overlay -----------------------------------------------------------------------
const fullHand = handWrittenTls(releaseCompose, releaseOverlay);

function run(dir, text) {
  return spawnSync('sh', ['-c', lib(dir, [load(), `SOURCE_ROOT='${posix(root)}'`, dockerStub, 'need_root(){ :; }', 'need(){ :; }', text].join('\n'))], { encoding: 'utf8' });
}
const rendered = (dir) => {
  const result = run(dir, 'compose config --format json');
  assert.equal(result.status, 0, result.stderr);
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted).map((x) => JSON.stringify(x)).sort()
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  return sorted(JSON.parse(result.stdout).services);
};

test('sidecars written into docker-compose.yml block the upgrade, tls-adopt moves them, and nothing that runs changes', { skip: noCompose }, () => {
  const dir = installation(null, fullHand);
  const overlay = join(dir, 'docker-compose.internal-tls.yml');
  try {
    const refused = keep(dir);
    assert.equal(refused.status, 99, `${refused.stdout}${refused.stderr}`);
    for (const expected of ['service openppwr-api-tls', 'service openppwr-web-tls', `service ${OWN_SIDECAR_NAME}`, 'service openppwr-clamd-client', 'web: ports', 'web: OPENPPWR_API_ORIGIN', 'clamav: CLAMD_CONF_TCPAddr']) {
      assert.ok(refused.stderr.includes(`TLS_SETTING_WOULD_BE_LOST ${expected}`), expected);
    }
    assert.match(refused.stderr, /tls-adopt/u);
    const before = rendered(dir);

    const adopted = run(dir, 'tls_adopt');
    assert.equal(adopted.status, 0, `${adopted.stdout}${adopted.stderr}`);
    assert.match(adopted.stdout, /TLS_ADOPT_PASS overlay=/u);
    assert.deepEqual(rendered(dir), before, 'installed file plus adopted overlay renders as the installed file alone');
    assert.doesNotMatch(readFileSync(overlay, 'utf8'), /(?<![A-Za-z0-9])(?:D0|R0|W0)(?![A-Za-z0-9])|postgres:\/\//u, 'no value of the environment file is written into the overlay');

    const kept = keep(dir);
    assert.equal(kept.status, 0, kept.stderr);

    // What upgrade then does: the release file replaces the hand-written one. Every TLS setting is still there.
    writeFileSync(join(dir, 'docker-compose.yml'), releaseCompose);
    assert.deepEqual(rendered(dir), before);

    // A second run does not overwrite a file the host owns.
    const text = readFileSync(overlay, 'utf8');
    const again = run(dir, 'tls_adopt');
    assert.equal(again.status, 98, again.stderr);
    assert.equal(readFileSync(overlay, 'utf8'), text);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tls-adopt writes nothing on a default installation, and removes a derived overlay that would not keep every setting', { skip: noCompose }, () => {
  const plain = installation(null);
  try {
    const result = run(plain, 'tls_adopt');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /nothing_to_adopt=true/u);
    assert.equal(existsSync(join(plain, 'docker-compose.internal-tls.yml')), false);
  } finally { rmSync(plain, { recursive: true, force: true }); }
  const dir = installation(null, fullHand);
  try {
    // A derivation that forgets one sidecar must not leave its file behind.
    const result = run(dir, `TLS_ADOPT_SCRIPT=$(printf '%s' "$TLS_ADOPT_SCRIPT" | sed 's/Object.entries(by)){/Object.entries(by)){if(name==="openppwr-api-tls")continue;/')\ntls_adopt`);
    assert.equal(result.status, 98, `${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /settings would still be lost/u);
    assert.equal(existsSync(join(dir, 'docker-compose.internal-tls.yml')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- 2. the web port over TLS ------------------------------------------------------------------------------------------------------------
const noTools = !(has('openssl', ['version']) && has('sh', ['-c', 'command -v curl'])) && 'openssl or curl is not available';

// The curl of Git for Windows can be built on schannel, which refuses a private CA because it publishes no revocation list. Only that lookup is
// switched off, only here: the chain and the name are still verified, which the controls below show.
const schannel = /schannel/iu.test(spawnSync('sh', ['-c', 'curl --version'], { encoding: 'utf8' }).stdout ?? '');

function certificates(dir) {
  const run = (args) => { const r = spawnSync('openssl', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } }); assert.equal(r.status, 0, r.stderr); };
  for (const name of ['ca', 'other']) run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', `${name}.key`, '-out', `${name}.crt`, '-subj', `/CN=${name}`]);
  writeFileSync(join(dir, 'leaf.ext'), 'subjectAltName=DNS:web\nextendedKeyUsage=serverAuth\n');
  run(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=web']);
  run(['x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'leaf.ext', '-out', 'leaf.crt']);
  // A web certificate that carries only a public host name, as on a host with OPENPPWR_HOST_MAP.
  writeFileSync(join(dir, 'public.ext'), 'subjectAltName=DNS:app.example.test\nextendedKeyUsage=serverAuth\n');
  run(['x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'public.ext', '-out', 'public.crt']);
}

// Asynchronous on purpose: the server that answers lives in this process.
function shAsync(script, env = {}) {
  return new Promise((done) => {
    const child = spawn('sh', ['-c', script], { env: { ...process.env, ...env } });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status) => done({ status, stdout, stderr }));
  });
}

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));

test('the web port is asked over TLS where it speaks TLS, with the certificate verified against the internal CA', { skip: noTools }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'openppwr-web-tls-'));
  const answer = (_request, response) => { response.end('healthy'); };
  let tls; let plain; let publicTls;
  try {
    certificates(dir);
    tls = createTlsServer({ key: readFileSync(join(dir, 'leaf.key')), cert: readFileSync(join(dir, 'leaf.crt')) }, answer);
    plain = createHttpServer(answer);
    const tlsPort = await listen(tls);
    const plainPort = await listen(plain);
    const call = ({ published = `127.0.0.1:${tlsPort}`, ca = 'ca.crt', url = `http://127.0.0.1:31114/health`, env = {}, envFile } = {}) => shAsync(lib(dir, [
      load(),
      ...(envFile ? [`ENV_FILE='${posix(envFile)}'`] : []),
      ...(schannel ? ['curl(){ command curl --ssl-no-revoke "$@"; }'] : []),
      'docker(){',
      `  case "$*" in *"port web 8443") printf '%s\\n' '${published}';; *"ps -q web") echo cid;; "inspect "*) printf '%s' '${ca ? join(dir, ca).replaceAll('\\', '/') : ''}';; *) return 1;; esac`,
      '}',
      `web_curl --fail --silent --show-error --max-time 10 "${url}"`,
    ].join('\n')), env);

    const good = await call();
    assert.equal(good.status, 0, good.stderr);
    assert.equal(good.stdout, 'healthy');
    // Controls: verification is really on.
    assert.notEqual((await call({ ca: 'other.crt' })).status, 0, 'a certificate of another CA is refused');
    assert.notEqual((await call({ ca: '' })).status, 0, 'an unknown CA is not trusted: the system store does not hold it');
    assert.notEqual((await call({ env: { OPENPPWR_WEB_TLS_NAME: 'elsewhere' } })).status, 0, 'a name the certificate does not carry is refused');
    // The defect itself: plain HTTP to the TLS port.
    assert.notEqual((await call({ published: '', url: `http://127.0.0.1:${tlsPort}/health` })).status, 0);
    // The certificate names the public app host only: it is taken from the host map, and refused without one.
    publicTls = createTlsServer({ key: readFileSync(join(dir, 'leaf.key')), cert: readFileSync(join(dir, 'public.crt')) }, answer);
    const publicPort = await listen(publicTls);
    assert.notEqual((await call({ published: `127.0.0.1:${publicPort}` })).status, 0, 'no host map: the name web is not in the certificate');
    writeFileSync(join(dir, 'host.env'), 'OPENPPWR_HOST_MAP=marketing:example.test,app:app.example.test\n');
    const mapped = await call({ published: `127.0.0.1:${publicPort}`, envFile: join(dir, 'host.env') });
    assert.equal(mapped.stdout, 'healthy', mapped.stderr);
    // Without a TLS port the URL is left as written.
    for (const published of ['', ':0']) {
      const unchanged = await call({ published, url: `http://127.0.0.1:${plainPort}/health` });
      assert.equal(unchanged.stdout, 'healthy', unchanged.stderr);
    }
  } finally {
    tls?.close(); plain?.close(); publicTls?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every request of the installer to the web service goes through web_curl, and none switches verification off', () => {
  const direct = (text) => text.split('\n').filter((line) => !/^\s*#/u.test(line) && /(?<![\w_])curl\s+(?!"\$@")[^\n]*(http:\/\/127\.0\.0\.1|\$seed_api|-H "@)/u.test(line));
  assert.deepEqual(direct(source), []);
  assert.equal(direct(`${source}\n  curl --fail "http://127.0.0.1:$port/health"`).length, 1, 'control');
  const insecure = (text) => /(?<![\w-])(curl|web_curl)\b[^\n]*\s(-k|--insecure)\b|NODE_TLS_REJECT_UNAUTHORIZED/u.test(text);
  assert.equal(insecure(source), false);
  assert.equal(insecure('web_curl --insecure https://web'), true, 'control');
});
