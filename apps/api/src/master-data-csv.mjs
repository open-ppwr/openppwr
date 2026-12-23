// Master data as CSV files: the whole range of data the rules depend on, one file per kind, read by the strict RFC 4180 reader of
// `bulk-csv.mjs` (which is the reader of `packages/packaging-master/src/epr.mjs`; this file adds no second parser).
//
//   suppliers.csv     id, name
//   materials.csv     id, name, family, recycledContentPct, polymerCode, isPlastic
//   components.csv    id, name, materialId, supplierId, massG, recycledContentPct
//   packaging.csv     id, name, packagingType, country, supplierId, recycledContentPct, recycledContentBasis, massValue, massUnit,
//                     volumeValue, volumeUnit, contentVolumeCm3, lengthMm, widthMm, heightMm, packagingLevel, reusable,
//                     foodContact, contactSensitivity, composition
//   bom-lines.csv     packagingId, bomId, bomVersion, componentId, quantity, unit
//
// The result is the payload of the import contract (`schemaVersion` 1.2), so one validator and one service decide what a file may
// do, whatever its syntax.
//
// Cells. An empty cell is "not stated": the key is left out of the payload and, in the update mode, the stored value stays as it is.
// (Clearing a stored value is an act of its own and is done through the JSON payload with an explicit `null`.) A number is a plain
// decimal and nothing else (no `1e3`, no `0x10`, no decimal comma); a flag is the word `true` or `false`. Anything else is a row
// error naming the file, the row (the record line of the file, the header being row 1) and the column.
//
// A packaging's bill of materials is the set of its lines in `bom-lines.csv`; all lines of one packaging name the same `bomId` and
// `bomVersion`. A packaging that appears only in `bom-lines.csv` is a bill-of-materials update of an existing packaging.
//
// Pure functions, no database.

import { BULK_LIMITS, bulkError, readBulkCsv, templateCsv } from './bulk-csv.mjs';

const col = (name, required = false) => Object.freeze({ name, field: name, ...(required ? { required: true } : {}) });

export const MASTER_DATA_FILES = Object.freeze({
  suppliers: Object.freeze({ file: 'suppliers', columns: Object.freeze([col('id', true), col('name', true)]) }),
  materials: Object.freeze({
    file: 'materials',
    columns: Object.freeze([col('id', true), col('name', true), col('family', true), col('recycledContentPct'), col('polymerCode'), col('isPlastic')]),
  }),
  components: Object.freeze({
    file: 'components',
    columns: Object.freeze([col('id', true), col('name', true), col('materialId', true), col('supplierId', true), col('massG', true), col('recycledContentPct')]),
  }),
  packaging: Object.freeze({
    file: 'packaging',
    columns: Object.freeze([
      col('id', true), col('name'), col('packagingType'), col('country'), col('supplierId'), col('recycledContentPct'), col('recycledContentBasis'),
      col('massValue'), col('massUnit'), col('volumeValue'), col('volumeUnit'), col('contentVolumeCm3'),
      col('lengthMm'), col('widthMm'), col('heightMm'), col('packagingLevel'), col('reusable'), col('foodContact'), col('contactSensitivity'), col('composition'),
    ]),
  }),
  'bom-lines': Object.freeze({
    file: 'bom-lines',
    columns: Object.freeze([col('packagingId', true), col('bomId', true), col('bomVersion', true), col('componentId', true), col('quantity', true), col('unit', true)]),
  }),
});

export const MASTER_DATA_FILE_KINDS = Object.freeze(Object.keys(MASTER_DATA_FILES));

export function masterDataTemplate(kind) {
  const spec = MASTER_DATA_FILES[kind];
  if (!spec) return null;
  return templateCsv(spec);
}

export function describeMasterDataFiles() {
  return MASTER_DATA_FILE_KINDS.map((kind) => ({
    file: kind,
    columns: MASTER_DATA_FILES[kind].columns.map((item) => ({ name: item.name, required: item.required === true })),
  }));
}

// ---- cell parsers -----------------------------------------------------------------------------------------------------------

const DECIMAL = /^(?:\d{1,12}(?:\.\d{1,6})?|\.\d{1,6})$/u;
const INTEGER = /^[1-9]\d{0,8}$/u;

function problem(errors, file, row, column, code, message) {
  errors.push({ file, row, column, code, message });
}

