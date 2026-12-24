// SPDX-License-Identifier: Apache-2.0
//
// A dossier build killed with its process leaves a `.b-XXXXXX` directory in the storage. It is removed at the start of the API and before the next build,
// and only that: not a young one (a build may be running in another process), not another name, not a file, not the target of a link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOSSIER_BUILD_STALE_MS, DOSSIER_BUILD_TIMEOUT_MS, buildDossierIsolated, sweepStaleBuildDirs } from '../src/index.mjs';

const old = new Date(Date.now() - DOSSIER_BUILD_STALE_MS - 60_000);

async function storage() {
  const root = await mkdtemp(join(tmpdir(), 'dossier-sweep-'));
  const left = await mkdtemp(join(root, '.b-'));
  await mkdir(join(left, 'o'));
  await writeFile(join(left, 's.json'), '{}');
  await utimes(left, old, old);
  const young = await mkdtemp(join(root, '.b-'));
  for (const name of ['.b-toolongname', 'evidence', '.cache']) { await mkdir(join(root, name)); await utimes(join(root, name), old, old); }
  await writeFile(join(root, '.b-abcdef'), 'a file of the same name pattern');
  await utimes(join(root, '.b-abcdef'), old, old);
  return { root, left, young };
}

test('the limit is longer than any build may run', () => {
  assert.ok(DOSSIER_BUILD_STALE_MS > DOSSIER_BUILD_TIMEOUT_MS);
});

test('only an old directory of the build name is removed', async () => {
  const { root, left, young } = await storage();
  try {
    const removed = await sweepStaleBuildDirs(root);
    assert.deepEqual(removed, [left.slice(root.length + 1)]);
    const kept = await readdir(root);
    for (const name of [young.slice(root.length + 1), '.b-toolongname', '.b-abcdef', 'evidence', '.cache']) assert.ok(kept.includes(name), `${name} was removed`);
    // Control: with the young one past the limit it goes too.
    assert.deepEqual(await sweepStaleBuildDirs(root, { now: Date.now() + DOSSIER_BUILD_STALE_MS + 60_000 }), [young.slice(root.length + 1)]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a link with the build name is left alone and its target keeps its files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dossier-sweep-'));
  try {
    const target = join(root, 'evidence');
    await mkdir(target);
    await writeFile(join(target, 'kept.txt'), 'x');
    try { await symlink(target, join(root, '.b-linked'), 'junction'); } catch (error) { t.skip(`no link can be made here: ${error.code}`); return; }
    assert.deepEqual(await sweepStaleBuildDirs(root, { now: Date.now() + DOSSIER_BUILD_STALE_MS * 10 }), []);
    assert.deepEqual(await readdir(target), ['kept.txt']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a missing storage is not an error', async () => {
  assert.deepEqual(await sweepStaleBuildDirs(join(tmpdir(), 'no-such-storage-openppwr')), []);
});

test('the next build removes the leftover before it starts, also when that build fails', async () => {
  const { root, left } = await storage();
  try {
    const out = join(root, 'out');
    await mkdir(out);
    await assert.rejects(buildDossierIsolated({ snapshotText: 'not json', outputDir: out, workDir: root }));
    assert.ok(!(await readdir(root)).includes(left.slice(root.length + 1)));
  } finally { await rm(root, { recursive: true, force: true }); }
});
