// Assessment runs and review freezes as jobs: the API records the request and answers 202; the assessor service executes it.
//
//   registerAssessmentRunRoutes(app, deps)   a `/v2` route module (contract: ROUTE_CONTRACT)
//
// The synchronous routes (`POST /v1/assessments/run`, `POST /v1/review-snapshots`) stay as they are. These routes exist for the
// catalogues where one request is too short a vessel for the work: a run over thousands of packagings, a freeze that recomputes
// everything. Nothing here evaluates anything; the request writes one row, the assessor claims it (apps/api/src/assessor.mjs).
//
//   POST /v2/assessment-runs                {kind, packagingIds?, ruleIds?}   202, the job
//   GET  /v2/assessment-runs                the jobs of the tenant, newest first
//   GET  /v2/assessment-runs/:id            the job, with its progress
//   GET  /v2/assessment-runs/:id/results    the assessments the job wrote, in pages
//   POST /v2/assessment-runs/:id/cancel     202; a queued job is cancelled now, a running one after its chunk
//   POST /v2/review-freeze-runs             {locale?}                          202, the job
//   GET  /v2/review-freeze-runs/:id         the job; `snapshotId` once it succeeded, `refusal` once it was refused
//
// One job of each kind per tenant is queued or running (a unique index of the schema); a second request is answered 409 with the
// job that is in the way, so a client polls that one instead of starting another.

import { randomUUID } from 'node:crypto';
import { appendAudit } from '@openppwr/database';
import { fail, notFound } from './append-only-register.mjs';
import { cursorTimeSql, isCursorTime } from './cursor-time.mjs';
import { loadRulesInForce } from './assessment-service.mjs';
import { PAGE_QUERY_SCHEMA, defineRouteContract, encodeCursor, pageSchema, parsePageQuery } from './api-version.mjs';

export const RUN_KINDS = Object.freeze(['full', 'incremental', 'selection']);
export const MAX_SCOPE_PACKAGINGS = 5000;
export const MAX_SCOPE_RULES = 500;
export const RUN_BODY_LIMIT = '256kb';
export const FREEZE_BODY_LIMIT = '2kb';
export const RESULT_PAGE_MAX = 500;
const LOCALES = Object.freeze(['en', 'pl', 'de']);
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export const ASSESSMENT_RUN_MESSAGES = Object.freeze({
  en: {
    NO_RULES_IN_FORCE: 'No rule is in force, so there is nothing to assess against. An empty run would look like "nothing is wrong"; it is not an assessment. Install and approve a rule package first.',
    ASSESSMENT_RUN_ACTIVE: 'An assessment run of this tenant is already queued or running. Follow that one, or cancel it first.',
    ASSESSMENT_RUN_FIELD_INVALID: 'A field of the request is not accepted.',
    ASSESSMENT_RUN_FIELD_UNKNOWN: 'The request has a field this endpoint does not accept.',
    ASSESSMENT_RUN_SCOPE_REQUIRED: 'A selection run needs packagingIds or ruleIds.',
    ASSESSMENT_RUN_NOT_CANCELLABLE: 'The run has already ended.',
    REVIEW_FREEZE_RUN_ACTIVE: 'A review freeze of this tenant is already queued or running.',
  },
  pl: {
    NO_RULES_IN_FORCE: 'Żadna reguła nie obowiązuje, więc nie ma względem czego oceniać. Pusty przebieg wyglądałby jak „wszystko w porządku”, a nie jest oceną. Najpierw zainstaluj i zatwierdź pakiet reguł.',
    ASSESSMENT_RUN_ACTIVE: 'Przebieg oceny tego najemcy już czeka lub trwa. Śledź ten przebieg albo najpierw go anuluj.',
    ASSESSMENT_RUN_FIELD_INVALID: 'Pole żądania jest niepoprawne.',
    ASSESSMENT_RUN_FIELD_UNKNOWN: 'Żądanie ma pole, którego ten punkt nie przyjmuje.',
    ASSESSMENT_RUN_SCOPE_REQUIRED: 'Przebieg typu selection wymaga packagingIds lub ruleIds.',
    ASSESSMENT_RUN_NOT_CANCELLABLE: 'Przebieg już się zakończył.',
    REVIEW_FREEZE_RUN_ACTIVE: 'Zamrożenie przeglądu tego najemcy już czeka lub trwa.',
  },
  de: {
    NO_RULES_IN_FORCE: 'Es gilt keine Regel, also gibt es nichts, wogegen bewertet werden könnte. Ein leerer Lauf sähe aus wie „alles in Ordnung“, ist aber keine Bewertung. Installieren und genehmigen Sie zuerst ein Regelpaket.',
    ASSESSMENT_RUN_ACTIVE: 'Ein Bewertungslauf dieses Mandanten wartet oder läuft bereits. Verfolgen Sie diesen oder brechen Sie ihn zuerst ab.',
    ASSESSMENT_RUN_FIELD_INVALID: 'Ein Feld der Anfrage wird nicht akzeptiert.',
    ASSESSMENT_RUN_FIELD_UNKNOWN: 'Die Anfrage enthält ein Feld, das dieser Endpunkt nicht akzeptiert.',
    ASSESSMENT_RUN_SCOPE_REQUIRED: 'Ein Auswahllauf benötigt packagingIds oder ruleIds.',
    ASSESSMENT_RUN_NOT_CANCELLABLE: 'Der Lauf ist bereits beendet.',
    REVIEW_FREEZE_RUN_ACTIVE: 'Ein Einfrieren der Prüfung dieses Mandanten wartet oder läuft bereits.',
  },
});

