// SPDX-License-Identifier: Apache-2.0
//
// 1.1.1: bootstrap installs no rule, and migration 044 knows exactly which rule it is allowed to retire.
// No database needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { LEGACY_BOOTSTRAP_RULE, TEST_FIXTURE_SWITCH, TEST_FIXTURE_SWITCH_VALUE, fixtureSwitchFinding, legacyRuleFixtureRequested } from '../src/bootstrap-rule.mjs';

const read = (relative) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const migration = read('../../../packages/database/migrations/044_retire_bootstrap_demo_rule.sql');

test('neither the API bootstrap nor the provisioning script inserts a rule on its own', () => {
  for (const [name, source] of [['apps/api/src/app.mjs', read('../src/app.mjs')], ['scripts/acme/provision-synthetic-tenant.mjs', read('../../../scripts/acme/provision-synthetic-tenant.mjs')]]) {
    assert.doesNotMatch(source, /INSERT INTO rule_versions/u, `${name} must not contain a literal rule INSERT`);
    assert.doesNotMatch(source, /VALUES[^;]*OPENPPWR-DEMO-RC/u, `${name} must not carry the retired rule as a literal`);
    // The only path to the legacy rule is the explicit switch.
    assert.match(source, /legacyRuleFixtureRequested\(\)/u, `${name} must gate the legacy rule behind the switch`);
  }
});

test('the test switch is off by default and accepts exactly one value', () => {
  assert.equal(legacyRuleFixtureRequested({}), false);
  for (const value of ['', 'true', '1', 'yes', 'legacy-demo-rule', 'LEGACY-DEMO-RULE-NOT-FOR-PRODUCTION']) {
    assert.equal(legacyRuleFixtureRequested({ [TEST_FIXTURE_SWITCH]: value }), false, `"${value}" must not enable it`);
  }
  assert.equal(legacyRuleFixtureRequested({ [TEST_FIXTURE_SWITCH]: TEST_FIXTURE_SWITCH_VALUE }), true);
});

test('migration 044 compares against exactly the rule that 1.1.0 bootstrap wrote', () => {
  const rule = LEGACY_BOOTSTRAP_RULE;
  const expected = [
    `rule_id = '${rule.ruleId}'`,
    `version = '${rule.version}'`,
    `lifecycle_status = '${rule.lifecycleStatus}'`,
    `source_reference = '${rule.sourceReference}'`,
    `publication_date = DATE '${rule.publicationDate}'`,
    `effective_from = DATE '${rule.effectiveFrom}'`,
    `reviewer_status = '${rule.reviewerStatus}'`,
    `required_inputs = '${JSON.stringify(rule.requiredInputs)}'::jsonb`,
    `required_evidence = '${JSON.stringify(rule.requiredEvidence)}'::jsonb`,
    `applicability = '${JSON.stringify(rule.applicability)}'::jsonb`,
    `checks = '${JSON.stringify(rule.checks)}'::jsonb`,
    `explanation_keys = '${JSON.stringify(rule.explanationKeys)}'::jsonb`,
  ];
  for (const fragment of expected) assert.ok(migration.includes(fragment), `migration 044 does not contain: ${fragment}`);
  // Only an unchanged rule: no package, no legal basis, default precedence, no end date.
  for (const fragment of ['effective_to IS NULL', 'precedence = 0', 'legal_basis IS NULL', 'package_id IS NULL', 'package_version IS NULL']) {
    assert.ok(migration.includes(fragment), `migration 044 does not require: ${fragment}`);
  }
});

test('migration 044 withdraws, never deletes, and writes its audit event with the canonical v2 hash', () => {
  assert.match(migration, /SET lifecycle_status = 'withdrawn'/u);
  assert.doesNotMatch(migration, /DELETE FROM rule_versions|DROP TABLE|ALTER TABLE rule_versions/u);
  assert.match(migration, /openppwr_audit_canonical_hash_v2/u);
  assert.match(migration, /'sql-canonical-v2'/u);
});

test('the legacy rule is recorded as it was, including the publication date it got wrong', () => {
  // Regulation (EU) 2025/40 was published on 22 January 2025. The retired rule said 2025-02-28; the literal
  // stays as it was because migration 044 matches rows by it.
  assert.equal(LEGACY_BOOTSTRAP_RULE.publicationDate, '2025-02-28');
  assert.equal(LEGACY_BOOTSTRAP_RULE.checks[0].value, 30);
});

test('the switch is refused, not ignored, on the community and any non-test channel', () => {
  const on = { [TEST_FIXTURE_SWITCH]: TEST_FIXTURE_SWITCH_VALUE };
  for (const channel of ['community', 'production', 'private-rc', 'anything-else']) {
    const environment = { ...on, OPENPPWR_RELEASE_CHANNEL: channel };
    assert.equal(fixtureSwitchFinding(environment).fatal, true, channel);
    assert.throws(() => legacyRuleFixtureRequested(environment), /release channel/u, channel);
    // a wrong value is refused too
    assert.equal(fixtureSwitchFinding({ [TEST_FIXTURE_SWITCH]: 'true', OPENPPWR_RELEASE_CHANNEL: channel }).fatal, true, `wrong value on ${channel}`);
  }
  // controls: the channels the suites run on still work, and an unset switch never matters
  for (const channel of [undefined, 'test', 'private-release-candidate']) {
    const environment = channel ? { ...on, OPENPPWR_RELEASE_CHANNEL: channel } : { ...on };
    assert.equal(fixtureSwitchFinding(environment), null, String(channel));
    assert.equal(legacyRuleFixtureRequested(environment), true, String(channel));
  }
  assert.equal(fixtureSwitchFinding({ OPENPPWR_RELEASE_CHANNEL: 'community' }), null);
  assert.equal(legacyRuleFixtureRequested({ OPENPPWR_RELEASE_CHANNEL: 'community' }), false);
});

test('the server refuses to start with the switch on a deployment channel', () => {
  assert.match(read('../src/server.mjs'), /fixtureSwitchFinding\(process\.env\)/u);
});
