// Unit tests for the logic of `operator-duties-service.mjs` that needs no database: what a caller may send, and the
// refusals the API makes before a constraint of migration 054 or 055 would. The database half (append-only grants,
// the supersede keys, the role foreign key) is asserted by those migrations when they are applied, and exercised
// against a database in `operator-duties.integration.test.mjs`.
//
// Article 18(2): an importer ensures items (a) to (d). Article 19(2): a distributor verifies items (a) to (c).
// Article 15(4): where the manufacturer finds that conformity could be affected, a re-assessment shall be carried out.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { errorMessage, errorMessageTemplate } from '../src/error-messages.mjs';
import {
  KINDS_BY_ROLE,
  VERIFICATION_KINDS,
  citationOf,
  parseChangeLogEntry,
  parseOperatorVerification,
  rejectOperatorDutyRewrite,
} from '../src/operator-duties-service.mjs';

// The clock is injected everywhere: 2026-12-21 12:00 UTC.
const NOW = new Date('2026-12-21T12:00:00.000Z');
const OPERATOR = '11111111-1111-4111-8111-111111111111';
const ASSESSMENT = '22222222-2222-4222-8222-222222222222';
const LOCALES = ['en', 'pl', 'de'];

function attempt(operation) {
  try {
    return { value: operation() };
  } catch (error) {
    return { error };
  }
}
const codeOf = (operation) => attempt(operation).error?.code;

const verification = (overrides = {}) => ({
  operatorId: OPERATOR, operatorRole: 'importer', verificationKind: 'art_18_2_b_labelling', verifiedOn: '2026-12-01', outcome: 'confirmed', ...overrides,
});
const change = (overrides = {}) => ({
  changedAt: '2026-12-01', changeKind: 'design', changeDescription: 'The closure was redesigned.', conformityMayBeAffected: false, reassessmentRequired: false, ...overrides,
});

// ---------------------------------------------------------------------------------------------------
// Verifications: the kind belongs to the role

test('the two lists hold four importer items and three distributor items, and no kind is shared', () => {
  assert.equal(KINDS_BY_ROLE.importer.length, 4);
  assert.equal(KINDS_BY_ROLE.distributor.length, 3);
  assert.equal(new Set(VERIFICATION_KINDS).size, 7);
});

test('every kind of the stated role is accepted', () => {
  for (const [role, kinds] of Object.entries(KINDS_BY_ROLE)) {
    for (const verificationKind of kinds) {
      const parsed = parseOperatorVerification(verification({ operatorRole: role, verificationKind }), { now: NOW });
      assert.equal(parsed.verificationKind, verificationKind);
    }
  }
});

test('every kind of the other role is refused with its own code, before the database', () => {
  for (const [role, other] of [['importer', 'distributor'], ['distributor', 'importer']]) {
    for (const verificationKind of KINDS_BY_ROLE[other]) {
      assert.equal(codeOf(() => parseOperatorVerification(verification({ operatorRole: role, verificationKind }), { now: NOW })), 'OPERATOR_DUTY_KIND_ROLE_MISMATCH', `${role} / ${verificationKind}`);
    }
  }
});

test('the refusal names the provision of the stated role and of the kind sent', () => {
  const importer = attempt(() => parseOperatorVerification(verification({ operatorRole: 'importer', verificationKind: 'art_19_2_a_producer_registered' }), { now: NOW })).error;
  assert.match(importer.message, /Article 19\(2\)\(a\)/u);
  assert.match(importer.message, /Article 18\(2\)\(a\) to \(d\)/u);
  const distributor = attempt(() => parseOperatorVerification(verification({ operatorRole: 'distributor', verificationKind: 'art_18_2_d_manufacturer_marking' }), { now: NOW })).error;
  assert.match(distributor.message, /Article 18\(2\)\(d\)/u);
  assert.match(distributor.message, /Article 19\(2\)\(a\) to \(c\)/u);
  assert.equal(citationOf('art_19_2_c_manufacturer_and_importer_marking'), 'Article 19(2)(c)');
});

