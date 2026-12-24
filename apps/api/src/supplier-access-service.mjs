// Supplier access: the tenant administrator creates, blocks and renews the accounts (`supplier_user`) of one existing
// supplier, and the product hands out the list of what a supplier still owes, as CSV and as a text a person copies into a
// message of their own.
//
//   createSupplierAccessRoutes({ credentialPool }) -> registerSupplierAccessRoutes(app, deps)   a route module
//
// What this file does not do, on purpose:
//   * it does not send anything. The product sends no e-mail and no notification. The request text is a document the
//     person reads, edits and sends from their own mailbox;
//   * it does not write an identity. The three credential operations are SECURITY DEFINER functions of migration 075,
//     run on the credential principal (`openppwr_rotation`) and not on the request-serving pool. A role cannot be named by
//     the caller (the function writes the literal `supplier_user`), the actor is resolved inside the database from the
//     credential presented, and the credential is minted there, returned once and stored as a digest only;
//   * it does not widen what a supplier account can read. The role, `read-own` and the supplier scope are those of the
//     existing model (`permissions.mjs`, `scopeToOwn`).
//
// Who may do what (the permission names can be overridden through `options.permissions`, as `epr-routes.mjs` does):
//   * accounts of a supplier (list, create, block, renew): `credential:rotate`, held by the tenant administrator only. It is
//     the existing permission for acting on another identity's credential; the database applies the stricter rule
//     (an active `tenant_admin`) again, so this check is the fast refusal and not the boundary;
//   * the list of missing evidence of a supplier: staff with `read` see every supplier; a supplier account sees its own
//     supplier and nothing else (another supplier reads as not found).

import { toCsv } from '../../../packages/packaging-master/src/epr.mjs';
import { fail, notFound } from './append-only-register.mjs';

export const SUPPLIER_ACCESS_DEFAULT_PERMISSIONS = Object.freeze({ manage: 'credential:rotate', read: 'read', readOwn: 'read-own' });
export const DEFAULT_VALID_DAYS = 90;
export const MAX_ACTIVE_ACCOUNTS_PER_SUPPLIER = 25;

const CONTROL = /[\u0000-\u001f\u007f\u0080-\u009f\u202a-\u202e\u2066-\u2069]/u;
const FIELDS_CREATE = ['displayName', 'validDays'];
const FIELDS_RENEW = ['validDays'];

// ---------------------------------------------------------------------------------------------------
// Input

function readObject(body, allowed) {
  const input = body === undefined || body === null ? {} : body;
  if (typeof input !== 'object' || Array.isArray(input)) throw fail('REQUEST_BODY_INVALID', 'The request body must be a JSON object.', 400);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      // The one field that matters most is named in the message: the role cannot be chosen by this route.
      const shown = key.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?');
      throw fail('SUPPLIER_ACCESS_FIELD_UNKNOWN', `Field "${shown}" is not accepted by this endpoint.`);
    }
  }
  return input;
}

function readValidDays(input) {
  if (input.validDays === undefined || input.validDays === null) return DEFAULT_VALID_DAYS;
  if (!Number.isInteger(input.validDays) || input.validDays < 1 || input.validDays > 365) {
    throw fail('SUPPLIER_ACCESS_FIELD_INVALID', 'Field "validDays" must be a whole number of days between 1 and 365.');
  }
  return input.validDays;
}

export function parseCreateAccount(body) {
  const input = readObject(body, FIELDS_CREATE);
  const name = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  if (input.displayName === undefined || input.displayName === null || name === '') throw fail('SUPPLIER_ACCESS_FIELD_REQUIRED', 'Field "displayName" is required.');
  if (typeof input.displayName !== 'string' || CONTROL.test(name) || name.length > 120) {
    throw fail('SUPPLIER_ACCESS_FIELD_INVALID', 'Field "displayName" must be text of 1 to 120 characters without control characters.');
  }
  return { displayName: name, validDays: readValidDays(input) };
}

