// Bulk CSV import into the registers of `bulk-registers.mjs`: all or nothing, with a dry run and an idempotency key.
//
//   importBulkCsv(pool, identity, registerKey, text, { dryRun, idempotencyKey, rawBytes })
//
// What happens, in one transaction of the extended deadline class:
//   1. the file is read against the register's columns (`bulk-csv.mjs`): header, row widths, limits;
//   2. every packaging identifier and every referenced operator or evidence file of the file is looked up once, in the
//      caller's tenant; a row naming a record that is not there (or that belongs to another tenant, which reads the same)
//      is reported with its column;
//   3. each remaining row is recorded by the register's own service function (`bulk-registers.mjs`), inside a savepoint, so
//      that every failing row is reported and not only the first;
//   4. if any row failed, or the request is a dry run, the transaction is rolled back: nothing is written and nothing is
//      audited. Otherwise the run is recorded with its key and the file's SHA-256, and one audit event names the import.
//
// The service functions open and end a transaction of their own. They are handed a connection whose BEGIN, COMMIT and
// ROLLBACK do nothing, so that the outer transaction is the only one (the same device as `epr-service.mjs`). The statement
// timeout the inner call would set for itself is swallowed too: it would replace the extended deadline of the outer one.
//
// A rejected import is not recorded, so its key is not spent. An accepted one is recorded with the key: the same key and the
// same file answers with the first result and writes nothing; the same key with another file is a 409.

