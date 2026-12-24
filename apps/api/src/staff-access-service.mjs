// Staff accounts: the tenant administrator creates, blocks and renews the named accounts of the people who work in the
// product, each in one of the six staff roles, so that every person leaves a different actor in the audit chain.
//
//   createStaffAccessRoutes({ credentialPool }) -> registerStaffAccessRoutes(app, deps)   a route module
//
// What this file does not do, on purpose:
//   * it does not write an identity. The three credential operations are SECURITY DEFINER functions of migration 098, run
//     on the staff access principal (`openppwr_staff_access`) and not on the request-serving pool. The acting identity is
//     resolved inside the database from the credential presented and must be an active tenant administrator; the
//     credential is minted there, returned once and stored as a digest only;
//   * it does not decide which roles exist. The route passes the role it was sent and the database answers for any value
//     that is not one of the six, with the refusal it gives to a caller without the right (404);
//   * it does not sign anybody in. The account has a bearer credential, like a supplier account; there is no password and
//     no change to the session model;
//   * it does not touch supplier accounts or machine identities: the list leaves them out and the functions refuse them.
//
// Every route exists under `/v2` only. The permission is `credential:rotate`, held by the tenant administrator and by no
// other role; the database applies the stricter rule again, so this check is the fast refusal and not the boundary.

import { fail, notFound } from './append-only-register.mjs';
import { isCursorTime } from './cursor-time.mjs';
import { PAGE_QUERY_SCHEMA, defineRouteContract, encodeCursor as encodePosition, pageSchema, parsePageQuery as parsePage } from './api-version.mjs';

export const STAFF_ACCESS_DEFAULT_PERMISSIONS = Object.freeze({ manage: 'credential:rotate' });
export const STAFF_ROLES = Object.freeze(['tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor']);
export const DEFAULT_VALID_DAYS = 90;
export const MAX_ACTIVE_STAFF_ACCOUNTS = 500;
export const BODY_LIMIT = '4kb';

const CONTROL = /[\u0000-\u001f\u007f\u0080-\u009f\u202a-\u202e\u2066-\u2069]/u;
const FIELDS_CREATE = ['role', 'displayName', 'validDays'];
const FIELDS_RENEW = ['validDays'];

// ---------------------------------------------------------------------------------------------------
// Input

function readObject(body, allowed) {
  const input = body === undefined || body === null ? {} : body;
  if (typeof input !== 'object' || Array.isArray(input)) throw fail('REQUEST_BODY_INVALID', 'The request body must be a JSON object.', 400);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      const shown = key.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?');
      throw fail('STAFF_ACCESS_FIELD_UNKNOWN', `Field "${shown}" is not accepted by this endpoint.`);
    }
  }
  return input;
}

function readValidDays(input) {
  if (input.validDays === undefined || input.validDays === null) return DEFAULT_VALID_DAYS;
  if (!Number.isInteger(input.validDays) || input.validDays < 1 || input.validDays > 365) {
    throw fail('STAFF_ACCESS_FIELD_INVALID', 'Field "validDays" must be a whole number of days between 1 and 365.');
  }
  return input.validDays;
}

export function parseCreateStaffAccount(body) {
  const input = readObject(body, FIELDS_CREATE);
  if (input.role === undefined || input.role === null) throw fail('STAFF_ACCESS_FIELD_REQUIRED', 'Field "role" is required.');
  // Only the shape is checked here. Whether the text names one of the six roles is the database's answer, and it is the same
  // answer it gives a caller who may not create accounts at all.
  if (typeof input.role !== 'string' || input.role.length > 64 || CONTROL.test(input.role)) throw fail('STAFF_ACCESS_FIELD_INVALID', 'Field "role" must be text.');
  if (input.displayName === undefined || input.displayName === null) throw fail('STAFF_ACCESS_FIELD_REQUIRED', 'Field "displayName" is required.');
  const name = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  if (typeof input.displayName === 'string' && name === '') throw fail('STAFF_ACCESS_FIELD_REQUIRED', 'Field "displayName" is required.');
  if (typeof input.displayName !== 'string' || CONTROL.test(name) || name.length > 120) {
    throw fail('STAFF_ACCESS_FIELD_INVALID', 'Field "displayName" must be text of 1 to 120 characters without control characters.');
  }
  return { role: input.role, displayName: name, validDays: readValidDays(input) };
}

export function parseRenewStaffAccount(body) {
  return { validDays: readValidDays(readObject(body, FIELDS_RENEW)) };
}

// The page of the list. The position in the cursor is the creation time of the last row as the database prints it
// (microseconds) and its identifier; a cursor that does not carry exactly that is refused, never guessed.
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function encodeAccountCursor(createdKey, id) {
  return encodePosition({ c: createdKey, i: id });
}

export function readAccountPosition(position) {
  if (position === null) return null;
  const invalid = () => fail('CURSOR_INVALID', 'The cursor is not valid.', 400);
  if (Object.keys(position).sort().join() !== 'c,i' || !isCursorTime(position.c)
    || typeof position.i !== 'string' || !UUID.test(position.i)) throw invalid();
  return { createdKey: position.c, id: position.i.toLowerCase() };
}

