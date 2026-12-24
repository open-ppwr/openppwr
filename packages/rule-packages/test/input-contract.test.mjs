// The rule input contract: the closed list of inputs a rule may read.
//
// Four properties, each with a control that can fail:
//   1. the contract file is well formed and the copy shipped with the code equals the published document;
//   2. a package reading an input outside the contract is refused, and the refusal names the input;
//   3. both directions hold: every input the shipped example package reads is in the contract, and every
//      input in the contract is computed by the code (a name nothing computes is a promise nobody keeps);
//   4. the shipped example package passes.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { assertInputsInContract, inputsOutsideContract, inputsOutsideSubject, inputsReadByRule, ruleInputContract, validateRulePackage } from '../src/index.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path) => readFileSync(join(repo, path), 'utf8');
const k1 = () => JSON.parse(read('docs/examples/ppwr-k1-rule-package.json'));

test('the published contract and the copy shipped with the code are the same bytes', () => {
  assert.equal(read('docs/regulatory/rule-input-contract.json'), read('packages/rule-packages/src/rule-input-contract.json'));
});

test('every contract entry has a name, a type, a definition and an introduced-in release; names are unique', () => {
  const contract = ruleInputContract();
  assert.match(contract.contractVersion, /^\d+\.\d+\.\d+$/u);
  const seen = new Set();
  for (const input of contract.inputs) {
    assert.equal(typeof input.name, 'string');
    assert.ok(['boolean', 'integer', 'number', 'string', 'array'].includes(input.type), `${input.name}: type ${input.type}`);
    assert.ok(input.unit === null || (typeof input.unit === 'string' && input.unit.length > 0), `${input.name}: unit`);
    assert.ok(input.definition.length >= 20, `${input.name}: definition`);
    assert.ok(typeof input.nullWhen === 'string' && input.nullWhen.length > 0, `${input.name}: nullWhen`);
    assert.match(input.introducedIn, /^\d+\.\d+\.\d+$/u, `${input.name}: introducedIn`);
    assert.ok(!seen.has(input.name), `${input.name} appears twice`);
    seen.add(input.name);
  }
});

test('the markdown document lists exactly the inputs of the json document', () => {
  const md = read('docs/regulatory/RULE_INPUT_CONTRACT.md');
  const inMarkdown = [...md.matchAll(/^\| `([^`]+)` \|/gmu)].map((match) => match[1]).sort();
  assert.deepEqual(inMarkdown, ruleInputContract().inputs.map((input) => input.name).sort());
});

test('the shipped example package passes, and every input it reads is in the contract', () => {
  const validated = validateRulePackage(k1());
  assert.doesNotThrow(() => assertInputsInContract(validated));
  assert.deepEqual(inputsOutsideContract(validated), []);
});

test('a package that reads derived.doesNotExist is refused with that name, in a check, in a condition and in the declared list', () => {
  for (const place of ['check', 'condition', 'declared']) {
    const pkg = k1();
    const rule = pkg.rules[0];
    if (place === 'check') { rule.checks[0].input = 'derived.doesNotExist'; rule.requiredInputs.push('derived.doesNotExist'); }
    if (place === 'condition') { rule.applicability.inputConditions = [{ id: 'c1', input: 'derived.doesNotExist', operator: 'eq', value: true }]; rule.requiredInputs.push('derived.doesNotExist'); }
    if (place === 'declared') rule.requiredInputs.push('derived.doesNotExist');
    const validated = validateRulePackage(pkg);
    assert.throws(() => assertInputsInContract(validated), (error) => {
      assert.equal(error.code, 'RULE_INPUT_NOT_IN_CONTRACT');
      assert.ok(error.message.includes('derived.doesNotExist'), error.message);
      assert.deepEqual(error.inputs, ['derived.doesNotExist']);
      return true;
    }, place);
  }
});

test('control: the check can fail, a one-letter change to a real input name is refused', () => {
  const pkg = k1();
  const real = pkg.rules[0].checks[0].input;
  assert.ok(ruleInputContract().inputs.some((input) => input.name === real));
  pkg.rules[0].checks[0].input = `${real}X`;
  pkg.rules[0].requiredInputs.push(`${real}X`);
  assert.ok(inputsOutsideContract(validateRulePackage(pkg)).some((entry) => entry.input === `${real}X`));
});

test('every input in the contract is computed by the code (the other direction)', () => {
  const sources = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(repo, dir), { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'test' || entry.name === 'dist') continue;
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.mjs') && !/input-labels|rule-explanations/u.test(entry.name)) sources.push(read(path));
    }
  };
  walk('apps/api/src');
  walk('packages');
  const code = sources.join('\n');
  // Inputs the code assembles from a prefix and a suffix cannot be found as one literal; each is named
  // here with the place that builds it. An entry that is not needed is itself a failure, so this list cannot rot.
  const assembled = {
    'derived.reuseTargetPara2RowCount': 'packages/packaging-master/src/reuse-targets.mjs',
    'derived.reuseTargetPara2NotMetCount': 'packages/packaging-master/src/reuse-targets.mjs',
    'derived.reuseTargetPara3RowCount': 'packages/packaging-master/src/reuse-targets.mjs',
    'derived.reuseTargetPara3NotMetCount': 'packages/packaging-master/src/reuse-targets.mjs',
  };
  const attributes = new Set(['packagingId', 'packagingType', 'country', 'markets', 'recycledContentPct', 'packagingLevel', 'reusable', 'massGrams', 'volumeCm3', 'recycledContentBasis', 'contactSensitivity']);
  const notFound = [];
  for (const { name } of ruleInputContract().inputs) {
    if (attributes.has(name)) { assert.ok(code.includes(name), `${name} is not mentioned in the code`); continue; }
    const literal = code.includes(`'${name}'`) || code.includes(`"${name}"`) || code.includes(`\`${name}\``);
    if (name in assembled) {
      assert.equal(literal, false, `${name} is now a literal; remove it from the assembled list`);
      const place = read(assembled[name]);
      assert.ok(place.includes('derived.reuseTarget${name}RowCount') && place.includes('derived.reuseTarget${name}NotMetCount'), `${name}: builder not found in ${assembled[name]}`);
      continue;
    }
    if (!literal) notFound.push(name);
  }
  assert.deepEqual(notFound, [], `inputs in the contract that no code computes: ${notFound.join(', ')}`);
});

