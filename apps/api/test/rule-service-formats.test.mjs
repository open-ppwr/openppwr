// Loading rule packages of both formats through the rule service, on an in-memory stand-in for the database:
//   * a format 1 package is stored as before and the answer carries the notice that it was read as rules about packaging;
//   * a format 2 rule about another subject is stored with its subject kind, and one about a packaging is stored without the column;
//   * the same rule version restated with another subject kind is refused, and restated unchanged is accepted although the database hands
//     its objects back in another key order;
//   * the structural scope of format 2 is stored as conditions the engine reads.
// The stand-in answers only the statements the service issues; a statement it does not know fails the test.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { importRulePackage, decidingContent, storedDecidingContent } from '../src/rule-service.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));

function memory() {
  const state = { versions: [], packages: [], statements: [] };
  const client = {
    openppwrActorCredential: 'credential',
    release() {},
    async query(sql, params = []) {
      const text = String(sql);
      state.statements.push({ text, params });
      if (/^(BEGIN|COMMIT|ROLLBACK)/u.test(text) || /set_config/u.test(text)) return { rowCount: 0, rows: [] };
      if (/FROM rule_packages WHERE package_id/u.test(text)) {
        const found = state.packages.find((item) => item.id === params[0] && item.version === params[1]);
        return { rowCount: found ? 1 : 0, rows: found ? [{ digest: found.digest }] : [] };
      }
      if (/FROM rule_versions WHERE rule_id=\$1 AND version=\$2/u.test(text)) {
        const found = state.versions.find((row) => row.rule_id === params[0] && row.version === params[1]);
        return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
      }
      if (/^INSERT INTO rule_versions/u.test(text)) {
        const columns = text.slice(text.indexOf('(') + 1, text.indexOf(')')).split(',');
        const row = Object.fromEntries(columns.map((column, index) => [column, params[index]]));
        const parsed = { ...row };
        for (const key of ['required_inputs', 'required_evidence', 'applicability', 'checks']) parsed[key] = JSON.parse(row[key]);
        // A jsonb column returns its objects with the shorter keys first.
        const jsonbOrder = (value) => (Array.isArray(value) ? value.map(jsonbOrder) : (value && typeof value === 'object'
          ? Object.fromEntries(Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).map((key) => [key, jsonbOrder(value[key])])) : value));
        parsed.applicability = jsonbOrder(parsed.applicability);
        parsed.checks = jsonbOrder(parsed.checks);
        parsed.effective_from = new Date(`${row.effective_from}T00:00:00.000Z`);
        parsed.effective_to = row.effective_to ? new Date(`${row.effective_to}T00:00:00.000Z`) : null;
        state.versions.push(parsed);
        return { rowCount: 1, rows: [] };
      }
      if (/^INSERT INTO rule_packages/u.test(text)) {
        state.packages.push({ id: params[1], version: params[2], digest: params[8], schema: params[3] });
        return { rowCount: 1, rows: [] };
      }
      if (/append_openppwr_audit_event/u.test(text)) return { rowCount: 1, rows: [{ event_id: '1', event_hash: 'h', previous_hash: 'p' }] };
      // reconcileEvidenceRequirements: nothing to reconcile in this stand-in.
      return { rowCount: 0, rows: [] };
    },
  };
  return { state, pool: { connect: async () => client } };
}

const identity = { tenantId: '00000000-0000-4000-8000-000000000001', actorId: '00000000-0000-4000-8000-000000000002', credentialHash: null };

// A rule reads only inputs that the contract computes for the subject of the rule (a packaging input is not one of an operator on a market), so the input follows the kind.
const SCOPE = {
  operator_market: { input: 'subject.eprApplicationPackagingCount', operator: 'gte', value: 1 },
  operator: { input: 'subject.authorisedRepresentativeDesignated', operator: 'eq', value: true },
  packaging: { input: 'recycledContentPct', operator: 'gte', value: 1 },
};
function rule2(overrides = {}) {
  const { input, operator, value } = SCOPE[overrides.subjectKind ?? 'operator_market'];
  return {
    ruleId: 'TEST-SERVICE-RULE', version: '1.0.0', subjectKind: 'operator_market', sourceReference: 'Test rule; no regulatory content.',
    legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 1' }, publicationDate: '2025-01-22', effectiveFrom: '2026-08-12',
    lifecycleStatus: 'draft', reviewerStatus: 'requires_human_regulatory_review', requiredInputs: [input], requiredEvidence: [],
    applicability: { countries: [], inputConditions: [{ id: 'a', input, operator, value }] },
    checks: [{ id: 'c1', input, operator, value, explanationKey: 'assessment.test' }], ...overrides,
  };
}
const package2 = (rules, version = '1') => ({
  schemaVersion: 'rule-package-2', packageId: 'service-test', packageVersion: version, issuer: 'test', issuedAt: '2026-12-23T00:00:00.000Z', jurisdiction: 'EU', rules,
});

