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

export const RULE_PACKAGE_SCHEMA_VERSION = 'rule-package-1';

export const RULE_LIFECYCLE_STATUSES = Object.freeze(['draft', 'approved', 'withdrawn']);

// Mirrors the operators the assessment engine implements. Kept here as well so that a package is
// rejected at load time rather than at evaluation time: a rule that cannot be evaluated must not reach
// the database, because from there it would fail on real packaging records and look like a data defect.
export const SUPPORTED_RULE_OPERATORS = Object.freeze(['eq', 'neq', 'gte', 'gt', 'lte', 'lt', 'includes']);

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

function validateRule(rule, index) {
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
  if (!isPlainObject(rule.applicability)) fail('RULE_SCHEMA_INVALID', `Rule ${rule.ruleId} has an invalid applicability block.`, { ruleId: rule.ruleId });

  const countries = rule.applicability.countries ?? [];
  const packagingTypes = rule.applicability.packagingTypes ?? [];
  if (!Array.isArray(countries) || !Array.isArray(packagingTypes)) {
    fail('RULE_SCHEMA_INVALID', `Rule ${rule.ruleId} applicability lists must be arrays.`, { ruleId: rule.ruleId });
  }

  const seenChecks = new Set();
  const checks = rule.checks.map((check) => validateCheck(check, rule.ruleId, seenChecks));
  const declaredInputs = new Set(rule.requiredInputs.map(String));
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
    applicability: { countries: countries.map(String), packagingTypes: packagingTypes.map(String) },
    checks,
    explanationKeys: Array.isArray(rule.explanationKeys) ? rule.explanationKeys.map(String) : checks.map((check) => check.explanationKey),
  };
}

export function validateRulePackage(candidate) {
  if (!isPlainObject(candidate)) fail('RULE_PACKAGE_INVALID', 'Rule package must be an object.');
  const missing = PACKAGE_REQUIRED_FIELDS.filter((field) => candidate[field] === undefined || candidate[field] === null);
  if (missing.length) fail('RULE_PACKAGE_METADATA_MISSING', `Rule package is missing: ${missing.join(', ')}.`, { missing });
  if (candidate.schemaVersion !== RULE_PACKAGE_SCHEMA_VERSION) {
    // Refusing an unknown schema version is the whole reason the field exists. A future format that this
    // build silently accepted would be read with this build's assumptions about every field it does not
    // know about, which is how a package that means one thing gets stored as another.
    fail('RULE_PACKAGE_SCHEMA_UNSUPPORTED', `Rule package schema ${String(candidate.schemaVersion)} is not supported by this build (expected ${RULE_PACKAGE_SCHEMA_VERSION}).`, { schemaVersion: candidate.schemaVersion });
  }
  if (!isIdentifier(candidate.packageId)) fail('RULE_PACKAGE_ID_INVALID', `Rule package identifier ${String(candidate.packageId)} is not valid.`);
  if (!isIdentifier(candidate.packageVersion)) fail('RULE_PACKAGE_VERSION_INVALID', `Rule package ${candidate.packageId} has an invalid version.`);
  if (typeof candidate.issuer !== 'string' || candidate.issuer.trim().length === 0) fail('RULE_PACKAGE_METADATA_MISSING', 'Rule package has no issuer.');
  if (!isTimestamp(candidate.issuedAt)) fail('RULE_PACKAGE_DATE_INVALID', 'Rule package issuedAt is not a timestamp.');
  if (candidate.supportedUntil !== undefined && candidate.supportedUntil !== null && !isTimestamp(candidate.supportedUntil)) {
    fail('RULE_PACKAGE_DATE_INVALID', 'Rule package supportedUntil is not a timestamp.');
  }
  if (!Array.isArray(candidate.rules) || candidate.rules.length === 0) fail('RULE_PACKAGE_EMPTY', 'Rule package contains no rules.');

  const rules = candidate.rules.map((rule, index) => validateRule(rule, index));
  const keys = new Set();
  for (const rule of rules) {
    const key = `${rule.ruleId}@${rule.version}`;
    if (keys.has(key)) fail('RULE_PACKAGE_DUPLICATE_RULE', `Rule package declares ${key} twice.`, { ruleId: rule.ruleId, version: rule.version });
    keys.add(key);
  }
  rules.sort((left, right) => (left.ruleId === right.ruleId ? compareRuleVersions(left.version, right.version) : (left.ruleId < right.ruleId ? -1 : 1)));

  return {
    schemaVersion: RULE_PACKAGE_SCHEMA_VERSION,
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
  const validated = rulePackage?.schemaVersion === RULE_PACKAGE_SCHEMA_VERSION && Array.isArray(rulePackage?.rules)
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
export function verifyRulePackageSignature(rulePackage, publicKeyPem) {
  const validated = validateRulePackage(rulePackage);
  if (!validated.signature) return { signed: false, verified: false, publicKeySha256: null };
  const { algorithm, value } = validated.signature;
  if (algorithm !== 'ed25519') {
    fail('RULE_PACKAGE_SIGNATURE_ALGORITHM_UNSUPPORTED', `Rule package signature algorithm ${String(algorithm)} is not supported.`, { algorithm });
  }
  if (typeof value !== 'string' || value.length === 0) fail('RULE_PACKAGE_SIGNATURE_INVALID', 'Rule package signature has no value.');
  if (!publicKeyPem) fail('RULE_PACKAGE_KEY_REQUIRED', 'Rule package is signed but no public key was supplied.');

  const key = createPublicKey(publicKeyPem);
  const publicKeySha256 = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  const verified = verifySignature(null, Buffer.from(canonicalRulePackage(validated), 'utf8'), key, Buffer.from(value, 'base64'));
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
