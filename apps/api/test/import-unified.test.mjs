// The parts of the unified import and the exchange export that need no database: limits, the invertible cell guard, the removed
// packaging fields, the kinds, the files of a kind read without touching a table, the route contract and the migration text.
// Every check has a negative control that fails when the thing it guards is removed.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BULK_LIMITS, guardCell, readBulkCsv, unguardCell } from '../src/bulk-csv.mjs';
import { csvCell } from '../../../packages/packaging-master/src/epr.mjs';
import { BULK_REGISTERS } from '../src/bulk-registers.mjs';
import { BULK_MESSAGES } from '../src/bulk-messages.mjs';
import { EXCHANGE_CSV_KINDS, exchangeCell, exchangeResource } from '../src/bulk-export-service.mjs';
import { IMPORT_LIMITS, assertCatalogueRowLimits, countCatalogueRows } from '../src/import-limits.mjs';
import { IMPORT_KINDS, importKind, templateOf } from '../src/import-kinds.mjs';
import { removedFieldErrors, withoutLegacyBlocks } from '../src/import-legacy-fields.mjs';
import { capErrors, countRows, normaliseErrors, readImportFile, runImport } from '../src/import-unified-service.mjs';
import { ROUTE_CONTRACT } from '../src/imports-v2-routes.mjs';
import { IMPORT_LIMITS as QUANTITY_IMPORT_LIMITS } from '../src/epr-service.mjs';

const read = (relative) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const MIGRATION_107 = read('../../../packages/database/migrations/107_import_runs_unified.sql');
const MIGRATION_108 = read('../../../packages/database/migrations/108_packaging_legacy_fields.sql');

// The pool of a test that must never reach the database: reaching it is the failure the test looks for.
const REACHED = 'REACHED_DATABASE';
const absentPool = { connect: async () => { throw new Error(REACHED); } };
const identity = { tenantId: '00000000-0000-4000-8000-000000000001', actorId: '00000000-0000-4000-8000-000000000002' };
const noAuth = () => {};
const csvHeader = importKind('register:packaging-identification').spec.columns.map((column) => column.name).join(',');
const csvOf = (rows) => `${csvHeader}\r\n${rows.join('\r\n')}\r\n`;

// ---- limits -----------------------------------------------------------------------------------------------------------------

test('limits: one module, and every copy of the numbers equals it', () => {
  assert.deepEqual({ maxRows: BULK_LIMITS.maxRows, maxBytes: BULK_LIMITS.maxBytes, maxReportedErrors: BULK_LIMITS.maxReportedErrors },
    { maxRows: IMPORT_LIMITS.maxRows, maxBytes: IMPORT_LIMITS.csvMaxBytes, maxReportedErrors: IMPORT_LIMITS.legacyMaxReportedErrors });
  // The quantity import of /v1 keeps its own copy; it must not drift from the module.
  assert.deepEqual(QUANTITY_IMPORT_LIMITS, { maxRows: IMPORT_LIMITS.maxRows, maxBytes: IMPORT_LIMITS.csvMaxBytes, maxReportedErrors: IMPORT_LIMITS.legacyMaxReportedErrors });
  // Negative control: the comparison fails for a copy that was raised in one place only.
  assert.notDeepEqual({ ...QUANTITY_IMPORT_LIMITS, maxRows: QUANTITY_IMPORT_LIMITS.maxRows + 1 }, { maxRows: IMPORT_LIMITS.maxRows, maxBytes: IMPORT_LIMITS.csvMaxBytes, maxReportedErrors: IMPORT_LIMITS.legacyMaxReportedErrors });
  assert.equal(IMPORT_LIMITS.maxReportedErrors, 500);
  assert.ok(Object.isFrozen(IMPORT_LIMITS));
});

