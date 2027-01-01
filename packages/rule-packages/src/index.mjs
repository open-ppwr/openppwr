// Rule packages: the mechanism by which regulatory content enters the product without a code change.
//
// Until 1.0.0 the product carried exactly one rule, written as a literal INSERT in the installer, and
// both the assessment and the import service read it back with `LIMIT 1`. That is not a limitation of
// the data model — `rule_versions` has always been keyed on (tenant, rule_id, version) and `assessments`
// has always been keyed per rule — it is a limitation of the loading path: there was no way to get a
// second rule in, and no definition of what should happen once there was one.
//
// This module is that definition. It is deliberately content-free: it validates the shape of a package,
// establishes which rules are in force at a point in time, and verifies a signature when one is present.
// It does not contain any rule, any threshold, and any claim about what the regulation requires. Rule
// *content* is maintained outside this repository; the mechanism lives here so that a deployment which
// never buys maintained content still has a working, inspectable way to load rules of its own.

import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const RULE_PACKAGE_SCHEMA_VERSION = 'rule-package-1';
export const RULE_PACKAGE_SCHEMA_VERSION_2 = 'rule-package-2';
// Both formats are loadable. Format 1 is read as a package whose every rule has the subject kind `packaging`;
// format 2 states the subject kind of each rule. Format 2 is the format new content is written in.
export const SUPPORTED_RULE_PACKAGE_SCHEMA_VERSIONS = Object.freeze([RULE_PACKAGE_SCHEMA_VERSION, RULE_PACKAGE_SCHEMA_VERSION_2]);
export const CURRENT_RULE_PACKAGE_SCHEMA_VERSION = RULE_PACKAGE_SCHEMA_VERSION_2;

// What a rule is evaluated about. The list is closed in a release: a kind without a rule does not exist, and a new kind is
// a compatible change of the format that a reader must tolerate. The fields name the parts of the subject; `country` is a
// two letter upper case code and `year` a four digit calendar year.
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
// Kinds whose subject carries a country: `applicability.countries` is then compared with the country of the subject.
export const SUBJECT_KINDS_WITH_COUNTRY = Object.freeze(SUBJECT_KINDS.filter((kind) => SUBJECT_KIND_FIELDS[kind].includes('country')));

// The structural scope of format 2. `ecommerce` is a level the packaging record can hold (migration 042), so it is listed.
export const PACKAGING_LEVELS = Object.freeze(['sales', 'grouped', 'transport', 'ecommerce']);

export const RULE_LIFECYCLE_STATUSES = Object.freeze(['draft', 'approved', 'withdrawn']);

// Mirrors the operators the assessment engine implements. Kept here as well so that a package is
// rejected at load time rather than at evaluation time: a rule that cannot be evaluated must not reach
// the database, because from there it would fail on real packaging records and look like a data defect.
export const SUPPORTED_RULE_OPERATORS = Object.freeze(['eq', 'neq', 'gte', 'gt', 'lte', 'lt', 'includes']);

// Applicability conditions on the inputs of an assessment (`applicability.inputConditions`).
//
// A condition is data, not code: an input name, an operator from the closed list below and a literal. There is
// no expression language, no evaluation of strings and no reference to anything but the input of the one
// packaging being assessed. The operators are the ones a check may use, so a rule author learns one list.
//
// What a condition decides is deliberately three-valued, because the data it reads is. An input that is null,
// absent or empty is UNRESOLVED, and an unresolved condition never takes a rule out of scope: whether the
// rule applies is not known, so the rule is evaluated and answers UNKNOWN (the condition input must be in
// `requiredInputs`, which validation enforces, so the engine reports it as missing). NOT_APPLICABLE needs a
// positive finding that the condition does not hold. Anything that cannot be compared with certainty - a
// string where a boolean was expected, a non-number for `gte` - is unresolved too, never "does not hold":
// the only way to remove an obligation from a packaging is to know that it does not apply.
export const SUPPORTED_CONDITION_OPERATORS = SUPPORTED_RULE_OPERATORS;
export const APPLICABILITY_KEYS = Object.freeze(['countries', 'packagingTypes', 'inputConditions']);
export const APPLICABILITY_KEYS_FORMAT_2 = Object.freeze(['countries', 'packagingLevels', 'reusable', 'inputConditions']);

const PACKAGE_REQUIRED_FIELDS = Object.freeze(['schemaVersion', 'packageId', 'packageVersion', 'issuer', 'issuedAt', 'jurisdiction', 'rules']);
const RULE_REQUIRED_FIELDS = Object.freeze([
  'ruleId', 'version', 'sourceReference', 'legalBasis', 'publicationDate', 'effectiveFrom',
  'lifecycleStatus', 'reviewerStatus', 'requiredInputs', 'requiredEvidence', 'applicability', 'checks',
]);

function fail(code, message, detail = {}) {
  throw Object.assign(new Error(message), { code, ...detail });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value) {
  // Identifiers end up in a primary key, in audit payloads and in file names of exported dossiers, so
  // they are restricted rather than merely non-empty. Rejecting here costs one error message; rejecting
  // later costs a partially written package.
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return false;
  for (const character of value) {
    const ok = (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z')
      || (character >= '0' && character <= '9') || character === '-' || character === '_' || character === '.';
    if (!ok) return false;
  }
  return true;
}

function isCalendarDate(value) {
  if (typeof value !== 'string' || value.length !== 10) return false;
  if (value[4] !== '-' || value[7] !== '-') return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.valueOf())) return false;
  // Catches 2026-02-31, which Date rolls forward into March instead of rejecting.
  return parsed.toISOString().slice(0, 10) === value;
}

function isTimestamp(value) {
  return typeof value === 'string' && value.length >= 20 && !Number.isNaN(new Date(value).valueOf());
}

