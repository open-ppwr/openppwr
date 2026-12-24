// SPDX-License-Identifier: Apache-2.0
//
// Supplier surveys (migrations 101 to 103), the routes under /v2.
//
// An organisation puts a published template to a supplier; the supplier answers, submits; the organisation accepts the round or
// returns it with a reason, which opens the next round with the previous answers copied in. Every question is answered once
// per subject (the supplier itself, or its packaging, or its components).
//
// What a survey is not, and the code that holds it:
//   * not an input of an assessment: nothing here reads or writes a table that a rule reads, and the survey tables carry no
//     change-tracking trigger, so an answer never makes an assessment stale and never changes a result, a gap or the freeze;
//   * not a channel: the product sends nothing to a supplier. `requestText` is text to copy;
//   * not trusted text: an answer is external content. It is validated by kind (`survey-validation.mjs`), shown as text, and
//     neutralised in the CSV export. The audit events carry identifiers, the round, counts and the SHA-256 of the answers, never
//     a question, an answer, a reason or a note.
//
// Who sees what. A supplier account sees the requests of the supplier it is assigned to, by the identity read from the database
// on every request, in the states other than draft and cancelled; a request of another supplier and a request that does not
// exist answer with the same 404. The database repeats the rule in a restrictive row-level policy (migration 102), so a query
// that skips this file meets it too. Routes under /v2/my/ answer 404 to every role that is not a supplier account.
//
// Files: a question of kind `evidence` names a file uploaded through the evidence route, which scans it and puts it to review.
// The answer is only a reference; accepting a survey does not mark the file as reviewed.

import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { isCursorTime } from './cursor-time.mjs';
import { PAGE_QUERY_SCHEMA, decodeCursor, defineRouteContract, encodeCursor, pageSchema, parsePageQuery } from './api-version.mjs';
import { surveyRequestText } from './survey-messages.mjs';
import {
  OPEN_REQUEST_STATUSES, REQUEST_STATUSES, SURVEY_KINDS, SURVEY_LANGUAGES, SURVEY_LIMITS, SURVEY_SCOPES, TEMPLATE_STATUSES,
  answersSha256, calendarDate, exportCsv, exportHashProblems, isOverdue, missingRequiredAnswers, parseAnswersBody, parseTemplateBody,
  pickText, requestLanguage, requestCells, surveyError,
} from './survey-validation.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const todayUtc = (now = new Date()) => now.toISOString().slice(0, 10);
const iso = (value) => (value === null || value === undefined ? null : new Date(value).toISOString());
const notFound = () => surveyError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
const isBlank = (value) => value === undefined || value === null;

// A refusal raised by a trigger of the survey tables (no constraint name) means the state moved under the request; a CHECK or a
// unique constraint carries its name and is handled where it can happen.
function translateDatabaseError(error) {
  if (error && error.status === undefined && error.code === '23514' && !error.constraint) {
    return Object.assign(surveyError('SURVEY_STATE_CONFLICT', 'The survey changed while the request was being made.', 409), { cause: error });
  }
  return error;
}

