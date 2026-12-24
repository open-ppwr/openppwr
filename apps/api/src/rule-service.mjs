// Loading regulatory content, and reading back what a deployment is running on.
//
// Before this file the only way a rule reached the database was a literal INSERT inside the installer's
// bootstrap. That meant the set of rules a deployment could ever evaluate was fixed at the moment the
// image was built, and that changing it required changing the product. This is the path that replaces
// that: a package is submitted, validated in full, and either stored whole or rejected whole.
//
// What it deliberately does not do is decide what the rules should say. Nothing here contains a
// threshold, an article or a claim about the regulation — the content arrives from outside and is
// recorded with its provenance so that an assessment produced from it can be traced back to a document
// a person can read.

import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { reconcileEvidenceRequirements } from './evidence-requirements-service.mjs';
import {
  DEFAULT_SUBJECT_KIND,
  applicabilityForEvaluation,
  describeRuleCollisions,
  describeRulePackageFormat,
  rulePackageDigest,
  rulePackageSupportState,
  ruleSubjectKind,
  selectApplicableRules,
  validateRulePackage,
  assertInputsInContract,
  verifyRulePackageSignature,
} from '@openppwr/rule-packages';

function serviceError(code, message, status = 400, detail = {}) {
  return Object.assign(new Error(message), { code, status, ...detail });
}

// Validation failures carry the package's own error codes, which name the exact field at fault. They are
// returned as 422 rather than 500: the submission is well-formed JSON that the product understood well
// enough to refuse for a stated reason, and the operator can act on that reason.
function asSubmissionError(error) {
  if (typeof error?.code === 'string' && error.code.startsWith('RULE')) {
    return serviceError(error.code, error.message, error.code.includes('KEY') || error.code.includes('SIGNATURE') ? 400 : 422);
  }
  return error;
}

function candidate(row) {
  return {
    ruleId: row.rule_id,
    version: row.version,
    lifecycleStatus: row.lifecycle_status,
    effectiveFrom: row.effective_from.toISOString().slice(0, 10),
    effectiveTo: row.effective_to?.toISOString().slice(0, 10) || null,
    precedence: row.precedence ?? 0,
    subjectKind: row.subject_kind ?? DEFAULT_SUBJECT_KIND,
    row,
  };
}

