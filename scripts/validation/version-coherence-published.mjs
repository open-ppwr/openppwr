// SPDX-License-Identifier: Apache-2.0
//
// Which earlier release a current document may name without failing the version-coherence gate.
//
// A current document may state, in its head matter, that one particular earlier release was published on a
// date ("Community `1.0.0` was publicly released on 2026-08-02"). That sentence is a fact about that release, so
// the registry references that go with it name that release's version. It does NOT make the whole document a
// historical record: the document stays under the scan, and only the version(s) named within three lines of such
// a dated statement are accepted. A stale reference to any other version still fails.

const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?`;
export const HEAD_LINES = 40;
const DATED_STATEMENT = /\b(?:published|released|live as of)\b[^\n]{0,60}20\d{2}-\d{2}-\d{2}|20\d{2}-\d{2}-\d{2}[^\n]{0,20}\b(?:published|released)\b/iu;

export function publishedVersionsNamedInHead(path, text) {
  if (!path.endsWith('.md')) return new Set();
  const lines = text.split('\n').slice(0, HEAD_LINES);
  const named = new Set();
  lines.forEach((line, index) => {
    if (!DATED_STATEMENT.test(line)) return;
    for (const near of lines.slice(Math.max(0, index - 3), index + 4)) {
      for (const match of near.matchAll(new RegExp(SEMVER, 'gu'))) named.add(match[0]);
    }
  });
  return named;
}
