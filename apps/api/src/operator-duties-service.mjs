// Write and read paths for the operator verification register (migration 054) and the packaging change log
// (migration 055).
//
// Regulation (EU) 2025/40, as read from the official text:
//
//   Article 18(2)   before placing packaging on the market an importer ensures items (a) to (d).
//   Article 19(2)   before making packaging available a distributor verifies items (a) to (c).
//   Article 15(4)   a manufacturer takes changes in design, characteristics and reference standards into account and,
//                   where it finds that conformity could be affected, carries out a re-assessment.
//
// Properties this file holds, each with a negative control in `test/operator-duties.test.mjs`:
//
//   * The kind of verification must belong to the role of the operator, and the refusal names the letter of the
//     provision. The database holds the same rule as a CHECK; the API refuses first so a caller gets a code that says
//     which list applies, not a constraint name.
//   * A change recorded as one that may affect conformity cannot be recorded as needing no re-assessment. The refusal
//     is its own code and happens before the CHECK.
//   * Missing data is null, never 0 and never false. The two findings of a change entry are required and strictly
//     boolean: a missing one is a refusal, not a silent `false`, because "no finding" and "finding: no" are different
//     facts. An unlinked re-assessment and an absent evidence file are null.
//   * A correction names a record of the same packaging, and for a verification of the same operator and the same
//     kind, so a record of one check cannot be corrected into another. Checked here and again by the database.
//   * Everything is append-only; PUT and DELETE on a collection answer with an explicit refusal.
//   * The tenant comes from the verified identity. An unknown field, `tenantId` included, is refused.
//   * Nothing here decides conformity. A verification states what an operator checked and what it found; a change
//     entry states the manufacturer's own finding. Whether either was right or sufficient is not asked.
//   * The audit chain is immutable, so audit payloads carry identifiers, enumerations and dates, never free text.
//
// Error convention: as in `corrective-measures-service.mjs`.

import { randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { assertEvidenceBelongs } from './evidence-scope.mjs';

export const OPERATOR_ROLES = Object.freeze(['importer', 'distributor']);
export const OUTCOMES = Object.freeze(['confirmed', 'not_confirmed']);
export const CHANGE_KINDS = Object.freeze(['design', 'characteristics', 'harmonised_standard', 'common_specification', 'other_technical_specification']);

// The lists differ and only labelling shares a subject. Each kind carries the letter of the provision, which is what
// the refusal quotes.
export const KINDS_BY_ROLE = Object.freeze({
  importer: Object.freeze([
    'art_18_2_a_assessment_and_documentation', 'art_18_2_b_labelling', 'art_18_2_c_accompanying_documents', 'art_18_2_d_manufacturer_marking',
  ]),
  distributor: Object.freeze([
    'art_19_2_a_producer_registered', 'art_19_2_b_labelling', 'art_19_2_c_manufacturer_and_importer_marking',
  ]),
});
export const VERIFICATION_KINDS = Object.freeze([...KINDS_BY_ROLE.importer, ...KINDS_BY_ROLE.distributor]);

// "Article 18(2)(a)" from `art_18_2_a_...`: the citation a refusal can quote.
export function citationOf(kind) {
  const match = /^art_(\d+)_(\d+)_([a-d])_/u.exec(kind);
  return match === null ? null : `Article ${match[1]}(${match[2]})(${match[3]})`;
}

// ---------------------------------------------------------------------------------------------------
// Errors

function fail(code, message, status = 422) {
  return Object.assign(new Error(message), { code, status });
}

function notFound() {
  return fail('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
}

const SUPERSEDE_ONCE_CONSTRAINTS = ['operator_verifications_supersedes_once', 'packaging_change_log_supersedes_once'];

// A refusal the database can still produce when a concurrent request overtakes a pre-check, translated into the code
// the pre-check would have raised. Anything not listed is rethrown and surfaces as INTERNAL_ERROR.
function translateDatabaseError(error) {
  if (error?.code === '23505' && SUPERSEDE_ONCE_CONSTRAINTS.includes(error.constraint)) {
    return fail('OPERATOR_DUTY_ALREADY_SUPERSEDED', 'The record named in "supersedesId" is already replaced by another record.', 409);
  }
  if (error?.code === '23514') {
    return fail('OPERATOR_DUTY_RECORD_SHAPE_INVALID', 'The values of the request do not form a record the register accepts.');
  }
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
// Input reading. Strict by design: an unknown field is refused rather than ignored.

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const EARLIEST_DATE = '2000-01-01';
const LATEST_DATE = '2100-12-31';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// Control characters, and the bidirectional overrides that make a text display as something it is not.
const FORBIDDEN_CHARACTERS = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;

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
      throw fail('OPERATOR_DUTY_FIELD_UNKNOWN', `Field "${shown}" is not accepted by this endpoint.`);
    }
  }
}

