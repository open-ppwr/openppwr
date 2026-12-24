// A declarative engine for the append-only registers of migrations 057 to 061.
//
// Every one of those tables has the same shape as the packaging market register (migration 056, written by
// `packaging-markets-service.mjs`): a row states what an operator said and nothing more, a correction is a new row naming
// the row it replaces (`supersedes_id`), `openppwr_app` holds SELECT and INSERT only, and the current state is the set of
// rows that nothing replaces. This file holds the parts that are the same for all of them, so that each register is a
// description (its fields, what must match on a correction, what makes a second original a duplicate) and not a copy of
// 270 lines. What differs per register is passed in as `validate` (synchronous, across fields) and `check` (asynchronous,
// against the database).
//
// Properties this file holds for every register, each with a negative control in `test/ppwr-registers-2-api.test.mjs`
// and `test/ppwr-registers-2-api.integration.test.mjs`:
//
//   * Missing data is `null`, never a default. `''` and `null` both mean "not stated". A correction is a complete
//     statement of its own: a field it does not repeat is null on the new row.
//   * An unknown field, `tenantId` and `recordedBy` included, is refused with its own code.
//   * A date that the calendar does not have, or that is outside the range the table's CHECK accepts, is refused before
//     the CHECK would refuse it. A date that records something that HAPPENED is refused when it lies in the future.
//   * A correction names a row of the same scope AND the same identity fields (the ones the supersede key of the table
//     covers), and replaces a row once. Checked here with a code of its own and again by the database.
//   * A second original for a subject that already has one is refused with 409 before the unique index would refuse it.
//   * A reference to another record (an operator, a stored file, a reuse system) is checked in the caller's tenant; a
//     record of another tenant reads exactly like one that does not exist.
//   * PUT and DELETE are refused with 405 and the register's own code; the route throws the returned error.
//   * The audit chain is immutable, so a payload carries identifiers, enumerations, dates, counts and booleans. Free text
//     an operator typed is never copied into it.
//
// Error convention: as in `operator-duties-service.mjs`. Every code is `<PREFIX>_<SUFFIX>`; the generic suffixes are
// listed in `GENERIC_SUFFIXES` and have a text in EN, PL and DE for every prefix (see `error-messages.mjs`).

import { randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { assertEvidenceBelongs, evidenceSubjectOf } from './evidence-scope.mjs';

export const GENERIC_SUFFIXES = Object.freeze([
  'FIELD_REQUIRED', 'FIELD_INVALID', 'FIELD_UNKNOWN', 'FIELD_NOT_APPLICABLE', 'DATE_INVALID', 'DATE_IN_FUTURE', 'PERIOD_INVALID',
  'SUPERSEDES_MISMATCH', 'ALREADY_SUPERSEDED', 'ALREADY_RECORDED', 'REFERENCE_NOT_FOUND', 'RECORD_SHAPE_INVALID',
]);

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const COUNTRY_PATTERN = /^[A-Z]{2}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// Control characters other than tab and line feed (free text may run over several lines), and the bidirectional
// overrides that make a text display as something it is not.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const DEFAULT_DATE_MIN = '2000-01-01';
const DEFAULT_DATE_MAX = '2100-12-31';

export function fail(code, message, status = 422) {
  return Object.assign(new Error(message), { code, status });
}

export function notFound() {
  return fail('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
}

export function parseIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  // Round-trip: a date the calendar does not have (30 February) parses in some engines and shifts to the next month.
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return parsed;
}

const camel = (column) => column.replace(/_([a-z0-9])/gu, (_, letter) => letter.toUpperCase());

// ---------------------------------------------------------------------------------------------------
// The engine

/**
 * @param {object} spec
 * @param {string} spec.prefix            error code prefix, upper case
 * @param {string} spec.table             table written (migrations 057-061)
 * @param {string} spec.entityType        audit entity type
 * @param {{recorded: string, corrected: string}} spec.audit  actions registered by the migration
 * @param {object} spec.scope             { kind, columns, load(client, tenantId, value) -> { columns, row } }
 * @param {object[]} spec.fields          { name, column, type, required, ... } in the order they are reported
 * @param {string[]} [spec.identity]      field names that must equal those of the row a correction replaces
 * @param {string[]} [spec.originalKey]   field names that identify a subject with one original row
 * @param {string[]} [spec.auditFields]   field names copied into the audit payload (no free text)
 * @param {{name: string, column: string, type?: string}[]} [spec.derived]  read-only columns shown in the response
 * @param {{param: string, column: string, type: string, values?: string[]}[]} [spec.filters]  list filters
 * @param {Function} [spec.validate]      (values, helpers) synchronous cross-field checks
 * @param {Function} [spec.check]         async (client, context) checks against the database; may set values
 */
export function defineRegister(spec) {
  const prefix = spec.prefix;
  const code = (suffix) => `${prefix}_${suffix}`;
  const failWith = (suffix, message, status = 422) => fail(code(suffix), message, status);
  const fieldNames = spec.fields.map((field) => field.name);
  const allowedNames = [...fieldNames, 'supersedesId'];
  const scopeColumns = spec.scope.columns ?? [];
  const identityFields = (spec.identity ?? []).map((name) => spec.fields.find((field) => field.name === name));
  const keyFields = (spec.originalKey ?? []).map((name) => spec.fields.find((field) => field.name === name));

  // --- input reading ------------------------------------------------------------------------------

  const present = (input, name) => !(input[name] === undefined || input[name] === null || input[name] === '');
  const required = (name) => failWith('FIELD_REQUIRED', `Field "${name}" is required.`);
  const invalid = (name, detail = 'has a value that is not accepted') => failWith('FIELD_INVALID', `Field "${name}" ${detail}.`);

  function readObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw fail('REQUEST_BODY_INVALID', 'The request body must be a JSON object.', 400);
    }
    return value;
  }

  function rejectUnknownFields(input) {
    for (const key of Object.keys(input)) {
      if (!allowedNames.includes(key)) {
        // Echoed so the caller can find the typo; bounded and stripped to printable ASCII because it is
        // attacker-controlled text going into a response.
        const shown = key.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?');
        throw failWith('FIELD_UNKNOWN', `Field "${shown}" is not accepted by this endpoint.`);
      }
    }
  }

  function readValue(field, input, { now }) {
    const { name } = field;
    if (!present(input, name)) return null;
    const raw = input[name];
    switch (field.type) {
      case 'uuid':
        if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) throw invalid(name, 'must be an identifier');
        return raw.toLowerCase();
      case 'country':
        if (typeof raw !== 'string' || !COUNTRY_PATTERN.test(raw)) throw invalid(name, 'must be two capital letters (ISO 3166-1 alpha-2)');
        return raw;
      case 'enum':
        if (typeof raw !== 'string' || !field.values.includes(raw)) throw invalid(name, 'is not one of the permitted values');
        return raw;
      case 'boolean':
        if (typeof raw !== 'boolean') throw invalid(name, 'must be true or false');
        return raw;
      case 'text': {
        if (typeof raw !== 'string' || CONTROL_CHARACTERS.test(raw)) throw invalid(name, 'must be text without control characters');
        const text = raw.trim();
        if (text.length < 1 || text.length > field.max) throw invalid(name, `must be between 1 and ${field.max} characters`);
        if (field.pattern && !field.pattern.test(text)) throw invalid(name, field.patternDetail ?? 'does not have the expected format');
        return text;
      }
      case 'integer':
        if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < field.min || raw > field.max) {
          throw invalid(name, `must be a whole number between ${field.min} and ${field.max}`);
        }
        return raw;
      case 'number': {
        const tooLow = field.exclusiveMin ? raw <= field.min : raw < field.min;
        if (typeof raw !== 'number' || !Number.isFinite(raw) || tooLow || raw > field.max) {
          throw invalid(name, `must be a number ${field.exclusiveMin ? 'greater than' : 'of at least'} ${field.min} and at most ${field.max}`);
        }
        if (Number(raw.toFixed(field.scale)) !== raw) throw invalid(name, `must have at most ${field.scale} decimal places`);
        return raw;
      }
      case 'date': {
        const min = field.dateMin ?? DEFAULT_DATE_MIN;
        const max = field.dateMax ?? DEFAULT_DATE_MAX;
        if (parseIsoDate(raw) === null || raw < min || raw > max) {
          throw failWith('DATE_INVALID', `Field "${name}" must be a calendar date between ${min} and ${max} written YYYY-MM-DD.`);
        }
        // A date that records something that HAPPENED cannot lie in the future: that is an intention or a typo and the
        // register cannot tell which. A period boundary or an instrument date may.
        if (!field.allowFuture && raw > now.toISOString().slice(0, 10)) {
          throw failWith('DATE_IN_FUTURE', `Field "${name}" is a date in the future.`);
        }
        return raw;
      }
      default:
        throw new Error(`unknown field type ${field.type}`);
    }
  }

  function parse(body, { now = new Date() } = {}) {
    const input = readObject(body);
    rejectUnknownFields(input);
    const values = {};
    for (const field of spec.fields) {
      values[field.name] = readValue(field, input, { now });
    }
    for (const field of spec.fields) {
      const value = values[field.name];
      const applies = field.appliesWhen ? field.appliesWhen(values) : true;
      if (value !== null && !applies) {
        throw failWith('FIELD_NOT_APPLICABLE', `Field "${field.name}" does not apply to the other values of this record: ${field.notApplicableDetail ?? 'it belongs to another kind of record'}.`);
      }
      const needed = field.required === true || (field.requiredWhen ? field.requiredWhen(values) : false);
      if (value === null && needed && applies) throw required(field.name);
    }
    values.supersedesId = null;
    if (present(input, 'supersedesId')) {
      if (typeof input.supersedesId !== 'string' || !UUID_PATTERN.test(input.supersedesId)) throw invalid('supersedesId', 'must be an identifier');
      values.supersedesId = input.supersedesId.toLowerCase();
    }
    spec.validate?.(values, { fail: failWith, now });
    return values;
  }

  // --- translation of the refusals the database can still produce -----------------------------------

  function translateDatabaseError(error) {
    if (error?.code === '23505' && /supersedes_once$/u.test(error.constraint ?? '')) {
      return failWith('ALREADY_SUPERSEDED', 'The record named in "supersedesId" is already replaced by another record.', 409);
    }
    if (error?.code === '23505' && /one_original/u.test(error.constraint ?? '')) {
      return failWith('ALREADY_RECORDED', 'This subject already has a record; correct it with "supersedesId" instead of adding a second one.', 409);
    }
    if (error?.code === '23514') return failWith('RECORD_SHAPE_INVALID', 'The values of the request do not form a record the register accepts.');
    if (error?.code === '23503') return notFound();
    return error;
  }

  async function writeTransaction(pool, identity, operation) {
    try {
      return await withTenantTransaction(pool, identity, operation);
    } catch (error) {
      throw translateDatabaseError(error);
    }
  }

  // --- reading ----------------------------------------------------------------------------------------

  const selectExpression = (field) => {
    if (field.type === 'date' || field.type === 'number') return `t.${field.column}::text AS ${field.column}`;
    return `t.${field.column}`;
  };
  const derived = spec.derived ?? [];
  const COLUMNS = [
    't.id', ...scopeColumns.map((column) => `t.${column}`), ...spec.fields.map(selectExpression),
    ...derived.map((item) => (item.type === 'date' ? `t.${item.column}::text AS ${item.column}` : `t.${item.column}`)),
    't.supersedes_id', 't.recorded_by', 't.created_at',
    `EXISTS (SELECT 1 FROM ${spec.table} s WHERE s.tenant_id = t.tenant_id AND s.supersedes_id = t.id) AS superseded`,
  ].join(', ');

  function dto(row) {
    const result = { id: row.id };
    for (const column of scopeColumns) result[camel(column)] = row[column];
    for (const field of spec.fields) {
      const raw = row[field.column] ?? null;
      result[field.name] = raw !== null && field.type === 'number' ? Number(raw) : raw;
    }
    for (const item of derived) result[item.name] = row[item.column] ?? null;
    result.supersedesId = row.supersedes_id ?? null;
    result.superseded = row.superseded === true;
    result.recordedBy = row.recorded_by ?? null;
    result.createdAt = row.created_at;
    return spec.decorate ? spec.decorate(result, row) : result;
  }

  function readFilters(query) {
    const conditions = [];
    for (const filter of spec.filters ?? []) {
      const raw = Array.isArray(query?.[filter.param]) ? query[filter.param][0] : query?.[filter.param];
      if (raw === undefined || raw === '') continue;
      if (filter.type === 'uuid' && !(typeof raw === 'string' && UUID_PATTERN.test(raw))) throw invalid(filter.param, 'must be an identifier');
      if (filter.type === 'enum' && !(typeof raw === 'string' && filter.values.includes(raw))) throw invalid(filter.param, 'is not one of the permitted values');
      if (filter.type === 'country' && !(typeof raw === 'string' && COUNTRY_PATTERN.test(raw))) throw invalid(filter.param, 'must be two capital letters (ISO 3166-1 alpha-2)');
      conditions.push({ column: filter.column, value: filter.type === 'uuid' ? raw.toLowerCase() : raw });
    }
    return conditions;
  }

  async function list(pool, identity, scopeValue, { limit, offset, current = false, query = {} }) {
    const filters = readFilters(query);
    return withTenantTransaction(pool, identity, async (client) => {
      const scope = await spec.scope.load(client, identity.tenantId, scopeValue);
      const parameters = [identity.tenantId];
      const where = ['t.tenant_id = $1'];
      for (const column of scopeColumns) { parameters.push(scope.columns[column]); where.push(`t.${column} = $${parameters.length}`); }
      for (const filter of filters) { parameters.push(filter.value); where.push(`t.${filter.column} = $${parameters.length}`); }
      if (current) where.push(`NOT EXISTS (SELECT 1 FROM ${spec.table} s WHERE s.tenant_id = t.tenant_id AND s.supersedes_id = t.id)`);
      parameters.push(limit + 1, offset);
      const page = await client.query(
        `SELECT ${COLUMNS} FROM ${spec.table} t WHERE ${where.join(' AND ')} ORDER BY t.seq LIMIT $${parameters.length - 1} OFFSET $${parameters.length}`,
        parameters,
      );
      const items = page.rows.slice(0, limit).map(dto);
      const decorated = spec.decorateList ? await spec.decorateList(client, identity, scope, items) : items;
      return { items: decorated, limit, offset, hasMore: page.rows.length > limit };
    });
  }

  // The rows of this register that hang from the given values of one column, in insertion order. Used by a register that
  // shows another one's standing rows inside its own answer (an assessment and the substances it names).
  async function fetchWhere(client, tenantId, column, values, { current = true } = {}) {
    if (!scopeColumns.includes(column)) throw new Error(`${column} is not a scope column of ${spec.table}`);
    const standing = current ? `AND NOT EXISTS (SELECT 1 FROM ${spec.table} s WHERE s.tenant_id = t.tenant_id AND s.supersedes_id = t.id)` : '';
    const result = await client.query(
      `SELECT ${COLUMNS} FROM ${spec.table} t WHERE t.tenant_id = $1 AND t.${column} = ANY($2::uuid[]) ${standing} ORDER BY t.seq`,
      [tenantId, values],
    );
    return result.rows.map(dto);
  }

  // --- writing ----------------------------------------------------------------------------------------

  async function referenceExists(client, tenantId, field, value) {
    const found = await client.query(`SELECT 1 FROM ${field.ref} WHERE tenant_id = $1 AND id = $2`, [tenantId, value]);
    return found.rowCount > 0;
  }

  // `client` is given by a caller that records several entries in ONE transaction of its own (an import): the entry is then written on that
  // connection, in that transaction, and the caller commits or rolls back. Without it the entry is its own transaction.
  async function record(pool, identity, scopeValue, body, { now = new Date(), client: sharedClient = null } = {}) {
    const input = parse(body, { now });
    const run = sharedClient === null
      ? (operation) => writeTransaction(pool, identity, operation)
      : async (operation) => { try { return await operation(sharedClient); } catch (error) { throw translateDatabaseError(error); } };
    return run(async (client) => {
      const scope = await spec.scope.load(client, identity.tenantId, scopeValue);
      for (const field of spec.fields) {
        if (field.ref && input[field.name] !== null && !(await referenceExists(client, identity.tenantId, field, input[field.name]))) {
          throw failWith('REFERENCE_NOT_FOUND', `Field "${field.name}" names a record that does not exist.`);
        }
      }
      // A file is cited only by a record about the packaging or the operator it belongs to (review R1, W14; evidence-scope.mjs).
      for (const field of spec.fields) {
        if (field.ref === 'evidence_files' && input[field.name] !== null) {
          const subject = await evidenceSubjectOf(client, identity.tenantId, scope.columns, spec.evidenceSubject ? spec.evidenceSubject(input) : null);
          await assertEvidenceBelongs(client, identity.tenantId, input[field.name], subject, field.name);
        }
      }
      await spec.check?.(client, { identity, scope, input, fail: failWith, now });

      const parameters = [identity.tenantId];
      if (input.supersedesId !== null) {
        const where = ['tenant_id = $1', 'id = $2'];
        parameters.push(input.supersedesId);
        for (const column of scopeColumns) { parameters.push(scope.columns[column]); where.push(`${column} = $${parameters.length}`); }
        for (const field of identityFields) { parameters.push(input[field.name]); where.push(`${field.column} IS NOT DISTINCT FROM $${parameters.length}`); }
        const replaced = await client.query(`SELECT 1 FROM ${spec.table} WHERE ${where.join(' AND ')}`, parameters);
        if (!replaced.rowCount) {
          throw failWith('SUPERSEDES_MISMATCH', `Field "supersedesId" does not name a recorded record of the same ${spec.subject ?? 'subject'}.`);
        }
        const already = await client.query(`SELECT 1 FROM ${spec.table} WHERE tenant_id = $1 AND supersedes_id = $2`, [identity.tenantId, input.supersedesId]);
        if (already.rowCount) {
          throw failWith('ALREADY_SUPERSEDED', 'That record has already been corrected; correct the record that replaced it.', 409);
        }
      } else if (spec.originalKey !== undefined) {
        const where = ['tenant_id = $1', 'supersedes_id IS NULL'];
        for (const column of scopeColumns) { parameters.push(scope.columns[column]); where.push(`${column} = $${parameters.length}`); }
        for (const field of keyFields) { parameters.push(input[field.name]); where.push(`${field.column} IS NOT DISTINCT FROM $${parameters.length}`); }
        const existing = await client.query(`SELECT 1 FROM ${spec.table} WHERE ${where.join(' AND ')}`, parameters);
        if (existing.rowCount) {
          throw failWith('ALREADY_RECORDED', `This ${spec.subject ?? 'subject'} already has a record; correct it by naming it in "supersedesId" instead of adding a second one.`, 409);
        }
      }

      const id = randomUUID();
      const columns = ['tenant_id', 'id', ...scopeColumns, ...spec.fields.map((field) => field.column), 'supersedes_id', 'recorded_by'];
      const values = [identity.tenantId, id, ...scopeColumns.map((column) => scope.columns[column]), ...spec.fields.map((field) => input[field.name]), input.supersedesId, identity.actorId];
      await client.query(
        `INSERT INTO ${spec.table} (${columns.join(', ')}) VALUES (${values.map((_, index) => `$${index + 1}`).join(',')})`,
        values,
      );
      const payload = { recordId: id, supersedesId: input.supersedesId };
      for (const column of scopeColumns) payload[camel(column)] = scope.columns[column];
      for (const name of spec.auditFields ?? []) payload[name] = input[name] ?? null;
      for (const field of spec.fields) if (field.name === 'evidenceId') payload.hasEvidence = input.evidenceId !== null;
      await appendAudit(client, {
        action: input.supersedesId === null ? spec.audit.recorded : spec.audit.corrected,
        entityType: spec.entityType, entityId: id, payload,
      });
      const stored = await client.query(`SELECT ${COLUMNS} FROM ${spec.table} t WHERE t.tenant_id = $1 AND t.id = $2`, [identity.tenantId, id]);
      return dto(stored.rows[0]);
    });
  }

  // What the register shows and accepts, as data: the `/v2` contract builds the schema of an entry and of a request body from it
  // (`v2-shapes.mjs`), so the contract and the engine cannot name different fields. `shapeExtra` names the properties a `decorate` or
  // `decorateList` hook adds to an entry, as JSON Schemas; a hook that adds a property and does not name it fails the shape test.
  const shape = Object.freeze({
    table: spec.table, fields: spec.fields, scopeColumns, derived, filters: spec.filters ?? [], extraProperties: spec.shapeExtra ?? {},
  });

  return Object.freeze({
    prefix, table: spec.table, audit: spec.audit, fields: spec.fields, shape, parse, list, record, fetchWhere,
    codes: () => [...GENERIC_SUFFIXES.map(code), ...(spec.extraCodes ?? []).map(code)],
  });
}

