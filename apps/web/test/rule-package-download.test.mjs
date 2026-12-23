// SPDX-License-Identifier: Apache-2.0
//
// The K1 rule package offered for download is the repository file, byte for byte, generated at build time from one
// source; the picker reads files within the limit the API enforces; and the screen says the package is a draft that
// is not installed by default.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportRulePackage, SOURCE } from '../scripts/export-rule-package.mjs';

const { readRulePackageFile, RULE_PACKAGE_DOWNLOAD, RULE_PACKAGE_MAX_BYTES } = await import('../src/rule-package-download.js');
const { translate, SUPPORTED_LOCALES } = await import('../src/i18n.js');

test('the generated copy equals the single source byte for byte', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openppwr-rulepack-'));
  try {
    const target = join(dir, 'rule-packages', 'ppwr-k1-rule-package.json');
    const result = await exportRulePackage({ target });
    assert.equal(result.copied, true);
    assert.deepEqual(await readFile(target), await readFile(SOURCE));
    assert.equal(RULE_PACKAGE_DOWNLOAD.href, '/rule-packages/ppwr-k1-rule-package.json');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a missing source is a stated skip, and a failure where the build requires the package', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openppwr-rulepack-'));
  try {
    const missing = join(dir, 'absent.json');
    const target = join(dir, 'out', 'x.json');
    const quiet = await exportRulePackage({ source: missing, target, required: false });
    assert.equal(quiet.copied, false);
    await assert.rejects(exportRulePackage({ source: missing, target, required: true }), /RULE_PACKAGE_EXPORT_FAILED/u);
    const notAPackage = join(dir, 'other.json');
    await writeFile(notAPackage, '{"hello":1}');
    await assert.rejects(exportRulePackage({ source: notAPackage, target, required: false }), /not a rule package/u);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the file picker reads text within the limit and refuses the rest with a reason', async () => {
  const good = { size: 12, text: async () => '{"a":1}' };
  assert.deepEqual(await readRulePackageFile(good), { ok: true, text: '{"a":1}', bytes: 12 });
  assert.deepEqual(await readRulePackageFile({ size: RULE_PACKAGE_MAX_BYTES + 1, text: async () => 'x' }), { ok: false, reason: 'too-large' });
  assert.deepEqual(await readRulePackageFile({ size: 3, text: async () => { throw new Error('x'); } }), { ok: false, reason: 'unreadable' });
  assert.deepEqual(await readRulePackageFile({ size: 3, text: async () => '   ' }), { ok: false, reason: 'unreadable' });
  assert.deepEqual(await readRulePackageFile(null), { ok: false, reason: 'unreadable' });
});

test('the draft status and the no-guarantee caveat are stated in all three languages', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const text = translate(locale, 'rulePackDraft');
    assert.notEqual(text, 'rulePackDraft');
    assert.match(text, locale === 'en' ? /draft/iu : locale === 'pl' ? /robocz/iu : /Entwurf/u);
    assert.match(text, locale === 'en' ? /not a guarantee/u : locale === 'pl' ? /nie gwarancja/u : /keine Konformitätsgarantie/u);
  }
});