// ---------------------------------------------------------------------------------------------------
// Input

function readObject(body, allowed) {
  const input = body === undefined || body === null ? {} : body;
  if (typeof input !== 'object' || Array.isArray(input)) throw fail('REQUEST_BODY_INVALID', 'The request body must be a JSON object.', 400);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw fail('ASSESSMENT_RUN_FIELD_UNKNOWN', `Field "${key.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?')}" is not accepted by this endpoint.`);
  }
  return input;
}

function readKeys(input, name, maximum) {
  const value = input[name];
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length === 0 || value.length > maximum || value.some((item) => typeof item !== 'string' || !KEY_PATTERN.test(item))) {
    throw fail('ASSESSMENT_RUN_FIELD_INVALID', `Field "${name}" must be a list of 1 to ${maximum} identifiers.`);
  }
  return [...new Set(value)].sort();
}

export function parseCreateRun(body) {
  const input = readObject(body, ['kind', 'packagingIds', 'ruleIds']);
  if (input.kind !== undefined && !RUN_KINDS.includes(input.kind)) throw fail('ASSESSMENT_RUN_FIELD_INVALID', 'Field "kind" must be full, incremental or selection.');
  const kind = input.kind ?? 'full';
  const packagingIds = readKeys(input, 'packagingIds', MAX_SCOPE_PACKAGINGS);
  const ruleIds = readKeys(input, 'ruleIds', MAX_SCOPE_RULES);
  if (kind === 'selection' && !packagingIds && !ruleIds) throw fail('ASSESSMENT_RUN_SCOPE_REQUIRED', 'A selection run needs packagingIds or ruleIds.');
  if (kind === 'full' && (packagingIds || ruleIds)) throw fail('ASSESSMENT_RUN_FIELD_INVALID', 'A full run evaluates everything; use kind "selection" to restrict it.');
  const scope = {};
  if (packagingIds) scope.packagingIds = packagingIds;
  if (ruleIds) scope.ruleIds = ruleIds;
  return { kind, scope };
}

export function parseCreateFreeze(body) {
  const input = readObject(body, ['locale']);
  if (input.locale !== undefined && !LOCALES.includes(input.locale)) throw fail('ASSESSMENT_RUN_FIELD_INVALID', 'Field "locale" must be en, pl or de.');
  return { locale: input.locale ?? 'en' };
}

export function parseResultsPage(query) {
  const { limit, position } = parsePageQuery(query);
  if (position === null) return { limit, after: null };
  const invalid = () => fail('CURSOR_INVALID', 'The cursor is not valid.', 400);
  if (Object.keys(position).sort().join() !== 'i' || typeof position.i !== 'string' || !UUID_PATTERN.test(position.i)) throw invalid();
  return { limit, after: position.i.toLowerCase() };
}

// ---------------------------------------------------------------------------------------------------
// Rows to answers

