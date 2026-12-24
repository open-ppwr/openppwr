// SPDX-License-Identifier: Apache-2.0
//
// The K1 rule package as a download from the workbench, and the limits of the file picker that loads it.
//
// The file is generated at build time from `docs/examples/ppwr-k1-rule-package.json` by
// `scripts/export-rule-package.mjs`; there is no second hand-kept copy, and `test/rule-package-download.test.mjs`
// compares bytes. It is not installed by default: a person downloads it, reads it and loads it deliberately.

export const RULE_PACKAGE_DOWNLOAD = Object.freeze({
  href: '/rule-packages/ppwr-k1-rule-package.json',
  filename: 'ppwr-k1-rule-package.json',
});

// The same K1 rules in format 2 (rules per packaging, per packaging on a market, per operator and per plant in a year).
export const RULE_PACKAGE_2_DOWNLOAD = Object.freeze({
  href: '/rule-packages/ppwr-k1-rule-package-2.json',
  filename: 'ppwr-k1-rule-package-2.json',
});

// The demonstration packages are in format 2: they read the packaging level, the reusable flag and the recycled share worked out from the bill of
// materials, which is what a file of version 2 states. (The package of format 1 stays in the repository for an installation upgraded from 1.4.0.)
export const DEMONSTRATION_PACKAGE_DOWNLOAD = Object.freeze({
  href: '/rule-packages/demonstration-rule-package-2.json',
  filename: 'demonstration-rule-package-2.json',
});

// The one rule of the guided demonstration (20 / 1 / 1 / 10, then 22 / 0 / 0 / 10).
export const GUIDE_RULE_DOWNLOAD = Object.freeze({
  href: '/rule-packages/demonstration-guide-rule-package.json',
  filename: 'demonstration-guide-rule-package.json',
});

// What `POST /v2/rule-packages` accepts (`express.json({ limit: '2mb' })`). A larger file is refused here with a
// sentence instead of by the server with a status code.
export const RULE_PACKAGE_MAX_BYTES = 2 * 1024 * 1024;

// Reads a chosen file as text for the payload box. Returns `{ ok, text, bytes }` or `{ ok: false, reason }` with
// `reason` one of `too-large`, `unreadable`. The content is not interpreted here: the API validates it.
export async function readRulePackageFile(file, limit = RULE_PACKAGE_MAX_BYTES) {
  if (!file) return { ok: false, reason: 'unreadable' };
  if (file.size > limit) return { ok: false, reason: 'too-large' };
  try {
    const text = await file.text();
    if (typeof text !== 'string' || text.trim() === '') return { ok: false, reason: 'unreadable' };
    return { ok: true, text, bytes: file.size };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
}
