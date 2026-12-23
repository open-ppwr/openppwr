// Review R1 W6 and R1b N7: every passage the package puts in double quotation marks is a quotation of Regulation (EU) 2025/40, and is compared with the text.
//
// Rules of the check, all of them exercised below:
//   * both the straight quotation mark (") and the typographic ones (U+201C, U+201D, U+201E) open and close a quotation;
//   * a passage shorter than MIN_QUOTE_CHARS characters (after normalisation) is a word or a term, not a quotation, and is not compared. The
//     threshold is 12: "all", "appropriate" or "shall" are not tested, "shall not exceed" is;
//   * there is NO filter for the product's own words: a passage that is not in the text fails, whatever it says ("rule", "input", "fail", "pass");
//   * the product's own prose must not use quotation marks as quotes: a rule version younger than 1.2.0 whose passage is not in the text fails.
//     Only the 35 rule versions released with 1.2.0 (fixture `fixtures/rules-1.2.0.json`) may carry such a passage, because they cannot be
//     changed; each is acknowledged by hash in `docs/examples/verified-quotes.json` under `notQuotations`;
//   * each sourceReference has an even number of double quotation marks, so that a stray mark cannot pair the wrong way round.
//
// With the source text present (`OPENPPWR_REGULATION_TEXT`, not versioned) each passage must occur in it. Without it, each passage must be on
// the versioned list `docs/examples/verified-quotes.json` of hashes of passages verified against the text. A new or changed quotation cannot be
// added unchecked. `UPDATE_VERIFIED_QUOTES=1 node --test packages/rule-packages/test/quotes.test.mjs` (source present) rewrites the list.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const packagePath = `${root}docs/examples/ppwr-k1-rule-package.json`;
const listPath = `${root}docs/examples/verified-quotes.json`;
const sourcePath = process.env.OPENPPWR_REGULATION_TEXT || join(root, '_robocze', 'ppwr-2025-40-en.txt');
const releasedPath = fileURLToPath(new URL('./fixtures/rules-1.2.0.json', import.meta.url));

export const MIN_QUOTE_CHARS = 12;
const DOUBLE_MARKS = /[\u201c\u201d\u201e\u201f"]/gu;

const normalise = (text) => text
  .replace(/[\u00a0\u2009\u202f]/gu, ' ').replace(/[\u2018\u2019]/gu, "'").replace(DOUBLE_MARKS, '"')
  .replace(/\s+/gu, ' ').trim().toLowerCase();
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 24);

// The passages in double quotation marks of one text, split at the author's insertions in square brackets, normalised, and without the ones
// shorter than the threshold.
export function quotedPassages(text, minChars = MIN_QUOTE_CHARS) {
  const straight = text.replace(DOUBLE_MARKS, '"');
  const out = [];
  for (const match of straight.matchAll(/"([^"]+)"/gu)) {
    for (const part of match[1].split(/\[[^\]]*\]/u)) {
      const passage = normalise(part).replace(/^[\s,;:.)]+|[\s,;:.(]+$/gu, '');
      if (passage.length >= minChars) out.push(passage);
    }
  }
  return out;
}

const released = new Set(JSON.parse(readFileSync(releasedPath, 'utf8')).map((rule) => `${rule.ruleId}@${rule.version}`));

function fragments() {
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
  const found = new Map();
  for (const rule of pkg.rules) {
    const key = `${rule.ruleId}@${rule.version}`;
    for (const text of quotedPassages(rule.sourceReference)) {
      if (!found.has(text)) found.set(text, []);
      found.get(text).push(key);
    }
  }
  return found;
}

test('the extractor reads straight and typographic quotation marks, ignores insertions in brackets and short terms, and has no filter for own words', () => {
  assert.deepEqual(quotedPassages('see "shall not exceed 100 mg/kg" here'), ['shall not exceed 100 mg/kg']);
  assert.deepEqual(quotedPassages('see \u201cshall not exceed 100 mg/kg\u201d here'), ['shall not exceed 100 mg/kg'], 'typographic marks');
  assert.deepEqual(quotedPassages('see \u201eshall not exceed 100 mg/kg\u201c here'), ['shall not exceed 100 mg/kg'], 'German marks');
  assert.deepEqual(quotedPassages('"shall apply [in this Regulation] from the date it enters into force"'), ['from the date it enters into force'], 'bracket insertions split the passage; the 11-character part is below the threshold');
  assert.deepEqual(quotedPassages('the word "all" and "appropriate" are terms'), [], 'below the threshold');
  assert.equal(MIN_QUOTE_CHARS, 12);
  assert.deepEqual(quotedPassages('"shall not exceed" is tested'), ['shall not exceed'], 'at the threshold and above');
  for (const own of ['the rule gives fail when the input is unknown', 'this version reads the snapshot', 'derived.something passes the rule']) {
    assert.deepEqual(quotedPassages(`"${own}"`), [own], `own words are not skipped: ${own}`);
  }
});

