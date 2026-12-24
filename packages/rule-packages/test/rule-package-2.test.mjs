// Format `rule-package-2`: the subject of each rule, the structural scope that replaces `packagingTypes`, and format 1 left as it was.
//
// Each property has a control that can fail:
//   * format 1 packages keep their canonical form and digest (a stored digest of 1.4.0 is compared byte for byte);
//   * a package of format 2 without a subject kind, with `packagingTypes`, or with a subject kind outside the list is refused, and the
//     refusal names the successor or the list;
//   * a signature over a format 2 package fails when one rule is replaced;
//   * a rule scoped to transport packaging that is reusable covers neither a sales packaging nor a single-use transport packaging,
//     and the same rule read WITHOUT the structural conditions would cover both, so the test tells the two readings apart.

import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  PACKAGING_LEVELS,
  RULE_PACKAGE_SCHEMA_VERSION,
  RULE_PACKAGE_SCHEMA_VERSION_2,
  SUBJECT_KINDS,
  applicabilityForEvaluation,
  assertInputsInContract,
  canonicalRulePackage,
  describeRulePackageFormat,
  evaluateInputConditions,
  normalizeRulePackage,
  rulePackageDigest,
  ruleSubjectKind,
  selectApplicableRules,
  validateRulePackage,
  verifyRulePackageSignature,
} from '../src/index.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

function rule2(overrides = {}) {
  return {
    ruleId: 'TEST-SUBJECT-RULE',
    version: '1.0.0',
    subjectKind: 'packaging',
    sourceReference: 'Test rule; no regulatory content.',
    legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 1' },
    publicationDate: '2025-01-22',
    effectiveFrom: '2026-08-12',
    lifecycleStatus: 'draft',
    reviewerStatus: 'requires_human_regulatory_review',
    requiredInputs: ['recycledContentPct'],
    requiredEvidence: [],
    applicability: { countries: [] },
    checks: [{ id: 'c1', input: 'recycledContentPct', operator: 'gte', value: 1, explanationKey: 'assessment.test' }],
    ...overrides,
  };
}

function package2(rules = [rule2()], overrides = {}) {
  return {
    schemaVersion: RULE_PACKAGE_SCHEMA_VERSION_2,
    packageId: 'test-package-2',
    packageVersion: '1',
    issuer: 'test',
    issuedAt: '2026-12-23T00:00:00.000Z',
    jurisdiction: 'EU',
    rules,
    ...overrides,
  };
}

const refuses = (code, candidate, includes = []) => assert.throws(() => validateRulePackage(candidate), (error) => {
  assert.equal(error.code, code, error.message);
  for (const text of includes) assert.ok(error.message.includes(text), `${error.message} lacks ${text}`);
  return true;
});

test('format 1 packages keep their canonical form: the digest of each shipped package equals the digest recorded for 1.4.0', () => {
  const recorded = read('./fixtures/format1-digests.json');
  for (const [name, expected] of Object.entries(recorded)) {
    const document = JSON.parse(readFileSync(`${repo}docs/examples/${name}`, 'utf8'));
    assert.equal(document.schemaVersion, RULE_PACKAGE_SCHEMA_VERSION);
    const validated = validateRulePackage(document);
    assert.equal(rulePackageDigest(document), expected.digest, name);
    assert.equal(canonicalRulePackage(validated).length, expected.canonicalLength, name);
    assert.ok(validated.rules.every((rule) => !('subjectKind' in rule)), `${name}: a format 1 rule must not gain a subject kind in its canonical form`);
  }
});

test('control: the digest comparison can fail, a changed check value changes it', () => {
  const recorded = read('./fixtures/format1-digests.json');
  const document = JSON.parse(readFileSync(`${repo}docs/examples/demonstration-rule-package.json`, 'utf8'));
  document.rules[0].checks[0].value = 12345;
  assert.notEqual(rulePackageDigest(document), recorded['demonstration-rule-package.json'].digest);
});