// Version ordering. Rule versions are written as dotted numeric strings ("1.0.0", "2026.09.1"), and a
// package maintained by calendar date sorts correctly under the same comparison as one maintained by
// semantic version, provided the segments are compared numerically. Segments that are not numeric fall
// back to string comparison so that a pre-release suffix orders below its release rather than throwing.
export function compareRuleVersions(left, right) {
  const a = String(left).split('.');
  const b = String(right).split('.');
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index] ?? '';
    const y = b[index] ?? '';
    if (x === y) continue;
    const xn = Number(x);
    const yn = Number(y);
    if (Number.isFinite(xn) && Number.isFinite(yn) && x !== '' && y !== '') return xn < yn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function validateLegalBasis(basis, ruleId) {
  if (!isPlainObject(basis)) fail('RULE_LEGAL_BASIS_MISSING', `Rule ${ruleId} has no legal basis.`, { ruleId });
  if (typeof basis.act !== 'string' || basis.act.trim().length === 0) {
    fail('RULE_LEGAL_BASIS_MISSING', `Rule ${ruleId} does not name the act it derives from.`, { ruleId });
  }
  if (typeof basis.article !== 'string' || basis.article.trim().length === 0) {
    // The article reference is mandatory and this is the point of the field. A rule whose origin cannot
    // be named is not reviewable, and the product's entire claim is that its output can be traced back
    // to something a person can read. A package that omits it is rejected rather than annotated.
    fail('RULE_LEGAL_BASIS_MISSING', `Rule ${ruleId} does not name the article it derives from.`, { ruleId });
  }
  return {
    act: basis.act.trim(),
    article: basis.article.trim(),
    ...(basis.paragraph === undefined || basis.paragraph === null ? {} : { paragraph: String(basis.paragraph).trim() }),
    ...(basis.url === undefined || basis.url === null ? {} : { url: String(basis.url).trim() }),
  };
}

function validateCheck(check, ruleId, seen) {
  if (!isPlainObject(check)) fail('RULE_CHECK_INVALID', `Rule ${ruleId} has a check that is not an object.`, { ruleId });
  for (const field of ['id', 'input', 'operator', 'explanationKey']) {
    if (typeof check[field] !== 'string' || check[field].length === 0) {
      fail('RULE_CHECK_INVALID', `Rule ${ruleId} has a check missing ${field}.`, { ruleId });
    }
  }
  if (!SUPPORTED_RULE_OPERATORS.includes(check.operator)) {
    fail('RULE_OPERATOR_UNSUPPORTED', `Rule ${ruleId} uses operator ${check.operator}, which this version cannot evaluate.`, { ruleId, operator: check.operator });
  }
  if (seen.has(check.id)) fail('RULE_CHECK_DUPLICATE', `Rule ${ruleId} declares check ${check.id} twice.`, { ruleId, checkId: check.id });
  seen.add(check.id);
  return {
    id: check.id,
    input: check.input,
    operator: check.operator,
    value: check.value ?? null,
    explanationKey: check.explanationKey,
  };
}

function validateInputCondition(condition, ruleId, seen, declaredInputs) {
  if (!isPlainObject(condition)) fail('RULE_CONDITION_INVALID', `Rule ${ruleId} has an input condition that is not an object.`, { ruleId });
  for (const field of ['id', 'input', 'operator']) {
    if (typeof condition[field] !== 'string' || condition[field].length === 0) {
      fail('RULE_CONDITION_INVALID', `Rule ${ruleId} has an input condition missing ${field}.`, { ruleId });
    }
  }
  if (!SUPPORTED_CONDITION_OPERATORS.includes(condition.operator)) {
    fail('RULE_CONDITION_OPERATOR_UNSUPPORTED', `Rule ${ruleId} condition ${condition.id} uses operator ${condition.operator}, which this version cannot evaluate.`, { ruleId, conditionId: condition.id, operator: condition.operator });
  }
  if (seen.has(condition.id)) fail('RULE_CONDITION_DUPLICATE', `Rule ${ruleId} declares input condition ${condition.id} twice.`, { ruleId, conditionId: condition.id });
  seen.add(condition.id);
  if (!declaredInputs.has(condition.input)) {
    // A rule that is conditioned on something it does not ask for is inconsistent: when the input is
    // missing the engine would not name it, and the rule would silently be evaluated as if applicable.
    fail('RULE_CONDITION_INPUT_UNDECLARED', `Rule ${ruleId} condition ${condition.id} reads ${condition.input}, which is not in requiredInputs.`, { ruleId, conditionId: condition.id, input: condition.input });
  }
  const value = condition.value;
  const numeric = ['gte', 'gt', 'lte', 'lt'].includes(condition.operator);
  // null is excluded on purpose: a null input is "unknown", so a condition against null could never be decided.
  const literal = typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
  if (!literal || (numeric && typeof value !== 'number')) {
    fail('RULE_CONDITION_INVALID', `Rule ${ruleId} condition ${condition.id} needs a ${numeric ? 'finite number' : 'string, boolean or finite number'} as value.`, { ruleId, conditionId: condition.id });
  }
  return { id: condition.id, input: condition.input, operator: condition.operator, value };
}

