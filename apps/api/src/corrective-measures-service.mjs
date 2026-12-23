// Write and read paths for the corrective-measure and authority-request records of migration 052.
//
// Regulation (EU) 2025/40, as read from the official text:
//
//   Article 15(8)   a manufacturer that considers or has reason to believe that packaging it placed on the market is
//                   not in conformity "shall immediately take the corrective measures necessary to bring that packaging
//                   into conformity, to withdraw it or to recall it" and "shall immediately inform the market
//                   surveillance authority of the Member State in which they made the packaging available of the
//                   suspected non-compliance and of the corrective measures taken". The text sets no number of days.
//   Article 15(10)  "upon a reasoned request from a national authority" the manufacturer provides the information and
//                   documentation "in one or more languages which can be easily understood by that authority", "in
//                   electronic form and, on request, in paper form", and "The relevant documents shall be made available
//                   within 10 days of receipt of the request".
//
// Properties this file holds, each with a negative control in `test/corrective-measures.test.mjs`:
//
//   * Missing data is null. An unanswered request has no answer date, no number of days taken and no "in time"
//     verdict: those fields are null, never 0 and never false. "No response recorded" is not "answered in zero days"
//     and it is not "answered late"; it is "not established", and the status says so in words.
//   * The deadline of Article 15(10) is computed from the date of receipt and the period of the regulation. The
//     caller cannot send a deadline or a period: the body has no such field, and an unknown field is refused. The
//     database computes the same date in a generated column, so the two cannot drift apart unseen.
//   * The tenant comes from the verified identity and from nowhere else. A `tenantId` in a body is an unknown field
//     and is refused, not ignored.
//   * Everything is append-only. There is no route that changes or removes a record; a correction is a new record
//     naming the one it replaces (`supersedesId`), and a record is replaced at most once.
//   * A date of an event is never in the future, a measure is never taken before the finding that called for it, a
//     notification never precedes the finding, and a response never precedes the receipt of the request.
//   * Nothing here decides compliance. The record states what was done and when; whether it was enough is a decision
//     for the operator and the authority.
//   * The audit chain is immutable, so audit payloads carry identifiers, enumerations and dates, never free text.
//
// Error convention: as in `substance-service.mjs`. Every refusal is `Object.assign(new Error(message), { code,
// status })` with an upper-case code; 404 is `RESOURCE_NOT_FOUND` for an object that is absent or belongs to somebody
// else, so the two cannot be told apart.

import { randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { assertEvidenceBelongs } from './evidence-scope.mjs';
import { EU_MEMBER_STATES } from '@openppwr/packaging-domain';

export const MEASURE_KINDS = Object.freeze(['bring_into_conformity', 'withdrawal', 'recall']);
// The role in which the operator acts (migration 066): the manufacturer (15(8), 15(10)), the authorised representative
// (17(2)), the importer (18(6), 18(8)) or the distributor (19(5), 19(6)). null = not stated; the manufacturer rules read it as the manufacturer.
// Articles 58(1) and 60(1): the basis on which a market surveillance authority ordered a measure (migration 078).
export const AUTHORITY_ORDER_BASES = Object.freeze(['article_58_non_compliance', 'article_60_risk_although_compliant']);
export const ACTING_ROLES = Object.freeze(['manufacturer', 'authorised_representative', 'importer', 'distributor']);
export const RESPONSE_COMPLETENESS = Object.freeze(['complete', 'partial']);
export const DELIVERY_FORMS = Object.freeze(['electronic', 'paper']);

// Article 15(10): "within 10 days of receipt of the request". The only place in the application that states it.
export const RESPONSE_PERIOD_DAYS = 10;

// ---------------------------------------------------------------------------------------------------
// Errors

function fail(code, message, status = 422) {
  return Object.assign(new Error(message), { code, status });
}

function notFound() {
  return fail('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
}

const SUPERSEDE_ONCE_CONSTRAINTS = [
  'corrective_measures_supersedes_once',
  'corrective_measure_notifications_supersedes_once',
  'authority_requests_supersedes_once',
  'authority_request_responses_supersedes_once',
];

// A database refusal that a concurrent request or a bypassed pre-check can still produce, translated into the
// stable code the pre-check would have raised. Anything not listed is rethrown and surfaces as INTERNAL_ERROR.
function translateDatabaseError(error) {
  if (error?.code === '23505' && SUPERSEDE_ONCE_CONSTRAINTS.includes(error.constraint)) {
    return fail('CORRECTIVE_ALREADY_SUPERSEDED', 'The record named in "supersedesId" is already replaced by another record.', 409);
  }
  if (error?.code === '23514') {
    return fail('CORRECTIVE_RECORD_SHAPE_INVALID', 'The values of the request do not form a record the register accepts.');
  }
  // A foreign key that a pre-check passed and a concurrent write then invalidated reads as "not found".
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
// Dates. Calendar days in UTC, so the arithmetic does not move with the time zone of the host.

const MS_PER_DAY = 86_400_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const EARLIEST_DATE = '2000-01-01';
const LATEST_DATE = '2100-12-31';

function parseIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  // Round-trip: a date the calendar does not have (30 February) parses in some engines and shifts to the next month.
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return parsed;
}

// `received + days`, as a YYYY-MM-DD string. The day of receipt is day zero: Article 15(10) says "within 10 days of
// receipt", so a request received on the 1st is due on the 11th. Month and year boundaries come from the calendar,
// not from arithmetic on the day number.
export function addDays(isoDate, days) {
  const parsed = parseIsoDate(isoDate);
  if (parsed === null) throw fail('CORRECTIVE_DATE_INVALID', 'A calendar date written YYYY-MM-DD is required.');
  if (!Number.isInteger(days)) throw fail('CORRECTIVE_VALUE_INVALID', 'A whole number of days is required.');
  return new Date(parsed.valueOf() + days * MS_PER_DAY).toISOString().slice(0, 10);
}

// Whole days from `from` to `to`; negative when `to` is earlier.
export function daysBetween(from, to) {
  const start = parseIsoDate(from);
  const end = parseIsoDate(to);
  if (start === null || end === null) throw fail('CORRECTIVE_DATE_INVALID', 'A calendar date written YYYY-MM-DD is required.');
  return Math.round((end.valueOf() - start.valueOf()) / MS_PER_DAY);
}

// The date by which the documents must be made available. The same value the database stores in the generated
// column `authority_requests.response_due_on`.
export function computeResponseDueOn(receivedOn, periodDays = RESPONSE_PERIOD_DAYS) {
  if (!Number.isInteger(periodDays) || periodDays < 1 || periodDays > 365) {
    throw fail('CORRECTIVE_VALUE_INVALID', 'The response period must be a whole number of days between 1 and 365.');
  }
  return addDays(receivedOn, periodDays);
}

// A response given on the day of receipt or later. Stated as its own function because it is the check the database
// repeats as a constraint, and the one a caller gets wrong when two dates arrive in the wrong order.
export function assertResponseNotBeforeReceipt(receivedOn, respondedOn) {
  if (daysBetween(receivedOn, respondedOn) < 0) {
    throw fail('CORRECTIVE_RESPONSE_BEFORE_RECEIPT', 'The response date "respondedOn" is earlier than the date the request was received.');
  }
}

export function assertNotificationNotBeforeFinding(identifiedOn, notifiedOn) {
  if (daysBetween(identifiedOn, notifiedOn) < 0) {
    throw fail('CORRECTIVE_NOTIFICATION_BEFORE_FINDING', 'The notification date "notifiedOn" is earlier than the date the non-conformity was identified.');
  }
}

// ---------------------------------------------------------------------------------------------------
// The state of a request, stated without guessing.
//
// `answeredOn` is the earliest date of a COMPLETE response; a partial response does not answer the request, because
// the text asks for "all the information and documentation necessary". With no complete response every figure that
// would need one is null: `answeredOn`, `daysToAnswer` and `answeredInTime` stay null whether the deadline is ahead
// or behind. After the deadline the status is `overdue_no_complete_response_recorded` - what the register shows, not a
// finding that nothing was sent, because the response may exist and not have been recorded.
export function assessAuthorityRequest({ receivedOn, dueOn = computeResponseDueOn(receivedOn), responses = [], today }) {
  if (parseIsoDate(today) === null) throw fail('CORRECTIVE_DATE_INVALID', 'The reference date "today" must be a calendar date written YYYY-MM-DD.');
  const complete = responses.filter((response) => response.completeness === 'complete' && typeof response.respondedOn === 'string');
  const answeredOn = complete.length === 0 ? null : complete.map((response) => response.respondedOn).sort()[0];
  const recorded = responses.map((response) => response.respondedOn).filter((value) => typeof value === 'string').sort();
  const firstResponseOn = recorded.length === 0 ? null : recorded[0];
  let status;
  if (answeredOn !== null) status = answeredOn <= dueOn ? 'answered_in_time' : 'answered_late';
  else status = today > dueOn ? 'overdue_no_complete_response_recorded' : 'open';
  return {
    status,
    dueOn,
    firstResponseOn,
    answeredOn,
    daysToAnswer: answeredOn === null ? null : daysBetween(receivedOn, answeredOn),
    answeredInTime: answeredOn === null ? null : answeredOn <= dueOn,
    // Days left to the deadline, negative once it has passed; not applicable (null) once the request is answered.
    daysRemaining: answeredOn === null ? daysBetween(today, dueOn) : null,
  };
}

// ---------------------------------------------------------------------------------------------------
// Input reading. Strict by design: an unknown field is refused rather than ignored.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// Control characters, and the bidirectional overrides that make a name display as something it is not.
const SINGLE_LINE_FORBIDDEN = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
const MEMBER_STATE_PATTERN = /^[A-Z]{2}$/u;
const LANGUAGE_PATTERN = /^[a-z]{2,3}$/u;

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
      throw fail('CORRECTIVE_FIELD_UNKNOWN', `Field "${shown}" is not accepted by this endpoint.`);
    }
  }
}

function present(input, field) {
  const raw = input[field];
  return !(raw === undefined || raw === null || raw === '');
}

function required(field) {
  return fail('CORRECTIVE_FIELD_REQUIRED', `Field "${field}" is required.`);
}

function readText(input, field, { required: mustHave = false, max, multiline = false } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string') throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" must be text.`);
  // Free-text fields may span lines: line breaks are normalised to \n and, with tabs, allowed; every other control
  // character and the bidi overrides are refused.
  const value = (multiline ? raw.replace(/\r\n?/gu, '\n') : raw).normalize('NFC').trim();
  if (value === '') {
    if (mustHave) throw required(field);
    return null;
  }
  if (value.length > max) throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" is longer than ${max} characters.`);
  const forbidden = multiline ? value.replace(/[\n\t]/gu, '') : value;
  if (SINGLE_LINE_FORBIDDEN.test(forbidden)) {
    throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" contains characters that are not allowed.`);
  }
  return value;
}

function readEnum(input, field, allowed, { required: mustHave = false } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string' || !allowed.includes(raw)) {
    throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" is not one of the permitted values.`);
  }
  return raw;
}

function readUuid(input, field, { required: mustHave = false } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" must be an identifier.`);
  return raw.toLowerCase();
}

