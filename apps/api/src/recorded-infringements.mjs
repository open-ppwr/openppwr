// SPDX-License-Identifier: Apache-2.0
// A shortfall of recycled content in an ended year, recorded as a stated infringement (Article 7(1) and 7(2), decision D-AI-113; migration 125).
//
//   GET  /v2/recorded-infringements   the records of the tenant, and whether each still has effect
//   POST /v2/recorded-infringements   {operatorId, plantCode, year, ruleId, note, actions}   201
//
// The result stays FAIL and nothing else is changed. The database decides what can be recorded and binds the record to the result in force
// (`recorded_infringements_guard`); this module only asks, and words the refusal. Recording needs the permission that manages gaps.

import { randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { subjectKey } from '@openppwr/assessment';
import { fail, notFound } from './append-only-register.mjs';
import { reviewSerializationKey } from './assessment-service.mjs';
import { defineRouteContract } from './api-version.mjs';
import { bulkColumn, coerceCsvBody } from './prepared-acts-kit.mjs';

export const RECORDED_INFRINGEMENT_BODY_LIMIT = '16kb';
export const MAX_TEXT = 2000;
const MAX_LISTED = 500;
const FIELDS = Object.freeze(['operatorId', 'plantCode', 'year', 'ruleId', 'note', 'actions']);
const REFUSALS = Object.freeze(['NO_RESULT', 'RULE_NOT_ELIGIBLE', 'YEAR_NOT_ENDED', 'RESULT_NOT_FAIL']);
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;

export const RECORDED_INFRINGEMENT_MESSAGES = Object.freeze({
  en: {
    RECORDED_INFRINGEMENT_FIELD_INVALID: 'A field of the request is not accepted.',
    RECORDED_INFRINGEMENT_NO_RESULT: 'There is no current result of this rule for this plant and year. Run the assessment first.',
    RECORDED_INFRINGEMENT_RULE_NOT_ELIGIBLE: 'Only a shortfall of recycled content under Article 7 can be recorded as a stated infringement.',
    RECORDED_INFRINGEMENT_YEAR_NOT_ENDED: 'Only a year that has ended can be recorded as a stated infringement.',
    RECORDED_INFRINGEMENT_RESULT_NOT_FAIL: 'Only a result that is FAIL with nothing missing can be recorded as a stated infringement.',
  },
  pl: {
    RECORDED_INFRINGEMENT_FIELD_INVALID: 'Pole żądania jest niepoprawne.',
    RECORDED_INFRINGEMENT_NO_RESULT: 'Dla tego zakładu i roku nie ma bieżącego wyniku tej reguły. Najpierw uruchom ocenę.',
    RECORDED_INFRINGEMENT_RULE_NOT_ELIGIBLE: 'Jako stwierdzone naruszenie można zapisać tylko niedobór recyklatu z art. 7.',
    RECORDED_INFRINGEMENT_YEAR_NOT_ENDED: 'Jako stwierdzone naruszenie można zapisać tylko zakończony rok.',
    RECORDED_INFRINGEMENT_RESULT_NOT_FAIL: 'Jako stwierdzone naruszenie można zapisać tylko wynik FAIL, w którym niczego nie brakuje.',
  },
  de: {
    RECORDED_INFRINGEMENT_FIELD_INVALID: 'Ein Feld der Anfrage wird nicht akzeptiert.',
    RECORDED_INFRINGEMENT_NO_RESULT: 'Für dieses Werk und Jahr gibt es kein aktuelles Ergebnis dieser Regel. Führen Sie zuerst die Bewertung aus.',
    RECORDED_INFRINGEMENT_RULE_NOT_ELIGIBLE: 'Als festgestellter Verstoß kann nur ein Fehlbetrag an Rezyklat nach Artikel 7 erfasst werden.',
    RECORDED_INFRINGEMENT_YEAR_NOT_ENDED: 'Als festgestellter Verstoß kann nur ein abgelaufenes Jahr erfasst werden.',
    RECORDED_INFRINGEMENT_RESULT_NOT_FAIL: 'Als festgestellter Verstoß kann nur ein Ergebnis FAIL erfasst werden, bei dem nichts fehlt.',
  },
});

const invalid = (name) => fail('RECORDED_INFRINGEMENT_FIELD_INVALID', `Field "${name}" is not accepted.`);
const text = (value, name, maximum) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum || CONTROL_CHARACTERS.test(value)) throw invalid(name);
  return value.trim();
};