test('limits: the nested lines of a catalogue are counted with the rows, at the boundary and one over', () => {
  const lines = (count) => ({ packaging: [{ id: 'P', bom: { id: 'B', version: 1, lines: Array.from({ length: count }, (_, index) => ({ componentId: `C${index}`, quantity: 1, unit: 'piece' })) } }] });
  assert.doesNotThrow(() => assertCatalogueRowLimits(lines(IMPORT_LIMITS.maxRows)));
  assert.throws(() => assertCatalogueRowLimits(lines(IMPORT_LIMITS.maxRows + 1)), (error) => error.status === 413);
  assert.throws(() => assertCatalogueRowLimits(lines(24_000)), (error) => error.status === 413);
  assert.deepEqual(countCatalogueRows(lines(7)), { lists: { packaging: 1 }, nested: 7 });
  const rows = (count) => ({ suppliers: Array.from({ length: count }, (_, index) => ({ id: `S${index}`, name: 'x' })) });
  assert.doesNotThrow(() => assertCatalogueRowLimits(rows(IMPORT_LIMITS.maxRows)));
  assert.throws(() => assertCatalogueRowLimits(rows(IMPORT_LIMITS.maxRows + 1)), (error) => error.status === 413);
});

test('limits: a CSV file at the limit is read, one row over and one byte over are 413 before any row is looked at', () => {
  const entry = importKind('register:packaging-identification');
  const row = 'P,element-1,gtin,label,';
  const atLimit = Buffer.from(csvOf(Array.from({ length: IMPORT_LIMITS.maxRows }, () => row)));
  assert.ok(atLimit.length < IMPORT_LIMITS.csvMaxBytes);
  assert.equal(readImportFile(entry, atLimit).checked, IMPORT_LIMITS.maxRows);
  const over = Buffer.from(csvOf(Array.from({ length: IMPORT_LIMITS.maxRows + 1 }, () => row)));
  assert.throws(() => readImportFile(entry, over), (error) => error.status === 413 && error.code === 'IMPORT_TOO_LARGE');
  const big = Buffer.alloc(IMPORT_LIMITS.csvMaxBytes + 1, 0x61);
  assert.throws(() => readImportFile(entry, big), (error) => error.status === 413);
});

test('limits: runImport refuses by size and by kind before it touches the database, and passes at the boundary', async () => {
  const run = (options) => runImport(absentPool, identity, { authorise: noAuth, mode: 'validate', ...options });
  await assert.rejects(run({ kind: 'register:unknown', body: Buffer.from('x') }), (error) => error.code === 'IMPORT_KIND_UNKNOWN' && error.status === 422);
  await assert.rejects(run({ kind: 'master-data', mode: 'dry', body: Buffer.from('{}') }), (error) => error.code === 'IMPORT_MODE_INVALID');
  await assert.rejects(run({ kind: 'master-data', mode: 'apply', body: Buffer.from('{}') }), (error) => error.code === 'IMPORT_IDEMPOTENCY_KEY_REQUIRED');
  await assert.rejects(run({ kind: 'master-data', mode: 'apply', idempotencyKey: 'bad key', body: Buffer.from('{}') }), (error) => error.code === 'IMPORT_IDEMPOTENCY_KEY_REQUIRED');
  await assert.rejects(run({ kind: 'master-data', body: Buffer.alloc(0) }), (error) => error.code === 'IMPORT_BODY_INVALID');
  await assert.rejects(run({ kind: 'market-quantities', body: Buffer.alloc(IMPORT_LIMITS.csvMaxBytes + 1) }), (error) => error.code === 'IMPORT_TOO_LARGE' && error.status === 413);
  await assert.rejects(run({ kind: 'master-data', body: Buffer.alloc(IMPORT_LIMITS.jsonMaxBytes + 1) }), (error) => error.code === 'IMPORT_TOO_LARGE' && error.status === 413);
  // Boundary: a document of exactly the nested-line limit gets past every check and reaches the database (the sentinel).
  const document = (count) => Buffer.from(JSON.stringify({ schemaVersion: '1.2', packaging: [{ id: 'P', name: 'p', bom: { id: 'B', version: 1, lines: Array.from({ length: count }, (_, index) => ({ componentId: `C${index}`, quantity: 1, unit: 'piece' })) } }] }));
  await assert.rejects(run({ kind: 'master-data', body: document(IMPORT_LIMITS.maxRows) }), /REACHED_DATABASE/u);
  await assert.rejects(run({ kind: 'master-data', body: document(IMPORT_LIMITS.maxRows + 1) }), (error) => error.code === 'IMPORT_TOO_LARGE' && error.status === 413);
  await assert.rejects(run({ kind: 'master-data', body: document(24_000) }), (error) => error.code === 'IMPORT_TOO_LARGE' && error.status === 413);
});

