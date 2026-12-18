// SPDX-License-Identifier: Apache-2.0
//
// The rule that bootstrap installed up to and including 1.1.0, and what 1.1.1 does about it.
//
// `OPENPPWR-DEMO-RC` v1.0.0 was inserted into every new deployment. It carried one 30 % recycled-content
// threshold for sales, grouped and reusable packaging, effective from 2025-01-01. Regulation (EU) 2025/40
// Article 7(1) says something different: minimum recycled content applies to the plastic parts of
// packaging, with thresholds that differ by packaging kind (30 / 10 / 30 / 35 %), from 1 January 2030 or
// three years after the implementing act of Article 7(8), whichever is later. A PASS or FAIL decided by the
// old rule therefore had no legal basis, and it was the only rule active on a fresh installation.
//
// Since 1.1.1 bootstrap installs NO rule. Regulatory content arrives only as a rule package that an
// operator loads on purpose. The literal below is kept for exactly two reasons:
//
//   1. migration 044 retires this rule on existing deployments, and only while it is still byte-for-byte
//      what bootstrap wrote; a test compares the migration's literals with this object so the two cannot
//      drift apart;
//   2. the integration suite needs a rule in force to exercise the assessment engine. It asks for it
//      through an explicit, default-off switch (below) that a production deployment never sets.

export const LEGACY_BOOTSTRAP_RULE = Object.freeze({
  ruleId: 'OPENPPWR-DEMO-RC',
  version: '1.0.0',
  sourceReference: 'Regulation (EU) 2025/40 demonstration subset; non-authoritative',
  publicationDate: '2025-02-28',
  effectiveFrom: '2025-01-01',
  lifecycleStatus: 'draft',
  reviewerStatus: 'requires_human_regulatory_review',
  requiredInputs: Object.freeze(['recycledContentPct']),
  requiredEvidence: Object.freeze(['RECYCLED_CONTENT_DECLARATION']),
  applicability: Object.freeze({ countries: Object.freeze([]), packagingTypes: Object.freeze(['sales', 'grouped', 'reusable']) }),
  checks: Object.freeze([Object.freeze({ id: 'minimum-recycled-content', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' })]),
  explanationKeys: Object.freeze(['assessment.recycled_content.minimum']),
});

// The one accepted value. A boolean-looking value would be set by habit; this one has to be typed on purpose.
export const TEST_FIXTURE_SWITCH = 'OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE';
export const TEST_FIXTURE_SWITCH_VALUE = 'legacy-demo-rule-not-for-production';

// The fixture rule has no basis in the Regulation, so it must never exist on a deployment that is meant to
// be used. The switch is therefore valid only on the channels the test suites run on. The release image is
// built with channel `community`; the unset default is the private release candidate used by the suites.
export const FIXTURE_ALLOWED_CHANNELS = Object.freeze(['test', 'private-release-candidate']);

export function releaseChannel(environment = process.env) {
  return environment.OPENPPWR_RELEASE_CHANNEL || 'private-release-candidate';
}

// A startup finding, in the shape of `demoProfileFinding`: fatal when the switch is set to anything at all on a
// channel that is not a test channel. A set-but-wrong value is refused too, because it still shows that
// someone tried to carry the test configuration onto a deployment.
export function fixtureSwitchFinding(environment = process.env) {
  const value = environment[TEST_FIXTURE_SWITCH];
  if (value === undefined || value === '') return null;
  const channel = releaseChannel(environment);
  if (FIXTURE_ALLOWED_CHANNELS.includes(channel)) return null;
  return {
    fatal: true,
    message: `${TEST_FIXTURE_SWITCH} is set on release channel "${channel}". The switch installs a non-authoritative test rule and is accepted only on channels ${FIXTURE_ALLOWED_CHANNELS.join(', ')}; remove it from this deployment.`,
  };
}

export function legacyRuleFixtureRequested(environment = process.env) {
  const finding = fixtureSwitchFinding(environment);
  if (finding) throw new Error(finding.message);
  return environment[TEST_FIXTURE_SWITCH] === TEST_FIXTURE_SWITCH_VALUE;
}

// Installs the legacy rule into a tenant. Only reachable through the switch above (bootstrap) or by a test
// that names it explicitly.
export async function insertLegacyBootstrapRule(client, tenantId) {
  const rule = LEGACY_BOOTSTRAP_RULE;
  await client.query(
    `INSERT INTO rule_versions (tenant_id,rule_id,version,source_reference,publication_date,effective_from,lifecycle_status,reviewer_status,required_inputs,required_evidence,applicability,checks,explanation_keys)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb)`,
    [tenantId, rule.ruleId, rule.version, rule.sourceReference, rule.publicationDate, rule.effectiveFrom, rule.lifecycleStatus, rule.reviewerStatus,
      JSON.stringify(rule.requiredInputs), JSON.stringify(rule.requiredEvidence), JSON.stringify(rule.applicability), JSON.stringify(rule.checks), JSON.stringify(rule.explanationKeys)],
  );
}
