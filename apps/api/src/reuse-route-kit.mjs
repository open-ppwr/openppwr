// Shared route and read helpers of the registers behind migrations 070 to 073 (re-use systems, minimisation, site duties,
// transport packaging). A route module hands this file a register and a path; the file adds the four methods every
// append-only register has (list, record, and the 405 for PUT and DELETE) with the permission, the rate limit and the
// body limit the existing registers use.

import { fail } from './append-only-register.mjs';
import { describeRegisterPath, registerRouteDescriptor } from './v2-shapes.mjs';

const camel = (column) => column.replace(/_([a-z0-9])/gu, (_, letter) => letter.toUpperCase());
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/u;

// register    a register from `defineRegister`
// path        the route, with its scope parameter
// scopeOf     (request) => the value the register's scope loader takes (a validated identifier)
// permission  the permission that records and corrects; reading needs `read`
export function registerAppendOnlyRoutes(app, deps, { path, register, scopeOf, permission = 'packaging:write' }) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, parsePagination } = deps;
  const where = describeRegisterPath(path);
  const list = asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const { limit, offset } = parsePagination(request.query);
    response.json(await register.list(pool, request.identity, scopeOf(request), { limit, offset, current: request.query?.current === 'true', query: request.query }));
  });
  // The `/v2` mirror (v2-mirror.mjs) reads what a route answers from the handler: the shape of a register is its own description.
  list.mirror = registerRouteDescriptor(register, { kind: 'list', permission: 'read', ...where });
  app.get(path, rateLimit('read'), list);
  const record = asyncRoute(async (request, response) => {
    requirePermission(request.identity, permission);
    response.status(201).json(await register.record(pool, request.identity, scopeOf(request), request.body));
  });
  record.mirror = registerRouteDescriptor(register, { kind: 'record', permission, ...where });
  app.post(path, rateLimit('gapWrite'), express.json({ limit: '16kb' }), record);
}

// `?at=YYYY-MM-DD` lets a reader see a result as of a day (the duties start on fixed dates); without it, now.
export function readAssessmentDate(query) {
  const raw = Array.isArray(query?.at) ? query.at[0] : query?.at;
  if (raw === undefined || raw === '') return new Date();
  const moment = typeof raw === 'string' && ISO_DAY.test(raw) ? new Date(`${raw}T12:00:00.000Z`) : null;
  if (moment === null || Number.isNaN(moment.getTime()) || moment.toISOString().slice(0, 10) !== raw || raw < '2000-01-01' || raw > '2100-12-31') {
    throw fail('ASSESSMENT_DATE_INVALID', 'Parameter "at" must be a calendar date between 2000-01-01 and 2100-12-31 written YYYY-MM-DD.');
  }
  return moment;
}

// The rows of a `_current` view as the camel-case objects the calculations read. `to_jsonb` hands dates over as
// YYYY-MM-DD text and numbers as numbers, so no time zone enters. `where` names columns of the view as `t`.
export async function standingRows(client, tenantId, table, where = 'TRUE', parameters = []) {
  const result = await client.query(
    `SELECT to_jsonb(t) AS row FROM ${table}_current t WHERE t.tenant_id = $1 AND (${where}) ORDER BY t.seq`,
    [tenantId, ...parameters],
  );
  return result.rows.map(({ row }) => Object.fromEntries(Object.entries(row).map(([key, value]) => [camel(key), value])));
}

// The newest row per identity: the same subject stated on an earlier and on a later version of its parent counts once.
export function newestPerIdentity(rows, identityOf) {
  const byKey = new Map();
  for (const row of rows) byKey.set(identityOf(row), row);
  return [...byKey.values()];
}
