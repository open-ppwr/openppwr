// The one import of version 2: `POST /v2/imports?kind=<kind>&mode=validate|apply`.
//
//   kinds     master-data, market-quantities and register:<key> for every bulk register (`import-kinds.mjs`)
//   validate  every check runs, in the transaction an apply would use, and the transaction is rolled back: nothing is written
//             but the record of the run, in a short transaction of its own
//   apply     the same checks and then the writes, in ONE transaction: a file with a single bad row records nothing
//
// Every bad row is named: the report lists the row (the record line of a CSV file, the position of a row of a document), the
// column and a stable code, up to `IMPORT_LIMITS.maxReportedErrors` entries; `rowCounts.errorsTotal` says how many there were.
// One set of limits (`import-limits.mjs`). The old routes of `/v1` are not touched and keep their own behaviour.
//
// The record of a run is a row of `import_runs` (migration 107). An accepted run carries the Idempotency-Key the person sent: the
// same key with the same file answers with the first run, the same key with another file is a 409. A validate run and a rejected
// run are written under a key of their own (`validate:<id>`, `rejected:<id>`), so that they never spend the person's key and a
// corrected file can be sent with it.
//
// Files of version 2 do not carry the fields version 2 removed (`import-legacy-fields.mjs`): a packaging that states
// `packagingType`, `country` or `recycledContentPct` is a row error `FIELD_REMOVED` that names the successor.

import { createHash, randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { readBulkCsv } from './bulk-csv.mjs';
import { recordBulkRows, singleTransactionPool } from './bulk-import-service.mjs';
import { IMPORT_LIMITS, assertCatalogueRowLimits, countCatalogueRows } from './import-limits.mjs';
import { importKind } from './import-kinds.mjs';
import { removedFieldErrors, withoutLegacyBlocks } from './import-legacy-fields.mjs';
import { readMasterDataCsv } from './master-data-csv.mjs';
import { readFlatCatalogueCsv } from './import-flat-csv.mjs';
import { executeMasterDataImport, parseDecisions } from './master-data-service.mjs';
import { isCursorTime } from './cursor-time.mjs';
import { encodeCursor, parsePageQuery } from './api-version.mjs';

const fail = (code, message, status = 400, extra = {}) => Object.assign(new Error(message), { code, status, ...extra });
const KEY_PATTERN = /^[\x21-\x7e]{1,128}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const IMPORT_MODES = Object.freeze(['validate', 'apply']);

// Thrown to end the transaction without writing: a validate run and a rejected file both leave this way.
class Unwound extends Error {
  constructor(outcome) { super('import unwound'); this.outcome = outcome; }
}

const textOf = (value) => String(value ?? '').slice(0, 500);
const byRow = (left, right) => (left.row ?? Infinity) - (right.row ?? Infinity);

// One shape for every kind: {row, source, column, code, message}. `row` is the record line of a CSV file or the 1-based position of
// a row of a document; `source` names the file or the list; either is null where the error is about the file as a whole.
export function normaliseErrors(errors) {
  return errors.map((error) => ({
    row: Number.isInteger(error.row) ? error.row : null,
    source: error.source ?? error.file ?? error.path ?? error.entity ?? null,
    column: error.column ?? error.field ?? null,
    code: String(error.code ?? 'IMPORT_ROW_INVALID'),
    message: textOf(error.message ?? error.code),
  }));
}

export function countRows(errors, checked) {
  const rejected = errors.length === 0 ? 0 : new Set(errors.map((error) => `${error.source}|${error.row}`)).size;
  return { checked, accepted: Math.max(0, checked - rejected), rejected };
}

export function capErrors(errors) {
  const sorted = [...errors].sort(byRow);
  const kept = sorted.slice(0, IMPORT_LIMITS.maxReportedErrors);
  return { errors: kept, errorsTotal: sorted.length, errorsTruncated: sorted.length > kept.length };
}

// ---- reading the file --------------------------------------------------------------------------------------------------------

function decodeUtf8(body) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(body); } catch { throw fail('IMPORT_BODY_INVALID', 'The file is not valid UTF-8.'); }
}