export function readRecordedInfringement(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !FIELDS.includes(key))) throw invalid('body');
  if (!Number.isInteger(body.year) || body.year < 2000 || body.year > 2100) throw invalid('year');
  const subject = { operatorId: text(body.operatorId, 'operatorId', 128), plantCode: text(body.plantCode, 'plantCode', 128), year: body.year };
  return { subject, ruleId: text(body.ruleId, 'ruleId', 128), note: text(body.note, 'note', MAX_TEXT), actions: text(body.actions, 'actions', MAX_TEXT) };
}

const SELECT = `SELECT i.id, i.subject, i.rule_id, i.rule_version, i.assessment_id, i.note, i.actions, i.recorded_by, i.recorded_at,
       EXISTS (SELECT 1 FROM openppwr_effective_infringements(openppwr_current_tenant(), now()) e WHERE e.infringement_id = i.id) AS effective
  FROM recorded_infringements i`;

const item = (row) => ({
  id: row.id, operatorId: row.subject.operatorId, plantCode: row.subject.plantCode, year: row.subject.year, ruleId: row.rule_id, ruleVersion: row.rule_version,
  assessmentId: row.assessment_id, note: row.note, actions: row.actions, recordedBy: row.recorded_by, recordedAt: row.recorded_at.toISOString(), effective: row.effective,
});

export async function recordInfringement(pool, identity, body) {
  const input = readRecordedInfringement(body);
  let key;
  try { key = subjectKey('plant_year', input.subject); } catch { throw invalid('operatorId'); }
  return withTenantTransaction(pool, identity, async (client) => {
    // Not between the readiness check of a freeze and its write.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [reviewSerializationKey(identity.tenantId)]);
    const id = randomUUID();
    try {
      // The columns that bind the record (subject, rule version, result, figures, time) are filled by the database from the result in force.
      await client.query(
        `INSERT INTO recorded_infringements (tenant_id, id, subject_kind, subject, subject_key, rule_id, rule_version, assessment_id, input_snapshot, note, actions, recorded_by)
         VALUES ($1, $2, 'plant_year', '{}'::jsonb, $3, $4, '', $2, '{}'::jsonb, $5, $6, $7)`,
        [identity.tenantId, id, key, input.ruleId, input.note, input.actions, identity.actorId],
      );
    } catch (error) {
      if (error?.code === '23514' && REFUSALS.includes(error.message)) {
        const code = `RECORDED_INFRINGEMENT_${error.message}`;
        throw fail(code, RECORDED_INFRINGEMENT_MESSAGES.en[code]);
      }
      throw error;
    }
    const recorded = item((await client.query(`${SELECT} WHERE i.id = $1`, [id])).rows[0]);
    // Identifiers and the year only: the audit chain cannot be changed, so the words the operator typed are not copied into it.
    await appendAudit(client, {
      action: 'recorded_infringement.recorded', entityType: 'recorded_infringement', entityId: id,
      payload: { operatorId: recorded.operatorId, plantCode: recorded.plantCode, year: recorded.year, ruleId: recorded.ruleId, ruleVersion: recorded.ruleVersion, assessmentId: recorded.assessmentId },
    });
    return recorded;
  });
}

