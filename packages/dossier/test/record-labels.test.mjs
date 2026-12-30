// The PDF of schema 2.2.0: names instead of identifiers, labels instead of field names, and the catalog those labels come from is frozen.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { stableStringify } from '../src/v1/index.mjs';
import { dossierPdfLines2 } from '../src/v2/build.mjs';
import { RECORD_LABELS } from '../src/v2/record-labels.mjs';
import { validateDossier2 } from '../src/v2/validate.mjs';

const OPERATOR = '11111111-2222-4333-8444-555555555555';
const dossier = (schemaVersion, locale = 'en', references = { [OPERATOR]: 'Fictional Packaging GmbH', 'P-1': 'Fictional bottle' }) => ({
  schemaVersion, locale, organization: { name: 'Fictional' }, generatedAt: '2026-12-30T10:00:00.000Z', auditVerification: { valid: true },
  subjectKinds: ['packaging'], packaging: [{ id: 'P-1', name: 'Fictional bottle' }], gaps: [], evidence: [],
  assessments: [{ id: 'a-1', ruleId: 'R', ruleVersion: '1', outcome: 'PASS', packagingId: 'P-1', subject: { kind: 'packaging', packagingId: 'P-1' } }],
  operatorRecords: [{ register: 'data_carriers', title: 'Data carriers', references, withheldFields: ['contactPersonEmail'],
    record: { id: 'r-1', operatorId: OPERATOR, packagingId: 'P-1', carrierType: 'qr_code', firmlyAttached: true, addedLater: 'kept', recordedAt: '2026-12-01T00:00:00.000Z' } }],
});

test('schema 2.2.0 draws names and labels, and keeps the name of a field it does not know', () => {
  const value = dossier('2.2.0');
  assert.deepEqual(validateDossier2(value).problems, []);
  const lines = dossierPdfLines2(value).join('\n');
  const { fields, values, yes } = RECORD_LABELS.en;
  assert.match(lines, /- addedLater: kept; /u);
  assert.ok(lines.includes(`${fields.operatorId}: Fictional Packaging GmbH`));
  assert.ok(lines.includes(`${fields.carrierType}: ${values.carrierType.qr_code}`));
  assert.ok(lines.includes(`${fields.firmlyAttached}: ${yes}`));
  assert.ok(lines.includes(`packaging Fictional bottle (P-1) | R 1`));
  assert.ok(lines.includes(fields.contactPersonEmail));
  assert.ok(!lines.includes(OPERATOR), 'no identifier where a name is known');
  assert.ok(dossierPdfLines2(dossier('2.2.0', 'pl')).join('\n').includes(RECORD_LABELS.pl.fields.operatorId));
});

test('schema 2.1.0 draws as before and refuses references', () => {
  const lines = dossierPdfLines2({ ...dossier('2.1.0'), operatorRecords: dossier('2.1.0').operatorRecords.map(({ references, ...item }) => item) }).join('\n');
  assert.match(lines, new RegExp(`operatorId=${OPERATOR}`, 'u'));
  assert.match(lines, /packaging packagingId=P-1/u);
  assert.ok(validateDossier2(dossier('2.1.0')).problems.some((problem) => problem.code === 'DOSSIER_SCHEMA_VERSION'));
  assert.ok(validateDossier2(dossier('2.2.0', 'en', { [OPERATOR]: 5 })).problems.some((problem) => problem.code === 'RECORD_INVALID'));
});

test('the catalog of schema 2.2.0 is frozen: other words make issued dossiers fail their verification', () => {
  assert.equal(createHash('sha256').update(stableStringify(RECORD_LABELS)).digest('hex'), '27d00b6409292318eb35395c32164994fb052878b5fe86a78d0e728462a1c7d1');
});

test('schema 2.3.0 names the operator a result is about, needs the names, and is refused without them', () => {
  const value = { ...dossier('2.3.0'), subjectKinds: ['operator'], subjectNames: [{ id: OPERATOR, name: 'Fictional Packaging GmbH' }],
    assessments: [{ id: 'a-2', ruleId: 'R', ruleVersion: '1', outcome: 'PASS', subject: { kind: 'operator', operatorId: OPERATOR } }] };
  assert.deepEqual(validateDossier2(value).problems, []);
  const lines = dossierPdfLines2(value).join('\n');
  assert.ok(lines.includes('operator operator=Fictional Packaging GmbH | R 1'));
  assert.ok(!lines.includes(OPERATOR));
  const { subjectNames, ...without } = value;
  assert.ok(validateDossier2(without).problems.some((problem) => problem.code === 'DOSSIER_SCHEMA_VERSION'));
  assert.ok(validateDossier2({ ...dossier('2.2.0'), subjectNames }).problems.some((problem) => problem.code === 'DOSSIER_SCHEMA_VERSION'));
  const { operatorRecords, ...plain } = value;
  assert.deepEqual(validateDossier2(plain).problems, [], 'a review without records is 2.3.0 too');
});
