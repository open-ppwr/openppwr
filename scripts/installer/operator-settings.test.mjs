// SPDX-License-Identifier: Apache-2.0
// `configure` rewrites the environment file; the settings an operator added by hand survive it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const installer = readFileSync(resolve(here, 'openppwr-installer'), 'utf8').replace(/\r/gu, '');
const keep = /^keep_operator_settings\(\)\{\n[\s\S]*?\n\}\n/mu.exec(installer)?.[0];
const posix = (path) => path.replace(/\\/gu, '/');
const SETTINGS = ['OPENPPWR_WEB_PUBLIC_READINESS', 'OPENPPWR_CORS_ALLOWED_ORIGINS', 'OPENPPWR_WEB_ANALYTICS_SITE_ID'];

function run(previous, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'openppwr-settings-'));
  try {
    const before = join(dir, 'before.env');
    const after = join(dir, 'after.env');
    if (previous !== null) writeFileSync(before, previous);
    writeFileSync(after, 'OPENPPWR_IMAGE=synthetic\n');
    const env = { ...process.env };
    for (const name of SETTINGS) delete env[name];
    const result = spawnSync('sh', ['-c', `set -eu\n${keep}\nkeep_operator_settings "$1" "$2"`, 'sh', posix(before), posix(after)], { env: { ...env, ...extraEnv }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(after, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('configure keeps what the operator added, takes a value of this invocation first, and adds nothing to a new file', () => {
  assert.ok(keep, 'keep_operator_settings not found in the installer');
  assert.match(installer, /keep_operator_settings "\$ENV_FILE" "\$pending"/u, 'configure does not call it');
  assert.match(run('OPENPPWR_WEB_PUBLIC_READINESS=true\r\n'), /^OPENPPWR_WEB_PUBLIC_READINESS=true$/mu);
  assert.match(run('OPENPPWR_WEB_PUBLIC_READINESS=true\n', { OPENPPWR_WEB_PUBLIC_READINESS: 'false' }), /^OPENPPWR_WEB_PUBLIC_READINESS=false$/mu);
  assert.match(run('OPENPPWR_CORS_ALLOWED_ORIGINS=https://a.example,https://b.example\n'), /^OPENPPWR_CORS_ALLOWED_ORIGINS=https:\/\/a\.example,https:\/\/b\.example$/mu);
  for (const previous of [null, '# OPENPPWR_WEB_PUBLIC_READINESS=true\n']) assert.equal(run(previous), 'OPENPPWR_IMAGE=synthetic\n');
});