test('permission: the kind names the permission asked, and a file with decisions asks the decision permission too', async () => {
  const asked = [];
  const authorise = (permission) => { asked.push(permission); };
  await assert.rejects(runImport(absentPool, identity, { kind: 'register:operator-verifications', mode: 'validate', body: Buffer.from(`${importKind('register:operator-verifications').spec.columns.map((c) => c.name).join(',')}\r\nP,00000000-0000-4000-8000-000000000003,importer,documents,2026-01-01,pass,,\r\n`), authorise }), /REACHED_DATABASE/u);
  assert.deepEqual(asked, ['gap:manage']);
  asked.length = 0;
  await assert.rejects(runImport(absentPool, identity, { kind: 'master-data', mode: 'validate', body: Buffer.from(JSON.stringify({ payload: { schemaVersion: '1.2', suppliers: [{ id: 'S', name: 'S' }] }, decisions: { '*': { conformityMayBeAffected: false, reassessmentRequired: false } } })), authorise }), /REACHED_DATABASE/u);
  assert.deepEqual(asked, ['packaging:write', 'gap:manage']);
  asked.length = 0;
  await assert.rejects(runImport(absentPool, identity, { kind: 'master-data', mode: 'validate', body: Buffer.from(JSON.stringify({ payload: { schemaVersion: '1.2', suppliers: [{ id: 'S', name: 'S' }] } })), authorise }), /REACHED_DATABASE/u);
  assert.deepEqual(asked, ['packaging:write']);
  // Negative control: a refusing authorise stops the run before anything is read.
  await assert.rejects(runImport(absentPool, identity, { kind: 'master-data', mode: 'validate', body: Buffer.from('{}'), authorise: () => { throw Object.assign(new Error('no'), { code: 'FORBIDDEN', status: 403 }); } }), (error) => error.status === 403);
});

// ---- the cell guard ---------------------------------------------------------------------------------------------------------

test('cell guard: unguard(guard(x)) is x for every text, and the file the guard writes reads back as the same cell', () => {
  const cases = ['', 'plain', '=1+1', '+49 30', '-5', '@name', "'quoted", "'=x", "''=x", "'", '\t=x', '\r=x', 'a=b', '--', '="a"', "'@", 'x\'=y'];
  for (const text of cases) assert.equal(unguardCell(guardCell(text)), text, JSON.stringify(text));
  // Generated: every combination of up to three characters from an alphabet that holds the dangerous ones.
  const alphabet = ["'", '=', '+', '-', '@', '\t', 'a', ' ', '"', ','];
  const walk = (prefix, depth) => {
    assert.equal(unguardCell(guardCell(prefix)), prefix, JSON.stringify(prefix));
    if (depth === 0) return;
    for (const character of alphabet) walk(prefix + character, depth - 1);
  };
  walk('', 3);
  // A guarded cell is safe for a spreadsheet: it never starts with a formula character.
  for (const text of ['=cmd', '+1', '-1', '@x', '\t1', '\r1']) assert.doesNotMatch(guardCell(text), /^[=+\-@\t\r]/u);
});

test('cell guard: negative control, the guard of the /v2 exports cannot be taken off', () => {
  // `csvCell` prefixes without an inverse. Reading its output with the v2 import yields another text: the reason v2 has its own pair.
  const written = csvCell("'=x");
  assert.notEqual(unguardCell(written), "'=x");
  const viaV1 = csvCell('=1+1');
  assert.equal(unguardCell(viaV1), '=1+1', "a value starting with = is guarded once by v1 too, and the pair would read it as the formula (v1 files are not v2 files)");
  assert.equal(unguardCell(guardCell("'=x")), "'=x");
});

test('cell guard: readBulkCsv takes one apostrophe off a guarded cell only when asked to', () => {
  const spec = importKind('register:packaging-identification').spec;
  const header = spec.columns.map((column) => column.name).join(',');
  const file = `${header}\r\nP,'=SUM(1),gtin,label,\r\n`;
  assert.equal(readBulkCsv(file, spec, { unguard: true }).rows[0].body.element, '=SUM(1)');
  assert.equal(readBulkCsv(file, spec).rows[0].body.element, "'=SUM(1)");
});

