// SPDX-License-Identifier: Apache-2.0
// Negative control of the web version gate: a tree with one retired call fails, the same tree without it passes, and the
// gate reads the tree it is given (a gate that read nothing would pass anything).

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { findings, retiredReferences } from './web-v2-gate.mjs';

// The retired prefix is assembled here so that this file does not hold it either.
const RETIRED_PREFIX = `/v${1}`;

async function tree(files) {
  const root = await mkdtemp(join(tmpdir(), 'web-v2-gate-'));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(root, name, '..'), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}

test('a tree whose calls are all version 2 passes and was read', async () => {
  const root = await tree({ 'src/App.jsx': "api('/v2/gaps')\n", 'server.mjs': "url.pathname.startsWith('/v2/')\n" });
  try {
    const result = await findings(root);
    assert.equal(result.checked, 2);
    assert.deepEqual(result.findings, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('one retired call anywhere in the tree fails the gate and names the file and the line', async () => {
  const root = await tree({ 'src/App.jsx': `const a = 1;\napi('${RETIRED_PREFIX}/gaps')\n`, 'src/other.js': "api('/v2/gaps')\n" });
  try {
    const result = await findings(root);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].file, 'src/App.jsx');
    assert.equal(result.findings[0].line, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the retired prefix is found as a path, as a quoted bare prefix and in a template literal, not in prose of version numbers', () => {
  assert.equal(retiredReferences(`fetch('${RETIRED_PREFIX}/rules')`).length, 1);
  assert.equal(retiredReferences(`startsWith('${RETIRED_PREFIX}')`).length, 1);
  assert.equal(retiredReferences('fetch(`' + RETIRED_PREFIX + '/gaps/${id}`)').length, 1);
  assert.equal(retiredReferences('the schema v1 and the field v10 and /v2/gaps').length, 0);
});

test('generated and foreign directories are not read', async () => {
  const root = await tree({ 'dist/client/app.js': `fetch('${RETIRED_PREFIX}/gaps')\n`, 'node_modules/x/index.js': `fetch('${RETIRED_PREFIX}/gaps')\n`, 'src/App.jsx': 'ok\n' });
  try {
    const result = await findings(root);
    assert.equal(result.checked, 1);
    assert.deepEqual(result.findings, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the application itself names no retired path (the gate on the real tree)', async () => {
  const result = await findings();
  assert.ok(result.checked > 50, `the gate read ${result.checked} files`);
  assert.deepEqual(result.findings, [], result.findings.map((item) => `${item.file}:${item.line}`).join('\n'));
});
