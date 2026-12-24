// SPDX-License-Identifier: Apache-2.0
//
// Two routes of the background work that the run routes (`assessment-run-service.mjs`) do not carry:
//
//   GET  /v2/scan-jobs                      the malware scan queue of the evidence files, oldest first, in pages with a cursor
//   POST /v2/review-freeze-runs/:id/cancel  withdraw a review freeze that no one has started
//
// The scan queue is an operator's diagnosis surface, held behind `scan:requeue` (it reports retry counters and failure classes, not
// compliance data); the supplier role is answered as if the route did not exist. A freeze is executed in one transaction by the assessor, so
// only a job that is still `queued` can be cancelled; a running one ends by itself and answers 409 here (migration 111).

import { appendAudit } from '@openppwr/database';
import { PAGE_QUERY_SCHEMA, defineRouteContract, encodeCursor, pageSchema, parsePageQuery } from './api-version.mjs';
import { FREEZE_ITEM_SCHEMA, freezeItem } from './assessment-run-service.mjs';
import { fail, notFound } from './append-only-register.mjs';
import { cursorTimeSql, isCursorTime } from './cursor-time.mjs';

const UUID = { type: 'string', format: 'uuid' };
const TIME = { type: 'string', format: 'date-time' };
const closed = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export const SCAN_JOB_STATUSES = Object.freeze(['pending', 'running', 'completed', 'failed', 'dead']);

export const SCAN_JOB_ITEM_SCHEMA = closed({
  jobId: UUID, evidenceId: UUID, status: { type: 'string', enum: [...SCAN_JOB_STATUSES] }, requiresAttention: { type: 'boolean' },
  attempts: { type: 'integer', minimum: 0 }, infrastructureAttempts: { type: 'integer', minimum: 0 },
  lastErrorCode: { type: ['string', 'null'], maxLength: 128 }, lastFailureClass: { type: ['string', 'null'], enum: ['content', 'infrastructure', null] },
  terminalReason: { type: ['string', 'null'], enum: ['content_attempts_exhausted', 'infrastructure_attempts_exhausted', 'legacy_attempts_exhausted', null] },
  terminalAt: { type: ['string', 'null'], format: 'date-time' }, availableAt: TIME, correlationId: { type: ['string', 'null'], maxLength: 128 },
  createdAt: TIME, updatedAt: TIME,
}, ['jobId', 'evidenceId', 'status', 'requiresAttention', 'attempts', 'infrastructureAttempts', 'lastErrorCode', 'lastFailureClass', 'terminalReason', 'terminalAt', 'availableAt', 'correlationId', 'createdAt', 'updatedAt']);

// The answer to the cancellation: the job as `GET /v2/review-freeze-runs/:id` shows it, now with the status `cancelled`.
export const CANCELLED_FREEZE_SCHEMA = {
  ...FREEZE_ITEM_SCHEMA,
  properties: { ...FREEZE_ITEM_SCHEMA.properties, status: { type: 'string', enum: ['queued', 'running', 'succeeded', 'refused', 'failed', 'cancelled'] } },
};

const SCAN_QUERY = {
  type: 'object',
  properties: {
    ...PAGE_QUERY_SCHEMA.properties,
    requiresAttention: { type: 'string', enum: ['true', 'false'], description: 'true lists only the jobs that stopped and need a person.' },
  },
  additionalProperties: false,
};

export const ROUTE_CONTRACT = defineRouteContract([
  {
    method: 'get', path: '/v2/scan-jobs', summary: 'List the malware scan jobs of the evidence files, oldest first, in pages; requiresAttention true lists only the jobs that stopped and need a person',
    permission: 'scan:requeue', limitClass: 'read',
    request: { query: SCAN_QUERY },
    response: { status: 200, schema: pageSchema(SCAN_JOB_ITEM_SCHEMA) },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'post', path: '/v2/review-freeze-runs/:id/cancel', summary: 'Cancel a review freeze that is still queued; one that is running ends by itself and answers 409',
    permission: 'review:freeze', limitClass: 'reviewFreeze',
    request: { params: closed({ id: UUID }, ['id']) },
    response: { status: 200, schema: CANCELLED_FREEZE_SCHEMA },
    errors: [400, 401, 403, 404, 409, 429],
  },
]);

const iso = (value) => (value === null || value === undefined ? null : new Date(value).toISOString());

