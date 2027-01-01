// SPDX-License-Identifier: Apache-2.0
//
// What a dossier of schema 2.0.0 to 2.4.0 must contain. Used by the builder (a snapshot that does not fit is refused, not
// rendered) and by the verifier (an archive whose dossier.json does not fit is not valid).
//
// Required: the schema version, a known locale, the organization, a time, the audit verification, the kinds of
// subjects used, and for every result and gap a valid subject. Checked when present: the effect of a result
// (`binding` or `informational`), the `legacy` block of a packaging, the format of the package of each rule.

import {
  EFFECTS, KNOWN_SUBJECT_KINDS, LEGACY_PACKAGING_FIELDS, OUTCOMES, PACKAGING_SUBJECT_KINDS, RULE_PACKAGE_FORMATS,
  subjectFields, subjectProblem,
} from './subjects.mjs';
import { LOCALES } from './catalog.mjs';

export const SCHEMA_VERSION_2 = '2.0.0';
// 2.1.0 is 2.0.0 with the section `operatorRecords`. A review with records is written in it, so that a verifier that does not draw the section
// refuses the version by name instead of reporting a PDF it cannot reproduce. A review without records stays 2.0.0.
export const SCHEMA_VERSION_2_RECORDS = '2.1.0';
// 2.2.0 holds records as 2.1.0 does; its PDF names the fields of a record and what the record points at (`references`, taken at the freeze).
export const SCHEMA_VERSION_2_NAMED = '2.2.0';
// 2.3.0 holds `subjectNames`, the names of the operators its results and gaps are about; with or without records.
export const SCHEMA_VERSION_2_SUBJECTS = '2.3.0';
// 2.4.0 is the version of every review frozen from 2.6.0 on, with or without records and subject names; its PDF words kinds, outcomes and states.
export const SCHEMA_VERSION_2_LABELS = '2.4.0';
export const SCHEMA_VERSIONS_2 = Object.freeze([SCHEMA_VERSION_2, SCHEMA_VERSION_2_RECORDS, SCHEMA_VERSION_2_NAMED, SCHEMA_VERSION_2_SUBJECTS, SCHEMA_VERSION_2_LABELS]);
/** The versions whose PDF draws names and labels. */
export const drawsNames = (version) => version === SCHEMA_VERSION_2_NAMED || version === SCHEMA_VERSION_2_SUBJECTS || version === SCHEMA_VERSION_2_LABELS;
const RECORD_SCHEMAS = new Set([SCHEMA_VERSION_2_RECORDS, SCHEMA_VERSION_2_NAMED]);
export const isSchema2 = (version) => SCHEMA_VERSIONS_2.includes(version);

// Limits on the text that is drawn into the PDF. A name of 200 kB without a space made the layout of the PDF run for minutes; the limits are
// checked before anything is drawn, by the builder and by the verifier alike.
export const FIELD_LIMITS = Object.freeze({ organizationName: 300, disclaimer: 4000, identifier: 256, warningMessage: 2000 });
const tooLong = (value, limit) => typeof value === 'string' && value.length > limit;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value !== '';

// The records of the operator (registers attached to the review): statements, not results. One that carries an outcome, a rule or a gap would be a result in
// disguise and is refused. Present only when there is at least one.
const RESULT_KEYS = ['outcome', 'ruleId', 'ruleVersion', 'effect', 'status'];
function checkOperatorRecords(records, named, problem) {
  if (!Array.isArray(records) || records.length === 0) { problem('DOSSIER_ARRAY', 'operatorRecords must be a non-empty array when present.'); return; }
  const seen = new Set();
  records.forEach((item, index) => {
    const where = `operatorRecords[${index}]`;
    if (!isObject(item) || !isText(item.register) || !isText(item.title) || !isObject(item.record) || !isText(item.record.id)) { problem('RECORD_INVALID', `${where} must have a register, a title and a record with an id.`); return; }
    if ([item.register, item.title, item.record.id].some((value) => tooLong(value, FIELD_LIMITS.identifier))) problem('FIELD_TOO_LONG', `${where}: an identifier or title is longer than ${FIELD_LIMITS.identifier} characters.`);
    if (Object.values(item.record).some((value) => tooLong(value, FIELD_LIMITS.warningMessage))) problem('FIELD_TOO_LONG', `${where}: a field is longer than ${FIELD_LIMITS.warningMessage} characters.`);
    if (RESULT_KEYS.some((key) => key in item || key in item.record)) problem('RECORD_NOT_A_RESULT', `${where}: a record of the operator carries no rule, outcome, effect or status.`);
    if (item.references !== undefined) {
      if (!named) problem('DOSSIER_SCHEMA_VERSION', `${where}: references belong to schema ${SCHEMA_VERSION_2_NAMED}.`);
      else if (!isObject(item.references) || Object.values(item.references).some((value) => !isText(value))) problem('RECORD_INVALID', `${where}: references must map an identifier to a name.`);
      else if (Object.values(item.references).some((value) => tooLong(value, FIELD_LIMITS.warningMessage))) problem('FIELD_TOO_LONG', `${where}: a referenced name is longer than ${FIELD_LIMITS.warningMessage} characters.`);
    }
    const key = `${item.register}\u001f${item.record.id}`;
    if (seen.has(key)) problem('RECORD_ID_DUPLICATE', `${where}: the record occurs twice.`);
    seen.add(key);
  });
}