test('a format 1 package is read as rules about packaging, and the loader says so', () => {
  const document = JSON.parse(readFileSync(`${repo}docs/examples/demonstration-rule-package.json`, 'utf8'));
  const validated = validateRulePackage(document);
  assert.ok(validated.rules.every((rule) => ruleSubjectKind(rule) === 'packaging'));
  assert.ok(normalizeRulePackage(validated).rules.every((rule) => rule.subjectKind === 'packaging'));
  const format = describeRulePackageFormat(validated);
  assert.deepEqual(format.subjectKinds, ['packaging']);
  assert.equal(format.warnings.length, 2);
  assert.equal(format.warnings[0].code, 'RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING');
  assert.equal(format.warnings[0].ruleCount, validated.rules.length);
  // The four demonstration rules are all scoped by the packaging type, a field version 2 data does not carry.
  assert.equal(format.warnings[1].code, 'RULE_PACKAGE_FORMAT_1_NEEDS_REMOVED_FIELDS');
  assert.deepEqual(format.warnings[1].ruleIds, ['DEMO-CONTAINMENT', 'DEMO-EMPTY-SPACE', 'DEMO-MASS-BALANCE', 'DEMO-RECYCLED-CONSISTENCY']);
  assert.deepEqual(format.warnings[1].fields, ['packagingType']);
  // Control: the same package with the scope taken off draws only the first notice.
  const unscoped = JSON.parse(JSON.stringify(document));
  for (const rule of unscoped.rules) rule.applicability.packagingTypes = [];
  assert.deepEqual(describeRulePackageFormat(validateRulePackage(unscoped)).warnings.map((warning) => warning.code), ['RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING']);
});

test('control: a format 2 package draws no format notice, and a format 1 package that states subjectKind is refused', () => {
  assert.deepEqual(describeRulePackageFormat(validateRulePackage(package2())).warnings, []);
  const mislabelled = package2([rule2()], { schemaVersion: RULE_PACKAGE_SCHEMA_VERSION });
  refuses('RULE_SUBJECT_KIND_NOT_IN_FORMAT_1', mislabelled, [RULE_PACKAGE_SCHEMA_VERSION_2]);
});

test('a format 2 package validates and carries the subject kind of each rule', () => {
  const kinds = SUBJECT_KINDS.map((kind, index) => rule2({ ruleId: `TEST-${kind.toUpperCase()}`, subjectKind: kind, version: `1.0.${index}` }));
  const validated = validateRulePackage(package2(kinds));
  assert.equal(validated.schemaVersion, RULE_PACKAGE_SCHEMA_VERSION_2);
  assert.deepEqual(validated.rules.map((rule) => rule.subjectKind).sort(), [...SUBJECT_KINDS].sort());
  assert.deepEqual(describeRulePackageFormat(validated).subjectKinds, [...SUBJECT_KINDS].sort());
});

test('a format 2 rule without subjectKind is refused; so is a kind outside the closed list, and the refusal lists the kinds', () => {
  const missing = rule2();
  delete missing.subjectKind;
  refuses('RULE_SUBJECT_KIND_MISSING', package2([missing]), SUBJECT_KINDS);
  refuses('RULE_SUBJECT_KIND_INVALID', package2([rule2({ subjectKind: 'plant' })]), ['plant']);
  refuses('RULE_SUBJECT_KIND_MISSING', package2([rule2({ subjectKind: null })]));
});

test('format 2 refuses applicability.packagingTypes, empty or not, and names the successors', () => {
  for (const packagingTypes of [[], ['transport']]) {
    refuses('RULE_PACKAGING_TYPES_NOT_IN_FORMAT_2', package2([rule2({ applicability: { countries: [], packagingTypes } })]), ['packagingLevels', 'reusable']);
  }
  // Control: the same block is accepted in format 1.
  const v1 = { ...package2([]), schemaVersion: RULE_PACKAGE_SCHEMA_VERSION, rules: [(() => { const rule = rule2({ applicability: { countries: [], packagingTypes: ['transport'] } }); delete rule.subjectKind; return rule; })()] };
  assert.doesNotThrow(() => validateRulePackage(v1));
});

