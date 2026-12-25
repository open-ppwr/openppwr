import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const gate = join(dirname(fileURLToPath(import.meta.url)), 'private-names.mjs');

function run(files, names) {
  const root = mkdtempSync(join(tmpdir(), 'private-names-'));
  const list = join(root, '..', `${root.split(/[\\/]/u).pop()}.list`);
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    if (names) writeFileSync(list, names.join('\n'));
    return spawnSync(process.execPath, [gate, root], { encoding: 'utf8', env: { ...process.env, OPENPPWR_PRIVATE_NAMES: list } });
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(list, { force: true });
  }
}

test('a listed name is found as a whole word in the text and in a file name, in any letter case', () => {
  assert.equal(run({ 'a.mjs': 'assert.doesNotMatch(all, /(SAP|Examplecorp)/u);' }, ['examplecorp']).status, 1);
  assert.equal(run({ 'notes_Examplecorp.md': 'nothing' }, ['examplecorp']).status, 1);
});

test('control: a longer word that only contains the name is not a finding', () => {
  assert.equal(run({ 'a.md': 'the Examplecorporation of others' }, ['examplecorp']).status, 0);
});

test('without a list nothing was checked, and that is not a pass', () => {
  assert.equal(run({ 'a.md': 'text' }, null).status, 2);
  assert.equal(run({ 'a.md': 'text' }, ['# only a comment']).status, 2);
});
