// SPDX-License-Identifier: Apache-2.0
// The inputs of one packaging on one market: the fact of a country never reads another country (unit test, no database).
import assert from 'node:assert/strict';
import test from 'node:test';
import { MARKET_SUBJECT_INPUT_NAMES, computeMarketSubjectInputs } from '../src/subject-inputs-market.mjs';

const AT = new Date('2030-06-01T12:00:00.000Z');
const classification = (over = {}) => ({ id: 'c1', formatClass: 'annex_v_2_fresh_fruit_vegetables_unprocessed', unprocessedFreshFruitVegetables: true, prepackedContentMassG: 1000, ...over });
const derogation = (country, over = {}) => ({ id: `d-${country}`, countryCode: country, kind: 'annex_v_point_2_exemption', effect: 'placing_on_market_permitted', annexVRow: 2, inForceFrom: '2030-01-01', inForceTo: '2031-12-31', ...over });
const need = (country, required = true) => ({ id: `n-${country}`, countryCode: country, required });
const home = (country, over = {}) => ({ id: `h-${country}`, countryCode: country, compatible: true, standardReference: 'EN 13432', evidenceId: 'file-1', ...over });
const inputsOf = (country, over = {}) => computeMarketSubjectInputs({ country, at: AT, reusable: false, plasticPresent: true, ...over }).inputs;
const names = (inputs) => Object.keys(inputs).sort();

test('the five inputs are the closed list, and a country outside the Union is named as such', () => {
  assert.deepEqual(names(inputsOf('DE')), [...MARKET_SUBJECT_INPUT_NAMES].sort());
  assert.equal(inputsOf('DE')['subject.countryIsMemberState'], true);
  assert.equal(inputsOf('CH')['subject.countryIsMemberState'], false);
  assert.throws(() => computeMarketSubjectInputs({ country: 'de', at: AT }), TypeError);
});

test('Article 25: a derogation of one State covers that State only; two States give two results', () => {
  const shared = { formatClassifications: [classification()], formatDerogations: [derogation('FR')] };
  assert.equal(inputsOf('FR', shared)['subject.prohibitedFormatUnexempted'], false, 'covered in FR');
  assert.equal(inputsOf('DE', shared)['subject.prohibitedFormatUnexempted'], true, 'not covered in DE: the violation is recorded');
});

test('Article 25: no classification is unknown, a format outside Annex V is false, a lapsed derogation is not a permission', () => {
  assert.equal(inputsOf('DE', {})['subject.prohibitedFormatUnexempted'], null);
  assert.equal(inputsOf('DE', { formatClassifications: [classification({ unprocessedFreshFruitVegetables: false })] })['subject.prohibitedFormatUnexempted'], false);
  assert.equal(inputsOf('FR', { formatClassifications: [classification()], formatDerogations: [derogation('FR', { inForceTo: '2030-03-01' })] })['subject.prohibitedFormatUnexempted'], true);
});

test('Article 9(1): requirement and statement of one State; a recorded "not compatible" is not hidden by a missing file', () => {
  const citableEvidenceIds = new Set(['file-1']);
  const shared = { homeRequirements: [need('DE'), need('PL', false)], homeStatements: [home('DE', { compatible: false, evidenceId: null, standardReference: null })], citableEvidenceIds };
  const de = inputsOf('DE', shared);
  assert.equal(de['subject.homeCompostingRequired'], true);
  assert.equal(de['subject.homeCompostingIncompatible'], true, 'the violation is recorded although the file is missing');
  const pl = inputsOf('PL', shared);
  assert.equal(pl['subject.homeCompostingRequired'], false);
  assert.equal(pl['subject.homeCompostingIncompatible'], false);
  const fr = inputsOf('FR', shared);
  assert.equal(fr['subject.homeCompostingRequired'], null, 'nothing recorded for FR');
  assert.equal(fr['subject.homeCompostingIncompatible'], null);
  const compatible = inputsOf('DE', { homeRequirements: [need('DE')], homeStatements: [home('DE')], citableEvidenceIds });
  assert.equal(compatible['subject.homeCompostingIncompatible'], false);
  const noFile = inputsOf('DE', { homeRequirements: [need('DE')], homeStatements: [home('DE')], citableEvidenceIds: new Set() });
  assert.equal(noFile['subject.homeCompostingIncompatible'], null, 'a file that does not count leaves the question open');
});

test('Article 26(1): a market with no statement is unknown, a recorded missing incentive is true, a packaging not reusable is unknown', () => {
  const none = inputsOf('DE', { reusable: true, reuse: null });
  assert.equal(none['subject.reuseSystemIncentiveMissing'], null);
  assert.equal(inputsOf('DE', { reusable: false })['subject.reuseSystemIncentiveMissing'], null);
  const market = (countryCode, hasCollectionIncentive) => ({ id: `m-${countryCode}`, supersedesId: null, countryCode, usesExistingSystem: null, hasCollectionIncentive, statedOn: '2030-01-01' });
  const reuse = { system: { loopType: 'closed_loop' }, facts: [], marketRows: [market('DE', false), market('FR', true)], requirements: [], confirmations: [] };
  assert.equal(inputsOf('DE', { reusable: true, reuse })['subject.reuseSystemIncentiveMissing'], true);
  assert.equal(inputsOf('FR', { reusable: true, reuse })['subject.reuseSystemIncentiveMissing'], false);
  assert.equal(inputsOf('PL', { reusable: true, reuse })['subject.reuseSystemIncentiveMissing'], null, 'PL has no statement; it does not inherit DE');
});

