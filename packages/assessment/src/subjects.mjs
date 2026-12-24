// SPDX-License-Identifier: Apache-2.0
//
// What a result is about.
//
// A verdict of a rule is about a subject. Until 2.0.0 the subject was always one packaging; an obligation of a producer in one Member State
// (registration, the annual report) was judged once for every packaging of that producer and gave the same finding many times. A subject
// names what the obligation is about, so that it is judged, and found wanting, once.
//
// The list of kinds is closed in a release and is extended in a compatible release: a client of the API must accept a kind it does not know.
// A kind without a rule does not exist.

export const SUBJECT_KIND_FIELDS = Object.freeze({
  packaging: Object.freeze(['packagingId']),
  packaging_market: Object.freeze(['packagingId', 'country']),
  operator: Object.freeze(['operatorId']),
  operator_market: Object.freeze(['operatorId', 'country']),
  operator_market_year: Object.freeze(['operatorId', 'country', 'year']),
  plant_year: Object.freeze(['operatorId', 'plantCode', 'year']),
});
export const SUBJECT_KINDS = Object.freeze(Object.keys(SUBJECT_KIND_FIELDS));
export const DEFAULT_SUBJECT_KIND = 'packaging';
/** The kinds whose subject is (a packaging, and so) a row of `packaging`: the result carries `packaging_id`. */
export const PACKAGING_SUBJECT_KINDS = Object.freeze(['packaging', 'packaging_market']);
/** The separator of the key: U+001F, which a packaging identifier and a plant code may not contain (the database refuses it too). */
export const SUBJECT_KEY_SEPARATOR = '\u001f';

const COUNTRY = /^[A-Z]{2}$/u;
const YEAR = /^[0-9]{4}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Why a subject is not valid for its kind, or null. The same rules as `openppwr_subject_is_valid` in the database. */
export function subjectProblem(kind, subject) {
  const fields = SUBJECT_KIND_FIELDS[kind];
  if (!fields) return `unknown subject kind ${String(kind)}`;
  if (subject === null || typeof subject !== 'object' || Array.isArray(subject)) return 'the subject must be an object';
  const keys = Object.keys(subject).sort();
  const expected = [...fields].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) return `the subject of kind ${kind} has exactly the fields ${fields.join(', ')}`;
  for (const field of fields) {
    const value = subject[field];
    if (field === 'country' && !(typeof value === 'string' && COUNTRY.test(value))) return 'country must be two capital letters';
    if (field === 'year' && !(Number.isInteger(value) && YEAR.test(String(value)))) return 'year must be a four digit number';
    if (field === 'operatorId' && !(typeof value === 'string' && UUID.test(value))) return 'operatorId must be a lower case UUID';
    if ((field === 'packagingId' || field === 'plantCode') && !(typeof value === 'string' && value.length > 0 && !value.includes(SUBJECT_KEY_SEPARATOR))) return `${field} must be a text without U+001F`;
  }
  return null;
}

export function isValidSubject(kind, subject) { return subjectProblem(kind, subject) === null; }

/** The key of a subject: its fields in the fixed order of its kind, joined by U+001F. For a packaging it is the packaging identifier. */
export function subjectKey(kind, subject) {
  const problem = subjectProblem(kind, subject);
  if (problem) throw Object.assign(new TypeError(`Invalid subject: ${problem}.`), { code: 'SUBJECT_INVALID' });
  return SUBJECT_KIND_FIELDS[kind].map((field) => String(subject[field])).join(SUBJECT_KEY_SEPARATOR);
}

/** The subject of a key: the inverse of `subjectKey`. Returns null for a key that does not fit the kind. */
export function subjectOfKey(kind, key) {
  const fields = SUBJECT_KIND_FIELDS[kind];
  if (!fields || typeof key !== 'string') return null;
  const parts = key.split(SUBJECT_KEY_SEPARATOR);
  if (parts.length !== fields.length) return null;
  const subject = {};
  fields.forEach((field, index) => { subject[field] = field === 'year' ? Number(parts[index]) : parts[index]; });
  return isValidSubject(kind, subject) ? subject : null;
}

/** The country of a subject, or null when its kind has none. A rule's `applicability.countries` is compared with this country. */
export function subjectCountry(subject) {
  return subject && typeof subject.country === 'string' ? subject.country : null;
}

/** The identifier of the packaging a subject is about, or null for a kind that is not about a packaging. */
export function subjectPackagingId(kind, subject) {
  return PACKAGING_SUBJECT_KINDS.includes(kind) ? subject.packagingId : null;
}
