// SPDX-License-Identifier: Apache-2.0
//
// The syntactic forms in which this repository states a deployable or publishable version identity, and the derived
// exemptions for historical records. One definition, used by two scripts that must never disagree about what a version
// declaration is: `version-coherence-gate.mjs` (reads them and fails on a stale one) and `scripts/release/bump-version.mjs`
// (rewrites them). See the gate for the reasoning behind each form and each exemption.

export const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?`;
export const OWN_NAMESPACE = String.raw`(?:ghcr\.io|docker\.io)/(?:open-ppwr|openppwr)`;
const OWN_REPOSITORY = String.raw`${OWN_NAMESPACE}/openppwr`;
// A trailing `-<hex>` is a local build tag naming one commit's image — `openppwr:0.2.0-beta.1-9faeb00` is
// a specific artefact that was built, not a reference anybody would deploy today, and every occurrence of
// one is a provenance record.
const NOT_A_BUILD_TAG = String.raw`(?![-.\w])`;
export const CONSTRUCTS = [
  // Only a workspace `package.json`. A lockfile's `"version"` fields are overwhelmingly third-party, and
  // the workspace entries inside it are compared structurally above rather than by text.
  ['manifest version field', new RegExp(String.raw`"version"\s*:\s*"(${SEMVER})"`, 'gu'), (path) => /(?:^|\/)package\.json$/u.test(path)],
  ['workspace dependency range', new RegExp(String.raw`"@openppwr/[a-z-]+"\s*:\s*"(${SEMVER})"`, 'gu'), () => true],
  ['build argument', new RegExp(String.raw`OPENPPWR_VERSION[:=]\s*"?(${SEMVER})`, 'gu'), () => true],
  ['release tag variable', new RegExp(String.raw`OPENPPWR_RELEASE_TAG:\s*v(${SEMVER})`, 'gu'), () => true],
  // The repository is named, not just the image: `ghcr.io/example/openppwr:0.9.0` is the installer
  // validator's synthetic fixture and names no release of this product.
  ['image variable', new RegExp(String.raw`OPENPPWR_IMAGE[:=]\s*(?:${OWN_NAMESPACE}/)?openppwr:(${SEMVER})${NOT_A_BUILD_TAG}`, 'gu'), () => true],
  ['registry image reference', new RegExp(String.raw`${OWN_REPOSITORY}:(${SEMVER})${NOT_A_BUILD_TAG}`, 'gu'), () => true],
  ['image metadata tag', new RegExp(String.raw`type=raw,value=(${SEMVER})`, 'gu'), () => true],
  ['portal build command', new RegExp(String.raw`docker build -t openppwr:(${SEMVER})${NOT_A_BUILD_TAG}`, 'gu'), () => true],
  ['portal validated version', new RegExp(String.raw`DOCS_LAST_VALIDATED\s*=\s*'(${SEMVER})'`, 'gu'), () => true],
  ['release archive name', new RegExp(String.raw`openppwr-(${SEMVER})\.tar\.gz`, 'gu'), () => true],
  ['SBOM artefact name', new RegExp(String.raw`openppwr-(${SEMVER})\.(?:spdx|cyclonedx)\.json`, 'gu'), () => true],
  // The facts the documentation portal prints (`apps/web/src/release-info.js`) and the status line of the README.
  ['release facts version', new RegExp(String.raw`^\s*version:\s*'(${SEMVER})',?\s*$`, 'gmu'), (path) => path === 'apps/web/src/release-info.js'],
  ['README current status', new RegExp(String.raw`Current status: Community (${SEMVER})`, 'gu'), (path) => path === 'README.md'],
  ['release workflow concurrency group', new RegExp(String.raw`group:\s*community-image-(${SEMVER})`, 'gu'), (path) => path === '.github/workflows/release-image.yml'],
  ['release workflow artefact name', new RegExp(String.raw`name:\s*openppwr-(${SEMVER})-(?:supply-chain|dockerhub-mirror|dockerhub-mirror-failure|release-evidence)\b`, 'gu'), (path) => path === '.github/workflows/release-image.yml'],
  ['contract verified-against fact', new RegExp(String.raw`\|\s*Verified against version\s*\|\s*\x60(${SEMVER})\x60`, 'gu'), () => true],
];

const DATE_STAMP = /(?:^|[^0-9])(?:20\d{6}|20\d{2}-\d{2}-\d{2})(?:[^0-9]|$)/u;
const RECORD_HEAD_LINES = 40;

export function isDerivedExemption(path, text) {
  const segments = path.split('/');
  const basename = segments.at(-1);
  // 1. The file's own name carries a version.
  if (new RegExp(String.raw`(?:^|[_-])${SEMVER}(?:[_.-]|$)`, 'u').test(basename)) return 'named after a version';
  // The same with underscores in place of dots (`PUBLIC_RELEASE_MANIFEST_1_0_0.json`): a record of that release, written
  // when a later release gets a manifest of its own and the earlier one stays in the repository as history.
  if (/(?:^|[_-])\d+_\d+_\d+(?:[_.-]|$)/u.test(basename)) return 'named after a version';
  // 2. A path segment — directory or file — is a date stamp.
  if (segments.some((segment) => DATE_STAMP.test(segment))) return 'dated record path';
  // 3. A test file's literals are inputs to assertions.
  if (/\.test\.(?:mjs|js|cjs)$/u.test(basename)) return 'test fixture';
  // 4. The document pins itself to one past moment in its own head matter. Prose documents only: a
  // forty-character hexadecimal string near the top of a workflow is an action pinned to a commit, which
  // is the opposite of a historical record, and exempting `release-image.yml` on that basis would have
  // removed the single most important file from the scan.
  if (!basename.endsWith('.md')) return null;
  const head = text.split('\n').slice(0, RECORD_HEAD_LINES).join('\n');
  if (/\b[0-9a-f]{40}\b/u.test(head)) return 'record pinned to a commit';
  if (/\bSUPERSEDED\b/u.test(head)) return 'self-declared superseded';
  if (/\b(?:Built|Run|Prepared|Generated|Date:|Executed)\b[^\n]{0,40}20\d{2}-\d{2}-\d{2}/u.test(head)) return 'dated record';
  // An evidence record states its date in a table row.
  if (/\|\s*Date\s*\|\s*20\d{2}-\d{2}-\d{2}/u.test(head)) return 'dated record';
  return null;
}