function readCsvKind(entry, body) {
  const text = decodeUtf8(body);
  const limits = { maxRows: IMPORT_LIMITS.maxRows, maxBytes: IMPORT_LIMITS.csvMaxBytes, maxReportedErrors: IMPORT_LIMITS.maxReportedErrors };
  try {
    const read = readBulkCsv(text, entry.spec, { limits, unguard: true });
    if (read.rows.length === 0 && read.errors.length === 0) throw fail('IMPORT_BODY_INVALID', 'The file has a header and no rows.');
    return { read, preErrors: normaliseErrors(read.errors), checked: read.rowsChecked };
  } catch (error) {
    if (error?.code === 'BULK_IMPORT_TOO_LARGE') throw fail('IMPORT_TOO_LARGE', error.message, 413);
    if (error?.code === 'BULK_HEADER_INVALID' || error?.code === 'BULK_IMPORT_INVALID') {
      if (Array.isArray(error.rowErrors) && error.rowErrors.length > 0) return { read: null, preErrors: normaliseErrors(error.rowErrors), checked: 0 };
      if (error.code === 'BULK_HEADER_INVALID') return { read: null, preErrors: normaliseErrors([{ row: 1, source: 'header', code: error.code, message: error.message }]), checked: 0 };
    }
    throw error;
  }
}

const MASTER_DATA_KEYS = Object.freeze(['payload', 'files', 'catalogueCsv', 'decisions']);