// Three-valued and never coerced: the string "false" is not false and 0 is not false. Absent and null both mean
// "not stated"; a field that must be stated says so with `required`.
function readBoolean(input, field, { required: mustHave = false } = {}) {
  const raw = input[field];
  if (raw === undefined || raw === null) {
    if (mustHave) throw required(field);
    return null;
  }
  if (typeof raw !== 'boolean') throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" must be true or false.`);
  return raw;
}

function todayOf(now) {
  return now.toISOString().slice(0, 10);
}

function readDate(input, field, { required: mustHave = false, notInFuture = true, now = new Date() } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string' || !ISO_DATE_PATTERN.test(raw) || parseIsoDate(raw) === null || raw < EARLIEST_DATE || raw > LATEST_DATE) {
    throw fail('CORRECTIVE_DATE_INVALID', `Field "${field}" must be a calendar date between ${EARLIEST_DATE} and ${LATEST_DATE} written YYYY-MM-DD.`);
  }
  // Every date in this register is a date something HAPPENED; a date in the future is an intention or a typo, and
  // a register of events cannot tell which.
  if (notInFuture && raw > todayOf(now)) {
    throw fail('CORRECTIVE_DATE_IN_FUTURE', `Field "${field}" is a date in the future.`);
  }
  return raw;
}

function readMemberState(input, field, { required: mustHave = false } = {}) {
  const value = readText(input, field, { required: mustHave, max: 2 });
  if (value !== null && !MEMBER_STATE_PATTERN.test(value)) {
    throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" must be a two-letter upper-case country code.`);
  }
  // Articles 15(8) and 15(10): the authorities are the competent authorities of a Member State of the Union.
  if (value !== null && !EU_MEMBER_STATES.includes(value)) {
    throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" must be the code of a Member State of the European Union.`);
  }
  return value;
}

// One or more language codes (ISO 639), each lower-case, none repeated, at most 24 (the official languages of the
// Union are 24). Null when the field is absent, which means "not established", never an empty list.
function readLanguages(input, field) {
  if (input[field] === undefined || input[field] === null) return null;
  const raw = input[field];
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 24) {
    throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" must be a list of 1 to 24 language codes.`);
  }
  const seen = new Set();
  for (const code of raw) {
    if (typeof code !== 'string' || !LANGUAGE_PATTERN.test(code)) {
      throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" must contain only lower-case language codes of two or three letters.`);
    }
    if (seen.has(code)) throw fail('CORRECTIVE_FIELD_INVALID', `Field "${field}" lists a language more than once.`);
    seen.add(code);
  }
  return [...raw];
}

// ---------------------------------------------------------------------------------------------------
// Parsing a request into the values the SQL needs

const MEASURE_FIELDS = ['nonconformityDescription', 'requirementReference', 'nonconformityIdentifiedOn', 'measureKind',
  'measureDescription', 'measureTakenOn', 'affectedScopeDescription', 'actingOperatorId', 'actingRole', 'authorityOrderBasis', 'authorityDeadlineOn', 'evidenceId', 'supersedesId'];

export function parseCorrectiveMeasure(body, { now = new Date() } = {}) {
  const input = readObject(body);
  rejectUnknownFields(input, MEASURE_FIELDS);
  const identifiedOn = readDate(input, 'nonconformityIdentifiedOn', { required: true, now });
  const takenOn = readDate(input, 'measureTakenOn', { now });
  const deadlineOn = readDate(input, 'authorityDeadlineOn', { notInFuture: false });
  // A deadline belongs to an ordered measure: without the basis it would be a date that means nothing to a rule.
  if (deadlineOn !== null && !present(input, 'authorityOrderBasis')) {
    throw fail('CORRECTIVE_FIELD_REQUIRED', 'Field "authorityOrderBasis" is required when "authorityDeadlineOn" is stated.');
  }
  if (deadlineOn !== null && deadlineOn < identifiedOn) {
    throw fail('CORRECTIVE_PERIOD_INVALID', 'The date "authorityDeadlineOn" is earlier than the date the non-conformity was identified.');
  }
  // A measure cannot precede the finding that called for it. No interval is checked beyond that: Article 15(8) says
  // "immediately" and states no number of days.
  if (takenOn !== null && takenOn < identifiedOn) {
    throw fail('CORRECTIVE_PERIOD_INVALID', 'The date "measureTakenOn" is earlier than the date the non-conformity was identified.');
  }
  return {
    nonconformityDescription: readText(input, 'nonconformityDescription', { required: true, max: 4000, multiline: true }),
    requirementReference: readText(input, 'requirementReference', { max: 500 }),
    identifiedOn,
    measureKind: readEnum(input, 'measureKind', MEASURE_KINDS, { required: true }),
    measureDescription: readText(input, 'measureDescription', { max: 4000, multiline: true }),
    takenOn,
    affectedScopeDescription: readText(input, 'affectedScopeDescription', { max: 2000, multiline: true }),
    actingOperatorId: readUuid(input, 'actingOperatorId'),
    actingRole: readEnum(input, 'actingRole', ACTING_ROLES),
    authorityOrderBasis: readEnum(input, 'authorityOrderBasis', AUTHORITY_ORDER_BASES),
    // The end of the period the authority prescribed: a boundary, so it may lie in the future.
    authorityDeadlineOn: readDate(input, 'authorityDeadlineOn', { notInFuture: false }),
    evidenceId: readUuid(input, 'evidenceId'),
    supersedesId: readUuid(input, 'supersedesId'),
  };
}

const NOTIFICATION_FIELDS = ['authorityMemberState', 'authorityName', 'notifiedOn', 'notificationReference',
  'informedOfNonCompliance', 'informedOfMeasures', 'evidenceId', 'supersedesId'];

