// SPDX-License-Identifier: Apache-2.0
//
// The rules of the accounts screen. Pure functions: the screen holds no logic of its own and makes no decision the server
// does not make again. The server is the boundary (the permission, the list of roles, the last administrator, the ceiling);
// what is here only stops a request that is certain to be refused and chooses the words for the refusals that come back.

export const ACCOUNT_ROLES = Object.freeze(['tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor']);
export const ACCOUNTS_PERMISSION = 'credential:rotate';
export const DEFAULT_VALID_DAYS = 90;
export const ACCOUNTS_PAGE_SIZE = 100;
export const NAME_MAX = 120;

const CONTROL = /[\u0000-\u001f\u007f\u0080-\u009f\u202a-\u202e\u2066-\u2069]/u;

// The screen is offered to, and works for, the identity that holds the permission of the routes. The list of permissions
// comes from the session; an identity without it sees the explanation and no control.
export const canManageAccounts = (identity) => Boolean(identity && Array.isArray(identity.permissions) && identity.permissions.includes(ACCOUNTS_PERMISSION));

export function accountsListPath(cursor = null) {
  const query = new URLSearchParams({ limit: String(ACCOUNTS_PAGE_SIZE) });
  if (cursor) query.set('cursor', cursor);
  return `/v2/accounts?${query.toString()}`;
}

export const accountActionPath = (id, action) => `/v2/accounts/${encodeURIComponent(id)}/${action}`;

// The state of one account for the reader: blocked first, because a blocked account is blocked whatever its date says.
export function accountStatus(item, now = Date.now()) {
  if (!item?.active) return 'blocked';
  return new Date(item.credentialExpiresAt).getTime() <= now ? 'expired' : 'active';
}

// A date without a time zone surprise: the calendar day in UTC, as the server stores it.
export function formatDay(iso) {
  const time = new Date(iso).getTime();
  return Number.isNaN(time) ? '' : new Date(time).toISOString().slice(0, 10);
}

// The request to create an account, or the key of the sentence that says what is wrong with the form.
export function createAccountRequest({ role, displayName, validDays }) {
  if (!ACCOUNT_ROLES.includes(role)) return { ok: false, problem: 'accInvalidRole' };
  const name = String(displayName ?? '').trim();
  if (name.length < 1 || name.length > NAME_MAX || CONTROL.test(name)) return { ok: false, problem: 'accInvalidName' };
  const days = validDays === '' || validDays === undefined || validDays === null ? DEFAULT_VALID_DAYS : Number(validDays);
  if (!Number.isInteger(days) || days < 1 || days > 365) return { ok: false, problem: 'accInvalidDays' };
  return { ok: true, body: { role, displayName: name, validDays: days } };
}

export function renewAccountRequest(validDays) {
  const days = validDays === '' || validDays === undefined || validDays === null ? DEFAULT_VALID_DAYS : Number(validDays);
  if (!Number.isInteger(days) || days < 1 || days > 365) return { ok: false, problem: 'accInvalidDays' };
  return { ok: true, body: { validDays: days } };
}

// The word of a refusal for the screen: the API's own code, never its text. A refusal that is a missing permission and one that
// is a deployment without the feature read the same (the API answers both 404), and the screen says so once.
export function accountFailureKey(error) {
  switch (error?.code) {
    case 'STAFF_ACCESS_LIMIT_REACHED': return 'accLimit';
    case 'STAFF_ACCESS_LAST_ADMIN': return 'accLastAdmin';
    case 'STAFF_ACCESS_FIELD_INVALID': case 'STAFF_ACCESS_FIELD_REQUIRED': case 'STAFF_ACCESS_FIELD_UNKNOWN': return 'accInvalid';
    case 'RESOURCE_NOT_FOUND': return 'accNotFound';
    case 'RATE_LIMITED': return 'accRate';
    default: return error?.status === 429 ? 'accRate' : 'accFailed';
  }
}

// What the one-time panel holds. It is kept in the state of the screen only, and `dismiss` replaces it with nothing: the
// credential is not written to storage, to the address, or to any log, and it cannot be fetched again.
export function issuedFromCreate(result) {
  return { kind: 'created', name: result.displayName, role: result.role, credential: result.credential, expiresAt: result.expiresAt };
}

export function issuedFromRenew(result, account) {
  return { kind: result.wasBlocked ? 'renewedBlocked' : 'renewed', name: account.displayName, role: account.role, credential: result.credential, expiresAt: result.expiresAt };
}

// Appends the next page without repeating a row already held (a row that moved because of a concurrent change is not shown twice).
export function appendAccounts(held, page) {
  const seen = new Set(held.map((item) => item.id));
  return [...held, ...page.filter((item) => !seen.has(item.id))];
}

// An account is "yours" when it is the identity signed in; blocking it ends this session, and the screen asks differently.
export const isOwnAccount = (identity, item) => Boolean(identity?.actorId && identity.actorId === item?.id);