export function validateDossier2(dossier) {
  const problems = [];
  const warnings = [];
  const problem = (code, message) => problems.push({ code, message });
  if (!isObject(dossier)) {
    problem('DOSSIER_NOT_AN_OBJECT', 'dossier.json is not an object.');
    return { problems, warnings };
  }
  if (!isSchema2(dossier.schemaVersion)) problem('DOSSIER_SCHEMA_VERSION', `schemaVersion must be ${SCHEMA_VERSIONS_2.join(' or ')}.`);
  else if (dossier.schemaVersion !== SCHEMA_VERSION_2_SUBJECTS && dossier.schemaVersion !== SCHEMA_VERSION_2_LABELS && RECORD_SCHEMAS.has(dossier.schemaVersion) !== (dossier.operatorRecords !== undefined)) problem('DOSSIER_SCHEMA_VERSION', `operatorRecords belongs to schemas ${[...RECORD_SCHEMAS].join(' and ')}, and they hold it.`);
  if (dossier.schemaVersion !== SCHEMA_VERSION_2_LABELS && (dossier.schemaVersion === SCHEMA_VERSION_2_SUBJECTS) !== (dossier.subjectNames !== undefined)) problem('DOSSIER_SCHEMA_VERSION', `subjectNames belongs to schema ${SCHEMA_VERSION_2_SUBJECTS}, and schema ${SCHEMA_VERSION_2_SUBJECTS} holds it.`);
  if (dossier.subjectNames !== undefined && !(Array.isArray(dossier.subjectNames) && dossier.subjectNames.length > 0 && dossier.subjectNames.every((item) => isObject(item) && isText(item.id) && isText(item.name) && !tooLong(item.id, FIELD_LIMITS.identifier) && !tooLong(item.name, FIELD_LIMITS.warningMessage)))) problem('SUBJECT_NAMES_INVALID', 'subjectNames must be a non-empty list of an id and a name.');
  if (!LOCALES.includes(dossier.locale)) problem('DOSSIER_LOCALE', 'locale must be en, pl or de.');
  if (!isObject(dossier.organization) || !isText(dossier.organization.name)) problem('DOSSIER_ORGANIZATION', 'organization must be an object with a name.');
  if (tooLong(dossier.organization?.name, FIELD_LIMITS.organizationName)) problem('FIELD_TOO_LONG', `organization.name is longer than ${FIELD_LIMITS.organizationName} characters.`);
  if (tooLong(dossier.organization?.disclaimer, FIELD_LIMITS.disclaimer) || tooLong(dossier.disclaimer, FIELD_LIMITS.disclaimer)) problem('FIELD_TOO_LONG', `The disclaimer is longer than ${FIELD_LIMITS.disclaimer} characters.`);
  if (Array.isArray(dossier.historicalRuleWarnings) && dossier.historicalRuleWarnings.some((item) => tooLong(item?.message, FIELD_LIMITS.warningMessage))) problem('FIELD_TOO_LONG', `A historical rule warning is longer than ${FIELD_LIMITS.warningMessage} characters.`);
  const time = dossier.generatedAt ?? dossier.frozenAt;
  if (!isText(time) || Number.isNaN(Date.parse(time))) problem('DOSSIER_TIME', 'generatedAt (or frozenAt) must be a date.');
  if (!isObject(dossier.auditVerification) || dossier.auditVerification.valid !== true) problem('DOSSIER_AUDIT', 'auditVerification.valid must be true: a dossier is not frozen over a broken audit chain.');
  for (const field of ['assessments', 'gaps', 'evidence']) {
    if (!Array.isArray(dossier[field])) problem('DOSSIER_ARRAY', `${field} must be an array.`);
  }
  const assessments = Array.isArray(dossier.assessments) ? dossier.assessments : [];
  const gaps = Array.isArray(dossier.gaps) ? dossier.gaps : [];
  const warned = new Set();
  const checkSubject = (where, item) => {
    const parts = subjectFields(item?.subject);
    if (!parts) { problem('SUBJECT_MISSING', `${where} has no subject.`); return null; }
    const why = subjectProblem(item.subject);
    if (Object.values(item.subject).some((value) => tooLong(value, FIELD_LIMITS.identifier))) problem('FIELD_TOO_LONG', `${where}: a field of the subject is longer than ${FIELD_LIMITS.identifier} characters.`);
    if (why) problem('SUBJECT_INVALID', `${where}: ${why}.`);
    if (!KNOWN_SUBJECT_KINDS.includes(parts.kind) && !warned.has(parts.kind)) { warned.add(parts.kind); warnings.push({ code: 'SUBJECT_KIND_UNKNOWN', message: `The subject kind ${parts.kind} is not known to this verifier; its fields were not judged.` }); }
    return parts;
  };
  const checkPackaging = (where, item, parts) => {
    if (!parts) return;
    const own = item.packagingId ?? item.packaging_id ?? null;
    if (PACKAGING_SUBJECT_KINDS.includes(parts.kind)) {
      if (own !== parts.fields.packagingId) problem('SUBJECT_PACKAGING_MISMATCH', `${where}: the packaging of the result differs from the packaging of its subject.`);
    } else if (KNOWN_SUBJECT_KINDS.includes(parts.kind) && own !== null) {
      problem('SUBJECT_PACKAGING_MISMATCH', `${where}: a subject of kind ${parts.kind} is not about a packaging.`);
    }
  };
  const seenAssessments = new Set();
  assessments.forEach((item, index) => {
    const where = `assessments[${index}]`;
    if (!isObject(item)) { problem('RESULT_INVALID', `${where} is not an object.`); return; }
    if (!isText(item.id)) problem('RESULT_ID', `${where} has no id.`);
    else if (seenAssessments.has(item.id)) problem('RESULT_ID_DUPLICATE', `${where}: the id ${item.id} occurs twice.`);
    else seenAssessments.add(item.id);
    if (!isText(item.ruleId) || !isText(item.ruleVersion)) problem('RESULT_RULE', `${where} names no rule and version.`);
    if ([item.id, item.ruleId, item.ruleVersion, item.outcome].some((value) => tooLong(value, FIELD_LIMITS.identifier))) problem('FIELD_TOO_LONG', `${where}: an identifier is longer than ${FIELD_LIMITS.identifier} characters.`);
    if (!OUTCOMES.includes(item.outcome)) problem('RESULT_OUTCOME', `${where}: outcome must be one of ${OUTCOMES.join(', ')}.`);
    if (item.effect !== undefined && !EFFECTS.includes(item.effect)) problem('RESULT_EFFECT', `${where}: effect must be binding or informational when present.`);
    if (item.ruleStanding !== undefined && item.ruleStanding !== 'in_force' && item.ruleStanding !== 'historical') problem('RESULT_STANDING', `${where}: ruleStanding must be in_force or historical when present.`);
    checkPackaging(where, item, checkSubject(where, item));
  });
  const seenGaps = new Set();
  gaps.forEach((item, index) => {
    const where = `gaps[${index}]`;
    if (!isObject(item)) { problem('GAP_INVALID', `${where} is not an object.`); return; }
    if (!isText(item.id)) problem('GAP_ID', `${where} has no id.`);
    else if (seenGaps.has(item.id)) problem('GAP_ID_DUPLICATE', `${where}: the id ${item.id} occurs twice.`);
    else seenGaps.add(item.id);
    if (!isText(item.status)) problem('GAP_STATUS', `${where} has no status.`);
    if ([item.id, item.status, item.ruleId ?? item.rule_id, item.ruleVersion ?? item.rule_version].some((value) => tooLong(value, FIELD_LIMITS.identifier))) problem('FIELD_TOO_LONG', `${where}: an identifier is longer than ${FIELD_LIMITS.identifier} characters.`);
    if (!isText(item.ruleId ?? item.rule_id)) problem('GAP_RULE', `${where} names no rule.`);
    checkPackaging(where, item, checkSubject(where, item));
  });
  const used = [...new Set([...assessments, ...gaps].map((item) => item?.subject?.kind).filter((kind) => typeof kind === 'string'))].sort();
  const listed = dossier.subjectKinds;
  if (!Array.isArray(listed) || listed.length !== used.length || listed.some((kind, index) => kind !== used[index])) {
    problem('SUBJECT_KINDS', `subjectKinds must list exactly the kinds used (${used.join(', ') || 'none'}), sorted.`);
  }
  if (dossier.packaging !== undefined) {
    if (!Array.isArray(dossier.packaging)) problem('DOSSIER_ARRAY', 'packaging must be an array.');
    else dossier.packaging.forEach((item, index) => {
      if (item?.legacy === undefined) return;
      const keys = isObject(item.legacy) ? Object.keys(item.legacy).sort() : null;
      if (!keys || keys.some((key) => !LEGACY_PACKAGING_FIELDS.includes(key))) problem('PACKAGING_LEGACY', `packaging[${index}].legacy may hold only ${LEGACY_PACKAGING_FIELDS.join(', ')}.`);
    });
  }
  if (dossier.rules !== undefined) {
    if (!Array.isArray(dossier.rules)) problem('DOSSIER_ARRAY', 'rules must be an array.');
    else dossier.rules.forEach((item, index) => {
      if (item?.packageFormat !== undefined && !RULE_PACKAGE_FORMATS.includes(item.packageFormat)) problem('RULE_PACKAGE_FORMAT', `rules[${index}].packageFormat must be one of ${RULE_PACKAGE_FORMATS.join(', ')} when present.`);
    });
  }
  if (dossier.operatorRecords !== undefined) checkOperatorRecords(dossier.operatorRecords, drawsNames(dossier.schemaVersion), problem);
  return { problems, warnings };
}