export function parseNotification(body, { now = new Date() } = {}) {
  const input = readObject(body);
  rejectUnknownFields(input, NOTIFICATION_FIELDS);
  return {
    authorityMemberState: readMemberState(input, 'authorityMemberState', { required: true }),
    authorityName: readText(input, 'authorityName', { max: 300 }),
    notifiedOn: readDate(input, 'notifiedOn', { required: true, now }),
    notificationReference: readText(input, 'notificationReference', { max: 500 }),
    // The two things Article 15(8) says the authority is informed of. Both are stated, neither defaults: a
    // notification that covered only one of them is a different fact from one that covered both.
    informedOfNonCompliance: readBoolean(input, 'informedOfNonCompliance', { required: true }),
    informedOfMeasures: readBoolean(input, 'informedOfMeasures', { required: true }),
    evidenceId: readUuid(input, 'evidenceId'),
    supersedesId: readUuid(input, 'supersedesId'),
  };
}

const REQUEST_FIELDS = ['receivedOn', 'authorityName', 'authorityMemberState', 'requestReference', 'subjectDescription',
  'requestReasons', 'authorityLanguages', 'actingRole', 'supersedesId'];

// No field for the period or the deadline: both come from the regulation, not from the caller.
export function parseAuthorityRequest(body, { now = new Date() } = {}) {
  const input = readObject(body);
  rejectUnknownFields(input, REQUEST_FIELDS);
  return {
    receivedOn: readDate(input, 'receivedOn', { required: true, now }),
    authorityName: readText(input, 'authorityName', { required: true, max: 300 }),
    authorityMemberState: readMemberState(input, 'authorityMemberState', { required: true }),
    requestReference: readText(input, 'requestReference', { max: 500 }),
    subjectDescription: readText(input, 'subjectDescription', { required: true, max: 4000, multiline: true }),
    requestReasons: readText(input, 'requestReasons', { max: 4000, multiline: true }),
    authorityLanguages: readLanguages(input, 'authorityLanguages'),
    actingRole: readEnum(input, 'actingRole', ACTING_ROLES),
    supersedesId: readUuid(input, 'supersedesId'),
  };
}

const RESPONSE_FIELDS = ['respondedOn', 'completeness', 'deliveryForm', 'responseLanguages', 'description', 'evidenceId', 'supersedesId'];

export function parseAuthorityResponse(body, { now = new Date() } = {}) {
  const input = readObject(body);
  rejectUnknownFields(input, RESPONSE_FIELDS);
  return {
    respondedOn: readDate(input, 'respondedOn', { required: true, now }),
    completeness: readEnum(input, 'completeness', RESPONSE_COMPLETENESS, { required: true }),
    deliveryForm: readEnum(input, 'deliveryForm', DELIVERY_FORMS, { required: true }),
    responseLanguages: readLanguages(input, 'responseLanguages'),
    description: readText(input, 'description', { required: true, max: 4000, multiline: true }),
    evidenceId: readUuid(input, 'evidenceId'),
    supersedesId: readUuid(input, 'supersedesId'),
  };
}

// ---------------------------------------------------------------------------------------------------
// Shared lookups

