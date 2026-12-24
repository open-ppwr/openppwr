// SPDX-License-Identifier: Apache-2.0
//
// The results of an assessment, its gaps and the frozen reviews, by subject, in version 2.
//
//   GET  /v2/assessments                       the results; filters: subjectKind, packagingId, operatorId, country, year, ruleId, outcome, current
//   GET  /v2/gaps                              the gaps; the same filters, and status
//   GET  /v2/gaps/:id                          one gap
//   POST /v2/gaps/:id/assign                   give the gap an owner
//   POST /v2/gaps/:id/remediate                record the remediation
//   POST /v2/gaps/:id/reassess                 request an assessment run of the subject of the gap (the run is a job: 202)
//   GET  /v2/review-snapshots                  the frozen reviews, with the version of their schema
//   GET  /v2/review-snapshots/:id              one frozen review with its artifacts
//   POST /v2/review-snapshots/:id/dossier      generate the dossier of a frozen review
//   GET  /v2/dossiers/:id/download             one artifact of a dossier
//
// A result and a gap say what they are about: `subject` has a `kind` and the fields of that kind (`packagingId`; `packagingId` and `country`;
// `operatorId`; `operatorId` and `country`; `operatorId`, `country` and `year`). A packaging on two markets has two results of a rule about
// a packaging on a market, one for each country. Freezing a review and running an assessment are jobs (`/v2/review-freeze-runs`,
// `/v2/assessment-runs`); no route here does either in the request.
//
// The supplier role reads its own: results and gaps about its packagings and about those packagings on a market, from the day it took the
// packaging over. Everything else (a producer, a producer on a market, the review snapshots) is answered as if it did not exist, and so is
// a write.

import { contentDisposition } from '@openppwr/security';
import { PAGE_QUERY_SCHEMA, defineRouteContract, encodeCursor, pageSchema, parsePageQuery } from './api-version.mjs';
import { requestLocale } from './error-messages.mjs';
import { cursorTimeSql, isCursorTime } from './cursor-time.mjs';
import { assignGap, remediateGap } from './assessment-service.mjs';
import { createAssessmentRuns, RUN_ITEM_SCHEMA } from './assessment-run-service.mjs';
import { downloadDossierArtifact, generateDossier, localizedTrace } from './dossier-service.mjs';
import { localizedMissingInputs } from './input-labels.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const GAP_PATTERN = /^GAP-[0-9A-F]{24}$/u;
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u;
const SUBJECT_KINDS = Object.freeze(['packaging', 'packaging_market', 'operator', 'operator_market', 'operator_market_year', 'plant_year']);
const OUTCOMES = Object.freeze(['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE']);
const GAP_STATUSES = Object.freeze(['open', 'assigned', 'remediated', 'closed', 'reopened', 'superseded']);
// What a supplier may see: the kinds whose subject is one of its packagings.
const SUPPLIER_KINDS = Object.freeze(['packaging', 'packaging_market']);

const UUID = { type: 'string', format: 'uuid' };
const ISO = { type: 'string', format: 'date-time' };
const NULLABLE_ISO = { type: ['string', 'null'], format: 'date-time' };
const closed = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const GAP_PARAMS = closed({ id: { type: 'string', pattern: '^GAP-[0-9A-F]{24}$' } }, ['id']);
const ID_PARAMS = closed({ id: UUID }, ['id']);

export const SUBJECT_SCHEMA = closed({
  kind: { type: 'string', enum: [...SUBJECT_KINDS] },
  packagingId: { type: 'string', maxLength: 128 },
  operatorId: { type: 'string', maxLength: 128 },
  country: { type: 'string', pattern: '^[A-Z]{2}$' },
  year: { type: 'integer', minimum: 1900, maximum: 2200 },
}, ['kind']);

const MISSING_INPUT_SCHEMA = closed({ name: { type: 'string', maxLength: 200 }, label: { type: 'string', maxLength: 300 }, note: { type: 'string', maxLength: 500 } }, ['name', 'label']);

export const ASSESSMENT_ITEM_SCHEMA = closed({
  id: UUID,
  subject: SUBJECT_SCHEMA,
  packagingId: { type: ['string', 'null'] },
  packagingName: { type: ['string', 'null'] },
  ruleId: { type: 'string' },
  ruleVersion: { type: 'string' },
  supersedesId: { type: ['string', 'null'], format: 'uuid' },
  status: { type: 'string', enum: ['completed', 'superseded'] },
  outcome: { type: 'string', enum: [...OUTCOMES] },
  evaluatedAt: ISO,
  evidenceIds: { type: 'array', items: { type: 'string', maxLength: 64 } },
  missingInputs: { type: 'array', items: MISSING_INPUT_SCHEMA },
  missingEvidence: { type: 'array', items: { type: 'string', maxLength: 200 } },
  messages: { type: 'array', items: { type: 'string', maxLength: 1000 } },
  explanationJson: { type: 'string', maxLength: 60000 },
  daysSinceIdentified: { type: ['integer', 'null'], minimum: 0 },
}, ['id', 'subject', 'packagingId', 'packagingName', 'ruleId', 'ruleVersion', 'supersedesId', 'status', 'outcome', 'evaluatedAt', 'evidenceIds', 'missingInputs', 'missingEvidence', 'messages', 'explanationJson', 'daysSinceIdentified']);

