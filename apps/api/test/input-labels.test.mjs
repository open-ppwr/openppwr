import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { INPUT_LABELS, inputLabel, localizedMissingInputs } from '../src/input-labels.mjs';

const FORBIDDEN = /complian|conform|zgodn|niezgodn|konform|rechtswidrig|illegal|unlawful/iu;
const pack = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url)), 'utf8'));

const declared = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/fragments/ppwr-k1-declared-records.json', import.meta.url)), 'utf8'));

const corrective = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/fragments/ppwr-k1-corrective-measures-2.1.json', import.meta.url)), 'utf8'));

test('every label has EN, PL and DE text, names a record and gives no verdict', () => {
  for (const [name, entry] of Object.entries(INPUT_LABELS)) {
    for (const locale of ['en', 'pl', 'de']) {
      assert.ok(typeof entry[locale] === 'string' && entry[locale].length > 15, `${name} ${locale}`);
      assert.ok(!FORBIDDEN.test(entry[locale]), `${name} ${locale}: no word of a verdict`);
    }
  }
});

test('every labelled input is an input some rule of the package requires (no label for a name that does not exist)', () => {
  const required = new Set([...pack.rules, ...declared.rules, ...corrective.rules].flatMap((rule) => rule.requiredInputs));
  assert.deepEqual(Object.keys(INPUT_LABELS).filter((name) => !required.has(name)), []);
});

test('the label follows the language; an unknown code keeps itself; the list form carries both', () => {
  assert.match(inputLabel('derived.recipientsCompleteStated', 'pl'), /art\. 22/u);
  assert.match(inputLabel('derived.recipientsCompleteStated', 'de'), /Artikel 22/u);
  assert.equal(inputLabel('derived.unknownThing', 'pl'), 'derived.unknownThing');
  assert.deepEqual(localizedMissingInputs(['derived.unknownThing', 5], 'en'), [{ name: 'derived.unknownThing', label: 'derived.unknownThing' }]);
  assert.deepEqual(localizedMissingInputs(null, 'en'), []);
});

test('R1c O1: an exceeded metals sum is named beside the missing derogation fact, only when it was recorded', () => {
  const [plain] = localizedMissingInputs(['derived.heavyMetalsLimitSatisfied'], 'en');
  assert.equal(plain.note, undefined);
  const [named] = localizedMissingInputs(['derived.heavyMetalsLimitSatisfied'], 'pl', { metalsSumExceedsLimit: true });
  assert.match(named.note, /przekracza/u);
  assert.ok(!FORBIDDEN.test(named.note));
  assert.equal(localizedMissingInputs(['derived.recipientsCompleteStated'], 'en', { metalsSumExceedsLimit: true })[0].note, undefined, 'only that input');
});
