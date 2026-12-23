// SPDX-License-Identifier: Apache-2.0
//
// The pure half of the data exchange screens (`Exchange.jsx`): bulk CSV import into five registers, exports, the update of
// master data, the accounts of suppliers and the list of what a supplier still owes. Kept apart from the components so a
// test can drive it without a renderer, and so the routes the screens use are listed in one place that a test compares with
// the routes the API serves.
//
// What the screens promise, and what `test/exchange.test.mjs` asserts:
//   * a control is drawn only for a role that holds the permission the route checks; a role without it reads a statement of
//     what is needed, not a button that answers 404;
//   * a file is checked without saving before it is imported, and a refused file stores nothing;
//   * a change of master data is written only after the person has decided, for every changed packaging, whether conformity
//     could be affected and whether a re-assessment is required (Article 15(4)), and has confirmed the write;
//   * the credential of a supplier account is shown once, never placed in an address, a log entry or browser storage, and
//     is dropped from memory when the person closes it or leaves.

export const IMPORT_LIMITS = Object.freeze({ maxRows: 5000, maxBytes: 2 * 1024 * 1024 });
export const REQUEST_LANGUAGES = Object.freeze(['en', 'pl', 'de']);
export const MASTER_DATA_KINDS = Object.freeze(['suppliers', 'materials', 'components', 'packaging', 'bom-lines']);
export const VALID_DAYS = Object.freeze({ min: 1, max: 365, standard: 90 });
export const ACCOUNT_NAME_MAX = 120;

// ---------------------------------------------------------------------------------------------------
// The routes the screens call. `test/exchange.test.mjs` runs the API route modules against a stand-in application and
// requires every route that records, imports, creates, blocks or renews to appear here.

export const EXCHANGE_ROUTES = Object.freeze([
  'GET /v1/bulk/registers',
  'GET /v1/bulk/registers/:key/template.csv',
  'POST /v1/bulk/registers/:key/import',
  'GET /v1/bulk/exports',
  'GET /v1/bulk/exports/:resource',
  'GET /v1/master-data/files',
  'GET /v1/master-data/files/:kind/template.csv',
  'POST /v1/master-data/imports',
  'GET /v1/suppliers/:supplierId/accounts',
  'POST /v1/suppliers/:supplierId/accounts',
  'POST /v1/supplier-accounts/:id/block',
  'POST /v1/supplier-accounts/:id/renew',
  'GET /v1/suppliers/:supplierId/evidence-requests',
]);

// ---------------------------------------------------------------------------------------------------
// Tabs and what a role may do in them

export const TABS = Object.freeze([
  { id: 'import', permissions: ['packaging:write', 'gap:manage'] },
  { id: 'masterdata', permissions: ['packaging:write'] },
  { id: 'export', permissions: ['read', 'read-own'] },
  { id: 'suppliers', permissions: ['read', 'read-own', 'credential:rotate'] },
]);

// A tab is offered when the role holds at least one of its permissions. The permissions of the actions inside a tab are
// checked again where the control is drawn.
export function visibleTabs(held) {
  const has = (permission) => (typeof held === 'function' ? held(permission) : Array.isArray(held) && held.includes(permission));
  return TABS.filter((tab) => tab.permissions.some(has)).map((tab) => tab.id);
}

// The registers the role may import into: the permission of the register is the one of its single-row route.
export function importableRegisters(items, can) {
  return (Array.isArray(items) ? items : []).filter((item) => typeof item?.permission === 'string' && can(item.permission));
}

// ---------------------------------------------------------------------------------------------------
// Files and keys

// One key per chosen file: a retry of the same file reuses it and is not recorded twice; another file gets another key.
export function newIdempotencyKey(cryptoSource = globalThis.crypto) {
  if (cryptoSource?.randomUUID) return cryptoSource.randomUUID();
  const bytes = new Uint8Array(16);
  if (cryptoSource?.getRandomValues) cryptoSource.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Checked before the file is read into the page; the API checks again and is the authority.
export function fileProblem(file) {
  if (!file) return 'none';
  if (file.size > IMPORT_LIMITS.maxBytes) return 'tooLarge';
  if (file.size === 0) return 'empty';
  return null;
}

// "attachment; filename="openppwr-assessments.csv"" -> openppwr-assessments.csv; anything else falls back.
export function filenameFrom(disposition, fallback) {
  const match = /filename="?([^";]*)"?/u.exec(String(disposition ?? ''));
  return match && /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/u.test(match[1]) ? match[1] : fallback;
}

// ---------------------------------------------------------------------------------------------------
// What a refusal says

const text = (value) => (typeof value === 'string' ? value : null);

function rowOf(item) {
  return {
    file: text(item?.file), row: Number.isInteger(item?.row) ? item.row : null, column: text(item?.column) ?? text(item?.field),
    code: text(item?.code), message: text(item?.message),
  };
}

