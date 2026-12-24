// Reading a bulk CSV file against the description of one register: header check, one request body per record, and a
// report of every problem with the row and the column it was found in.
//
// Pure functions, no database. The syntax reader is the strict RFC 4180 reader of `packages/packaging-master/src/epr.mjs`
// (`parseCsv`) and the writer is its `toCsv` with the spreadsheet-formula guard; this file adds no second parser.
//
// Properties held here (each has a negative control in `test/bulk-csv.test.mjs`):
//   * the header must name only columns of the register, each once, and carry every required column;
//   * a record with a different number of values than the header is a row error, not a silent shift of columns;
//   * an empty cell means "not stated" and is left out of the body, so the register's own rule for a missing value applies;
//   * a file over the byte or row limit is refused before any record is read into a request body;
//   * every problem names the row (the 1-based record line of the file, the header being row 1) and, where it can be
//     attributed, the column (the CSV column name, never an internal field name).

import { parseCsv, toCsv } from '../../../packages/packaging-master/src/epr.mjs';
import { IMPORT_LIMITS, assertCatalogueRowLimits as assertCatalogueLimits } from './import-limits.mjs';

export const BULK_LIMITS = Object.freeze({ maxRows: IMPORT_LIMITS.maxRows, maxBytes: IMPORT_LIMITS.csvMaxBytes, maxReportedErrors: IMPORT_LIMITS.legacyMaxReportedErrors });

// R2-08 / R2b-03: the one row limit of every catalogue import, counted before any work that is costly in the number of lines. It counts
// the rows of each list and what a row carries inside it (bill of materials lines, and any list nested in a row), in total. Shared by
// the master data import and by POST /v1/imports, so neither is the way round the other. The counting itself lives in
// `import-limits.mjs`, with the numbers, so that `POST /v2/imports` applies the same one.
export function assertCatalogueRowLimits(payload) {
  assertCatalogueLimits(payload, { maxRows: BULK_LIMITS.maxRows });
}

export function bulkError(code, message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { code, status, ...extra });
}

const printable = (text, length = 40) => String(text).slice(0, length).replace(/[^\x20-\x7e]/gu, '?');

// A service error names the offending field as `Field "camelCase"` in its English message. The report speaks in CSV
// column names, so the field is translated back through the register's own column table.
const FIELD_IN_MESSAGE = /(?:Field|Pole|Das Feld) "?„?([A-Za-z]+)/u;

export function columnOfError(spec, message) {
  const field = FIELD_IN_MESSAGE.exec(String(message ?? ''))?.[1] ?? null;
  const column = field === null ? undefined : spec.columns.find((candidate) => candidate.field === field);
  return { field, column: column?.name ?? null };
}

export function rowError(row, column, code, message, field = null) {
  return { row, column, field, code, message };
}

// The spreadsheet-formula guard of an exchange file (`GET /v2/exports/:kind`) and its inverse, so that a file written by the
// export is read back by the import as the same text. A cell that a spreadsheet would read as a formula (it starts with
// = + - @ tab or carriage return, after any apostrophes) gets one more leading apostrophe; the import removes exactly one
// apostrophe from a cell of that shape. A value that starts with an apostrophe and then ordinary text is left alone by both,
// so the two functions are inverses of each other for every text (`test/import-unified.test.mjs` proves it on a table of
// cases and on a generated set). The guard of `/v1` exports (`csvCell`) prefixes without the inverse and is not used here.
const GUARDED_SHAPE = /^'*[=+\-@\t\r]/u;
const GUARDED_CELL = /^'+[=+\-@\t\r]/u;
export const guardCell = (text) => (GUARDED_SHAPE.test(text) ? `'${text}` : text);
export const unguardCell = (text) => (GUARDED_CELL.test(text) ? text.slice(1) : text);

/**
 * @param {string} text            the decoded file
 * @param {{key: string, columns: {name: string, field: string, required?: boolean}[]}} spec
 * @param {{limits?: typeof BULK_LIMITS}} [options]
 * @returns {{rows: {line: number, body: object, cells: object}[], errors: object[], rowsChecked: number}}
 */
export function readBulkCsv(text, spec, { limits = BULK_LIMITS, unguard = false } = {}) {
  if (typeof text !== 'string') throw bulkError('BULK_IMPORT_INVALID', 'The import body is not text.');
  if (Buffer.byteLength(text, 'utf8') > limits.maxBytes) throw bulkError('BULK_IMPORT_TOO_LARGE', `The file is larger than ${limits.maxBytes} bytes.`, 413);
  const parsed = parseCsv(text, { maxRecords: limits.maxRows + 1 });
  if (parsed.errors.some((error) => error.code === 'CSV_TOO_MANY_RECORDS')) {
    throw bulkError('BULK_IMPORT_TOO_LARGE', `The file has more than ${limits.maxRows} rows.`, 413);
  }
  if (parsed.errors.length > 0) {
    const errors = parsed.errors.slice(0, limits.maxReportedErrors).map((error) => rowError(error.line, null, 'BULK_CSV_SYNTAX_INVALID', 'The CSV syntax is invalid at this record.'));
    throw bulkError('BULK_IMPORT_INVALID', 'The file is not valid CSV.', 400, { rowErrors: errors, rowErrorsTotal: parsed.errors.length, rowsChecked: null });
  }
  if (parsed.records.length === 0) throw bulkError('BULK_IMPORT_INVALID', 'The file is empty; the first record is the header.');

  const header = parsed.records[0].fields.map((name) => name.trim());
  const known = new Map(spec.columns.map((column) => [column.name, column]));
  const unknown = header.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw bulkError('BULK_HEADER_INVALID', `The header names columns that are not accepted: ${unknown.slice(0, 5).map((name) => printable(name)).join(', ')}.`);
  }
  if (new Set(header).size !== header.length) throw bulkError('BULK_HEADER_INVALID', 'The header names a column twice.');
  const missing = spec.columns.filter((column) => column.required === true && !header.includes(column.name)).map((column) => column.name);
  if (missing.length > 0) throw bulkError('BULK_HEADER_INVALID', `The header lacks the required columns: ${missing.join(', ')}.`);

  const rows = [];
  const errors = [];
  for (const record of parsed.records.slice(1)) {
    if (record.fields.length !== header.length) {
      errors.push(rowError(record.line, null, 'BULK_ROW_WIDTH_INVALID', `The row has ${record.fields.length} values; the header has ${header.length} columns.`));
      continue;
    }
    const body = {};
    const cells = {};
    header.forEach((name, index) => {
      const trimmed = record.fields[index].trim();
      const value = unguard ? unguardCell(trimmed) : trimmed;
      if (value === '') return;
      body[known.get(name).field] = value;
      cells[name] = value;
    });
    rows.push({ line: record.line, body, cells });
  }
  return { rows, errors, rowsChecked: parsed.records.length - 1 };
}

// The empty file a person fills in: the header and nothing else, so that an unedited template imports nothing.
export function templateCsv(spec) {
  return toCsv(spec.columns.map((column) => ({ key: column.name, header: column.name })), []);
}
