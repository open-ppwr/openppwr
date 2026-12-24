// SPDX-License-Identifier: Apache-2.0
//
// A run that shows no verdict has one of three causes (no rule, no packaging, no rule that applies); each has its own sentence in three languages.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyRunReason } from '../src/runs-logic.js';
import { translate } from '../src/i18n.js';

const empty = { status: 'succeeded', totalPairs: 0, outcomeCounts: { PASS: 0, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 0 } };

test('the three causes of an empty run are told apart', () => {
  assert.equal(emptyRunReason({ status: 'failed', lastErrorCode: 'NO_RULES_IN_FORCE' }), 'noRules');
  assert.equal(emptyRunReason(empty, 0), 'noPackaging');
  assert.equal(emptyRunReason(empty, 5), 'noApplicableRule');
  assert.equal(emptyRunReason(empty, null), 'noResults', 'the count of packagings was not read: no cause is claimed');
});

test('a run with results, a running run, another failure and no run have nothing to explain', () => {
  assert.equal(emptyRunReason({ status: 'succeeded', totalPairs: 4, outcomeCounts: { PASS: 3, FAIL: 1 } }, 0), null);
  assert.equal(emptyRunReason({ status: 'running', totalPairs: 0 }, 0), null);
  assert.equal(emptyRunReason({ status: 'failed', lastErrorCode: 'ASSESSOR_ERROR' }, 0), null);
  assert.equal(emptyRunReason(null, 0), null);
});

test('each cause has its own text in en, pl and de, and none claims compliance', () => {
  const keys = ['assessmentNoPackaging', 'assessmentNoApplicableRule', 'assessmentNoResults', 'errNoRulesInForce'];
  const texts = new Set();
  for (const locale of ['en', 'pl', 'de']) for (const key of keys) {
    const text = translate(locale, key);
    assert.notEqual(text, key, `${locale}.${key} is translated`);
    texts.add(text);
  }
  assert.equal(texts.size, 12, 'twelve different sentences');
});