export function parseAccountPage(query) {
  const { limit, position } = parsePage(query);
  return { limit, cursor: readAccountPosition(position) };
}

// ---------------------------------------------------------------------------------------------------
// The credential operations (run on the credential principal)

// The database refusals this function family can raise, in the codes of this product. `no_data_found` is the one refusal
// for "no such account, another tenant's, a role the function does not cover, or the actor is not entitled";
// `insufficient_privilege` is deliberately not mapped: it means a grant is missing, which is an operator fault.
export function translate(error) {
  if (error?.code === 'P0002') return notFound();
  if (error?.code === '54000') {
    return fail('STAFF_ACCESS_LIMIT_REACHED', `The tenant already has ${MAX_ACTIVE_STAFF_ACCOUNTS} active staff accounts; block one before adding another.`, 409);
  }
  if (error?.code === '55006') return fail('STAFF_ACCESS_LAST_ADMIN', 'The last usable tenant administrator cannot be blocked; create another administrator first.', 409);
  if (error?.code === '22023') return fail('STAFF_ACCESS_FIELD_INVALID', 'A value of the request is not accepted.');
  return error;
}

async function viaCredentialPool(credentialPool, operation) {
  // Absent, the routes do not exist: falling back to the request pool would put a credential write back on the
  // connection that answers every request, which is the separation migrations 013, 014 and 034 restored.
  if (!credentialPool) throw notFound();
  const client = await credentialPool.connect();
  try {
    return await operation(client);
  } catch (error) {
    throw translate(error);
  } finally {
    client.release();
  }
}

export function createStaffAccess(credentialPool) {
  return Object.freeze({
    async create(identity, body) {
      const input = parseCreateStaffAccount(body);
      return viaCredentialPool(credentialPool, async (client) => {
        const created = await client.query(
          'SELECT identity_id, new_credential, credential_expires_at FROM provision_openppwr_staff_identity($1,$2,$3,$4)',
          [identity.credentialHash, input.role, input.displayName, input.validDays],
        );
        const row = created.rows[0];
        return {
          identityId: row.identity_id, role: input.role, displayName: input.displayName,
          credential: row.new_credential, expiresAt: new Date(row.credential_expires_at).toISOString(), shownOnce: true,
        };
      });
    },
    async block(identity, identityId) {
      return viaCredentialPool(credentialPool, async (client) => {
        const blocked = await client.query('SELECT blocked, revoked_sessions FROM block_openppwr_staff_identity($1,$2)', [identity.credentialHash, identityId]);
        return { identityId, blocked: blocked.rows[0].blocked === true, revokedSessions: Number(blocked.rows[0].revoked_sessions) };
      });
    },
    async renew(identity, identityId, body) {
      const input = parseRenewStaffAccount(body);
      return viaCredentialPool(credentialPool, async (client) => {
        const renewed = await client.query(
          'SELECT new_credential, credential_expires_at, was_blocked, revoked_sessions FROM renew_openppwr_staff_identity($1,$2,$3)',
          [identity.credentialHash, identityId, input.validDays],
        );
        const row = renewed.rows[0];
        return {
          identityId, credential: row.new_credential, expiresAt: new Date(row.credential_expires_at).toISOString(),
          wasBlocked: row.was_blocked === true, revokedSessions: Number(row.revoked_sessions), shownOnce: true,
        };
      });
    },
  });
}

// ---------------------------------------------------------------------------------------------------
// Reading the accounts (request-serving pool: the column-level SELECT of migration 014 leaves out the credential
// columns, so there is nothing secret to read). Supplier accounts and machine identities are not listed.