test('a labelling check of one role is not a labelling check of the other', () => {
  assert.equal(codeOf(() => parseOperatorVerification(verification({ operatorRole: 'distributor', verificationKind: 'art_18_2_b_labelling' }), { now: NOW })), 'OPERATOR_DUTY_KIND_ROLE_MISMATCH');
  assert.equal(codeOf(() => parseOperatorVerification(verification({ operatorRole: 'importer', verificationKind: 'art_19_2_b_labelling' }), { now: NOW })), 'OPERATOR_DUTY_KIND_ROLE_MISMATCH');
});

test('a role outside importer and distributor, and a kind outside the seven, are refused as invalid values', () => {
  assert.equal(codeOf(() => parseOperatorVerification(verification({ operatorRole: 'manufacturer' }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID');
  assert.equal(codeOf(() => parseOperatorVerification(verification({ verificationKind: 'art_18_2_e_other' }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID');
  assert.equal(codeOf(() => parseOperatorVerification(verification({ outcome: 'not_done' }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID');
});

test('a verification states role, kind, date, outcome and operator: each is required', () => {
  for (const field of ['operatorId', 'operatorRole', 'verificationKind', 'verifiedOn', 'outcome']) {
    const body = verification();
    delete body[field];
    assert.equal(codeOf(() => parseOperatorVerification(body, { now: NOW })), 'OPERATOR_DUTY_FIELD_REQUIRED', field);
  }
});

test('an absent outcome is a refusal, never a default', () => {
  assert.equal(codeOf(() => parseOperatorVerification(verification({ outcome: null }), { now: NOW })), 'OPERATOR_DUTY_FIELD_REQUIRED');
  assert.equal(codeOf(() => parseOperatorVerification(verification({ outcome: '' }), { now: NOW })), 'OPERATOR_DUTY_FIELD_REQUIRED');
});

test('optional links are null when absent, never empty strings or zero', () => {
  const parsed = parseOperatorVerification(verification(), { now: NOW });
  assert.equal(parsed.evidenceId, null);
  assert.equal(parsed.supersedesId, null);
});

test('dates: a date that does not exist, a date outside the range and a date in the future are refused', () => {
  assert.equal(codeOf(() => parseOperatorVerification(verification({ verifiedOn: '2026-02-30' }), { now: NOW })), 'OPERATOR_DUTY_DATE_INVALID');
  assert.equal(codeOf(() => parseOperatorVerification(verification({ verifiedOn: '1999-12-31' }), { now: NOW })), 'OPERATOR_DUTY_DATE_INVALID');
  assert.equal(codeOf(() => parseOperatorVerification(verification({ verifiedOn: '21.12.2026' }), { now: NOW })), 'OPERATOR_DUTY_DATE_INVALID');
  assert.equal(codeOf(() => parseOperatorVerification(verification({ verifiedOn: '2026-12-22' }), { now: NOW })), 'OPERATOR_DUTY_DATE_IN_FUTURE');
  // The boundary: today is accepted.
  assert.equal(parseOperatorVerification(verification({ verifiedOn: '2026-12-21' }), { now: NOW }).verifiedOn, '2026-12-21');
});

test('an unknown field is refused by name, and a tenant in the body is an unknown field', () => {
  const unknown = attempt(() => parseOperatorVerification(verification({ tenantId: OPERATOR }), { now: NOW })).error;
  assert.equal(unknown.code, 'OPERATOR_DUTY_FIELD_UNKNOWN');
  assert.match(unknown.message, /"tenantId"/u);
  assert.equal(codeOf(() => parseChangeLogEntry(change({ tenantId: OPERATOR }), { now: NOW })), 'OPERATOR_DUTY_FIELD_UNKNOWN');
});

test('a body that is not an object is refused', () => {
  for (const body of [null, 'text', 7, [], undefined]) {
    assert.equal(codeOf(() => parseOperatorVerification(body, { now: NOW })), 'REQUEST_BODY_INVALID');
    assert.equal(codeOf(() => parseChangeLogEntry(body, { now: NOW })), 'REQUEST_BODY_INVALID');
  }
});

test('an identifier that is not a UUID is refused', () => {
  assert.equal(codeOf(() => parseOperatorVerification(verification({ operatorId: 'not-a-uuid' }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID');
  assert.equal(codeOf(() => parseOperatorVerification(verification({ supersedesId: 12 }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID');
  assert.equal(codeOf(() => parseChangeLogEntry(change({ reassessmentRequired: true, reassessmentAssessmentId: 'x' }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID');
});

// ---------------------------------------------------------------------------------------------------
// Change log: the finding and the duty it triggers

test('a finding that conformity may be affected with no re-assessment required is refused with its own code', () => {
  const refused = attempt(() => parseChangeLogEntry(change({ conformityMayBeAffected: true, reassessmentRequired: false }), { now: NOW })).error;
  assert.equal(refused.code, 'OPERATOR_DUTY_REASSESSMENT_REQUIRED');
  assert.match(refused.message, /Article 15\(4\)/u);
});

test('the other three combinations of the two findings are accepted', () => {
  for (const [affected, required] of [[true, true], [false, true], [false, false]]) {
    const parsed = parseChangeLogEntry(change({ conformityMayBeAffected: affected, reassessmentRequired: required }), { now: NOW });
    assert.deepEqual([parsed.conformityMayBeAffected, parsed.reassessmentRequired], [affected, required]);
  }
});

test('both findings are required: absent is refused, never read as false', () => {
  for (const field of ['conformityMayBeAffected', 'reassessmentRequired']) {
    const body = change();
    delete body[field];
    assert.equal(codeOf(() => parseChangeLogEntry(body, { now: NOW })), 'OPERATOR_DUTY_FIELD_REQUIRED', `${field} absent`);
    assert.equal(codeOf(() => parseChangeLogEntry(change({ [field]: null }), { now: NOW })), 'OPERATOR_DUTY_FIELD_REQUIRED', `${field} null`);
  }
});

test('a finding is a boolean and nothing coerces to one', () => {
  for (const value of ['false', 'true', 0, 1, 'no']) {
    assert.equal(codeOf(() => parseChangeLogEntry(change({ conformityMayBeAffected: value }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID', `conformityMayBeAffected=${JSON.stringify(value)}`);
    assert.equal(codeOf(() => parseChangeLogEntry(change({ reassessmentRequired: value }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID', `reassessmentRequired=${JSON.stringify(value)}`);
  }
});

test('an unlinked re-assessment is null, and a link needs a required re-assessment', () => {
  assert.equal(parseChangeLogEntry(change({ reassessmentRequired: true }), { now: NOW }).reassessmentAssessmentId, null);
  assert.equal(parseChangeLogEntry(change({ reassessmentRequired: true, reassessmentAssessmentId: ASSESSMENT }), { now: NOW }).reassessmentAssessmentId, ASSESSMENT);
  assert.equal(codeOf(() => parseChangeLogEntry(change({ reassessmentRequired: false, reassessmentAssessmentId: ASSESSMENT }), { now: NOW })), 'OPERATOR_DUTY_LINK_NEEDS_REQUIREMENT');
});

test('the five kinds of change are accepted and any other is refused', () => {
  for (const changeKind of ['design', 'characteristics', 'harmonised_standard', 'common_specification', 'other_technical_specification']) {
    assert.equal(parseChangeLogEntry(change({ changeKind }), { now: NOW }).changeKind, changeKind);
  }
  for (const changeKind of ['specification', 'material', '']) {
    assert.ok(['OPERATOR_DUTY_FIELD_INVALID', 'OPERATOR_DUTY_FIELD_REQUIRED'].includes(codeOf(() => parseChangeLogEntry(change({ changeKind }), { now: NOW }))), changeKind);
  }
});

test('the description is required, bounded to 4000 characters and free of control characters', () => {
  assert.equal(codeOf(() => parseChangeLogEntry(change({ changeDescription: '   ' }), { now: NOW })), 'OPERATOR_DUTY_FIELD_REQUIRED');
  assert.equal(codeOf(() => parseChangeLogEntry(change({ changeDescription: 'x'.repeat(4001) }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID');
  assert.equal(parseChangeLogEntry(change({ changeDescription: 'x'.repeat(4000) }), { now: NOW }).changeDescription.length, 4000);
  assert.equal(codeOf(() => parseChangeLogEntry(change({ changeDescription: 'a\u0000b' }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID');
  assert.equal(codeOf(() => parseChangeLogEntry(change({ changeDescription: 'a\u202eb' }), { now: NOW })), 'OPERATOR_DUTY_FIELD_INVALID');
  assert.equal(parseChangeLogEntry(change({ changeDescription: 'line one\r\nline two' }), { now: NOW }).changeDescription, 'line one\nline two');
});

test('a change dated in the future is refused', () => {
  assert.equal(codeOf(() => parseChangeLogEntry(change({ changedAt: '2026-12-22' }), { now: NOW })), 'OPERATOR_DUTY_DATE_IN_FUTURE');
  assert.equal(codeOf(() => parseChangeLogEntry(change({ changedAt: undefined }), { now: NOW })), 'OPERATOR_DUTY_FIELD_REQUIRED');
});

// ---------------------------------------------------------------------------------------------------
// Append-only, and the texts

test('a rewrite is refused with its own code and 405, not left to answer 404', () => {
  const refusal = rejectOperatorDutyRewrite();
  assert.equal(refusal.code, 'OPERATOR_DUTY_RECORD_IMMUTABLE');
  assert.equal(refusal.status, 405);
});

test('every code the service raises has three different texts in EN, PL and DE', async () => {
  const source = await readFile(new URL('../src/operator-duties-service.mjs', import.meta.url), 'utf8');
  const codes = [...new Set([...source.matchAll(/'(OPERATOR_DUTY_[A-Z_]+)'/gu)].map((match) => match[1]))];
  assert.equal(codes.length, 14, `expected 14 codes, found ${codes.join(', ')}`);
  for (const code of codes) {
    const texts = LOCALES.map((locale) => errorMessageTemplate(locale, code));
    for (const [index, text] of texts.entries()) assert.equal(typeof text, 'string', `${code} has no ${LOCALES[index]} text`);
    assert.equal(new Set(texts).size, 3, `${code} repeats a text between languages`);
  }
});

test('the localised refusal keeps the field name, and the kind refusal quotes both provisions in every language', () => {
  assert.match(errorMessage('pl', 'OPERATOR_DUTY_FIELD_REQUIRED', 'Field "outcome" is required.'), /outcome/u);
  for (const locale of LOCALES) {
    const raised = attempt(() => parseOperatorVerification(verification({ operatorRole: 'importer', verificationKind: 'art_19_2_a_producer_registered' }), { now: NOW })).error;
    const text = errorMessage(locale, raised.code, raised.message);
    assert.match(text, /18/u, locale);
    assert.match(text, /19/u, locale);
  }
});

// The refusal functions return the error; the route has to throw it. A route that only calls the function never
// answers, and the client waits until its own timeout. Six routes did exactly that until the routes ran against a
// server, because a unit test of the function alone passes either way.
test('every route that refuses a rewrite throws the refusal instead of dropping it', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/app.mjs', import.meta.url), 'utf8');
  const dropped = (text) => [...text.matchAll(/(throw\s+)?reject[A-Z]\w*Rewrite\(\)/gu)].filter((match) => !match[1]).length;
  assert.equal(dropped(source), 0);
  assert.ok([...source.matchAll(/throw\s+reject[A-Z]\w*Rewrite\(\)/gu)].length >= 10, 'the refusals must be found for the check to mean anything');
  assert.equal(dropped('requirePkgId(id); rejectOperatorDutyRewrite();'), 1, 'negative control');
});