function validateApplicability(applicability, ruleId, declaredInputs, format = RULE_PACKAGE_SCHEMA_VERSION, subjectKind = DEFAULT_SUBJECT_KIND) {
  if (!isPlainObject(applicability)) fail('RULE_SCHEMA_INVALID', `Rule ${ruleId} has an invalid applicability block.`, { ruleId });
  if (format === RULE_PACKAGE_SCHEMA_VERSION_2) return validateApplicabilityFormat2(applicability, ruleId, declaredInputs, subjectKind);
  // An unknown key is refused instead of ignored. A misspelt `inputCondition` would otherwise be dropped
  // without a word and the rule would apply to every packaging, which is the defect this block exists to end.
  const unknown = Object.keys(applicability).filter((key) => !APPLICABILITY_KEYS.includes(key));
  if (unknown.length) fail('RULE_APPLICABILITY_KEY_UNKNOWN', `Rule ${ruleId} applicability has unknown keys: ${unknown.join(', ')}.`, { ruleId, keys: unknown });
  const countries = applicability.countries ?? [];
  const packagingTypes = applicability.packagingTypes ?? [];
  const conditions = applicability.inputConditions ?? [];
  if (!Array.isArray(countries) || !Array.isArray(packagingTypes) || !Array.isArray(conditions)) {
    fail('RULE_SCHEMA_INVALID', `Rule ${ruleId} applicability lists must be arrays.`, { ruleId });
  }
  const seen = new Set();
  const inputConditions = conditions.map((condition) => validateInputCondition(condition, ruleId, seen, declaredInputs));
  return {
    countries: countries.map(String),
    packagingTypes: packagingTypes.map(String),
    // Emitted only when present, so the canonical form (and digest) of a rule without conditions is unchanged.
    ...(inputConditions.length ? { inputConditions } : {}),
  };
}

// Format 2. `packagingTypes` is gone: its successors are `packagingLevels` (the level recorded on the packaging) and `reusable`.
// Both are structural scopes that are decided like an input condition: a packaging whose level (or reusability) is not recorded is
// not taken out of scope, the rule is evaluated and answers UNKNOWN naming the input, which is why the input must be declared.
function validateApplicabilityFormat2(applicability, ruleId, declaredInputs, subjectKind) {
  if (Object.prototype.hasOwnProperty.call(applicability, 'packagingTypes')) {
    fail('RULE_PACKAGING_TYPES_NOT_IN_FORMAT_2', `Rule ${ruleId} uses applicability.packagingTypes, which format ${RULE_PACKAGE_SCHEMA_VERSION_2} does not have; use packagingLevels (${PACKAGING_LEVELS.join(', ')}) and reusable.`, { ruleId, successors: ['packagingLevels', 'reusable'] });
  }
  const unknown = Object.keys(applicability).filter((key) => !APPLICABILITY_KEYS_FORMAT_2.includes(key));
  if (unknown.length) fail('RULE_APPLICABILITY_KEY_UNKNOWN', `Rule ${ruleId} applicability has unknown keys: ${unknown.join(', ')}.`, { ruleId, keys: unknown });
  const countries = applicability.countries ?? [];
  const levels = applicability.packagingLevels ?? [];
  const conditions = applicability.inputConditions ?? [];
  if (!Array.isArray(countries) || !Array.isArray(levels) || !Array.isArray(conditions)) {
    fail('RULE_SCHEMA_INVALID', `Rule ${ruleId} applicability lists must be arrays.`, { ruleId });
  }
  if (countries.length && !SUBJECT_KINDS_WITH_COUNTRY.includes(subjectKind) && subjectKind !== 'packaging') {
    // A subject without a country has nothing to compare a country with; ignoring the list would widen the rule to every subject.
    fail('RULE_COUNTRIES_NOT_APPLICABLE_TO_SUBJECT', `Rule ${ruleId} lists countries, but a subject of kind ${subjectKind} has no country.`, { ruleId, subjectKind });
  }
  for (const level of levels) {
    if (!PACKAGING_LEVELS.includes(level)) fail('RULE_PACKAGING_LEVEL_INVALID', `Rule ${ruleId} names the packaging level ${String(level)}; the levels are ${PACKAGING_LEVELS.join(', ')}.`, { ruleId, level });
  }
  if (new Set(levels).size !== levels.length) fail('RULE_PACKAGING_LEVEL_INVALID', `Rule ${ruleId} names a packaging level twice.`, { ruleId });
  if (applicability.reusable !== undefined && applicability.reusable !== null && typeof applicability.reusable !== 'boolean') {
    fail('RULE_REUSABLE_INVALID', `Rule ${ruleId} applicability.reusable must be true or false.`, { ruleId });
  }
  const hasReusable = typeof applicability.reusable === 'boolean';
  if (levels.length && subjectKind !== 'packaging' && subjectKind !== 'packaging_market') {
    fail('RULE_STRUCTURAL_SCOPE_NOT_APPLICABLE_TO_SUBJECT', `Rule ${ruleId} scopes by packaging level, but a subject of kind ${subjectKind} is not a packaging.`, { ruleId, subjectKind });
  }
  if (hasReusable && subjectKind !== 'packaging' && subjectKind !== 'packaging_market') {
    fail('RULE_STRUCTURAL_SCOPE_NOT_APPLICABLE_TO_SUBJECT', `Rule ${ruleId} scopes by reusability, but a subject of kind ${subjectKind} is not a packaging.`, { ruleId, subjectKind });
  }
  if (levels.length && !declaredInputs.has('packagingLevel')) {
    fail('RULE_STRUCTURAL_INPUT_UNDECLARED', `Rule ${ruleId} scopes by packagingLevels but does not list packagingLevel in requiredInputs.`, { ruleId, input: 'packagingLevel' });
  }
  if (hasReusable && !declaredInputs.has('reusable')) {
    fail('RULE_STRUCTURAL_INPUT_UNDECLARED', `Rule ${ruleId} scopes by reusable but does not list reusable in requiredInputs.`, { ruleId, input: 'reusable' });
  }
  const seen = new Set();
  const inputConditions = conditions.map((condition) => validateInputCondition(condition, ruleId, seen, declaredInputs));
  for (const derived of structuralConditions({ packagingLevels: levels, reusable: hasReusable ? applicability.reusable : undefined })) {
    if (seen.has(derived.id)) fail('RULE_CONDITION_DUPLICATE', `Rule ${ruleId} declares input condition ${derived.id} twice (the id is reserved for the structural scope).`, { ruleId, conditionId: derived.id });
  }
  return {
    countries: countries.map(String),
    ...(levels.length ? { packagingLevels: [...levels] } : {}),
    ...(hasReusable ? { reusable: applicability.reusable } : {}),
    ...(inputConditions.length ? { inputConditions } : {}),
  };
}