test('structural scope: levels and reusable are validated', () => {
  const declared = ['recycledContentPct', 'packagingLevel', 'reusable'];
  refuses('RULE_PACKAGING_LEVEL_INVALID', package2([rule2({ requiredInputs: declared, applicability: { packagingLevels: ['pallet'] } })]), ['pallet']);
  refuses('RULE_PACKAGING_LEVEL_INVALID', package2([rule2({ requiredInputs: declared, applicability: { packagingLevels: ['sales', 'sales'] } })]));
  refuses('RULE_REUSABLE_INVALID', package2([rule2({ requiredInputs: declared, applicability: { reusable: 'yes' } })]));
  refuses('RULE_STRUCTURAL_INPUT_UNDECLARED', package2([rule2({ applicability: { packagingLevels: ['transport'] } })]), ['packagingLevel']);
  refuses('RULE_STRUCTURAL_INPUT_UNDECLARED', package2([rule2({ applicability: { reusable: true } })]), ['reusable']);
  refuses('RULE_APPLICABILITY_KEY_UNKNOWN', package2([rule2({ applicability: { packagingKinds: ['x'] } })]));
  assert.deepEqual(PACKAGING_LEVELS, ['sales', 'grouped', 'transport', 'ecommerce']);
});

test('structural scope of kinds that are not packaging is refused; a country list needs a subject with a country', () => {
  const declared = ['recycledContentPct', 'packagingLevel', 'reusable'];
  for (const kind of ['operator', 'operator_market', 'operator_market_year', 'plant_year']) {
    refuses('RULE_STRUCTURAL_SCOPE_NOT_APPLICABLE_TO_SUBJECT', package2([rule2({ subjectKind: kind, requiredInputs: declared, applicability: { packagingLevels: ['transport'] } })]));
    refuses('RULE_STRUCTURAL_SCOPE_NOT_APPLICABLE_TO_SUBJECT', package2([rule2({ subjectKind: kind, requiredInputs: declared, applicability: { reusable: true } })]));
  }
  for (const kind of ['operator', 'plant_year']) {
    refuses('RULE_COUNTRIES_NOT_APPLICABLE_TO_SUBJECT', package2([rule2({ subjectKind: kind, applicability: { countries: ['DE'] } })]), [kind]);
  }
  for (const kind of ['packaging', 'packaging_market', 'operator_market', 'operator_market_year']) {
    assert.doesNotThrow(() => validateRulePackage(package2([rule2({ subjectKind: kind, applicability: { countries: ['DE'] } })])), kind);
  }
});

// --- Both sides of the structural scope --------------------------------------------------------------------------------------------

function scoped(applicability) {
  const validated = validateRulePackage(package2([rule2({ requiredInputs: ['recycledContentPct', 'packagingLevel', 'reusable'], applicability })]));
  return validated.rules[0].applicability;
}

test('packagingLevels [transport] and reusable true: covers a reusable transport packaging, and neither a sales packaging nor a single-use transport packaging', () => {
  const applicability = scoped({ packagingLevels: ['transport'], reusable: true });
  const status = (input) => evaluateInputConditions(applicabilityForEvaluation(applicability), input).status;
  assert.equal(status({ packagingLevel: 'transport', reusable: true }), 'MET');
  assert.equal(status({ packagingLevel: 'sales', reusable: true }), 'NOT_MET');
  assert.equal(status({ packagingLevel: 'sales', reusable: false }), 'NOT_MET');
  assert.equal(status({ packagingLevel: 'transport', reusable: false }), 'NOT_MET');
  assert.equal(status({ packagingLevel: 'grouped', reusable: true }), 'NOT_MET');
  assert.equal(status({ packagingLevel: 'ecommerce', reusable: true }), 'NOT_MET');
  // Not recorded is not "does not apply": the rule is evaluated and answers UNKNOWN naming the input.
  assert.equal(status({ reusable: true }), 'UNRESOLVED');
  assert.equal(status({ packagingLevel: 'transport', reusable: null }), 'UNRESOLVED');
  assert.deepEqual(evaluateInputConditions(applicabilityForEvaluation(applicability), { packagingLevel: null, reusable: true }).unresolvedInputs, ['packagingLevel']);
  // A definite miss wins over a missing value: a sales packaging is out of scope even when reusability is not recorded.
  assert.equal(status({ packagingLevel: 'sales' }), 'NOT_MET');
});