const iso = (value) => (value === null || value === undefined ? null : new Date(value).toISOString());

export function runItem(row) {
  return {
    id: row.id, kind: row.kind, status: row.status, requestedAt: iso(row.requested_at), startedAt: iso(row.started_at), finishedAt: iso(row.finished_at),
    basisAt: iso(row.basis_at), scope: row.scope ?? {}, totalPairs: row.total_pairs ?? null, donePairs: row.done_pairs ?? 0, outcomeCounts: ['failed', 'cancelled'].includes(row.status) ? {} : { ...(row.outcome_counts ?? {}), ...(Number.isInteger(row.verification_counts?.confirmed) ? { confirmed: row.verification_counts.confirmed } : {}) },
    attempts: row.attempts, cancelRequested: row.cancel_requested === true, lastErrorCode: row.last_error_code ?? null,
    // The results of a run are valid only after the verifier has computed them again: `verifying` is that stage, and a difference ends the run as failed with the code.
    verification: { verifiedChunks: row.verified_chunks ?? 0, rejectedChunks: row.rejected_chunks ?? 0, errorCode: row.verification_error_code ?? null, stalePairs: Number(row.verification_counts?.stalePairs ?? 0), staleSubjects: (row.verification_counts?.staleSubjects ?? []).slice(0, 50).map((entry) => ({ kind: String(entry.kind ?? 'packaging'), packagingId: entry.packagingId ?? null, subject: entry.subject ?? null })) },
  };
}

// The readiness report of a refusal has the shape the review readiness check gives it, which grows with the check; the contract carries it
// as JSON text so that a new field of the report is not a change of the API.
function refusalOf(row) {
  const details = row.refusal_details ?? {};
  return { code: row.refusal_code, message: typeof details.message === 'string' ? details.message : '', readinessJson: details.readiness ? JSON.stringify(details.readiness).slice(0, 60000) : null };
}

export function freezeItem(row) {
  return {
    id: row.id, status: row.status, requestedAt: iso(row.requested_at), startedAt: iso(row.started_at), finishedAt: iso(row.finished_at),
    locale: row.request?.locale ?? 'en', attempts: row.attempts, snapshotId: row.snapshot_id ?? null,
    refusal: row.refusal_code ? refusalOf(row) : null, lastErrorCode: row.last_error_code ?? null,
  };
}

const RUN_COLUMNS = 'id, kind, status, requested_at, started_at, finished_at, basis_at, scope, total_pairs, done_pairs, outcome_counts, attempts, cancel_requested, last_error_code, verified_chunks, rejected_chunks, verification_error_code, verification_counts';
const FREEZE_COLUMNS = 'id, status, requested_at, started_at, finished_at, request, attempts, snapshot_id, refusal_code, refusal_details, last_error_code';

// ---------------------------------------------------------------------------------------------------
// Operations

// The request of a job is one INSERT. The unique index answers a second one; the answer carries the id of the job in the way.
async function activeJob(client, table) {
  const found = await client.query(`SELECT id FROM ${table} WHERE status IN ('queued', 'running', 'verifying') LIMIT 1`);
  return found.rows[0]?.id ?? null;
}

