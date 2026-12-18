// SPDX-License-Identifier: Apache-2.0
//
// The internal-TLS overlay adds two nginx sidecars that share the network namespace of `api` and `web`
// (`network_mode: service:<name>`). A sidecar left running while its target is stopped, started or recreated
// stays attached to the dead namespace and keeps reporting healthy. The installer therefore has to recreate the
// sidecars after every operation that touches api/web. These tests pin that behaviour:
//   1. `tls_sidecars` is a no-op without the overlay and issues exactly one recreate call with it
//      (the helper is executed in /bin/sh against a stub `docker` that records its arguments);
//   2. every installer function that brings api/web up calls `tls_sidecars`.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const installerPath = fileURLToPath(new URL('./openppwr-installer', import.meta.url));
const source = readFileSync(installerPath, 'utf8');

function functionBody(name) {
  const start = source.indexOf(`\n${name}(){`);
  assert.notEqual(start, -1, `function ${name} not found`);
  const rest = source.slice(start + 1);
  const end = rest.search(/\n\}\n/);
  assert.notEqual(end, -1, `end of function ${name} not found`);
  return rest.slice(0, end + 2);
}

function hasSh() {
  try {
    execFileSync('sh', ['-c', 'true']);
    return true;
  } catch {
    return false;
  }
}

test('tls_sidecars is a no-op without the overlay and recreates both sidecars with it', { skip: !hasSh() }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'openppwr-tls-sidecars-'));
  try {
    const log = join(dir, 'docker.log');
    const stub = join(dir, 'docker');
    // `compose config --services` lists the services of the (stubbed) rendered overlay; every other call is recorded.
    const services = 'migrate api worker web openppwr-api-tls openppwr-web-tls clamav openppwr-clamd-tls openppwr-clamd-client';
    writeFileSync(
      stub,
      `#!/bin/sh\ncase "$*" in *"config --services") for s in ${services}; do echo "$s"; done;; *) printf '%s\\n' "$*" >> "${log.replace(/\\/g, '/')}";; esac\n`,
    );
    chmodSync(stub, 0o755);
    const script = [
      `ROOT="${dir.replace(/\\/g, '/')}"`,
      'COMPOSE_FILE="$ROOT/docker-compose.yml"',
      'ENV_FILE="$ROOT/openppwr.env"',
      'TLS_OVERLAY="$ROOT/docker-compose.internal-tls.yml"',
      functionBody('compose'),
      functionBody('tls_sidecars'),
      'tls_sidecars',
      'touch "$TLS_OVERLAY"',
      'tls_sidecars',
    ].join('\n');
    execFileSync('sh', ['-c', script], { env: { ...process.env, PATH: `${dir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}` } });
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(calls.length, 1, 'no docker call without the overlay, exactly one with it');
    assert.match(calls[0], /-f .*docker-compose\.yml -f .*docker-compose\.internal-tls\.yml up -d --no-deps --force-recreate openppwr-api-tls openppwr-web-tls openppwr-clamd-tls openppwr-clamd-client$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every installer function that brings api or web up recreates the TLS sidecars', () => {
  for (const name of ['configure', 'start', 'backup', 'upgrade', 'restore']) {
    assert.match(functionBody(name), /\btls_sidecars\b/, `${name} must call tls_sidecars`);
  }
});
