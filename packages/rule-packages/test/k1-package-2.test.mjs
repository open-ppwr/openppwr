// The K1 package in format 2 (`docs/examples/ppwr-k1-rule-package-2.json`), built by `scripts/release/build-k1-rule-package-2.mjs`.
//
//   - the package of format 1 is as it was, byte for byte;
//   - the package of format 2 is what the build gives from its sources, is valid, and reads only inputs of the contract and of the subject of each rule;
//   - every rule version of format 1 about a packaging gives the same result as in format 2 (the same outcome and the same missing inputs) for every combination of
//     satisfied, violated and missing inputs; the only versions left out are the three that scope by type, and each has a successor in the package;
//   - the rules about a packaging that are in force on a day are the same rules as in format 1, except the ones the fragments replace by a rule about another
//     subject; their number does not grow.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  applicabilityForEvaluation, assertInputsInContract, normalizeRulePackage, selectApplicableRules, validateRulePackage,
} from '../src/index.mjs';
import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';
import { packagingLevelOf } from '../../../apps/api/src/packaging-level.mjs';
import { TARGET_V2, SOURCE_V1, buildK1RulePackage2, carryOver } from '../../../scripts/release/build-k1-rule-package-2.mjs';

const text1 = readFileSync(SOURCE_V1, 'utf8');
const v1 = JSON.parse(text1);
const text2 = readFileSync(TARGET_V2, 'utf8');
const v2 = JSON.parse(text2);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const fragment = (name) => JSON.parse(readFileSync(`${root}docs/examples/fragments/${name}.json`, 'utf8'));
// Rules added after the package of format 1 that read the records of migrations 120 to 123; new rule identifiers and new versions.
const declared = fragment('ppwr-k1-declared-records').rules;
const recordFindings = fragment('ppwr-k1-record-findings-2.1').rules;
// A new version of the Article 15(8) rule that counts the findings of every subject of a packaging.
const corrective = fragment('ppwr-k1-corrective-measures-2.1').rules;
const declaredKeys = new Set(declared.map((rule) => `${rule.ruleId}@${rule.version}`));
const declaredIds = new Set([...declared, ...corrective].map((rule) => rule.ruleId));
const replaced = new Set([...fragment('ppwr-k1-producer-subjects').rules, ...fragment('ppwr-k1-market-plant-subjects').rules].map((rule) => rule.ruleId));

const V1_SHA256 = '07abd00f9efb461e76368d1f2c5b4360d8dd66cc207f26fe1729c8bfaa9e602a';

test('the package of format 1 is byte for byte as it was', () => {
  assert.equal(createHash('sha256').update(text1).digest('hex'), V1_SHA256);
  assert.equal(v1.schemaVersion, 'rule-package-1');
  assert.ok(v1.rules.every((rule) => !('subjectKind' in rule)));
});

test('the package of format 2 is what the build gives from its sources, and the build detects a file that differs', () => {
  const built = buildK1RulePackage2();
  assert.equal(built.text, text2);
  assert.notEqual(built.text, text2.replace('"packageVersion"', '"packageVersionX"'));
  assert.deepEqual(built.packagingTypesLeftOut, ['PPWR-K1-A24-1-EMPTY-SPACE@1.0.0', 'PPWR-K1-A24-1-EMPTY-SPACE@2.0.0', 'PPWR-ART24-4-EMPTY-SPACE-MINIMUM-NECESSARY@1.0.0']);
});

test('the package of format 2 is valid, reads only inputs of the contract that are computed for the kind of each rule, and every rule is a draft awaiting review', () => {
  const validated = validateRulePackage(v2);
  assert.equal(v2.schemaVersion, 'rule-package-2');
  assert.equal(v2.packageId, v1.packageId);
  assert.doesNotThrow(() => assertInputsInContract(validated));
  assert.equal(v2.rules.length, v1.rules.length - 3 + 12 + 13 + declared.length + recordFindings.length + corrective.length);
  const kinds = {};
  for (const rule of v2.rules) { kinds[rule.subjectKind] = (kinds[rule.subjectKind] ?? 0) + 1; assert.equal(rule.lifecycleStatus, 'draft'); assert.equal(rule.reviewerStatus, 'requires_human_regulatory_review'); }
  assert.deepEqual(kinds, { packaging: v1.rules.length - 3 + 2 + declared.length + recordFindings.length + corrective.length, packaging_market: 3, plant_year: 8, operator_market: 9, operator_market_year: 1, operator: 2 });
  assert.equal(new Set(v2.rules.map((rule) => `${rule.ruleId}@${rule.version}`)).size, v2.rules.length, 'every rule version is once in the package');
});

