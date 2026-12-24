// SPDX-License-Identifier: Apache-2.0
//
// The subjects of schema 2, as the dossier reads them.
//
// A result and a gap of schema 2 are about a subject: `{ kind, ...fields }`. The kinds and their fields are the
// ones of `@openppwr/assessment` (a test pins the two tables to each other). This package does not depend on that
// one, so the table is repeated here, and it is deliberately the smallest thing a verifier needs: the fields of a
// kind and the shape of each field. A kind this table does not know is not an error (the list of kinds grows in
// compatible releases); it is reported as a warning and its fields are not judged.

export const SUBJECT_KIND_FIELDS = Object.freeze({
  packaging: Object.freeze(['packagingId']),
  packaging_market: Object.freeze(['packagingId', 'country']),
  operator: Object.freeze(['operatorId']),
  operator_market: Object.freeze(['operatorId', 'country']),
  operator_market_year: Object.freeze(['operatorId', 'country', 'year']),
  plant_year: Object.freeze(['operatorId', 'plantCode', 'year']),
});
export const KNOWN_SUBJECT_KINDS = Object.freeze(Object.keys(SUBJECT_KIND_FIELDS));
/** The kinds whose subject is a packaging: the result then also carries `packagingId`, equal to the one in the subject. */
export const PACKAGING_SUBJECT_KINDS = Object.freeze(['packaging', 'packaging_market']);
export const OUTCOMES = Object.freeze(['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE']);
export const EFFECTS = Object.freeze(['binding', 'informational']);
export const RULE_PACKAGE_FORMATS = Object.freeze(['rule-package-1', 'rule-package-2']);
export const LEGACY_PACKAGING_FIELDS = Object.freeze(['country', 'packagingType', 'recycledContentPct']);

const SEPARATOR = '\u001f';
const COUNTRY = /^[A-Z]{2}$/u;
const YEAR = /^[0-9]{4}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The fields of a subject without its kind, or null when `subject` is not an object with a text `kind`. */
export function subjectFields(subject) {
  if (!isObject(subject) || typeof subject.kind !== 'string' || subject.kind === '') return null;
  const { kind, ...fields } = subject;
  return { kind, fields };
}

/** Why a subject (with its `kind` inside) is not valid, or null. A kind that is not in the table is not a problem here. */
export function subjectProblem(subject) {
  const parts = subjectFields(subject);
  if (!parts) return 'the subject must be an object with a kind';
  const expected = SUBJECT_KIND_FIELDS[parts.kind];
  if (!expected) return null;
  const keys = Object.keys(parts.fields).sort();
  const wanted = [...expected].sort();
  if (keys.length !== wanted.length || keys.some((key, index) => key !== wanted[index])) return `the subject of kind ${parts.kind} has exactly the fields ${expected.join(', ')}`;
  for (const field of expected) {
    const value = parts.fields[field];
    if (field === 'country' && !(typeof value === 'string' && COUNTRY.test(value))) return 'country must be two capital letters';
    if (field === 'year' && !(Number.isInteger(value) && YEAR.test(String(value)))) return 'year must be a four digit number';
    if (field === 'operatorId' && !(typeof value === 'string' && UUID.test(value))) return 'operatorId must be a lower case UUID';
    if ((field === 'packagingId' || field === 'plantCode') && !(typeof value === 'string' && value.length > 0 && !value.includes(SEPARATOR))) return `${field} must be a text without U+001F`;
  }
  return null;
}

/** The fields of a subject in the fixed order of its kind (sorted by name for a kind this table does not know). */
export function orderedFields(subject) {
  const parts = subjectFields(subject);
  if (!parts) return [];
  const order = SUBJECT_KIND_FIELDS[parts.kind] ?? Object.keys(parts.fields).sort();
  return order.filter((field) => field in parts.fields).map((field) => [field, parts.fields[field]]);
}

/** A key that names a subject: the kind and its fields in the order of the kind. */
export function subjectKey(subject) {
  return [subject?.kind, ...orderedFields(subject).map(([, value]) => String(value))].join(SEPARATOR);
}

/** The subject as one readable text: `packaging_market packagingId=P-1 country=DE`. */
export function describeSubject(subject) {
  return [subject?.kind ?? '?', ...orderedFields(subject).map(([field, value]) => `${field}=${value}`)].join(' ');
}