async function inTransaction(pool, identity, operation) {
  try {
    return await withTenantTransaction(pool, identity, operation);
  } catch (error) {
    throw translateDatabaseError(error);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------------------------------

const asObject = (value) => (typeof value === 'string' ? JSON.parse(value) : value ?? {});

function questionView(row, language) {
  const label = asObject(row.label);
  const help = asObject(row.help);
  return {
    code: row.code,
    position: row.position,
    kind: row.kind,
    required: row.required,
    label: pickText(label, language),
    labelByLanguage: label,
    help: pickText(help, language),
    helpByLanguage: help,
    options: asObject(row.options).map((option) => ({ code: option.code, label: pickText(option.label, language), labelByLanguage: option.label })),
    constraints: asObject(row.constraints),
    evidenceType: row.evidence_type ?? null,
  };
}

function templateSummaryView(row, language) {
  const title = asObject(row.title);
  const intro = asObject(row.intro);
  return {
    id: row.id,
    code: row.code,
    version: row.version,
    status: row.status,
    title: pickText(title, language),
    titleByLanguage: title,
    intro: pickText(intro, language),
    introByLanguage: intro,
    questionCount: row.question_count,
    createdAt: iso(row.created_at),
    publishedAt: iso(row.published_at),
    retiredAt: iso(row.retired_at),
  };
}

const templateDetailView = (row, questions, language) => ({ ...templateSummaryView({ ...row, question_count: questions.length }, language), questions: questions.map((question) => questionView(question, language)) });

function requestSummaryView(row, language, now = new Date()) {
  const dueOn = row.due_on ?? null;
  return {
    id: row.id,
    templateId: row.template_id,
    templateCode: row.template_code,
    templateVersion: row.template_version,
    templateTitle: pickText(asObject(row.template_title), language),
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    scopeKind: row.scope_kind,
    status: row.status,
    round: row.round,
    dueOn,
    overdue: isOverdue({ status: row.status, dueOn }, now),
    subjectCount: row.subject_count,
    createdAt: iso(row.created_at),
    sentAt: iso(row.sent_at),
    closedAt: iso(row.closed_at),
  };
}

const REQUEST_SELECT = `
  SELECT r.id, r.template_id, t.code AS template_code, t.version AS template_version, t.title AS template_title, r.supplier_id,
         s.name AS supplier_name, r.scope_kind, r.status, r.round, to_char(r.due_on, 'YYYY-MM-DD') AS due_on, r.note_to_supplier,
         r.created_at, r.sent_at, r.closed_at,
         to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_cursor,
         (SELECT count(*)::integer FROM survey_request_subjects x WHERE x.tenant_id = r.tenant_id AND x.request_id = r.id) AS subject_count
    FROM survey_requests r
    JOIN survey_templates t ON t.tenant_id = r.tenant_id AND t.id = r.template_id
    JOIN suppliers s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id`;

// ---------------------------------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------------------------------

async function loadQuestions(client, tenantId, templateId) {
  return (await client.query('SELECT * FROM survey_questions WHERE tenant_id = $1 AND template_id = $2 ORDER BY position', [tenantId, templateId])).rows;
}

const questionForValidation = (row) => ({ code: row.code, kind: row.kind, required: row.required, options: asObject(row.options), constraints: asObject(row.constraints), evidenceType: row.evidence_type ?? null });

async function loadSubjectIds(client, tenantId, requestId) {
  return (await client.query('SELECT subject_id FROM survey_request_subjects WHERE tenant_id = $1 AND request_id = $2 ORDER BY subject_id', [tenantId, requestId])).rows.map((row) => row.subject_id);
}

async function loadTemplate(client, tenantId, id, { lock = false } = {}) {
  if (!UUID_PATTERN.test(id)) throw notFound();
  const row = (await client.query(`SELECT * FROM survey_templates WHERE tenant_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`, [tenantId, id])).rows[0];
  if (!row) throw notFound();
  return row;
}

// A request the caller may see. For a supplier account: its own supplier, and not draft or cancelled. The database applies the
// same rule again; this keeps the answer a plain 404 instead of an empty result.
function visibilityFilter(identity, parameters) {
  if (identity.role !== 'supplier_user') return '';
  if (!identity.supplierId) return ' AND FALSE';
  parameters.push(identity.supplierId);
  return ` AND r.supplier_id = $${parameters.length} AND r.status NOT IN ('draft', 'cancelled')`;
}

async function loadRequest(client, identity, id, { lock = false } = {}) {
  if (!UUID_PATTERN.test(id)) throw notFound();
  const parameters = [identity.tenantId, id];
  const filter = visibilityFilter(identity, parameters);
  // FOR UPDATE cannot be taken on the joined select; the row is locked first and read with its joins after.
  if (lock) {
    const locked = await client.query(`SELECT r.id FROM survey_requests r WHERE r.tenant_id = $1 AND r.id = $2${filter} FOR UPDATE`, parameters);
    if (!locked.rowCount) throw notFound();
  }
  const row = (await client.query(`${REQUEST_SELECT} WHERE r.tenant_id = $1 AND r.id = $2${filter.replaceAll('r.supplier_id', 'r.supplier_id')}`, parameters)).rows[0];
  if (!row) throw notFound();
  return row;
}

async function loadRounds(client, tenantId, requestId, currentRound) {
  const rounds = (await client.query(
    `SELECT round, submitted_at, answers_sha256, decision, decided_at, return_reason
       FROM survey_rounds WHERE tenant_id = $1 AND request_id = $2 ORDER BY round`, [tenantId, requestId])).rows;
  const answers = (await client.query(
    `SELECT round, question_code, subject_id, value, evidence_id, answered_at
       FROM survey_answers WHERE tenant_id = $1 AND request_id = $2 ORDER BY round, question_code, subject_id`, [tenantId, requestId])).rows;
  const numbers = new Set([...rounds.map((row) => row.round), ...answers.map((row) => row.round), currentRound]);
  return [...numbers].sort((a, b) => a - b).map((number) => {
    const decided = rounds.find((row) => row.round === number) ?? null;
    const own = answers.filter((row) => row.round === number).map((row) => ({
      questionCode: row.question_code, subjectId: row.subject_id, value: row.value, evidenceId: row.evidence_id ?? null, answeredAt: iso(row.answered_at),
    }));
    return {
      round: number,
      submittedAt: iso(decided?.submitted_at),
      answersSha256: decided?.answers_sha256 ?? null,
      answersHashMatches: decided ? answersSha256(own) === decided.answers_sha256 : null,
      decision: decided?.decision ?? null,
      decidedAt: iso(decided?.decided_at),
      returnReason: decided?.return_reason ?? null,
      answers: own,
    };
  });
}

async function loadSubjects(client, tenantId, requestId, scopeKind) {
  if (scopeKind === 'supplier') return [];
  const table = scopeKind === 'packaging' ? 'packaging' : 'components';
  return (await client.query(
    `SELECT s.subject_id AS id, coalesce(x.name, s.subject_id) AS name
       FROM survey_request_subjects s LEFT JOIN ${table} x ON x.tenant_id = s.tenant_id AND x.id = s.subject_id
      WHERE s.tenant_id = $1 AND s.request_id = $2 ORDER BY s.subject_id`, [tenantId, requestId])).rows;
}

async function requestDetail(client, identity, id, language, { now = new Date() } = {}) {
  const row = await loadRequest(client, identity, id);
  const questions = await loadQuestions(client, identity.tenantId, row.template_id);
  const subjects = await loadSubjects(client, identity.tenantId, row.id, row.scope_kind);
  const rounds = await loadRounds(client, identity.tenantId, row.id, row.round);
  const open = ['sent', 'in_progress'].includes(row.status);
  const currentAnswers = rounds.find((round) => round.round === row.round)?.answers ?? [];
  const missing = open ? missingRequiredAnswers(questions.map(questionForValidation), row.scope_kind, subjects.map((subject) => subject.id), currentAnswers) : [];
  const templateTitle = asObject(row.template_title);
  return {
    ...requestSummaryView(row, language, now),
    noteToSupplier: row.note_to_supplier,
    requestText: Object.fromEntries(SURVEY_LANGUAGES.map((lang) => [lang, surveyRequestText(lang, { supplierName: row.supplier_name, templateTitle: pickText(templateTitle, lang), dueOn: row.due_on, note: row.note_to_supplier })])),
    subjects,
    questions: questions.map((question) => questionView(question, language)),
    rounds,
    missingRequired: missing,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------------------------------

function pagePosition(position, keys) {
  if (position === null) return null;
  for (const key of keys) if (typeof position[key] !== 'string') throw surveyError('CURSOR_INVALID', 'The cursor is not valid.', 400);
  if (!isCursorTime(position.at) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(position.id)) throw surveyError('CURSOR_INVALID', 'The cursor is not valid.', 400);
  return position;
}

const enumFilter = (value, allowed, name) => {
  if (isBlank(value)) return null;
  if (typeof value !== 'string' || !allowed.includes(value)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${name}" is not one of ${allowed.join(', ')}.`, 400);
  return value;
};

// ---------------------------------------------------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------------------------------------------------

async function insertQuestions(client, tenantId, templateId, questions) {
  for (const question of questions) {
    await client.query(
      `INSERT INTO survey_questions (tenant_id, template_id, code, position, kind, required, label, help, options, constraints, evidence_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11)`,
      [tenantId, templateId, question.code, question.position, question.kind, question.required, JSON.stringify(question.label), JSON.stringify(question.help),
        JSON.stringify(question.options), JSON.stringify(question.constraints), question.evidenceType]);
  }
}

const uniqueViolation = (error, constraint) => error?.code === '23505' && (constraint === undefined || error.constraint === constraint);

export async function listTemplates(pool, identity, query, language) {
  const { limit, position } = parsePageQuery(query);
  const after = pagePosition(position, ['at', 'id']);
  const status = enumFilter(query?.status, TEMPLATE_STATUSES, 'status');
  const code = isBlank(query?.code) ? null : String(query.code);
  return inTransaction(pool, identity, async (client) => {
    const parameters = [identity.tenantId];
    let where = 't.tenant_id = $1';
    if (status) { parameters.push(status); where += ` AND t.status = $${parameters.length}`; }
    if (code) { parameters.push(code); where += ` AND t.code = $${parameters.length}`; }
    if (after) { parameters.push(after.at, after.id); where += ` AND (t.created_at, t.id) < ($${parameters.length - 1}::timestamptz, $${parameters.length}::uuid)`; }
    parameters.push(limit + 1);
    const rows = (await client.query(
      `SELECT t.*, to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_cursor,
              (SELECT count(*)::integer FROM survey_questions q WHERE q.tenant_id = t.tenant_id AND q.template_id = t.id) AS question_count
         FROM survey_templates t WHERE ${where} ORDER BY t.created_at DESC, t.id DESC LIMIT $${parameters.length}`, parameters)).rows;
    const page = rows.slice(0, limit);
    return {
      items: page.map((row) => templateSummaryView(row, language)),
      limit,
      nextCursor: rows.length > limit ? encodeCursor({ at: page.at(-1).created_cursor, id: page.at(-1).id }) : null,
    };
  });
}

export async function getTemplate(pool, identity, id, language) {
  return inTransaction(pool, identity, async (client) => {
    const row = await loadTemplate(client, identity.tenantId, id);
    return templateDetailView(row, await loadQuestions(client, identity.tenantId, row.id), language);
  });
}

export async function createTemplate(pool, identity, body, language) {
  const parsed = parseTemplateBody(body, { withCode: true });
  try {
    return await inTransaction(pool, identity, async (client) => {
      const id = crypto.randomUUID();
      await client.query(
        `INSERT INTO survey_templates (tenant_id, id, code, version, status, title, intro, created_by) VALUES ($1, $2, $3, 1, 'draft', $4::jsonb, $5::jsonb, $6)`,
        [identity.tenantId, id, parsed.code, JSON.stringify(parsed.title), JSON.stringify(parsed.intro), identity.actorId]);
      await insertQuestions(client, identity.tenantId, id, parsed.questions);
      await appendAudit(client, {
        tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_template.created', entityType: 'survey_template', entityId: id,
        payload: { code: parsed.code, version: 1, questionCount: parsed.questions.length },
      });
      const row = await loadTemplate(client, identity.tenantId, id);
      return templateDetailView(row, await loadQuestions(client, identity.tenantId, id), language);
    });
  } catch (error) {
    if (uniqueViolation(error, 'survey_templates_code_version')) throw surveyError('SURVEY_TEMPLATE_CODE_EXISTS', 'A survey template with this code exists.', 409);
    throw error;
  }
}

export async function replaceDraftTemplate(pool, identity, id, body, language) {
  const parsed = parseTemplateBody(body, { withCode: false });
  return inTransaction(pool, identity, async (client) => {
    const row = await loadTemplate(client, identity.tenantId, id, { lock: true });
    if (row.status !== 'draft') throw surveyError('SURVEY_TEMPLATE_NOT_DRAFT', 'Only a draft template can be changed.', 409);
    await client.query('UPDATE survey_templates SET title = $3::jsonb, intro = $4::jsonb WHERE tenant_id = $1 AND id = $2',
      [identity.tenantId, id, JSON.stringify(parsed.title), JSON.stringify(parsed.intro)]);
    await client.query('DELETE FROM survey_questions WHERE tenant_id = $1 AND template_id = $2', [identity.tenantId, id]);
    await insertQuestions(client, identity.tenantId, id, parsed.questions);
    const fresh = await loadTemplate(client, identity.tenantId, id);
    return templateDetailView(fresh, await loadQuestions(client, identity.tenantId, id), language);
  });
}

export async function publishTemplate(pool, identity, id, language) {
  return inTransaction(pool, identity, async (client) => {
    const row = await loadTemplate(client, identity.tenantId, id, { lock: true });
    if (row.status !== 'draft') throw surveyError('SURVEY_TEMPLATE_NOT_DRAFT', 'Only a draft template can be published.', 409);
    const questions = await loadQuestions(client, identity.tenantId, id);
    if (questions.length === 0) throw surveyError('SURVEY_TEMPLATE_EMPTY', 'A template with no question cannot be published.', 422);
    await client.query("UPDATE survey_templates SET status = 'published' WHERE tenant_id = $1 AND id = $2", [identity.tenantId, id]);
    await appendAudit(client, {
      tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_template.published', entityType: 'survey_template', entityId: id,
      payload: { code: row.code, version: row.version, questionCount: questions.length },
    });
    return templateDetailView(await loadTemplate(client, identity.tenantId, id), questions, language);
  });
}

export async function retireTemplate(pool, identity, id, language) {
  return inTransaction(pool, identity, async (client) => {
    const row = await loadTemplate(client, identity.tenantId, id, { lock: true });
    if (row.status !== 'published') throw surveyError('SURVEY_TEMPLATE_NOT_PUBLISHED', 'Only a published template can be retired.', 409);
    await client.query("UPDATE survey_templates SET status = 'retired' WHERE tenant_id = $1 AND id = $2", [identity.tenantId, id]);
    await appendAudit(client, {
      tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_template.retired', entityType: 'survey_template', entityId: id,
      payload: { code: row.code, version: row.version },
    });
    return templateDetailView(await loadTemplate(client, identity.tenantId, id), await loadQuestions(client, identity.tenantId, id), language);
  });
}

// A new draft that is a copy of the newest version of the same code, one version higher.
export async function newTemplateVersion(pool, identity, id, language) {
  try {
    return await inTransaction(pool, identity, async (client) => {
      const source = await loadTemplate(client, identity.tenantId, id);
      const versions = (await client.query('SELECT id, version, status FROM survey_templates WHERE tenant_id = $1 AND code = $2 ORDER BY version DESC FOR UPDATE', [identity.tenantId, source.code])).rows;
      if (versions.some((version) => version.status === 'draft')) throw surveyError('SURVEY_TEMPLATE_DRAFT_EXISTS', 'This template code already has a draft.', 409);
      const latest = versions[0];
      const latestRow = await loadTemplate(client, identity.tenantId, latest.id);
      const questions = await loadQuestions(client, identity.tenantId, latest.id);
      const newId = crypto.randomUUID();
      await client.query(
        `INSERT INTO survey_templates (tenant_id, id, code, version, status, title, intro, created_by) VALUES ($1, $2, $3, $4, 'draft', $5::jsonb, $6::jsonb, $7)`,
        [identity.tenantId, newId, latestRow.code, latest.version + 1, JSON.stringify(asObject(latestRow.title)), JSON.stringify(asObject(latestRow.intro)), identity.actorId]);
      await insertQuestions(client, identity.tenantId, newId, questions.map((question) => ({
        code: question.code, position: question.position, kind: question.kind, required: question.required, label: asObject(question.label), help: asObject(question.help),
        options: asObject(question.options), constraints: asObject(question.constraints), evidenceType: question.evidence_type ?? null,
      })));
      await appendAudit(client, {
        tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_template.created', entityType: 'survey_template', entityId: newId,
        payload: { code: latestRow.code, version: latest.version + 1, questionCount: questions.length, fromVersion: latest.version },
      });
      return templateDetailView(await loadTemplate(client, identity.tenantId, newId), await loadQuestions(client, identity.tenantId, newId), language);
    });
  } catch (error) {
    if (uniqueViolation(error)) throw surveyError('SURVEY_TEMPLATE_DRAFT_EXISTS', 'This template code already has a draft.', 409);
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------------------------------

function parseCreateBody(body, now) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw surveyError('REQUEST_BODY_INVALID', 'The request body is not a JSON object.', 400);
  for (const key of Object.keys(body)) {
    if (!['templateId', 'scopeKind', 'dueOn', 'noteToSupplier', 'items'].includes(key)) throw surveyError('SURVEY_FIELD_UNKNOWN', `Field "${key}" is not accepted by this endpoint.`);
  }
  if (typeof body.templateId !== 'string' || !UUID_PATTERN.test(body.templateId)) throw surveyError('SURVEY_FIELD_INVALID', 'Field "templateId" is not an identifier.');
  if (!SURVEY_SCOPES.includes(body.scopeKind)) throw surveyError('SURVEY_FIELD_INVALID', `Field "scopeKind" is not one of ${SURVEY_SCOPES.join(', ')}.`);
  let dueOn = null;
  if (!isBlank(body.dueOn)) {
    dueOn = calendarDate(body.dueOn);
    if (dueOn === null) throw surveyError('SURVEY_FIELD_INVALID', 'Field "dueOn" is not a calendar date written YYYY-MM-DD.');
    if (dueOn < todayUtc(now)) throw surveyError('SURVEY_DUE_DATE_PAST', 'Field "dueOn" is a date before today.');
  }
  let note = '';
  if (!isBlank(body.noteToSupplier)) {
    if (typeof body.noteToSupplier !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(body.noteToSupplier) || body.noteToSupplier.length > SURVEY_LIMITS.noteChars) {
      throw surveyError('SURVEY_FIELD_INVALID', `Field "noteToSupplier" is not a text of at most ${SURVEY_LIMITS.noteChars} characters without control characters.`);
    }
    note = body.noteToSupplier;
  }
  if (!Array.isArray(body.items) || body.items.length === 0) throw surveyError('SURVEY_FIELD_REQUIRED', 'Field "items" is missing or empty: it lists the suppliers.');
  if (body.items.length > SURVEY_LIMITS.suppliersPerCreate) throw surveyError('SURVEY_LIMIT_EXCEEDED', `Field "items" names more than ${SURVEY_LIMITS.suppliersPerCreate} suppliers.`);
  const seen = new Set();
  const items = body.items.map((item, index) => {
    const at = `items[${index}]`;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}" is not an object.`);
    for (const key of Object.keys(item)) if (!['supplierId', 'subjectIds'].includes(key)) throw surveyError('SURVEY_FIELD_UNKNOWN', `Field "${at}.${key}" is not accepted by this endpoint.`);
    if (typeof item.supplierId !== 'string' || item.supplierId.length < 1 || item.supplierId.length > 128) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.supplierId" is not a supplier identifier.`);
    if (seen.has(item.supplierId)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.supplierId" names a supplier twice.`);
    seen.add(item.supplierId);
    let subjectIds = null;
    if (!isBlank(item.subjectIds)) {
      if (body.scopeKind === 'supplier') throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.subjectIds" is not accepted: a survey about the supplier has no subjects.`);
      if (!Array.isArray(item.subjectIds) || item.subjectIds.some((subject) => typeof subject !== 'string' || subject.length < 1 || subject.length > 128) || new Set(item.subjectIds).size !== item.subjectIds.length) {
        throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.subjectIds" is not a list of different identifiers.`);
      }
      if (item.subjectIds.length > SURVEY_LIMITS.subjectsPerRequest) throw surveyError('SURVEY_LIMIT_EXCEEDED', `Field "${at}.subjectIds" has more than ${SURVEY_LIMITS.subjectsPerRequest} subjects.`);
      subjectIds = item.subjectIds;
    }
    return { supplierId: item.supplierId, subjectIds, at };
  });
  return { templateId: body.templateId.toLowerCase(), scopeKind: body.scopeKind, dueOn, note, items };
}

// Creates one request per supplier, all or none. The subjects of a supplier are the ones named, or, when none are named, all of
// its packaging (or components). A subject that does not belong to the supplier refuses the whole call.
export async function createRequests(pool, identity, body, language, { now = new Date() } = {}) {
  const parsed = parseCreateBody(body, now);
  return inTransaction(pool, identity, async (client) => {
    const template = (await client.query('SELECT * FROM survey_templates WHERE tenant_id = $1 AND id = $2', [identity.tenantId, parsed.templateId])).rows[0];
    if (!template || template.status !== 'published') throw surveyError('SURVEY_TEMPLATE_NOT_PUBLISHED', 'The template is not published.', 422);
    const questionCount = (await loadQuestions(client, identity.tenantId, template.id)).length;
    const supplierIds = parsed.items.map((item) => item.supplierId);
    const known = new Set((await client.query('SELECT id FROM suppliers WHERE tenant_id = $1 AND id = ANY($2::text[])', [identity.tenantId, supplierIds])).rows.map((row) => row.id));
    for (const item of parsed.items) if (!known.has(item.supplierId)) throw surveyError('SURVEY_SUPPLIER_NOT_FOUND', `Field "${item.at}.supplierId" names a supplier that does not exist.`);
    const open = (await client.query(
      'SELECT supplier_id, count(*)::integer AS open FROM survey_requests WHERE tenant_id = $1 AND supplier_id = ANY($2::text[]) AND status = ANY($3::text[]) GROUP BY supplier_id',
      [identity.tenantId, supplierIds, OPEN_REQUEST_STATUSES])).rows;
    if (open.some((row) => row.open + 1 > SURVEY_LIMITS.openRequestsPerSupplier)) throw surveyError('SURVEY_TOO_MANY_OPEN_REQUESTS', 'The supplier already has 100 open survey requests.', 409);

    const table = parsed.scopeKind === 'packaging' ? 'packaging' : 'components';
    const plan = [];
    for (const item of parsed.items) {
      let subjects = [];
      if (parsed.scopeKind !== 'supplier') {
        const owned = (await client.query(`SELECT id FROM ${table} WHERE tenant_id = $1 AND supplier_id = $2 ORDER BY id LIMIT ${SURVEY_LIMITS.subjectsPerRequest + 1}`, [identity.tenantId, item.supplierId])).rows.map((row) => row.id);
        if (item.subjectIds === null) {
          if (owned.length > SURVEY_LIMITS.subjectsPerRequest) throw surveyError('SURVEY_LIMIT_EXCEEDED', `Field "${item.at}.subjectIds" must be given: the supplier has more than ${SURVEY_LIMITS.subjectsPerRequest} subjects.`);
          subjects = owned;
        } else {
          const ownedAll = new Set((await client.query(`SELECT id FROM ${table} WHERE tenant_id = $1 AND supplier_id = $2 AND id = ANY($3::text[])`, [identity.tenantId, item.supplierId, item.subjectIds])).rows.map((row) => row.id));
          if (item.subjectIds.some((subject) => !ownedAll.has(subject))) throw surveyError('SURVEY_SUBJECT_NOT_OF_SUPPLIER', `Field "${item.at}.subjectIds" names packaging or a component that does not belong to the supplier.`);
          subjects = item.subjectIds;
        }
        if (subjects.length === 0) throw surveyError('SURVEY_NO_SUBJECTS', `Field "${item.at}.subjectIds" leaves the request without subjects.`);
      }
      if (questionCount * Math.max(subjects.length, 1) > SURVEY_LIMITS.cellsPerRequest) {
        throw surveyError('SURVEY_LIMIT_EXCEEDED', `Field "${item.at}.subjectIds" makes more than ${SURVEY_LIMITS.cellsPerRequest} answers (questions times subjects).`);
      }
      plan.push({ supplierId: item.supplierId, subjects, id: crypto.randomUUID() });
    }

    for (const entry of plan) {
      await client.query(
        `INSERT INTO survey_requests (tenant_id, id, template_id, supplier_id, scope_kind, status, round, due_on, note_to_supplier, created_by)
         VALUES ($1, $2, $3, $4, $5, 'draft', 1, $6::date, $7, $8)`,
        [identity.tenantId, entry.id, template.id, entry.supplierId, parsed.scopeKind, parsed.dueOn, parsed.note, identity.actorId]);
      for (const subject of entry.subjects) {
        await client.query('INSERT INTO survey_request_subjects (tenant_id, request_id, subject_id) VALUES ($1, $2, $3)', [identity.tenantId, entry.id, subject]);
      }
      await appendAudit(client, {
        tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_request.created', entityType: 'survey_request', entityId: entry.id,
        payload: { templateId: template.id, templateVersion: template.version, supplierId: entry.supplierId, scopeKind: parsed.scopeKind, subjectCount: entry.subjects.length, questionCount },
      });
    }
    const rows = (await client.query(`${REQUEST_SELECT} WHERE r.tenant_id = $1 AND r.id = ANY($2::uuid[]) ORDER BY s.name, r.id`, [identity.tenantId, plan.map((entry) => entry.id)])).rows;
    return { items: rows.map((row) => requestSummaryView(row, language, now)) };
  });
}

export async function listRequests(pool, identity, query, language, { own = false, now = new Date() } = {}) {
  const { limit, position } = parsePageQuery(query);
  const after = pagePosition(position, ['at', 'id']);
  const status = enumFilter(query?.status, REQUEST_STATUSES, 'status');
  const supplierId = isBlank(query?.supplierId) ? null : String(query.supplierId);
  const templateId = isBlank(query?.templateId) ? null : (UUID_PATTERN.test(String(query.templateId)) ? String(query.templateId).toLowerCase() : null);
  if (!isBlank(query?.templateId) && templateId === null) throw surveyError('SURVEY_FIELD_INVALID', 'Field "templateId" is not an identifier.', 400);
  const overdue = isBlank(query?.overdue) ? false : query.overdue === 'true' ? true : (() => { throw surveyError('SURVEY_FIELD_INVALID', 'Field "overdue" is not true or false.', 400); })();
  if (own && identity.role !== 'supplier_user') throw notFound();
  return inTransaction(pool, identity, async (client) => {
    const parameters = [identity.tenantId];
    let where = 'r.tenant_id = $1';
    where += visibilityFilter(identity, parameters);
    if (status) { parameters.push(status); where += ` AND r.status = $${parameters.length}`; }
    if (supplierId && identity.role !== 'supplier_user') { parameters.push(supplierId); where += ` AND r.supplier_id = $${parameters.length}`; }
    if (templateId) { parameters.push(templateId); where += ` AND r.template_id = $${parameters.length}::uuid`; }
    if (overdue) { parameters.push(todayUtc(now)); where += ` AND r.due_on < $${parameters.length}::date AND r.status IN ('sent', 'in_progress')`; }
    if (after) { parameters.push(after.at, after.id); where += ` AND (r.created_at, r.id) < ($${parameters.length - 1}::timestamptz, $${parameters.length}::uuid)`; }
    parameters.push(limit + 1);
    const rows = (await client.query(`${REQUEST_SELECT} WHERE ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT $${parameters.length}`, parameters)).rows;
    const page = rows.slice(0, limit);
    return {
      items: page.map((row) => requestSummaryView(row, language, now)),
      limit,
      nextCursor: rows.length > limit ? encodeCursor({ at: page.at(-1).created_cursor, id: page.at(-1).id }) : null,
    };
  });
}

export async function getRequest(pool, identity, id, language, { own = false, now = new Date() } = {}) {
  if (own && identity.role !== 'supplier_user') throw notFound();
  return inTransaction(pool, identity, (client) => requestDetail(client, identity, id, language, { now }));
}

// The one place a request changes state: the transition function of migration 103. No row back is a 404 when the request is not
// visible and a 409 when the matrix does not allow the step.
async function transition(client, identity, id, to, { reason = null, sha = null } = {}) {
  const result = await client.query('SELECT * FROM transition_openppwr_survey_request($1::uuid, $2, $3, $4)', [id, to, reason, sha]);
  if (result.rowCount === 0) {
    const exists = await client.query('SELECT 1 FROM survey_requests r WHERE r.tenant_id = $1 AND r.id = $2', [identity.tenantId, id]);
    throw exists.rowCount ? surveyError('SURVEY_TRANSITION_NOT_ALLOWED', 'The survey request is not in a state from which this step can be made.', 409) : notFound();
  }
  return result.rows[0];
}

const actionView = (row) => ({ id: row.out_request_id, status: row.out_new_status, round: row.out_new_round });

export async function sendRequest(pool, identity, id) {
  return inTransaction(pool, identity, async (client) => {
    const request = await loadRequest(client, identity, id, { lock: true });
    if (request.status === 'draft' && request.scope_kind !== 'supplier' && request.subject_count === 0) throw surveyError('SURVEY_NO_SUBJECTS', 'Field "subjectIds" leaves the request without subjects.');
    const moved = await transition(client, identity, id, 'sent');
    await appendAudit(client, {
      tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_request.sent', entityType: 'survey_request', entityId: id,
      payload: { templateId: request.template_id, supplierId: request.supplier_id, scopeKind: request.scope_kind, subjectCount: request.subject_count },
    });
    return actionView(moved);
  });
}

export async function cancelRequest(pool, identity, id) {
  return inTransaction(pool, identity, async (client) => {
    const request = await loadRequest(client, identity, id, { lock: true });
    const moved = await transition(client, identity, id, 'cancelled');
    await appendAudit(client, {
      tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_request.cancelled', entityType: 'survey_request', entityId: id,
      payload: { templateId: request.template_id, supplierId: request.supplier_id, round: request.round, fromStatus: request.status },
    });
    return actionView(moved);
  });
}

async function roundSummary(client, tenantId, id, round) {
  const row = (await client.query('SELECT answers_sha256 FROM survey_rounds WHERE tenant_id = $1 AND request_id = $2 AND round = $3', [tenantId, id, round])).rows[0];
  const count = (await client.query('SELECT count(*)::integer AS n FROM survey_answers WHERE tenant_id = $1 AND request_id = $2 AND round = $3', [tenantId, id, round])).rows[0].n;
  return { answersSha256: row?.answers_sha256 ?? null, answerCount: count };
}

export async function acceptRequest(pool, identity, id) {
  return inTransaction(pool, identity, async (client) => {
    const request = await loadRequest(client, identity, id, { lock: true });
    const moved = await transition(client, identity, id, 'accepted');
    const summary = await roundSummary(client, identity.tenantId, id, request.round);
    await appendAudit(client, {
      tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_request.accepted', entityType: 'survey_request', entityId: id,
      payload: { templateId: request.template_id, supplierId: request.supplier_id, round: request.round, answerCount: summary.answerCount, answersSha256: summary.answersSha256 },
    });
    return actionView(moved);
  });
}

export async function returnRequest(pool, identity, id, body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw surveyError('REQUEST_BODY_INVALID', 'The request body is not a JSON object.', 400);
  for (const key of Object.keys(body)) if (key !== 'reason') throw surveyError('SURVEY_FIELD_UNKNOWN', `Field "${key}" is not accepted by this endpoint.`);
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 1 || reason.length > SURVEY_LIMITS.reasonChars || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(reason)) {
    throw surveyError('SURVEY_RETURN_REASON_REQUIRED', 'A return needs a reason of 1 to 1000 characters.');
  }
  return inTransaction(pool, identity, async (client) => {
    const request = await loadRequest(client, identity, id, { lock: true });
    const summary = await roundSummary(client, identity.tenantId, id, request.round);
    const moved = await transition(client, identity, id, 'returned', { reason });
    await appendAudit(client, {
      tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_request.returned', entityType: 'survey_request', entityId: id,
      payload: { templateId: request.template_id, supplierId: request.supplier_id, round: request.round, answerCount: summary.answerCount, answersSha256: summary.answersSha256 },
    });
    return actionView(moved);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The supplier's side: answers and submission
// ---------------------------------------------------------------------------------------------------------------------

// Every file named by an answer is a stored file of the supplier of the request, of the type the question expects, that has
// not failed the scan. A file of another supplier and a file that does not exist are refused alike.
async function assertEvidenceUsable(client, tenantId, supplierId, parsedAnswers, questions) {
  const wanted = parsedAnswers.filter((answer) => answer.evidenceId !== null);
  if (wanted.length === 0) return;
  const files = new Map((await client.query(
    'SELECT id, supplier_id, evidence_type, scan_status FROM evidence_files WHERE tenant_id = $1 AND id = ANY($2::uuid[])',
    [tenantId, [...new Set(wanted.map((answer) => answer.evidenceId))]])).rows.map((row) => [row.id, row]));
  const byCode = new Map(questions.map((question) => [question.code, question]));
  for (const answer of wanted) {
    const file = files.get(answer.evidenceId);
    const expected = byCode.get(answer.questionCode)?.evidence_type ?? null;
    if (!file || file.supplier_id !== supplierId || (expected !== null && file.evidence_type !== expected) || !['pending', 'clean'].includes(file.scan_status)) {
      throw surveyError('SURVEY_EVIDENCE_NOT_USABLE', `Field "answers[${answer.index}].value" names a file that cannot be used.`);
    }
  }
}

export async function saveAnswers(pool, identity, id, body) {
  if (identity.role !== 'supplier_user') throw notFound();
  return inTransaction(pool, identity, async (client) => {
    const request = await loadRequest(client, identity, id, { lock: true });
    if (!['sent', 'in_progress'].includes(request.status)) throw surveyError('SURVEY_NOT_OPEN', 'The survey is not open for answers.', 409);
    const questionRows = await loadQuestions(client, identity.tenantId, request.template_id);
    const questions = questionRows.map(questionForValidation);
    const subjectIds = await loadSubjectIds(client, identity.tenantId, request.id);
    const parsed = parseAnswersBody(body, { scopeKind: request.scope_kind, questions, subjectIds });
    await assertEvidenceUsable(client, identity.tenantId, request.supplier_id, parsed, questionRows);
    if (request.status === 'sent') await transition(client, identity, id, 'in_progress');
    await client.query(
      `INSERT INTO survey_answers (tenant_id, request_id, round, question_code, subject_id, value, evidence_id, answered_by)
       SELECT $1, $2, $3, u.question_code, u.subject_id, u.value::jsonb, u.evidence_id::uuid, $4
         FROM unnest($5::text[], $6::text[], $7::text[], $8::text[]) AS u(question_code, subject_id, value, evidence_id)
       ON CONFLICT (tenant_id, request_id, round, question_code, subject_id)
       DO UPDATE SET value = EXCLUDED.value, evidence_id = EXCLUDED.evidence_id, answered_by = EXCLUDED.answered_by, answered_at = clock_timestamp()`,
      [identity.tenantId, id, request.round, identity.actorId, parsed.map((answer) => answer.questionCode), parsed.map((answer) => answer.subjectId),
        parsed.map((answer) => JSON.stringify(answer.value)), parsed.map((answer) => answer.evidenceId)]);
    const rows = (await client.query('SELECT question_code, subject_id FROM survey_answers WHERE tenant_id = $1 AND request_id = $2 AND round = $3', [identity.tenantId, id, request.round])).rows;
    const missing = missingRequiredAnswers(questions, request.scope_kind, subjectIds, rows.map((row) => ({ questionCode: row.question_code, subjectId: row.subject_id })));
    return { id, status: 'in_progress', round: request.round, saved: parsed.length, missingRequired: missing.length };
  });
}

export async function submitRequest(pool, identity, id) {
  if (identity.role !== 'supplier_user') throw notFound();
  return inTransaction(pool, identity, async (client) => {
    const request = await loadRequest(client, identity, id, { lock: true });
    if (!['sent', 'in_progress'].includes(request.status)) throw surveyError('SURVEY_NOT_OPEN', 'The survey is not open for answers.', 409);
    const questions = (await loadQuestions(client, identity.tenantId, request.template_id)).map(questionForValidation);
    const subjectIds = await loadSubjectIds(client, identity.tenantId, request.id);
    const rows = (await client.query(
      'SELECT question_code, subject_id, value, evidence_id FROM survey_answers WHERE tenant_id = $1 AND request_id = $2 AND round = $3', [identity.tenantId, id, request.round])).rows;
    const answers = rows.map((row) => ({ questionCode: row.question_code, subjectId: row.subject_id, value: row.value, evidenceId: row.evidence_id ?? null }));
    const missing = missingRequiredAnswers(questions, request.scope_kind, subjectIds, answers);
    if (missing.length > 0) {
      const named = missing.slice(0, 20).map((cell) => (cell.subjectId === '' ? cell.questionCode : `${cell.questionCode}@${cell.subjectId}`)).join(', ');
      throw Object.assign(surveyError('SURVEY_ANSWERS_INCOMPLETE', `Field "${named}${missing.length > 20 ? ', ...' : ''}" is required and has no answer.`), { missing });
    }
    const sha = answersSha256(answers);
    const moved = await transition(client, identity, id, 'submitted', { sha });
    await appendAudit(client, {
      tenantId: identity.tenantId, actorId: identity.actorId, action: 'survey_request.submitted', entityType: 'survey_request', entityId: id,
      payload: { templateId: request.template_id, supplierId: request.supplier_id, round: request.round, answerCount: answers.length, answersSha256: sha },
    });
    return actionView(moved);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------------------------------------------

export async function exportRequest(pool, identity, id, language, { now = new Date() } = {}) {
  return inTransaction(pool, identity, async (client) => {
    const row = await loadRequest(client, identity, id);
    const template = await loadTemplate(client, identity.tenantId, row.template_id);
    const questions = await loadQuestions(client, identity.tenantId, row.template_id);
    const subjects = await loadSubjects(client, identity.tenantId, row.id, row.scope_kind);
    const rounds = await loadRounds(client, identity.tenantId, row.id, row.round);
    const exported = {
      exportFormat: 'openppwr-survey-export-1',
      exportedAt: now.toISOString(),
      request: { ...requestSummaryView(row, language, now), noteToSupplier: row.note_to_supplier },
      template: templateDetailView(template, questions, language),
      subjects,
      rounds,
    };
    const problems = exportHashProblems(exported);
    if (problems.length > 0) throw surveyError('SURVEY_STATE_CONFLICT', 'The stored answers of a round do not match their recorded hash.', 409);
    return exported;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The contract of the routes
// ---------------------------------------------------------------------------------------------------------------------

const UUID = { type: 'string', format: 'uuid' };
const DATE_TIME = { type: 'string', format: 'date-time' };
const NULLABLE_DATE_TIME = { type: ['string', 'null'], format: 'date-time' };
const TRANSLATED = { type: 'object', properties: { en: { type: 'string' }, pl: { type: 'string' }, de: { type: 'string' } }, additionalProperties: false };
const CONSTRAINTS = {
  type: 'object',
  properties: { min: { type: 'number' }, max: { type: 'number' }, maxLength: { type: 'integer' }, unitLabel: { type: 'string' } },
  additionalProperties: false,
};
const idParams = { type: 'object', properties: { id: UUID }, required: ['id'], additionalProperties: false };
const props = (properties, optional = []) => ({ type: 'object', properties, required: Object.keys(properties).filter((key) => !optional.includes(key)), additionalProperties: false });

const OPTION_VIEW = props({ code: { type: 'string' }, label: { type: 'string' }, labelByLanguage: TRANSLATED });
const QUESTION_VIEW = props({
  code: { type: 'string' }, position: { type: 'integer', minimum: 1 }, kind: { type: 'string', enum: SURVEY_KINDS }, required: { type: 'boolean' },
  label: { type: 'string' }, labelByLanguage: TRANSLATED, help: { type: 'string' }, helpByLanguage: TRANSLATED,
  options: { type: 'array', items: OPTION_VIEW }, constraints: CONSTRAINTS, evidenceType: { type: ['string', 'null'] },
});
const TEMPLATE_SUMMARY = props({
  id: UUID, code: { type: 'string' }, version: { type: 'integer', minimum: 1 }, status: { type: 'string', enum: TEMPLATE_STATUSES },
  title: { type: 'string' }, titleByLanguage: TRANSLATED, intro: { type: 'string' }, introByLanguage: TRANSLATED, questionCount: { type: 'integer', minimum: 0 },
  createdAt: DATE_TIME, publishedAt: NULLABLE_DATE_TIME, retiredAt: NULLABLE_DATE_TIME,
});
const TEMPLATE_DETAIL = props({ ...TEMPLATE_SUMMARY.properties, questions: { type: 'array', items: QUESTION_VIEW } });
const REQUEST_SUMMARY = props({
  id: UUID, templateId: UUID, templateCode: { type: 'string' }, templateVersion: { type: 'integer', minimum: 1 }, templateTitle: { type: 'string' },
  supplierId: { type: 'string' }, supplierName: { type: 'string' }, scopeKind: { type: 'string', enum: SURVEY_SCOPES }, status: { type: 'string', enum: REQUEST_STATUSES },
  round: { type: 'integer', minimum: 1 }, dueOn: { type: ['string', 'null'], format: 'date' }, overdue: { type: 'boolean' }, subjectCount: { type: 'integer', minimum: 0 },
  createdAt: DATE_TIME, sentAt: NULLABLE_DATE_TIME, closedAt: NULLABLE_DATE_TIME,
});
const ANSWER_VIEW = props({
  questionCode: { type: 'string' }, subjectId: { type: 'string' },
  // A JSON value of the kind of the question: text, number, yes/no/unknown code, option code, list of codes, date, file id.
  value: { type: ['string', 'number', 'array'], items: { type: 'string' } },
  evidenceId: { type: ['string', 'null'], format: 'uuid' }, answeredAt: DATE_TIME,
});
const ROUND_VIEW = props({
  round: { type: 'integer', minimum: 1 }, submittedAt: NULLABLE_DATE_TIME, answersSha256: { type: ['string', 'null'], pattern: '^[0-9a-f]{64}$' },
  answersHashMatches: { type: ['boolean', 'null'] }, decision: { type: ['string', 'null'], enum: ['accepted', 'returned', null] }, decidedAt: NULLABLE_DATE_TIME,
  returnReason: { type: ['string', 'null'] }, answers: { type: 'array', items: ANSWER_VIEW },
});
const SUBJECT_VIEW = props({ id: { type: 'string' }, name: { type: 'string' } });
const REQUEST_DETAIL = props({
  ...REQUEST_SUMMARY.properties,
  noteToSupplier: { type: 'string' }, requestText: props({ en: { type: 'string' }, pl: { type: 'string' }, de: { type: 'string' } }),
  subjects: { type: 'array', items: SUBJECT_VIEW }, questions: { type: 'array', items: QUESTION_VIEW }, rounds: { type: 'array', items: ROUND_VIEW },
  missingRequired: { type: 'array', items: props({ questionCode: { type: 'string' }, subjectId: { type: 'string' } }) },
});
const EXPORT_VIEW = props({
  exportFormat: { type: 'string', const: 'openppwr-survey-export-1' }, exportedAt: DATE_TIME,
  request: props({ ...REQUEST_SUMMARY.properties, noteToSupplier: { type: 'string' } }), template: TEMPLATE_DETAIL, subjects: { type: 'array', items: SUBJECT_VIEW },
  rounds: { type: 'array', items: ROUND_VIEW },
});
const ACTION_VIEW = props({ id: UUID, status: { type: 'string', enum: REQUEST_STATUSES }, round: { type: 'integer', minimum: 1 } });
const SAVED_VIEW = props({ id: UUID, status: { type: 'string', enum: REQUEST_STATUSES }, round: { type: 'integer', minimum: 1 }, saved: { type: 'integer', minimum: 1 }, missingRequired: { type: 'integer', minimum: 0 } });

const QUESTION_INPUT = props({
  code: { type: 'string' }, kind: { type: 'string', enum: SURVEY_KINDS }, required: { type: 'boolean' }, label: TRANSLATED, help: TRANSLATED,
  options: { type: 'array', items: props({ code: { type: 'string' }, label: TRANSLATED }) }, constraints: CONSTRAINTS, evidenceType: { type: ['string', 'null'] },
}, ['required', 'help', 'options', 'constraints', 'evidenceType']);
const TEMPLATE_BODY = props({ title: TRANSLATED, intro: TRANSLATED, questions: { type: 'array', items: QUESTION_INPUT } }, ['intro', 'questions']);
const TEMPLATE_CREATE_BODY = props({ code: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,62}$' }, ...TEMPLATE_BODY.properties }, ['intro', 'questions']);
const REQUEST_CREATE_BODY = props({
  templateId: UUID, scopeKind: { type: 'string', enum: SURVEY_SCOPES }, dueOn: { type: ['string', 'null'], format: 'date' }, noteToSupplier: { type: ['string', 'null'] },
  items: { type: 'array', items: props({ supplierId: { type: 'string' }, subjectIds: { type: ['array', 'null'], items: { type: 'string' } } }, ['subjectIds']), minItems: 1, maxItems: SURVEY_LIMITS.suppliersPerCreate },
}, ['dueOn', 'noteToSupplier']);
const ANSWERS_BODY = props({
  answers: { type: 'array', minItems: 1, maxItems: SURVEY_LIMITS.cellsPerRequest, items: props({ questionCode: { type: 'string' }, subjectId: { type: ['string', 'null'] }, value: { type: ['string', 'number', 'array'], items: { type: 'string' } } }, ['subjectId']) },
});
const RETURN_BODY = props({ reason: { type: 'string', minLength: 1, maxLength: SURVEY_LIMITS.reasonChars } });

const pageQuery = (extra = {}) => ({ type: 'object', properties: { ...PAGE_QUERY_SCHEMA.properties, ...extra }, additionalProperties: false });
const REQUEST_FILTERS = {
  status: { type: 'string', enum: REQUEST_STATUSES }, supplierId: { type: 'string' }, templateId: UUID, overdue: { type: 'boolean' },
};

export const ROUTE_CONTRACT = defineRouteContract([
  { method: 'get', path: '/v2/survey-templates', summary: 'List survey templates, newest first', permission: 'read', limitClass: 'read',
    request: { query: pageQuery({ status: { type: 'string', enum: TEMPLATE_STATUSES }, code: { type: 'string' } }) }, response: { status: 200, schema: pageSchema(TEMPLATE_SUMMARY) }, errors: [400, 401, 403, 429] },
  { method: 'get', path: '/v2/survey-templates/:id', summary: 'Read one survey template with its questions', permission: 'read', limitClass: 'read',
    request: { params: idParams }, response: { status: 200, schema: TEMPLATE_DETAIL }, errors: [401, 403, 404, 429] },
  { method: 'post', path: '/v2/survey-templates', summary: 'Create a survey template as a draft', permission: 'survey:manage', limitClass: 'surveyManage', bodyLimit: '256kb',
    request: { body: TEMPLATE_CREATE_BODY }, response: { status: 201, schema: TEMPLATE_DETAIL }, errors: [400, 401, 403, 409, 413, 422, 429] },
  { method: 'put', path: '/v2/survey-templates/:id', summary: 'Replace the content of a draft survey template', permission: 'survey:manage', limitClass: 'surveyManage', bodyLimit: '256kb',
    request: { params: idParams, body: TEMPLATE_BODY }, response: { status: 200, schema: TEMPLATE_DETAIL }, errors: [400, 401, 403, 404, 409, 413, 422, 429] },
  { method: 'post', path: '/v2/survey-templates/:id/publish', summary: 'Publish a draft survey template', permission: 'survey:manage', limitClass: 'surveyManage',
    request: { params: idParams }, response: { status: 200, schema: TEMPLATE_DETAIL }, errors: [401, 403, 404, 409, 422, 429] },
  { method: 'post', path: '/v2/survey-templates/:id/retire', summary: 'Retire a published survey template', permission: 'survey:manage', limitClass: 'surveyManage',
    request: { params: idParams }, response: { status: 200, schema: TEMPLATE_DETAIL }, errors: [401, 403, 404, 409, 429] },
  { method: 'post', path: '/v2/survey-templates/:id/versions', summary: 'Start a new draft version of a survey template', permission: 'survey:manage', limitClass: 'surveyManage',
    request: { params: idParams }, response: { status: 201, schema: TEMPLATE_DETAIL }, errors: [401, 403, 404, 409, 429] },
  { method: 'get', path: '/v2/survey-requests', summary: 'List survey requests with filters, newest first', permission: 'read', limitClass: 'read',
    request: { query: pageQuery(REQUEST_FILTERS) }, response: { status: 200, schema: pageSchema(REQUEST_SUMMARY) }, errors: [400, 401, 403, 429] },
  { method: 'get', path: '/v2/survey-requests/:id', summary: 'Read one survey request with answers, rounds and the request text', permission: 'read', limitClass: 'read',
    request: { params: idParams }, response: { status: 200, schema: REQUEST_DETAIL }, errors: [401, 403, 404, 429] },
  { method: 'post', path: '/v2/survey-requests', summary: 'Create survey requests for up to 200 suppliers, all or none', permission: 'survey:manage', limitClass: 'surveyManage', bodyLimit: '256kb',
    request: { body: REQUEST_CREATE_BODY }, response: { status: 201, schema: props({ items: { type: 'array', items: REQUEST_SUMMARY } }) }, errors: [400, 401, 403, 409, 413, 422, 429] },
  { method: 'post', path: '/v2/survey-requests/:id/send', summary: 'Send a draft survey request to its supplier', permission: 'survey:manage', limitClass: 'surveyManage',
    request: { params: idParams }, response: { status: 200, schema: ACTION_VIEW }, errors: [401, 403, 404, 409, 422, 429] },
  { method: 'post', path: '/v2/survey-requests/:id/cancel', summary: 'Cancel a survey request that is not yet submitted', permission: 'survey:manage', limitClass: 'surveyManage',
    request: { params: idParams }, response: { status: 200, schema: ACTION_VIEW }, errors: [401, 403, 404, 409, 429] },
  { method: 'post', path: '/v2/survey-requests/:id/accept', summary: 'Accept the submitted round of a survey request', permission: 'survey:review', limitClass: 'evidenceReview',
    request: { params: idParams }, response: { status: 200, schema: ACTION_VIEW }, errors: [401, 403, 404, 409, 429] },
  { method: 'post', path: '/v2/survey-requests/:id/return', summary: 'Return the submitted round to the supplier with a reason', permission: 'survey:review', limitClass: 'evidenceReview', bodyLimit: '4kb',
    request: { params: idParams, body: RETURN_BODY }, response: { status: 200, schema: ACTION_VIEW }, errors: [400, 401, 403, 404, 409, 413, 422, 429] },
  { method: 'get', path: '/v2/survey-requests/:id/export', summary: 'Export one survey request with every round as JSON', permission: 'read', limitClass: 'read',
    request: { params: idParams }, response: { status: 200, schema: EXPORT_VIEW }, errors: [401, 403, 404, 409, 429] },
  { method: 'get', path: '/v2/survey-requests/:id/export.csv', summary: 'Export the answers of one survey request as CSV', permission: 'read', limitClass: 'read',
    request: { params: idParams }, response: { status: 200, contentType: 'text/csv' }, errors: [401, 403, 404, 409, 429] },
  { method: 'get', path: '/v2/my/survey-requests', summary: 'List the survey requests of the signed-in supplier', permission: 'read-own', limitClass: 'read',
    request: { query: pageQuery({ status: { type: 'string', enum: REQUEST_STATUSES }, templateId: UUID, overdue: { type: 'boolean' } }) }, response: { status: 200, schema: pageSchema(REQUEST_SUMMARY) }, errors: [400, 401, 404, 429] },
  { method: 'get', path: '/v2/my/survey-requests/:id', summary: 'Read one survey request of the signed-in supplier', permission: 'read-own', limitClass: 'read',
    request: { params: idParams }, response: { status: 200, schema: REQUEST_DETAIL }, errors: [401, 404, 429] },
  { method: 'put', path: '/v2/my/survey-requests/:id/answers', summary: 'Save answers of the open round, in part', permission: 'survey:answer', limitClass: 'surveyAnswer', bodyLimit: '512kb',
    request: { params: idParams, body: ANSWERS_BODY }, response: { status: 200, schema: SAVED_VIEW }, errors: [400, 401, 404, 409, 413, 422, 429] },
  { method: 'post', path: '/v2/my/survey-requests/:id/submit', summary: 'Submit the open round of a survey request', permission: 'survey:answer', limitClass: 'surveyAnswer',
    request: { params: idParams }, response: { status: 200, schema: ACTION_VIEW }, errors: [401, 404, 409, 422, 429] },
]);

// ---------------------------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------------------------

export function registerSurveyRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, isAllowed } = deps;
  const language = (request) => requestLanguage(request.get('accept-language'));
  // The supplier routes answer 404 to a role that does not hold the permission: they do not exist for it.
  const supplierOnly = (identity, permission) => { if (!isAllowed(identity, permission)) throw notFound(); };
  const send = (response, status, body) => response.status(status).json(body);

  app.get('/v2/survey-templates', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    send(response, 200, await listTemplates(pool, request.identity, request.query, language(request)));
  }));
  app.get('/v2/survey-templates/:id', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    send(response, 200, await getTemplate(pool, request.identity, request.params.id, language(request)));
  }));
  app.post('/v2/survey-templates', rateLimit('surveyManage'), express.json({ limit: '256kb' }), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:manage');
    send(response, 201, await createTemplate(pool, request.identity, request.body, language(request)));
  }));
  app.put('/v2/survey-templates/:id', rateLimit('surveyManage'), express.json({ limit: '256kb' }), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:manage');
    send(response, 200, await replaceDraftTemplate(pool, request.identity, request.params.id, request.body, language(request)));
  }));
  app.post('/v2/survey-templates/:id/publish', rateLimit('surveyManage'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:manage');
    send(response, 200, await publishTemplate(pool, request.identity, request.params.id, language(request)));
  }));
  app.post('/v2/survey-templates/:id/retire', rateLimit('surveyManage'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:manage');
    send(response, 200, await retireTemplate(pool, request.identity, request.params.id, language(request)));
  }));
  app.post('/v2/survey-templates/:id/versions', rateLimit('surveyManage'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:manage');
    send(response, 201, await newTemplateVersion(pool, request.identity, request.params.id, language(request)));
  }));

  app.get('/v2/survey-requests', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    send(response, 200, await listRequests(pool, request.identity, request.query, language(request)));
  }));
  app.get('/v2/survey-requests/:id', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    send(response, 200, await getRequest(pool, request.identity, request.params.id, language(request)));
  }));
  app.post('/v2/survey-requests', rateLimit('surveyManage'), express.json({ limit: '256kb' }), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:manage');
    send(response, 201, await createRequests(pool, request.identity, request.body, language(request)));
  }));
  app.post('/v2/survey-requests/:id/send', rateLimit('surveyManage'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:manage');
    send(response, 200, await sendRequest(pool, request.identity, request.params.id));
  }));
  app.post('/v2/survey-requests/:id/cancel', rateLimit('surveyManage'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:manage');
    send(response, 200, await cancelRequest(pool, request.identity, request.params.id));
  }));
  app.post('/v2/survey-requests/:id/accept', rateLimit('evidenceReview'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:review');
    send(response, 200, await acceptRequest(pool, request.identity, request.params.id));
  }));
  app.post('/v2/survey-requests/:id/return', rateLimit('evidenceReview'), express.json({ limit: '4kb' }), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'survey:review');
    send(response, 200, await returnRequest(pool, request.identity, request.params.id, request.body));
  }));
  app.get('/v2/survey-requests/:id/export', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    response.set('Cache-Control', 'no-store');
    send(response, 200, await exportRequest(pool, request.identity, request.params.id, language(request)));
  }));
  app.get('/v2/survey-requests/:id/export.csv', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const lang = language(request);
    const exported = await exportRequest(pool, request.identity, request.params.id, lang);
    response.set('Content-Type', 'text/csv; charset=utf-8');
    response.set('Content-Disposition', `attachment; filename="survey-${exported.request.templateCode}-${exported.request.id}.csv"`);
    response.set('Cache-Control', 'no-store');
    response.status(200).send(exportCsv(exported, lang));
  }));

  app.get('/v2/my/survey-requests', rateLimit('read'), asyncRoute(async (request, response) => {
    supplierOnly(request.identity, 'read-own');
    send(response, 200, await listRequests(pool, request.identity, request.query, language(request), { own: true }));
  }));
  app.get('/v2/my/survey-requests/:id', rateLimit('read'), asyncRoute(async (request, response) => {
    supplierOnly(request.identity, 'read-own');
    send(response, 200, await getRequest(pool, request.identity, request.params.id, language(request), { own: true }));
  }));
  app.put('/v2/my/survey-requests/:id/answers', rateLimit('surveyAnswer'), express.json({ limit: '512kb' }), asyncRoute(async (request, response) => {
    supplierOnly(request.identity, 'survey:answer');
    send(response, 200, await saveAnswers(pool, request.identity, request.params.id, request.body));
  }));
  app.post('/v2/my/survey-requests/:id/submit', rateLimit('surveyAnswer'), asyncRoute(async (request, response) => {
    supplierOnly(request.identity, 'survey:answer');
    send(response, 200, await submitRequest(pool, request.identity, request.params.id));
  }));
}

// Exported for the unit tests: what the module takes from the cursor helpers, so a test can see it is the same code.