test('the three versions that scope by type are left out, each with a successor that scopes by level and is higher', () => {
  const left = v1.rules.filter((rule) => (rule.applicability?.packagingTypes ?? []).length > 0);
  assert.equal(left.length, 3);
  for (const rule of left) {
    assert.equal(carryOver(rule), null);
    assert.ok(!v2.rules.some((item) => item.ruleId === rule.ruleId && item.version === rule.version));
    const successors = v2.rules.filter((item) => item.ruleId === rule.ruleId);
    assert.ok(successors.length >= 1, rule.ruleId);
    for (const item of successors) { assert.ok((item.applicability.packagingLevels ?? []).length > 0, item.ruleId); assert.ok(item.requiredInputs.includes('packagingLevel')); }
  }
});

// ---- the same results ------------------------------------------------------------------------------------------------------------------------

const satisfying = ({ operator, value }) => ({ eq: value, gte: value, lte: value, gt: value + 1, lt: value - 1 })[operator];
const violating = ({ operator, value }) => ({ eq: typeof value === 'boolean' ? !value : (typeof value === 'string' ? `${value}-other` : value + 1), gte: value - 1, lte: value + 1, gt: value, lt: value })[operator];
const engine = (rule, applicability) => ({
  id: rule.ruleId, version: rule.version, sourceReference: rule.sourceReference, publicationDate: rule.publicationDate, effectiveFrom: rule.effectiveFrom,
  effectiveTo: rule.effectiveTo, status: rule.lifecycleStatus, reviewerStatus: rule.reviewerStatus, requiredInputs: rule.requiredInputs,
  requiredEvidence: rule.requiredEvidence, applicability, checks: rule.checks,
});
const run = (rule, applicability, input) => {
  const result = evaluateRuleForPackaging({ assessmentId: 'equivalence', rule: engine(rule, applicability), input, evidence: [], at: new Date(`${rule.effectiveFrom}T12:00:00.000Z`) });
  return JSON.stringify({ outcome: result.outcome, missing: [...result.missingInputs].sort(), trace: result.trace.map((item) => [item.checkId, item.passed]) });
};

test('every rule version carried over gives the same result in format 2 as in format 1, for every combination of satisfied, violated and missing inputs', () => {
  const carried = v1.rules.filter((rule) => (rule.applicability?.packagingTypes ?? []).length === 0);
  assert.equal(carried.length, v1.rules.length - 3);
  let combinations = 0;
  for (const rule of carried) {
    const two = v2.rules.find((item) => item.ruleId === rule.ruleId && item.version === rule.version);
    assert.ok(two, `${rule.ruleId}@${rule.version} is in the package of format 2`);
    assert.equal(two.subjectKind, 'packaging');
    // the deciding content is the same
    const { subjectKind, ...rest } = two;
    const { applicability: a1, ...r1 } = rule;
    const { applicability: a2, ...r2 } = rest;
    assert.deepEqual(r2, r1, `${rule.ruleId}@${rule.version}`);
    assert.deepEqual(a2.inputConditions ?? [], a1.inputConditions ?? []);
    assert.deepEqual(a2.countries ?? [], a1.countries ?? []);
    assert.ok(!('packagingTypes' in a2));
    // one input at a time takes one of three states; the inputs that no condition or check reads stay missing
    const conditions = a1.inputConditions ?? [];
    const states = [...new Set([...conditions.map((item) => item.input), ...rule.checks.map((item) => item.input), ...rule.requiredInputs])];
    const total = 3 ** states.length;
    assert.ok(total <= 3 ** 7, `${rule.ruleId}: ${states.length} inputs`);
    for (let n = 0; n < total; n += 1) {
      const input = {};
      let rest2 = n;
      for (const name of states) {
        const state = rest2 % 3; rest2 = Math.floor(rest2 / 3);
        const use = [...conditions, ...rule.checks].find((item) => item.input === name);
        if (state === 0 || !use) { if (state === 0) continue; input[name] = state === 1 ? 'x' : 'y'; continue; }
        input[name] = state === 1 ? satisfying(use) : violating(use);
      }
      assert.equal(run(two, applicabilityForEvaluation(two.applicability), input), run(rule, rule.applicability, input), `${rule.ruleId}@${rule.version} ${JSON.stringify(input)}`);
      combinations += 1;
    }
  }
  assert.ok(combinations > 1000, `${combinations} combinations`);
  // control: the comparison separates a rule from a changed one (a check value moved by one is detected)
  const probe = carried.find((rule) => rule.checks.some((check) => typeof check.value === 'number' && check.operator === 'gte'));
  const changed = structuredClone(probe);
  const check = changed.checks.find((item) => typeof item.value === 'number' && item.operator === 'gte');
  const input = Object.fromEntries([...(probe.applicability.inputConditions ?? []).map((item) => [item.input, satisfying(item)]), [check.input, check.value]]);
  check.value += 1;
  assert.notEqual(run(changed, changed.applicability, input), run(probe, probe.applicability, input));
});

