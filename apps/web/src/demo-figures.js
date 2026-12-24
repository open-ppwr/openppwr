// SPDX-License-Identifier: Apache-2.0
//
// The published figures of the whole ACME portfolio (32 packaging records) read by the four demonstration rules, used by the guide
// and the sample file descriptions. They are not typed twice: `test/demo-four-rules.test.mjs` reads the same figures from the API
// test that runs the whole path (`apps/api/test/acme-full-rule-sets.integration.test.mjs`) and fails when they differ, so a change
// of the sample data that moves a number stops here until the guide is corrected on purpose.

export const FOUR_RULES = Object.freeze({
  records: 32,
  results: 128,
  first: Object.freeze({ PASS: 79, FAIL: 3, UNKNOWN: 4, NOT_APPLICABLE: 42 }),
  final: Object.freeze({ PASS: 86, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 42 }),
  // Gaps of the first assessment: packaging reference and rule, and the way a visitor closes it on the screen.
  gaps: Object.freeze([
    Object.freeze({ id: 'ACME-PKG-002', rule: 'DEMO-RECYCLED-SHARE', way: 'materials', value: 'the two materials of the bill of materials' }),
    Object.freeze({ id: 'ACME-PKG-006', rule: 'DEMO-RECYCLED-SHARE', way: 'materials', value: 'the two materials of the bill of materials' }),
    Object.freeze({ id: 'ACME-PKG-007', rule: 'DEMO-MASS-BALANCE', way: 'masterData', value: 'mass 50 g' }),
    Object.freeze({ id: 'ACME-PKG-009', rule: 'DEMO-MASS-BALANCE', way: 'masterData', value: 'mass 14.5 g' }),
    Object.freeze({ id: 'ACME-PKG-015', rule: 'DEMO-EMPTY-SPACE', way: 'masterData', value: 'content volume 1190 cm3' }),
    Object.freeze({ id: 'ACME-PKG-021', rule: 'DEMO-CONTAINMENT', way: 'masterData', value: 'volume 2000 cm3, content volume 1400 cm3' }),
    Object.freeze({ id: 'ACME-PKG-021', rule: 'DEMO-EMPTY-SPACE', way: 'masterData', value: 'volume 2000 cm3, content volume 1400 cm3' }),
  ]),
});
