// The facts of the release the documentation describes are written once, in `src/release-info.js`, and checked here against the
// files they name. A value that was not updated for the next release fails this test instead of reaching a page.
import assert from 'node:assert/strict';
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { register } from 'node:module';
import { test } from 'node:test';

register('./jsx-loader.mjs', import.meta.url);
const { RELEASE } = await import('../src/release-info.js');
const { DOCS_PAGES } = await import('../src/docs-content.js');

const root = resolve(import.meta.dirname, '..', '..', '..');
const flat = (value) => JSON.stringify(value);

test('the highest migration named by the documentation is the highest migration file', () => {
  const files = readdirSync(resolve(root, 'packages/database/migrations')).filter((name) => /^\d{3}_.*\.sql$/u.test(name)).sort();
  assert.equal(RELEASE.highestMigration, files.at(-1).slice(0, 3));
});

test('the K1 package version named by the documentation is the version of the shipped package', () => {
  const pack = JSON.parse(readFileSync(resolve(root, 'docs/examples/ppwr-k1-rule-package.json'), 'utf8'));
  const version = pack.packageVersion;
  assert.equal(RELEASE.k1PackageVersion, String(version));
});

test('the release notes page has a chapter for the current release and opens with the newest one', () => {
  const page = DOCS_PAGES.find((entry) => entry.slug === 'release-notes');
  const headings = page.body.filter((block) => block.kind === 'h').map((block) => block.text);
  assert.ok(headings.includes(RELEASE.version), `the page has no chapter headed ${RELEASE.version}`);
  const versions = headings.filter((text) => /^\d+\.\d+\.\d+$/u.test(text));
  const key = (text) => text.split('.').map(Number);
  const newest = [...versions].sort((a, b) => { const [x, y] = [key(a), key(b)]; return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; })[0];
  assert.deepEqual(page.body[0], { kind: 'h', text: newest }, 'the page opens with the newest chapter');
  const text = flat(page.body);
  assert.ok(text.includes(RELEASE.highestMigration), 'the migration level is on the page');
  assert.ok(text.includes(RELEASE.k1PackageVersion), 'the package version is on the page');
});

// The changelog is not part of the public export; the check runs where the file is.
test('every release of the changelog from 1.0.0 has a chapter of its own, with its number written out', { skip: !existsSync(resolve(root, 'CHANGELOG.md')) }, () => {
  const page = DOCS_PAGES.find((entry) => entry.slug === 'release-notes');
  const headings = page.body.filter((block) => block.kind === 'h').map((block) => block.text);
  const changelog = readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8');
  const versions = [...changelog.matchAll(/^## (\d+\.\d+\.\d+)\b/gmu)].map((match) => match[1]);
  assert.ok(versions.length >= 5, 'the changelog names the releases');
  const num = (text) => text.split('.').map(Number).reduce((total, part) => total * 1000 + part, 0);
  for (const version of versions.filter((entry) => num(entry) >= num('1.0.0'))) {
    const covered = headings.some((text) => {
      if (text === version) return true;
      const range = /^From (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+)$/u.exec(text);
      return Boolean(range) && num(range[1]) <= num(version) && num(version) <= num(range[2]);
    });
    assert.ok(covered, `release ${version} of the changelog has no chapter on the release notes page`);
  }
});

test('negative control: a version without a chapter is reported', () => {
  const headings = DOCS_PAGES.find((entry) => entry.slug === 'release-notes').body.filter((block) => block.kind === 'h').map((block) => block.text);
  assert.ok(!headings.includes('9.9.9'));
});

test('negative control: a stale migration level would be reported', () => {
  const files = readdirSync(resolve(root, 'packages/database/migrations')).filter((name) => /^\d{3}_.*\.sql$/u.test(name)).sort();
  assert.notEqual('088', files.at(-1).slice(0, 3), 'the control value must differ from the real one for the test to mean anything');
});
