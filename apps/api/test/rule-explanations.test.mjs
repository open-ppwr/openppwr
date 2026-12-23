// Every explanation key the K1 package uses has a pass and a fail sentence in EN, PL and DE, and the dossier dictionary carries them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { localizedTrace } from '../src/dossier-service.mjs';
import { ruleExplanations } from '../src/rule-explanations.mjs';

const pack = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url)), 'utf8'));
const keys = [...new Set(pack.rules.flatMap((rule) => rule.explanationKeys))];

test('every explanation key of the K1 package resolves to EN, PL and DE sentences through the dossier', () => {
  for (const key of keys) {
    for (const locale of ['en', 'pl', 'de']) {
      for (const passed of [true, false]) {
        const [out] = localizedTrace([{ code: 'check', explanationKey: key, passed }], locale);
        assert.notEqual(out.message, key, `${key} ${locale} ${passed}: no text`);
        assert.ok(out.message.length > 20, `${key} ${locale}`);
      }
    }
  }
});

test('every key of rule-explanations has all six sentences and none says the packaging is or is not compliant', () => {
  for (const [key, value] of Object.entries(ruleExplanations)) {
    for (const locale of ['en', 'pl', 'de']) {
      for (const side of ['pass', 'fail']) assert.ok(value[locale]?.[side]?.length > 20, `${key} ${locale} ${side}`);
    }
    assert.doesNotMatch(value.en.pass + value.en.fail, /\b(is|are) (not )?compliant\b|\bcomplies\b/iu, key);
  }
});

test('the metals text names Article 70(3) and both Decisions in all three languages', () => {
  const text = ruleExplanations['assessment.k1.heavy_metals.sum_limit'];
  for (const locale of ['en', 'pl', 'de']) {
    assert.match(text[locale].pass, /70/u);
    assert.match(text[locale].pass, /2001\/171/u);
    assert.match(text[locale].pass, /2009\/292/u);
  }
});

test('review R1b O1: the metals failure text names the exceedance that holds before every metal is measured, in all three languages', () => {
  const text = ruleExplanations['assessment.k1.heavy_metals.sum_limit'];
  for (const locale of ['en', 'pl', 'de']) assert.match(text[locale].fail, /derived\.heavyMetalsSumExceedsLimit/u, locale);
});