// The structural scope of format 2 written as input conditions, which the engine already decides (three valued, a missing value
// never takes a rule out of scope). One level: `packagingLevel eq <level>`; several: `packagingLevel neq <level>` for every level not
// listed (a conjunction cannot say "one of"). All four levels listed: no condition, nothing is excluded.
export function structuralConditions({ packagingLevels = [], reusable } = {}) {
  const conditions = [];
  const levels = packagingLevels ?? [];
  if (levels.length === 1) conditions.push({ id: 'level-is-' + levels[0], input: 'packagingLevel', operator: 'eq', value: levels[0] });
  else if (levels.length > 1) {
    for (const level of PACKAGING_LEVELS) if (!levels.includes(level)) conditions.push({ id: 'level-is-not-' + level, input: 'packagingLevel', operator: 'neq', value: level });
  }
  if (typeof reusable === 'boolean') conditions.push({ id: 'reusable-is-' + reusable, input: 'reusable', operator: 'eq', value: reusable });
  return conditions;
}

// The applicability block as it is stored and evaluated: the authored block plus the conditions of its structural scope. The authored keys
// stay (they are what the rule says); the engine reads `inputConditions`. A format 1 block is returned unchanged.
export function applicabilityForEvaluation(applicability) {
  if (!isPlainObject(applicability)) return applicability;
  const derived = structuralConditions({ packagingLevels: applicability.packagingLevels, reusable: applicability.reusable });
  if (derived.length === 0) return applicability;
  return { ...applicability, inputConditions: [...(applicability.inputConditions ?? []), ...derived] };
}

function conditionComparison(actual, operator, expected) {
  // Returns true, false, or null when the comparison cannot be made with certainty.
  switch (operator) {
    case 'eq': return typeof actual === typeof expected ? actual === expected : null;
    case 'neq': return typeof actual === typeof expected ? actual !== expected : null;
    case 'gte': case 'gt': case 'lte': case 'lt': {
      if (typeof actual !== 'number' || !Number.isFinite(actual)) return null;
      if (operator === 'gte') return actual >= expected;
      if (operator === 'gt') return actual > expected;
      if (operator === 'lte') return actual <= expected;
      return actual < expected;
    }
    case 'includes': return Array.isArray(actual) ? actual.includes(expected) : null;
    default: fail('RULE_CONDITION_OPERATOR_UNSUPPORTED', `Unsupported condition operator: ${operator}`, { operator });
  }
  return null;
}

// Evaluates `applicability.inputConditions` against the input of one packaging. All conditions must hold
// (conjunction); the result is:
//   NOT_MET     at least one condition is definitely false: the rule does not apply (reported even if another
//               condition is unresolved, because a conjunction with a false member is false);
//   UNRESOLVED  none is false, at least one cannot be decided: the rule's applicability is not known;
//   MET         every condition holds, or there are none.
// `failed` lists the conditions that are definitely false and `unresolvedInputs` the inputs that could not
// be read, so the caller can make a rule report them as missing.
export function evaluateInputConditions(applicability, input = {}) {
  const conditions = Array.isArray(applicability?.inputConditions) ? applicability.inputConditions : [];
  const evaluated = conditions.map((condition) => {
    const actual = input?.[condition.input];
    const unset = actual === undefined || actual === null || actual === '';
    const holds = unset ? null : conditionComparison(actual, condition.operator, condition.value);
    return {
      conditionId: condition.id,
      input: condition.input,
      operator: condition.operator,
      expected: condition.value,
      actual: unset ? null : actual,
      state: holds === null ? 'UNRESOLVED' : (holds ? 'HOLDS' : 'DOES_NOT_HOLD'),
    };
  });
  const failed = evaluated.filter((item) => item.state === 'DOES_NOT_HOLD');
  const unresolved = evaluated.filter((item) => item.state === 'UNRESOLVED');
  let status = 'MET';
  if (failed.length) status = 'NOT_MET';
  else if (unresolved.length) status = 'UNRESOLVED';
  return { status, conditions: evaluated, failed, unresolvedInputs: [...new Set(unresolved.map((item) => item.input))] };
}

function validateSubjectKind(rule, format) {
  if (format !== RULE_PACKAGE_SCHEMA_VERSION_2) {
    // Format 1 has no such field. A field that a reader of format 1 would ignore is refused, so that a package written for format 2
    // and labelled format 1 is not read as a package of packaging rules.
    if (rule.subjectKind !== undefined) {
      fail('RULE_SUBJECT_KIND_NOT_IN_FORMAT_1', `Rule ${rule.ruleId} states subjectKind, which format ${RULE_PACKAGE_SCHEMA_VERSION} does not have; the package must declare ${RULE_PACKAGE_SCHEMA_VERSION_2}.`, { ruleId: rule.ruleId });
    }
    return null;
  }
  if (rule.subjectKind === undefined || rule.subjectKind === null) {
    fail('RULE_SUBJECT_KIND_MISSING', `Rule ${rule.ruleId} does not state subjectKind, which format ${RULE_PACKAGE_SCHEMA_VERSION_2} requires (one of ${SUBJECT_KINDS.join(', ')}).`, { ruleId: rule.ruleId });
  }
  if (!SUBJECT_KINDS.includes(rule.subjectKind)) {
    fail('RULE_SUBJECT_KIND_INVALID', `Rule ${rule.ruleId} has subjectKind ${String(rule.subjectKind)}, which is not one of ${SUBJECT_KINDS.join(', ')}.`, { ruleId: rule.ruleId, subjectKind: rule.subjectKind });
  }
  return rule.subjectKind;
}