export function parseRenewAccount(body) {
  return { validDays: readValidDays(readObject(body, FIELDS_RENEW)) };
}

const SUPPLIER_ID_MAX = 128;
export function requireSupplierId(value) {
  if (typeof value === 'string' && value.length >= 1 && value.length <= SUPPLIER_ID_MAX && !/\p{Cc}/u.test(value)) return value;
  throw notFound();
}

// ---------------------------------------------------------------------------------------------------
// The credential operations (run on the credential principal)

// The database refusals this function family can raise, in the codes of this product. `no_data_found` is the one
// refusal for "no such supplier or account, another tenant's, or the actor is not entitled"; `insufficient_privilege` is
// deliberately not mapped: it means a grant is missing, which is an operator fault and must surface as one.
function translate(error) {
  if (error?.code === 'P0002') return notFound();
  if (error?.code === '54000') {
    return fail('SUPPLIER_ACCESS_LIMIT_REACHED', `The supplier already has ${MAX_ACTIVE_ACCOUNTS_PER_SUPPLIER} active accounts; block one before adding another.`, 409);
  }
  if (error?.code === '22023') return fail('SUPPLIER_ACCESS_FIELD_INVALID', 'A value of the request is not accepted.');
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

export function createSupplierAccess(credentialPool) {
  return Object.freeze({
    async create(identity, supplierId, body) {
      const input = parseCreateAccount(body);
      return viaCredentialPool(credentialPool, async (client) => {
        const created = await client.query(
          'SELECT identity_id, new_credential, credential_expires_at FROM provision_openppwr_supplier_identity($1,$2,$3,$4)',
          [identity.credentialHash, supplierId, input.displayName, input.validDays],
        );
        const row = created.rows[0];
        return {
          identityId: row.identity_id, supplierId, role: 'supplier_user', displayName: input.displayName,
          credential: row.new_credential, expiresAt: new Date(row.credential_expires_at).toISOString(), shownOnce: true,
        };
      });
    },
    async block(identity, identityId) {
      return viaCredentialPool(credentialPool, async (client) => {
        const blocked = await client.query('SELECT blocked, revoked_sessions FROM block_openppwr_supplier_identity($1,$2)', [identity.credentialHash, identityId]);
        return { identityId, blocked: blocked.rows[0].blocked === true, revokedSessions: Number(blocked.rows[0].revoked_sessions) };
      });
    },
    async renew(identity, identityId, body) {
      const input = parseRenewAccount(body);
      return viaCredentialPool(credentialPool, async (client) => {
        const renewed = await client.query(
          'SELECT new_credential, credential_expires_at, was_blocked, revoked_sessions FROM renew_openppwr_supplier_identity($1,$2,$3)',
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
// Reading the accounts of a supplier (request-serving pool: the column-level SELECT of migration 014 leaves out the
// credential columns, so there is nothing secret to read)

export async function listSupplierAccounts(pool, identity, supplierId, { withTenantTransaction }) {
  return withTenantTransaction(pool, identity, async (client) => {
    const supplier = await client.query('SELECT id, name, status FROM suppliers WHERE tenant_id = $1 AND id = $2', [identity.tenantId, supplierId]);
    if (!supplier.rowCount) throw notFound();
    const accounts = await client.query(
      `SELECT id, display_name, active, token_expires_at, created_at FROM identities
        WHERE tenant_id = $1 AND role = 'supplier_user' AND supplier_id = $2 ORDER BY created_at, id`,
      [identity.tenantId, supplierId],
    );
    const now = Date.now();
    return {
      supplierId, supplierName: supplier.rows[0].name, supplierStatus: supplier.rows[0].status,
      maxActiveAccounts: MAX_ACTIVE_ACCOUNTS_PER_SUPPLIER,
      items: accounts.rows.map((row) => ({
        identityId: row.id, displayName: row.display_name, active: row.active === true,
        status: row.active !== true ? 'blocked' : new Date(row.token_expires_at).getTime() <= now ? 'expired' : 'active',
        credentialExpiresAt: new Date(row.token_expires_at).toISOString(), createdAt: new Date(row.created_at).toISOString(),
      })),
    };
  });
}

// ---------------------------------------------------------------------------------------------------
// What a supplier still owes

// A requirement is missing when no stored file satisfies it (clean scan, accepted review, not expired) and none is waiting
// for a decision: a supplier that has uploaded and is waiting for review owes nothing. `state` says which of the two cases
// the owner is looking at.
export const MISSING_EVIDENCE_FROM = `evidence_requirements r
  JOIN suppliers s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id
  JOIN packaging p ON p.tenant_id = r.tenant_id AND p.id = r.packaging_id
  CROSS JOIN LATERAL (
    SELECT count(*) AS total,
           count(*) FILTER (WHERE e.review_status = 'pending' AND e.scan_status IN ('pending', 'clean')) AS awaiting,
           count(*) FILTER (WHERE e.scan_status = 'clean' AND e.review_status = 'accepted' AND (e.expires_at IS NULL OR e.expires_at > now())) AS usable
      FROM evidence_files e WHERE e.tenant_id = r.tenant_id AND e.requirement_id = r.id
  ) f`;
// A superseded requirement (the packaging changed supplier) is owed by nobody: the old supplier is not asked for it any more.
export const MISSING_EVIDENCE_WHERE = "r.status <> 'superseded' AND f.usable = 0 AND f.awaiting = 0";
export const MISSING_EVIDENCE_COLUMNS = `r.id::text AS requirement_id, r.packaging_id, p.name AS packaging_name, r.supplier_id, s.name AS supplier_name,
  r.evidence_type, r.rule_id, r.rule_version,
  CASE WHEN f.total = 0 THEN 'not_provided' ELSE 'rejected_or_expired' END AS state`;

export const MISSING_EVIDENCE_CSV_COLUMNS = Object.freeze([
  { key: 'supplier_id', header: 'supplier_id' }, { key: 'supplier_name', header: 'supplier_name' },
  { key: 'packaging_id', header: 'packaging_id' }, { key: 'packaging_name', header: 'packaging_name' },
  { key: 'evidence_type', header: 'evidence_type' }, { key: 'rule_id', header: 'rule_id' }, { key: 'rule_version', header: 'rule_version' },
  { key: 'state', header: 'state' }, { key: 'requirement_id', header: 'requirement_id' },
]);

export const MISSING_EVIDENCE_LIMIT = 5000;

export async function listMissingEvidence(pool, identity, supplierId, { withTenantTransaction }) {
  return withTenantTransaction(pool, identity, async (client) => {
    const supplier = await client.query('SELECT id, name FROM suppliers WHERE tenant_id = $1 AND id = $2', [identity.tenantId, supplierId]);
    if (!supplier.rowCount) throw notFound();
    const result = await client.query(
      `SELECT ${MISSING_EVIDENCE_COLUMNS} FROM ${MISSING_EVIDENCE_FROM}
        WHERE r.tenant_id = $1 AND r.supplier_id = $2 AND ${MISSING_EVIDENCE_WHERE}
        ORDER BY r.packaging_id, r.evidence_type, r.rule_id, r.id LIMIT $3`,
      [identity.tenantId, supplierId, MISSING_EVIDENCE_LIMIT + 1],
    );
    return {
      supplierId, supplierName: supplier.rows[0].name,
      truncated: result.rows.length > MISSING_EVIDENCE_LIMIT, items: result.rows.slice(0, MISSING_EVIDENCE_LIMIT),
    };
  });
}

// The text of a request to a supplier, in the language chosen. A person reads it, changes what they want and sends it
// from their own mailbox: the product sends nothing. It states what is missing and where it can be provided; it states no
// deadline and no legal consequence, because those are the sender's to choose and to answer for.
const TEXT = {
  en: {
    subject: (supplier) => `Documents we need for our packaging records - ${supplier}`,
    greeting: (supplier) => `Dear ${supplier},`,
    intro: 'To keep our packaging records complete we ask you to provide the documents listed below. Please upload each document against the packaging and the document type named, or send it to us in reply to this message.',
    none: 'According to our records there is nothing outstanding from you at the moment.',
    count: (n) => `${n} ${n === 1 ? 'document is' : 'documents are'} outstanding:`,
    line: (packaging, id, type, state) => `- ${packaging} (${id}): ${type}${state === 'rejected_or_expired' ? ' - the document we hold was not accepted or has expired' : ''}`,
    truncated: (n) => `The list is shortened to the first ${n} entries; ask us for the rest.`,
    outro: 'If a document does not apply to a packaging, tell us why and we will correct our record.',
    closing: 'Kind regards',
    prepared: (date) => `List prepared from our records on ${date}.`,
  },
  pl: {
    subject: (supplier) => `Dokumenty potrzebne do naszej ewidencji opakowań - ${supplier}`,
    greeting: (supplier) => `Dzień dobry, ${supplier},`,
    intro: 'Aby ewidencja naszych opakowań była kompletna, prosimy o przekazanie dokumentów z poniższej listy. Prosimy załadować każdy dokument przy wskazanym opakowaniu i rodzaju dokumentu albo przesłać go w odpowiedzi na tę wiadomość.',
    none: 'Według naszych zapisów nie czekamy teraz na żaden dokument od Państwa.',
    count: (n) => `Brakuje dokumentów: ${n}.`,
    line: (packaging, id, type, state) => `- ${packaging} (${id}): ${type}${state === 'rejected_or_expired' ? ' - posiadany dokument nie został przyjęty albo wygasł' : ''}`,
    truncated: (n) => `Lista jest skrócona do pierwszych ${n} pozycji; resztę prześlemy na prośbę.`,
    outro: 'Jeżeli dokument nie dotyczy danego opakowania, prosimy o informację dlaczego; poprawimy nasz zapis.',
    closing: 'Z poważaniem',
    prepared: (date) => `Lista przygotowana na podstawie naszych zapisów z dnia ${date}.`,
  },
  de: {
    subject: (supplier) => `Benötigte Unterlagen für unsere Verpackungsdaten - ${supplier}`,
    greeting: (supplier) => `Guten Tag, ${supplier},`,
    intro: 'Damit unsere Verpackungsdaten vollständig sind, bitten wir um die unten aufgeführten Unterlagen. Bitte laden Sie jede Unterlage bei der genannten Verpackung und Unterlagenart hoch oder senden Sie sie als Antwort auf diese Nachricht.',
    none: 'Nach unseren Unterlagen steht derzeit nichts von Ihnen aus.',
    count: (n) => `Es fehlen ${n} Unterlagen:`,
    line: (packaging, id, type, state) => `- ${packaging} (${id}): ${type}${state === 'rejected_or_expired' ? ' - die vorliegende Unterlage wurde nicht akzeptiert oder ist abgelaufen' : ''}`,
    truncated: (n) => `Die Liste ist auf die ersten ${n} Einträge gekürzt; den Rest senden wir auf Anfrage.`,
    outro: 'Falls eine Unterlage für eine Verpackung nicht zutrifft, teilen Sie uns bitte den Grund mit; wir korrigieren dann unseren Eintrag.',
    closing: 'Mit freundlichen Grüßen',
    prepared: (date) => `Liste erstellt nach unseren Unterlagen vom ${date}.`,
  },
};

export const REQUEST_TEXT_LOCALES = Object.freeze(Object.keys(TEXT));

// Free text of the tenant (supplier and packaging names) goes into a document the person reads, so line breaks and
// control characters are folded away here: a name cannot start a new line of the request or hide text from the reader.
const oneLine = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f\u0080-\u009f\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim();

export function supplierRequestText(locale, list, { now = new Date() } = {}) {
  const t = TEXT[locale] ?? TEXT.en;
  const supplier = oneLine(list.supplierName);
  const lines = [
    `${t.subject(supplier)}`, '', t.greeting(supplier), '',
  ];
  if (list.items.length === 0) {
    lines.push(t.none);
  } else {
    lines.push(t.intro, '', t.count(list.items.length));
    for (const item of list.items) lines.push(t.line(oneLine(item.packaging_name), oneLine(item.packaging_id), oneLine(item.evidence_type), item.state));
    if (list.truncated) lines.push('', t.truncated(list.items.length));
    lines.push('', t.outro);
  }
  lines.push('', t.prepared(now.toISOString().slice(0, 10)), '', t.closing);
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------------
// Routes

export function createSupplierAccessRoutes({ credentialPool = null, permissions: overrides = {} } = {}) {
  const permissions = { ...SUPPLIER_ACCESS_DEFAULT_PERMISSIONS, ...overrides };
  const access = createSupplierAccess(credentialPool);

  return function registerSupplierAccessRoutes(app, deps) {
    const { express, pool, rateLimit, asyncRoute, requirePermission, requireUuid, isAllowed, withTenantTransaction } = deps;
    const json = express.json({ limit: '4kb' });
    const noStore = (response) => response.set('Cache-Control', 'no-store');

    app.get('/v2/suppliers/:supplierId/accounts', rateLimit('read'), asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.manage);
      response.json(await listSupplierAccounts(pool, request.identity, requireSupplierId(request.params.supplierId), { withTenantTransaction }));
    }));

    app.post('/v2/suppliers/:supplierId/accounts', rateLimit('credentialRotate'), json, asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.manage);
      const created = await access.create(request.identity, requireSupplierId(request.params.supplierId), request.body);
      noStore(response).status(201).json(created);
    }));

    app.post('/v2/supplier-accounts/:id/block', rateLimit('credentialRotate'), asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.manage);
      noStore(response).json(await access.block(request.identity, requireUuid(request.params.id)));
    }));

    app.post('/v2/supplier-accounts/:id/renew', rateLimit('credentialRotate'), json, asyncRoute(async (request, response) => {
      requirePermission(request.identity, permissions.manage);
      noStore(response).json(await access.renew(request.identity, requireUuid(request.params.id), request.body));
    }));

    // The list of what one supplier still owes. Staff read any supplier; a supplier account reads its own supplier only,
    // and another supplier answers exactly as an unknown one does.
    app.get('/v2/suppliers/:supplierId/evidence-requests', rateLimit('read'), asyncRoute(async (request, response) => {
      const supplierId = requireSupplierId(request.params.supplierId);
      const staff = isAllowed(request.identity, permissions.read);
      if (!staff) {
        requirePermission(request.identity, permissions.readOwn, { supplierId });
        if (request.identity.supplierId !== supplierId) throw notFound();
      }
      const format = typeof request.query?.format === 'string' ? request.query.format : 'json';
      if (!['json', 'csv', 'text'].includes(format)) throw fail('BULK_FORMAT_INVALID', 'Field "format" must be csv, json or text.', 400);
      const language = typeof request.query?.lang === 'string' ? request.query.lang : 'en';
      if (!REQUEST_TEXT_LOCALES.includes(language)) throw fail('BULK_FORMAT_INVALID', 'Field "lang" must be en, pl or de.', 400);
      const list = await listMissingEvidence(pool, request.identity, supplierId, { withTenantTransaction });
      noStore(response);
      if (format === 'json') { response.json(list); return; }
      if (format === 'text') {
        response.set('Content-Type', 'text/plain; charset=utf-8');
        response.send(supplierRequestText(language, list));
        return;
      }
      response.set('Content-Type', 'text/csv; charset=utf-8');
      response.set('Content-Disposition', 'attachment; filename="openppwr-missing-evidence.csv"');
      response.send(toCsv(MISSING_EVIDENCE_CSV_COLUMNS, list.items));
    }));
  };
}
