// SPDX-License-Identifier: Apache-2.0
//
// The facts of the release the documentation describes, in one place.
//
// The release notes page, the upgrade note and the examples in the quickstart name the current version, the previous public release,
// the highest database migration and the version of the K1 rule package. Each was typed by hand where it was used, and a number that
// is typed in four places is wrong in one of them by the next release. They are written here and nowhere else.
// `test/release-info.test.mjs` compares the migration and the package version with the files they name, so a value that was
// not updated fails a test instead of reaching a page.
//
// `DOCS_LAST_VALIDATED` in `docs-content.js` stays a literal line: `scripts/validation/version-coherence-gate.mjs` matches it against the
// version in package.json and changes with the version bump, not before.

export const RELEASE = Object.freeze({
  version: '2.3.0',
  previous: '2.1.0',
  previousMigration: '129',
  highestMigration: '134',
  k1PackageVersion: '2026.12.14',
});