async function requirePackaging(client, tenantId, packagingId) {
  const found = await client.query('SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId]);
  if (!found.rowCount) throw notFound();
}

async function requireEvidence(client, tenantId, evidenceId, packagingId) {
  if (evidenceId === null) return;
  const found = await client.query('SELECT 1 FROM evidence_files WHERE tenant_id = $1 AND id = $2', [tenantId, evidenceId]);
  if (!found.rowCount) throw notFound();
  await assertEvidenceBelongs(client, tenantId, evidenceId, { packagingId });
}

async function requireOperator(client, tenantId, operatorId) {
  if (operatorId === null) return;
  const found = await client.query('SELECT 1 FROM economic_operators WHERE tenant_id = $1 AND id = $2', [tenantId, operatorId]);
  if (!found.rowCount) throw notFound();
}

const dateOrNull = (value) => (value === null || value === undefined ? null : value);

// ---------------------------------------------------------------------------------------------------
// Corrective measures (Article 15(8))

const MEASURE_COLUMNS = `m.id, m.seq, m.packaging_id, m.nonconformity_description, m.requirement_reference,
  m.nonconformity_identified_on::text AS nonconformity_identified_on, m.measure_kind, m.measure_description,
  m.measure_taken_on::text AS measure_taken_on, m.affected_scope_description, m.acting_operator_id, m.acting_role,
  m.authority_order_basis, m.authority_deadline_on::text AS authority_deadline_on, m.evidence_id,
  m.supersedes_id, m.recorded_by, m.created_at,
  EXISTS (SELECT 1 FROM corrective_measures s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id) AS superseded`;

function measureDto(row, notifications = null) {
  // Notification facts come from the notifications that still stand. None recorded is null, not an empty list and
  // not false: the register cannot tell "the authority was not informed" from "nobody recorded that it was".
  const notifiedDates = (notifications ?? []).map((notification) => notification.notifiedOn).sort();
  const hasNotification = notifiedDates.length > 0;
  const identifiedOn = row.nonconformity_identified_on;
  const takenOn = dateOrNull(row.measure_taken_on);
  return {
    id: row.id, packagingId: row.packaging_id, nonconformityDescription: row.nonconformity_description,
    requirementReference: row.requirement_reference, nonconformityIdentifiedOn: identifiedOn,
    measureKind: row.measure_kind, measureDescription: row.measure_description, measureTakenOn: takenOn,
    affectedScopeDescription: row.affected_scope_description, actingOperatorId: row.acting_operator_id, actingRole: row.acting_role ?? null,
    authorityOrderBasis: row.authority_order_basis ?? null, authorityDeadlineOn: row.authority_deadline_on ?? null,
    evidenceId: row.evidence_id, supersedesId: row.supersedes_id, superseded: row.superseded === true,
    recordedBy: row.recorded_by, createdAt: row.created_at,
    // Intervals between facts, not a verdict: the regulation says "immediately" and names no limit.
    daysFromFindingToMeasure: takenOn === null ? null : daysBetween(identifiedOn, takenOn),
    authorityNotifiedOn: hasNotification ? notifiedDates[0] : null,
    daysFromFindingToNotification: hasNotification ? daysBetween(identifiedOn, notifiedDates[0]) : null,
    notifiedMemberStates: hasNotification
      ? [...new Set(notifications.map((notification) => notification.authorityMemberState))].sort()
      : null,
  };
}

// The measure and every earlier version of it: a notification is attached to the measure that was current when it
// was recorded, and a correction of the measure must not make it disappear.
const MEASURE_CHAIN = `WITH RECURSIVE chain AS (
    SELECT id, supersedes_id FROM corrective_measures WHERE tenant_id = $1 AND id = $2
    UNION ALL
    SELECT m.id, m.supersedes_id FROM corrective_measures m JOIN chain c ON m.id = c.supersedes_id WHERE m.tenant_id = $1
  )`;

const NOTIFICATION_COLUMNS = `n.id, n.seq, n.measure_id, n.packaging_id, n.authority_member_state, n.authority_name,
  n.notified_on::text AS notified_on, n.notification_reference, n.informed_of_non_compliance, n.informed_of_measures,
  n.evidence_id, n.supersedes_id, n.recorded_by, n.created_at,
  EXISTS (SELECT 1 FROM corrective_measure_notifications s WHERE s.tenant_id = n.tenant_id AND s.supersedes_id = n.id) AS superseded`;

function notificationDto(row) {
  return {
    id: row.id, measureId: row.measure_id, packagingId: row.packaging_id, authorityMemberState: row.authority_member_state,
    authorityName: row.authority_name, notifiedOn: row.notified_on, notificationReference: row.notification_reference,
    informedOfNonCompliance: row.informed_of_non_compliance, informedOfMeasures: row.informed_of_measures,
    evidenceId: row.evidence_id, supersedesId: row.supersedes_id, superseded: row.superseded === true,
    recordedBy: row.recorded_by, createdAt: row.created_at,
  };
}

async function loadStandingNotifications(client, tenantId, measureId) {
  const result = await client.query(
    `${MEASURE_CHAIN}
     SELECT ${NOTIFICATION_COLUMNS} FROM corrective_measure_notifications n
      WHERE n.tenant_id = $1 AND n.measure_id IN (SELECT id FROM chain)
        AND NOT EXISTS (SELECT 1 FROM corrective_measure_notifications s WHERE s.tenant_id = n.tenant_id AND s.supersedes_id = n.id)
      ORDER BY n.seq`,
    [tenantId, measureId],
  );
  return result.rows.map(notificationDto);
}

async function readMeasure(client, tenantId, packagingId, measureId) {
  const stored = await client.query(
    `SELECT ${MEASURE_COLUMNS} FROM corrective_measures m WHERE m.tenant_id = $1 AND m.id = $2 AND m.packaging_id = $3`,
    [tenantId, measureId, packagingId],
  );
  if (!stored.rowCount) throw notFound();
  return measureDto(stored.rows[0], await loadStandingNotifications(client, tenantId, measureId));
}

export async function recordCorrectiveMeasure(pool, identity, packagingId, body, { now = new Date() } = {}) {
  const input = parseCorrectiveMeasure(body, { now });
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    await requireEvidence(client, identity.tenantId, input.evidenceId, packagingId);
    await requireOperator(client, identity.tenantId, input.actingOperatorId);
    if (input.supersedesId !== null) {
      const replaced = await client.query(
        'SELECT 1 FROM corrective_measures WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3',
        [identity.tenantId, input.supersedesId, packagingId],
      );
      if (!replaced.rowCount) {
        throw fail('CORRECTIVE_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded measure of the same packaging.');
      }
      const already = await client.query(
        'SELECT 1 FROM corrective_measures WHERE tenant_id = $1 AND supersedes_id = $2',
        [identity.tenantId, input.supersedesId],
      );
      if (already.rowCount) {
        throw fail('CORRECTIVE_ALREADY_SUPERSEDED', 'That measure has already been corrected; correct the record that replaced it.', 409);
      }
      // A notification recorded against the measure cannot be left dated before a finding date corrected to a later day.
      const earlier = await client.query(
        `${MEASURE_CHAIN}
         SELECT 1 FROM corrective_measure_notifications n
          WHERE n.tenant_id = $1 AND n.measure_id IN (SELECT id FROM chain) AND n.notified_on < $3::date LIMIT 1`,
        [identity.tenantId, input.supersedesId, input.identifiedOn],
      );
      if (earlier.rowCount) {
        throw fail('CORRECTIVE_NOTIFICATION_BEFORE_FINDING', 'A notification already recorded for this measure is dated earlier than the corrected "nonconformityIdentifiedOn".');
      }
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO corrective_measures (tenant_id, id, packaging_id, nonconformity_description, requirement_reference,
                                        nonconformity_identified_on, measure_kind, measure_description, measure_taken_on,
                                        affected_scope_description, acting_operator_id, evidence_id, supersedes_id, recorded_by, acting_role,
                                        authority_order_basis, authority_deadline_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [identity.tenantId, id, packagingId, input.nonconformityDescription, input.requirementReference, input.identifiedOn,
        input.measureKind, input.measureDescription, input.takenOn, input.affectedScopeDescription, input.actingOperatorId,
        input.evidenceId, input.supersedesId, identity.actorId, input.actingRole,
        input.authorityOrderBasis, input.authorityDeadlineOn],
    );
    // Identifiers, enumerations and dates; never the words of the finding or the measure, which are free text and
    // the audit chain cannot be erased.
    await appendAudit(client, {
      action: input.supersedesId === null ? 'packaging.corrective_measure_recorded' : 'packaging.corrective_measure_corrected',
      entityType: 'corrective_measure', entityId: id,
      payload: {
        measureId: id, packagingId, measureKind: input.measureKind, nonconformityIdentifiedOn: input.identifiedOn,
        measureTakenOn: input.takenOn, supersedesId: input.supersedesId, hasEvidence: input.evidenceId !== null, actingRole: input.actingRole,
      },
    });
    return readMeasure(client, identity.tenantId, packagingId, id);
  });
}