test('control: the reverse check can fail, a name nothing computes is not found in the code', () => {
  const code = readFileSync(join(repo, 'apps/api/src/assessment-service.mjs'), 'utf8');
  assert.equal(code.includes("'derived.doesNotExist'"), false);
});

test('inputsReadByRule reads declared inputs, checks and conditions', () => {
  const names = inputsReadByRule({ requiredInputs: ['a'], checks: [{ input: 'b' }], applicability: { inputConditions: [{ input: 'c' }] } });
  assert.deepEqual([...names].sort(), ['a', 'b', 'c']);
});

// ---- inputs of subjects other than a packaging ------------------------------------------------------------------------------------------

function producerRule(overrides = {}) {
  return {
    ruleId: 'TEST-PRODUCER-RULE', version: '1.0.0', subjectKind: 'operator_market', sourceReference: 'Test rule; no regulatory content.',
    legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 44' }, publicationDate: '2025-01-22', effectiveFrom: '2026-08-12',
    lifecycleStatus: 'draft', reviewerStatus: 'requires_human_regulatory_review',
    requiredInputs: ['subject.eprRegistrationNumberMissingCount'], requiredEvidence: [], applicability: { countries: [] },
    checks: [{ id: 'c1', input: 'subject.eprRegistrationNumberMissingCount', operator: 'eq', value: 0, explanationKey: 'assessment.test' }],
    ...overrides,
  };
}
const package2 = (rules) => ({
  schemaVersion: 'rule-package-2', packageId: 'test-subject-inputs', packageVersion: '1', issuer: 'test', issuedAt: '2026-12-23T00:00:00.000Z', jurisdiction: 'EU', rules,
});

test('every subject input of the contract names the kinds it is computed for, and no other kind reads it', () => {
  const subjectInputs = ruleInputContract().inputs.filter((input) => input.name.startsWith('subject.'));
  assert.ok(subjectInputs.length > 0);
  for (const input of subjectInputs) {
    assert.ok(Array.isArray(input.subjectKinds) && input.subjectKinds.length > 0, `${input.name}: subjectKinds`);
    for (const kind of input.subjectKinds) assert.ok(['operator', 'operator_market', 'operator_market_year', 'plant_year', 'packaging_market'].includes(kind), `${input.name}: ${kind}`);
  }
  for (const input of ruleInputContract().inputs.filter((item) => !item.name.startsWith('subject.'))) assert.equal(input.subjectKinds, undefined, `${input.name} is a packaging input`);
});

test('a rule about a producer in a Member State may read a producer input; the same rule about a packaging, or about another kind, is refused with the name', () => {
  const ok = validateRulePackage(package2([producerRule()]));
  assert.doesNotThrow(() => assertInputsInContract(ok));
  assert.deepEqual(inputsOutsideSubject(ok), []);
  for (const subjectKind of ['packaging', 'operator', 'operator_market_year']) {
    const wrong = validateRulePackage(package2([producerRule({ subjectKind })]));
    assert.throws(() => assertInputsInContract(wrong), (error) => {
      assert.equal(error.code, 'RULE_INPUT_NOT_FOR_SUBJECT');
      assert.ok(error.message.includes('subject.eprRegistrationNumberMissingCount'), error.message);
      assert.ok(error.message.includes(subjectKind), error.message);
      return true;
    }, subjectKind);
  }
});

test('a rule about a producer that reads a packaging input is refused, and a packaging rule of format 1 reading packaging inputs is not touched', () => {
  const rule = producerRule({ requiredInputs: ['reusable'], checks: [{ id: 'c1', input: 'reusable', operator: 'eq', value: true, explanationKey: 'assessment.test' }] });
  const wrong = validateRulePackage(package2([rule]));
  assert.throws(() => assertInputsInContract(wrong), (error) => error.code === 'RULE_INPUT_NOT_FOR_SUBJECT' && error.message.includes('reusable'));
  assert.doesNotThrow(() => assertInputsInContract(validateRulePackage(k1())), 'the format 1 package of 1.4.0 reads packaging inputs for packaging rules');
});
