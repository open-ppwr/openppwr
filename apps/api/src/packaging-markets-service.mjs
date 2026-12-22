// Write and read paths for the packaging market register (migration 056).
//
// Regulation (EU) 2025/40, as read from the official text and quoted in migration 056:
//
//   Article 44(2)   registration "in each Member State where they make packaging [...] available [...] for the first time".
//   Articles 15(8), 18(6), 19(5)   the notification reaches the authority of each Member State in which the packaging
//                   was made available.
//   Articles 25(2), 25(4), Annex V point 2   derogations are left to each Member State.
//
// Properties this file holds, each with a negative control in `test/packaging-markets-api.test.mjs`:
//
//   * A row states what the operator said and nothing more. `marketRole`, `firstMadeAvailableOn` and `withdrawnOn` are
//     null when not stated, never defaulted. A correction is a complete statement of its own: a field it does not
//     repeat is null on the new row, it is not carried over from the row it replaces.
//   * One active row per packaging and country. A second original for a country that already has one is refused with
//     its own 409 code before the unique index would refuse it; the refusal says whether the market stands or was
//     withdrawn, because the way out differs (correct the row, or re-enter by replacing the withdrawn row).
//   * A correction names a row of the same packaging AND the same country, and replaces a row once. Checked here and
//     again by the database (composite foreign key, "replace only once" index).
//   * A withdrawal is a replacing row with `withdrawnOn`. It never touches `packaging.country`, which stays the
//     main market (migration 056).
//   * Everything is append-only; PUT and DELETE answer with an explicit refusal.
//   * The tenant comes from the verified identity. An unknown field, `tenantId` included, is refused.
//   * Nothing here decides applicability. The register states where a packaging is made available; which rules that
//     brings in is the assessment's business.
//   * The audit chain is immutable, so audit payloads carry identifiers, country codes, enumerations and dates.
//
// Error convention: as in `operator-duties-service.mjs`.

import { randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';

export const MARKET_ROLES = Object.freeze(['first_market', 'subsequent_market']);

// ---------------------------------------------------------------------------------------------------
// Errors

function fail(code, message, status = 422) {
  return Object.assign(new Error(message), { code, status });
}

function notFound() {
  return fail('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
}

// A refusal the database can still produce when a concurrent request overtakes a pre-check, translated into the code
// the pre-check would have raised. Anything not listed is rethrown and surfaces as INTERNAL_ERROR.
function translateDatabaseError(error) {
  if (error?.code === '23505' && error.constraint === 'packaging_markets_supersedes_once') {
    return fail('PACKAGING_MARKET_ALREADY_SUPERSEDED', 'The record named in "supersedesId" is already replaced by another record.', 409);
  }
  if (error?.code === '23505' && error.constraint === 'packaging_markets_one_original_per_market') {
    return fail('PACKAGING_MARKET_ALREADY_RECORDED', 'This packaging already has a market record for this country.', 409);
  }
  if (error?.code === '23514') {
    return fail('PACKAGING_MARKET_RECORD_SHAPE_INVALID', 'The values of the request do not form a record the register accepts.');
  }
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

// ---------------------------------------------------------------------------------------------------
// Input reading. Strict by design: an unknown field is refused rather than ignored.

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const COUNTRY_PATTERN = /^[A-Z]{2}$/u;
const EARLIEST_DATE = '2000-01-01';
const LATEST_DATE = '2100-12-31';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function readObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw fail('REQUEST_BODY_INVALID', 'The request body must be a JSON object.', 400);
  }
  return value;
}

function rejectUnknownFields(input, allowed) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      // Echoed so the caller can find the typo; bounded and stripped to printable ASCII because it is
      // attacker-controlled text going into a response.
      const shown = key.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?');
      throw fail('PACKAGING_MARKET_FIELD_UNKNOWN', `Field "${shown}" is not accepted by this endpoint.`);
    }
  }
}

const present = (input, field) => !(input[field] === undefined || input[field] === null || input[field] === '');
const required = (field) => fail('PACKAGING_MARKET_FIELD_REQUIRED', `Field "${field}" is required.`);