export async function listCorrectiveMeasures(pool, identity, packagingId, { limit, offset, current = false }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const page = await client.query(
      `SELECT ${MEASURE_COLUMNS} FROM corrective_measures m
        WHERE m.tenant_id = $1 AND m.packaging_id = $2
          ${current ? 'AND NOT EXISTS (SELECT 1 FROM corrective_measures s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id)' : ''}
        ORDER BY m.seq LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    const rows = page.rows.slice(0, limit);
    const items = [];
    for (const row of rows) items.push(measureDto(row, await loadStandingNotifications(client, identity.tenantId, row.id)));
    return { items, limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Notifications to the market surveillance authority (Article 15(8), second sentence)

export async function recordMeasureNotification(pool, identity, packagingId, measureId, body, { now = new Date() } = {}) {
  const input = parseNotification(body, { now });
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    await requireEvidence(client, identity.tenantId, input.evidenceId, packagingId);
    const measure = await client.query(
      `SELECT m.nonconformity_identified_on::text AS identified_on,
              EXISTS (SELECT 1 FROM corrective_measures s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id) AS superseded
         FROM corrective_measures m WHERE m.tenant_id = $1 AND m.id = $2 AND m.packaging_id = $3`,
      [identity.tenantId, measureId, packagingId],
    );
    if (!measure.rowCount) throw fail('CORRECTIVE_MEASURE_NOT_FOUND', 'No corrective measure with that identifier is recorded for this packaging.', 404);
    if (measure.rows[0].superseded) {
      throw fail('CORRECTIVE_ALREADY_SUPERSEDED', 'That measure has been corrected; record the notification against the record that replaced it.', 409);
    }
    assertNotificationNotBeforeFinding(measure.rows[0].identified_on, input.notifiedOn);
    if (input.supersedesId !== null) {
      const replaced = await client.query(
        `${MEASURE_CHAIN}
         SELECT 1 FROM corrective_measure_notifications n WHERE n.tenant_id = $1 AND n.id = $3 AND n.measure_id IN (SELECT id FROM chain)`,
        [identity.tenantId, measureId, input.supersedesId],
      );
      if (!replaced.rowCount) {
        throw fail('CORRECTIVE_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded notification of the same measure.');
      }
      const already = await client.query(
        'SELECT 1 FROM corrective_measure_notifications WHERE tenant_id = $1 AND supersedes_id = $2',
        [identity.tenantId, input.supersedesId],
      );
      if (already.rowCount) {
        throw fail('CORRECTIVE_ALREADY_SUPERSEDED', 'That notification has already been corrected; correct the record that replaced it.', 409);
      }
    }
    const id = randomUUID();
    // The correction is attached to the measure that is current now. `measure_identified_on` is read back from
    // the measure, never taken from the body.
    await client.query(
      `INSERT INTO corrective_measure_notifications (tenant_id, id, measure_id, packaging_id, measure_identified_on, authority_member_state,
                                                     authority_name, notified_on, notification_reference, informed_of_non_compliance,
                                                     informed_of_measures, evidence_id, supersedes_id, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [identity.tenantId, id, measureId, packagingId, measure.rows[0].identified_on, input.authorityMemberState, input.authorityName,
        input.notifiedOn, input.notificationReference, input.informedOfNonCompliance, input.informedOfMeasures, input.evidenceId,
        input.supersedesId, identity.actorId],
    );
    await appendAudit(client, {
      action: input.supersedesId === null ? 'packaging.authority_notification_recorded' : 'packaging.authority_notification_corrected',
      entityType: 'corrective_measure_notification', entityId: id,
      payload: {
        notificationId: id, measureId, packagingId, authorityMemberState: input.authorityMemberState, notifiedOn: input.notifiedOn,
        informedOfNonCompliance: input.informedOfNonCompliance, informedOfMeasures: input.informedOfMeasures,
        supersedesId: input.supersedesId, hasEvidence: input.evidenceId !== null,
      },
    });
    const stored = await client.query(`SELECT ${NOTIFICATION_COLUMNS} FROM corrective_measure_notifications n WHERE n.tenant_id = $1 AND n.id = $2`, [identity.tenantId, id]);
    return notificationDto(stored.rows[0]);
  });
}

