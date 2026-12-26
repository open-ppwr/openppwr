// The records of the operator in a dossier of schema 2.1.0 (migrations 133 and 134): validation, scope and PDF lines. A dossier without them is what it was.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dossierPdfLines2, PDF_RECORDS_PER_REGISTER } from '../src/v2/build.mjs';
import { buildScope } from '../src/v2/scope.mjs';
import { validateDossier2 } from '../src/v2/validate.mjs';

const base = (locale = 'en') => ({
  schemaVersion: '2.0.0', locale, organization: { name: 'Fictional' }, generatedAt: '2026-12-25T10:00:00.000Z', auditVerification: { valid: true },
  subjectKinds: [], assessments: [], gaps: [], evidence: [],
});
const record = (index, extra = {}) => ({ register: 'later_register', title: 'A register of a later release', record: { id: `r-${index}`, packagingId: 'P-1', note: 'x'.repeat(1000), empty: null, recordedAt: '2026-12-01T00:00:00.000Z', ...extra } });
const withRecords = (records, locale) => ({ ...base(locale), schemaVersion: '2.1.0', operatorRecords: records });

test('a dossier without records has no key in its scope and no line about them', () => {
  assert.equal('operatorRecords' in buildScope(base()), false);
  assert.doesNotMatch(dossierPdfLines2(base()).join('\n'), /Operator records/u);
});

test('records are counted per register and drawn from the dossier alone, long values cut, unstated fields left out, in three languages', () => {
  const dossier = withRecords([record(1), record(2)]);
  assert.deepEqual(validateDossier2(dossier).problems, []);
  assert.deepEqual(buildScope(dossier).operatorRecords, { later_register: 2 });
  const lines = dossierPdfLines2(dossier).join('\n');
  assert.match(lines, /Operator records \(not assessed\)/u);
  assert.match(lines, /A register of a later release \(2\)/u);
  assert.doesNotMatch(lines, /x{201}|empty=/u);
  assert.match(dossierPdfLines2(withRecords([record(1)], 'pl')).join('\n'), /Zapisy operatora/u);
  assert.match(dossierPdfLines2(withRecords([record(1)], 'de')).join('\n'), /Erfassungen des Akteurs/u);
});

test('the PDF draws at most the limit of one register and states how many it leaves out', () => {
  const lines = dossierPdfLines2(withRecords(Array.from({ length: PDF_RECORDS_PER_REGISTER + 7 }, (_, index) => record(index))));
  assert.equal(lines.filter((line) => line.startsWith('- note=')).length, PDF_RECORDS_PER_REGISTER);
  assert.ok(lines.some((line) => line.includes('7 further') || line.includes('7 ')));
});

test('a record is not a result: an outcome, a rule, a duplicate, an empty list or a missing id is refused', () => {
  const codes = (records) => validateDossier2(withRecords(records)).problems.map((item) => item.code);
  assert.ok(codes([record(1, { outcome: 'PASS' })]).includes('RECORD_NOT_A_RESULT'));
  assert.ok(codes([{ ...record(1), ruleId: 'R' }]).includes('RECORD_NOT_A_RESULT'));
  assert.ok(codes([record(1), record(1)]).includes('RECORD_ID_DUPLICATE'));
  assert.ok(codes([]).includes('DOSSIER_ARRAY'));
  assert.ok(codes([{ register: 'a', title: 'b', record: {} }]).includes('RECORD_INVALID'));
});

test('schema 2.1.0 holds the records and 2.0.0 does not; a verifier names the version it does not know', () => {
  const codes = (dossier) => validateDossier2(dossier).problems.map((item) => item.code);
  assert.deepEqual(codes(base()), [], 'control: a dossier without records stays 2.0.0');
  assert.deepEqual(codes(withRecords([record(1)])), []);
  assert.ok(codes({ ...withRecords([record(1)]), schemaVersion: '2.0.0' }).includes('DOSSIER_SCHEMA_VERSION'));
  assert.ok(codes({ ...base(), schemaVersion: '2.1.0' }).includes('DOSSIER_SCHEMA_VERSION'));
  assert.ok(codes({ ...base(), schemaVersion: '2.2.0' }).includes('DOSSIER_SCHEMA_VERSION'));
});
