// SPDX-License-Identifier: Apache-2.0
//
// Builds the K1 rule package in format `rule-package-2` (`docs/examples/ppwr-k1-rule-package-2.json`) from three sources:
//
//   1. the K1 package of format 1 (`docs/examples/ppwr-k1-rule-package.json`), which stays byte for byte as it is: every rule version of it is carried over
//      about the subject `packaging`, with the same deciding content (the same checks, conditions, inputs and thresholds);
//   2. the rules about a producer (`docs/examples/fragments/ppwr-k1-producer-subjects.json`);
//   3. the rules about a packaging on a market and about a plant in a year (`docs/examples/fragments/ppwr-k1-market-plant-subjects.json`);
//   4. the rules that read the records of migrations 120 to 123 (`docs/examples/fragments/ppwr-k1-declared-records.json`).
//   5. the rules that read a finding from the record beside a statement (`docs/examples/fragments/ppwr-k1-record-findings-2.1.json`);
//   6. the version of the Article 15(8) rule that counts the findings of every subject of a packaging (`docs/examples/fragments/ppwr-k1-corrective-measures-2.1.json`).
//
// A rule version of the package of format 1 that scopes by `packagingTypes` has no counterpart in format 2 (the successor is `packagingLevels`, a different
// field of the packaging) and is therefore not carried over; the fragment holds a new version of each such rule with the scope by level. The versions left
// out are listed by `packagingTypesLeftOut`.
//
// Usage:  node scripts/release/build-k1-rule-package-2.mjs [--check]
//   without a flag the file is written; with --check the file is compared and the exit code is 1 when it differs from what the sources give.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateRulePackage } from '@openppwr/rule-packages';
import { decidingContent } from '../../apps/api/src/rule-service.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SOURCE_V1 = join(root, 'docs', 'examples', 'ppwr-k1-rule-package.json');
export const FRAGMENTS = Object.freeze([
  join(root, 'docs', 'examples', 'fragments', 'ppwr-k1-producer-subjects.json'),
  join(root, 'docs', 'examples', 'fragments', 'ppwr-k1-market-plant-subjects.json'),
  join(root, 'docs', 'examples', 'fragments', 'ppwr-k1-declared-records.json'),
  join(root, 'docs', 'examples', 'fragments', 'ppwr-k1-record-findings-2.1.json'),
  join(root, 'docs', 'examples', 'fragments', 'ppwr-k1-corrective-measures-2.1.json'),
]);
export const TARGET_V2 = join(root, 'docs', 'examples', 'ppwr-k1-rule-package-2.json');
export const PACKAGE_VERSION_V2 = '2026.12.25-format-2';
export const ISSUED_AT_V2 = '2026-12-25T00:00:00.000Z';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const key = (rule) => `${rule.ruleId}@${rule.version}`;

/** The rule of format 1 as a rule of format 2 about the subject `packaging`; null when its scope by type has no counterpart. */
export function carryOver(rule) {
  const { applicability = {}, ...rest } = rule;
  const { packagingTypes = [], ...scope } = applicability;
  if (packagingTypes.length > 0) return null;
  return { ruleId: rest.ruleId, version: rest.version, subjectKind: 'packaging', ...Object.fromEntries(Object.entries(rest).filter(([name]) => name !== 'ruleId' && name !== 'version')), applicability: scope };
}

// A rule version that is in both packages is ONE version: the installation that has format 1 refuses (RULE_VERSION_IMMUTABLE) a version whose deciding
// content differs. The comparison is the one the loader makes (`decidingContent`, after validation), over every version in both packages, not a sample.
// A version of format 1 that is not carried over must not come back under the same number in a fragment either.
export function assertNoVersionChanged(v1Rules, v2Rules) {
  const before = new Map(validateRulePackage({ ...read(SOURCE_V1), rules: v1Rules }).rules.map((rule) => [key(rule), rule]));
  const after = validateRulePackage({ ...read(SOURCE_V1), schemaVersion: 'rule-package-2', rules: v2Rules }).rules;
  let shared = 0;
  for (const rule of after) {
    const old = before.get(key(rule));
    if (!old) continue;
    shared += 1;
    if (decidingContent(old) !== decidingContent(rule)) throw new Error(`The rule version ${key(rule)} is in both packages with different content; a released version is immutable: give the changed rule a new version number.`);
  }
  return shared;
}

export function buildK1RulePackage2() {
  const v1 = read(SOURCE_V1);
  const carried = [];
  const leftOut = [];
  for (const rule of v1.rules) {
    const converted = carryOver(rule);
    if (converted === null) leftOut.push(key(rule)); else carried.push(converted);
  }
  const rules = [...carried];
  const seen = new Set(rules.map(key));
  for (const path of FRAGMENTS) {
    for (const rule of read(path).rules) {
      if (seen.has(key(rule))) throw new Error(`The rule version ${key(rule)} is in the package of format 1 and in a fragment.`);
      seen.add(key(rule));
      rules.push(rule);
    }
  }
  const sharedVersions = assertNoVersionChanged(v1.rules, rules);
  const document = {
    schemaVersion: 'rule-package-2', packageId: v1.packageId, packageVersion: PACKAGE_VERSION_V2, issuer: v1.issuer, issuedAt: ISSUED_AT_V2, jurisdiction: v1.jurisdiction, rules,
  };
  return { document, sharedVersions, packagingTypesLeftOut: leftOut, text: `${JSON.stringify(document, null, 2)}\n` };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { text, document, packagingTypesLeftOut } = buildK1RulePackage2();
  if (process.argv.includes('--check')) {
    const same = existsSync(TARGET_V2) && readFileSync(TARGET_V2, 'utf8') === text;
    console.log(same ? `OK ${TARGET_V2} is what the sources give (${document.rules.length} rule versions).` : `DIFFERENT ${TARGET_V2} is not what the sources give; run the script without --check.`);
    process.exit(same ? 0 : 1);
  }
  writeFileSync(TARGET_V2, text);
  console.log(`wrote ${TARGET_V2}: ${document.rules.length} rule versions; left out for the scope by type: ${packagingTypesLeftOut.join(', ')}`);
}