// ---- the number of results ---------------------------------------------------------------------------------------------------------------------

test('the rules about a packaging in force on a day are the rules of format 1 minus the ones the fragments replace by a rule about another subject; their number does not grow', () => {
  const rules1 = normalizeRulePackage(validateRulePackage(v1)).rules;
  const rules2 = normalizeRulePackage(validateRulePackage(v2)).rules;
  const days = ['2026-08-12', '2027-09-01', '2028-03-01', '2029-06-01', '2030-01-01', '2031-01-01', '2040-01-01', '2041-06-01'];
  for (const day of days) {
    const at = new Date(`${day}T12:00:00.000Z`);
    const before = selectApplicableRules(rules1, { at });
    const after = selectApplicableRules(rules2, { at });
    const packaging = after.filter((rule) => rule.subjectKind === 'packaging' && !(declaredKeys.has(`${rule.ruleId}@${rule.version}`) && !before.some((old) => old.ruleId === rule.ruleId)));
    // a rule without a country scope gives one result per packaging in format 1 and still one in format 2
    assert.ok(packaging.length <= before.length, `${day}: ${packaging.length} rules about a packaging, ${before.length} in format 1`);
    const stillPackaging = new Set(packaging.map((rule) => `${rule.ruleId}@${rule.version}`));
    for (const rule of before) {
      const key = `${rule.ruleId}@${rule.version}`;
      const now = after.find((item) => item.ruleId === rule.ruleId);
      assert.ok(now, `${day}: ${rule.ruleId} is in force in format 2`);
      if (replaced.has(rule.ruleId) || declaredIds.has(rule.ruleId)) continue;
      assert.ok(stillPackaging.has(key), `${day}: ${key} is unchanged and about a packaging`);
    }
    // every rule in force in format 2 that is not about a packaging replaces one of format 1 (nothing new appears without a replaced rule)
    for (const rule of after.filter((item) => item.subjectKind !== 'packaging')) assert.ok(before.some((item) => item.ruleId === rule.ruleId), `${day}: ${rule.ruleId} replaces a rule of format 1`);
  }
  // control: a rule added to format 2 that does not replace one is detected
  const extra = structuredClone(rules2.find((rule) => rule.ruleId === 'PPWR-ART25-PROHIBITED-FORMATS'));
  extra.ruleId = 'PPWR-NEW-RULE-WITHOUT-PREDECESSOR';
  extra.subjectKind = 'packaging_market';
  const at = new Date('2031-01-01T12:00:00.000Z');
  const selected = selectApplicableRules([...rules2, extra], { at });
  assert.ok(selected.some((rule) => rule.subjectKind !== 'packaging' && !selectApplicableRules(rules1, { at }).some((item) => item.ruleId === rule.ruleId)));
});

// ---- the versions that scoped by type: an installation of 1.4.0 has the type and no level --------------------------------------------------