test('a format 1 package is stored as before and the answer says it was read as rules about packaging', async () => {
  const { pool, state } = memory();
  const document = JSON.parse(readFileSync(`${repo}docs/examples/demonstration-rule-package.json`, 'utf8'));
  const result = await importRulePackage(pool, identity, { document });
  assert.equal(result.imported, true);
  assert.equal(result.schemaVersion, 'rule-package-1');
  assert.deepEqual(result.warnings.map((warning) => warning.code), ['RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING', 'RULE_PACKAGE_FORMAT_1_NEEDS_REMOVED_FIELDS']);
  const inserts = state.statements.filter((item) => /^INSERT INTO rule_versions/u.test(item.text));
  assert.ok(inserts.length > 0);
  assert.ok(inserts.every((item) => !item.text.includes('subject_kind')), 'format 1 rules are written without the subject column');
  assert.ok(state.versions.every((row) => row.subject_kind === undefined));
});

test('a format 2 rule about another subject is stored with its kind; one about a packaging is stored without the column; no notice is given', async () => {
  const { pool, state } = memory();
  const result = await importRulePackage(pool, identity, { document: package2([rule2(), rule2({ ruleId: 'TEST-SERVICE-PACKAGING', subjectKind: 'packaging' })]) });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.rulesAdded, 2);
  const byId = Object.fromEntries(state.versions.map((row) => [row.rule_id, row]));
  assert.equal(byId['TEST-SERVICE-RULE'].subject_kind, 'operator_market');
  assert.equal(byId['TEST-SERVICE-PACKAGING'].subject_kind, undefined);
  // Control: the audit payload names the format and the kinds.
  const audit = state.statements.find((item) => /append_openppwr_audit_event/u.test(item.text));
  const payload = JSON.parse(audit.params[4]);
  assert.equal(payload.schemaVersion, 'rule-package-2');
  assert.deepEqual(payload.subjectKinds, ['operator_market', 'packaging']);
});

test('the same rule version stated with another subject kind is refused; stated unchanged it is accepted, whatever order the database returns keys in', async () => {
  const { pool } = memory();
  await importRulePackage(pool, identity, { document: package2([rule2()], '1') });
  await assert.rejects(importRulePackage(pool, identity, { document: package2([rule2({ subjectKind: 'operator' })], '2') }),
    (error) => error.code === 'RULE_VERSION_IMMUTABLE' && error.status === 409);
  const again = await importRulePackage(pool, identity, { document: package2([rule2()], '3') });
  assert.equal(again.rulesUnchanged, 1);
  assert.equal(again.rulesAdded, 0);
  // Control: a changed check value under the same version is still refused.
  const changed = rule2({ checks: [{ id: 'c1', input: 'subject.eprApplicationPackagingCount', operator: 'gte', value: 2, explanationKey: 'assessment.test' }] });
  await assert.rejects(importRulePackage(pool, identity, { document: package2([changed], '4') }), (error) => error.code === 'RULE_VERSION_IMMUTABLE');
});

test('a rule stored before subject kinds existed is a rule about a packaging: restating it as a packaging rule is the same rule, as another kind it is not', () => {
  const rule = { ...rule2({ subjectKind: 'packaging' }) };
  const row = { required_inputs: rule.requiredInputs, required_evidence: [], applicability: rule.applicability, checks: rule.checks, effective_from: new Date('2026-08-12T00:00:00.000Z'), effective_to: null };
  const validatedLike = { ...rule, effectiveTo: null };
  assert.equal(storedDecidingContent(row), decidingContent(validatedLike));
  assert.notEqual(storedDecidingContent(row), decidingContent({ ...validatedLike, subjectKind: 'operator' }));
});

test('the structural scope of format 2 is stored as the conditions the engine reads, beside the authored keys', async () => {
  const { pool, state } = memory();
  const scoped = rule2({
    ruleId: 'TEST-SERVICE-SCOPED', subjectKind: 'packaging', requiredInputs: ['recycledContentPct', 'packagingLevel', 'reusable'],
    applicability: { countries: [], packagingLevels: ['transport'], reusable: true },
  });
  await importRulePackage(pool, identity, { document: package2([scoped]) });
  const stored = state.versions.find((row) => row.rule_id === 'TEST-SERVICE-SCOPED').applicability;
  assert.deepEqual(stored.packagingLevels, ['transport']);
  assert.equal(stored.reusable, true);
  assert.deepEqual(stored.inputConditions.map((condition) => `${condition.input} ${condition.operator} ${condition.value}`).sort(), ['packagingLevel eq transport', 'reusable eq true']);
  // And the same package again is the same rule, although the stored form carries the derived conditions.
  const again = await importRulePackage(pool, identity, { document: package2([scoped], '2') });
  assert.equal(again.rulesUnchanged, 1);
});

test('the contract is right and the old fixture was wrong: a rule about an operator on a market that reads a packaging input is refused, naming the input', async () => {
  const { pool } = memory();
  const wrong = rule2({ requiredInputs: ['recycledContentPct'], applicability: { countries: [] }, checks: [{ id: 'c1', input: 'recycledContentPct', operator: 'gte', value: 1, explanationKey: 'assessment.test' }] });
  await assert.rejects(importRulePackage(pool, identity, { document: package2([wrong]) }), (error) => error.code === 'RULE_INPUT_NOT_FOR_SUBJECT' && /recycledContentPct/u.test(error.message));
});