// Two submissions of the same rule identifier and version must mean the same rule. Comparing the fields
// that decide an outcome — rather than the whole row — is deliberate: `source_reference` wording or a
// reviewer status may legitimately be restated, but a threshold, an input, a required document or an
// applicability scope may not, because an assessment already stored under that version was decided by
// exactly these.
//
// The subject kind decides what a verdict is about, so it belongs to the deciding content: the same version stated with another subject
// kind is another rule and is refused. A version stored before subject kinds existed is a rule about a packaging.
//
// Both sides are written with sorted keys. A jsonb column hands its objects back in its own key order (shorter keys first), which is not
// the order a package was written in; comparing the two as written would refuse a rule that is the same.
function sortedJson(value) {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// An empty `packagingTypes` scopes nothing; format 2 has no such key at all. Both spellings are the same content, so a version carried from
// format 1 into format 2 is the same version. A non-empty list is content and stays.
function withoutEmptyPackagingTypes(applicability) {
  if (!applicability || typeof applicability !== 'object' || !Array.isArray(applicability.packagingTypes) || applicability.packagingTypes.length > 0) return applicability;
  const { packagingTypes, ...rest } = applicability;
  return rest;
}

export function decidingContent(rule) {
  return sortedJson({
    subjectKind: ruleSubjectKind(rule),
    requiredInputs: rule.requiredInputs,
    requiredEvidence: rule.requiredEvidence,
    applicability: withoutEmptyPackagingTypes(applicabilityForEvaluation(rule.applicability)),
    checks: rule.checks,
    effectiveFrom: rule.effectiveFrom,
    effectiveTo: rule.effectiveTo,
  });
}

// A `date` column comes back from the driver as local midnight; the calendar day is read in the same zone, not through UTC (which moves it by a day east of Greenwich).
const dayOf = (value) => (value instanceof Date ? `${String(value.getFullYear()).padStart(4, '0')}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}` : value);

export function storedDecidingContent(row) {
  return sortedJson({
    subjectKind: row.subject_kind ?? DEFAULT_SUBJECT_KIND,
    requiredInputs: row.required_inputs,
    requiredEvidence: row.required_evidence,
    applicability: withoutEmptyPackagingTypes(row.applicability),
    checks: row.checks,
    effectiveFrom: dayOf(row.effective_from),
    effectiveTo: dayOf(row.effective_to) || null,
  });
}

export async function importRulePackage(pool, identity, { document, publicKeyPem = null, at = new Date() }) {
  let validated;
  let signature;
  try {
    validated = validateRulePackage(document);
    assertInputsInContract(validated);
    signature = verifyRulePackageSignature(validated, publicKeyPem);
  } catch (error) {
    throw asSubmissionError(error);
  }
  const digest = rulePackageDigest(validated);
  // Format 1 is read as rules about a packaging; the answer says so, so that nobody takes it for a package looked at per subject.
  const format = describeRulePackageFormat(validated);

  return withTenantTransaction(pool, identity, async (client) => {
    const already = await client.query('SELECT digest FROM rule_packages WHERE package_id=$1 AND package_version=$2', [validated.packageId, validated.packageVersion]);
    if (already.rowCount) {
      // Re-submitting byte-identical content is a no-op rather than an error, because an operator who
      // cannot tell whether an import landed will run it again. Re-submitting *different* content under
      // the same package version is refused: the version would then name two different things, and every
      // assessment that cites it would become ambiguous.
      if (already.rows[0].digest === digest) {
        return { packageId: validated.packageId, packageVersion: validated.packageVersion, schemaVersion: validated.schemaVersion, digest, imported: false, rulesAdded: 0, rulesUnchanged: validated.rules.length, signature, warnings: format.warnings };
      }
      throw serviceError('RULE_PACKAGE_VERSION_CONFLICT', `Rule package ${validated.packageId} ${validated.packageVersion} is already loaded with different content.`, 409);
    }

    let added = 0;
    let unchanged = 0;
    for (const rule of validated.rules) {
      const existing = await client.query('SELECT * FROM rule_versions WHERE rule_id=$1 AND version=$2', [rule.ruleId, rule.version]);
      if (existing.rowCount) {
        if (storedDecidingContent(existing.rows[0]) !== decidingContent(rule)) {
          throw serviceError('RULE_VERSION_IMMUTABLE', `Rule ${rule.ruleId} ${rule.version} already exists with different content and cannot be redefined.`, 409, { ruleId: rule.ruleId, version: rule.version });
        }
        unchanged += 1;
        continue;
      }
      // The subject kind is written only when it is not the default of the column, so that a package of rules about packaging loads the
      // same way on a database that has the column and on one that has not yet received it; a rule about another subject needs the column.
      const subjectKind = ruleSubjectKind(rule);
      const withSubject = subjectKind !== DEFAULT_SUBJECT_KIND;
      await client.query(
        `INSERT INTO rule_versions (tenant_id,rule_id,version,source_reference,publication_date,effective_from,effective_to,lifecycle_status,reviewer_status,required_inputs,required_evidence,applicability,checks,explanation_keys,precedence,legal_basis,package_id,package_version${withSubject ? ',subject_kind' : ''})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16::jsonb,$17,$18${withSubject ? ',$19' : ''})`,
        [
          identity.tenantId, rule.ruleId, rule.version, rule.sourceReference, rule.publicationDate, rule.effectiveFrom, rule.effectiveTo,
          rule.lifecycleStatus, rule.reviewerStatus, JSON.stringify(rule.requiredInputs), JSON.stringify(rule.requiredEvidence),
          // Stored with the conditions of its structural scope, which are what the engine reads; the authored keys stay beside them.
          JSON.stringify(applicabilityForEvaluation(rule.applicability)), JSON.stringify(rule.checks), JSON.stringify(rule.explanationKeys),
          rule.precedence, JSON.stringify(rule.legalBasis), validated.packageId, validated.packageVersion,
          ...(withSubject ? [subjectKind] : []),
        ],
      );
      added += 1;
    }

    await client.query(
      `INSERT INTO rule_packages (tenant_id,package_id,package_version,schema_version,issuer,jurisdiction,issued_at,supported_until,digest,signature_state,signature_key_sha256,rule_count,imported_by,imported_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        identity.tenantId, validated.packageId, validated.packageVersion, validated.schemaVersion, validated.issuer, validated.jurisdiction,
        validated.issuedAt, validated.supportedUntil, digest, signature.signed ? 'verified' : 'unsigned', signature.publicKeySha256,
        validated.rules.length, identity.actorId, at.toISOString(),
      ],
    );

    // The rules a package adds apply to packaging that already exists, and a file can only be uploaded against a
    // requirement. Raising them here is what lets a tenant that imported its packaging first load the rules second.
    const requirements = await reconcileEvidenceRequirements(client, { tenantId: identity.tenantId, at });

    await appendAudit(client, {
      tenantId: identity.tenantId,
      actorId: identity.actorId,
      action: 'rule_package.imported',
      entityType: 'rule_package',
      entityId: `${validated.packageId}@${validated.packageVersion}`,
      // The digest is the point of this record: it is what makes "which content decided this" answerable
      // later without trusting the file still on disk.
      payload: { digest, schemaVersion: validated.schemaVersion, subjectKinds: format.subjectKinds, issuer: validated.issuer, jurisdiction: validated.jurisdiction, ruleCount: validated.rules.length, rulesAdded: added, evidenceRequirementsCreated: requirements.created, signatureState: signature.signed ? 'verified' : 'unsigned', signatureKeySha256: signature.publicKeySha256 },
      occurredAt: at.toISOString(),
    });

    return { packageId: validated.packageId, packageVersion: validated.packageVersion, schemaVersion: validated.schemaVersion, digest, imported: true, rulesAdded: added, rulesUnchanged: unchanged, evidenceRequirementsCreated: requirements.created, signature, warnings: format.warnings };
  });
}

export async function listRules(pool, identity, { at = new Date() } = {}) {
  return withTenantTransaction(pool, identity, async (client) => {
    const all = await client.query('SELECT * FROM rule_versions ORDER BY rule_id, effective_from DESC, version DESC');
    const candidates = all.rows.map(candidate);
    const inForce = new Set(selectApplicableRules(candidates, { at }).map((rule) => `${rule.ruleId}@${rule.version}`));
    return {
      items: all.rows.map((row) => ({
        ruleId: row.rule_id,
        version: row.version,
        sourceReference: row.source_reference,
        legalBasis: row.legal_basis ?? null,
        publicationDate: row.publication_date.toISOString().slice(0, 10),
        effectiveFrom: row.effective_from.toISOString().slice(0, 10),
        effectiveTo: row.effective_to?.toISOString().slice(0, 10) || null,
        lifecycleStatus: row.lifecycle_status,
        reviewerStatus: row.reviewer_status,
        precedence: row.precedence ?? 0,
        subjectKind: row.subject_kind ?? DEFAULT_SUBJECT_KIND,
        packageId: row.package_id,
        packageVersion: row.package_version,
        requiredInputs: row.required_inputs,
        requiredEvidence: row.required_evidence,
        applicability: row.applicability,
        checks: row.checks,
        inForce: inForce.has(`${row.rule_id}@${row.version}`),
      })),
      // Reported rather than resolved silently. Selection is deterministic, but a deployment whose rules
      // overlap should be told which version lost and why it had a choice to make at all.
      collisions: describeRuleCollisions(candidates, { at }),
      evaluatedAt: new Date(at).toISOString(),
    };
  });
}

export async function listRulePackages(pool, identity, { at = new Date() } = {}) {
  return withTenantTransaction(pool, identity, async (client) => {
    const result = await client.query('SELECT * FROM rule_packages ORDER BY imported_at DESC, package_id');
    return {
      items: result.rows.map((row) => ({
        packageId: row.package_id,
        packageVersion: row.package_version,
        schemaVersion: row.schema_version,
        issuer: row.issuer,
        jurisdiction: row.jurisdiction,
        issuedAt: row.issued_at.toISOString(),
        digest: row.digest,
        signatureState: row.signature_state,
        signatureKeySha256: row.signature_key_sha256,
        ruleCount: row.rule_count,
        importedAt: row.imported_at.toISOString(),
        // Maintenance state, which disables nothing. A package past its window keeps evaluating and keeps
        // saying that it is past its window, so a dossier can record which it was.
        ...rulePackageSupportState({ supportedUntil: row.supported_until?.toISOString() ?? null }, at),
      })),
    };
  });
}

export async function withdrawRule(pool, identity, { ruleId, version, at = new Date() }) {
  if (!ruleId || !version) throw serviceError('RULE_REFERENCE_REQUIRED', 'A rule identifier and version are required.');
  return withTenantTransaction(pool, identity, async (client) => {
    const existing = await client.query('SELECT lifecycle_status FROM rule_versions WHERE rule_id=$1 AND version=$2', [ruleId, version]);
    if (!existing.rowCount) throw serviceError('RULE_VERSION_NOT_FOUND', 'Rule version not found.', 404);
    if (existing.rows[0].lifecycle_status === 'withdrawn') {
      return { ruleId, version, lifecycleStatus: 'withdrawn', changed: false };
    }
    // The only mutation the runtime principal holds on this table, by column grant in migration 040.
    // Withdrawal takes a rule out of force without altering what it said, so assessments already decided
    // under it stay reconstructible.
    await client.query('UPDATE rule_versions SET lifecycle_status=$1 WHERE rule_id=$2 AND version=$3', ['withdrawn', ruleId, version]);
    await appendAudit(client, {
      tenantId: identity.tenantId,
      actorId: identity.actorId,
      action: 'rule.withdrawn',
      entityType: 'rule_version',
      entityId: `${ruleId}@${version}`,
      payload: { ruleId, version, previousStatus: existing.rows[0].lifecycle_status },
      occurredAt: at.toISOString(),
    });
    return { ruleId, version, lifecycleStatus: 'withdrawn', changed: true };
  });
}