export function createAssessmentRuns({ pool, withTenantTransaction }) {
  const conflict = (code, id) => Object.assign(fail(code, id ? `Job ${id} is in the way.` : 'A job is in the way.', 409), { activeId: id });

  return Object.freeze({
    // `subjects` limits a run to subjects that are not packagings ([{ kind, key }]); a request cannot name them, the re-assessment of a gap does.
    async create(identity, body, { basisAt = null, subjects = null } = {}) {
      const input = parseCreateRun(body);
      if (subjects?.length) input.scope.subjects = subjects.map(({ kind, key }) => ({ kind, key }));
      try {
        return await withTenantTransaction(pool, identity, async (client) => {
          // An empty set of rules is not "nothing wrong": a run over it would end `succeeded` with no result, and read as compliance. 1.4.0 said NO_RULES_IN_FORCE;
          // the refusal is given here, before a job exists. The assessor repeats the check at the start (the rules can disappear in between).
          if (!(await loadRulesInForce(client, basisAt ? new Date(basisAt) : new Date())).length) throw fail('NO_RULES_IN_FORCE', 'No rule is in force.', 422);
          const id = randomUUID();
          const inserted = await client.query(
            `INSERT INTO assessment_runs (tenant_id, id, kind, requested_by, scope, basis_at, correlation_id)
             VALUES ($1, $2, $3, $4, $5::jsonb, coalesce($6::timestamptz, now()), $7)
             RETURNING ${RUN_COLUMNS}`,
            [identity.tenantId, id, input.kind, identity.actorId, JSON.stringify(input.scope), basisAt, identity.correlationId ?? null],
          );
          await appendAudit(client, { action: 'assessment_run.requested', entityType: 'assessment_run', entityId: id, payload: { kind: input.kind, packagings: input.scope.packagingIds?.length ?? null, rules: input.scope.ruleIds?.length ?? null } });
          return runItem(inserted.rows[0]);
        });
      } catch (error) {
        // The unique index of one active job per tenant. The id of the job in the way is looked up in a transaction of its own.
        if (error?.code === '23505' && /one_active_per_tenant/u.test(String(error.constraint ?? error.message))) {
          const id = await withTenantTransaction(pool, identity, (client) => activeJob(client, 'assessment_runs')).catch(() => null);
          throw conflict('ASSESSMENT_RUN_ACTIVE', id);
        }
        throw error;
      }
    },
    async list(identity, { limit, after }) {
      return withTenantTransaction(pool, identity, async (client) => {
        const found = await client.query(
          `SELECT ${RUN_COLUMNS}, ${cursorTimeSql('requested_at')} FROM assessment_runs
            WHERE ($1::timestamptz IS NULL OR (requested_at, id) < ($1::timestamptz, $2::uuid))
            ORDER BY requested_at DESC, id DESC LIMIT $3`,
          [after?.requestedAt ?? null, after?.id ?? null, limit + 1],
        );
        const page = found.rows.slice(0, limit);
        const last = page[page.length - 1];
        return { items: page.map(runItem), limit, nextCursor: found.rows.length > limit ? encodeCursor({ t: last.cursor_time, i: last.id }) : null };
      });
    },
    async get(identity, id) {
      return withTenantTransaction(pool, identity, async (client) => {
        const found = await client.query(`SELECT ${RUN_COLUMNS} FROM assessment_runs WHERE id = $1`, [id]);
        if (!found.rows[0]) throw notFound();
        return runItem(found.rows[0]);
      });
    },
    async results(identity, id, { limit, after }) {
      return withTenantTransaction(pool, identity, async (client) => {
        const run = await client.query('SELECT 1 FROM assessment_runs WHERE id = $1', [id]);
        if (!run.rows[0]) throw notFound();
        const found = await client.query(
          `SELECT a.id, a.packaging_id, a.subject_kind, a.subject, a.rule_id, a.rule_version, r.outcome, a.recorded_at
             FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
            WHERE a.run_id = $1 AND a.status IN ('completed', 'superseded') AND ($2::uuid IS NULL OR a.id > $2::uuid) ORDER BY a.id LIMIT $3`,
          [id, after, limit + 1],
        );
        const page = found.rows.slice(0, limit);
        return {
          items: page.map((row) => ({ id: row.id, packagingId: row.packaging_id, subject: { kind: row.subject_kind, ...row.subject }, ruleId: row.rule_id, ruleVersion: row.rule_version, outcome: row.outcome, recordedAt: iso(row.recorded_at) })),
          limit,
          nextCursor: found.rows.length > limit ? encodeCursor({ i: page[page.length - 1].id }) : null,
        };
      });
    },
    async cancel(identity, id) {
      return withTenantTransaction(pool, identity, async (client) => {
        // NO KEY UPDATE: the chunk in progress holds KEY SHARE on this row (the foreign key of assessments.run_id), and a plain FOR UPDATE would
        // make the cancellation wait for the chunk, which is exactly what it must not do.
        const current = await client.query('SELECT status FROM assessment_runs WHERE id = $1 FOR NO KEY UPDATE', [id]);
        if (!current.rows[0]) throw notFound();
        const { status } = current.rows[0];
        if (status === 'queued') {
          await client.query(`UPDATE assessment_runs SET status = 'cancelled', finished_at = now(), cancel_requested = true WHERE id = $1 AND status = 'queued'`, [id]);
        } else if (status === 'running' || status === 'verifying') {
          await client.query('UPDATE assessment_runs SET cancel_requested = true WHERE id = $1', [id]);
        } else {
          throw fail('ASSESSMENT_RUN_NOT_CANCELLABLE', 'The run has already ended.', 409);
        }
        await appendAudit(client, { action: 'assessment_run.cancelled', entityType: 'assessment_run', entityId: id, payload: { stage: status === 'queued' ? 'queued' : 'requested', was: status } });
        return runItem((await client.query(`SELECT ${RUN_COLUMNS} FROM assessment_runs WHERE id = $1`, [id])).rows[0]);
      });
    },
    async createFreeze(identity, body) {
      const input = parseCreateFreeze(body);
      try {
        return await withTenantTransaction(pool, identity, async (client) => {
          const id = randomUUID();
          const inserted = await client.query(
            `INSERT INTO review_freeze_runs (tenant_id, id, requested_by, request, correlation_id) VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING ${FREEZE_COLUMNS}`,
            [identity.tenantId, id, identity.actorId, JSON.stringify(input), identity.correlationId ?? null],
          );
          await appendAudit(client, { action: 'review_freeze_run.requested', entityType: 'review_freeze_run', entityId: id, payload: { locale: input.locale } });
          return freezeItem(inserted.rows[0]);
        });
      } catch (error) {
        if (error?.code === '23505' && /one_active_per_tenant/u.test(String(error.constraint ?? error.message))) {
          const id = await withTenantTransaction(pool, identity, (client) => activeJob(client, 'review_freeze_runs')).catch(() => null);
          throw conflict('REVIEW_FREEZE_RUN_ACTIVE', id);
        }
        throw error;
      }
    },
    async getFreeze(identity, id) {
      return withTenantTransaction(pool, identity, async (client) => {
        const found = await client.query(`SELECT ${FREEZE_COLUMNS} FROM review_freeze_runs WHERE id = $1`, [id]);
        if (!found.rows[0]) throw notFound();
        return freezeItem(found.rows[0]);
      });
    },
  });
}

