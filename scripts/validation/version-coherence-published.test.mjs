// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publishedVersionsNamedInHead } from './version-coherence-published.mjs';

const doc = (head) => `${head}\n\nbody`;

test('a dated release statement accepts the version it names and no other', () => {
  const text = doc('# Gates\n\n**Status: Community `1.0.0` was publicly released on 2026-08-02**\nimage ghcr.io/open-ppwr/openppwr:1.0.0');
  const accepted = publishedVersionsNamedInHead('docs/x.md', text);
  assert.ok(accepted.has('1.0.0'));
  assert.ok(!accepted.has('1.1.0'), 'a version the statement does not name stays unaccepted');
  assert.ok(!accepted.has('0.9.0'));
});

test('control: a document without a dated release statement accepts nothing', () => {
  assert.equal(publishedVersionsNamedInHead('docs/x.md', doc('# Install\n\nuse image openppwr:1.0.0')).size, 0);
  assert.equal(publishedVersionsNamedInHead('docs/x.md', doc('# Roadmap\n\nReleased soon, image 1.0.0')).size, 0, 'no date, no acceptance');
});

test('control: only the head and only the lines near the statement count', () => {
  const far = `${'filler\n'.repeat(10)}Published 2026-08-02\n${'filler\n'.repeat(10)}image openppwr:0.9.0`;
  assert.ok(!publishedVersionsNamedInHead('docs/x.md', far).has('0.9.0'), 'more than three lines away');
  const late = `${'filler\n'.repeat(60)}Published 1.0.0 on 2026-08-02`;
  assert.equal(publishedVersionsNamedInHead('docs/x.md', late).size, 0, 'beyond the head matter');
  assert.equal(publishedVersionsNamedInHead('scripts/x.mjs', 'Published 1.0.0 on 2026-08-02').size, 0, 'prose documents only');
});