function readCountry(input, field) {
  if (!present(input, field)) throw required(field);
  const raw = input[field];
  if (typeof raw !== 'string' || !COUNTRY_PATTERN.test(raw)) {
    throw fail('PACKAGING_MARKET_FIELD_INVALID', `Field "${field}" must be two capital letters (ISO 3166-1 alpha-2).`);
  }
  return raw;
}

function readEnum(input, field, allowed) {
  if (!present(input, field)) return null;
  const raw = input[field];
  if (typeof raw !== 'string' || !allowed.includes(raw)) {
    throw fail('PACKAGING_MARKET_FIELD_INVALID', `Field "${field}" is not one of the permitted values.`);
  }
  return raw;
}

function readUuid(input, field) {
  if (!present(input, field)) return null;
  const raw = input[field];
  if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) throw fail('PACKAGING_MARKET_FIELD_INVALID', `Field "${field}" must be an identifier.`);
  return raw.toLowerCase();
}

function parseIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  // Round-trip: a date the calendar does not have (30 February) parses in some engines and shifts to the next month.
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return parsed;
}

function readDate(input, field, { now }) {
  if (!present(input, field)) return null;
  const raw = input[field];
  if (parseIsoDate(raw) === null || raw < EARLIEST_DATE || raw > LATEST_DATE) {
    throw fail('PACKAGING_MARKET_DATE_INVALID', `Field "${field}" must be a calendar date between ${EARLIEST_DATE} and ${LATEST_DATE} written YYYY-MM-DD.`);
  }
  // Both dates record something that HAPPENED; a future date is an intention or a typo and the register cannot tell which.
  if (raw > now.toISOString().slice(0, 10)) {
    throw fail('PACKAGING_MARKET_DATE_IN_FUTURE', `Field "${field}" is a date in the future.`);
  }
  return raw;
}

// ---------------------------------------------------------------------------------------------------
// Parsing a request into the values the SQL needs

const MARKET_FIELDS = ['countryCode', 'marketRole', 'firstMadeAvailableOn', 'withdrawnOn', 'supersedesId'];

export function parsePackagingMarket(body, { now = new Date() } = {}) {
  const input = readObject(body);
  rejectUnknownFields(input, MARKET_FIELDS);
  const countryCode = readCountry(input, 'countryCode');
  const marketRole = readEnum(input, 'marketRole', MARKET_ROLES);
  const firstMadeAvailableOn = readDate(input, 'firstMadeAvailableOn', { now });
  const withdrawnOn = readDate(input, 'withdrawnOn', { now });
  // The database holds the same rule as a CHECK; the API refuses first so the caller gets a code that names the fields.
  if (withdrawnOn !== null && firstMadeAvailableOn !== null && withdrawnOn < firstMadeAvailableOn) {
    throw fail('PACKAGING_MARKET_WITHDRAWN_BEFORE_AVAILABLE', 'Field "withdrawnOn" is earlier than "firstMadeAvailableOn"; a packaging cannot leave a market before it entered it.');
  }
  return { countryCode, marketRole, firstMadeAvailableOn, withdrawnOn, supersedesId: readUuid(input, 'supersedesId') };
}

// ---------------------------------------------------------------------------------------------------
// Reading