// ---------------------------------------------------------------------------------------------------
// Scope loaders shared by the registers

export const packagingScope = Object.freeze({
  kind: 'packaging',
  columns: ['packaging_id'],
  async load(client, tenantId, packagingId) {
    const found = await client.query('SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId]);
    if (!found.rowCount) throw notFound();
    return { columns: { packaging_id: packagingId } };
  },
});

export const operatorScope = Object.freeze({
  kind: 'operator',
  columns: ['operator_id'],
  async load(client, tenantId, operatorId) {
    const found = await client.query('SELECT 1 FROM economic_operators WHERE tenant_id = $1 AND id = $2', [tenantId, operatorId]);
    if (!found.rowCount) throw notFound();
    return { columns: { operator_id: operatorId } };
  },
});

export const tenantScope = Object.freeze({
  kind: 'tenant',
  columns: [],
  async load() { return { columns: {} }; },
});

// The standing market row of a packaging in one country, or the named market when `marketId` is given. Shared by the
// EPR reference (059) and the derogation (061), which both hang from a market of the packaging.
export async function resolveMarket(client, tenantId, packagingId, countryCode, marketId, failWith) {
  if (marketId !== null) {
    const named = await client.query(
      'SELECT id FROM packaging_markets WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3 AND country_code = $4',
      [tenantId, marketId, packagingId, countryCode],
    );
    if (!named.rowCount) throw failWith('MARKET_MISMATCH', 'Field "marketId" does not name a market of this packaging in the country of "countryCode".');
    return marketId;
  }
  const standing = await client.query(
    `SELECT m.id FROM packaging_markets m
      WHERE m.tenant_id = $1 AND m.packaging_id = $2 AND m.country_code = $3
        AND NOT EXISTS (SELECT 1 FROM packaging_markets s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id)`,
    [tenantId, packagingId, countryCode],
  );
  if (!standing.rowCount) {
    throw failWith('MARKET_MISMATCH', 'Field "countryCode" names a country in which no market of this packaging is recorded; record the market first.');
  }
  return standing.rows[0].id;
}
