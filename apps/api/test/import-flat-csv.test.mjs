// The catalogue CSV of /v1/imports read for POST /v2/imports?kind=master-data (media type text/csv): pure, no database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAcmeSupplementalCsv } from '@openppwr/testing';
import { readFlatCatalogueCsv } from '../src/import-flat-csv.mjs';
import { previewOf, readImportFile } from '../src/import-unified-service.mjs';
import { describeImportKind, importKind } from '../src/import-kinds.mjs';

const HEADER = 'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds';

test('the ACME supplemental file is read, its marker line skipped, and the type becomes a level', () => {
  const read = readFlatCatalogueCsv(`# FICTIONAL ACME SAMPLE\n${createAcmeSupplementalCsv()}\n`);
  assert.ok(read.payload.packaging.length > 0);
  assert.equal(read.findings.length, 0);
  for (const row of read.payload.packaging) {
    assert.ok(!('packagingType' in row) && !('country' in row) && !('recycledContentPct' in row));
  }
});

test('the three columns version 2 does not keep: type is translated, country and share are left out with a counted warning', () => {
  const read = readFlatCatalogueCsv(`${HEADER}\nP1,One,sales,DE,S1,30,B1,1,C1\nP2,Two,reusable,PL,S1,,B2,1,C1\nP3,Three,transport,PL,S1,10,B3,1,C1\n`);
  const [p1, p2, p3] = read.payload.packaging;
  assert.equal(p1.packagingLevel, 'sales');
  assert.equal(p2.reusable, true);
  assert.equal(p2.packagingLevel, undefined);
  assert.equal(p3.packagingLevel, 'transport');
  const warning = (column) => read.warnings.find((item) => item.column === column);
  assert.equal(warning('country').rows, 3);
  assert.equal(warning('recycledContentPct').rows, 2, 'an empty cell is not a stated share');
  // Negative control: a file that states neither has no warning.
  const clean = readFlatCatalogueCsv(`${HEADER}\nP1,One,sales,,S1,,B1,1,C1\n`);
  assert.deepEqual(clean.warnings.map((item) => item.column), []);
});

test('an unknown packaging type is a row finding, not a silent drop', () => {
  const read = readFlatCatalogueCsv(`${HEADER}\nP1,One,crate,DE,S1,,B1,1,C1\n`);
  assert.equal(read.findings.length, 1);
  assert.equal(read.findings[0].code, 'PACKAGING_TYPE_INVALID');
  assert.equal(read.findings[0].column, 'packagingType');
});

test('a header that is not the catalogue header is refused with the code of /v2', () => {
  assert.throws(() => readFlatCatalogueCsv('id,name\nP1,One\n'), (error) => error.status === 422 && typeof error.code === 'string');
  assert.throws(() => readFlatCatalogueCsv(''), (error) => error.status === 422);
});

test('master-data takes JSON and text/csv; every other kind keeps one media type', () => {
  assert.deepEqual(describeImportKind(importKind('master-data')).contentTypes, ['application/json', 'text/csv']);
  assert.deepEqual(describeImportKind(importKind('market-quantities')).contentTypes, ['text/csv']);
});

test('the preview carries differences, the packaging that needs a decision and the re-assessment count; a decision moves it out of "missing"', () => {
  const summary = {
    counts: null, differences: [{ entity: 'packaging', id: 'P1', action: 'update', fields: [{ field: 'name', before: 'a', after: 'b' }] }],
    decisionsRequired: ['P1', 'P2'], packagingNeedingDecision: [{ packagingId: 'P1', reasons: ['packaging'] }, { packagingId: 'P2', reasons: ['bom'] }], unusedDecisions: [],
  };
  const none = previewOf(summary);
  assert.deepEqual(none.reassessment, { packagingAffected: 2, reassessmentRequired: 0, decisionsMissing: 2 });
  assert.equal(none.differences[0].fields[0].after, 'b');
  const decided = previewOf({ ...summary, decisionsRequired: [] }, { decisions: { P1: { conformityMayBeAffected: true, reassessmentRequired: true }, P2: { conformityMayBeAffected: false, reassessmentRequired: false } } });
  assert.deepEqual(decided.reassessment, { packagingAffected: 2, reassessmentRequired: 1, decisionsMissing: 0 });
  assert.deepEqual(previewOf(summary, { warnings: [{ code: 'COLUMN_NOT_STORED', column: 'country', rows: 1, message: 'm' }] }).warnings.length, 1);
});

test('one catalogue CSV travels with the decisions of Article 15(4) in the JSON envelope; the form needs exactly one source', () => {
  const csv = `${HEADER}\nP1,One,sales,DE,S1,30,B1,1,C1\n`;
  const decisions = { '*': { conformityMayBeAffected: false } };
  const read = readImportFile(importKind('master-data'), Buffer.from(JSON.stringify({ catalogueCsv: csv, decisions })), 'application/json');
  assert.deepEqual(read.decisions, decisions);
  assert.equal(read.payload.packaging[0].id, 'P1');
  assert.equal(read.warnings.length > 0, true, 'the left-out columns are still reported');
  assert.equal(readImportFile(importKind('master-data'), Buffer.from(JSON.stringify({ catalogueCsv: csv })), 'application/json').decisions, null);
  // Control: two sources, or a source that is not text, are refused.
  assert.throws(() => readImportFile(importKind('master-data'), Buffer.from(JSON.stringify({ catalogueCsv: csv, payload: {} })), 'application/json'), (error) => error.code === 'IMPORT_BODY_INVALID');
  assert.throws(() => readImportFile(importKind('master-data'), Buffer.from(JSON.stringify({ catalogueCsv: 5 })), 'application/json'), (error) => error.code === 'IMPORT_BODY_INVALID');
});