function readDecimal(cells, column, ctx) {
  const cell = cells[column];
  if (cell === undefined) return undefined;
  if (!DECIMAL.test(cell)) { problem(ctx.errors, ctx.file, ctx.row, column, 'MASTER_DATA_CSV_NUMBER_INVALID', `Column "${column}" must be a plain decimal number (digits, an optional point, up to six decimals).`); return undefined; }
  return Number(cell);
}

function readFlag(cells, column, ctx) {
  const cell = cells[column];
  if (cell === undefined) return undefined;
  if (cell !== 'true' && cell !== 'false') { problem(ctx.errors, ctx.file, ctx.row, column, 'MASTER_DATA_CSV_BOOLEAN_INVALID', `Column "${column}" must be true or false.`); return undefined; }
  return cell === 'true';
}

function readPair(cells, valueColumn, unitColumn, ctx) {
  const value = readDecimal(cells, valueColumn, ctx);
  const unit = cells[unitColumn];
  if ((cells[valueColumn] === undefined) !== (unit === undefined)) {
    problem(ctx.errors, ctx.file, ctx.row, cells[valueColumn] === undefined ? valueColumn : unitColumn, 'MASTER_DATA_CSV_PAIR_INCOMPLETE', `Columns "${valueColumn}" and "${unitColumn}" are stated together or not at all.`);
    return undefined;
  }
  return value === undefined ? undefined : { value, unit };
}

function readComposition(cells, ctx) {
  const cell = cells.composition;
  if (cell === undefined) return undefined;
  const entries = [];
  for (const part of cell.split('|')) {
    const match = /^([^:|]{1,128}):([1-9]\d{0,6})$/u.exec(part.trim());
    if (!match) { problem(ctx.errors, ctx.file, ctx.row, 'composition', 'MASTER_DATA_CSV_COMPOSITION_INVALID', 'Column "composition" is a list of child:quantity pairs separated by a vertical bar, for example PKG-1:2|PKG-2:1.'); return undefined; }
    entries.push({ packagingId: match[1].trim(), quantity: Number(match[2]) });
  }
  return entries;
}

const set = (target, key, value) => { if (value !== undefined) target[key] = value; };

// ---- the reader ---------------------------------------------------------------------------------------------------------------

/**
 * @param {Record<string, string>} files  CSV text per kind (any subset of `MASTER_DATA_FILE_KINDS`)
 * @returns {{ payload: object, sources: WeakMap<object, {file: string, line: number}>, errors: object[], rowsChecked: number }}
 */