function validateRule(rule, index, format = RULE_PACKAGE_SCHEMA_VERSION) {
  if (!isPlainObject(rule)) fail('RULE_SCHEMA_INVALID', `Rule at position ${index} is not an object.`);
  const missing = RULE_REQUIRED_FIELDS.filter((field) => rule[field] === undefined || rule[field] === null);
  if (missing.length) fail('RULE_METADATA_MISSING', `Rule at position ${index} is missing: ${missing.join(', ')}.`, { missing });
  if (!isIdentifier(rule.ruleId)) fail('RULE_ID_INVALID', `Rule identifier ${String(rule.ruleId)} is not a valid identifier.`);
  if (!isIdentifier(rule.version)) fail('RULE_VERSION_INVALID', `Rule ${rule.ruleId} has an invalid version.`, { ruleId: rule.ruleId });
  if (!RULE_LIFECYCLE_STATUSES.includes(rule.lifecycleStatus)) {
    fail('RULE_STATUS_INVALID', `Rule ${rule.ruleId} has lifecycle status ${String(rule.lifecycleStatus)}.`, { ruleId: rule.ruleId });
  }
  if (typeof rule.reviewerStatus !== 'string' || rule.reviewerStatus.length === 0) {
    fail('RULE_METADATA_MISSING', `Rule ${rule.ruleId} has no reviewer status.`, { ruleId: rule.ruleId });
  }
  for (const field of ['publicationDate', 'effectiveFrom']) {
    if (!isCalendarDate(rule[field])) fail('RULE_DATE_INVALID', `Rule ${rule.ruleId} has an invalid ${field}.`, { ruleId: rule.ruleId, field });
  }
  if (rule.effectiveTo !== undefined && rule.effectiveTo !== null) {
    if (!isCalendarDate(rule.effectiveTo)) fail('RULE_DATE_INVALID', `Rule ${rule.ruleId} has an invalid effectiveTo.`, { ruleId: rule.ruleId, field: 'effectiveTo' });
    if (rule.effectiveTo < rule.effectiveFrom) {
      fail('RULE_DATE_RANGE_INVALID', `Rule ${rule.ruleId} ends before it begins.`, { ruleId: rule.ruleId });
    }
  }
  for (const field of ['requiredInputs', 'requiredEvidence', 'checks']) {
    if (!Array.isArray(rule[field])) fail('RULE_SCHEMA_INVALID', `Rule ${rule.ruleId} field ${field} must be an array.`, { ruleId: rule.ruleId, field });
  }
  if (rule.checks.length === 0) {
    // A rule with no checks evaluates to PASS for everything it applies to. That is indistinguishable
    // from "compliant" in the user interface, which is the single most dangerous output this product can
    // produce, so it is refused at the door rather than rendered.
    fail('RULE_WITHOUT_CHECKS', `Rule ${rule.ruleId} declares no checks and would pass everything.`, { ruleId: rule.ruleId });
  }
  const declaredInputs = new Set(rule.requiredInputs.map(String));
  const subjectKind = validateSubjectKind(rule, format);
  const applicability = validateApplicability(rule.applicability, rule.ruleId, declaredInputs, format, subjectKind ?? DEFAULT_SUBJECT_KIND);

  const seenChecks = new Set();
  const checks = rule.checks.map((check) => validateCheck(check, rule.ruleId, seenChecks));
  for (const check of checks) {
    if (!declaredInputs.has(check.input)) {
      // Without this the rule silently evaluates an absent field: `compare(undefined, 'gte', 30)` is
      // false, so a missing input reads as FAIL instead of UNKNOWN, and the deployment is told it is
      // non-compliant on data it never supplied.
      fail('RULE_CHECK_INPUT_UNDECLARED', `Rule ${rule.ruleId} check ${check.id} reads ${check.input}, which is not in requiredInputs.`, { ruleId: rule.ruleId, checkId: check.id, input: check.input });
    }
  }

  return {
    ruleId: rule.ruleId,
    version: rule.version,
    // Emitted only in format 2, so the canonical form (and the digest) of a format 1 package is what it always was.
    ...(subjectKind === null ? {} : { subjectKind }),
    sourceReference: String(rule.sourceReference),
    legalBasis: validateLegalBasis(rule.legalBasis, rule.ruleId),
    publicationDate: rule.publicationDate,
    effectiveFrom: rule.effectiveFrom,
    effectiveTo: rule.effectiveTo ?? null,
    lifecycleStatus: rule.lifecycleStatus,
    reviewerStatus: rule.reviewerStatus,
    precedence: Number.isFinite(Number(rule.precedence)) ? Number(rule.precedence) : 0,
    requiredInputs: rule.requiredInputs.map(String),
    requiredEvidence: rule.requiredEvidence.map(String),
    applicability,
    checks,
    explanationKeys: Array.isArray(rule.explanationKeys) ? rule.explanationKeys.map(String) : checks.map((check) => check.explanationKey),
  };
}

