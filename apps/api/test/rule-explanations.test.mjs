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

// ---- the rules about one State, one year, one producer or one plant speak of that one, in all three languages -------------------------------------
const pack2 = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package-2.json', import.meta.url)), 'utf8'));
const withSubject = pack2.rules.filter((rule) => rule.subjectKind && rule.subjectKind !== 'packaging');
// The wording of a rule about a packaging: every State, every full year, each producer.
const ALL_OF_THEM = {
  en: /\b(every|each) (full )?(Member State|year|producer|calendar year)\b/iu,
  pl: /\b(w każdym|dla każdego|każdy|każde|każda|każdej) (państw|pełnego|rok|producent)/iu,
  de: /\b(in jedem|für jedes|jeder|jedes) (Mitgliedstaat|volle|Jahr|Hersteller)/iu,
};

test('every rule with a subject has explanation sentences that speak of the one State, year, producer or plant, in EN, PL and DE (negative control: the sentence of a packaging does not)', () => {
  assert.ok(withSubject.length >= 23, `${withSubject.length} rules with a subject`);
  for (const rule of withSubject) {
    for (const key of rule.explanationKeys) {
      for (const locale of ['en', 'pl', 'de']) for (const side of ['pass', 'fail']) {
        const [out] = localizedTrace([{ code: 'check', explanationKey: key, passed: side === 'pass' }], locale);
        const text = out.message === key ? undefined : out.message;
        assert.ok(text && text.length > 20, `${rule.ruleId} ${key} ${locale} ${side}: no sentence`);
        assert.doesNotMatch(text, ALL_OF_THEM[locale], `${rule.ruleId} ${key} ${locale} ${side}: speaks of every State, year or producer`);
      }
    }
  }
  // control: the sentence of the same Article for a packaging does speak of every one of them, so the pattern can fail
  assert.match(ruleExplanations['assessment.epr.a44_2.application_filed'].en.pass, ALL_OF_THEM.en);
  assert.match(ruleExplanations['assessment.epr.a44_2.application_filed'].pl.pass, ALL_OF_THEM.pl);
  assert.match(ruleExplanations['assessment.epr.a44_2.application_filed'].de.pass, ALL_OF_THEM.de);
  assert.match(ruleExplanations['assessment.epr.a44_7.annual_report_submitted'].en.pass, ALL_OF_THEM.en);
});