export const GAP_ITEM_SCHEMA = closed({
  id: { type: 'string', pattern: '^GAP-[0-9A-F]{24}$' },
  subject: SUBJECT_SCHEMA,
  packagingId: { type: ['string', 'null'] },
  packagingName: { type: ['string', 'null'] },
  ruleId: { type: 'string' },
  ruleVersion: { type: 'string' },
  deduplicationKey: { type: 'string', maxLength: 500 },
  currentAssessmentId: { type: ['string', 'null'], format: 'uuid' },
  status: { type: 'string', enum: [...GAP_STATUSES] },
  ownerId: { type: ['string', 'null'], format: 'uuid' },
  remediationNotes: { type: ['string', 'null'], maxLength: 4000 },
  remediationEvidenceIds: { type: 'array', items: { type: 'string', maxLength: 64 } },
  createdAt: ISO,
  outcome: { type: ['string', 'null'], enum: [...OUTCOMES, null] },
  missingInputs: { type: 'array', items: MISSING_INPUT_SCHEMA },
  missingEvidence: { type: 'array', items: { type: 'string', maxLength: 200 } },
  messages: { type: 'array', items: { type: 'string', maxLength: 1000 } },
  historyJson: { type: 'string', maxLength: 60000 },
  explanationJson: { type: 'string', maxLength: 60000 },
  daysSinceIdentified: { type: ['integer', 'null'], minimum: 0 },
}, ['id', 'subject', 'packagingId', 'packagingName', 'ruleId', 'ruleVersion', 'deduplicationKey', 'currentAssessmentId', 'status', 'ownerId', 'remediationNotes', 'remediationEvidenceIds', 'createdAt', 'outcome', 'missingInputs', 'missingEvidence', 'messages', 'historyJson', 'explanationJson', 'daysSinceIdentified']);

const ARTIFACT_SCHEMA = closed({
  id: UUID, artifactType: { type: 'string', enum: ['json', 'pdf', 'zip', 'manifest'] }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  sizeBytes: { type: 'integer', minimum: 0 }, createdAt: ISO,
}, ['id', 'artifactType', 'sha256', 'sizeBytes', 'createdAt']);

export const SNAPSHOT_ITEM_SCHEMA = closed({
  id: UUID, locale: { type: 'string', enum: ['en', 'pl', 'de'] }, generatorVersion: { type: 'string', maxLength: 64 }, schemaVersion: { type: 'string', maxLength: 16 },
  frozenAt: ISO, snapshotSha256: { type: 'string', pattern: '^[0-9a-f]{64}$' }, subjectKinds: { type: 'array', items: { type: 'string', enum: [...SUBJECT_KINDS] } },
  manifestSha256: { type: ['string', 'null'], pattern: '^[0-9a-f]{64}$', description: 'SHA-256 of checksum-manifest.json as stored with the dossier; null until the dossier is generated. Give it to the verifier (--manifest-sha256) to confirm every file of the archive.' },
  artifacts: { type: 'array', items: ARTIFACT_SCHEMA },
}, ['id', 'locale', 'generatorVersion', 'schemaVersion', 'frozenAt', 'snapshotSha256', 'manifestSha256', 'subjectKinds', 'artifacts']);