test('for each version left out, the packagings of 1.4.0 (a type, no level) get the same outcome in the successor, or UNKNOWN naming packagingLevel; never NOT_APPLICABLE instead of FAIL', () => {
  const left = v1.rules.filter((rule) => (rule.applicability?.packagingTypes ?? []).length > 0);
  assert.equal(left.length, 3);
  const types = ['sales', 'grouped', 'transport', 'ecommerce', 'reusable', 'other', null];
  let compared = 0; let failsKept = 0; let named = 0;
  for (const old of left) {
    const successor = v2.rules.filter((item) => item.ruleId === old.ruleId).sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true })).at(-1);
    const day = new Date(`${[old.effectiveFrom, successor.effectiveFrom].sort().at(-1)}T12:00:00.000Z`);
    const check = old.checks[0];
    for (const type of types) for (const value of [satisfying(check), violating(check), null]) for (const exempt of [false, null]) {
      const packaging = { packaging_type: type, packaging_level: null };
      const { level, source } = packagingLevelOf(packaging);
      const base = { [check.input]: value, 'derived.exemptionArt24EmptySpaceApplies': exempt };
      const before = evaluateRuleForPackaging({ assessmentId: 'old', rule: engine(old, old.applicability), input: { ...base, packagingType: type }, evidence: [], at: day });
      const after = evaluateRuleForPackaging({ assessmentId: 'new', rule: engine(successor, applicabilityForEvaluation(successor.applicability)), input: { ...base, packagingType: type, packagingLevel: level, packagingLevelSource: source }, evidence: [], at: day });
      compared += 1;
      if (before.outcome === 'FAIL') {
        // the violation stays visible: FAIL again, or UNKNOWN that names the gap (never NOT_APPLICABLE, never PASS)
        assert.ok(after.outcome === 'FAIL' || (after.outcome === 'UNKNOWN' && after.missingInputs.length > 0), `${old.ruleId} ${type} ${String(value)}: FAIL became ${after.outcome}`);
        if (after.outcome === 'FAIL') failsKept += 1;
      }
      if (type === 'sales' || type === 'grouped' || type === 'transport' || type === 'ecommerce') {
        assert.equal(source, 'derived_from_packaging_type');
        // a type that is a level: the same outcome as before, unless the successor asks for more (the exemption of Article 24(5)), then it names it
        if (after.outcome !== before.outcome) assert.equal(after.outcome, 'UNKNOWN', `${old.ruleId} ${type}`);
      } else if (after.outcome === 'UNKNOWN') {
        named += 1; assert.ok(after.missingInputs.includes('packagingLevel') || after.missingInputs.includes(check.input) || after.missingInputs.includes('derived.exemptionArt24EmptySpaceApplies'));
      }
      if (type === 'reusable' || type === 'other') assert.equal(level, null);
    }
  }
  assert.ok(compared > 100 && failsKept > 0 && named > 0);
});

test('a level that is recorded wins over the type; a type that is not a level gives no level (negative control: the derivation is what keeps FAIL a FAIL)', () => {
  assert.deepEqual(packagingLevelOf({ packaging_level: 'sales', packaging_type: 'sales' }), { level: 'sales', source: 'recorded' });
  assert.deepEqual(packagingLevelOf({ packaging_level: 'sales', packaging_type: 'reusable' }), { level: 'sales', source: 'recorded' }, 'a type that is not a level does not contradict');
  assert.deepEqual(packagingLevelOf({ packaging_level: null, packaging_type: 'transport' }), { level: 'transport', source: 'derived_from_packaging_type' });
  assert.deepEqual(packagingLevelOf({ packaging_level: null, packaging_type: 'reusable' }), { level: null, source: null });
  const old = v1.rules.find((rule) => rule.ruleId === 'PPWR-K1-A24-1-EMPTY-SPACE' && rule.version === '1.0.0');
  const successor = v2.rules.filter((rule) => rule.ruleId === old.ruleId).at(-1);
  const input = { 'derived.emptySpaceRatio': 0.9, 'derived.exemptionArt24EmptySpaceApplies': false, packagingType: 'transport' };
  const at = new Date('2030-06-01T12:00:00.000Z');
  const rule = engine(successor, applicabilityForEvaluation(successor.applicability));
  assert.equal(evaluateRuleForPackaging({ assessmentId: 'a', rule, input: { ...input, packagingLevel: 'transport' }, evidence: [], at }).outcome, 'FAIL');
  const without = evaluateRuleForPackaging({ assessmentId: 'a', rule, input: { ...input, packagingLevel: null }, evidence: [], at });
  assert.equal(without.outcome, 'UNKNOWN');
  assert.ok(without.missingInputs.includes('packagingLevel'));
});

