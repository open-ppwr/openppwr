// What a dossier says about a rule it did not ship.
//
// Until a deployment could hold more than one rule, this was a single hardcoded comparison against one
// explanation key: correct while exactly one rule existed, and a gap the moment a second one could be
// loaded. A Polish dossier would have shown `assessment.empty_space.maximum` where a sentence belongs.

import assert from 'node:assert/strict';
import test from 'node:test';
import { localizedTrace } from '../src/dossier-service.mjs';

test('an explanation the product ships is translated, and the message follows the verdict', () => {
  const [passed] = localizedTrace([{ explanationKey: 'assessment.empty_space.maximum', passed: true }], 'pl');
  const [failed] = localizedTrace([{ explanationKey: 'assessment.empty_space.maximum', passed: false }], 'pl');
  assert.match(passed.message, /mieści się/u);
  assert.match(failed.message, /przekracza/u);
  assert.notEqual(passed.message, failed.message, 'one sentence for both verdicts would say nothing');
});

test('every shipped explanation key has a sentence in every locale', () => {
  const keys = [
    'assessment.recycled_content.minimum',
    'assessment.mass_balance.within_tolerance',
    'assessment.recycled_content.declaration_matches_components',
    'assessment.empty_space.maximum',
    'assessment.containment.children_fit',
  ];
  for (const locale of ['en', 'pl', 'de']) {
    for (const explanationKey of keys) {
      for (const passed of [true, false]) {
        const [line] = localizedTrace([{ explanationKey, passed }], locale);
        assert.notEqual(line.message, explanationKey, `${locale} ${explanationKey} falls back to the raw key`);
        assert.ok(line.message.length > 10, `${locale} ${explanationKey}`);
      }
    }
  }
});

test('a key from a rule package this product never saw reaches the dossier verbatim', () => {
  // The honest fallback. Inventing a sentence for a key whose meaning is unknown would put words into a
  // compliance document on behalf of a rule author who never wrote them.
  const [line] = localizedTrace([{ explanationKey: 'vendor.some.criterion', passed: false }], 'de');
  assert.equal(line.message, 'vendor.some.criterion');
});

test('an engine code is translated even when no explanation key is present', () => {
  // Missing inputs and missing evidence are produced by the engine, not by the rule, so the product owns
  // these sentences in every language.
  assert.match(localizedTrace([{ code: 'required_input_missing', passed: false }], 'pl')[0].message, /Brakuje wymaganej danej/u);
  assert.match(localizedTrace([{ code: 'required_evidence_missing', passed: false }], 'de')[0].message, /Nachweis fehlt/u);
  assert.match(localizedTrace([{ code: 'withdrawn', passed: true }], 'en')[0].message, /withdrawn/u);
});

test('an unsupported locale falls back to English rather than to the raw key', () => {
  const [line] = localizedTrace([{ explanationKey: 'assessment.mass_balance.within_tolerance', passed: true }], 'fr');
  assert.match(line.message, /bill of materials/u);
});