const DOSSIER_SCHEMA = closed({
  snapshotId: UUID, replayed: { type: 'boolean' },
  manifestSha256: { type: 'string', pattern: '^[0-9a-f]{64}$', description: 'SHA-256 of checksum-manifest.json as stored with the dossier. Give it to the verifier (--manifest-sha256) to confirm every file of the archive, annex documents included.' },
  artifacts: { type: 'array', items: closed({ id: UUID, artifactType: { type: 'string', enum: ['json', 'pdf', 'zip', 'manifest'] }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' }, sizeBytes: { type: 'integer', minimum: 0 } }, ['id', 'artifactType', 'sha256', 'sizeBytes']) },
}, ['snapshotId', 'replayed', 'manifestSha256', 'artifacts']);

const RESULT_FILTERS = {
  subjectKind: { type: 'string', enum: [...SUBJECT_KINDS] },
  packagingId: { type: 'string', maxLength: 128 },
  operatorId: { type: 'string', maxLength: 128 },
  country: { type: 'string', pattern: '^[A-Z]{2}$' },
  year: { type: 'integer', minimum: 1900, maximum: 2200 },
  ruleId: { type: 'string', maxLength: 128 },
  supplierId: { type: 'string', maxLength: 128 },
  q: { type: 'string', minLength: 1, maxLength: 100, description: 'Search in the identifier and the name of the packaging and in the rule.' },
};
const ASSESSMENT_QUERY = { type: 'object', properties: { ...PAGE_QUERY_SCHEMA.properties, ...RESULT_FILTERS, outcome: { type: 'string', enum: [...OUTCOMES] }, current: { type: 'boolean' } }, additionalProperties: false };
const GAP_SORTS = Object.freeze(['id', 'newest']);
const GAP_QUERY = { type: 'object', properties: { ...PAGE_QUERY_SCHEMA.properties, ...RESULT_FILTERS, status: { type: 'string', enum: [...GAP_STATUSES] }, sort: { type: 'string', enum: [...GAP_SORTS], description: 'id (default, by identifier) or newest (the gaps identified last first). A cursor belongs to the sort that made it.' } }, additionalProperties: false };

export const ROUTE_CONTRACT = defineRouteContract([
  {
    method: 'get', path: '/v2/assessments', summary: 'List the results of the assessment by subject, newest first', permission: 'read', alternativePermissions: ['read-own'], limitClass: 'read',
    requestHeaders: [{ name: 'accept-language', description: 'The language of the messages and the labels of the missing inputs: en, pl or de.', required: false }],
    request: { query: ASSESSMENT_QUERY },
    response: { status: 200, schema: pageSchema(ASSESSMENT_ITEM_SCHEMA) },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/gaps', summary: 'List the gaps by subject, by identifier or newest first', permission: 'read', alternativePermissions: ['read-own'], limitClass: 'read',
    requestHeaders: [{ name: 'accept-language', description: 'The language of the messages and the labels of the missing inputs: en, pl or de.', required: false }],
    request: { query: GAP_QUERY },
    response: { status: 200, schema: pageSchema(GAP_ITEM_SCHEMA) },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/gaps/:id', summary: 'Read one gap with the result it came from', permission: 'read', alternativePermissions: ['read-own'], limitClass: 'read',
    request: { params: GAP_PARAMS },
    response: { status: 200, schema: GAP_ITEM_SCHEMA },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'post', path: '/v2/gaps/:id/assign', summary: 'Give a gap an owner', permission: 'gap:manage', limitClass: 'gapWrite', bodyLimit: '8kb',
    request: { params: GAP_PARAMS, body: closed({ ownerId: UUID }, ['ownerId']) },
    response: { status: 200, schema: closed({ id: { type: 'string' }, status: { type: 'string', enum: ['assigned'] }, ownerId: UUID }, ['id', 'status', 'ownerId']) },
    errors: [400, 401, 403, 404, 409, 413, 422, 429],
  },
  {
    method: 'post', path: '/v2/gaps/:id/remediate', summary: 'Record the remediation of a gap; the gap closes when the subject is assessed again', permission: 'gap:manage', limitClass: 'gapWrite', bodyLimit: '32kb',
    request: {
      params: GAP_PARAMS,
      body: closed({
        notes: { type: 'string', maxLength: 4000 },
        evidenceIds: { type: 'array', items: UUID, maxItems: 100 },
        packagingPatch: closed({ recycledContentPct: { type: 'number', minimum: 0, maximum: 100 } }, []),
      }, []),
    },
    response: { status: 200, schema: closed({ id: { type: 'string' }, status: { type: 'string', enum: ['remediated'] }, packagingId: { type: ['string', 'null'] }, evidenceIds: { type: 'array', items: { type: 'string', maxLength: 64 } } }, ['id', 'status', 'packagingId', 'evidenceIds']) },
    errors: [400, 401, 403, 404, 409, 413, 422, 429],
  },
  {
    method: 'post', path: '/v2/gaps/:id/reassess', summary: 'Request an assessment run of the subject of a gap; the assessor service executes it', permission: 'assessment:run', limitClass: 'assessmentRun',
    request: { params: GAP_PARAMS },
    response: { status: 202, schema: RUN_ITEM_SCHEMA },
    errors: [400, 401, 403, 404, 409, 429],
  },
  {
    method: 'get', path: '/v2/review-snapshots', summary: 'List the frozen reviews, newest first, with the version of their schema', permission: 'dossier:download', limitClass: 'read',
    request: { query: PAGE_QUERY_SCHEMA },
    response: { status: 200, schema: pageSchema(SNAPSHOT_ITEM_SCHEMA) },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/review-snapshots/:id', summary: 'Read one frozen review with its artifacts', permission: 'dossier:download', limitClass: 'read',
    request: { params: ID_PARAMS },
    response: { status: 200, schema: SNAPSHOT_ITEM_SCHEMA },
    errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'post', path: '/v2/review-snapshots/:id/dossier', summary: 'Generate the dossier of a frozen review (the same review gives the same artifacts)', permission: 'dossier:generate', limitClass: 'dossierGenerate',
    request: { params: ID_PARAMS },
    response: { status: 201, schema: DOSSIER_SCHEMA },
    errors: [400, 401, 403, 404, 409, 429],
  },
  {
    method: 'get', path: '/v2/dossiers/:id/download', summary: 'Download one artifact of a dossier', permission: 'dossier:download', limitClass: 'dossierDownload',
    request: { params: ID_PARAMS },
    response: { status: 200, contentType: 'application/octet-stream' },
    errors: [400, 401, 403, 404, 429],
  },
]);

const refuse = (code, message, status) => Object.assign(new Error(message), { code, status });
const notFound = () => refuse('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
const iso = (value) => (value === null || value === undefined ? null : new Date(value).toISOString());
const stringsOf = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);
const subjectOf = (kind, fields) => ({ kind, ...(fields ?? {}) });

export function assessmentItem(row, locale) {
  const trace = Array.isArray(row.explanation) ? row.explanation : [];
  return {
    id: row.id,
    subject: subjectOf(row.subject_kind, row.subject),
    packagingId: row.packaging_id ?? null,
    packagingName: row.packaging_name ?? null,
    ruleId: row.rule_id,
    ruleVersion: row.rule_version,
    supersedesId: row.supersedes_id ?? null,
    status: row.status,
    outcome: row.outcome,
    evaluatedAt: iso(row.evaluated_at),
    evidenceIds: stringsOf(row.evidence_ids),
    missingInputs: localizedMissingInputs(row.missing_inputs, locale, { metalsSumExceedsLimit: row.metals_sum_exceeds_limit === true }),
    missingEvidence: stringsOf(row.missing_evidence),
    messages: localizedTrace(trace, locale).map((item) => item.message).filter((text) => typeof text === 'string').map((text) => text.slice(0, 1000)),
    explanationJson: JSON.stringify(trace).slice(0, 60000),
    daysSinceIdentified: row.days_since_identified ?? null,
  };
}

export function gapItem(row, locale, { hideHistoryBefore = null } = {}) {
  const trace = Array.isArray(row.explanation) ? row.explanation : [];
  // A gap raised under the predecessor of a supplier reaches the new supplier without the predecessor's notes, evidence and history.
  // Decided by the database on the stored microseconds (`before_supplier_since`), not by comparing two Dates, which hold milliseconds.
  const cut = hideHistoryBefore !== null && row.before_supplier_since === true;
  const history = cut ? (row.history || []).filter((entry) => entry?.at && new Date(entry.at) >= hideHistoryBefore) : (row.history || []);
  return {
    id: row.id,
    subject: subjectOf(row.subject_kind, row.subject),
    packagingId: row.packaging_id ?? null,
    packagingName: row.packaging_name ?? null,
    ruleId: row.rule_id,
    ruleVersion: row.rule_version,
    deduplicationKey: row.deduplication_key,
    currentAssessmentId: row.current_assessment_id ?? null,
    status: row.status,
    ownerId: row.owner_id ?? null,
    remediationNotes: cut ? null : (row.remediation_notes ?? null),
    remediationEvidenceIds: cut ? [] : stringsOf(row.remediation_evidence_ids),
    createdAt: iso(row.created_at),
    outcome: row.outcome ?? null,
    missingInputs: localizedMissingInputs(row.missing_inputs, locale, { metalsSumExceedsLimit: row.metals_sum_exceeds_limit === true }),
    missingEvidence: stringsOf(row.missing_evidence),
    messages: localizedTrace(trace, locale).map((item) => item.message).filter((text) => typeof text === 'string').map((text) => text.slice(0, 1000)),
    historyJson: JSON.stringify(history).slice(0, 60000),
    explanationJson: JSON.stringify(trace).slice(0, 60000),
    daysSinceIdentified: row.days_since_identified ?? null,
  };
}

/** The search text of a list: 1 to 100 characters, one value. */
export function readSearch(value) {
  if (value === undefined) return null;
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length < 1 || trimmed.length > 100) throw refuse('QUERY_PARAMETER_INVALID', 'Query parameter "q" must be 1 to 100 characters.', 400);
  return trimmed;
}

/** The pattern of a contains-search: the characters LIKE reads as its own are escaped, so "50%" finds "50%" and not everything. */
export function likePattern(value) {
  return `%${value.replace(/[\\%_]/gu, (char) => `\\${char}`)}%`;
}

/** The filters of a list, read from the query string; a value that fits no filter is a 400. */
export function readResultFilters(query) {
  const text = (name, pattern) => {
    const value = query[name];
    if (value === undefined) return null;
    if (typeof value !== 'string' || !pattern.test(value)) throw refuse('QUERY_PARAMETER_INVALID', `Query parameter "${name}" is not valid.`, 400);
    return value;
  };
  const subjectKind = text('subjectKind', new RegExp(`^(${SUBJECT_KINDS.join('|')})$`, 'u'));
  const year = query.year === undefined ? null : (/^\d{4}$/u.test(String(query.year)) ? Number(query.year) : (() => { throw refuse('QUERY_PARAMETER_INVALID', 'Query parameter "year" is not valid.', 400); })());
  return {
    subjectKind,
    packagingId: text('packagingId', KEY_PATTERN),
    operatorId: text('operatorId', KEY_PATTERN),
    country: text('country', /^[A-Z]{2}$/u),
    year,
    ruleId: text('ruleId', KEY_PATTERN),
    supplierId: text('supplierId', KEY_PATTERN),
    q: readSearch(query.q),
    outcome: text('outcome', new RegExp(`^(${OUTCOMES.join('|')})$`, 'u')),
    status: text('status', new RegExp(`^(${GAP_STATUSES.join('|')})$`, 'u')),
    current: query.current === undefined ? true : (query.current === 'true' ? true : query.current === 'false' ? false : (() => { throw refuse('QUERY_PARAMETER_INVALID', 'Query parameter "current" is not valid.', 400); })()),
  };
}

function readTimeCursor(query, shape) {
  const { limit, position } = parsePageQuery(query);
  if (position === null) return { limit, after: null };
  const invalid = () => refuse('CURSOR_INVALID', 'The cursor is not valid.', 400);
  if (Object.keys(position).sort().join() !== shape) throw invalid();
  return { limit, position, invalid };
}

export function readAssessmentPage(query) {
  const read = readTimeCursor(query, 'i,t');
  if (read.position === undefined) return read;
  const { position, invalid } = read;
  if (typeof position.i !== 'string' || !UUID_PATTERN.test(position.i) || !isCursorTime(position.t)) throw invalid();
  return { limit: read.limit, after: { evaluatedAt: position.t, id: position.i.toLowerCase() } };
}

export function readGapPage(query) {
  const sort = query.sort === undefined ? 'id' : query.sort;
  if (!GAP_SORTS.includes(sort)) throw refuse('QUERY_PARAMETER_INVALID', 'Query parameter "sort" is not valid.', 400);
  const read = readTimeCursor(query, sort === 'newest' ? 'i,s,t' : 'i');
  if (read.position === undefined) return { ...read, sort };
  const { position, invalid } = read;
  if (typeof position.i !== 'string' || !GAP_PATTERN.test(position.i)) throw invalid();
  if (sort === 'id') return { limit: read.limit, sort, after: { id: position.i } };
  // The cursor of a newest-first list names the sort and the instant of the last row, whole (microseconds); one of another sort is refused.
  if (position.s !== 'newest' || !isCursorTime(position.t)) throw invalid();
  return { limit: read.limit, sort, after: { id: position.i, createdAt: position.t } };
}

export function readSnapshotPage(query) {
  const read = readTimeCursor(query, 'i,t');
  if (read.position === undefined) return read;
  const { position, invalid } = read;
  if (typeof position.i !== 'string' || !UUID_PATTERN.test(position.i) || !isCursorTime(position.t)) throw invalid();
  return { limit: read.limit, after: { frozenAt: position.t, id: position.i.toLowerCase() } };
}

// ---------------------------------------------------------------------------------------------------
// The conditions of a list, shared by results and gaps

/**
 * `alias` is the table of the result (`a`) or of the gap (`g`). A supplier sees the kinds whose subject is one of its packagings, from the day it took the
 * packaging over (`since` is the instant that day starts: the evaluation of a result, the evaluation of the current result of a gap).
 */
function subjectConditions({ alias, filters, own, parameters, sinceColumn }) {
  const conditions = [];
  const bind = (value) => { parameters.push(value); return `$${parameters.length}`; };
  if (own !== null) {
    if (filters.subjectKind !== null && !SUPPLIER_KINDS.includes(filters.subjectKind)) throw notFound();
    conditions.push(`${alias}.subject_kind IN (${SUPPLIER_KINDS.map((kind) => `'${kind}'`).join(',')})`);
    conditions.push(`EXISTS (SELECT 1 FROM packaging own_p WHERE own_p.tenant_id=${alias}.tenant_id AND own_p.id=${alias}.packaging_id AND own_p.supplier_id=${bind(own)} AND ${sinceColumn}>=own_p.supplier_since)`);
  }
  if (filters.subjectKind !== null) conditions.push(`${alias}.subject_kind=${bind(filters.subjectKind)}`);
  if (filters.packagingId !== null) conditions.push(`${alias}.packaging_id=${bind(filters.packagingId)}`);
  if (filters.operatorId !== null) conditions.push(`${alias}.subject->>'operatorId'=${bind(filters.operatorId)}`);
  if (filters.country !== null) conditions.push(`${alias}.subject->>'country'=${bind(filters.country)}`);
  if (filters.year !== null) conditions.push(`(${alias}.subject->>'year')::int=${bind(filters.year)}`);
  if (filters.ruleId !== null) conditions.push(`${alias}.rule_id=${bind(filters.ruleId)}`);
  if (filters.supplierId !== null) conditions.push(`p.supplier_id=${bind(filters.supplierId)}`);
  if (filters.q !== null) {
    const pattern = bind(likePattern(filters.q));
    conditions.push(`(${alias}.packaging_id ILIKE ${pattern} OR p.name ILIKE ${pattern} OR ${alias}.rule_id ILIKE ${pattern})`);
  }
  return conditions;
}

// Two facts of the evaluation that /v1 showed with the result: whether the heavy metals sum was over the limit (the label of a missing input names it),
// and the days since the corrective measure of an importer (Article 18(6)) or a distributor (Article 19(5)) was identified.
const DERIVED_COLUMNS = (alias) => `(${alias}.input_snapshot->>'derived.heavyMetalsSumExceedsLimit') = 'true' AS metals_sum_exceeds_limit,
              (CASE WHEN ${alias}.rule_id LIKE 'PPWR-ART18-6-%' THEN ${alias}.input_snapshot->>'derived.importerCorrectiveMeasureDaysSinceIdentified'
                    WHEN ${alias}.rule_id LIKE 'PPWR-ART19-5-%' THEN ${alias}.input_snapshot->>'derived.distributorCorrectiveMeasureDaysSinceIdentified' END)::int AS days_since_identified`;
const ASSESSMENT_COLUMNS = `a.id,a.subject_kind,a.subject,a.packaging_id,p.name AS packaging_name,a.rule_id,a.rule_version,a.supersedes_id,a.status,a.evaluated_at,
              r.outcome,r.explanation,r.evidence_ids,r.missing_inputs,r.missing_evidence,
              ${DERIVED_COLUMNS('a')}`;
const GAP_COLUMNS = `g.id,g.subject_kind,g.subject,g.packaging_id,p.name AS packaging_name,g.rule_id,g.rule_version,g.deduplication_key,g.current_assessment_id,g.status,g.owner_id,
              g.remediation_notes,g.remediation_evidence_ids,g.history,g.created_at,p.supplier_since,g.created_at < p.supplier_since AS before_supplier_since,r.outcome,r.explanation,r.missing_inputs,r.missing_evidence,
              ${DERIVED_COLUMNS('ca')}`;
const GAP_FROM = `FROM gaps g
       LEFT JOIN packaging p ON p.tenant_id=g.tenant_id AND p.id=g.packaging_id
       LEFT JOIN assessments ca ON ca.tenant_id=g.tenant_id AND ca.id=g.current_assessment_id
       LEFT JOIN assessment_results r ON r.tenant_id=g.tenant_id AND r.assessment_id=g.current_assessment_id`;

export function registerAssessmentsV2Routes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, requireUuid, isAllowed, withTenantTransaction } = deps;
  const storageRoot = deps.storageRoot ?? process.env.OPENPPWR_EVIDENCE_STORAGE_ROOT ?? '.runtime/evidence';
  const runs = createAssessmentRuns({ pool, withTenantTransaction });
  const isSupplier = (request) => request.identity?.role === 'supplier_user';
  // A supplier account that names no supplier sees nothing: the identifier '' is the one of no supplier, so the filter stays on and matches no row.
  const ownOf = (request) => (isSupplier(request) ? (request.identity.supplierId || '') : null);
  const staff = (request) => { if (isSupplier(request)) throw notFound(); };
  // A route for staff: the supplier is answered as if the route did not exist, before the permission is looked at.
  const guarded = (permission, handler) => asyncRoute(async (request, response) => {
    staff(request);
    requirePermission(request.identity, permission);
    await handler(request, response);
  });
  const readable = (handler) => asyncRoute(async (request, response) => {
    if (!(isAllowed(request.identity, 'read') || isAllowed(request.identity, 'read-own'))) requirePermission(request.identity, 'read');
    await handler(request, response);
  });
  const gapId = (value) => { if (!GAP_PATTERN.test(String(value))) throw notFound(); return String(value); };

  app.get('/v2/assessments', rateLimit('read'), readable(async (request, response) => {
    const own = ownOf(request);
    const filters = readResultFilters(request.query);
    const { limit, after } = readAssessmentPage(request.query);
    const locale = requestLocale(request.get('accept-language'));
    const parameters = [];
    const conditions = subjectConditions({ alias: 'a', filters, own, parameters, sinceColumn: 'a.evaluated_at' });
    conditions.push("a.status IN ('completed','superseded')");
    const bind = (value) => { parameters.push(value); return `$${parameters.length}`; };
    if (filters.outcome !== null) conditions.push(`r.outcome=${bind(filters.outcome)}`);
    if (filters.current) conditions.push("a.status='completed'");
    if (after) conditions.push(`(a.evaluated_at,a.id)<(${bind(after.evaluatedAt)}::timestamptz,${bind(after.id)}::uuid)`);
    const rows = (await withTenantTransaction(pool, request.identity, (client) => client.query(
      `SELECT ${ASSESSMENT_COLUMNS},${cursorTimeSql('a.evaluated_at')}
         FROM assessments a JOIN assessment_results r ON r.tenant_id=a.tenant_id AND r.assessment_id=a.id
         LEFT JOIN packaging p ON p.tenant_id=a.tenant_id AND p.id=a.packaging_id
        ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
        ORDER BY a.evaluated_at DESC,a.id DESC LIMIT ${bind(limit + 1)}`,
      parameters,
    ))).rows;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    response.set('Cache-Control', 'no-store').json({
      items: page.map((row) => assessmentItem(row, locale)), limit,
      nextCursor: rows.length > limit ? encodeCursor({ t: last.cursor_time, i: last.id }) : null,
    });
  }));

  const readGaps = async (request, { id = null, filters, page }) => {
    const own = ownOf(request);
    const parameters = [];
    const bind = (value) => { parameters.push(value); return `$${parameters.length}`; };
    const conditions = subjectConditions({ alias: 'g', filters, own, parameters, sinceColumn: 'ca.evaluated_at' });
    if (id !== null) conditions.push(`g.id=${bind(id)}`);
    if (filters.status !== null) conditions.push(`g.status=${bind(filters.status)}`);
    const newest = page?.sort === 'newest';
    if (page?.after) conditions.push(newest ? `(g.created_at,g.id)<(${bind(page.after.createdAt)}::timestamptz,${bind(page.after.id)})` : `g.id>${bind(page.after.id)}`);
    const limit = page?.limit ?? 1;
    return (await withTenantTransaction(pool, request.identity, (client) => client.query(
      `SELECT ${GAP_COLUMNS},${cursorTimeSql('g.created_at')} ${GAP_FROM} ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY ${newest ? 'g.created_at DESC,g.id DESC' : 'g.id'} LIMIT ${bind(limit + 1)}`,
      parameters,
    ))).rows;
  };
  const noFilters = () => ({ subjectKind: null, packagingId: null, operatorId: null, country: null, year: null, ruleId: null, supplierId: null, q: null, status: null, outcome: null, current: true });

  app.get('/v2/gaps', rateLimit('read'), readable(async (request, response) => {
    const filters = readResultFilters(request.query);
    const page = readGapPage(request.query);
    const locale = requestLocale(request.get('accept-language'));
    const own = ownOf(request);
    const rows = await readGaps(request, { filters, page });
    const items = rows.slice(0, page.limit);
    response.set('Cache-Control', 'no-store').json({
      items: items.map((row) => gapItem(row, locale, { hideHistoryBefore: own !== null && row.supplier_since instanceof Date ? row.supplier_since : null })), limit: page.limit,
      nextCursor: rows.length > page.limit ? encodeCursor(page.sort === 'newest' ? { i: items[items.length - 1].id, s: 'newest', t: items[items.length - 1].cursor_time } : { i: items[items.length - 1].id }) : null,
    });
  }));

  app.get('/v2/gaps/:id', rateLimit('read'), readable(async (request, response) => {
    const locale = requestLocale(request.get('accept-language'));
    const own = ownOf(request);
    const rows = await readGaps(request, { id: gapId(request.params.id), filters: noFilters(), page: null });
    if (!rows[0]) throw notFound();
    response.set('Cache-Control', 'no-store').json(gapItem(rows[0], locale, { hideHistoryBefore: own !== null && rows[0].supplier_since instanceof Date ? rows[0].supplier_since : null }));
  }));

  app.post('/v2/gaps/:id/assign', rateLimit('gapWrite'), express.json({ limit: '8kb' }), guarded('gap:manage', async (request, response) => {
    const ownerId = request.body?.ownerId;
    if (typeof ownerId !== 'string' || !UUID_PATTERN.test(ownerId)) throw refuse('GAP_OWNER_INVALID', 'Gap owner is invalid.', 422);
    response.set('Cache-Control', 'no-store').json(await assignGap(pool, request.identity, { gapId: gapId(request.params.id), ownerId: ownerId.toLowerCase() }));
  }));

  app.post('/v2/gaps/:id/remediate', rateLimit('gapWrite'), express.json({ limit: '32kb' }), guarded('gap:manage', async (request, response) => {
    const body = request.body ?? {};
    for (const key of Object.keys(body)) if (!['notes', 'evidenceIds', 'packagingPatch'].includes(key)) throw refuse('REQUEST_BODY_INVALID', `Field "${key.slice(0, 64).replace(/[^\x20-\x7e]/gu, '?')}" is not accepted by this endpoint.`, 400);
    if (body.evidenceIds !== undefined && (!Array.isArray(body.evidenceIds) || body.evidenceIds.some((id) => typeof id !== 'string' || !UUID_PATTERN.test(id)))) throw refuse('REQUEST_BODY_INVALID', 'Field "evidenceIds" must be a list of identifiers.', 400);
    if (body.notes !== undefined && typeof body.notes !== 'string') throw refuse('REQUEST_BODY_INVALID', 'Field "notes" must be text.', 400);
    const patch = body.packagingPatch ?? {};
    if (typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some((key) => key !== 'recycledContentPct')) throw refuse('REQUEST_BODY_INVALID', 'Field "packagingPatch" takes recycledContentPct only.', 400);
    response.set('Cache-Control', 'no-store').json(await remediateGap(pool, request.identity, { gapId: gapId(request.params.id), notes: body.notes, evidenceIds: body.evidenceIds ?? [], packagingPatch: patch }));
  }));

  app.post('/v2/gaps/:id/reassess', rateLimit('assessmentRun'), guarded('assessment:run', async (request, response) => {
    const id = gapId(request.params.id);
    const gap = (await withTenantTransaction(pool, request.identity, (client) => client.query('SELECT packaging_id, subject_kind, subject_key, rule_id FROM gaps WHERE id=$1', [id]))).rows[0];
    if (!gap) throw notFound();
    // A gap about a packaging, or a packaging on a market, is assessed again by assessing the packaging (the rule is judged for each market of it);
    // a gap about a producer is assessed again through its subject.
    const body = gap.packaging_id !== null ? { kind: 'selection', packagingIds: [gap.packaging_id], ruleIds: [gap.rule_id] } : { kind: 'selection', ruleIds: [gap.rule_id] };
    const run = await runs.create(request.identity, body, { subjects: gap.packaging_id === null ? [{ kind: gap.subject_kind, key: gap.subject_key }] : null });
    response.status(202).set('Cache-Control', 'no-store').json(run);
  }));

  // The frozen reviews. The kinds and the version of the schema are read from the frozen document, not recomputed.
  const snapshotItem = (row, artifacts) => ({
    id: row.id, locale: row.locale, generatorVersion: row.generator_version, schemaVersion: row.schema_version ?? '1.0.0', frozenAt: iso(row.frozen_at), snapshotSha256: row.snapshot_sha256,
    manifestSha256: artifacts.find((artifact) => artifact.artifact_type === 'manifest')?.sha256 ?? null,
    subjectKinds: Array.isArray(row.subject_kinds) ? row.subject_kinds : ['packaging'],
    artifacts: artifacts.map((artifact) => ({ id: artifact.id, artifactType: artifact.artifact_type, sha256: artifact.sha256, sizeBytes: Number(artifact.size_bytes), createdAt: iso(artifact.created_at) })),
  });
  const SNAPSHOT_COLUMNS = `id,locale,generator_version,frozen_at,snapshot_sha256,snapshot->>'schemaVersion' AS schema_version,
    coalesce((SELECT to_jsonb(array_agg(k ORDER BY k COLLATE "C")) FROM (SELECT DISTINCT b.facts -> 'subject' ->> 'kind' AS k FROM review_snapshot_basis b
        WHERE b.snapshot_id = review_snapshots.id AND b.kind IN ('assessment', 'gap')) kinds), snapshot->'subjectKinds') AS subject_kinds`;
  const artifactsOf = async (client, ids) => {
    const found = ids.length ? (await client.query('SELECT id,snapshot_id,artifact_type,sha256,size_bytes,created_at FROM dossier_artifacts WHERE snapshot_id=ANY($1::uuid[]) ORDER BY snapshot_id,artifact_type', [ids])).rows : [];
    const bySnapshot = new Map();
    for (const artifact of found) { if (!bySnapshot.has(artifact.snapshot_id)) bySnapshot.set(artifact.snapshot_id, []); bySnapshot.get(artifact.snapshot_id).push(artifact); }
    return bySnapshot;
  };

  app.get('/v2/review-snapshots', rateLimit('read'), guarded('dossier:download', async (request, response) => {
    const { limit, after } = readSnapshotPage(request.query);
    const result = await withTenantTransaction(pool, request.identity, async (client) => {
      const rows = (await client.query(
        `SELECT ${SNAPSHOT_COLUMNS},${cursorTimeSql('frozen_at')} FROM review_snapshots WHERE ($1::timestamptz IS NULL OR (frozen_at,id)<($1::timestamptz,$2::uuid)) ORDER BY frozen_at DESC,id DESC LIMIT $3`,
        [after?.frozenAt ?? null, after?.id ?? null, limit + 1],
      )).rows;
      const page = rows.slice(0, limit);
      const artifacts = await artifactsOf(client, page.map((row) => row.id));
      const last = page[page.length - 1];
      return {
        items: page.map((row) => snapshotItem(row, artifacts.get(row.id) ?? [])), limit,
        nextCursor: rows.length > limit ? encodeCursor({ t: last.cursor_time, i: last.id }) : null,
      };
    });
    response.set('Cache-Control', 'no-store').json(result);
  }));

  app.get('/v2/review-snapshots/:id', rateLimit('read'), guarded('dossier:download', async (request, response) => {
    const id = requireUuid(request.params.id);
    const item = await withTenantTransaction(pool, request.identity, async (client) => {
      const row = (await client.query(`SELECT ${SNAPSHOT_COLUMNS} FROM review_snapshots WHERE id=$1`, [id])).rows[0];
      if (!row) throw notFound();
      return snapshotItem(row, (await artifactsOf(client, [id])).get(id) ?? []);
    });
    response.set('Cache-Control', 'no-store').json(item);
  }));

  app.post('/v2/review-snapshots/:id/dossier', rateLimit('dossierGenerate'), guarded('dossier:generate', async (request, response) => {
    const result = await generateDossier(pool, request.identity, { snapshotId: requireUuid(request.params.id), storageRoot });
    response.status(201).set('Cache-Control', 'no-store').json({
      snapshotId: result.snapshotId, replayed: result.replayed === true,
      manifestSha256: result.artifacts.find((artifact) => (artifact.artifact_type ?? artifact.artifactType) === 'manifest')?.sha256 ?? null,
      artifacts: result.artifacts.map((artifact) => ({ id: artifact.id, artifactType: artifact.artifact_type ?? artifact.artifactType, sha256: artifact.sha256, sizeBytes: Number(artifact.size_bytes ?? artifact.sizeBytes) })),
    });
  }));

  app.get('/v2/dossiers/:id/download', rateLimit('dossierDownload'), guarded('dossier:download', async (request, response) => {
    const artifactId = requireUuid(request.params.id);
    const result = await withTenantTransaction(pool, request.identity, (client) => downloadDossierArtifact(client, { artifactId, storageRoot }));
    const type = result.artifact.artifact_type;
    const mime = { json: 'application/json', manifest: 'application/json', pdf: 'application/pdf', zip: 'application/zip' }[type] ?? 'application/octet-stream';
    response.type(mime).set('content-disposition', contentDisposition(type === 'manifest' ? 'checksum-manifest.json' : `dossier.${type}`)).set('Cache-Control', 'no-store').send(result.content);
  }));
}