const present = (input, field) => !(input[field] === undefined || input[field] === null || input[field] === '');
const required = (field) => fail('OPERATOR_DUTY_FIELD_REQUIRED', `Field "${field}" is required.`);

function readText(input, field, { required: mustHave = false, max, multiline = false } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string') throw fail('OPERATOR_DUTY_FIELD_INVALID', `Field "${field}" must be text.`);
  const value = (multiline ? raw.replace(/\r\n?/gu, '\n') : raw).normalize('NFC').trim();
  if (value === '') {
    if (mustHave) throw required(field);
    return null;
  }
  if (value.length > max) throw fail('OPERATOR_DUTY_FIELD_INVALID', `Field "${field}" is longer than ${max} characters.`);
  if (FORBIDDEN_CHARACTERS.test(multiline ? value.replace(/[\n\t]/gu, '') : value)) {
    throw fail('OPERATOR_DUTY_FIELD_INVALID', `Field "${field}" contains characters that are not allowed.`);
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
    throw fail('OPERATOR_DUTY_FIELD_INVALID', `Field "${field}" is not one of the permitted values.`);
  }
  return raw;
}

function readUuid(input, field, { required: mustHave = false } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) throw fail('OPERATOR_DUTY_FIELD_INVALID', `Field "${field}" must be an identifier.`);
  return raw.toLowerCase();
}

// Never coerced: the string "false" is not false and 0 is not false. Absent and null both mean "not stated".
function readBoolean(input, field, { required: mustHave = false } = {}) {
  const raw = input[field];
  if (raw === undefined || raw === null) {
    if (mustHave) throw required(field);
    return null;
  }
  if (typeof raw !== 'boolean') throw fail('OPERATOR_DUTY_FIELD_INVALID', `Field "${field}" must be true or false.`);
  return raw;
}

function parseIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  // Round-trip: a date the calendar does not have (30 February) parses in some engines and shifts to the next month.
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return parsed;
}

function readDate(input, field, { required: mustHave = false, now = new Date() } = {}) {
  if (!present(input, field)) {
    if (mustHave) throw required(field);
    return null;
  }
  const raw = input[field];
  if (parseIsoDate(raw) === null || raw < EARLIEST_DATE || raw > LATEST_DATE) {
    throw fail('OPERATOR_DUTY_DATE_INVALID', `Field "${field}" must be a calendar date between ${EARLIEST_DATE} and ${LATEST_DATE} written YYYY-MM-DD.`);
  }
  // Both registers record something that HAPPENED; a future date is an intention or a typo and the register cannot tell which.
  if (raw > now.toISOString().slice(0, 10)) {
    throw fail('OPERATOR_DUTY_DATE_IN_FUTURE', `Field "${field}" is a date in the future.`);
  }
  return raw;
}

// ---------------------------------------------------------------------------------------------------
// Parsing a request into the values the SQL needs

const VERIFICATION_FIELDS = ['operatorId', 'operatorRole', 'verificationKind', 'verifiedOn', 'outcome', 'evidenceId', 'supersedesId'];