async function requirePackaging(client, tenantId, packagingId) {
  const found = await client.query('SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId]);
  if (!found.rowCount) throw notFound();
}

const MARKET_COLUMNS = `m.id, m.seq, m.packaging_id, m.country_code, m.market_role, m.first_made_available_on::text AS first_made_available_on,
  m.withdrawn_on::text AS withdrawn_on, m.origin, m.supersedes_id, m.recorded_by, m.created_at,
  EXISTS (SELECT 1 FROM packaging_markets s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id) AS superseded`;

function marketDto(row) {
  const superseded = row.superseded === true;
  return {
    id: row.id, packagingId: row.packaging_id, countryCode: row.country_code,
    // Null = not stated. A copied row (origin "backfilled_from_packaging_country") states the country and nothing else.
    marketRole: row.market_role ?? null,
    firstMadeAvailableOn: row.first_made_available_on ?? null,
    withdrawnOn: row.withdrawn_on ?? null,
    origin: row.origin,
    supersedesId: row.supersedes_id ?? null,
    superseded,
    // On the market now: the row that stands and records no withdrawal. The assessment input is built from these.
    active: !superseded && (row.withdrawn_on ?? null) === null,
    recordedBy: row.recorded_by ?? null,
    createdAt: row.created_at,
  };
}

export async function listPackagingMarkets(pool, identity, packagingId, { limit, offset, current = false, active = false }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const standing = current || active;
    const page = await client.query(
      `SELECT ${MARKET_COLUMNS} FROM packaging_markets m
        WHERE m.tenant_id = $1 AND m.packaging_id = $2
          ${standing ? 'AND NOT EXISTS (SELECT 1 FROM packaging_markets s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id)' : ''}
          ${active ? 'AND m.withdrawn_on IS NULL' : ''}
        ORDER BY m.seq LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map(marketDto), limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Writing

export async function recordPackagingMarket(pool, identity, packagingId, body, { now = new Date() } = {}) {
  const input = parsePackagingMarket(body, { now });
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    if (input.supersedesId !== null) {
      const replaced = await client.query(
        'SELECT 1 FROM packaging_markets WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3 AND country_code = $4',
        [identity.tenantId, input.supersedesId, packagingId, input.countryCode],
      );
      if (!replaced.rowCount) {
        throw fail('PACKAGING_MARKET_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded market of the same packaging and the same country.');
      }
      const already = await client.query('SELECT 1 FROM packaging_markets WHERE tenant_id = $1 AND supersedes_id = $2', [identity.tenantId, input.supersedesId]);
      if (already.rowCount) {
        throw fail('PACKAGING_MARKET_ALREADY_SUPERSEDED', 'That market record has already been corrected; correct the record that replaced it.', 409);
      }
    } else {
      // An original: no record of this packaging and country may exist. The standing row decides what the caller is told.
      const standing = await client.query(
        `SELECT m.id, m.withdrawn_on FROM packaging_markets m
          WHERE m.tenant_id = $1 AND m.packaging_id = $2 AND m.country_code = $3
            AND NOT EXISTS (SELECT 1 FROM packaging_markets s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id)`,
        [identity.tenantId, packagingId, input.countryCode],
      );
      if (standing.rowCount) {
        if (standing.rows[0].withdrawn_on === null) {
          throw fail('PACKAGING_MARKET_ALREADY_ACTIVE', `The packaging is already recorded as made available in "${input.countryCode}"; correct the record with "supersedesId" instead of adding a second one.`, 409);
        }
        throw fail('PACKAGING_MARKET_ALREADY_RECORDED', `The packaging has a withdrawn market record for "${input.countryCode}"; re-enter the market by naming that record in "supersedesId".`, 409);
      }
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, market_role, first_made_available_on, withdrawn_on, origin, supersedes_id, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'recorded',$8,$9)`,
      [identity.tenantId, id, packagingId, input.countryCode, input.marketRole, input.firstMadeAvailableOn, input.withdrawnOn, input.supersedesId, identity.actorId],
    );
    await appendAudit(client, {
      action: input.supersedesId === null ? 'packaging.market_recorded' : 'packaging.market_corrected',
      entityType: 'packaging_market', entityId: id,
      payload: {
        marketId: id, packagingId, countryCode: input.countryCode, marketRole: input.marketRole,
        firstMadeAvailableOn: input.firstMadeAvailableOn, withdrawnOn: input.withdrawnOn, supersedesId: input.supersedesId,
      },
    });
    const stored = await client.query(`SELECT ${MARKET_COLUMNS} FROM packaging_markets m WHERE m.tenant_id = $1 AND m.id = $2`, [identity.tenantId, id]);
    return marketDto(stored.rows[0]);
  });
}

// ---------------------------------------------------------------------------------------------------
// Append-only enforcement at the route

// The refusal for PUT and DELETE on the collection. It RETURNS the error and the route throws it
// (`throw rejectPackagingMarketRewrite()`), as `substance-service.mjs` does. The runtime principal holds no UPDATE and no DELETE on the
// table (056); a correction or a withdrawal is a new record that names the one it replaces.
export function rejectPackagingMarketRewrite() {
  return fail('PACKAGING_MARKET_RECORD_IMMUTABLE', 'A recorded market is not changed or removed; a correction or a withdrawal is recorded as a new entry that names the entry it replaces.', 405);
}