export function readRunPage(query) {
  const { limit, position } = parsePageQuery(query);
  if (position === null) return { limit, after: null };
  const invalid = () => fail('CURSOR_INVALID', 'The cursor is not valid.', 400);
  if (Object.keys(position).sort().join() !== 'i,t' || typeof position.i !== 'string' || !UUID_PATTERN.test(position.i) || typeof position.t !== 'string' || !isCursorTime(position.t)) throw invalid();
  return { limit, after: { requestedAt: position.t, id: position.i.toLowerCase() } };
}

// ---------------------------------------------------------------------------------------------------
// The contract

const ISO = { type: 'string', format: 'date-time' };
const UUID_SCHEMA = { type: 'string', format: 'uuid' };
const closed = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const ID_PARAMS = closed({ id: UUID_SCHEMA }, ['id']);
const KEY_LIST = (maximum) => ({ type: 'array', items: { type: 'string', minLength: 1, maxLength: 128 }, minItems: 1, maxItems: maximum, uniqueItems: true });

export const RUN_ITEM_SCHEMA = closed({
  id: UUID_SCHEMA, kind: { type: 'string', enum: [...RUN_KINDS] }, status: { type: 'string', enum: ['queued', 'running', 'verifying', 'succeeded', 'incomplete', 'failed', 'cancelled'] },
  requestedAt: ISO, startedAt: { type: ['string', 'null'], format: 'date-time' }, finishedAt: { type: ['string', 'null'], format: 'date-time' }, basisAt: ISO,
  scope: closed({ packagingIds: KEY_LIST(MAX_SCOPE_PACKAGINGS), ruleIds: KEY_LIST(MAX_SCOPE_RULES), subjects: { type: 'array', items: closed({ kind: { type: 'string', maxLength: 32 }, key: { type: 'string', minLength: 1, maxLength: 512 } }, ['kind', 'key']), minItems: 1, maxItems: 50 } }, []),
  totalPairs: { type: ['integer', 'null'], minimum: 0 }, donePairs: { type: 'integer', minimum: 0 },
  outcomeCounts: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } },
  attempts: { type: 'integer', minimum: 0 }, cancelRequested: { type: 'boolean' }, lastErrorCode: { type: ['string', 'null'] },
  verification: closed({ verifiedChunks: { type: 'integer', minimum: 0 }, rejectedChunks: { type: 'integer', minimum: 0 }, errorCode: { type: ['string', 'null'] }, stalePairs: { type: 'integer', minimum: 0 }, staleSubjects: { type: 'array', maxItems: 50, items: closed({ kind: { type: 'string' }, packagingId: { type: ['string', 'null'] }, label: { type: ['string', 'null'], maxLength: 200 } }, ['kind', 'packagingId', 'label']) } }, ['verifiedChunks', 'rejectedChunks', 'errorCode', 'stalePairs', 'staleSubjects']),
}, ['id', 'kind', 'status', 'requestedAt', 'startedAt', 'finishedAt', 'basisAt', 'scope', 'totalPairs', 'donePairs', 'outcomeCounts', 'attempts', 'cancelRequested', 'lastErrorCode', 'verification']);

