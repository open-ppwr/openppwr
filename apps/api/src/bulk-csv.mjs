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

export const BULK_LIMITS = Object.freeze({ maxRows: 5000, maxBytes: 2 * 1024 * 1024, maxReportedErrors: 200 });

// R2-08 / R2b-03: the one row limit of every catalogue import, counted before any work that is costly in the number of lines. It counts
// the rows of each list and what a row carries inside it (bill of materials lines, and any list nested in a row), in total. Shared by
// the master data import and by POST /v1/imports, so neither is the way round the other.
export function assertCatalogueRowLimits(payload) {
  const tooMany = (message) => Object.assign(new Error(message), { code: 'MASTER_DATA_TOO_MANY_ROWS', status: 413 });
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return;
  let nested = 0;
  for (const key of ['suppliers', 'materials', 'components', 'packaging']) {
    const list = payload[key];
    if (!Array.isArray(list)) continue;
    if (list.length > BULK_LIMITS.maxRows) throw tooMany(`Field "${key}" has more than ${BULK_LIMITS.maxRows} rows.`);
    for (const row of list) {
      if (row === null || typeof row !== 'object') continue;
      for (const value of Object.values(row)) {
        if (Array.isArray(value)) nested += value.length;
        else if (value !== null && typeof value === 'object') for (const inner of Object.values(value)) if (Array.isArray(inner)) nested += inner.length;
      }
      if (nested > BULK_LIMITS.maxRows) throw tooMany(`The records carry more than ${BULK_LIMITS.maxRows} nested lines (bill of materials lines) in total.`);
    }
  }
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

/**
 * @param {string} text            the decoded file
 * @param {{key: string, columns: {name: string, field: string, required?: boolean}[]}} spec
 * @param {{limits?: typeof BULK_LIMITS}} [options]
 * @returns {{rows: {line: number, body: object, cells: object}[], errors: object[], rowsChecked: number}}
 */
export function readBulkCsv(text, spec, { limits = BULK_LIMITS } = {}) {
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
      const value = record.fields[index].trim();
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