test('control: without the structural conditions the same rule would cover every packaging, so the test above tells the readings apart', () => {
  const applicability = scoped({ packagingLevels: ['transport'], reusable: true });
  assert.equal(evaluateInputConditions(applicability, { packagingLevel: 'sales', reusable: false }).status, 'MET');
  assert.equal(evaluateInputConditions(applicabilityForEvaluation(applicability), { packagingLevel: 'sales', reusable: false }).status, 'NOT_MET');
});

test('several levels: the conjunction of exclusions covers exactly the listed levels', () => {
  const applicability = scoped({ packagingLevels: ['grouped', 'transport', 'ecommerce'] });
  const status = (level) => evaluateInputConditions(applicabilityForEvaluation(applicability), { packagingLevel: level }).status;
  assert.equal(status('grouped'), 'MET');
  assert.equal(status('transport'), 'MET');
  assert.equal(status('ecommerce'), 'MET');
  assert.equal(status('sales'), 'NOT_MET');
  assert.equal(status(null), 'UNRESOLVED');
  // All four levels listed excludes nothing.
  assert.equal(evaluateInputConditions(applicabilityForEvaluation(scoped({ packagingLevels: [...PACKAGING_LEVELS] })), { packagingLevel: 'sales' }).status, 'MET');
});

test('the conditions of the structural scope keep the authored conditions and the authored keys', () => {
  const authored = { packagingLevels: ['transport'], inputConditions: [{ id: 'own', input: 'recycledContentPct', operator: 'gte', value: 1 }] };
  const applicability = scoped(authored);
  const evaluated = applicabilityForEvaluation(applicability);
  assert.deepEqual(evaluated.packagingLevels, ['transport']);
  assert.deepEqual(evaluated.inputConditions.map((condition) => condition.id), ['own', 'level-is-transport']);
  assert.equal(applicabilityForEvaluation({ countries: [], packagingTypes: [] }).inputConditions, undefined, 'format 1 blocks are returned unchanged');
  // An authored id may not collide with the reserved id of the derived condition.
  refuses('RULE_CONDITION_DUPLICATE', package2([rule2({ requiredInputs: ['recycledContentPct', 'packagingLevel'], applicability: { packagingLevels: ['transport'], inputConditions: [{ id: 'level-is-transport', input: 'packagingLevel', operator: 'eq', value: 'transport' }] } })]));
});

test('the inputs of the structural scope are in the rule input contract', () => {
  const validated = validateRulePackage(package2([rule2({ requiredInputs: ['recycledContentPct', 'packagingLevel', 'reusable'], applicability: { packagingLevels: ['transport'], reusable: true } })]));
  assert.doesNotThrow(() => assertInputsInContract(validated));
});

// --- Signature ---------------------------------------------------------------------------------------------------------------------

function signed(document, privateKey, publicKey) {
  const validated = validateRulePackage(document);
  const value = sign(null, Buffer.from(canonicalRulePackage(validated), 'utf8'), privateKey).toString('base64');
  return { ...document, signature: { algorithm: 'ed25519', value }, pem: publicKey.export({ type: 'spki', format: 'pem' }) };
}