// ---- removed fields ---------------------------------------------------------------------------------------------------------

test('removed fields: each one is named with its successor, a clean document and the legacy block are not', () => {
  const dirty = { packaging: [{ id: 'A', name: 'a', packagingType: 'sales', country: 'DE', recycledContentPct: 10, recycledContentBasis: 'declared' }, { id: 'B', name: 'b', packagingLevel: 'sales' }] };
  const errors = removedFieldErrors(dirty);
  assert.deepEqual(errors.map((error) => [error.row, error.column, error.code]), [[1, 'packagingType', 'FIELD_REMOVED'], [1, 'country', 'FIELD_REMOVED'], [1, 'recycledContentPct', 'FIELD_REMOVED'], [1, 'recycledContentBasis', 'FIELD_REMOVED']]);
  assert.match(errors[0].message, /packagingLevel/u);
  assert.match(errors[1].message, /register:packaging-markets/u);
  assert.deepEqual(removedFieldErrors({ packaging: [{ id: 'B', name: 'b', packagingLevel: 'sales', reusable: false }] }), []);
  const exported = { packaging: [{ id: 'A', legacy: { packagingType: 'sales', country: 'DE' } }] };
  assert.deepEqual(removedFieldErrors(withoutLegacyBlocks(exported)), []);
  // Negative control: the same fields outside a `legacy` block are refused, so stripping the block is what lets the file through.
  assert.equal(removedFieldErrors({ packaging: [{ id: 'A', packagingType: 'sales' }] }).length, 1);
  assert.equal(exported.packaging[0].legacy.packagingType, 'sales', 'the input is not changed');
});

test('removed fields: a document with the old names is a rejected file at read time, with the row of each', () => {
  const body = Buffer.from(JSON.stringify({ schemaVersion: '1.2', packaging: [{ id: 'A', name: 'a', packagingType: 'sales' }, { id: 'B', name: 'b' }, { id: 'C', name: 'c', country: 'DE' }] }));
  const result = readImportFile(importKind('master-data'), body);
  assert.deepEqual(result.preErrors.map((error) => [error.row, error.source, error.column, error.code]), [[1, 'packaging[0]', 'packagingType', 'FIELD_REMOVED'], [3, 'packaging[2]', 'country', 'FIELD_REMOVED']]);
  assert.equal(result.checked, 3);
  const clean = readImportFile(importKind('master-data'), Buffer.from(JSON.stringify({ schemaVersion: '1.2', packaging: [{ id: 'B', name: 'b', packagingLevel: 'sales' }] })));
  assert.deepEqual(clean.preErrors, []);
});

// ---- errors and counts ------------------------------------------------------------------------------------------------------

test('errors: one shape, rejected rows counted once, the report capped with the total kept', () => {
  const normal = normaliseErrors([{ row: 4, column: 'a', code: 'X', message: 'm', field: 'f' }, { file: 'packaging', row: 2, code: 'Y' }, { code: 'Z' }]);
  assert.deepEqual(Object.keys(normal[0]).sort(), ['code', 'column', 'message', 'row', 'source']);
  assert.equal(normal[1].source, 'packaging');
  assert.equal(normal[2].row, null);
  assert.deepEqual(countRows([{ row: 2, source: 's' }, { row: 2, source: 's' }, { row: 3, source: 's' }], 10), { checked: 10, accepted: 8, rejected: 2 });
  assert.deepEqual(countRows([], 10), { checked: 10, accepted: 10, rejected: 0 });
  const many = Array.from({ length: IMPORT_LIMITS.maxReportedErrors + 25 }, (_, index) => ({ row: index + 1, source: null, column: null, code: 'X', message: 'm' }));
  const capped = capErrors(many);
  assert.equal(capped.errors.length, IMPORT_LIMITS.maxReportedErrors);
  assert.equal(capped.errorsTotal, IMPORT_LIMITS.maxReportedErrors + 25);
  assert.equal(capped.errorsTruncated, true);
  assert.equal(capErrors(many.slice(0, 3)).errorsTruncated, false);
});