function readDocumentKind(body, contentType = 'application/json') {
  if (/^text\/csv/iu.test(contentType)) return readFlatCsvDocument(body);
  if (body.length > IMPORT_LIMITS.jsonMaxBytes) throw fail('IMPORT_TOO_LARGE', `The document is larger than ${IMPORT_LIMITS.jsonMaxBytes} bytes.`, 413);
  let parsed;
  try { parsed = JSON.parse(decodeUtf8(body)); } catch (error) {
    if (error?.code) throw error;
    throw fail('IMPORT_BODY_INVALID', 'The body is not valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw fail('IMPORT_BODY_INVALID', 'The body must be a JSON object.');
  // The document the export writes is the import contract itself; a request that also carries decisions or CSV files is the
  // envelope of the master data route. Exactly one of the two forms.
  const envelope = MASTER_DATA_KEYS.some((key) => Object.prototype.hasOwnProperty.call(parsed, key));
  let payload; let files; let decisions = null;
  if (envelope) {
    const unknown = Object.keys(parsed).filter((key) => !MASTER_DATA_KEYS.includes(key));
    if (unknown.length) throw fail('IMPORT_BODY_INVALID', `Field "${unknown[0].slice(0, 40).replace(/[^\x20-\x7e]/gu, '?')}" is not accepted.`);
    if (['payload', 'files', 'catalogueCsv'].filter((key) => parsed[key] !== undefined).length !== 1) throw fail('IMPORT_BODY_INVALID', 'Send exactly one of "payload", "files" and "catalogueCsv".');
    // The catalogue CSV (one row per packaging) with the decisions of Article 15(4): a CSV file has no place for them, so they travel beside it.
    if (parsed.catalogueCsv !== undefined) {
      if (typeof parsed.catalogueCsv !== 'string') throw fail('IMPORT_BODY_INVALID', 'The "catalogueCsv" must be the text of the file.');
      return { ...readFlatCsvDocument(Buffer.from(parsed.catalogueCsv, 'utf8')), decisions: parsed.decisions ?? null };
    }
    ({ payload, files } = parsed);
    decisions = parsed.decisions ?? null;
  } else payload = parsed;

  let preErrors = [];
  let csvSources = null;
  if (files !== undefined) {
    let read;
    try { read = readMasterDataCsv(files); } catch (error) {
      if (error?.code === 'BULK_IMPORT_TOO_LARGE') throw fail('IMPORT_TOO_LARGE', error.message, 413);
      if (typeof error?.code === 'string' && Number.isInteger(error.status) && error.status < 500) {
        return { payload: null, decisions, sources: null, preErrors: normaliseErrors([{ row: null, source: 'files', code: error.code, message: error.message }]), checked: 0 };
      }
      throw error;
    }
    payload = read.payload;
    csvSources = read.sources;
    preErrors = normaliseErrors(read.errors);
    if (preErrors.length) return { payload, decisions, sources: csvSources, preErrors, checked: read.rowsChecked };
  }
  try { assertCatalogueRowLimits(payload); } catch (error) {
    if (error?.status === 413) throw fail('IMPORT_TOO_LARGE', error.message, 413);
    throw error;
  }
  const clean = withoutLegacyBlocks(payload);
  preErrors = normaliseErrors(removedFieldErrors(clean, { sources: csvSources }));
  const counted = countCatalogueRows(clean);
  const checked = Object.values(counted.lists).reduce((sum, value) => sum + value, 0);
  // A document with no record at all (the unedited template) is an empty file, as a CSV file holding only its header is.
  if (checked === 0 && preErrors.length === 0) throw fail('IMPORT_BODY_INVALID', 'The file carries no record.');
  return { payload: clean, decisions, sources: csvSources, preErrors, checked };
}

// The catalogue CSV of /v1/imports (one row per packaging). The rows are checked by the reader of /v1; the columns version 2 does not keep
// on the packaging are translated or left out with a warning (`import-flat-csv.mjs`).
function readFlatCsvDocument(body) {
  if (body.length > IMPORT_LIMITS.csvMaxBytes) throw fail('IMPORT_TOO_LARGE', `The file is larger than ${IMPORT_LIMITS.csvMaxBytes} bytes.`, 413);
  let read;
  try { read = readFlatCatalogueCsv(Buffer.from(decodeUtf8(body), 'utf8')); } catch (error) {
    if (typeof error?.code === 'string' && Number.isInteger(error.status) && error.status < 500) {
      return { payload: null, decisions: null, sources: null, warnings: [], preErrors: normaliseErrors([{ row: error.line ?? 1, source: 'file', code: error.code, message: error.message }]), checked: 0 };
    }
    throw error;
  }
  try { assertCatalogueRowLimits(read.payload); } catch (error) {
    if (error?.status === 413) throw fail('IMPORT_TOO_LARGE', error.message, 413);
    throw error;
  }
  const counted = countCatalogueRows(read.payload);
  const checked = Object.values(counted.lists).reduce((sum, value) => sum + value, 0);
  return { payload: read.payload, decisions: null, sources: null, warnings: read.warnings, preErrors: normaliseErrors(read.findings), checked };
}

// Reads one file of a kind: the rows, the errors found while reading, and the number of rows checked. Nothing touches the
// database. A file over a limit is a 413; a file that is not the kind's media at all is a 400.
export function readImportFile(entry, body, contentType = entry.contentType) {
  return entry.family === 'csv' ? readCsvKind(entry, body) : readDocumentKind(body, contentType);
}

// ---- running one kind inside the open transaction ----------------------------------------------------------------------------

// What a person reads before applying a master data file: the counts, the differences field by field, the packagings that need the decision
// of Article 15(4), and what those decisions mean for a new assessment. Built from the dry-run summary of the master data service; the same
// shape is kept on the run (`row_counts.preview`), so `GET /v2/imports/:id` shows it again.
export function previewOf(summary, { warnings = [], decisions = null } = {}) {
  const needing = (summary.packagingNeedingDecision ?? []).map((item) => ({ packagingId: item.packagingId, reasons: [...item.reasons] }));
  let decided = new Map();
  try { decided = parseDecisions(decisions); } catch { /* an invalid decision is refused by the service itself */ }
  const decisionFor = (id) => decided.get(id) ?? decided.get('*') ?? null;
  const reassessmentRequired = needing.filter((item) => decisionFor(item.packagingId)?.reassessmentRequired === true).length;
  return {
    counts: summary.counts ?? null,
    differences: summary.differences ?? [],
    differencesTruncated: summary.differencesTruncated === true,
    differencesTotal: summary.differencesTotal ?? (summary.differences ?? []).length,
    decisionsRequired: summary.decisionsRequired ?? [],
    packagingNeedingDecision: needing,
    unusedDecisions: summary.unusedDecisions ?? [],
    reassessment: { packagingAffected: needing.length, reassessmentRequired, decisionsMissing: (summary.decisionsRequired ?? []).length },
    warnings,
  };
}

async function runMasterData(client, identity, read, { mode, checksum, runId, now }) {
  try {
    const result = await executeMasterDataImport(singleTransactionPool(client), identity, {
      payload: read.payload, sources: read.sources, checksum, idempotencyKey: `unified:${runId}`, decisions: read.decisions,
      dryRun: mode === 'validate', now, legacyFieldsRequired: false,
    });
    // A dry run reports the decisions still missing; an apply refuses without them (below). Both leave the same errors.
    const missing = mode === 'validate' && Array.isArray(result.decisionsRequired) ? result.decisionsRequired : [];
    return { errors: missing.map((id) => ({ row: null, source: 'decisions', column: id, code: 'MASTER_DATA_DECISION_REQUIRED', message: 'A decision on whether conformity could be affected (Article 15(4)) is needed for this changed packaging.' })), accepted: result, preview: previewOf(result, { warnings: read.warnings ?? [], decisions: read.decisions }) };
  } catch (error) {
    if (Array.isArray(error?.rowErrors)) return { errors: normaliseErrors(error.rowErrors), accepted: null };
    if (Array.isArray(error?.missingDecisions)) {
      const summary = { packagingNeedingDecision: error.packagingNeedingDecision ?? [], decisionsRequired: error.missingDecisions };
      return { errors: error.missingDecisions.map((id) => ({ row: null, source: 'decisions', column: id, code: 'MASTER_DATA_DECISION_REQUIRED', message: 'A decision on whether conformity could be affected (Article 15(4)) is needed for this changed packaging.' })), accepted: null, preview: previewOf(summary, { warnings: read.warnings ?? [], decisions: read.decisions }) };
    }
    if (error?.code === 'COMPOSITION_CYCLE') return { errors: [{ row: null, source: 'composition', column: null, code: error.code, message: textOf(error.message) }], accepted: null };
    throw error;
  }
}

// ---- the record of a run ------------------------------------------------------------------------------------------------------

export function runItem(row, { replayed = false } = {}) {
  const counts = row.row_counts ?? {};
  return {
    id: row.id, kind: row.kind, mode: row.mode, status: row.status, createdAt: new Date(row.created_at).toISOString(),
    rowCounts: { checked: counts.checked ?? 0, accepted: counts.accepted ?? 0, rejected: counts.rejected ?? 0 },
    errorsTotal: counts.errorsTotal ?? 0, errorsTruncated: counts.errorsTruncated === true,
    errors: Array.isArray(row.errors) ? row.errors : [], replayed,
    preview: counts.preview ?? null,
  };
}

const COLUMNS = 'id, kind, mode, status, created_at, row_counts, errors';
// The list carries the summary of a run: its counts, never the rows it refused or the preview (a run can hold 500 errors and a preview of
// thousands of differences, and a page holds up to 500 runs). The detail is `GET /v2/imports/{id}`.
const SUMMARY_COLUMNS = "id, kind, mode, status, created_at, row_counts - 'preview' AS row_counts";

export function runSummary(row) {
  const { errors, preview, ...summary } = runItem({ ...row, errors: [] });
  return summary;
}

async function insertRun(client, identity, { id, key, checksum, kind, mode, status, counts, report, now, preview = null }) {
  const rowCounts = { ...counts, errorsTotal: report.errorsTotal, errorsTruncated: report.errorsTruncated, ...(preview ? { preview } : {}) };
  await client.query(
    `INSERT INTO import_runs (tenant_id, id, idempotency_key, checksum, schema_version, status, total_rows, accepted_rows, rejected_rows, errors, created_by, created_at, kind, mode, row_counts)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15::jsonb)`,
    [identity.tenantId, id, key, checksum, '2.0', status, counts.checked, counts.accepted, counts.rejected, JSON.stringify(report.errors), identity.actorId, now, kind, mode, JSON.stringify(rowCounts)],
  );
  return { id, kind, mode, status, created_at: now, row_counts: rowCounts, errors: report.errors };
}

// A file refused before the service ran still carries the warnings of its reader.
function previewOfWarnings(read) {
  return Array.isArray(read.warnings) && read.warnings.length > 0 ? previewOf({}, { warnings: read.warnings }) : null;
}

export function readIdempotencyKey(value) {
  if (typeof value !== 'string' || !KEY_PATTERN.test(value)) throw fail('IMPORT_IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key header is required: 1 to 128 printable characters.');
  return value;
}

/**
 * @param {object} options
 * @param {string} options.kind
 * @param {'validate'|'apply'} options.mode
 * @param {Buffer} options.body
 * @param {string|null} options.idempotencyKey   required for apply
 * @param {(permission: string) => void} options.authorise  throws when the caller lacks the permission
 * @returns {Promise<{ run: object, replayed: boolean }>}
 */
export async function runImport(pool, identity, { kind, mode, body, idempotencyKey = null, authorise, contentType = null, now = new Date() }) {
  const entry = importKind(kind);
  if (entry === null) throw fail('IMPORT_KIND_UNKNOWN', 'This kind of file is not imported.', 422);
  if (!IMPORT_MODES.includes(mode)) throw fail('IMPORT_MODE_INVALID', 'The mode must be validate or apply.');
  authorise(entry.permission);
  if (!Buffer.isBuffer(body) || body.length === 0) throw fail('IMPORT_BODY_INVALID', 'The file is empty.');
  if (body.length > entry.maxBytes) throw fail('IMPORT_TOO_LARGE', `The file is larger than ${entry.maxBytes} bytes.`, 413);
  const key = mode === 'apply' ? readIdempotencyKey(idempotencyKey) : null;
  const checksum = createHash('sha256').update(`${kind}\n`).update(body).digest('hex');

  // The key is compared before the content is judged: a key spent on another file is a 409 whatever the new file holds.
  if (mode === 'apply') {
    const prior = await withTenantTransaction(pool, identity, async (client) => (
      await client.query(`SELECT ${COLUMNS}, checksum FROM import_runs WHERE tenant_id = $1 AND idempotency_key = $2`, [identity.tenantId, key])).rows[0] ?? null);
    if (prior !== null) {
      if (prior.checksum !== checksum) throw fail('IMPORT_IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used for a different file.', 409);
      return { run: runItem(prior, { replayed: true }), replayed: true };
    }
  }

  const read = readImportFile(entry, body, contentType ?? entry.contentType);
  if (entry.family === 'document' && read.decisions !== null && !(typeof read.decisions === 'object' && !Array.isArray(read.decisions) && Object.keys(read.decisions).length === 0)) authorise(entry.decidePermission);

  const runId = randomUUID();
  const settle = async (outcome) => {
    // A refused or validated file: the run is recorded in a transaction of its own, under a key that is not the person's.
    const counts = countRows(outcome.errors, outcome.checked);
    const report = capErrors(outcome.errors);
    const status = mode === 'validate' ? (outcome.errors.length ? 'rejected' : 'validated') : 'rejected';
    const syntheticKey = `${mode === 'validate' ? 'validate' : 'rejected'}:${runId}`;
    const row = await withTenantTransaction(pool, identity, async (client) => {
      const inserted = await insertRun(client, identity, { id: runId, key: syntheticKey, checksum, kind, mode, status, counts, report, now, preview: outcome.preview ?? previewOfWarnings(read) });
      if (mode === 'apply') await appendAudit(client, { action: 'import.rejected', entityType: 'import_run', entityId: runId, payload: { kind, checksum, totalRows: counts.checked, rejectedRows: counts.rejected } });
      return inserted;
    });
    return { run: runItem(row), replayed: false };
  };

  if (read.preErrors.length > 0) return settle({ errors: read.preErrors, checked: read.checked });
  let preview = null;

  try {
    return await withTenantTransaction(pool, identity, async (client) => {
      if (mode === 'apply') {
        // One apply per (tenant, key) at a time: a second request waits here and then finds the first one's run.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`import-v2:${identity.tenantId}:${key}`]);
        const prior = await client.query(`SELECT ${COLUMNS}, checksum FROM import_runs WHERE tenant_id = $1 AND idempotency_key = $2`, [identity.tenantId, key]);
        if (prior.rowCount) {
          if (prior.rows[0].checksum !== checksum) throw fail('IMPORT_IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used for a different file.', 409);
          return { run: runItem(prior.rows[0], { replayed: true }), replayed: true };
        }
      }

      let errors; const { checked } = read;
      if (entry.family === 'csv') {
        const recorded = await recordBulkRows(client, identity, entry.spec, read.read, { now });
        errors = normaliseErrors(recorded.errors);
      } else {
        const ran = await runMasterData(client, identity, read, { mode, checksum, runId, now });
        errors = ran.errors;
        preview = ran.preview ?? null;
      }
      if (errors.length > 0 || mode === 'validate') throw new Unwound({ errors, checked, preview });

      const counts = countRows([], checked);
      const row = await insertRun(client, identity, { id: runId, key, checksum, kind, mode, status: 'accepted', counts, report: capErrors([]), now, preview });
      await appendAudit(client, { action: 'import.accepted', entityType: 'import_run', entityId: runId, payload: { kind, checksum, totalRows: counts.checked, rejectedRows: 0 } });
      return { run: runItem(row), replayed: false };
    }, { deadline: 'extended' });
  } catch (error) {
    if (!(error instanceof Unwound)) throw error;
    return settle(error.outcome);
  }
}

// ---- reading the record ------------------------------------------------------------------------------------------------------

export function readRunPage(query) {
  const { limit, position } = parsePageQuery(query);
  let after = null;
  if (position !== null) {
    if (Object.keys(position).sort().join() !== 'i,t' || typeof position.i !== 'string' || !UUID_PATTERN.test(position.i) || !isCursorTime(position.t)) {
      throw fail('CURSOR_INVALID', 'The cursor is not valid.');
    }
    after = { createdAt: position.t, id: position.i.toLowerCase() };
  }
  const filters = {};
  if (query?.kind !== undefined) filters.kind = String(query.kind);
  if (query?.status !== undefined) filters.status = String(query.status);
  return { limit, after, filters };
}

export async function listRuns(pool, identity, { limit, after, filters }) {
  return withTenantTransaction(pool, identity, async (client) => {
    const found = await client.query(
      `SELECT ${SUMMARY_COLUMNS}, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time FROM import_runs
        WHERE kind IS NOT NULL AND ($1::text IS NULL OR kind = $1) AND ($2::text IS NULL OR status = $2)
          AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid))
        ORDER BY created_at DESC, id DESC LIMIT $5`,
      [filters.kind ?? null, filters.status ?? null, after?.createdAt ?? null, after?.id ?? null, limit + 1],
    );
    const page = found.rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map((row) => runSummary(row)), limit, nextCursor: found.rows.length > limit ? encodeCursor({ t: last.cursor_time, i: last.id }) : null };
  });
}

// The rows a run refused are read in pages: `errorsOffset` and `errorsLimit` (1 to the number a run keeps).
export function readErrorPage(query) {
  const number = (value, name, minimum, maximum, fallback) => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d{1,9}$/u.test(value) || Number(value) < minimum || Number(value) > maximum) throw fail('IMPORT_BODY_INVALID', `"${name}" must be a whole number from ${minimum} to ${maximum}.`);
    return Number(value);
  };
  return { offset: number(query.errorsOffset, 'errorsOffset', 0, 1_000_000, 0), limit: number(query.errorsLimit, 'errorsLimit', 1, IMPORT_LIMITS.maxReportedErrors, 100) };
}

export async function getRun(pool, identity, id, { offset = 0, limit = 100 } = {}) {
  return withTenantTransaction(pool, identity, async (client) => {
    const found = await client.query(`SELECT ${COLUMNS} FROM import_runs WHERE kind IS NOT NULL AND id = $1`, [id]);
    if (!found.rows[0]) throw fail('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
    const run = runItem(found.rows[0]);
    return { ...run, errors: run.errors.slice(offset, offset + limit), errorsOffset: offset, errorsLimit: limit };
  });
}
