// SPDX-License-Identifier: Apache-2.0
//
// The pure half of the result views of `RegisterViews.jsx`: what request a view sends, what an import refusal says,
// and how a reason code from the API becomes a catalog key. Kept apart from the components so that a test can drive
// it without a renderer.

export const STATEMENT_FORMATS = Object.freeze([
  { format: 'json', extension: 'json', mime: 'application/json', key: 'regStatementJson' },
  { format: 'csv', extension: 'csv', mime: 'text/csv', key: 'regStatementCsv' },
]);

export const IMPORT_COLUMNS = Object.freeze(['packaging_id', 'country_code', 'period_start', 'period_end', 'quantity', 'quantity_unit', 'source', 'source_reference', 'evidence_id', 'supersedes_id']);
export const IMPORT_LIMITS = Object.freeze({ maxRows: 5000, maxBytes: 2 * 1024 * 1024 });

// The statement is for a closed calendar year; the previous one is what a person reports in the year after.
export function defaultStatementYear(now = new Date()) { return now.getUTCFullYear() - 1; }

export function isStatementYear(value) {
  const text = String(value ?? '').trim();
  return /^\d{4}$/u.test(text) && Number(text) >= 2000 && Number(text) <= 2100;
}

export function isCountryCode(value) { return /^[A-Z]{2}$/u.test(String(value ?? '')); }

// The request for the annual statement. Empty filters are left out; the producer is a UUID chosen from a list.
// The format is part of the path in v2 (`.csv`); JSON is the route itself. A `format` query is a parameter the contract does not know, and the API refuses it.
export function statementPath({ year, countryCode = '', producerOperatorId = '', format = '' } = {}) {
  const query = [`year=${encodeURIComponent(String(year).trim())}`];
  if (countryCode) query.push(`countryCode=${encodeURIComponent(countryCode)}`);
  if (producerOperatorId) query.push(`producerOperatorId=${encodeURIComponent(producerOperatorId)}`);
  const suffix = format && format !== 'json' ? `.${encodeURIComponent(format)}` : '';
  return `/v2/epr/annual-statement${suffix}?${query.join('&')}`;
}

// A view that takes a date (`at`) sends it only when it is a calendar date; the API refuses anything else.
export function withAt(path, at) {
  return /^\d{4}-\d{2}-\d{2}$/u.test(String(at ?? '')) ? `${path}${path.includes('?') ? '&' : '?'}at=${at}` : path;
}

// What the quantity import answers when it refuses a file: nothing is stored, and every row error names row, field and
// code. The messages are the API's; the screen shows the code and the field in its own language.
export function importRefusal(error) {
  const detail = error?.body?.error;
  if (error?.code === 'EPR_IMPORT_REJECTED' || detail?.code === 'EPR_IMPORT_REJECTED') {
    const rows = Array.isArray(detail?.rowErrors) ? detail.rowErrors : [];
    return {
      kind: 'rows',
      checked: Number.isInteger(detail?.rowsChecked) ? detail.rowsChecked : null,
      total: Number.isInteger(detail?.rowErrorsTotal) ? detail.rowErrorsTotal : rows.length,
      shown: rows.length,
      rows: rows.map((item) => ({ row: item.row ?? null, field: item.field ?? null, code: item.code ?? null })),
    };
  }
  return { kind: 'other', code: error?.code || detail?.code || null, status: error?.status ?? null, correlationId: error?.correlationId || null };
}

// "applicability_unresolved_not_horeca" is a fixed prefix and a second reason; every other reason is whole.
export function reasonKeys(reason) {
  const text = String(reason ?? '');
  const prefix = 'applicability_unresolved_';
  if (text.startsWith(prefix)) return [`rr_${prefix.slice(0, -1)}`, `rr_${text.slice(prefix.length)}`];
  return [`rr_${text}`];
}

// The template a person fills in: the header row only, with the column order the import reads.
export function importTemplate() { return `${IMPORT_COLUMNS.join(',')}\n`; }

// A file is checked for size before it is read into the page; the API checks again and is the authority.
export function importFileProblem(file) {
  if (!file) return 'none';
  if (file.size > IMPORT_LIMITS.maxBytes) return 'tooLarge';
  if (file.size === 0) return 'empty';
  return null;
}

// A mass for the screen, in the number format of the language. Kilograms to three places and tonnes to six; a mass
// above zero that would round to nothing is shown as "below the smallest step", never as 0. The API and the CSV keep
// the full figure.
export function formatMass(value, unit, locale) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  const places = unit === 't' ? 6 : 3;
  const format = (n) => new Intl.NumberFormat(locale, { minimumFractionDigits: 0, maximumFractionDigits: places }).format(n);
  if (number > 0 && Number(number.toFixed(places)) === 0) return `< ${format(10 ** -places)}`;
  return format(number);
}

// The state shown for a duty of premises. A duty whose date has not arrived is its own state, not "does not apply".
export function dutyStatusKey(row) {
  if (row?.reason === 'before_application_date') return 'regSiteStatus_not_yet';
  const named = { PASS: 'fulfilled', FAIL: 'not_fulfilled', UNKNOWN: 'unknown', NOT_APPLICABLE: 'not_applicable', INFORMATION: 'information' };
  return `regSiteStatus_${named[row?.status] || 'unknown'}`;
}

// The registers whose result route takes no `at` (a date to judge at): the screen neither offers the field nor sends it, because the API refuses a
// parameter its contract does not declare. `apps/web/test/register-views.test.mjs` checks this list against docs/api/openapi-v2.json.
export const RESULT_REGISTERS_WITHOUT_AT = Object.freeze(['reuse-counts-transport', 'beverage-sales-totals', 'act-criteria', 'epr-rule-inputs']);