export function readMasterDataCsv(files) {
  if (files === null || typeof files !== 'object' || Array.isArray(files)) throw bulkError('MASTER_DATA_FILES_INVALID', 'The files must be an object of CSV texts keyed by file kind.');
  const kinds = Object.keys(files);
  if (kinds.length === 0) throw bulkError('MASTER_DATA_FILES_INVALID', 'No file was sent.');
  const unknown = kinds.filter((kind) => !MASTER_DATA_FILES[kind]);
  if (unknown.length) throw bulkError('MASTER_DATA_FILES_INVALID', `Unknown file kind: ${unknown.slice(0, 5).map((kind) => String(kind).slice(0, 40).replace(/[^\x20-\x7e]/gu, '?')).join(', ')}.`);

  const errors = [];
  const sources = new WeakMap();
  let rowsChecked = 0;

  const read = (kind) => {
    if (files[kind] === undefined) return [];
    try {
      const result = readBulkCsv(files[kind], MASTER_DATA_FILES[kind], { limits: BULK_LIMITS });
      rowsChecked += result.rowsChecked;
      for (const item of result.errors) errors.push({ file: kind, row: item.row, column: item.column, code: item.code, message: item.message });
      return result.rows;
    } catch (error) {
      if (!error?.code?.startsWith?.('BULK_')) throw error;
      errors.push({ file: kind, row: error.rowErrors?.[0]?.row ?? 1, column: null, code: error.code, message: error.message });
      for (const item of (error.rowErrors ?? []).slice(1)) errors.push({ file: kind, row: item.row, column: item.column, code: item.code, message: item.message });
      return [];
    }
  };
  const track = (kind, line, object) => { sources.set(object, { file: kind, line }); return object; };

  const payload = { schemaVersion: '1.2', suppliers: [], materials: [], components: [], packaging: [] };

  for (const row of read('suppliers')) {
    payload.suppliers.push(track('suppliers', row.line, { id: row.cells.id, name: row.cells.name }));
  }
  for (const row of read('materials')) {
    const ctx = { errors, file: 'materials', row: row.line };
    const item = { id: row.cells.id, name: row.cells.name, family: row.cells.family };
    set(item, 'recycledContentPct', readDecimal(row.cells, 'recycledContentPct', ctx));
    set(item, 'polymerCode', row.cells.polymerCode);
    set(item, 'isPlastic', readFlag(row.cells, 'isPlastic', ctx));
    payload.materials.push(track('materials', row.line, item));
  }
  for (const row of read('components')) {
    const ctx = { errors, file: 'components', row: row.line };
    const item = { id: row.cells.id, name: row.cells.name, materialId: row.cells.materialId, supplierId: row.cells.supplierId, massG: readDecimal(row.cells, 'massG', ctx) };
    set(item, 'recycledContentPct', readDecimal(row.cells, 'recycledContentPct', ctx));
    payload.components.push(track('components', row.line, item));
  }

  const packagingById = new Map();
  for (const row of read('packaging')) {
    const ctx = { errors, file: 'packaging', row: row.line };
    const item = { id: row.cells.id };
    for (const key of ['name', 'packagingType', 'country', 'supplierId', 'recycledContentBasis', 'packagingLevel', 'contactSensitivity']) set(item, key, row.cells[key]);
    set(item, 'recycledContentPct', readDecimal(row.cells, 'recycledContentPct', ctx));
    set(item, 'mass', readPair(row.cells, 'massValue', 'massUnit', ctx));
    set(item, 'volume', readPair(row.cells, 'volumeValue', 'volumeUnit', ctx));
    for (const key of ['contentVolumeCm3', 'lengthMm', 'widthMm', 'heightMm']) set(item, key, readDecimal(row.cells, key, ctx));
    set(item, 'reusable', readFlag(row.cells, 'reusable', ctx));
    set(item, 'foodContact', readFlag(row.cells, 'foodContact', ctx));
    set(item, 'composition', readComposition(row.cells, ctx));
    if (packagingById.has(item.id)) problem(errors, 'packaging', row.line, 'id', 'MASTER_DATA_CSV_DUPLICATE_ID', `Packaging "${item.id}" is stated twice in this file.`);
    packagingById.set(item.id, item);
    payload.packaging.push(track('packaging', row.line, item));
  }

  // Bill-of-materials lines grouped by packaging; one bill per packaging per file.
  const bills = new Map();
  for (const row of read('bom-lines')) {
    const ctx = { errors, file: 'bom-lines', row: row.line };
    const packagingId = row.cells.packagingId;
    let version = null;
    if (!INTEGER.test(row.cells.bomVersion ?? '')) problem(errors, 'bom-lines', row.line, 'bomVersion', 'MASTER_DATA_CSV_NUMBER_INVALID', 'Column "bomVersion" must be a whole number of 1 or more.');
    else version = Number(row.cells.bomVersion);
    const quantity = readDecimal(row.cells, 'quantity', ctx);
    const line = track('bom-lines', row.line, { componentId: row.cells.componentId, quantity: quantity ?? Number.NaN, unit: row.cells.unit });
    let bill = bills.get(packagingId);
    if (!bill) { bill = { id: row.cells.bomId, version, lines: [], first: row.line }; bills.set(packagingId, bill); }
    else if (bill.id !== row.cells.bomId) problem(errors, 'bom-lines', row.line, 'bomId', 'MASTER_DATA_CSV_BOM_INCONSISTENT', `The lines of packaging "${packagingId}" name more than one bomId (first stated in row ${bill.first}).`);
    else if (version !== null && bill.version !== version) problem(errors, 'bom-lines', row.line, 'bomVersion', 'MASTER_DATA_CSV_BOM_INCONSISTENT', `The lines of packaging "${packagingId}" name more than one bomVersion (first stated in row ${bill.first}).`);
    bill.lines.push(line);
  }
  for (const [packagingId, bill] of bills) {
    let item = packagingById.get(packagingId);
    if (!item) {
      // A bill of materials for a packaging that has no row in the packaging file: a bill-only update of a stored packaging.
      item = { id: packagingId };
      sources.set(item, { file: 'bom-lines', line: bill.first });
      payload.packaging.push(item);
    }
    item.bom = { id: bill.id, version: bill.version, lines: bill.lines };
    sources.set(item.bom, { file: 'bom-lines', line: bill.first });
  }

  return { payload, sources, errors, rowsChecked };
}
