import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeMasterDataFiles, MASTER_DATA_FILE_KINDS, masterDataTemplate, readMasterDataCsv } from '../src/master-data-csv.mjs';
import { masterDataMessage, masterDataMessageCodes, masterDataMessageLocales } from '../src/master-data-messages.mjs';
import { parseDecisions } from '../src/master-data-service.mjs';
import { readMasterDataRequest } from '../src/master-data-routes.mjs';

test('the five files read into the import payload; absent cells stay absent', () => {
  const read = readMasterDataCsv({
    suppliers: 'id,name\nS1,"A, B"\n',
    materials: 'id,name,family,isPlastic\nM1,Film,plastic,true\n',
    components: 'id,name,materialId,supplierId,massG\nC1,Wrap,M1,S1,2.5\n',
    packaging: 'id,name,massValue,massUnit,reusable\nP1,Box,0.05,kg,false\n',
    'bom-lines': 'packagingId,bomId,bomVersion,componentId,quantity,unit\nP1,B1,2,C1,3,piece\nP1,B1,2,C2,1.5,g\n',
  });
  assert.deepEqual(read.errors, []);
  assert.equal(read.payload.suppliers[0].name, 'A, B');
  assert.deepEqual(read.payload.materials[0], { id: 'M1', name: 'Film', family: 'plastic', isPlastic: true });
  assert.deepEqual(read.payload.packaging[0], { id: 'P1', name: 'Box', mass: { value: 0.05, unit: 'kg' }, reusable: false, bom: { id: 'B1', version: 2, lines: [{ componentId: 'C1', quantity: 3, unit: 'piece' }, { componentId: 'C2', quantity: 1.5, unit: 'g' }] } });
  assert.ok(!('recycledContentPct' in read.payload.packaging[0]), 'an empty or absent column is not stated');
  assert.equal(read.rowsChecked, 6);
});

test('negative controls: every kind of bad cell is reported with file, row and column and nothing is guessed', () => {
  const cases = [
    ['packaging', 'id,recycledContentPct\nP1,1e3\n', 'recycledContentPct', 'MASTER_DATA_CSV_NUMBER_INVALID'],
    ['packaging', 'id,recycledContentPct\nP1,"40,5"\n', 'recycledContentPct', 'MASTER_DATA_CSV_NUMBER_INVALID'],
    ['packaging', 'id,recycledContentPct\nP1,0x10\n', 'recycledContentPct', 'MASTER_DATA_CSV_NUMBER_INVALID'],
    ['packaging', 'id,reusable\nP1,yes\n', 'reusable', 'MASTER_DATA_CSV_BOOLEAN_INVALID'],
    ['packaging', 'id,foodContact\nP1,1\n', 'foodContact', 'MASTER_DATA_CSV_BOOLEAN_INVALID'],
    ['packaging', 'id,massValue\nP1,5\n', 'massUnit', 'MASTER_DATA_CSV_PAIR_INCOMPLETE'],
    ['packaging', 'id,volumeUnit\nP1,ml\n', 'volumeValue', 'MASTER_DATA_CSV_PAIR_INCOMPLETE'],
    ['packaging', 'id,composition\nP1,P2\n', 'composition', 'MASTER_DATA_CSV_COMPOSITION_INVALID'],
    ['packaging', 'id,composition\nP1,P2:0\n', 'composition', 'MASTER_DATA_CSV_COMPOSITION_INVALID'],
    ['bom-lines', 'packagingId,bomId,bomVersion,componentId,quantity,unit\nP1,B,0,C,1,g\n', 'bomVersion', 'MASTER_DATA_CSV_NUMBER_INVALID'],
    ['bom-lines', 'packagingId,bomId,bomVersion,componentId,quantity,unit\nP1,B,1,C,0x1,g\n', 'quantity', 'MASTER_DATA_CSV_NUMBER_INVALID'],
    ['components', 'id,name,materialId,supplierId,massG\nC,n,M,S,\n', null, null],
  ];
  for (const [kind, text, column, code] of cases) {
    const { errors } = readMasterDataCsv({ [kind]: text });
    if (code === null) { assert.deepEqual(errors, [], `${kind}: an empty required-looking cell is the validator's finding, not the reader's`); continue; }
    assert.equal(errors.length, 1, `${kind}: ${text}`);
    assert.deepEqual([errors[0].file, errors[0].row, errors[0].column, errors[0].code], [kind, 2, column, code]);
  }
});