// The answer of an import that refused the file, as one shape for the two import routes and for the answer of a check without
// saving. Nothing was stored in any of these cases.
export function refusalOf(error) {
  const detail = error?.body?.error ?? null;
  const code = error?.code || detail?.code || null;
  const rows = Array.isArray(detail?.rowErrors) ? detail.rowErrors.map(rowOf) : null;
  if (rows) {
    return {
      kind: 'rows', code,
      checked: Number.isInteger(detail.rowsChecked) ? detail.rowsChecked : null,
      total: Number.isInteger(detail.rowErrorsTotal) ? detail.rowErrorsTotal : rows.length,
      shown: rows.length, rows,
    };
  }
  if (Array.isArray(detail?.missingDecisions)) return { kind: 'decisions', code, missing: detail.missingDecisions.filter((item) => typeof item === 'string') };
  return { kind: 'other', code, status: error?.status ?? null, correlationId: error?.correlationId || null };
}

// A check without saving: valid, or refused with a list.
export function checkOutcome(result) {
  if (result?.valid === true) return { kind: 'valid', checked: result.rowsChecked ?? null, wouldImport: result.wouldImport ?? null };
  if (Array.isArray(result?.rowErrors)) {
    const rows = result.rowErrors.map(rowOf);
    return { kind: 'rows', code: 'BULK_IMPORT_REJECTED', checked: result.rowsChecked ?? null, total: result.rowErrorsTotal ?? rows.length, shown: rows.length, rows };
  }
  return { kind: 'other', code: null, status: null, correlationId: null };
}

// ---------------------------------------------------------------------------------------------------
// Update of master data: the differences and the decision of Article 15(4)

export const DECISION_VALUES = Object.freeze(['', 'yes', 'no']);

// One line per field that changes, per bill-of-materials line that changes, and one per record that is created.
export function differenceRows(differences) {
  const out = [];
  for (const item of Array.isArray(differences) ? differences : []) {
    const base = { entity: item.entity, id: item.id ?? null, action: item.action };
    if (item.entity === 'bill_of_materials') {
      const lines = Array.isArray(item.lineChanges) ? item.lineChanges : [];
      if (lines.length === 0) out.push({ ...base, packagingId: item.packagingId ?? null, field: 'version', before: item.previousVersion ?? null, after: item.version ?? null });
      for (const line of lines) {
        out.push({ ...base, packagingId: item.packagingId ?? null, field: `line:${line.componentId}`, change: line.change, before: line.before, after: line.after });
      }
      continue;
    }
    const fields = Array.isArray(item.fields) ? item.fields : [];
    if (fields.length === 0) out.push({ ...base, field: null, before: null, after: null });
    for (const entry of fields) out.push({ ...base, field: entry.field, before: entry.before ?? null, after: entry.after ?? null });
  }
  return out;
}

// A value of a difference for the table: scalars as they are, a bill-of-materials line as "quantity unit", an absent value as null
// (the component renders it as "not established").
export function differenceValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    if ('quantity' in value) return `${value.quantity} ${value.unit ?? ''}`.trim();
    return JSON.stringify(value);
  }
  return String(value);
}

export const emptyChoice = () => ({ affected: '', reassess: '' });

// One person's decision about one changed packaging. `conformity may be affected` with `no re-assessment` is the combination
// the Regulation does not allow (Article 15(4)); the API refuses it, and the screen says so before sending.
export function choiceProblem(choice) {
  if (choice.affected === '' || choice.reassess === '') return 'incomplete';
  if (choice.affected === 'yes' && choice.reassess === 'no') return 'contradiction';
  return null;
}

export function decisionsFrom(packagingIds, choices) {
  const decisions = {};
  for (const id of packagingIds) {
    const choice = choices[id] ?? emptyChoice();
    if (choiceProblem(choice) !== null) return null;
    decisions[id] = { conformityMayBeAffected: choice.affected === 'yes', reassessmentRequired: choice.reassess === 'yes' };
  }
  return decisions;
}

// Writing is possible when a preview of exactly these files exists, every changed packaging has a complete and consistent
// decision, and the person has ticked the confirmation. The reason is the first thing that is missing.
export function applyLock({ previewed, packagingIds, choices, confirmed }) {
  if (!previewed) return 'exApplyNeedsPreview';
  for (const id of packagingIds) {
    const problem = choiceProblem(choices[id] ?? emptyChoice());
    if (problem === 'incomplete') return 'exApplyNeedsDecisions';
    if (problem === 'contradiction') return 'exApplyContradiction';
  }
  if (!confirmed) return 'exApplyNeedsConfirmation';
  return null;
}

// ---------------------------------------------------------------------------------------------------
// Exports

export function exportPath(resource, { format = 'csv', supplierId = '' } = {}) {
  const query = [`format=${encodeURIComponent(format === 'json' ? 'json' : 'csv')}`];
  if (supplierId) query.push(`supplierId=${encodeURIComponent(supplierId)}`);
  return `/v1/bulk/exports/${encodeURIComponent(resource)}?${query.join('&')}`;
}

// ---------------------------------------------------------------------------------------------------
// Suppliers

export function requestPath(supplierId, { format = 'json', lang = 'en' } = {}) {
  const language = REQUEST_LANGUAGES.includes(lang) ? lang : 'en';
  return `/v1/suppliers/${encodeURIComponent(supplierId)}/evidence-requests?format=${encodeURIComponent(format)}&lang=${language}`;
}