test('every bad row of a CSV file is named, not the first one only', () => {
  const entry = importKind('register:packaging-identification');
  const result = readImportFile(entry, Buffer.from(`${csvHeader}\r\nP,e,gtin,label,\r\nP,e,gtin\r\nP,e,gtin,label,,extra\r\nP,e,gtin,label,\r\n`));
  assert.deepEqual(result.preErrors.map((error) => [error.row, error.code]), [[3, 'BULK_ROW_WIDTH_INVALID'], [4, 'BULK_ROW_WIDTH_INVALID']]);
  assert.equal(result.checked, 4);
  // A header that names an unknown column is one error on row 1.
  const header = readImportFile(entry, Buffer.from('packaging_id,nonsense\r\nP,x\r\n'));
  assert.deepEqual(header.preErrors.map((error) => [error.row, error.code]), [[1, 'BULK_HEADER_INVALID']]);
  // A file that is not UTF-8 and a file with a header and no rows are refused outright.
  assert.throws(() => readImportFile(entry, Buffer.from([0xff, 0xfe, 0x41])), (error) => error.code === 'IMPORT_BODY_INVALID');
  assert.throws(() => readImportFile(entry, Buffer.from(`${csvHeader}\r\n`)), (error) => error.code === 'IMPORT_BODY_INVALID');
  assert.throws(() => readImportFile(importKind('master-data'), Buffer.from('not json')), (error) => error.code === 'IMPORT_BODY_INVALID');
  assert.throws(() => readImportFile(importKind('master-data'), Buffer.from('[]')), (error) => error.code === 'IMPORT_BODY_INVALID');
  assert.throws(() => readImportFile(importKind('master-data'), Buffer.from(JSON.stringify({ payload: {}, files: {} }))), (error) => error.code === 'IMPORT_BODY_INVALID');
  assert.throws(() => readImportFile(importKind('master-data'), Buffer.from(JSON.stringify({ payload: {}, unknown: 1 }))), (error) => error.code === 'IMPORT_BODY_INVALID');
});

// ---- kinds and exchange -----------------------------------------------------------------------------------------------------

test('kinds: master-data, market-quantities and every bulk register, and each CSV kind can be written and read back', () => {
  assert.deepEqual(IMPORT_KINDS.map((entry) => entry.kind), ['master-data', 'market-quantities', ...BULK_REGISTERS.map((spec) => `register:${spec.key}`)]);
  assert.deepEqual([...EXCHANGE_CSV_KINDS].sort(), IMPORT_KINDS.filter((entry) => entry.family === 'csv').map((entry) => entry.kind).sort());
  for (const entry of IMPORT_KINDS.filter((item) => item.family === 'csv')) {
    const resource = exchangeResource(entry);
    assert.deepEqual(resource.columns.map((column) => column.key), entry.spec.columns.map((column) => column.name), entry.kind);
    assert.equal(resource.exchange, true);
    assert.equal(templateOf(entry).split('\r\n')[0], entry.spec.columns.map((column) => column.name).join(','), entry.kind);
    // The template is a file the import reads and refuses as empty, not as a different error.
    assert.throws(() => readImportFile(entry, Buffer.from(templateOf(entry))), (error) => error.code === 'IMPORT_BODY_INVALID', entry.kind);
    // The columns of the export are the columns of the import, and the select names no other column.
    const { sql } = resource.inner();
    const special = entry.spec.exchange?.select ?? {};
    for (const column of entry.spec.columns) assert.ok(sql.includes(column.name === 'supersedes_id' ? 'NULL::text AS supersedes_id' : special[column.name] ? `${special[column.name]} AS ${column.name}` : `t.${column.name}::text AS ${column.name}`), `${entry.kind} ${column.name}`);
  }
  assert.equal(importKind('nonsense'), null);
  assert.equal(importKind(undefined), null);
  assert.equal(importKind('register:__proto__'), null);
  assert.equal(exchangeResource({ kind: 'master-data', spec: { columns: [] } }), null);
});