test('every sourceReference has an even number of double quotation marks', () => {
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
  const odd = pkg.rules.filter((rule) => (rule.sourceReference.replace(DOUBLE_MARKS, '"').match(/"/gu) ?? []).length % 2 !== 0).map((rule) => `${rule.ruleId}@${rule.version}`);
  assert.deepEqual(odd.filter((key) => !released.has(key)), [], 'an unpaired quotation mark in a rule version younger than 1.2.0');
});

test('every quotation in the rule package is in Regulation (EU) 2025/40, or on the list of verified quotations', () => {
  const found = fragments();
  assert.ok(found.size > 60, `the extractor found ${found.size} passages; it must find the quotations of the package`);
  const list = JSON.parse(readFileSync(listPath, 'utf8'));
  const acknowledged = new Set(list.notQuotations);
  const fromReleasedOnly = (rules) => rules.every((key) => released.has(key));
  if (existsSync(sourcePath)) {
    const source = normalise(readFileSync(sourcePath, 'utf8'));
    const verified = []; const notQuotations = [];
    for (const [text] of found) (source.includes(text) ? verified : notQuotations).push(hash(text));
    if (process.env.UPDATE_VERIFIED_QUOTES === '1') {
      writeFileSync(listPath, `${JSON.stringify({ source: 'Regulation (EU) 2025/40, Official Journal L, 22.1.2025, English text', minQuoteChars: MIN_QUOTE_CHARS, verified: verified.sort(), notQuotations: notQuotations.sort() }, null, 2)}\n`);
      return;
    }
    const missing = [...found].filter(([text]) => !source.includes(text));
    // A passage that is not in the text may stand only in a version released with 1.2.0, and only if it is acknowledged by hash.
    assert.deepEqual(missing.filter(([text, rules]) => !(fromReleasedOnly(rules) && acknowledged.has(hash(text)))).map(([text, rules]) => `${rules[0]}: ${text.slice(0, 120)}`), [],
      'a passage in double quotes is not in the text (own prose must not use quotation marks as quotes; only versions released with 1.2.0 are acknowledged)');
    assert.deepEqual(missing.filter(([text]) => !acknowledged.has(hash(text))), [], 'every passage that is not in the text is acknowledged');
    return;
  }
  const known = new Set([...list.verified, ...list.notQuotations]);
  const unknown = [...found].filter(([text]) => !known.has(hash(text)));
  assert.deepEqual(unknown.map(([text, rules]) => `${rules[0]}: ${text.slice(0, 120)}`), [], 'a passage is on no list of verified quotations (the source text is not present to check it)');
  for (const [text, rules] of found) if (acknowledged.has(hash(text))) assert.ok(rules.every((key) => released.has(key)), `acknowledged passage used by a version younger than 1.2.0: ${rules.join(', ')}`);
});

test('NEGATIVE CONTROL: an invented passage and a passage of own prose in quotation marks are both detected', () => {
  const source = normalise(existsSync(sourcePath) ? readFileSync(sourcePath, 'utf8') : 'packaging shall be marked with a clear and unambiguous label');
  const invented = quotedPassages('the text says "packaging must glow in the dark at night"');
  assert.equal(invented.length, 1);
  assert.ok(!source.includes(invented[0]), 'an invented passage is not in the text');
  const own = quotedPassages('the rule is "unknown when the input is missing"');
  assert.ok(!source.includes(own[0]), 'a passage of own prose is not in the text and is no longer filtered out');
});

test('the invented Article 24(4) wording of the earlier package is absent and the literal text is present', () => {
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
  const rule = pkg.rules.find((candidate) => candidate.ruleId === 'PPWR-ART24-4-EMPTY-SPACE-MINIMUM-NECESSARY');
  assert.ok(!/integrity of the packaging and the handling/u.test(rule.sourceReference));
  assert.ok(rule.sourceReference.includes('reduced to the minimum necessary for ensuring the packaging functionality, including product protection'));
});