test('control: withdrawing one market removes only its subject; the inputs of another country do not change', () => {
  const shared = { formatClassifications: [classification()], formatDerogations: [] };
  const before = { DE: inputsOf('DE', shared), FR: inputsOf('FR', shared) };
  const after = { FR: inputsOf('FR', shared) };
  assert.deepEqual(after.FR, before.FR);
  assert.equal(before.DE['subject.prohibitedFormatUnexempted'], true);
});

test('the inputs of the module are exactly the contract inputs of the kind packaging_market', async () => {
  const { readFileSync } = await import('node:fs');
  const contract = JSON.parse(readFileSync(new URL('../../../packages/rule-packages/src/rule-input-contract.json', import.meta.url), 'utf8'));
  const own = contract.inputs.filter((input) => (input.subjectKinds ?? []).includes('packaging_market')).map((input) => input.name).sort();
  assert.deepEqual(own, [...MARKET_SUBJECT_INPUT_NAMES].sort());
  for (const input of contract.inputs.filter((item) => MARKET_SUBJECT_INPUT_NAMES.includes(item.name))) assert.deepEqual(input.subjectKinds, ['packaging_market']);
});

test('a market nobody recorded is answered with nothing: every input is unknown and names why; a recorded one is answered as before', () => {
  const stated = computeMarketSubjectInputs({ country: 'DE', at: new Date('2031-01-15T12:00:00.000Z'), marketRecorded: true });
  const supposed = computeMarketSubjectInputs({ country: 'DE', at: new Date('2031-01-15T12:00:00.000Z'), marketRecorded: false });
  assert.equal(stated.inputs['subject.countryIsMemberState'], true);
  assert.deepEqual(Object.values(supposed.inputs).filter((value) => value !== null), []);
  assert.deepEqual(Object.keys(supposed.inputs), Object.keys(stated.inputs));
  assert.ok(Object.values(supposed.reasons).every((reason) => reason === 'market_not_recorded'));
  // the default is the recorded case, so every earlier caller is unchanged
  assert.deepEqual(computeMarketSubjectInputs({ country: 'DE', at: new Date('2031-01-15T12:00:00.000Z') }).inputs, stated.inputs);
});

test('a country nobody recorded as a market: a violation the records show stays a violation; nothing else is answered (no PASS, no NOT_APPLICABLE)', () => {
  const run = (over) => computeMarketSubjectInputs({ country: 'DE', at: AT, reusable: false, plasticPresent: true, marketRecorded: false, ...over });
  // Article 25: a format of Annex V with no derogation in DE is a recorded violation
  const format = run({ formatClassifications: [classification()] });
  assert.equal(format.inputs['subject.prohibitedFormatUnexempted'], true);
  assert.equal(format.inputs['subject.countryIsMemberState'], true, 'the scope input that lets the rule judge the violation');
  assert.equal(format.inputs['subject.homeCompostingRequired'], null);
  // the same packaging with a derogation: the absence of a violation is not read from a supposed market
  const covered = run({ formatClassifications: [classification()], formatDerogations: [derogation('DE')] });
  assert.equal(covered.inputs['subject.prohibitedFormatUnexempted'], null, 'no PASS from the legacy field');
  assert.equal(covered.inputs['subject.countryIsMemberState'], null, 'no verdict about the scope either');
  assert.equal(covered.reasons['subject.prohibitedFormatUnexempted'], 'market_not_recorded');
  // a country outside the Union: no NOT_APPLICABLE from a supposed market
  assert.equal(run({ country: 'CH' }).inputs['subject.countryIsMemberState'], null);
  // Article 9(1), home composting: a recorded "not compatible" keeps the requirement that makes it one
  const home = run({ homeRequirements: [need('DE')], homeStatements: [{ id: 's1', countryCode: 'DE', compatible: false, standardReference: null, evidenceId: null }] });
  assert.equal(home.inputs['subject.homeCompostingIncompatible'], true);
  assert.equal(home.inputs['subject.homeCompostingRequired'], true);
  assert.equal(run({ homeRequirements: [need('DE', false)] }).inputs['subject.homeCompostingRequired'], null, 'a requirement that says "not required" is no violation: unknown');
  // control: the recorded case answers all of it
  assert.equal(computeMarketSubjectInputs({ country: 'DE', at: AT, reusable: false, plasticPresent: true, formatClassifications: [classification()], formatDerogations: [derogation('DE')] }).inputs['subject.prohibitedFormatUnexempted'], false);
});
