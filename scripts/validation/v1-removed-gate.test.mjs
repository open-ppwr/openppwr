import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findings } from './v1-removed-gate.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

test('the code of the API, the web server and the worker names no /v1 path outside the 410 program', () => {
  assert.deepEqual(findings(), []);
});

test('the gate fails on a code line that names a /v1 path, and on none of the comments', () => {
  const file = resolve(ROOT, 'apps/api/src/probe.mjs');
  const bad = findings({ files: [file], read: () => "app.get('/v1/packaging', handler);\n" });
  assert.equal(bad.length, 1);
  assert.deepEqual(findings({ files: [file], read: () => "// the old route /v1/packaging\n * /v1/packaging\n" }), []);
  assert.equal(findings({ files: [file], read: () => "const path = `${base}/v1/login`;\n" }).length, 1);
});

test('the gate reads the files it claims to: the exempt table is the only file with many /v1 paths', () => {
  const exempt = resolve(ROOT, 'apps/api/src/v1-removed-table.mjs');
  assert.deepEqual(findings({ files: [exempt], read: () => '["GET", "/v1/x", null]' }), []);
});
