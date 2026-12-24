// SPDX-License-Identifier: Apache-2.0
//
// The fingerprint of the checksum manifest at the archive download (`ManifestAnchor.jsx`): the command carries both fingerprints, the screen
// reads the field from both answers that hold it, the texts exist in three languages, and a screen without the field shows nothing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verifyCommand } from '../src/manifest-anchor-logic.js';
import { v2Copy } from '../src/v2-copy.js';

const SNAPSHOT = 'a'.repeat(64);
const MANIFEST = 'b'.repeat(64);
const read = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');

test('the command names both fingerprints; without the snapshot one only the manifest, and never an empty value', () => {
  const full = verifyCommand({ snapshotSha256: SNAPSHOT, manifestSha256: MANIFEST });
  assert.match(full, new RegExp(`--snapshot-sha256 ${SNAPSHOT} --manifest-sha256 ${MANIFEST}$`, 'u'));
  const partial = verifyCommand({ snapshotSha256: null, manifestSha256: MANIFEST });
  assert.ok(!partial.includes('--snapshot-sha256'));
  assert.ok(partial.endsWith(`--manifest-sha256 ${MANIFEST}`));
});

test('every text of the panel exists in English, Polish and German and none claims compliance', () => {
  for (const key of ['manifestTitle', 'manifestPurpose', 'manifestKeepApart', 'manifestCopy', 'manifestCopied', 'manifestCheckTitle']) {
    for (const locale of ['en', 'pl', 'de']) {
      assert.ok(v2Copy[locale][key]?.length > 0, `${key} in ${locale}`);
      assert.ok(!/complies|zgodn|konform/iu.test(v2Copy[locale][key]), `${key} in ${locale} makes no compliance statement`);
    }
  }
});

test('the screen takes the fingerprint from the answer of the generation and from the list of snapshots, and clears it on reset', () => {
  const app = read('App.jsx');
  assert.match(app, /latest\?\.manifestSha256\?\{snapshotSha256:latest\.snapshotSha256\|\|null,manifestSha256:latest\.manifestSha256\}:null/u);
  assert.match(app, /result\.manifestSha256\?\{snapshotSha256:result\.snapshotSha256\|\|null,manifestSha256:result\.manifestSha256\}:null/u);
  assert.match(app, /<ManifestAnchor t=\{t\} anchor=\{anchor\}\/>/u);
  assert.match(app, /setAnchor\(null\);setPayload/u);
  // Control: a panel without the field renders nothing.
  assert.match(read('ManifestAnchor.jsx'), /if \(!anchor \|\| !anchor\.manifestSha256\) return null;/u);
});