export const FREEZE_ITEM_SCHEMA = closed({
  id: UUID_SCHEMA, status: { type: 'string', enum: ['queued', 'running', 'succeeded', 'refused', 'failed', 'cancelled'] },
  requestedAt: ISO, startedAt: { type: ['string', 'null'], format: 'date-time' }, finishedAt: { type: ['string', 'null'], format: 'date-time' },
  locale: { type: 'string', enum: [...LOCALES] }, attempts: { type: 'integer', minimum: 0 }, snapshotId: { type: ['string', 'null'], format: 'uuid' },
  refusal: { type: ['object', 'null'], properties: { code: { type: 'string' }, message: { type: 'string' }, readinessJson: { type: ['string', 'null'], maxLength: 60000 } }, required: ['code', 'message', 'readinessJson'], additionalProperties: false },
  lastErrorCode: { type: ['string', 'null'] },
}, ['id', 'status', 'requestedAt', 'startedAt', 'finishedAt', 'locale', 'attempts', 'snapshotId', 'refusal', 'lastErrorCode']);

const RESULT_ITEM_SCHEMA = closed({
  id: UUID_SCHEMA, packagingId: { type: ['string', 'null'] }, ruleId: { type: 'string' }, ruleVersion: { type: 'string' },
  subject: closed({ kind: { type: 'string', maxLength: 32 }, packagingId: { type: 'string' }, operatorId: { type: 'string' }, country: { type: 'string' }, year: { type: 'integer' } }, ['kind']),
  outcome: { type: 'string', enum: ['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE'] }, recordedAt: ISO,
}, ['id', 'packagingId', 'subject', 'ruleId', 'ruleVersion', 'outcome', 'recordedAt']);

export const ROUTE_CONTRACT = defineRouteContract([
  {
    method: 'post', path: '/v2/assessment-runs', summary: 'Request an assessment run; the assessor service executes it', permission: 'assessment:run', limitClass: 'assessmentRun', bodyLimit: RUN_BODY_LIMIT,
    request: { body: closed({ kind: { type: 'string', enum: [...RUN_KINDS] }, packagingIds: KEY_LIST(MAX_SCOPE_PACKAGINGS), ruleIds: KEY_LIST(MAX_SCOPE_RULES) }, []) },
    response: { status: 202, schema: RUN_ITEM_SCHEMA },
    errors: [400, 401, 403, 404, 409, 413, 422, 429],
  },
  {
    method: 'get', path: '/v2/assessment-runs', summary: 'List the assessment runs of the tenant, newest first', permission: 'read', limitClass: 'read',
    request: { query: PAGE_QUERY_SCHEMA },
    response: { status: 200, schema: pageSchema(RUN_ITEM_SCHEMA) },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/assessment-runs/:id', summary: 'Read one assessment run with its progress', permission: 'read', limitClass: 'read',
    request: { params: ID_PARAMS },
    response: { status: 200, schema: RUN_ITEM_SCHEMA },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/assessment-runs/:id/results', summary: 'List the assessments a run wrote', permission: 'read', limitClass: 'read',
    request: { params: ID_PARAMS, query: PAGE_QUERY_SCHEMA },
    response: { status: 200, schema: pageSchema(RESULT_ITEM_SCHEMA) },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'post', path: '/v2/assessment-runs/:id/cancel', summary: 'Cancel an assessment run; a running one stops after its chunk', permission: 'assessment:run', limitClass: 'assessmentRun',
    request: { params: ID_PARAMS },
    response: { status: 202, schema: RUN_ITEM_SCHEMA },
    errors: [400, 401, 403, 404, 409, 429],
  },
  {
    method: 'post', path: '/v2/review-freeze-runs', summary: 'Request a review freeze; the assessor service executes it', permission: 'review:freeze', limitClass: 'reviewFreeze', bodyLimit: FREEZE_BODY_LIMIT,
    request: { body: closed({ locale: { type: 'string', enum: [...LOCALES] } }, []) },
    response: { status: 202, schema: FREEZE_ITEM_SCHEMA },
    errors: [400, 401, 403, 404, 409, 413, 422, 429],
  },
  {
    method: 'get', path: '/v2/review-freeze-runs/:id', summary: 'Read one review freeze job', permission: 'review:freeze', limitClass: 'read',
    request: { params: ID_PARAMS },
    response: { status: 200, schema: FREEZE_ITEM_SCHEMA },
    errors: [400, 401, 403, 404, 429],
  },
]);