export function validateRulePackage(candidate) {
  if (!isPlainObject(candidate)) fail('RULE_PACKAGE_INVALID', 'Rule package must be an object.');
  const missing = PACKAGE_REQUIRED_FIELDS.filter((field) => candidate[field] === undefined || candidate[field] === null);
  if (missing.length) fail('RULE_PACKAGE_METADATA_MISSING', `Rule package is missing: ${missing.join(', ')}.`, { missing });
  if (!SUPPORTED_RULE_PACKAGE_SCHEMA_VERSIONS.includes(candidate.schemaVersion)) {
    // Refusing an unknown schema version is the whole reason the field exists. A future format that this
    // build silently accepted would be read with this build's assumptions about every field it does not
    // know about, which is how a package that means one thing gets stored as another.
    fail('RULE_PACKAGE_SCHEMA_UNSUPPORTED', `Rule package schema ${String(candidate.schemaVersion)} is not supported by this build (supported: ${SUPPORTED_RULE_PACKAGE_SCHEMA_VERSIONS.join(', ')}).`, { schemaVersion: candidate.schemaVersion });
  }
  if (!isIdentifier(candidate.packageId)) fail('RULE_PACKAGE_ID_INVALID', `Rule package identifier ${String(candidate.packageId)} is not valid.`);
  if (!isIdentifier(candidate.packageVersion)) fail('RULE_PACKAGE_VERSION_INVALID', `Rule package ${candidate.packageId} has an invalid version.`);
  if (typeof candidate.issuer !== 'string' || candidate.issuer.trim().length === 0) fail('RULE_PACKAGE_METADATA_MISSING', 'Rule package has no issuer.');
  if (!isTimestamp(candidate.issuedAt)) fail('RULE_PACKAGE_DATE_INVALID', 'Rule package issuedAt is not a timestamp.');
  if (candidate.supportedUntil !== undefined && candidate.supportedUntil !== null && !isTimestamp(candidate.supportedUntil)) {
    fail('RULE_PACKAGE_DATE_INVALID', 'Rule package supportedUntil is not a timestamp.');
  }
  if (!Array.isArray(candidate.rules) || candidate.rules.length === 0) fail('RULE_PACKAGE_EMPTY', 'Rule package contains no rules.');

  const rules = candidate.rules.map((rule, index) => validateRule(rule, index, candidate.schemaVersion));
  const keys = new Set();
  for (const rule of rules) {
    const key = `${rule.ruleId}@${rule.version}`;
    if (keys.has(key)) fail('RULE_PACKAGE_DUPLICATE_RULE', `Rule package declares ${key} twice.`, { ruleId: rule.ruleId, version: rule.version });
    keys.add(key);
  }
  rules.sort((left, right) => (left.ruleId === right.ruleId ? compareRuleVersions(left.version, right.version) : (left.ruleId < right.ruleId ? -1 : 1)));

  return {
    schemaVersion: candidate.schemaVersion,
    packageId: candidate.packageId,
    packageVersion: candidate.packageVersion,
    issuer: candidate.issuer.trim(),
    issuedAt: new Date(candidate.issuedAt).toISOString(),
    jurisdiction: String(candidate.jurisdiction),
    supportedUntil: candidate.supportedUntil ? new Date(candidate.supportedUntil).toISOString() : null,
    rules,
    signature: isPlainObject(candidate.signature) ? { ...candidate.signature } : null,
  };
}

// Deterministic serialisation for signing and for the digest recorded against an import. Keys are
// emitted in sorted order at every depth and the signature block is excluded, so the same package
// produces the same bytes regardless of how it was written or which fields the issuer reordered.
export function canonicalRulePackage(rulePackage) {
  const validated = SUPPORTED_RULE_PACKAGE_SCHEMA_VERSIONS.includes(rulePackage?.schemaVersion) && Array.isArray(rulePackage?.rules)
    ? rulePackage
    : validateRulePackage(rulePackage);
  const { signature, ...payload } = validated;
  return canonicalise(payload);
}

