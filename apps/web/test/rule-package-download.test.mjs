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
import { exportRulePackage, SOURCE, SOURCE_2, TARGET_2 } from '../scripts/export-rule-package.mjs';

const { readRulePackageFile, RULE_PACKAGE_DOWNLOAD, RULE_PACKAGE_2_DOWNLOAD, RULE_PACKAGE_MAX_BYTES } = await import('../src/rule-package-download.js');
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

test('the package of format 2 is generated from its single source, byte for byte, and is a different file from the package of format 1', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openppwr-rulepack-'));
  try {
    const target = join(dir, 'rule-packages', 'ppwr-k1-rule-package-2.json');
    const result = await exportRulePackage({ source: SOURCE_2, target });
    assert.equal(result.copied, true);
    assert.deepEqual(await readFile(target), await readFile(SOURCE_2));
    assert.equal(JSON.parse(await readFile(target, 'utf8')).schemaVersion, 'rule-package-2');
    assert.equal(JSON.parse(await readFile(SOURCE, 'utf8')).schemaVersion, 'rule-package-1');
    assert.match(TARGET_2, /rule-packages[\\/]ppwr-k1-rule-package-2\.json$/u);
    // control: the copy of one package is not the other
    assert.notDeepEqual(await readFile(target), await readFile(SOURCE));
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

test('the screen offers the package of format 2 next to the package of format 1, with a text in each language that says how it differs', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.equal(RULE_PACKAGE_2_DOWNLOAD.href, '/rule-packages/ppwr-k1-rule-package-2.json');
  assert.notEqual(RULE_PACKAGE_2_DOWNLOAD.href, RULE_PACKAGE_DOWNLOAD.href);
  assert.match(app, /data-testid="rule-pack-2-download" href=\{RULE_PACKAGE_2_DOWNLOAD\.href\}/);
  const copy = await readFile(new URL('../src/results-copy.js', import.meta.url), 'utf8');
  for (const key of ['rulePack2Download', 'rulePack2DownloadHelp']) assert.equal(copy.split(key + ':').length - 1, 3, key + ' in EN, PL and DE');
  const withoutLink = app.replace(/.*rule-pack-2-download.*\n/, '');
  assert.doesNotMatch(withoutLink, /rule-pack-2-download/);
});