export function parseOperatorVerification(body, { now = new Date() } = {}) {
  const input = readObject(body);
  rejectUnknownFields(input, VERIFICATION_FIELDS);
  const operatorRole = readEnum(input, 'operatorRole', OPERATOR_ROLES, { required: true });
  const verificationKind = readEnum(input, 'verificationKind', VERIFICATION_KINDS, { required: true });
  // Checked before anything touches the database: the two lists are not interchangeable, and the message says which
  // provision the kind belongs to so the caller can see whether the role or the kind is the wrong one.
  if (!KINDS_BY_ROLE[operatorRole].includes(verificationKind)) {
    const own = operatorRole === 'importer' ? 'Article 18(2)(a) to (d)' : 'Article 19(2)(a) to (c)';
    throw fail(
      'OPERATOR_DUTY_KIND_ROLE_MISMATCH',
      `Field "verificationKind" is a verification under ${citationOf(verificationKind)}, which is not one of the verifications of the role "${operatorRole}" (${own}).`,
    );
  }
  return {
    operatorId: readUuid(input, 'operatorId', { required: true }),
    operatorRole,
    verificationKind,
    verifiedOn: readDate(input, 'verifiedOn', { required: true, now }),
    outcome: readEnum(input, 'outcome', OUTCOMES, { required: true }),
    evidenceId: readUuid(input, 'evidenceId'),
    supersedesId: readUuid(input, 'supersedesId'),
  };
}

const CHANGE_FIELDS = ['changedAt', 'changeKind', 'changeDescription', 'conformityMayBeAffected', 'reassessmentRequired',
  'reassessmentAssessmentId', 'supersedesId'];

