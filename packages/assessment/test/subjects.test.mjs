import test from 'node:test';
import assert from 'node:assert/strict';
import { SUBJECT_KINDS, SUBJECT_KIND_FIELDS, evaluateAssessment, isValidSubject, subjectKey, subjectOfKey, subjectProblem } from '../src/index.mjs';

const OPERATOR = '0a1b2c3d-0000-4000-8000-000000000001';
const rule = (applicability, extra = {}) => ({
  id: 'R-1', version: '1.0.0', sourceReference: 'test', publicationDate: '2026-01-01', effectiveFrom: '2026-01-01', effectiveTo: null,
  status: 'draft', reviewerStatus: 'engineering_review', requiredInputs: ['subject.registered'], requiredEvidence: [], applicability,
  checks: [{ id: 'registered', input: 'subject.registered', operator: 'eq', value: true, explanationKey: 'x' }], ...extra,
});

test('the key of a packaging is the packaging identifier, byte for byte', () => {
  assert.equal(subjectKey('packaging', { packagingId: 'ACME-PKG-001' }), 'ACME-PKG-001');
});

test('every kind has a key that returns the subject it came from', () => {
  const samples = {
    packaging: { packagingId: 'P-1' },
    packaging_market: { packagingId: 'P-1', country: 'PL' },
    operator: { operatorId: OPERATOR },
    operator_market: { operatorId: OPERATOR, country: 'DE' },
    operator_market_year: { operatorId: OPERATOR, country: 'DE', year: 2026 },
    plant_year: { operatorId: OPERATOR, plantCode: 'PL-01', year: 2025 },
  };
  assert.deepEqual(Object.keys(samples).sort(), [...SUBJECT_KINDS].sort(), 'control: a sample for every kind');
  for (const [kind, subject] of Object.entries(samples)) {
    assert.deepEqual(subjectOfKey(kind, subjectKey(kind, subject)), subject, kind);
    assert.deepEqual(Object.keys(subject).sort(), [...SUBJECT_KIND_FIELDS[kind]].sort(), kind);
  }
});

test('two subjects of different kinds never share a key by accident: the country and the year are part of it', () => {
  assert.notEqual(subjectKey('operator_market', { operatorId: OPERATOR, country: 'PL' }), subjectKey('operator_market', { operatorId: OPERATOR, country: 'DE' }));
  assert.notEqual(subjectKey('operator_market_year', { operatorId: OPERATOR, country: 'PL', year: 2025 }), subjectKey('operator_market_year', { operatorId: OPERATOR, country: 'PL', year: 2026 }));
});

test('an invalid subject is refused (negative control of each rule)', () => {
  assert.match(subjectProblem('operator_market', { operatorId: OPERATOR }), /exactly the fields/u);
  assert.match(subjectProblem('operator_market', { operatorId: OPERATOR, country: 'pl' }), /two capital letters/u);
  assert.match(subjectProblem('operator_market_year', { operatorId: OPERATOR, country: 'PL', year: '2026' }), /four digit/u);
  assert.match(subjectProblem('operator', { operatorId: 'not-a-uuid' }), /UUID/u);
  assert.match(subjectProblem('packaging', { packagingId: 'a\u001fb' }), /U\+001F/u);
  assert.match(subjectProblem('packaging', { packagingId: 'P', extra: 1 }), /exactly the fields/u);
  assert.match(subjectProblem('nonsense', {}), /unknown subject kind/u);
  assert.equal(isValidSubject('operator_market', { operatorId: OPERATOR, country: 'PL' }), true);
  assert.throws(() => subjectKey('operator_market', { operatorId: OPERATOR }), { code: 'SUBJECT_INVALID' });
  assert.equal(subjectOfKey('operator_market', 'only-one-part'), null);
});

test('a rule about a country is judged for the country of the subject and for no other market', () => {
  const germany = rule({ countries: ['DE'] });
  const input = { 'subject.registered': true, markets: ['DE', 'PL'], country: 'PL' };
  // The subject is Poland: the rule about Germany does not apply, although the packaging also has a German market in its input.
  const polish = evaluateAssessment({ assessmentId: 'A-1', rule: germany, input, at: '2026-07-28', subject: { operatorId: OPERATOR, country: 'PL' } });
  assert.equal(polish.outcome, 'NOT_APPLICABLE');
  assert.deepEqual(polish.trace, [{ code: 'country_out_of_scope', passed: true }]);
  const german = evaluateAssessment({ assessmentId: 'A-2', rule: germany, input, at: '2026-07-28', subject: { operatorId: OPERATOR, country: 'DE' } });
  assert.equal(german.outcome, 'PASS');
  // Negative control: without the subject the markets of the packaging decide, as before, and the same input is in scope.
  assert.equal(evaluateAssessment({ assessmentId: 'A-3', rule: germany, input, at: '2026-07-28' }).outcome, 'PASS');
});

test('a packaging type that is not recorded does not take the rule out of scope: UNKNOWN naming packagingType', () => {
  const typed = rule({ packagingTypes: ['sales'] }, { requiredInputs: ['subject.registered'] });
  const unknown = evaluateAssessment({ assessmentId: 'A-1', rule: typed, input: { 'subject.registered': true }, at: '2026-07-28' });
  assert.equal(unknown.outcome, 'UNKNOWN');
  assert.deepEqual(unknown.missingInputs, ['packagingType']);
  assert.deepEqual(unknown.trace, [{ code: 'required_input_missing', field: 'packagingType', passed: false }]);
  // The same for a type recorded as null (the column of a packaging that has none).
  assert.equal(evaluateAssessment({ assessmentId: 'A-2', rule: typed, input: { 'subject.registered': true, packagingType: null }, at: '2026-07-28' }).outcome, 'UNKNOWN');
  // Controls: a recorded type that is not listed is still out of scope, and a listed one is evaluated.
  assert.equal(evaluateAssessment({ assessmentId: 'A-3', rule: typed, input: { 'subject.registered': true, packagingType: 'transport' }, at: '2026-07-28' }).outcome, 'NOT_APPLICABLE');
  assert.equal(evaluateAssessment({ assessmentId: 'A-4', rule: typed, input: { 'subject.registered': true, packagingType: 'sales' }, at: '2026-07-28' }).outcome, 'PASS');
});