function canonicalise(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalise).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.keys(value).sort().filter((key) => value[key] !== undefined);
    return `{${entries.map((key) => `${JSON.stringify(key)}:${canonicalise(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function rulePackageDigest(rulePackage) {
  return createHash('sha256').update(canonicalRulePackage(rulePackage)).digest('hex');
}

// Signature verification is optional by design. Community must work for a deployment that authors its
// own rules and holds no issuer key; an unsigned package is therefore accepted and reported as unsigned
// rather than refused. What is refused is a package that carries a signature which does not verify —
// a broken signature is a stronger signal than no signature at all.
// The algorithms of a rule package signature.
// The algorithm follows from the key, never from the envelope: an envelope that names another one is refused.
const SIGNATURE_SCHEMES = Object.freeze({
  ed25519: Object.freeze({ digest: null, bytes: 64, legacy: true }),
  'ecdsa-p384': Object.freeze({ digest: 'sha384', bytes: 96 }),
  'ecdsa-p521': Object.freeze({ digest: 'sha512', bytes: 132 }),
  'ml-dsa-65': Object.freeze({ digest: null, bytes: 3309 }),
  'ml-dsa-87': Object.freeze({ digest: null, bytes: 4627 }),
});
const CURVES = Object.freeze({ secp384r1: 'ecdsa-p384', secp521r1: 'ecdsa-p521' });

/** The algorithm of a key object, or null when the product does not sign or verify with such a key. */
function algorithmOfKey(key) {
  const name = key.asymmetricKeyType === 'ec' ? CURVES[key.asymmetricKeyDetails?.namedCurve] : key.asymmetricKeyType;
  return name && Object.hasOwn(SIGNATURE_SCHEMES, name) ? name : null;
}
const keyInput = (key) => (key.asymmetricKeyType === 'ec' ? { key, dsaEncoding: 'ieee-p1363' } : key);

export function verifyRulePackageSignature(rulePackage, publicKeyPem) {
  const validated = validateRulePackage(rulePackage);
  if (!validated.signature) return { signed: false, verified: false, publicKeySha256: null };
  const { algorithm, value } = validated.signature;
  if (!Object.hasOwn(SIGNATURE_SCHEMES, algorithm)) {
    fail('RULE_PACKAGE_SIGNATURE_ALGORITHM_UNSUPPORTED', `Rule package signature algorithm ${String(algorithm)} is not supported.`, { algorithm });
  }
  if (typeof value !== 'string' || value.length === 0) fail('RULE_PACKAGE_SIGNATURE_INVALID', 'Rule package signature has no value.');
  if (!publicKeyPem) fail('RULE_PACKAGE_KEY_REQUIRED', 'Rule package is signed but no public key was supplied.');

  const key = createPublicKey(publicKeyPem);
  if (algorithmOfKey(key) !== algorithm) fail('RULE_PACKAGE_SIGNATURE_INVALID', 'Rule package signature names another algorithm than the key has.');
  const publicKeySha256 = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  const verified = verifySignature(SIGNATURE_SCHEMES[algorithm].digest, Buffer.from(canonicalRulePackage(validated), 'utf8'), keyInput(key), Buffer.from(value, 'base64'));
  if (!verified) fail('RULE_PACKAGE_SIGNATURE_INVALID', 'Rule package signature does not verify against the supplied key.', { publicKeySha256 });
  if (validated.signature.publicKeySha256 && validated.signature.publicKeySha256 !== publicKeySha256) {
    fail('RULE_PACKAGE_KEY_MISMATCH', 'Rule package names a different signing key than the one supplied.', { publicKeySha256 });
  }
  return { signed: true, verified: true, publicKeySha256 };
}

// Support state, and what it deliberately does not do.
//
// A package past `supportedUntil` keeps evaluating. Nothing is disabled, no output is withheld and no
// grace counter runs out. The date is reported so that a dossier says which content it was produced
// from and whether that content was still maintained on the day it ran — a deployment that stops paying
// for maintained content keeps the last package it received, and keeps producing assessments from it.
export function rulePackageSupportState(rulePackage, at = new Date()) {
  const supportedUntil = rulePackage?.supportedUntil ?? null;
  if (!supportedUntil) return { state: 'UNMAINTAINED', supportedUntil: null, daysSinceSupportEnded: null };
  const ended = new Date(supportedUntil).valueOf();
  const now = new Date(at).valueOf();
  if (now <= ended) return { state: 'SUPPORTED', supportedUntil, daysSinceSupportEnded: null };
  return {
    state: 'SUPPORT_EXPIRED',
    supportedUntil,
    daysSinceSupportEnded: Math.floor((now - ended) / 86400000),
  };
}

// Which rules are in force, and how two candidates for the same rule are resolved.
//
// Collision handling is split deliberately:
//   * different rule identifiers do NOT collide — every applicable rule produces its own assessment,
//     because two obligations from two articles are two obligations and merging them would hide one;
//   * the same rule identifier in two versions DOES collide — exactly one wins, chosen by explicit
//     precedence first, then by the later effective date, then by the higher version. Ties are broken
//     deterministically so that two runs over the same data cannot disagree.
export function selectApplicableRules(rules, { at = new Date(), includeDrafts = true } = {}) {
  const date = new Date(at);
  if (Number.isNaN(date.valueOf())) throw new TypeError('Selection date is invalid.');
  const day = date.toISOString().slice(0, 10);
  const allowed = includeDrafts ? ['draft', 'approved'] : ['approved'];

  const candidates = (rules ?? []).filter((rule) => allowed.includes(rule.lifecycleStatus)
    && rule.effectiveFrom <= day
    && (!rule.effectiveTo || rule.effectiveTo >= day));

  const winners = new Map();
  for (const rule of candidates) {
    const held = winners.get(rule.ruleId);
    if (!held || outranks(rule, held)) winners.set(rule.ruleId, rule);
  }
  return [...winners.values()].sort((left, right) => (left.ruleId < right.ruleId ? -1 : left.ruleId > right.ruleId ? 1 : 0));
}

function outranks(candidate, held) {
  const precedence = (candidate.precedence ?? 0) - (held.precedence ?? 0);
  if (precedence !== 0) return precedence > 0;
  if (candidate.effectiveFrom !== held.effectiveFrom) return candidate.effectiveFrom > held.effectiveFrom;
  const byVersion = compareRuleVersions(candidate.version, held.version);
  if (byVersion !== 0) return byVersion > 0;
  return false;
}

// Reports, without resolving, every rule identifier that had more than one candidate in force. The
// selection above is deterministic, but a deployment whose rules overlap should be told rather than
// quietly given one of them; this is what the management API surfaces and what the import path logs.
export function describeRuleCollisions(rules, options = {}) {
  const selected = new Map(selectApplicableRules(rules, options).map((rule) => [rule.ruleId, rule]));
  const grouped = new Map();
  const date = new Date(options.at ?? new Date()).toISOString().slice(0, 10);
  const allowed = options.includeDrafts === false ? ['approved'] : ['draft', 'approved'];
  for (const rule of rules ?? []) {
    if (!allowed.includes(rule.lifecycleStatus)) continue;
    if (rule.effectiveFrom > date || (rule.effectiveTo && rule.effectiveTo < date)) continue;
    if (!grouped.has(rule.ruleId)) grouped.set(rule.ruleId, []);
    grouped.get(rule.ruleId).push(rule);
  }
  return [...grouped.entries()]
    .filter(([, candidates]) => candidates.length > 1)
    .map(([ruleId, candidates]) => ({
      ruleId,
      selectedVersion: selected.get(ruleId)?.version ?? null,
      supersededVersions: candidates.map((rule) => rule.version).filter((version) => version !== selected.get(ruleId)?.version).sort(compareRuleVersions),
    }))
    .sort((left, right) => (left.ruleId < right.ruleId ? -1 : 1));
}

// The subject kind of a validated rule. A format 1 rule has none written and is a rule about a packaging.
export function ruleSubjectKind(rule) {
  return rule?.subjectKind ?? DEFAULT_SUBJECT_KIND;
}

// A validated package in the internal form: every rule carries its subject kind. A format 1 package is not rewritten on disk or in the
// digest; this is the view the loader hands to storage and evaluation.
export function normalizeRulePackage(validatedPackage) {
  return { ...validatedPackage, rules: validatedPackage.rules.map((rule) => ({ ...rule, subjectKind: ruleSubjectKind(rule) })) };
}

// What a loader tells the caller about the format of what it loaded. Format 1 stays loadable and is read as rules about packaging;
// the notice says so, so that nobody takes a format 1 package for one that has been looked at per subject.
export function describeRulePackageFormat(validatedPackage) {
  const warnings = [];
  if (validatedPackage.schemaVersion === RULE_PACKAGE_SCHEMA_VERSION) {
    warnings.push({
      code: 'RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING',
      message: `The package is in format ${RULE_PACKAGE_SCHEMA_VERSION}. Every rule is read as a rule about a packaging (subjectKind ${DEFAULT_SUBJECT_KIND}). Format ${CURRENT_RULE_PACKAGE_SCHEMA_VERSION} states the subject of each rule.`,
      ruleCount: validatedPackage.rules.length,
    });
    // A format 1 rule is scoped by the type of the packaging. Version 2 data has no such field (a file that writes it is refused with FIELD_REMOVED),
    // so on an installation that holds only data of version 2 these rules do not decide: each answers UNKNOWN and names packagingType.
    const scoped = validatedPackage.rules.filter((rule) => (rule.applicability?.packagingTypes || []).length > 0).map((rule) => rule.ruleId);
    if (scoped.length > 0) {
      warnings.push({
        code: 'RULE_PACKAGE_FORMAT_1_NEEDS_REMOVED_FIELDS',
        message: `${scoped.length} rule(s) of this format 1 package are scoped by the packaging type, a field that data of version 2 no longer carries. On an installation whose packaging data was written in version 2 they answer UNKNOWN until the type is recorded. Format ${CURRENT_RULE_PACKAGE_SCHEMA_VERSION} scopes a rule by the packaging level instead.`,
        ruleCount: scoped.length,
        ruleIds: [...new Set(scoped)].sort(),
        fields: ['packagingType'],
      });
    }
  }
  return { schemaVersion: validatedPackage.schemaVersion, subjectKinds: [...new Set(validatedPackage.rules.map(ruleSubjectKind))].sort(), warnings };
}

// The rule input contract: the closed list of inputs a rule may read, with type, unit, definition and the
// release that introduced each. The file is the same document as docs/regulatory/rule-input-contract.json
// (a test keeps the two byte-identical); it is kept next to the code so that it is part of every build.
//
// A package that reads an input the contract does not list is refused at load, with the name of the input.
// Without that, the rule would be stored, evaluated against an input that nothing computes, and answer
// UNKNOWN for every packaging for ever - a rule that looks active and decides nothing. Rules already
// stored are not re-checked: a version, once loaded, is immutable (RULE_VERSION_IMMUTABLE).
let contractCache = null;
export function ruleInputContract() {
  if (contractCache === null) {
    contractCache = Object.freeze(JSON.parse(readFileSync(new URL('./rule-input-contract.json', import.meta.url), 'utf8')));
  }
  return contractCache;
}

export function ruleInputNames() {
  return new Set(ruleInputContract().inputs.map((input) => input.name));
}

// Every input a rule reads: the declared list, every check, every applicability condition.
export function inputsReadByRule(rule) {
  const names = new Set(Array.isArray(rule.requiredInputs) ? rule.requiredInputs : []);
  for (const check of Array.isArray(rule.checks) ? rule.checks : []) if (typeof check?.input === 'string') names.add(check.input);
  for (const condition of Array.isArray(rule.applicability?.inputConditions) ? rule.applicability.inputConditions : []) {
    if (typeof condition?.input === 'string') names.add(condition.input);
  }
  return names;
}

// Returns [{ ruleId, version, input }] for every input outside the contract; empty when the package is within it.
export function inputsOutsideContract(validatedPackage) {
  const known = ruleInputNames();
  const outside = [];
  for (const rule of validatedPackage.rules) {
    for (const input of [...inputsReadByRule(rule)].sort()) {
      if (!known.has(input)) outside.push({ ruleId: rule.ruleId, version: rule.version, input });
    }
  }
  return outside;
}

// The subject kinds an input is computed for. An entry of the contract without `subjectKinds` is computed for a rule about a packaging.
export const DEFAULT_INPUT_SUBJECT_KINDS = Object.freeze(['packaging', 'packaging_market']);

// Returns [{ ruleId, version, input, subjectKind }] for every input a rule reads that is not computed for the subject of that rule. A rule about
// a producer that reads an input computed for a packaging would be evaluated on a value that is about something else (or on nothing, and answer
// UNKNOWN for ever); a rule about a packaging that reads an input of a producer likewise. Inputs outside the contract are reported elsewhere.
export function inputsOutsideSubject(validatedPackage) {
  const byName = new Map(ruleInputContract().inputs.map((input) => [input.name, input]));
  const outside = [];
  for (const rule of validatedPackage.rules) {
    const subjectKind = ruleSubjectKind(rule);
    for (const input of [...inputsReadByRule(rule)].sort()) {
      const entry = byName.get(input);
      if (!entry) continue;
      const kinds = Array.isArray(entry.subjectKinds) ? entry.subjectKinds : DEFAULT_INPUT_SUBJECT_KINDS;
      if (!kinds.includes(subjectKind)) outside.push({ ruleId: rule.ruleId, version: rule.version, input, subjectKind, computedFor: kinds });
    }
  }
  return outside;
}

export function assertInputsInContract(validatedPackage) {
  const outside = inputsOutsideContract(validatedPackage);
  if (outside.length > 0) {
    const names = [...new Set(outside.map((entry) => entry.input))];
    fail('RULE_INPUT_NOT_IN_CONTRACT',
      `Rule package reads ${names.length === 1 ? 'an input' : 'inputs'} outside the rule input contract (version ${ruleInputContract().contractVersion}): ${names.join(', ')}.`,
      { inputs: names, occurrences: outside });
  }
  const wrongSubject = inputsOutsideSubject(validatedPackage);
  if (wrongSubject.length === 0) return;
  const wrongNames = [...new Set(wrongSubject.map((entry) => `${entry.input} (rule about ${entry.subjectKind})`))];
  fail('RULE_INPUT_NOT_FOR_SUBJECT',
    `Rule package reads ${wrongNames.length === 1 ? 'an input' : 'inputs'} that ${wrongNames.length === 1 ? 'is' : 'are'} not computed for the subject of the rule: ${wrongNames.join(', ')}.`,
    { inputs: [...new Set(wrongSubject.map((entry) => entry.input))], occurrences: wrongSubject });
}