import { createHash, randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { BULK_LIMITS, bulkError, columnOfError, readBulkCsv, rowError } from './bulk-csv.mjs';
import { bulkRegister } from './bulk-registers.mjs';

const BEGIN_COMMIT_ROLLBACK = /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;?\s*$/iu;
const STATEMENT_TIMEOUT = /set_config\('statement_timeout'/iu;
const KEY_PATTERN = /^[\x21-\x7e]{1,128}$/u;

export function singleTransactionPool(client) {
  const wrapper = {
    query: (sql, parameters) => (typeof sql === 'string' && (BEGIN_COMMIT_ROLLBACK.test(sql) || STATEMENT_TIMEOUT.test(sql))
      ? Promise.resolve({ rows: [], rowCount: 0 })
      : client.query(sql, parameters)),
    release() {},
    // `withTenantTransaction` assigns the credential on the connection it is handed; the outer transaction already set it.
    get openppwrActorCredential() { return client.openppwrActorCredential; },
    set openppwrActorCredential(_value) {},
  };
  return { connect: async () => wrapper };
}

// Thrown to end the transaction without writing: a rejected import and a dry run both leave this way.
class Unwound extends Error {
  constructor(outcome) { super('bulk import unwound'); this.outcome = outcome; }
}

export function readIdempotencyKey(value) {
  if (typeof value !== 'string' || !KEY_PATTERN.test(value)) {
    throw bulkError('BULK_IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key header is required: 1 to 128 printable characters.');
  }
  return value;
}

// A reference column names a record that must exist in the caller's tenant. One query per column and file, not per row.
async function findMissingReferences(client, tenantId, spec, rows) {
  const missing = new Map(); // `${line}:${column}` -> true
  const checks = [{ name: 'packaging_id', table: 'packaging', text: true }, ...spec.columns.filter((item) => item.ref).map((item) => ({ name: item.name, table: item.ref, text: item.refText === true }))];
  for (const check of checks) {
    const values = [...new Set(rows.map((row) => row.cells[check.name]).filter((value) => value !== undefined))];
    if (values.length === 0) continue;
    // A value that is not an identifier at all is left to the service, which names the field and the rule it breaks;
    // here only well-formed values are looked up, because a malformed uuid would abort the whole statement.
    const lookup = check.text ? values.filter((value) => value.length <= 128) : values.filter((value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value));
    const found = new Set();
    if (lookup.length > 0) {
      const result = check.text
        ? await client.query(`SELECT id FROM ${check.table} WHERE tenant_id = $1 AND id = ANY($2::text[])`, [tenantId, lookup])
        : await client.query(`SELECT id::text AS id FROM ${check.table} WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, lookup.map((value) => value.toLowerCase())]);
      for (const row of result.rows) found.add(check.text ? row.id : row.id.toLowerCase());
    }
    for (const row of rows) {
      const value = row.cells[check.name];
      if (value === undefined) continue;
      // A malformed identifier of another kind is left to the service; a packaging identifier is plain text and is either there or not.
      if (!check.text && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value)) continue;
      if (!found.has(check.text ? value : value.toLowerCase())) missing.set(`${row.line}:${check.name}`, true);
    }
  }
  return missing;
}

/**
 * Records the rows of a file already read, one savepoint per row, inside the transaction `client` is in. Every failing row is
 * reported and not only the first. Nothing is committed here and nothing is audited as an import: the caller decides whether the
 * transaction ends in a commit (an import), a rollback (a dry run or a rejected file), and writes the run.
 * @returns {Promise<{errors: object[], created: {row: number, id: string}[]}>}
 */
export async function recordBulkRows(client, identity, spec, read, { now = new Date() } = {}) {
  const errors = read.errors.map((error) => ({ ...error }));
  const missing = await findMissingReferences(client, identity.tenantId, spec, read.rows);
  const inner = singleTransactionPool(client);
  const created = [];
  for (const [index, row] of read.rows.entries()) {
    const absent = spec.columns.filter((item) => missing.has(`${row.line}:${item.name}`));
    if (absent.length > 0) {
      for (const item of absent) {
        errors.push(rowError(row.line, item.name, item.name === 'packaging_id' ? 'BULK_PACKAGING_NOT_FOUND' : 'BULK_REFERENCE_NOT_FOUND', `Column "${item.name}" names a record that does not exist in this tenant.`, item.field));
      }
      continue;
    }
    // The column that names what the row is about: the packaging, unless the register says otherwise (null: the tenant).
    const subjectField = spec.subjectField === undefined ? 'packagingId' : spec.subjectField;
    const body = { ...row.body };
    const subject = subjectField === null ? null : body[subjectField];
    if (subjectField !== null) delete body[subjectField];
    const savepoint = `bulk_import_row_${index}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      const stored = await spec.record(inner, identity, subject, body, { now });
      created.push({ row: row.line, id: stored.id });
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      if (error?.code === '23P01') {
        errors.push(rowError(row.line, null, 'BULK_ROW_CONFLICT', 'The row overlaps a record that already stands.'));
      } else if (typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]*$/u.test(error.code) && Number.isInteger(Number(error.status))) {
        const { field, column } = columnOfError(spec, error.message);
        errors.push(rowError(row.line, column, error.code, error.message, field));
      } else {
        throw error;
      }
    }
  }
  errors.sort((left, right) => left.row - right.row);

  return { errors, created };
}

/**
 * @returns {Promise<object>} on success `{ status, imported, records, replayed, dryRun }`; on a rejected file an error
 *   with code `BULK_IMPORT_REJECTED`, `rowErrors`, `rowErrorsTotal` and `rowsChecked`. A dry run never throws for row
 *   problems: it answers with `valid: false` and the same report.
 */
export async function importBulkCsv(pool, identity, registerKey, text, { dryRun = false, idempotencyKey = null, now = new Date() } = {}) {
  const spec = bulkRegister(registerKey);
  if (spec === null) throw bulkError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
  const key = dryRun ? null : readIdempotencyKey(idempotencyKey);
  const checksum = createHash('sha256').update(text, 'utf8').digest('hex');
  const read = readBulkCsv(text, spec);
  if (read.rows.length === 0 && read.errors.length === 0) throw bulkError('BULK_IMPORT_INVALID', 'The file has a header and no rows.');

  const report = (errors, rowsChecked) => ({
    rowsChecked, rowErrorsTotal: errors.length, rowErrors: errors.slice(0, BULK_LIMITS.maxReportedErrors),
  });

  try {
    return await withTenantTransaction(pool, identity, async (client) => {
      if (key !== null) {
        // One import per (tenant, register, key) at a time: a second request waits here and then finds the first one's run.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`bulk-import:${identity.tenantId}:${registerKey}:${key}`]);
        const prior = await client.query(
          'SELECT id, checksum, total_rows, records, created_at FROM bulk_import_runs WHERE tenant_id = $1 AND register = $2 AND idempotency_key = $3',
          [identity.tenantId, registerKey, key],
        );
        if (prior.rowCount) {
          if (prior.rows[0].checksum !== checksum) {
            throw bulkError('BULK_IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used for a different file.', 409);
          }
          return { status: 'accepted', dryRun: false, replayed: true, importId: prior.rows[0].id, imported: prior.rows[0].total_rows, records: prior.rows[0].records };
        }
      }

      const { errors, created } = await recordBulkRows(client, identity, spec, read, { now });
      if (errors.length > 0) throw new Unwound({ kind: 'rejected', ...report(errors, read.rowsChecked) });
      if (dryRun) throw new Unwound({ kind: 'dry_run', rowsChecked: read.rowsChecked, imported: created.length });

      const importId = randomUUID();
      await client.query(
        `INSERT INTO bulk_import_runs (tenant_id, id, register, idempotency_key, checksum, total_rows, imported_rows, records, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$6,$7::jsonb,$8)`,
        [identity.tenantId, importId, registerKey, key, checksum, created.length, JSON.stringify(created), identity.actorId],
      );
      await appendAudit(client, {
        action: 'bulk_import.completed', entityType: 'bulk_import_run', entityId: importId,
        payload: { register: registerKey, rows: created.length, checksum },
      });
      return { status: 'accepted', dryRun: false, replayed: false, importId, imported: created.length, records: created };
    }, { deadline: 'extended' });
  } catch (error) {
    if (!(error instanceof Unwound)) throw error;
    const outcome = error.outcome;
    if (outcome.kind === 'dry_run') return { status: 'dry_run', dryRun: true, valid: true, replayed: false, rowsChecked: outcome.rowsChecked, imported: 0, wouldImport: outcome.imported };
    if (dryRun) return { status: 'dry_run', dryRun: true, valid: false, replayed: false, rowsChecked: outcome.rowsChecked, imported: 0, rowErrorsTotal: outcome.rowErrorsTotal, rowErrors: outcome.rowErrors };
    throw bulkError('BULK_IMPORT_REJECTED', 'The import was rejected as a whole; no row was recorded.', 422, {
      rowsChecked: outcome.rowsChecked, rowErrorsTotal: outcome.rowErrorsTotal, rowErrors: outcome.rowErrors,
    });
  }
}