// The form that creates an account: a name and a number of days. The role is not a field; the API refuses one.
export function accountFormProblem({ displayName, validDays }) {
  const name = String(displayName ?? '').trim();
  if (name === '') return 'exAccountNeedsName';
  if (name.length > ACCOUNT_NAME_MAX || /[\u0000-\u001f\u007f\u0080-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)) return 'exAccountNameInvalid';
  return validDaysProblem(validDays);
}

export function validDaysProblem(validDays) {
  const raw = String(validDays ?? '').trim();
  if (!/^\d{1,3}$/u.test(raw)) return 'exAccountDaysInvalid';
  const days = Number(raw);
  return days >= VALID_DAYS.min && days <= VALID_DAYS.max ? null : 'exAccountDaysInvalid';
}

export function accountCreateBody({ displayName, validDays }) {
  return { displayName: String(displayName).trim(), validDays: Number(String(validDays).trim()) };
}

// The only fields of an answer that carry a credential are `credential` and `expiresAt`; the rest of the answer is not kept.
export function shownCredential(answer) {
  if (typeof answer?.credential !== 'string' || answer.credential === '') return null;
  return { credential: answer.credential, expiresAt: typeof answer.expiresAt === 'string' ? answer.expiresAt : null, displayName: typeof answer.displayName === 'string' ? answer.displayName : null };
}

export const accountStatusKey = (status) => (['active', 'blocked', 'expired'].includes(status) ? `exAccountStatus_${status}` : 'exAccountStatus_unknown');

// The text a person copies. A copy can fail (no permission, no secure context); the screen then tells the person to select the text.
export async function copyText(value, clipboard = globalThis.navigator?.clipboard) {
  if (!clipboard?.writeText) return false;
  try { await clipboard.writeText(String(value)); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------------------------------
// Correcting a few packaging records without a spreadsheet. A visitor who closes a mass or volume gap has the figure in front of
// them and no file; this builds the packaging file of the master data update from what they typed, in the column order of the
// template. An empty cell is "not stated" there, so a row that names only a mass changes only the mass.
export const PACKAGING_FILE_COLUMNS = Object.freeze([
  'id', 'name', 'packagingType', 'country', 'supplierId', 'recycledContentPct', 'recycledContentBasis', 'massValue', 'massUnit',
  'volumeValue', 'volumeUnit', 'contentVolumeCm3', 'lengthMm', 'widthMm', 'heightMm', 'packagingLevel', 'reusable', 'foodContact',
  'contactSensitivity', 'composition',
]);
export const CORRECTION_MASS_UNITS = Object.freeze(['mg', 'g', 'kg']);
export const CORRECTION_VOLUME_UNITS = Object.freeze(['ml', 'l', 'cm3', 'm3']);
const PLAIN_DECIMAL = /^(?:\d{1,12}(?:\.\d{1,6})?|\.\d{1,6})$/u;
const positive = (text) => PLAIN_DECIMAL.test(String(text).trim()) && Number(text) > 0;

export const emptyCorrection = () => ({ id: '', massValue: '', massUnit: 'g', volumeValue: '', volumeUnit: 'cm3', contentVolumeCm3: '' });

// The first problem of a correction row as a copy key, or null. Nothing is guessed: a figure is a plain positive decimal.
export function correctionProblem(row) {
  if (!row || typeof row.id !== 'string' || row.id === '') return 'exCorrNeedsPackaging';
  const stated = [row.massValue, row.volumeValue, row.contentVolumeCm3].map((value) => String(value ?? '').trim());
  if (stated.every((value) => value === '')) return 'exCorrNeedsValue';
  if (stated.some((value) => value !== '' && !positive(value))) return 'exCorrNumber';
  if (stated[0] !== '' && !CORRECTION_MASS_UNITS.includes(row.massUnit)) return 'exCorrNumber';
  if (stated[1] !== '' && !CORRECTION_VOLUME_UNITS.includes(row.volumeUnit)) return 'exCorrNumber';
  return null;
}

const cell = (value) => (/[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

// The CSV text of the rows. A later row for the same packaging replaces the earlier one.
export function correctionCsv(rows) {
  const byId = new Map();
  for (const row of rows) byId.set(row.id, row);
  const lines = [PACKAGING_FILE_COLUMNS.join(',')];
  for (const row of byId.values()) {
    const has = (value) => String(value ?? '').trim() !== '';
    const values = {
      id: row.id,
      massValue: has(row.massValue) ? String(row.massValue).trim() : '', massUnit: has(row.massValue) ? row.massUnit : '',
      volumeValue: has(row.volumeValue) ? String(row.volumeValue).trim() : '', volumeUnit: has(row.volumeValue) ? row.volumeUnit : '',
      contentVolumeCm3: has(row.contentVolumeCm3) ? String(row.contentVolumeCm3).trim() : '',
    };
    lines.push(PACKAGING_FILE_COLUMNS.map((name) => cell(values[name] ?? '')).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