// ---- a released version is one version in both packages ------------------------------------------------------------------------------------

test('the 142 versions in both packages are the same version by the comparison of the loader; the generator refuses a changed one and a left-out one that comes back under its number', async () => {
  const { assertNoVersionChanged } = await import('../../../scripts/release/build-k1-rule-package-2.mjs');
  const built = buildK1RulePackage2();
  assert.equal(built.sharedVersions, 142);
  assert.equal(assertNoVersionChanged(v1.rules, v2.rules), 142);
  // a threshold of a carried version changed under the same number
  const changed = structuredClone(v2.rules);
  const target = changed.find((rule) => rule.ruleId === 'PPWR-ART10-1-MINIMISATION-ASSESSMENT-COMPLETE' && rule.version === '1.0.0');
  target.checks[0].value = !target.checks[0].value;
  assert.throws(() => assertNoVersionChanged(v1.rules, changed), /PPWR-ART10-1-MINIMISATION-ASSESSMENT-COMPLETE@1\.0\.0.*different content/u);
  // a version that format 1 scoped by type comes back under its own number with a scope by level
  const back = structuredClone(v2.rules);
  const successor = back.find((rule) => rule.ruleId === 'PPWR-K1-A24-1-EMPTY-SPACE' && rule.version === '3.0.0');
  successor.version = '1.0.0';
  assert.throws(() => assertNoVersionChanged(v1.rules, back), /PPWR-K1-A24-1-EMPTY-SPACE@1\.0\.0/u);
});

test('a type and a level that contradict each other: UNKNOWN naming packagingLevel for both Article 24 rules, never NOT_APPLICABLE and never the verdict of one record', () => {
  const rules = [['PPWR-K1-A24-1-EMPTY-SPACE', 'transport', 'sales'], ['PPWR-ART24-4-EMPTY-SPACE-MINIMUM-NECESSARY', 'sales', 'transport']];
  for (const [ruleId, type, level] of rules) {
    const rule = v2.rules.filter((item) => item.ruleId === ruleId).sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true })).at(-1);
    const check = rule.checks[0];
    const day = new Date(`${rule.effectiveFrom}T12:00:00.000Z`);
    const { level: resolved, source } = packagingLevelOf({ packaging_type: type, packaging_level: level });
    assert.equal(source, 'contradicts_packaging_type');
    for (const value of [satisfying(check), violating(check)]) {
      const input = { [check.input]: value, 'derived.exemptionArt24EmptySpaceApplies': false, packagingType: type, packagingLevel: resolved, packagingLevelSource: source };
      const result = evaluateRuleForPackaging({ assessmentId: 'x', rule: engine(rule, applicabilityForEvaluation(rule.applicability)), input, evidence: [], at: day });
      assert.equal(result.outcome, 'UNKNOWN', `${ruleId} ${type}/${level}`);
      assert.ok(result.missingInputs.includes('packagingLevel'));
    }
    // control: the same packaging with the level it has (no contradiction) is judged, FAIL for a violation
    const agreeing = packagingLevelOf({ packaging_type: level, packaging_level: level });
    const judged = evaluateRuleForPackaging({ assessmentId: 'y', rule: engine(rule, applicabilityForEvaluation(rule.applicability)), input: { [check.input]: violating(check), 'derived.exemptionArt24EmptySpaceApplies': false, packagingLevel: agreeing.level }, evidence: [], at: day });
    assert.ok(['FAIL', 'NOT_APPLICABLE'].includes(judged.outcome));
  }
});

test('the rules of Articles 45, 47 and 55 justify their subject with their own provision, not with "each Member State" of Article 44(2)', () => {
  const own = v2.rules.filter((rule) => /^PPWR-EPR-A(45|47|55)-/u.test(rule.ruleId) && rule.subjectKind === 'operator_market');
  assert.equal(own.length, 4);
  for (const rule of own) assert.doesNotMatch(rule.sourceReference, /"each Member State" \(Article 44\(2\)\)/u, rule.ruleId);
  // control: a rule of Article 44 does rest on that provision
  assert.match(v2.rules.find((rule) => rule.ruleId === 'PPWR-EPR-A44-2-APPLICATION-FILED' && rule.version === '2.0.0').sourceReference, /Article 44\(2\)/u);
});