export function parseChangeLogEntry(body, { now = new Date() } = {}) {
  const input = readObject(body);
  rejectUnknownFields(input, CHANGE_FIELDS);
  const changedAt = readDate(input, 'changedAt', { required: true, now });
  const changeKind = readEnum(input, 'changeKind', CHANGE_KINDS, { required: true });
  const changeDescription = readText(input, 'changeDescription', { required: true, max: 4000, multiline: true });
  // Both findings are required: the manufacturer's finding is a statement, and silence is not "no".
  const conformityMayBeAffected = readBoolean(input, 'conformityMayBeAffected', { required: true });
  const reassessmentRequired = readBoolean(input, 'reassessmentRequired', { required: true });
  const reassessmentAssessmentId = readUuid(input, 'reassessmentAssessmentId');
  // Article 15(4): where the manufacturer finds that conformity could be affected, a re-assessment "shall" be carried out.
  if (conformityMayBeAffected && !reassessmentRequired) {
    throw fail('OPERATOR_DUTY_REASSESSMENT_REQUIRED', 'Field "reassessmentRequired" is false while "conformityMayBeAffected" is true; Article 15(4) requires a re-assessment after such a finding.');
  }
  if (reassessmentAssessmentId !== null && !reassessmentRequired) {
    throw fail('OPERATOR_DUTY_LINK_NEEDS_REQUIREMENT', 'Field "reassessmentAssessmentId" is set while "reassessmentRequired" is false; a re-assessment is linked only where one is required.');
  }
  return {
    changedAt, changeKind, changeDescription, conformityMayBeAffected, reassessmentRequired, reassessmentAssessmentId,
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

// ---------------------------------------------------------------------------------------------------
// Operator verifications (Article 18(2) and Article 19(2))

const VERIFICATION_COLUMNS = `v.id, v.seq, v.packaging_id, v.operator_id, v.operator_role, v.verification_kind,
  v.verified_on::text AS verified_on, v.outcome, v.evidence_id, v.supersedes_id, v.recorded_by, v.created_at,
  EXISTS (SELECT 1 FROM operator_verifications s WHERE s.tenant_id = v.tenant_id AND s.supersedes_id = v.id) AS superseded`;

function verificationDto(row) {
  return {
    id: row.id, packagingId: row.packaging_id, operatorId: row.operator_id, operatorRole: row.operator_role,
    verificationKind: row.verification_kind, provision: citationOf(row.verification_kind), verifiedOn: row.verified_on,
    outcome: row.outcome, evidenceId: row.evidence_id, supersedesId: row.supersedes_id, superseded: row.superseded === true,
    recordedBy: row.recorded_by, createdAt: row.created_at,
  };
}

export async function recordOperatorVerification(pool, identity, packagingId, body, { now = new Date() } = {}) {
  const input = parseOperatorVerification(body, { now });
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    await requireEvidence(client, identity.tenantId, input.evidenceId, packagingId);
    // The party must hold the role it is recorded under. An operator that does not exist and one that does not hold
    // the role are the same refusal: the caller learns nothing about operators it could not otherwise see.
    const held = await client.query(
      'SELECT 1 FROM economic_operator_roles WHERE tenant_id = $1 AND operator_id = $2 AND role = $3',
      [identity.tenantId, input.operatorId, input.operatorRole],
    );
    if (!held.rowCount) {
      throw fail('OPERATOR_DUTY_ROLE_NOT_HELD', `Field "operatorId" names a party that does not hold the role "${input.operatorRole}" in this tenant.`);
    }
    if (input.supersedesId !== null) {
      const replaced = await client.query(
        `SELECT 1 FROM operator_verifications
          WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3 AND operator_id = $4 AND verification_kind = $5`,
        [identity.tenantId, input.supersedesId, packagingId, input.operatorId, input.verificationKind],
      );
      if (!replaced.rowCount) {
        throw fail('OPERATOR_DUTY_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded verification of the same packaging, operator and kind.');
      }
      const already = await client.query('SELECT 1 FROM operator_verifications WHERE tenant_id = $1 AND supersedes_id = $2', [identity.tenantId, input.supersedesId]);
      if (already.rowCount) {
        throw fail('OPERATOR_DUTY_ALREADY_SUPERSEDED', 'That verification has already been corrected; correct the record that replaced it.', 409);
      }
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO operator_verifications (tenant_id, id, packaging_id, operator_id, operator_role, verification_kind, verified_on,
                                           outcome, evidence_id, supersedes_id, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [identity.tenantId, id, packagingId, input.operatorId, input.operatorRole, input.verificationKind, input.verifiedOn,
        input.outcome, input.evidenceId, input.supersedesId, identity.actorId],
    );
    await appendAudit(client, {
      action: input.supersedesId === null ? 'packaging.operator_verification_recorded' : 'packaging.operator_verification_corrected',
      entityType: 'operator_verification', entityId: id,
      payload: {
        verificationId: id, packagingId, operatorId: input.operatorId, operatorRole: input.operatorRole,
        verificationKind: input.verificationKind, verifiedOn: input.verifiedOn, outcome: input.outcome,
        supersedesId: input.supersedesId, hasEvidence: input.evidenceId !== null,
      },
    });
    const stored = await client.query(`SELECT ${VERIFICATION_COLUMNS} FROM operator_verifications v WHERE v.tenant_id = $1 AND v.id = $2`, [identity.tenantId, id]);
    return verificationDto(stored.rows[0]);
  });
}

export async function listOperatorVerifications(pool, identity, packagingId, { limit, offset, current = false }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const page = await client.query(
      `SELECT ${VERIFICATION_COLUMNS} FROM operator_verifications v
        WHERE v.tenant_id = $1 AND v.packaging_id = $2
          ${current ? 'AND NOT EXISTS (SELECT 1 FROM operator_verifications s WHERE s.tenant_id = v.tenant_id AND s.supersedes_id = v.id)' : ''}
        ORDER BY v.seq LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map(verificationDto), limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Packaging change log (Article 15(4))

const CHANGE_COLUMNS = `l.id, l.seq, l.packaging_id, l.changed_at::text AS changed_at, l.change_kind, l.change_description,
  l.conformity_may_be_affected, l.reassessment_required, l.reassessment_assessment_id, l.supersedes_id, l.recorded_by, l.created_at,
  EXISTS (SELECT 1 FROM packaging_change_log s WHERE s.tenant_id = l.tenant_id AND s.supersedes_id = l.id) AS superseded`;

function changeDto(row) {
  return {
    id: row.id, packagingId: row.packaging_id, changedAt: row.changed_at, changeKind: row.change_kind,
    changeDescription: row.change_description, conformityMayBeAffected: row.conformity_may_be_affected,
    reassessmentRequired: row.reassessment_required,
    // Null until a re-assessment is linked; a required re-assessment without a link reads "not linked yet", not "not done".
    reassessmentAssessmentId: row.reassessment_assessment_id ?? null,
    supersedesId: row.supersedes_id, superseded: row.superseded === true, recordedBy: row.recorded_by, createdAt: row.created_at,
  };
}

export async function recordChangeLogEntry(pool, identity, packagingId, body, { now = new Date() } = {}) {
  const input = parseChangeLogEntry(body, { now });
  return writeTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    if (input.reassessmentAssessmentId !== null) {
      const assessment = await client.query(
        'SELECT 1 FROM assessments WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3',
        [identity.tenantId, input.reassessmentAssessmentId, packagingId],
      );
      if (!assessment.rowCount) {
        throw fail('OPERATOR_DUTY_ASSESSMENT_MISMATCH', 'Field "reassessmentAssessmentId" does not name an assessment of this packaging.');
      }
    }
    if (input.supersedesId !== null) {
      const replaced = await client.query(
        'SELECT 1 FROM packaging_change_log WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3',
        [identity.tenantId, input.supersedesId, packagingId],
      );
      if (!replaced.rowCount) {
        throw fail('OPERATOR_DUTY_SUPERSEDES_MISMATCH', 'Field "supersedesId" does not name a recorded change entry of the same packaging.');
      }
      const already = await client.query('SELECT 1 FROM packaging_change_log WHERE tenant_id = $1 AND supersedes_id = $2', [identity.tenantId, input.supersedesId]);
      if (already.rowCount) {
        throw fail('OPERATOR_DUTY_ALREADY_SUPERSEDED', 'That change entry has already been corrected; correct the record that replaced it.', 409);
      }
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO packaging_change_log (tenant_id, id, packaging_id, changed_at, change_kind, change_description, conformity_may_be_affected,
                                         reassessment_required, reassessment_assessment_id, recorded_by, supersedes_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [identity.tenantId, id, packagingId, input.changedAt, input.changeKind, input.changeDescription, input.conformityMayBeAffected,
        input.reassessmentRequired, input.reassessmentAssessmentId, identity.actorId, input.supersedesId],
    );
    // Identifiers, enumerations, booleans and dates; never the words of the description, which are free text.
    await appendAudit(client, {
      action: input.supersedesId === null ? 'packaging.change_log_entry_recorded' : 'packaging.change_log_entry_corrected',
      entityType: 'packaging_change_log_entry', entityId: id,
      payload: {
        entryId: id, packagingId, changedAt: input.changedAt, changeKind: input.changeKind,
        conformityMayBeAffected: input.conformityMayBeAffected, reassessmentRequired: input.reassessmentRequired,
        reassessmentAssessmentId: input.reassessmentAssessmentId, supersedesId: input.supersedesId,
      },
    });
    const stored = await client.query(`SELECT ${CHANGE_COLUMNS} FROM packaging_change_log l WHERE l.tenant_id = $1 AND l.id = $2`, [identity.tenantId, id]);
    return changeDto(stored.rows[0]);
  });
}

export async function listChangeLogEntries(pool, identity, packagingId, { limit, offset, current = false }) {
  return withTenantTransaction(pool, identity, async (client) => {
    await requirePackaging(client, identity.tenantId, packagingId);
    const page = await client.query(
      `SELECT ${CHANGE_COLUMNS} FROM packaging_change_log l
        WHERE l.tenant_id = $1 AND l.packaging_id = $2
          ${current ? 'AND NOT EXISTS (SELECT 1 FROM packaging_change_log s WHERE s.tenant_id = l.tenant_id AND s.supersedes_id = l.id)' : ''}
        ORDER BY l.seq LIMIT $3 OFFSET $4`,
      [identity.tenantId, packagingId, limit + 1, offset],
    );
    return { items: page.rows.slice(0, limit).map(changeDto), limit, offset, hasMore: page.rows.length > limit };
  });
}

// ---------------------------------------------------------------------------------------------------
// Append-only enforcement at the route

// The refusal for PUT and DELETE on a collection of either register. The runtime principal holds no UPDATE and no
// DELETE on the tables (054, 055); a correction is a new record that names the one it replaces.
export function rejectOperatorDutyRewrite() {
  return fail('OPERATOR_DUTY_RECORD_IMMUTABLE', 'A recorded entry is not changed or removed; a correction is recorded as a new entry that names the entry it replaces.', 405);
}
