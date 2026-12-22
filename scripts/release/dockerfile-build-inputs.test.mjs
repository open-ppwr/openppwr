import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';

// The image runs `npm run build` on the files the Dockerfile copies, and the quality gate runs it on the whole tree. A
// build script that calls a file outside the copied set therefore passes the gate and fails the image, which is found
// out when a release is built.

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

function scriptsCalledByBuild() {
  const called = new Set();
  for (const group of ['apps', 'packages']) {
    for (const name of readdirSync(new URL(`${group}/`, root))) {
      const manifest = `${group}/${name}/package.json`;
      if (!existsSync(new URL(manifest, root))) continue;
      const scripts = JSON.parse(read(manifest)).scripts ?? {};
      for (const command of [scripts.prebuild, scripts.build, scripts.postbuild]) {
        for (const [, path] of (command ?? '').matchAll(/(\.\.\/\.\.\/[\w./-]+\.mjs)/gu)) called.add(posix.normalize(`${group}/${name}/${path}`));
      }
    }
  }
  return [...called];
}

const copied = (dockerfile) => [...dockerfile.matchAll(/^COPY (?!--from)(.+)$/gmu)].flatMap((match) => match[1].trim().split(/\s+/u).slice(0, -1)).map((path) => path.replace(/^\.\//u, ''));
const missing = (called, sources) => called.filter((path) => !sources.some((source) => path === source || path.startsWith(`${source}/`)));

test('every script a workspace build calls is copied into the image before the build', () => {
  const called = scriptsCalledByBuild();
  assert.ok(called.length >= 1, 'the build scripts must be found');
  assert.deepEqual(missing(called, copied(read('Dockerfile'))), []);
});

test('negative control: a called script the Dockerfile does not copy is reported', () => {
  assert.deepEqual(missing(['scripts/validation/syntax-check.mjs'], copied('COPY apps ./apps\nCOPY scripts/acme ./scripts/acme\n')), ['scripts/validation/syntax-check.mjs']);
  assert.deepEqual(missing(['scripts/acme/a.mjs'], copied('COPY scripts/acme ./scripts/acme\n')), []);
});