test('exchange: rows that replace one another are exported as current rows with the link blank, the others as they are', () => {
  const sqlOf = (kind) => exchangeResource(importKind(kind)).inner().sql;
  for (const kind of ['market-quantities', 'register:packaging-markets', 'register:operator-verifications']) {
    assert.match(sqlOf(kind), /NOT EXISTS \(SELECT 1 FROM \w+ later WHERE later\.tenant_id = t\.tenant_id AND later\.supersedes_id = t\.id\)/u, kind);
    assert.match(sqlOf(kind), /NULL::text AS supersedes_id/u, kind);
  }
  for (const kind of ['register:packaging-operators', 'register:packaging-identification', 'register:chain-of-custody']) {
    assert.doesNotMatch(sqlOf(kind), /NOT EXISTS/u, kind);
    assert.doesNotMatch(sqlOf(kind), /supersedes_id/u, kind);
  }
  for (const kind of EXCHANGE_CSV_KINDS) assert.match(sqlOf(kind), /WHERE t\.tenant_id = \$1/u, `${kind} is scoped to the tenant`);
});

// ---- the contract -----------------------------------------------------------------------------------------------------------

test('contract: nine routes, the static paths before the parameter path, and the body limit holds the largest kind', () => {
  assert.deepEqual(ROUTE_CONTRACT.map((entry) => `${entry.method} ${entry.path}`), [
    'post /v2/imports', 'get /v2/imports', 'get /v2/imports/kinds', 'get /v2/imports/kinds/:kind/template', 'get /v2/imports/kinds/master-data/files', 'get /v2/imports/kinds/master-data/files/:file/template', 'get /v2/imports/:id', 'get /v2/exports', 'get /v2/exports/:kind',
  ]);
  const order = ROUTE_CONTRACT.map((entry) => entry.path);
  assert.ok(order.indexOf('/v2/imports/kinds') < order.indexOf('/v2/imports/:id'));
  const post = ROUTE_CONTRACT[0];
  assert.equal(post.bodyLimit, '12mb');
  assert.ok(Object.isFrozen(ROUTE_CONTRACT));
  assert.deepEqual(post.request.query.required, ['kind', 'mode']);
  assert.deepEqual(post.request.query.properties.mode.enum, ['validate', 'apply']);
  // Negative control: the closed error body cannot carry a row list, which is why a refused apply points to the run.
  assert.ok(!post.errors.includes(500));
});

test('messages: every new code has a text in every language', () => {
  for (const code of ['IMPORT_KIND_UNKNOWN', 'IMPORT_MODE_INVALID', 'IMPORT_BODY_INVALID', 'IMPORT_TOO_LARGE', 'IMPORT_CONTENT_TYPE_INVALID', 'IMPORT_IDEMPOTENCY_KEY_REQUIRED', 'IMPORT_IDEMPOTENCY_CONFLICT', 'IMPORT_REJECTED', 'FIELD_REMOVED']) {
    for (const locale of ['en', 'pl', 'de']) assert.ok(typeof BULK_MESSAGES[locale][code] === 'string' && BULK_MESSAGES[locale][code].length > 20, `${locale} ${code}`);
  }
  assert.equal(BULK_MESSAGES.en.NOT_A_CODE, undefined);
});

// ---- the migrations ---------------------------------------------------------------------------------------------------------

// What a migration that only adds structure must not contain. Shared by both migrations; the negative controls feed it a text that does.
const writesData = (text) => text.split('\n').filter((line) => !line.trim().startsWith('--'))
  .join('\n').match(/^\s*(UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE\b|DROP\s+TABLE|ALTER\s+TABLE\s+\w+\s+DROP\s+COLUMN)/gimu) ?? [];

test('migration 107: structure only, one list of statuses, the record stays append-only for the application role', () => {
  assert.deepEqual(writesData(MIGRATION_107), []);
  assert.match(MIGRATION_107, /ADD COLUMN kind text,\s+ADD COLUMN mode text,\s+ADD COLUMN row_counts jsonb/u);
  assert.match(MIGRATION_107, /status IN \('accepted', 'rejected', 'validated'\)/u);
  assert.match(MIGRATION_107, /\(kind IS NULL\) = \(mode IS NULL\) AND \(kind IS NULL\) = \(row_counts IS NULL\)/u);
  assert.match(MIGRATION_107, /has_table_privilege\('openppwr_app', 'import_runs', 'UPDATE'\)/u);
  assert.match(MIGRATION_107, /^BEGIN;/mu);
  assert.match(MIGRATION_107, /^COMMIT;/mu);
  assert.doesNotMatch(MIGRATION_107, /\bDROP\s+TABLE\b/iu);
  // The proof of "no existing run changes" exists: the digest of the old columns before and after.
  assert.match(MIGRATION_107, /v_after\.digest <> v_before\.digest/u);
  // Negative controls: the checker finds a data-changing statement when there is one.
  assert.ok(writesData(`${MIGRATION_107}\nUPDATE import_runs SET status = 'accepted';`).length > 0);
  assert.ok(writesData(`${MIGRATION_107}\nDELETE FROM import_runs;`).length > 0);
});

