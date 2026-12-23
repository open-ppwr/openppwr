// The facts of the release the documentation describes are written once, in `src/release-info.js`, and checked here against the
// files they name. A value that was not updated for the next release fails this test instead of reaching a page.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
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

test('the release notes page opens with the current release and states its migration', () => {
  const page = DOCS_PAGES.find((entry) => entry.slug === 'release-notes');
  assert.deepEqual(page.body[0], { kind: 'h', text: RELEASE.version });
  const text = flat(page.body);
  assert.ok(text.includes(RELEASE.highestMigration), 'the migration level is on the page');
  assert.ok(text.includes(RELEASE.k1PackageVersion), 'the package version is on the page');
});

test('negative control: a stale migration level would be reported', () => {
  const files = readdirSync(resolve(root, 'packages/database/migrations')).filter((name) => /^\d{3}_.*\.sql$/u.test(name)).sort();
  assert.notEqual('088', files.at(-1).slice(0, 3), 'the control value must differ from the real one for the test to mean anything');
});