export function staffAccountItem(row) {
  return {
    id: row.id, displayName: row.display_name, role: row.role, active: row.active === true,
    credentialExpiresAt: new Date(row.token_expires_at).toISOString(), createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function listStaffAccounts(pool, identity, { limit = 100, cursor = null } = {}, { withTenantTransaction }) {
  return withTenantTransaction(pool, identity, async (client) => {
    const params = [identity.tenantId, STAFF_ROLES, limit + 1];
    let after = '';
    if (cursor) {
      params.push(cursor.createdKey, cursor.id);
      after = 'AND (created_at, id) > ($4::timestamptz, $5::uuid)';
    }
    const result = await client.query(
      `SELECT id, display_name, role, active, token_expires_at, created_at,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_key
         FROM identities
        WHERE tenant_id = $1 AND role = ANY($2::text[]) ${after}
        ORDER BY created_at, id LIMIT $3`,
      params,
    );
    const page = result.rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(staffAccountItem),
      limit,
      nextCursor: result.rows.length > limit ? encodeAccountCursor(last.created_key, last.id) : null,
    };
  });
}

// ---------------------------------------------------------------------------------------------------
// The contract of the routes (api-version.mjs): registration is held to it, the inventory generator reads it, and the
// integration tests check every answer against it.

const ISO = { type: 'string', format: 'date-time' };
const UUID_SCHEMA = { type: 'string', format: 'uuid' };
const ROLE_SCHEMA = { type: 'string', enum: [...STAFF_ROLES] };
const VALID_DAYS = { type: 'integer', minimum: 1, maximum: 365, description: 'Days the credential is valid, 1 to 365; default 90.' };
const closed = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const ID_PARAMS = closed({ id: UUID_SCHEMA }, ['id']);

export const ACCOUNT_ITEM_SCHEMA = closed({
  id: UUID_SCHEMA, displayName: { type: 'string', minLength: 1, maxLength: 120 }, role: ROLE_SCHEMA, active: { type: 'boolean' },
  credentialExpiresAt: ISO, createdAt: ISO,
}, ['id', 'displayName', 'role', 'active', 'credentialExpiresAt', 'createdAt']);

const PERMISSION = STAFF_ACCESS_DEFAULT_PERMISSIONS.manage;

export const ROUTE_CONTRACT = defineRouteContract([
  {
    method: 'get', path: '/v2/accounts', summary: 'List the named staff accounts of the tenant', permission: PERMISSION, limitClass: 'read',
    request: { query: PAGE_QUERY_SCHEMA },
    response: { status: 200, schema: pageSchema(ACCOUNT_ITEM_SCHEMA) },
    errors: [400, 401, 404, 429],
  },
  {
    method: 'post', path: '/v2/accounts', summary: 'Create a named staff account; the credential is shown once', permission: PERMISSION, limitClass: 'accountManage', bodyLimit: BODY_LIMIT,
    request: { body: closed({ role: ROLE_SCHEMA, displayName: { type: 'string', minLength: 1, maxLength: 120 }, validDays: VALID_DAYS }, ['role', 'displayName']) },
    response: {
      status: 201,
      schema: closed({
        identityId: UUID_SCHEMA, role: ROLE_SCHEMA, displayName: { type: 'string', minLength: 1, maxLength: 120 }, credential: { type: 'string' }, expiresAt: ISO,
        shownOnce: { type: 'boolean', const: true },
      }, ['identityId', 'role', 'displayName', 'credential', 'expiresAt', 'shownOnce']),
    },
    errors: [400, 401, 404, 409, 422, 429],
  },
  {
    method: 'post', path: '/v2/accounts/:id/block', summary: 'Block a staff account and end its sessions', permission: PERMISSION, limitClass: 'accountManage',
    request: { params: ID_PARAMS },
    response: { status: 200, schema: closed({ identityId: UUID_SCHEMA, blocked: { type: 'boolean' }, revokedSessions: { type: 'integer', minimum: 0 } }, ['identityId', 'blocked', 'revokedSessions']) },
    errors: [400, 401, 404, 409, 429],
  },
  {
    method: 'post', path: '/v2/accounts/:id/renew', summary: 'Replace the credential of a staff account; a blocked account is switched on', permission: PERMISSION, limitClass: 'accountManage', bodyLimit: BODY_LIMIT,
    request: { params: ID_PARAMS, body: closed({ validDays: VALID_DAYS }, []) },
    response: {
      status: 200,
      schema: closed({
        identityId: UUID_SCHEMA, credential: { type: 'string' }, expiresAt: ISO, wasBlocked: { type: 'boolean' }, revokedSessions: { type: 'integer', minimum: 0 },
        shownOnce: { type: 'boolean', const: true },
      }, ['identityId', 'credential', 'expiresAt', 'wasBlocked', 'revokedSessions', 'shownOnce']),
    },
    errors: [400, 401, 404, 409, 422, 429],
  },
]);

// ---------------------------------------------------------------------------------------------------
// Routes

export function createStaffAccessRoutes({ credentialPool = null, permissions: overrides = {} } = {}) {
  const permissions = { ...STAFF_ACCESS_DEFAULT_PERMISSIONS, ...overrides };
  const access = createStaffAccess(credentialPool);

  return function registerStaffAccessRoutes(app, deps) {
    const { express, pool, rateLimit, asyncRoute, requirePermission, requireUuid, withTenantTransaction } = deps;
    const json = express.json({ limit: BODY_LIMIT });
    const noStore = (response) => response.set('Cache-Control', 'no-store');

    // Without the staff access principal the four routes answer as if they did not exist (a deployment that did not
    // configure it has no named accounts to administer), after the permission check, so a caller learns nothing more.
    const configured = () => { if (!credentialPool) throw notFound(); };

    app.get('/v2/accounts', rateLimit('read'), asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.manage);
      configured();
      const page = parseAccountPage(request.query);
      noStore(response).json(await listStaffAccounts(pool, request.identity, page, { withTenantTransaction }));
    }));

    app.post('/v2/accounts', rateLimit('accountManage'), json, asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.manage);
      configured();
      noStore(response).status(201).json(await access.create(request.identity, request.body));
    }));

    app.post('/v2/accounts/:id/block', rateLimit('accountManage'), asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.manage);
      configured();
      noStore(response).json(await access.block(request.identity, requireUuid(request.params.id)));
    }));

    app.post('/v2/accounts/:id/renew', rateLimit('accountManage'), json, asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.manage);
      configured();
      noStore(response).json(await access.renew(request.identity, requireUuid(request.params.id), request.body));
    }));
  };
}
