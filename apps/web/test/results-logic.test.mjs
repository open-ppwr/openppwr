// SPDX-License-Identifier: Apache-2.0
//
// The helpers behind the results list: filters, the reading of an explanation, article wording in three languages,
// and the notice that mirrors the PDF's first page.

import assert from 'node:assert/strict';
import { test } from 'node:test';

const logic = await import('../src/results-logic.js');

test('withQuery drops empty values and encodes the rest', () => {
  assert.equal(logic.withQuery('/v2/assessments', { packagingId: '', outcome: 'FAIL', current: true, ruleId: 'A B' }), '/v2/assessments?outcome=FAIL&current=true&ruleId=A%20B');
  assert.equal(logic.withQuery('/v2/assessments', { current: false, ruleId: null }), '/v2/assessments');
  assert.equal(logic.withQuery('/v2/gaps?status=open', { ruleId: 'X' }), '/v2/gaps?status=open&ruleId=X');
});

test('a failed row explains itself with the failing checks only, a passed row with all of them', () => {
  const trace = [{ passed: true }, { passed: false }];
  const messages = ['Mass present', 'Heavy metals not declared'];
  const explanationJson = JSON.stringify(trace);
  assert.deepEqual(logic.explanationLines({ outcome: 'FAIL', messages, explanationJson }), ['Heavy metals not declared']);
  assert.deepEqual(logic.explanationLines({ outcome: 'PASS', messages, explanationJson }), ['Mass present', 'Heavy metals not declared']);
  assert.deepEqual(logic.explanationLines({ outcome: 'UNKNOWN', messages: ['only passed'], explanationJson: JSON.stringify([{ passed: true }]) }), ['only passed']);
  assert.deepEqual(logic.explanationLines({ outcome: 'FAIL' }), []);
  // A gap carries the sentences and no trace: all of them are shown. So are the sentences of a result whose trace does not line up.
  assert.deepEqual(logic.explanationLines({ outcome: 'FAIL', messages }), messages);
  assert.deepEqual(logic.explanationLines({ outcome: 'FAIL', messages, explanationJson: JSON.stringify([{ passed: false }]) }), messages);
  assert.deepEqual(logic.explanationLines({ outcome: 'FAIL', messages, explanationJson: '{not json' }), messages);
});

test('missing items are reported as inputs and evidence', () => {
  assert.deepEqual(logic.missingItems({ missingInputs: [{ name: 'a', label: 'A' }], missingEvidence: ['b', 'c'] }), { inputs: ['a'], evidence: ['b', 'c'], any: true });
  assert.equal(logic.missingItems({ missingInputs: [], missingEvidence: [] }).any, false);
  assert.equal(logic.missingItems({}).any, false);
  assert.deepEqual(logic.missingInputDetails({ missingInputs: [{ name: 'x', label: 'Readable', note: 'n' }] }), [{ name: 'x', label: 'Readable', note: 'n' }]);
  assert.deepEqual(logic.missingInputDetails({ missingInputs: [{ name: 'x' }] }), [{ name: 'x', label: 'x', note: null }]);
  assert.deepEqual(logic.missingInputDetails({}), []);
  // The old snake_case fields are not read any more.
  assert.equal(logic.missingItems({ missing_inputs: ['a'], missing_evidence: ['b'] }).any, false);
  assert.equal(logic.daysSinceIdentified({ daysSinceIdentified: 12 }), 12);
  assert.equal(logic.daysSinceIdentified({ daysSinceIdentified: 0 }), 0);
  assert.equal(logic.daysSinceIdentified({ daysSinceIdentified: null }), null);
  assert.equal(logic.daysSinceIdentified({ daysSinceIdentified: -1 }), null);
  assert.equal(logic.daysSinceIdentified({}), null);
});

test('the article is written in the language of the screen', () => {
  const rule = { legalBasis: { article: 'Article 7', paragraph: '1, point (a)' } };
  assert.equal(logic.articleOf(rule, 'en'), 'Article 7(1), point (a)');
  assert.equal(logic.articleOf(rule, 'pl'), 'art. 7 ust. 1 lit. a');
  assert.equal(logic.articleOf(rule, 'de'), 'Artikel 7 Absatz 1 Buchstabe a');
  assert.equal(logic.articleOf({ legalBasis: { article: 'Article 5', paragraph: '4' } }, 'pl'), 'art. 5 ust. 4');
  assert.equal(logic.articleOf({}, 'en'), null);
});

test('there is no offset arithmetic left: paging is by cursor', () => {
  assert.equal(logic.offsetOf, undefined);
});

test('the document notice is blocking for a gap, an unsigned declaration and a mismatching signature, and only then ok', () => {
  const declaration = { kind: 'eu-declaration-of-conformity' };
  assert.deepEqual(logic.documentBannerKey({ ...declaration, status: 'INCOMPLETE', gaps: [{ ref: 'x' }] }), { level: 'blocking', key: 'regBannerIncomplete' });
  assert.deepEqual(logic.documentBannerKey({ ...declaration, status: 'COMPLETE_UNSIGNED', gaps: [] }), { level: 'blocking', key: 'regBannerUnsigned' });
  assert.deepEqual(logic.documentBannerKey({ ...declaration, status: 'SIGNATURE_DIGEST_MISMATCH', gaps: [] }), { level: 'blocking', key: 'regBannerMismatch' });
  assert.deepEqual(logic.documentBannerKey({ ...declaration, status: 'COMPLETE_SIGNED', gaps: [] }), { level: 'ok', key: 'regBannerComplete' });
  // A gap outranks a signed status: a signature on an incomplete document is still an incomplete document.
  assert.equal(logic.documentBannerKey({ ...declaration, status: 'COMPLETE_SIGNED', gaps: [{ ref: 'x' }] }).level, 'blocking');
  assert.equal(logic.documentBannerKey({ kind: 'technical-documentation', status: 'INCOMPLETE', gaps: [] }).level, 'blocking');
  assert.equal(logic.documentBannerKey({ kind: 'technical-documentation', status: 'COMPLETE', gaps: [] }).level, 'ok');
  assert.equal(logic.documentBannerKey(null), null);
});

test('the download file name carries kind, version and language', () => {
  assert.equal(logic.documentFilename({ kind: 'eu-declaration-of-conformity', version: 3 }, 'pl', 'pdf'), 'eu-declaration-of-conformity-v3-pl.pdf');
  assert.equal(logic.documentFilename({ kind: 'a/../b' }, 'de', 'txt'), 'ab-de.txt');
  assert.deepEqual(logic.DOCUMENT_FORMATS.map((item) => item.format), ['pdf', 'json', 'text']);
});