// The CSV form (`bulk-registers.mjs`). Each row is recorded by `recordInfringement`, so the database admits it only for a
// FAIL result in force of an ended year, as for one entry. The records are never corrected, so every one is exported.
export const RECORDED_INFRINGEMENT_BULK_REGISTER = Object.freeze({
  key: 'recorded-infringements',
  title: 'Shortfalls of ended years recorded as stated infringements (Article 7)',
  permission: 'gap:manage',
  columns: Object.freeze([
    bulkColumn('operator_id', 'operatorId', 'uuid', { required: true, ref: 'economic_operators' }),
    bulkColumn('plant_code', 'plantCode', 'text', { required: true }),
    bulkColumn('year', 'year', 'integer', { required: true }),
    bulkColumn('rule_id', 'ruleId', 'text', { required: true }),
    bulkColumn('note', 'note', 'text', { required: true }),
    bulkColumn('actions', 'actions', 'text', { required: true }),
  ]),
  subjectField: null,
  exchange: Object.freeze({
    table: 'recorded_infringements',
    current: false,
    select: Object.freeze({ operator_id: "t.subject->>'operatorId'", plant_code: "t.subject->>'plantCode'", year: "t.subject->>'year'" }),
  }),
  record: (pool, identity, _subject, body) => recordInfringement(pool, identity, coerceCsvBody(body, { integers: ['year'] })),
});

export async function listRecordedInfringements(pool, identity) {
  return withTenantTransaction(pool, identity, async (client) => ({
    items: (await client.query(`${SELECT} ORDER BY i.seq DESC LIMIT ${MAX_LISTED}`)).rows.map(item),
  }));
}

const STRING = (maxLength) => ({ type: 'string', minLength: 1, maxLength });
const closed = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const BODY = closed({ operatorId: STRING(128), plantCode: STRING(128), year: { type: 'integer', minimum: 2000, maximum: 2100 }, ruleId: STRING(128), note: STRING(MAX_TEXT), actions: STRING(MAX_TEXT) }, [...FIELDS]);
export const RECORDED_INFRINGEMENT_SCHEMA = closed({
  id: { type: 'string', format: 'uuid' }, operatorId: { type: 'string' }, plantCode: { type: 'string' }, year: { type: 'integer' }, ruleId: { type: 'string' }, ruleVersion: { type: 'string' },
  assessmentId: { type: 'string', format: 'uuid' }, note: { type: 'string' }, actions: { type: 'string' }, recordedBy: { type: 'string', format: 'uuid' }, recordedAt: { type: 'string', format: 'date-time' }, effective: { type: 'boolean' },
}, ['id', 'operatorId', 'plantCode', 'year', 'ruleId', 'ruleVersion', 'assessmentId', 'note', 'actions', 'recordedBy', 'recordedAt', 'effective']);

export const ROUTE_CONTRACT = defineRouteContract([
  {
    method: 'get', path: '/v2/recorded-infringements', summary: 'List the shortfalls of ended years recorded as stated infringements', permission: 'read', limitClass: 'read',
    response: { status: 200, schema: closed({ items: { type: 'array', items: RECORDED_INFRINGEMENT_SCHEMA, maxItems: MAX_LISTED } }, ['items']) },
    errors: [401, 403, 404, 429],
  },
  {
    method: 'post', path: '/v2/recorded-infringements', summary: 'Record the FAIL of an ended year of a plant (Article 7) as a stated infringement; the result stays FAIL', permission: 'gap:manage', limitClass: 'gapWrite', bodyLimit: RECORDED_INFRINGEMENT_BODY_LIMIT,
    request: { body: BODY },
    response: { status: 201, schema: RECORDED_INFRINGEMENT_SCHEMA },
    errors: [400, 401, 403, 404, 413, 422, 429],
  },
]);

export function registerRecordedInfringementRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission } = deps;
  const guarded = (permission, handler) => asyncRoute(async (request, response) => {
    if (request.identity?.role === 'supplier_user') throw notFound();
    requirePermission(request.identity, permission);
    await handler(request, response);
  });
  app.get('/v2/recorded-infringements', rateLimit('read'), guarded('read', async (request, response) => {
    response.set('Cache-Control', 'no-store').json(await listRecordedInfringements(pool, request.identity));
  }));
  app.post('/v2/recorded-infringements', rateLimit('gapWrite'), express.json({ limit: RECORDED_INFRINGEMENT_BODY_LIMIT }), guarded('gap:manage', async (request, response) => {
    response.status(201).set('Cache-Control', 'no-store').json(await recordInfringement(pool, request.identity, request.body));
  }));
}