test('a signed format 2 package verifies; with one rule replaced the signature no longer verifies', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const original = package2([rule2(), rule2({ ruleId: 'TEST-SECOND', subjectKind: 'operator_market' })]);
  const { pem, ...document } = signed(original, privateKey, publicKey);
  assert.deepEqual(verifyRulePackageSignature(document, pem).verified, true);

  const replaced = structuredClone(document);
  replaced.rules[1] = rule2({ ruleId: 'TEST-SECOND', subjectKind: 'operator_market', checks: [{ id: 'c1', input: 'recycledContentPct', operator: 'gte', value: 2, explanationKey: 'assessment.test' }] });
  assert.throws(() => verifyRulePackageSignature(replaced, pem), (error) => error.code === 'RULE_PACKAGE_SIGNATURE_INVALID');

  // The subject kind is part of what is signed: changing it alone breaks the signature.
  const resubjected = structuredClone(document);
  resubjected.rules[1].subjectKind = 'operator';
  assert.throws(() => verifyRulePackageSignature(resubjected, pem), (error) => error.code === 'RULE_PACKAGE_SIGNATURE_INVALID');
});

// --- Selection --------------------------------------------------------------------------------------------------------------------

test('a new version of a rule with another subject kind takes the old one out of force, and the old one is still stored as it was', () => {
  const oldVersion = validateRulePackage(package2([rule2({ subjectKind: 'packaging', version: '1.0.0' })])).rules[0];
  const newVersion = validateRulePackage(package2([rule2({ subjectKind: 'operator_market', version: '2.0.0' })])).rules[0];
  const inForce = selectApplicableRules([oldVersion, newVersion], { at: '2026-12-23' });
  assert.equal(inForce.length, 1);
  assert.equal(inForce[0].version, '2.0.0');
  assert.equal(ruleSubjectKind(inForce[0]), 'operator_market');
  // Control: without the new version the old one stays in force.
  assert.equal(selectApplicableRules([oldVersion], { at: '2026-12-23' })[0].version, '1.0.0');
  // The old version is not altered by selection.
  assert.equal(ruleSubjectKind(oldVersion), 'packaging');
});

// --- The published schema and document agree with the loader ------------------------------------------------------------------------

import { APPLICABILITY_KEYS_FORMAT_2, SUBJECT_KIND_FIELDS } from '../src/index.mjs';

const schema2 = () => JSON.parse(readFileSync(`${repo}docs/regulatory/rule-package-2.schema.json`, 'utf8'));
const formatDocument = () => readFileSync(`${repo}docs/regulatory/RULE_PACKAGE_FORMAT.md`, 'utf8');

test('the schema of format 2 names the same subject kinds, levels and applicability keys as the loader', () => {
  const schema = schema2();
  const rule = schema.$defs.rule;
  assert.equal(schema.properties.schemaVersion.const, RULE_PACKAGE_SCHEMA_VERSION_2);
  assert.deepEqual(rule.properties.subjectKind.enum, SUBJECT_KINDS);
  assert.ok(rule.required.includes('subjectKind'));
  assert.deepEqual(Object.keys(rule.properties.applicability.properties).sort(), [...APPLICABILITY_KEYS_FORMAT_2].sort());
  assert.equal(rule.properties.applicability.additionalProperties, false);
  assert.ok(!('packagingTypes' in rule.properties.applicability.properties));
  assert.deepEqual(rule.properties.applicability.properties.packagingLevels.items.enum, PACKAGING_LEVELS);
});

test('control: the schema comparison can fail, a kind missing from the schema would be found', () => {
  const kinds = schema2().$defs.rule.properties.subjectKind.enum.filter((kind) => kind !== 'plant_year');
  assert.notDeepEqual(kinds, SUBJECT_KINDS);
});

test('the format document lists every subject kind with its fields, and names the refused key', () => {
  const text = formatDocument();
  for (const kind of SUBJECT_KINDS) {
    assert.ok(text.includes(`\`${kind}\``), `${kind} is not in RULE_PACKAGE_FORMAT.md`);
    for (const field of SUBJECT_KIND_FIELDS[kind]) assert.ok(text.includes(field), `${field} (${kind}) is not in RULE_PACKAGE_FORMAT.md`);
  }
  assert.ok(text.includes('packagingTypes') && text.includes('RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING'));
});