// ---------------------------------------------------------------------------------------------------
// Routes

export function registerAssessmentRunRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, requireUuid, withTenantTransaction } = deps;
  const runs = createAssessmentRuns({ pool, withTenantTransaction });
  const json = (limit) => express.json({ limit });
  // The supplier role has no business here; it is answered as if the route did not exist.
  const staff = (request) => { if (request.identity?.role === 'supplier_user') throw notFound(); };
  const guarded = (permission, handler) => asyncRoute(async (request, response) => {
    staff(request);
    requirePermission(request.identity, permission);
    await handler(request, response);
  });
  // A conflict names the job in the way: the closed error schema has no field for it, so it travels in the message and the Location header.
  const answer = (response, error) => {
    if (error?.activeId) {
      const base = error.code === 'REVIEW_FREEZE_RUN_ACTIVE' ? '/v2/review-freeze-runs/' : '/v2/assessment-runs/';
      response.set('Location', `${base}${error.activeId}`);
    }
    throw error;
  };

  app.post('/v2/assessment-runs', rateLimit('assessmentRun'), json(RUN_BODY_LIMIT), guarded('assessment:run', async (request, response) => {
    try { response.status(202).set('Cache-Control', 'no-store').json(await runs.create(request.identity, request.body)); } catch (error) { answer(response, error); }
  }));
  app.get('/v2/assessment-runs', rateLimit('read'), guarded('read', async (request, response) => {
    response.set('Cache-Control', 'no-store').json(await runs.list(request.identity, readRunPage(request.query)));
  }));
  app.get('/v2/assessment-runs/:id', rateLimit('read'), guarded('read', async (request, response) => {
    response.set('Cache-Control', 'no-store').json(await runs.get(request.identity, requireUuid(request.params.id)));
  }));
  app.get('/v2/assessment-runs/:id/results', rateLimit('read'), guarded('read', async (request, response) => {
    response.set('Cache-Control', 'no-store').json(await runs.results(request.identity, requireUuid(request.params.id), parseResultsPage(request.query)));
  }));
  app.post('/v2/assessment-runs/:id/cancel', rateLimit('assessmentRun'), guarded('assessment:run', async (request, response) => {
    response.status(202).set('Cache-Control', 'no-store').json(await runs.cancel(request.identity, requireUuid(request.params.id)));
  }));
  app.post('/v2/review-freeze-runs', rateLimit('reviewFreeze'), json(FREEZE_BODY_LIMIT), guarded('review:freeze', async (request, response) => {
    try { response.status(202).set('Cache-Control', 'no-store').json(await runs.createFreeze(request.identity, request.body)); } catch (error) { answer(response, error); }
  }));
  app.get('/v2/review-freeze-runs/:id', rateLimit('read'), guarded('review:freeze', async (request, response) => {
    response.set('Cache-Control', 'no-store').json(await runs.getFreeze(request.identity, requireUuid(request.params.id)));
  }));
}