export async function listMeasureNotifications(pool, identity, packagingId, measureId, { limit, offset, current = false }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const measure = await client.query('SELECT 1 FROM corrective_measures WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3', [identity.tenantId, measureId, packagingId]);
    if (!measure.rowCount) throw fail('CORRECTIVE_MEASURE_NOT_FOUND', 'No corrective measure with that identifier is recorded for this packaging.', 404);
    const page = await client.query(
      `${MEASURE_CHAIN}
       SELECT ${NOTIFICATION_COLUMNS} FROM corrective_measure_notifications n
        WHERE n.tenant_id = $1 AND n.measure_id IN (SELECT id FROM chain)
          ${current ? 'AND NOT EXISTS (SELECT 1 FROM corrective_measure_notifications s WHERE s.tenant_id = n.tenant_id AND s.supersedes_id = n.id)' : ''}
        ORDER BY n.seq LIMIT $3 OFFSET $4`,
      [identity.tenantId, measureId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map(notificationDto), limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Requests from a national authority (Article 15(10))

const REQUEST_COLUMNS = `r.id, r.seq, r.packaging_id, r.received_on::text AS received_on, r.authority_name, r.authority_member_state,
  r.request_reference, r.subject_description, r.request_reasons, r.authority_languages, r.acting_role, r.response_period_days,
  r.response_due_on::text AS response_due_on, r.supersedes_id, r.recorded_by, r.created_at,
  EXISTS (SELECT 1 FROM authority_requests s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id) AS superseded`;

const REQUEST_CHAIN = `WITH RECURSIVE chain AS (
    SELECT id, supersedes_id FROM authority_requests WHERE tenant_id = $1 AND id = $2
    UNION ALL
    SELECT r.id, r.supersedes_id FROM authority_requests r JOIN chain c ON r.id = c.supersedes_id WHERE r.tenant_id = $1
  )`;

const RESPONSE_COLUMNS = `p.id, p.seq, p.request_id, p.packaging_id, p.responded_on::text AS responded_on, p.completeness, p.delivery_form,
  p.response_languages, p.description, p.evidence_id, p.supersedes_id, p.recorded_by, p.created_at,
  EXISTS (SELECT 1 FROM authority_request_responses s WHERE s.tenant_id = p.tenant_id AND s.supersedes_id = p.id) AS superseded`;

function responseDto(row) {
  return {
    id: row.id, requestId: row.request_id, packagingId: row.packaging_id, respondedOn: row.responded_on,
    completeness: row.completeness, deliveryForm: row.delivery_form, responseLanguages: row.response_languages,
    description: row.description, evidenceId: row.evidence_id, supersedesId: row.supersedes_id, superseded: row.superseded === true,
    recordedBy: row.recorded_by, createdAt: row.created_at,
  };
}

function requestDto(row, standingResponses, now) {
  return {
    id: row.id, packagingId: row.packaging_id, receivedOn: row.received_on, authorityName: row.authority_name,
    authorityMemberState: row.authority_member_state, requestReference: row.request_reference,
    subjectDescription: row.subject_description, requestReasons: row.request_reasons,
    authorityLanguages: row.authority_languages ?? null, actingRole: row.acting_role ?? null, responsePeriodDays: row.response_period_days,
    responseDueOn: row.response_due_on, supersedesId: row.supersedes_id, superseded: row.superseded === true,
    recordedBy: row.recorded_by, createdAt: row.created_at,
    // Only a request that still stands has a live status; a corrected one is history and its status would mislead.
    response: row.superseded === true ? null : assessAuthorityRequest({
      receivedOn: row.received_on, dueOn: row.response_due_on, responses: standingResponses, today: todayOf(now),
    }),
  };
}

async function loadStandingResponses(client, tenantId, requestId) {
  const result = await client.query(
    `${REQUEST_CHAIN}
     SELECT ${RESPONSE_COLUMNS} FROM authority_request_responses p
      WHERE p.tenant_id = $1 AND p.request_id IN (SELECT id FROM chain)
        AND NOT EXISTS (SELECT 1 FROM authority_request_responses s WHERE s.tenant_id = p.tenant_id AND s.supersedes_id = p.id)
      ORDER BY p.seq`,
    [tenantId, requestId],
  );
  return result.rows.map(responseDto);
}

async function readRequest(client, tenantId, packagingId, requestId, now) {
  const stored = await client.query(
    `SELECT ${REQUEST_COLUMNS} FROM authority_requests r WHERE r.tenant_id = $1 AND r.id = $2 AND r.packaging_id = $3`,
    [tenantId, requestId, packagingId],
  );
  if (!stored.rowCount) throw notFound();
  return requestDto(stored.rows[0], await loadStandingResponses(client, tenantId, requestId), now);
}

export async function recordAuthorityRequest(pool, identity, packagingId, body, { now = new Date() } = {}) {
  const input = parseAuthorityRequest(body, { now });
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    if (input.supersedesId !== null) {
      const replaced = await client.query(
        'SELECT 1 FROM authority_requests WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3',
        [identity.tenantId, input.supersedesId, packagingId],
      );
      if (!replaced.rowCount) {
        throw fail('CORRECTIVE_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded request of the same packaging.');
      }
      const already = await client.query(
        'SELECT 1 FROM authority_requests WHERE tenant_id = $1 AND supersedes_id = $2',
        [identity.tenantId, input.supersedesId],
      );
      if (already.rowCount) {
        throw fail('CORRECTIVE_ALREADY_SUPERSEDED', 'That request has already been corrected; correct the record that replaced it.', 409);
      }
      // A response already recorded cannot be left dated before a receipt date corrected to a later day.
      const earlier = await client.query(
        `${REQUEST_CHAIN}
         SELECT 1 FROM authority_request_responses p
          WHERE p.tenant_id = $1 AND p.request_id IN (SELECT id FROM chain) AND p.responded_on < $3::date LIMIT 1`,
        [identity.tenantId, input.supersedesId, input.receivedOn],
      );
      if (earlier.rowCount) {
        throw fail('CORRECTIVE_RESPONSE_BEFORE_RECEIPT', 'A response already recorded for this request is dated earlier than the corrected "receivedOn".');
      }
    }
    const id = randomUUID();
    // `response_period_days` takes the column default (10) and `response_due_on` is generated; neither is supplied.
    await client.query(
      `INSERT INTO authority_requests (tenant_id, id, packaging_id, received_on, authority_name, authority_member_state, request_reference,
                                       subject_description, request_reasons, authority_languages, supersedes_id, recorded_by, acting_role)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [identity.tenantId, id, packagingId, input.receivedOn, input.authorityName, input.authorityMemberState, input.requestReference,
        input.subjectDescription, input.requestReasons, input.authorityLanguages, input.supersedesId, identity.actorId, input.actingRole],
    );
    await appendAudit(client, {
      action: input.supersedesId === null ? 'packaging.authority_request_recorded' : 'packaging.authority_request_corrected',
      entityType: 'authority_request', entityId: id,
      payload: {
        requestId: id, packagingId, authorityMemberState: input.authorityMemberState, receivedOn: input.receivedOn,
        supersedesId: input.supersedesId,
      },
    });
    return readRequest(client, identity.tenantId, packagingId, id, now);
  });
}

export async function listAuthorityRequests(pool, identity, packagingId, { limit, offset, current = false, now = new Date() }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const page = await client.query(
      `SELECT ${REQUEST_COLUMNS} FROM authority_requests r
        WHERE r.tenant_id = $1 AND r.packaging_id = $2
          ${current ? 'AND NOT EXISTS (SELECT 1 FROM authority_requests s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id)' : ''}
        ORDER BY r.seq LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    const items = [];
    for (const row of page.rows.slice(0, limit)) {
      items.push(requestDto(row, await loadStandingResponses(client, identity.tenantId, row.id), now));
    }
    return { items, limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Responses (Article 15(10))

export async function recordAuthorityResponse(pool, identity, packagingId, requestId, body, { now = new Date() } = {}) {
  const input = parseAuthorityResponse(body, { now });
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    await requireEvidence(client, identity.tenantId, input.evidenceId, packagingId);
    const request = await client.query(
      `SELECT r.received_on::text AS received_on,
              EXISTS (SELECT 1 FROM authority_requests s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id) AS superseded
         FROM authority_requests r WHERE r.tenant_id = $1 AND r.id = $2 AND r.packaging_id = $3`,
      [identity.tenantId, requestId, packagingId],
    );
    if (!request.rowCount) throw fail('CORRECTIVE_REQUEST_NOT_FOUND', 'No authority request with that identifier is recorded for this packaging.', 404);
    if (request.rows[0].superseded) {
      throw fail('CORRECTIVE_ALREADY_SUPERSEDED', 'That request has been corrected; record the response against the record that replaced it.', 409);
    }
    assertResponseNotBeforeReceipt(request.rows[0].received_on, input.respondedOn);
    if (input.supersedesId !== null) {
      const replaced = await client.query(
        `${REQUEST_CHAIN}
         SELECT 1 FROM authority_request_responses p WHERE p.tenant_id = $1 AND p.id = $3 AND p.request_id IN (SELECT id FROM chain)`,
        [identity.tenantId, requestId, input.supersedesId],
      );
      if (!replaced.rowCount) {
        throw fail('CORRECTIVE_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded response to the same request.');
      }
      const already = await client.query(
        'SELECT 1 FROM authority_request_responses WHERE tenant_id = $1 AND supersedes_id = $2',
        [identity.tenantId, input.supersedesId],
      );
      if (already.rowCount) {
        throw fail('CORRECTIVE_ALREADY_SUPERSEDED', 'That response has already been corrected; correct the record that replaced it.', 409);
      }
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO authority_request_responses (tenant_id, id, request_id, packaging_id, request_received_on, responded_on, completeness,
                                                delivery_form, response_languages, description, evidence_id, supersedes_id, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [identity.tenantId, id, requestId, packagingId, request.rows[0].received_on, input.respondedOn, input.completeness,
        input.deliveryForm, input.responseLanguages, input.description, input.evidenceId, input.supersedesId, identity.actorId],
    );
    await appendAudit(client, {
      action: input.supersedesId === null ? 'packaging.authority_response_recorded' : 'packaging.authority_response_corrected',
      entityType: 'authority_request_response', entityId: id,
      payload: {
        responseId: id, requestId, packagingId, respondedOn: input.respondedOn, completeness: input.completeness,
        deliveryForm: input.deliveryForm, supersedesId: input.supersedesId, hasEvidence: input.evidenceId !== null,
      },
    });
    const stored = await client.query(`SELECT ${RESPONSE_COLUMNS} FROM authority_request_responses p WHERE p.tenant_id = $1 AND p.id = $2`, [identity.tenantId, id]);
    return responseDto(stored.rows[0]);
  });
}

export async function listAuthorityResponses(pool, identity, packagingId, requestId, { limit, offset, current = false }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const request = await client.query('SELECT 1 FROM authority_requests WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3', [identity.tenantId, requestId, packagingId]);
    if (!request.rowCount) throw fail('CORRECTIVE_REQUEST_NOT_FOUND', 'No authority request with that identifier is recorded for this packaging.', 404);
    const page = await client.query(
      `${REQUEST_CHAIN}
       SELECT ${RESPONSE_COLUMNS} FROM authority_request_responses p
        WHERE p.tenant_id = $1 AND p.request_id IN (SELECT id FROM chain)
          ${current ? 'AND NOT EXISTS (SELECT 1 FROM authority_request_responses s WHERE s.tenant_id = p.tenant_id AND s.supersedes_id = p.id)' : ''}
        ORDER BY p.seq LIMIT $3 OFFSET $4`,
      [identity.tenantId, requestId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map(responseDto), limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Append-only enforcement at the route

// The refusal for PUT and DELETE on any collection of this register. A record is never changed or removed: the
// runtime principal holds no UPDATE and no DELETE on the four tables (052). A correction is a new record that names
// the one it replaces.
export function rejectCorrectiveRewrite() {
  return fail('CORRECTIVE_RECORD_IMMUTABLE', 'A recorded entry is not changed or removed; a correction is recorded as a new entry that names the entry it replaces.', 405);
}
