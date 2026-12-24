import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signBytes } from 'node:crypto';
import test from 'node:test';

import {
  RULE_PACKAGE_SCHEMA_VERSION,
  canonicalRulePackage,
  compareRuleVersions,
  describeRuleCollisions,
  evaluateInputConditions,
  rulePackageDigest,
  rulePackageSupportState,
  selectApplicableRules,
  validateRulePackage,
  verifyRulePackageSignature,
} from '../src/index.mjs';

function rule(overrides = {}) {
  return {
    ruleId: 'RECYCLED-CONTENT',
    version: '1.0.0',
    sourceReference: 'Regulation (EU) 2025/40, demonstration subset; non-authoritative',
    legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 7' },
    publicationDate: '2025-02-28',
    effectiveFrom: '2025-01-01',
    lifecycleStatus: 'draft',
    reviewerStatus: 'requires_human_regulatory_review',
    requiredInputs: ['recycledContentPct'],
    requiredEvidence: ['RECYCLED_CONTENT_DECLARATION'],
    applicability: { countries: [], packagingTypes: ['sales'] },
    checks: [{ id: 'minimum-recycled-content', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' }],
    ...overrides,
  };
}

function rulePackage(overrides = {}) {
  return {
    schemaVersion: RULE_PACKAGE_SCHEMA_VERSION,
    packageId: 'demonstration-core',
    packageVersion: '2026.09.1',
    issuer: 'OpenPPWR demonstration',
    issuedAt: '2026-09-14T00:00:00.000Z',
    jurisdiction: 'EU',
    rules: [rule()],
    ...overrides,
  };
}

function rejects(code, candidate) {
  assert.throws(() => validateRulePackage(candidate), (error) => error.code === code, `expected ${code}`);
}

test('a well formed package validates and normalises its optional fields', () => {
  const validated = validateRulePackage(rulePackage());
  assert.equal(validated.rules.length, 1);
  assert.equal(validated.rules[0].effectiveTo, null);
  assert.equal(validated.rules[0].precedence, 0);
  assert.deepEqual(validated.rules[0].explanationKeys, ['assessment.recycled_content.minimum']);
  assert.equal(validated.supportedUntil, null);
  assert.equal(validated.signature, null);
});

test('an unknown schema version is refused rather than read with this build assumptions', () => {
  rejects('RULE_PACKAGE_SCHEMA_UNSUPPORTED', rulePackage({ schemaVersion: 'rule-package-3' }));
});

test('a rule without checks is refused because it would pass everything it applies to', () => {
  rejects('RULE_WITHOUT_CHECKS', rulePackage({ rules: [rule({ checks: [] })] }));
});

test('a check reading an input the rule does not require is refused', () => {
  // Otherwise the absent field compares false and a missing input reads as FAIL rather than UNKNOWN.
  rejects('RULE_CHECK_INPUT_UNDECLARED', rulePackage({ rules: [rule({ requiredInputs: ['somethingElse'] })] }));
});

test('an operator the engine cannot evaluate is refused at load time, not at evaluation time', () => {
  rejects('RULE_OPERATOR_UNSUPPORTED', rulePackage({ rules: [rule({ checks: [{ ...rule().checks[0], operator: 'matches' }] })] }));
});

test('a rule that does not name its article is refused', () => {
  rejects('RULE_LEGAL_BASIS_MISSING', rulePackage({ rules: [rule({ legalBasis: { act: 'Regulation (EU) 2025/40' } })] }));
  rejects('RULE_METADATA_MISSING', rulePackage({ rules: [rule({ legalBasis: null })] }));
});

test('impossible calendar dates are refused instead of rolling forward', () => {
  rejects('RULE_DATE_INVALID', rulePackage({ rules: [rule({ effectiveFrom: '2026-02-31' })] }));
});

test('a rule that ends before it begins is refused', () => {
  rejects('RULE_DATE_RANGE_INVALID', rulePackage({ rules: [rule({ effectiveFrom: '2026-01-01', effectiveTo: '2025-12-31' })] }));
});

test('the same rule and version declared twice in one package is refused', () => {
  rejects('RULE_PACKAGE_DUPLICATE_RULE', rulePackage({ rules: [rule(), rule()] }));
});

test('an empty package is refused', () => {
  rejects('RULE_PACKAGE_EMPTY', rulePackage({ rules: [] }));
});

test('canonical form is independent of key order and of the signature block', () => {
  const plain = validateRulePackage(rulePackage());
  const reordered = validateRulePackage({ rules: [rule()], jurisdiction: 'EU', issuedAt: '2026-09-14T00:00:00.000Z', issuer: 'OpenPPWR demonstration', packageVersion: '2026.09.1', packageId: 'demonstration-core', schemaVersion: RULE_PACKAGE_SCHEMA_VERSION });
  assert.equal(canonicalRulePackage(plain), canonicalRulePackage(reordered));
  assert.equal(rulePackageDigest(plain), rulePackageDigest(reordered));

  const withSignature = validateRulePackage(rulePackage({ signature: { algorithm: 'ed25519', value: 'AAAA' } }));
  assert.equal(canonicalRulePackage(withSignature), canonicalRulePackage(plain));
});

test('a differing threshold produces a different digest', () => {
  const changed = rulePackage({ rules: [rule({ checks: [{ ...rule().checks[0], value: 35 }] })] });
  assert.notEqual(rulePackageDigest(rulePackage()), rulePackageDigest(changed));
});

test('an unsigned package is accepted and reported as unsigned', () => {
  const result = verifyRulePackageSignature(rulePackage(), null);
  assert.deepEqual(result, { signed: false, verified: false, publicKeySha256: null });
});

test('a correctly signed package verifies, and any edit to it stops verifying', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const unsigned = validateRulePackage(rulePackage());
  const value = signBytes(null, Buffer.from(canonicalRulePackage(unsigned), 'utf8'), privateKey).toString('base64');
  const signed = { ...rulePackage(), signature: { algorithm: 'ed25519', value } };

  const verified = verifyRulePackageSignature(signed, pem);
  assert.equal(verified.signed, true);
  assert.equal(verified.verified, true);

  const tampered = { ...signed, rules: [rule({ checks: [{ ...rule().checks[0], value: 5 }] })] };
  assert.throws(() => verifyRulePackageSignature(tampered, pem), (error) => error.code === 'RULE_PACKAGE_SIGNATURE_INVALID');
});

test('a signature from a different key is refused', () => {
  const issuer = generateKeyPairSync('ed25519');
  const stranger = generateKeyPairSync('ed25519');
  const unsigned = validateRulePackage(rulePackage());
  const value = signBytes(null, Buffer.from(canonicalRulePackage(unsigned), 'utf8'), issuer.privateKey).toString('base64');
  const signed = { ...rulePackage(), signature: { algorithm: 'ed25519', value } };
  assert.throws(
    () => verifyRulePackageSignature(signed, stranger.publicKey.export({ type: 'spki', format: 'pem' })),
    (error) => error.code === 'RULE_PACKAGE_SIGNATURE_INVALID',
  );
});

test('a signed package without a key, and an unsupported algorithm, are both refused', () => {
  assert.throws(() => verifyRulePackageSignature(rulePackage({ signature: { algorithm: 'ed25519', value: 'AAAA' } }), null), (error) => error.code === 'RULE_PACKAGE_KEY_REQUIRED');
  const { publicKey } = generateKeyPairSync('ed25519');
  assert.throws(
    () => verifyRulePackageSignature(rulePackage({ signature: { algorithm: 'rsa', value: 'AAAA' } }), publicKey.export({ type: 'spki', format: 'pem' })),
    (error) => error.code === 'RULE_PACKAGE_SIGNATURE_ALGORITHM_UNSUPPORTED',
  );
});

test('version comparison orders numerically, not lexicographically', () => {
  assert.equal(compareRuleVersions('1.10.0', '1.9.0'), 1);
  assert.equal(compareRuleVersions('2026.09.1', '2026.10.1'), -1);
  assert.equal(compareRuleVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareRuleVersions('1.0.0', '1.0'), 1);
});

test('two different rule identifiers both stay in force', () => {
  const rules = validateRulePackage(rulePackage({
    rules: [rule(), rule({ ruleId: 'EMPTY-SPACE', checks: [{ id: 'ratio', input: 'emptySpaceRatio', operator: 'lte', value: 0.5, explanationKey: 'assessment.empty_space.maximum' }], requiredInputs: ['emptySpaceRatio'] })],
  })).rules;
  const selected = selectApplicableRules(rules, { at: new Date('2026-09-14T00:00:00.000Z') });
  assert.deepEqual(selected.map((item) => item.ruleId), ['EMPTY-SPACE', 'RECYCLED-CONTENT']);
});

test('two versions of the same rule collide and exactly one wins, by effective date then version', () => {
  const rules = validateRulePackage(rulePackage({
    rules: [rule({ version: '1.0.0' }), rule({ version: '2.0.0', effectiveFrom: '2026-01-01' })],
  })).rules;
  const selected = selectApplicableRules(rules, { at: new Date('2026-09-14T00:00:00.000Z') });
  assert.equal(selected.length, 1);
  assert.equal(selected[0].version, '2.0.0');

  const collisions = describeRuleCollisions(rules, { at: new Date('2026-09-14T00:00:00.000Z') });
  assert.deepEqual(collisions, [{ ruleId: 'RECYCLED-CONTENT', selectedVersion: '2.0.0', supersededVersions: ['1.0.0'] }]);
});

test('explicit precedence outranks a later effective date', () => {
  const rules = validateRulePackage(rulePackage({
    rules: [rule({ version: '1.0.0', precedence: 10 }), rule({ version: '2.0.0', effectiveFrom: '2026-01-01' })],
  })).rules;
  assert.equal(selectApplicableRules(rules, { at: new Date('2026-09-14T00:00:00.000Z') })[0].version, '1.0.0');
});

test('selection respects the effective window and the withdrawn status', () => {
  const rules = validateRulePackage(rulePackage({
    rules: [
      rule({ ruleId: 'FUTURE', effectiveFrom: '2027-01-01' }),
      rule({ ruleId: 'PAST', effectiveFrom: '2024-01-01', effectiveTo: '2024-12-31' }),
      rule({ ruleId: 'GONE', lifecycleStatus: 'withdrawn' }),
      rule({ ruleId: 'LIVE' }),
    ],
  })).rules;
  assert.deepEqual(selectApplicableRules(rules, { at: new Date('2026-09-14T00:00:00.000Z') }).map((item) => item.ruleId), ['LIVE']);
});

test('drafts can be excluded, which is what an approved-only deployment needs', () => {
  const rules = validateRulePackage(rulePackage({ rules: [rule({ ruleId: 'DRAFT' }), rule({ ruleId: 'APPROVED', lifecycleStatus: 'approved' })] })).rules;
  assert.deepEqual(selectApplicableRules(rules, { at: new Date('2026-09-14T00:00:00.000Z'), includeDrafts: false }).map((item) => item.ruleId), ['APPROVED']);
});

test('selection is stable: the same rules in a different order select the same rule', () => {
  const built = validateRulePackage(rulePackage({ rules: [rule({ version: '1.0.0' }), rule({ version: '1.1.0' }), rule({ version: '1.10.0' })] })).rules;
  const forward = selectApplicableRules(built, { at: new Date('2026-09-14T00:00:00.000Z') })[0].version;
  const backward = selectApplicableRules([...built].reverse(), { at: new Date('2026-09-14T00:00:00.000Z') })[0].version;
  assert.equal(forward, '1.10.0');
  assert.equal(backward, '1.10.0');
});

test('a package past its support date keeps working and says so', () => {
  const maintained = validateRulePackage(rulePackage({ supportedUntil: '2027-01-01T00:00:00.000Z' }));
  assert.equal(rulePackageSupportState(maintained, new Date('2026-09-14T00:00:00.000Z')).state, 'SUPPORTED');

  const lapsed = rulePackageSupportState(maintained, new Date('2027-03-02T00:00:00.000Z'));
  assert.equal(lapsed.state, 'SUPPORT_EXPIRED');
  assert.equal(lapsed.daysSinceSupportEnded, 60);

  // The rules themselves are untouched by the support state: nothing is disabled when maintenance ends.
  assert.equal(selectApplicableRules(maintained.rules, { at: new Date('2027-03-02T00:00:00.000Z') }).length, 1);

  assert.equal(rulePackageSupportState(validateRulePackage(rulePackage())).state, 'UNMAINTAINED');
});

// ---------------------------------------------------------------------------------------------------------
// applicability.inputConditions
// ---------------------------------------------------------------------------------------------------------

const FOOD_CONDITION = { id: 'food-contact-only', input: 'substances.foodContact', operator: 'eq', value: true };
function conditional(conditions, overrides = {}) {
  return rulePackage({
    rules: [rule({
      requiredInputs: ['recycledContentPct', 'substances.foodContact'],
      applicability: { countries: [], packagingTypes: [], inputConditions: conditions },
      ...overrides,
    })],
  });
}

test('input conditions validate and are carried into the normalised rule; without them the form is unchanged', () => {
  const validated = validateRulePackage(conditional([FOOD_CONDITION]));
  assert.deepEqual(validated.rules[0].applicability.inputConditions, [FOOD_CONDITION]);
  assert.equal('inputConditions' in validateRulePackage(rulePackage()).rules[0].applicability, false, 'no empty list is added, so existing digests do not move');
  assert.equal('inputConditions' in validateRulePackage(conditional([])).rules[0].applicability, false);
  // The conditions are part of the signed content: changing one changes the digest.
  assert.notEqual(rulePackageDigest(validateRulePackage(conditional([FOOD_CONDITION]))), rulePackageDigest(validateRulePackage(conditional([{ ...FOOD_CONDITION, value: false }]))));
});

test('a condition on an input the rule does not require is refused (negative control: declared, it loads)', () => {
  rejects('RULE_CONDITION_INPUT_UNDECLARED', rulePackage({ rules: [rule({ applicability: { countries: [], packagingTypes: [], inputConditions: [FOOD_CONDITION] } })] }));
  assert.doesNotThrow(() => validateRulePackage(conditional([FOOD_CONDITION])));
});

test('a condition with an unknown operator is refused, whatever the closed list does contain', () => {
  rejects('RULE_CONDITION_OPERATOR_UNSUPPORTED', conditional([{ ...FOOD_CONDITION, operator: 'matches' }]));
  rejects('RULE_CONDITION_OPERATOR_UNSUPPORTED', conditional([{ ...FOOD_CONDITION, operator: 'eval' }]));
  for (const operator of ['eq', 'neq', 'gte', 'gt', 'lte', 'lt', 'includes']) {
    assert.doesNotThrow(() => validateRulePackage(conditional([{ ...FOOD_CONDITION, operator, value: operator === 'eq' || operator === 'neq' || operator === 'includes' ? 'x' : 1 }])), operator);
  }
});

test('malformed conditions are refused: missing fields, null or structured values, non-numeric bound, duplicates, wrong container', () => {
  rejects('RULE_CONDITION_INVALID', conditional(['substances.foodContact']));
  rejects('RULE_CONDITION_INVALID', conditional([{ input: 'substances.foodContact', operator: 'eq', value: true }]));
  rejects('RULE_CONDITION_INVALID', conditional([{ ...FOOD_CONDITION, value: null }]));
  rejects('RULE_CONDITION_INVALID', conditional([{ ...FOOD_CONDITION, value: undefined }]));
  rejects('RULE_CONDITION_INVALID', conditional([{ ...FOOD_CONDITION, value: { $gt: 1 } }]));
  rejects('RULE_CONDITION_INVALID', conditional([{ ...FOOD_CONDITION, value: ['a'] }]));
  rejects('RULE_CONDITION_INVALID', conditional([{ ...FOOD_CONDITION, operator: 'gte', value: '5' }]));
  rejects('RULE_CONDITION_INVALID', conditional([{ ...FOOD_CONDITION, operator: 'lt', value: Number.NaN }]));
  rejects('RULE_CONDITION_DUPLICATE', conditional([FOOD_CONDITION, FOOD_CONDITION]));
  rejects('RULE_SCHEMA_INVALID', rulePackage({ rules: [rule({ applicability: { countries: [], packagingTypes: [], inputConditions: FOOD_CONDITION } })] }));
});

test('a misspelt applicability key is refused instead of silently widening the rule', () => {
  rejects('RULE_APPLICABILITY_KEY_UNKNOWN', rulePackage({ rules: [rule({ requiredInputs: ['recycledContentPct', 'substances.foodContact'], applicability: { countries: [], packagingTypes: [], inputCondition: [FOOD_CONDITION] } })] }));
});

test('conditions are data: an expression in the value is a literal, never evaluated', () => {
  const validated = validateRulePackage(conditional([{ ...FOOD_CONDITION, value: 'process.exit(1)' }]));
  const applicability = validated.rules[0].applicability;
  assert.equal(applicability.inputConditions[0].value, 'process.exit(1)');
  // A boolean input is not comparable with that string: unresolved, and nothing was executed.
  assert.equal(evaluateInputConditions(applicability, { 'substances.foodContact': true }).status, 'UNRESOLVED');
  // The same literal as a string input compares as a string and nothing more.
  assert.equal(evaluateInputConditions(applicability, { 'substances.foodContact': 'process.exit(1)' }).status, 'MET');
  assert.equal(evaluateInputConditions(applicability, { 'substances.foodContact': 'other' }).status, 'NOT_MET');
});

test('evaluateInputConditions: MET, NOT_MET, UNRESOLVED, and what counts as unresolved', () => {
  const food = { inputConditions: [FOOD_CONDITION] };
  assert.equal(evaluateInputConditions(food, { 'substances.foodContact': true }).status, 'MET');
  assert.equal(evaluateInputConditions(food, { 'substances.foodContact': false }).status, 'NOT_MET');
  for (const unset of [null, undefined, '']) {
    const result = evaluateInputConditions(food, { 'substances.foodContact': unset });
    assert.equal(result.status, 'UNRESOLVED', String(unset));
    assert.deepEqual(result.unresolvedInputs, ['substances.foodContact']);
  }
  assert.equal(evaluateInputConditions(food, {}).status, 'UNRESOLVED');
  // A present value of another type cannot be compared with certainty: unresolved, not "does not hold".
  for (const odd of ['true', 'false', 1, 0]) assert.equal(evaluateInputConditions(food, { 'substances.foodContact': odd }).status, 'UNRESOLVED', JSON.stringify(odd));
  // No conditions at all (also a legacy applicability): met.
  assert.equal(evaluateInputConditions({ countries: [], packagingTypes: [] }, {}).status, 'MET');
  assert.equal(evaluateInputConditions(undefined, {}).status, 'MET');
  // Conjunction: one definite failure outweighs an unresolved member; all must hold for MET.
  const two = { inputConditions: [FOOD_CONDITION, { id: 'mass', input: 'massG', operator: 'gte', value: 10 }] };
  assert.equal(evaluateInputConditions(two, { 'substances.foodContact': false, massG: null }).status, 'NOT_MET');
  assert.equal(evaluateInputConditions(two, { 'substances.foodContact': true, massG: null }).status, 'UNRESOLVED');
  assert.equal(evaluateInputConditions(two, { 'substances.foodContact': true, massG: 9.99 }).status, 'NOT_MET');
  assert.equal(evaluateInputConditions(two, { 'substances.foodContact': true, massG: 10 }).status, 'MET');
  assert.equal(evaluateInputConditions(two, { 'substances.foodContact': true, massG: Number.NaN }).status, 'UNRESOLVED');
});