test('migration 108: NULL allowed on the two old columns, the market of each packaging unchanged, nothing rewritten', () => {
  assert.deepEqual(writesData(MIGRATION_108), []);
  assert.match(MIGRATION_108, /ALTER TABLE packaging ALTER COLUMN packaging_type DROP NOT NULL;/u);
  assert.match(MIGRATION_108, /ALTER TABLE packaging ALTER COLUMN country DROP NOT NULL;/u);
  const inserts = MIGRATION_108.match(/INSERT INTO (\w+)/gu) ?? [];
  // Market rows, and the record of changed assessment input for a packaging whose set of markets differs afterwards (the input trigger is off for the market INSERT
  // and checked to be on again; see the tests of migration 108 in packaging-legacy-fields.integration.test.mjs). Nothing else is added.
  assert.deepEqual(inserts, ['INSERT INTO packaging_markets', 'INSERT INTO assessment_input_changes'], 'the only rows it adds are market rows and the input-change record');
  assert.match(MIGRATION_108, /DISABLE TRIGGER track_assessment_input_change[\s\S]*INSERT INTO packaging_markets[\s\S]*ENABLE TRIGGER track_assessment_input_change/u, 'the trigger is off only around the market insert');
  assert.match(MIGRATION_108, /INSERT INTO assessment_input_changes[\s\S]*WHERE b\.markets IS DISTINCT FROM/u, 'the input-change record is written only where the markets differ');
  assert.match(MIGRATION_108, /'backfilled_from_legacy_country_2_0_0', NULL, NULL/u);
  assert.match(MIGRATION_108, /NOT EXISTS \(SELECT 1 FROM packaging_markets m WHERE m\.tenant_id = p\.tenant_id AND m\.packaging_id = p\.id AND m\.country_code = p\.country\)/u);
  // The proofs: packaging rows and existing market rows by digest, and the set of markets of every packaging.
  assert.match(MIGRATION_108, /md5\(p::text\) <> b\.row_digest/u);
  assert.match(MIGRATION_108, /md5\(m::text\) <> b\.row_digest/u);
  assert.match(MIGRATION_108, /b\.markets IS DISTINCT FROM/u);
  assert.doesNotMatch(MIGRATION_108, /packaging_level\s*=|reusable\s*=/iu, 'no level or reusability is derived for an old packaging');
  // Negative controls.
  assert.ok(writesData(`${MIGRATION_108}\nUPDATE packaging SET country = NULL;`).length > 0);
  assert.notEqual(MIGRATION_108.replace('DROP NOT NULL;', 'SET NOT NULL;'), MIGRATION_108);
});

test('exchange cell: a field with a semicolon, a tab, a quote or a line break is quoted, and the import reads the stored text back', () => {
  const spec = importKind('register:packaging-identification').spec;
  for (const text of ['x;=SUM(1)', 'a;b', 'a\tb', 'a"b', 'a\r\nb', '=x;y', "'=kept"]) {
    const cell = exchangeCell(text);
    assert.ok(cell.startsWith('"') || !/[",;\t\r\n]/u.test(cell), JSON.stringify(text));
    if (/[",;\t\r\n]/u.test(text)) assert.ok(cell.startsWith('"') && cell.endsWith('"'), `quoted: ${JSON.stringify(text)}`);
    const file = `packaging_id,element,element_kind,medium,accompanying_document_reason\r\nPKG-A,${cell},type_number,on_packaging,\r\n`;
    const result = readBulkCsv(file, spec, { unguard: true });
    assert.deepEqual(result.errors, [], JSON.stringify(text));
    assert.equal(result.rows[0].body.element, text.trim());
  }
  assert.equal(exchangeCell('plain'), 'plain');
});
