import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { errorMessage, errorMessageCodes, errorMessageTemplate, supportedErrorLocales } from '../src/error-messages.mjs';
import { localizedTrace } from '../src/dossier-service.mjs';

const LOCALES = ['en', 'pl', 'de'];
const SERVICE = new URL('../src/operator-service.mjs', import.meta.url);
const PACKAGE = new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url);

async function operatorCodes() {
  const source = await readFile(SERVICE, 'utf8');
  return [...new Set([...source.matchAll(/'([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)'/g)].map((m) => m[1]))];
}

async function k1Keys() {
  const rulePackage = JSON.parse(await readFile(PACKAGE, 'utf8'));
  return [...new Set(rulePackage.rules.flatMap((rule) => rule.checks.map((check) => check.explanationKey)))];
}

// The explanation table is not exported; reading its keys through the public function keeps the test on the
// behaviour: a translated key never comes back as the key itself.
function translated(key, locale, passed) {
  const [item] = localizedTrace([{ code: 'x', explanationKey: key, passed }], locale);
  return item.message;
}

test('the supported locales are exactly EN, PL and DE', () => {
  assert.deepEqual(supportedErrorLocales().sort(), [...LOCALES].sort());
});

test('every error code the operator service raises has EN, PL and DE text', async () => {
  const codes = await operatorCodes();
  assert.ok(codes.length >= 29, `expected the operator codes to be found, got ${codes.length}`);
  for (const code of codes) {
    for (const locale of LOCALES) {
      const text = errorMessageTemplate(locale, code);
      assert.equal(typeof text, 'string', `${code} has no ${locale} text`);
      assert.ok(text.trim().length > 10, `${code} ${locale} text is empty`);
    }
  }
});

test('the three locales carry the same codes, and a localized text differs from the English one', async () => {
  const english = errorMessageCodes();
  for (const locale of ['pl', 'de']) {
    for (const code of english) {
      assert.ok(errorMessageTemplate(locale, code), `${code} missing in ${locale}`);
      if (code !== 'INTERNAL_ERROR') assert.notEqual(errorMessageTemplate(locale, code), errorMessageTemplate('en', code), `${code} ${locale} is the English text`);
    }
  }
});

test('field name is carried into the localized text and is not translated', () => {
  assert.match(errorMessage('pl', 'OPERATOR_FIELD_REQUIRED', 'Field "legalName" is required.'), /legalName/u);
  assert.match(errorMessage('de', 'OPERATOR_FIELD_UNKNOWN', 'Field "a.b" is not accepted by this endpoint.'), /a\.b/u);
  assert.equal(errorMessage('en', 'OPERATOR_FIELD_INVALID', 'Field "x" is longer than 5 characters.'), 'Field "x" is longer than 5 characters.');
});

test('messages state what is missing and make no claim of compliance or legal advice', () => {
  const forbidden = /\b(non-?complian|compliant|is illegal|unlawful|must comply|rechtswidrig|konform\b|zgodn|niezgodn|bezprawn)/iu;
  for (const locale of LOCALES) {
    for (const code of errorMessageCodes()) assert.doesNotMatch(errorMessageTemplate(locale, code), forbidden, `${locale} ${code}`);
  }
});

test('every K1 explanation key has a pass and a fail sentence in EN, PL and DE', async () => {
  const keys = (await k1Keys()).filter((key) => key.startsWith('assessment.k1.'));
  // A floor rather than an exact count: the property worth pinning is that every key the package carries has a
  // sentence, which the loop below checks. The floor only catches the opposite accident - a package that lost rules
  // without anyone noticing - and does not need editing every time a rule is added.
  assert.ok(keys.length >= 20, `expected at least 20 K1 explanation keys, got ${keys.length}`);
  for (const key of keys) {
    for (const locale of LOCALES) {
      for (const passed of [true, false]) {
        const message = translated(key, locale, passed);
        assert.notEqual(message, key, `${key} is shown as a key in ${locale} (passed=${passed})`);
        assert.ok(message.length > 20, `${key} ${locale} message is too short`);
      }
    }
    assert.notEqual(translated(key, 'pl', true), translated(key, 'en', true), `${key} pl pass is the English text`);
    assert.notEqual(translated(key, 'de', false), translated(key, 'en', false), `${key} de fail is the English text`);
    assert.notEqual(translated(key, 'en', true), translated(key, 'en', false), `${key} pass and fail read the same`);
  }
});

test('K1 explanation sentences make no claim of compliance', async () => {
  // The official German name of the document (Article 39) is the EU-Konformitätserklärung; the name is not a claim.
  const forbidden = /(complian|conform|zgodn|niezgodn|konform|rechtswidrig|illegal|unlawful)/iu;
  for (const key of await k1Keys()) {
    for (const locale of LOCALES) for (const passed of [true, false]) assert.doesNotMatch(translated(key, locale, passed).replaceAll('EU-Konformitätserklärung', 'EU-Erklärung'), forbidden, `${key} ${locale} ${passed}`);
  }
});

test('a key from a package this repository never saw still reaches the dossier verbatim', () => {
  assert.equal(translated('assessment.k1.not_a_real_key', 'pl', true), 'assessment.k1.not_a_real_key');
});

// Negative control. The completeness check above is only worth anything if a missing translation fails it,
// so run the same check against a table with one text removed and require it to report the gap.
test('negative control: a missing translation is detected, not passed silently', async () => {
  const codes = await operatorCodes();
  const lookup = (locale, code) => (locale === 'de' && code === codes[0] ? undefined : errorMessageTemplate(locale, code));
  const missing = codes.flatMap((code) => LOCALES.filter((locale) => typeof lookup(locale, code) !== 'string').map((locale) => `${code}/${locale}`));
  assert.deepEqual(missing, [`${codes[0]}/de`]);
  // The same assertion the K1 test makes, aimed at a key with no translation, has to throw.
  assert.throws(() => assert.notEqual(translated('assessment.k1.untranslated_probe', 'pl', true), 'assessment.k1.untranslated_probe'), assert.AssertionError);
});