export function scanJobItem(row) {
  return {
    jobId: row.id, evidenceId: row.evidence_id, status: row.status,
    // `dead` is the database value and stays the database value; an operator is told what to do about it, not handed a tombstone.
    requiresAttention: row.status === 'dead',
    attempts: Number(row.attempts), infrastructureAttempts: Number(row.infrastructure_attempts),
    lastErrorCode: row.last_error_code ?? null, lastFailureClass: row.last_failure_class ?? null, terminalReason: row.terminal_reason ?? null,
    terminalAt: iso(row.terminal_at), availableAt: iso(row.available_at), correlationId: row.correlation_id ?? null,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
  };
}

// A cursor of this list names the job the previous page ended on, by its creation instant and identifier. One made for another list does not
// have these two keys and is refused, never read as a position.
export function readScanPosition(query) {
  const { limit, position } = parsePageQuery(query);
  const requiresAttention = query?.requiresAttention;
  if (requiresAttention !== undefined && requiresAttention !== 'true' && requiresAttention !== 'false') throw Object.assign(new Error('requiresAttention must be true or false.'), { code: 'PAGINATION_INVALID', status: 400 });
  let after = null;
  if (position !== null) {
    if (!isCursorTime(position.t) || typeof position.i !== 'string' || !UUID_PATTERN.test(position.i) || Object.keys(position).length !== 2) {
      throw Object.assign(new Error('The cursor is not valid.'), { code: 'CURSOR_INVALID', status: 400 });
    }
    after = { createdAt: position.t, id: position.i.toLowerCase() };
  }
  return { limit, after, requiresAttentionOnly: requiresAttention === 'true' };
}

export function registerJobsV2Routes(app, deps) {
  const { pool, rateLimit, asyncRoute, requirePermission, requireUuid, withTenantTransaction } = deps;
  // The supplier role has no business here; it is answered as if the route did not exist.
  const guarded = (permission, handler) => asyncRoute(async (request, response) => {
    if (request.identity?.role === 'supplier_user') throw notFound();
    requirePermission(request.identity, permission);
    await handler(request, response);
  });

  app.get('/v2/scan-jobs', rateLimit('read'), guarded('scan:requeue', async (request, response) => {
    const { limit, after, requiresAttentionOnly } = readScanPosition(request.query);
    const parameters = [];
    const bind = (value) => { parameters.push(value); return `$${parameters.length}`; };
    const conditions = [];
    if (requiresAttentionOnly) conditions.push("status='dead'");
    if (after) conditions.push(`(created_at,id)>(${bind(after.createdAt)}::timestamptz,${bind(after.id)}::uuid)`);
    const rows = (await withTenantTransaction(pool, request.identity, (client) => client.query(
      `SELECT id,evidence_id,status,attempts,infrastructure_attempts,last_error_code,last_failure_class,terminal_reason,terminal_at,available_at,correlation_id,created_at,updated_at,${cursorTimeSql('created_at')}
         FROM scan_jobs ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY created_at,id LIMIT ${bind(limit + 1)}`,
      parameters,
    ))).rows;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    response.set('Cache-Control', 'no-store').json({
      items: page.map(scanJobItem), limit,
      nextCursor: rows.length > limit ? encodeCursor({ t: last.cursor_time, i: last.id }) : null,
    });
  }));

  app.post('/v2/review-freeze-runs/:id/cancel', rateLimit('reviewFreeze'), guarded('review:freeze', async (request, response) => {
    const id = requireUuid(request.params.id).toLowerCase();
    const item = await withTenantTransaction(pool, request.identity, async (client) => {
      // The row lock serialises this with the assessor's claim: whoever comes second finds the job in the state the first one left.
      const current = await client.query('SELECT status FROM review_freeze_runs WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) throw notFound();
      if (current.rows[0].status !== 'queued') throw fail('REVIEW_FREEZE_RUN_NOT_CANCELLABLE', 'The freeze has already started or ended.', 409);
      await client.query(`UPDATE review_freeze_runs SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status = 'queued'`, [id]);
      await appendAudit(client, { action: 'review_freeze_run.cancelled', entityType: 'review_freeze_run', entityId: id, payload: { was: 'queued' } });
      return (await client.query(
        'SELECT id, status, requested_at, started_at, finished_at, request, attempts, snapshot_id, refusal_code, refusal_details, last_error_code FROM review_freeze_runs WHERE id = $1', [id],
      )).rows[0];
    });
    response.set('Cache-Control', 'no-store').json(freezeItem(item));
  }));
}