test('structural refusals: unknown header, missing required column, duplicate column, width, duplicate id, bill inconsistency, unknown kind', () => {
  assert.equal(readMasterDataCsv({ suppliers: 'id,nope\nS,x\n' }).errors[0].code, 'BULK_HEADER_INVALID');
  assert.equal(readMasterDataCsv({ suppliers: 'name\nx\n' }).errors[0].code, 'BULK_HEADER_INVALID');
  assert.equal(readMasterDataCsv({ suppliers: 'id,id,name\nS,S,x\n' }).errors[0].code, 'BULK_HEADER_INVALID');
  const width = readMasterDataCsv({ suppliers: 'id,name\nS,x,y\nT,y\n' });
  assert.deepEqual(width.errors.map((item) => [item.file, item.row, item.code]), [['suppliers', 2, 'BULK_ROW_WIDTH_INVALID']]);
  assert.equal(readMasterDataCsv({ packaging: 'id\nP\nP\n' }).errors[0].code, 'MASTER_DATA_CSV_DUPLICATE_ID');
  const bills = readMasterDataCsv({ 'bom-lines': 'packagingId,bomId,bomVersion,componentId,quantity,unit\nP,B1,1,C,1,g\nP,B2,1,D,1,g\nP,B1,2,E,1,g\n' });
  assert.deepEqual(bills.errors.map((item) => [item.row, item.column, item.code]), [[3, 'bomId', 'MASTER_DATA_CSV_BOM_INCONSISTENT'], [4, 'bomVersion', 'MASTER_DATA_CSV_BOM_INCONSISTENT']]);
  assert.throws(() => readMasterDataCsv({ nope: 'a\n' }), { code: 'MASTER_DATA_FILES_INVALID' });
  assert.throws(() => readMasterDataCsv({}), { code: 'MASTER_DATA_FILES_INVALID' });
  assert.throws(() => readMasterDataCsv(null), { code: 'MASTER_DATA_FILES_INVALID' });
  const syntax = readMasterDataCsv({ suppliers: 'id,name\nS,"open\n' });
  assert.ok(syntax.errors.length > 0, 'an unterminated quote is a syntax error, not a shifted column');
});

test('a bill-of-materials file alone is a bill-only row for a stored packaging, and every error points at its line', () => {
  const read = readMasterDataCsv({ 'bom-lines': 'packagingId,bomId,bomVersion,componentId,quantity,unit\nP9,B,3,C,1,piece\n' });
  assert.deepEqual(read.payload.packaging.map((row) => row.id), ['P9']);
  assert.equal(read.sources.get(read.payload.packaging[0]).file, 'bom-lines');
});

test('templates: the header of every kind, and the description lists the same columns', () => {
  const described = describeMasterDataFiles();
  assert.deepEqual(described.map((item) => item.file), MASTER_DATA_FILE_KINDS);
  for (const item of described) assert.equal(masterDataTemplate(item.file).trim(), item.columns.map((column) => column.name).join(','));
  assert.equal(masterDataTemplate('nope'), null);
  assert.ok(described.find((item) => item.file === 'packaging').columns.some((column) => column.name === 'contactSensitivity'));
  for (const name of ['packagingLevel', 'reusable', 'volumeValue', 'contentVolumeCm3']) assert.ok(described.find((item) => item.file === 'packaging').columns.some((column) => column.name === name), name);
});

test('decisions: the finding and the re-assessment are the person\'s, and Article 15(4) binds them together', () => {
  assert.equal(parseDecisions(undefined).size, 0);
  assert.deepEqual([...parseDecisions({ P: { conformityMayBeAffected: false, reassessmentRequired: true, note: ' x ' } })], [['P', { conformityMayBeAffected: false, reassessmentRequired: true, changeKind: null, note: 'x', changedAt: null }]]);
  for (const bad of [
    { P: { conformityMayBeAffected: true, reassessmentRequired: false } },
    { P: { conformityMayBeAffected: false } },
    { P: { reassessmentRequired: false } },
    { P: { conformityMayBeAffected: 'no', reassessmentRequired: false } },
    { P: { conformityMayBeAffected: false, reassessmentRequired: false, changeKind: 'whatever' } },
    { P: { conformityMayBeAffected: false, reassessmentRequired: false, changedAt: '22.12.2026' } },
    { P: { conformityMayBeAffected: false, reassessmentRequired: false, note: 'x'.repeat(1001) } },
    { P: 'no' }, [], 'text',
  ]) assert.throws(() => parseDecisions(bad), { code: 'MASTER_DATA_DECISION_INVALID' }, JSON.stringify(bad));
});

test('the request body: exactly one of payload and files, no unknown key, only the update mode', () => {
  const body = (value) => readMasterDataRequest(Buffer.from(JSON.stringify(value)));
  assert.deepEqual(body({ payload: {} }).payload, {});
  for (const bad of [{}, { payload: {}, files: {} }, { payload: {}, extra: 1 }, { payload: {}, dryRun: 'true' }, [], null]) assert.throws(() => body(bad), { code: 'MASTER_DATA_REQUEST_INVALID' });
  assert.throws(() => body({ payload: {}, mode: 'create' }), { code: 'IMPORT_MODE_INVALID' });
  assert.throws(() => readMasterDataRequest(Buffer.from('{')), { code: 'MASTER_DATA_REQUEST_INVALID' });
  assert.throws(() => readMasterDataRequest(Buffer.alloc(0)), { code: 'MASTER_DATA_REQUEST_INVALID' });
});

test('messages: every code has a text in every language, and none is a placeholder', () => {
  for (const locale of masterDataMessageLocales()) {
    for (const code of masterDataMessageCodes()) {
      const text = masterDataMessage(locale, code);
      assert.ok(typeof text === 'string' && text.length > 10 && !text.includes('{'), `${locale} ${code}`);
    }
  }
  assert.deepEqual(masterDataMessageLocales(), ['en', 'pl', 'de']);
  assert.equal(masterDataMessage('fr', 'MASTER_DATA_VALIDATION_FAILED'), masterDataMessage('en', 'MASTER_DATA_VALIDATION_FAILED'));
  assert.equal(masterDataMessage('en', 'NOT_A_CODE', 'fallback'), 'fallback');
});
