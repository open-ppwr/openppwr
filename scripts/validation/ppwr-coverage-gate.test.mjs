// SPDX-License-Identifier: Apache-2.0
//
// A coverage gate that cannot fail proves nothing, so most of this file tries to make it fail.
//
// Three kinds of test, deliberately kept apart:
//
//   * Negative controls on a small constructed input. Each one breaks exactly one thing in an input that is
//     known to pass and names the finding it must produce. The positive control is the same input, unbroken,
//     which produces no finding at all, so a finding cannot come from an unrelated defect in the fixture.
//   * The same negatives on the real register, the real schema, the real rule packages and the real source
//     tree: remove a column from the schema, unmount a route, drop a register from the interface, empty a
//     test file, and a COVERED entry that names it must fail.
//   * The real register against the real tree, which must pass, the reader document, which must equal what
//     the generator produces from the register, and the command line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ACT_SUPPLIES,
  ADDRESSEES,
  DEFAULT_PATHS,
  FACETS,
  NON_OBLIGATION_KINDS,
  OUTSIDE_REASONS,
  REGISTRY_SCHEMA_VERSION,
  STATUSES,
  buildRouteIndex,
  buildSchema,
  buildSourceIndex,
  buildTestIndex,
  buildUiIndex,
  coverageOf,
  defaultRulePackagePaths,
  deriveStatus,
  evaluateCoverage,
  indexRulePackage,
  loadInputs,
  paragraphNumbersOf,
  readMigrationFiles,
  statementEffects,
  stripSql,
  summaryLine,
} from './ppwr-coverage-gate.mjs';
import { DOCUMENT_PATH, renderCoverageDocument } from './ppwr-coverage-doc.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const GATE = join(ROOT, 'scripts', 'validation', 'ppwr-coverage-gate.mjs');
const DOC = join(ROOT, 'scripts', 'validation', 'ppwr-coverage-doc.mjs');
const clone = (value) => structuredClone(value);
const codes = (result) => result.findings.map((finding) => finding.code);
const LONG = 'A sentence that is long enough to say why this holds in the fixture.';

function schemaFrom(files) {
  return buildSchema(Object.entries(files).map(([name, sql]) => ({ name, sql })));
}

// ---------------------------------------------------------------------------------------------------
// The constructed input. Articles 60 to 66 are used as neutral numbers; nothing here describes the Regulation.

const TEST_FILE = 'apps/api/test/widgets.test.mjs';
const rule = (ruleId, article, paragraph, extra = {}) => ({
  ruleId, version: '1.0.0', lifecycleStatus: 'draft', reviewerStatus: 'pending',
  legalBasis: { article: `Article ${article}`, ...(paragraph === null ? {} : { paragraph }) },
  requiredEvidence: [], requiredInputs: ['derived.widgetOk'], checks: [{ input: 'derived.widgetOk', operator: 'eq', value: true }], ...extra,
});
const provision = (article, paragraphs) => ({ article, paragraphs, citation: `Article ${paragraphs.length ? paragraphs.map((p) => `${article}(${p})`).join(' and ') : article}` });
const required = (parts = {}) => ({ schema: [], apiRoutes: [], uiRegisters: [], ruleIds: [], computedInputs: [], evidenceTypes: [], tests: [], ...parts });
const full = (ruleId, parts = {}) => required({
  schema: [{ table: 'widgets', columns: ['name'] }], apiRoutes: ['/v2/widgets'], uiRegisters: ['widgets'],
  ruleIds: ruleId ? [ruleId] : [], tests: [{ file: TEST_FILE, mentions: [ruleId ?? 'widgets'] }], ...parts,
});
const duty = (id, article, paragraphs, status, extra = {}) => ({
  id, formerId: null, provision: provision(article, paragraphs), summary: 'A duty of the fixture.', addressees: ['manufacturer'],
  applicableFrom: '2026-08-12', applicabilityNote: 'From the general date.', exceptions: [], actDependency: [], status,
  rationale: LONG, productDoes: 'Records widgets.', gaps: [], limits: [], noRuleReason: null, required: required(), ...extra,
});
const act = (id, adopted = false) => ({ id, name: 'A test act', provision: 'Article 60', kind: 'implementing_act', dueDate: '2027-01-01', adopted });

function passing() {
  const registry = {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    measuredOn: '2026-12-22',
    measuredAtCommit: 'abc1234',
    actStatusAsOf: '2026-12-22',
    expectedCounts: { obligations: 8, nonObligations: 1, retiredIds: 1 },
    commissionActs: [act('ACT-METHOD'), act('ACT-CRITERION'), act('ACT-PART'), act('ACT-ADOPTED', true), act('ACT-GUIDE')],
    rulePlacement: [{ ruleId: 'RULE-PLACED', article: 65, paragraphs: ['1'], reason: LONG }],
    rulesOutsideRegister: [{ ruleId: 'RULE-OUTSIDE', reason: LONG }],
    retiredIds: [{ id: 'PPWR-OBL-01', replacedBy: ['PPWR-A60-1'] }],
    obligations: [
      duty('PPWR-A60-1', 60, ['1'], 'COVERED', { formerId: 'PPWR-OBL-01', actDependency: [{ id: 'ACT-GUIDE', supplies: 'nothing' }, { id: 'ACT-ADOPTED', supplies: 'criterion' }], required: full('RULE-A', { evidenceTypes: ['WIDGET_DECLARATION'], computedInputs: ['computeWidget'] }) }),
      duty('PPWR-A60-2', 60, ['2'], 'COVERED', { noRuleReason: LONG, required: full(null) }),
      duty('PPWR-A61-1', 61, ['1'], 'AWAITING_ACT', { actDependency: [{ id: 'ACT-METHOD', supplies: 'method' }], thresholdInText: 'Article 61(1): "the ratio is 50 %".', required: required({ schema: [{ table: 'widgets', columns: ['weight'] }], ruleIds: ['RULE-METHOD'] }) }),
      duty('PPWR-A62-1', 62, ['1'], 'AWAITING_ACT', { actDependency: [{ id: 'ACT-CRITERION', supplies: 'criterion' }], required: required({ ruleIds: ['RULE-FACT'] }) }),
      duty('PPWR-A63-1', 63, ['1'], 'OUTSIDE_SOFTWARE', { outsideReason: 'physical' }),
      duty('PPWR-A64-1', 64, ['1'], 'PARTIAL', { gaps: ['The rule is missing.'], required: required({ schema: [{ table: 'widgets', columns: ['name'] }] }) }),
      duty('PPWR-A64-2', 64, ['2'], 'NOT_COVERED', { gaps: ['Nothing exists for this duty.'] }),
      duty('PPWR-A65-1', 65, ['1'], 'COVERED', { actDependency: [{ id: 'ACT-PART', supplies: 'part' }], required: full('RULE-PLACED') }),
    ],
    nonObligations: [
      { id: 'PPWR-N-A66-1', formerId: null, kind: 'permission', provision: provision(66, ['1']), summary: 'A permission of the fixture.', productDoes: 'Records widgets.', whyNotCounted: LONG, required: required({ schema: [{ table: 'widgets', columns: ['name'] }], ruleIds: ['RULE-PERMISSION'] }) },
    ],
  };
  const rulePackage = { rules: [
    rule('RULE-A', 60, '1', { requiredEvidence: ['WIDGET_DECLARATION'] }),
    rule('RULE-METHOD', 61, '1', { requiredInputs: ['derived.widgetRatio'], checks: [{ input: 'derived.widgetRatio', operator: 'lte', value: 0.5 }] }),
    rule('RULE-FACT', 62, '1'),
    rule('RULE-PLACED', 65, null),
    rule('RULE-PERMISSION', 66, '1'),
    rule('RULE-OUTSIDE', 60, null),
  ] };
  const read = (file) => (file === TEST_FILE ? 'RULE-A RULE-PLACED widgets' : null);
  return {
    registry,
    rulePackage,
    schema: schemaFrom({ '001.sql': 'CREATE TABLE widgets (id int, name text, weight int);' }),
    sources: buildSourceIndex([{ path: 'a.mjs', text: 'const widgetOk = 1; const widgetRatio = 2; export function computeWidget() {}' }]),
    routes: buildRouteIndex([{ path: 'app.mjs', text: "app.get('/v2/widgets', handler);" }]),
    ui: buildUiIndex([{ path: 'registers.js', text: "export const REGISTERS = [{ id: 'widgets' }];" }]),
    tests: buildTestIndex(read),
  };
}
const entry = (inputs, id) => [...inputs.registry.obligations, ...inputs.registry.nonObligations].find((item) => item.id === id);
function broken(mutate) {
  const inputs = passing();
  mutate(inputs);
  return evaluateCoverage(inputs);
}

describe('the constructed input that passes', () => {
  test('produces no finding, so every finding below comes from the one thing that test breaks', () => {
    const result = evaluateCoverage(passing());
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.measured, { COVERED: 3, PARTIAL: 1, NOT_COVERED: 1, AWAITING_ACT: 2, OUTSIDE_SOFTWARE: 1 });
    assert.deepEqual(result.counts, result.measured);
  });

  test('coverage has two denominators: checkable today, and together with the duties that wait for an act', () => {
    const { coverage } = evaluateCoverage(passing());
    assert.deepEqual(coverage.checkableToday, { numerator: 3, denominator: 5, percent: 60 });
    assert.deepEqual(coverage.includingAwaitingActs, { numerator: 3, denominator: 7, percent: 42.9 });
    assert.equal(coverage.outsideSoftware, 1);
    assert.match(summaryLine(evaluateCoverage(passing())), /^PPWR_COVERAGE_PASS obligations=8 covered=3 partial=1 not_covered=1 awaiting_act=2 outside_software=1 non_obligations=1 coverage_checkable_today=3\/5 \(60\.0%\) coverage_including_awaiting_acts=3\/7 \(42\.9%\) checked_by_rule=\d+ recorded_without_rule=\d+$/u);
  });

  test('a non-obligation is in neither denominator, whatever it names', () => {
    const before = evaluateCoverage(passing()).coverage;
    const after = broken((inputs) => { inputs.registry.nonObligations = []; inputs.registry.expectedCounts.nonObligations = 0; inputs.rulePackage.rules = inputs.rulePackage.rules.filter((item) => item.ruleId !== 'RULE-PERMISSION'); });
    assert.deepEqual(after.coverage, before);
  });

  test('an empty denominator has no percentage instead of 100 %', () => {
    assert.equal(coverageOf({ COVERED: 0, PARTIAL: 0, NOT_COVERED: 0, AWAITING_ACT: 0, OUTSIDE_SOFTWARE: 3 }).checkableToday.percent, null);
  });
});

// One row = one thing broken in the passing input, and the finding it must produce.
const NEGATIVES = [
  // COVERED needs every element to exist
  ['a column no migration creates', 'COVERED_WITHOUT_SCHEMA', (i) => { entry(i, 'PPWR-A60-1').required.schema[0].columns.push('colour'); }],
  ['a route no module declares', 'COVERED_WITHOUT_API_ROUTE', (i) => { entry(i, 'PPWR-A60-1').required.apiRoutes.push('/v2/gadgets'); }],
  ['a route declared in a module the server does not mount', 'COVERED_WITHOUT_API_ROUTE', (i) => { i.routes = buildRouteIndex([{ path: 'app.mjs', text: '' }, { path: 'loose.mjs', text: "export function registerLoose(app) { app.get('/v2/widgets', handler); }" }]); }],
  ['a register the interface does not draw', 'COVERED_WITHOUT_UI_REGISTER', (i) => { entry(i, 'PPWR-A60-1').required.uiRegisters.push('gadgets'); }],
  ['a rule no package ships', 'COVERED_WITHOUT_RULE', (i) => { entry(i, 'PPWR-A60-2').noRuleReason = null; entry(i, 'PPWR-A60-2').required.ruleIds.push('RULE-GHOST'); }],
  ['a rule input nothing computes', 'COVERED_WITHOUT_RULE_INPUT', (i) => { i.rulePackage.rules[0].requiredInputs.push('derived.neverComputed'); }],
  ['a computed input nothing computes', 'COVERED_WITHOUT_COMPUTED_INPUT', (i) => { entry(i, 'PPWR-A60-1').required.computedInputs.push('computeNothing'); }],
  ['an evidence type no rule of the entry demands', 'COVERED_WITHOUT_EVIDENCE_TYPE', (i) => { entry(i, 'PPWR-A60-1').required.evidenceTypes.push('OTHER_DECLARATION'); }],
  ['a test file that does not exist', 'COVERED_WITHOUT_TEST', (i) => { entry(i, 'PPWR-A60-1').required.tests[0].file = 'apps/api/test/missing.test.mjs'; }],
  ['a test file that does not name the element', 'COVERED_WITHOUT_TEST', (i) => { entry(i, 'PPWR-A60-1').required.tests[0].mentions.push('NEVER-MENTIONED'); }],
  ['no data named', 'COVERED_WITHOUT_FACET', (i) => { entry(i, 'PPWR-A60-1').required.schema = []; }],
  ['no API route named', 'COVERED_WITHOUT_FACET', (i) => { entry(i, 'PPWR-A60-1').required.apiRoutes = []; }],
  ['no interface register named', 'COVERED_WITHOUT_FACET', (i) => { entry(i, 'PPWR-A60-1').required.uiRegisters = []; }],
  ['no test named', 'COVERED_WITHOUT_FACET', (i) => { entry(i, 'PPWR-A60-1').required.tests = []; }],
  ['neither a rule nor a reason, with a gap that says so', 'COVERED_WITHOUT_FACET', (i) => { entry(i, 'PPWR-A60-2').noRuleReason = null; entry(i, 'PPWR-A60-2').gaps = ['No rule.']; }],
  ['a stated gap', 'COVERED_WITH_GAPS', (i) => { entry(i, 'PPWR-A60-1').gaps = ['A part the product does not do.']; }],
  // rule or reason
  ['neither a rule, nor a reason, nor a gap', 'OBLIGATION_WITHOUT_RULE_OR_REASON', (i) => { entry(i, 'PPWR-A60-2').noRuleReason = null; }],
  ['a rule and a reason why there is none', 'RULE_AND_NO_RULE_REASON', (i) => { entry(i, 'PPWR-A60-1').noRuleReason = LONG; }],
  ['a reason too short to be one', 'ENTRY_INVALID', (i) => { entry(i, 'PPWR-A60-2').noRuleReason = 'A fact.'; }],
  // the other statuses are measured too
  ['PARTIAL with nothing present', 'PARTIAL_WITHOUT_PRESENT_ELEMENT', (i) => { entry(i, 'PPWR-A64-1').required.schema = [{ table: 'widgets', columns: ['colour'] }]; }],
  ['PARTIAL with everything present and no gap', 'PARTIAL_BUT_REQUIREMENTS_MET', (i) => { Object.assign(entry(i, 'PPWR-A60-2'), { status: 'PARTIAL' }); }],
  ['NOT_COVERED with an element present', 'NOT_COVERED_BUT_ELEMENT_PRESENT', (i) => { entry(i, 'PPWR-A64-2').required.schema = [{ table: 'widgets', columns: ['name'] }]; }],
  ['NOT_COVERED that names nothing and states no gap', 'NOT_COVERED_WITHOUT_DEFINITION', (i) => { entry(i, 'PPWR-A64-2').gaps = []; entry(i, 'PPWR-A64-2').noRuleReason = LONG; }],
  ['a table no migration creates, not declared as planned', 'UNDECLARED_FUTURE_TABLE', (i) => { entry(i, 'PPWR-A64-1').required.schema.push({ table: 'gadgets', columns: [] }); }],
  ['OUTSIDE_SOFTWARE that names an element', 'OUTSIDE_SOFTWARE_HAS_REQUIREMENTS', (i) => { entry(i, 'PPWR-A63-1').required.schema = [{ table: 'widgets', columns: ['name'] }]; }],
  ['OUTSIDE_SOFTWARE without one of the closed reasons', 'OUTSIDE_SOFTWARE_WITHOUT_REASON', (i) => { entry(i, 'PPWR-A63-1').outsideReason = 'not built yet'; }],
  ['a non-obligation that names what does not exist', 'NON_OBLIGATION_ELEMENT_MISSING', (i) => { entry(i, 'PPWR-N-A66-1').required.apiRoutes = ['/v2/gadgets']; }],
  // acts
  ['AWAITING_ACT after the act was adopted', 'AWAITING_ACT_WITHOUT_PENDING_ACT', (i) => { i.registry.commissionActs[1].adopted = true; }],
  ['AWAITING_ACT on an act that only gives a presumption', 'AWAITING_ACT_WITHOUT_PENDING_ACT', (i) => { entry(i, 'PPWR-A62-1').actDependency[0].supplies = 'nothing'; }],
  ['AWAITING_ACT that says it records what does not exist', 'AWAITING_ACT_ELEMENT_MISSING', (i) => { entry(i, 'PPWR-A62-1').required.schema = [{ table: 'widgets', columns: ['colour'] }]; }],
  ['COVERED while the act that supplies the criterion is pending', 'STATUS_IGNORES_PENDING_ACT', (i) => { i.registry.commissionActs[3].adopted = false; }],
  ['an act the register does not define', 'ACT_UNKNOWN', (i) => { entry(i, 'PPWR-A60-1').actDependency.push({ id: 'ACT-NOWHERE', supplies: 'nothing' }); }],
  ['a link that does not say what the act supplies', 'ENTRY_INVALID', (i) => { delete entry(i, 'PPWR-A61-1').actDependency[0].supplies; }],
  ['an act whose adoption is unknown', 'ACT_INVALID', (i) => { i.registry.commissionActs[0].adopted = null; }],
  // a threshold without the act that governs it, by paragraph
  ['a number on a paragraph whose criterion waits for an act', 'THRESHOLD_WITHOUT_ACT', (i) => { i.rulePackage.rules[2].checks = [{ input: 'derived.widgetOk', operator: 'gte', value: 30 }]; }],
  ['a number on a paragraph whose method waits, not quoted from the text', 'THRESHOLD_NOT_QUOTED', (i) => { delete entry(i, 'PPWR-A61-1').thresholdInText; }],
  ['a number on a paragraph where an act supplies a part, not quoted from the text', 'THRESHOLD_NOT_QUOTED', (i) => { i.rulePackage.rules[3].checks = [{ input: 'derived.widgetOk', operator: 'gte', value: 5 }]; }],
  ['an approved rule on a paragraph that waits for an act', 'RULE_APPROVED_WHILE_ACT_PENDING', (i) => { i.rulePackage.rules[1].lifecycleStatus = 'approved'; }],
  ['a rule on an awaiting paragraph that the entry of that paragraph does not name', 'RULE_CITES_AWAITING_PARAGRAPH', (i) => { i.rulePackage.rules.push(rule('RULE-STRAY', 62, '1')); entry(i, 'PPWR-N-A66-1').required.ruleIds.push('RULE-STRAY'); }],
  // rules and entries
  ['a shipped rule no entry names', 'RULE_WITHOUT_ENTRY', (i) => { i.rulePackage.rules.push(rule('RULE-NEW', 60, '1')); }],
  ['a rule assigned to a paragraph it does not cite', 'RULE_PROVISION_MISMATCH', (i) => { i.rulePackage.rules[0].legalBasis.paragraph = '2'; }],
  ['a rule assigned to an article it does not cite', 'RULE_PROVISION_MISMATCH', (i) => { i.rulePackage.rules[0].legalBasis.article = 'Article 64'; }],
  ['a rule without a paragraph that the register does not place', 'RULE_WITHOUT_PARAGRAPH', (i) => { i.registry.rulePlacement = []; }],
  ['a placement of a rule that no package ships', 'RULE_PLACEMENT_STALE', (i) => { i.registry.rulePlacement.push({ ruleId: 'RULE-GONE', article: 60, paragraphs: ['1'], reason: LONG }); }],
  ['a placement of a rule that states its own paragraph', 'RULE_PLACEMENT_STALE', (i) => { i.registry.rulePlacement.push({ ruleId: 'RULE-A', article: 60, paragraphs: ['1'], reason: LONG }); }],
  ['a rule held outside the register that no package ships', 'RULE_PLACEMENT_STALE', (i) => { i.registry.rulesOutsideRegister.push({ ruleId: 'RULE-GONE', reason: LONG }); }],
  // identity
  ['an identifier of version 1 used again', 'ID_INVALID', (i) => { entry(i, 'PPWR-A64-2').id = 'PPWR-OBL-07'; }],
  ['an id that names another article than the provision', 'ID_INVALID', (i) => { entry(i, 'PPWR-A64-2').id = 'PPWR-A63-2'; }],
  ['a duplicate id', 'ID_INVALID', (i) => { entry(i, 'PPWR-A64-2').id = 'PPWR-A64-1'; }],
  ['a formerId that is not retired', 'FORMER_ID_INCONSISTENT', (i) => { entry(i, 'PPWR-A64-2').formerId = 'PPWR-OBL-09'; }],
  ['a formerId the retired id does not point back to', 'FORMER_ID_INCONSISTENT', (i) => { entry(i, 'PPWR-A64-2').formerId = 'PPWR-OBL-01'; }],
  ['a retired id replaced by an entry that does not exist', 'FORMER_ID_INCONSISTENT', (i) => { i.registry.retiredIds[0].replacedBy.push('PPWR-A60-9'); }],
  ['a retired id with no replacement', 'RETIRED_ID_INVALID', (i) => { i.registry.retiredIds.push({ id: 'PPWR-OBL-02', replacedBy: [] }); }],
  ['a retired id removed from the list', 'COUNT_MISMATCH', (i) => { i.registry.retiredIds = []; entry(i, 'PPWR-A60-1').formerId = null; }],
  ['an obligation removed from the list', 'COUNT_MISMATCH', (i) => { i.registry.obligations.pop(); i.rulePackage.rules.splice(3, 1); i.registry.rulePlacement = []; }],
  ['a duty moved to the non-obligations', 'COUNT_MISMATCH', (i) => { const [moved] = i.registry.obligations.splice(6, 1); i.registry.nonObligations.push({ id: 'PPWR-N-A64-2', formerId: null, kind: 'permission', provision: moved.provision, summary: moved.summary, productDoes: 'Nothing.', whyNotCounted: LONG }); }],
  // shape
  ['a duty addressed only to a Member State', 'NOT_AN_OPERATOR_DUTY', (i) => { entry(i, 'PPWR-A64-2').addressees = ['member_state']; }],
  ['an addressee outside the vocabulary', 'ENTRY_INVALID', (i) => { entry(i, 'PPWR-A64-2').addressees = ['producer_of_things']; }],
  ['a paragraph the citation does not name', 'ENTRY_INVALID', (i) => { entry(i, 'PPWR-A64-2').provision.paragraphs = ['2', '3']; }],
  ['a non-obligation with a status', 'ENTRY_INVALID', (i) => { entry(i, 'PPWR-N-A66-1').status = 'COVERED'; }],
  ['a non-obligation of an unknown kind', 'ENTRY_INVALID', (i) => { entry(i, 'PPWR-N-A66-1').kind = 'optional'; }],
  ['a non-obligation that does not say why it is not counted', 'MISSING_RATIONALE', (i) => { entry(i, 'PPWR-N-A66-1').whyNotCounted = 'Not a duty.'; }],
  ['an entry without a status', 'MISSING_STATUS', (i) => { delete entry(i, 'PPWR-A64-2').status; }],
  ['a status of version 1', 'INVALID_STATUS', (i) => { entry(i, 'PPWR-A64-2').status = 'BLOCKED_BY_ACT'; }],
  ['a rationale too short to be one', 'MISSING_RATIONALE', (i) => { entry(i, 'PPWR-A64-2').rationale = 'Because.'; }],
  ['a misspelt key under required', 'INVALID_REQUIREMENTS', (i) => { entry(i, 'PPWR-A64-1').required.apiRoute = ['/v2/widgets']; }],
  ['a test requirement without mentions', 'INVALID_REQUIREMENTS', (i) => { entry(i, 'PPWR-A64-1').required.tests = [{ file: TEST_FILE, mentions: [] }]; }],
  ['a register of version 1', 'REGISTRY_INVALID', (i) => { i.registry.schemaVersion = 'ppwr-obligations-1'; }],
  ['a register without the commit it was measured on', 'REGISTRY_INVALID', (i) => { delete i.registry.measuredAtCommit; }],
  ['a register without non-obligations', 'REGISTRY_INVALID', (i) => { delete i.registry.nonObligations; }],
  // inputs that cannot be read are not inputs that pass
  ['no schema read', 'SCHEMA_EMPTY', (i) => { i.schema = schemaFrom({}); }],
  ['no API source read', 'ROUTE_INDEX_EMPTY', (i) => { i.routes = buildRouteIndex([]); }],
  ['no interface source read', 'UI_INDEX_EMPTY', (i) => { i.ui = buildUiIndex([]); }],
  ['no runtime source read', 'SOURCE_INDEX_EMPTY', (i) => { i.sources = buildSourceIndex([]); }],
  ['no rule read', 'RULE_PACKAGE_EMPTY', (i) => { i.rulePackage = { rules: [] }; }],
];

describe('every check has a negative control that fails', () => {
  for (const [what, code, mutate] of NEGATIVES) {
    test(`${code}: ${what}`, () => {
      const result = broken(mutate);
      assert.ok(codes(result).includes(code), `expected ${code}, got ${JSON.stringify(result.findings.map((finding) => `${finding.code} ${finding.id}: ${finding.message.slice(0, 90)}`))}`);
    });
  }

  test('the measured numbers do not follow a status that the code does not support', () => {
    const result = broken((i) => { entry(i, 'PPWR-A60-1').required.schema[0].columns.push('colour'); });
    assert.equal(result.counts.COVERED, 3, 'the register still says COVERED');
    assert.equal(result.measured.COVERED, 2, 'the measurement does not');
    assert.equal(result.measured.PARTIAL, 2);
    assert.deepEqual(result.coverage.checkableToday, { numerator: 2, denominator: 5, percent: 40 });
  });
});

describe('the guard against a threshold without an act works by paragraph, not by article', () => {
  test('a rule without a number on a paragraph whose criterion waits for an act is allowed', () => {
    assert.deepEqual(evaluateCoverage(passing()).findings, []);
  });

  test('a rule with a number on another paragraph of the same article is not touched by the act', () => {
    const result = broken((i) => {
      i.registry.obligations.push(duty('PPWR-A62-4', 62, ['4'], 'COVERED', { required: full('RULE-OTHER-PARAGRAPH') }));
      i.registry.expectedCounts.obligations += 1;
      i.rulePackage.rules.push(rule('RULE-OTHER-PARAGRAPH', 62, '4', { checks: [{ input: 'derived.widgetOk', operator: 'gte', value: 30 }] }));
      i.tests = buildTestIndex(() => 'RULE-A RULE-PLACED RULE-OTHER-PARAGRAPH widgets');
    });
    assert.deepEqual(result.findings, []);
  });

  test('a comparison with zero is a count, not a threshold', () => {
    const result = broken((i) => { i.rulePackage.rules[2].checks = [{ input: 'derived.widgetOk', operator: 'eq', value: 0 }]; });
    assert.deepEqual(result.findings, []);
  });

  test('a number quoted from the text is allowed while the method waits, as a draft', () => {
    const result = evaluateCoverage(passing());
    assert.equal(result.measurements.find((item) => item.id === 'PPWR-A61-1').measuredStatus, 'AWAITING_ACT');
    assert.deepEqual(result.findings, []);
  });

  test('a withdrawn version with a number is history, not a rule in force', () => {
    const result = broken((i) => { i.rulePackage.rules.push({ ...rule('RULE-FACT', 62, '1', { checks: [{ input: 'derived.widgetOk', operator: 'gte', value: 30 }] }), version: '0.9.0', lifecycleStatus: 'withdrawn' }); });
    assert.deepEqual(result.findings, []);
  });
});

// The real register may hold no PARTIAL entry, so a claim that goes too far is made here: a COVERED entry that names an
// element the code does not have.
function overclaim(registry) {
  const target = registry.obligations.find((item) => item.status === 'COVERED');
  target.required.uiRegisters.push('register-that-does-not-exist');
  return target;
}

describe('an input whose name the code composes', () => {
  const file = { path: 'inputs.mjs', text: "for (const [p, name] of [['1', 'Alpha'], ['2', 'Beta']]) { const key = `derived.widget${name}Count`; out[key] = 0; }" };

  test('is found when the template and the part are both in the same file', () => {
    const sources = buildSourceIndex([file]);
    assert.equal(sources.has('widgetAlphaCount'), true);
    assert.equal(sources.has('widgetBetaCount'), true);
  });

  test('negative control: a part the file does not list, or listed in another file only, is not found', () => {
    assert.equal(buildSourceIndex([file]).has('widgetGammaCount'), false);
    assert.equal(buildSourceIndex([file, { path: 'other.mjs', text: "const x = 'Gamma';" }]).has('widgetGammaCount'), false);
    assert.equal(buildSourceIndex([file]).has('widgetCount'), false, 'an empty part is not a composed name');
    assert.equal(buildSourceIndex([{ path: 'a.mjs', text: "const k = `derived.${name}`; const n = 'thing';" }]).has('something'), false, 'a template with no fixed end accepts nothing');
  });
});

describe('one paragraph, several duties, only one of which waits for an act', () => {
  // Article 62(1) waits for an act; a second entry on the same paragraph (another subparagraph) does not.
  const withSibling = (mutate = () => {}) => broken((i) => {
    i.registry.obligations.push(duty('PPWR-A62-1-OTHER', 62, ['1'], 'COVERED', { required: full('RULE-SIBLING') }));
    i.registry.expectedCounts.obligations += 1;
    i.rulePackage.rules.push(rule('RULE-SIBLING', 62, '1, fourth subparagraph'));
    i.tests = buildTestIndex(() => 'RULE-A RULE-PLACED RULE-SIBLING widgets');
    entry(i, 'PPWR-A62-1').rulesOfOtherSubparagraphs = [{ ruleId: 'RULE-SIBLING', entry: 'PPWR-A62-1-OTHER', reason: LONG }];
    mutate(i);
  });

  test('positive control: the waiting entry declares the rule of its sibling and nothing is found', () => {
    assert.deepEqual(withSibling().findings, []);
  });

  test('without the declaration the rule is reported on the waiting paragraph', () => {
    assert.ok(codes(withSibling((i) => { delete entry(i, 'PPWR-A62-1').rulesOfOtherSubparagraphs; })).includes('RULE_CITES_AWAITING_PARAGRAPH'));
  });

  test('a declared sibling rule still may not carry a number', () => {
    assert.ok(codes(withSibling((i) => { i.rulePackage.rules.at(-1).checks = [{ input: 'derived.widgetOk', operator: 'gte', value: 30 }]; })).includes('THRESHOLD_WITHOUT_ACT'));
  });

  test('a declaration that names an entry which does not hold the rule is refused', () => {
    assert.ok(codes(withSibling((i) => { entry(i, 'PPWR-A62-1').rulesOfOtherSubparagraphs[0].entry = 'PPWR-A60-1'; })).includes('SIBLING_RULE_INVALID'));
  });

  test('a declaration without a reason, or on an entry that does not wait, is refused', () => {
    assert.ok(codes(withSibling((i) => { entry(i, 'PPWR-A62-1').rulesOfOtherSubparagraphs[0].reason = 'Other.'; })).includes('SIBLING_RULE_INVALID'));
    assert.ok(codes(broken((i) => { entry(i, 'PPWR-A60-1').rulesOfOtherSubparagraphs = [{ ruleId: 'RULE-A', entry: 'PPWR-A60-1', reason: LONG }]; })).includes('SIBLING_RULE_INVALID'));
  });
});

describe('the parts the measurement is made of', () => {
  test('paragraph numbers are read from the legal basis of a rule', () => {
    assert.deepEqual(paragraphNumbersOf('5(a)'), ['5']);
    assert.deepEqual(paragraphNumbersOf('1 and 4, Annex V'), ['1', '4']);
    assert.deepEqual(paragraphNumbersOf('1 to 3'), ['1', '2', '3']);
    assert.deepEqual(paragraphNumbersOf('2(d)'), ['2']);
    assert.deepEqual(paragraphNumbersOf('first paragraph, point (a)'), []);
    assert.deepEqual(paragraphNumbersOf(undefined), []);
  });

  test('the latest version of a rule decides which inputs have to be computed', () => {
    const index = indexRulePackage({ rules: [rule('R', 60, '1', { version: '1.0.0', requiredInputs: ['derived.old'] }), rule('R', 60, '1', { version: '2.0.0', requiredInputs: ['derived.fresh'] })] });
    assert.deepEqual(index.byId.get('R').latest.derivedInputs, ['fresh']);
    assert.equal(index.byId.get('R').versions.length, 2);
  });

  test('a route is found as a literal or as a template with its last segment, and only in a mounted module', () => {
    const files = [
      { path: 'app.mjs', text: "app.get('/v2/widgets', h);" },
      { path: 'route-modules.mjs', text: 'registerMounted(app);' },
      { path: 'mounted.mjs', text: "export function registerMounted(app) { for (const path of ['parts']) app.get(`/v2/widgets/:id/${path}`, h); }" },
      { path: 'loose.mjs', text: "export function registerLoose(app) { app.get('/v2/loose', h); }" },
    ];
    const routes = buildRouteIndex(files);
    assert.equal(routes.has('/v2/widgets'), true);
    assert.equal(routes.has('/v2/widgets/:id/parts'), true);
    assert.equal(routes.has('/v2/widgets/:id/other'), false, 'the segment is not a literal in the file');
    assert.equal(routes.has('/v2/loose'), false);
    assert.match(routes.detail('/v2/loose'), /does not mount/u);
    assert.equal(routes.has('widgets'), false);
  });

  test('the last segment may come from a list in another module, if the module with the template names that list', () => {
    const template = { path: 'app.mjs', text: 'import { EXTRA } from "./lists.mjs"; for (const { path } of EXTRA) app.get(`/v2/widgets/:id/${path}`, h);' };
    const lists = { path: 'lists.mjs', text: "export const EXTRA = [{ path: 'parts', register: parts }]; export const UNUSED = 1;" };
    const stray = { path: 'stray.mjs', text: "export const OTHER = [{ path: 'bolts', register: bolts }];" };
    const routes = buildRouteIndex([template, lists, stray]);
    assert.equal(routes.has('/v2/widgets/:id/parts'), true);
    assert.equal(routes.has('/v2/widgets/:id/bolts'), false, 'the module with the template does not name the list that holds the segment');
    assert.equal(buildRouteIndex([{ ...template, text: template.text.replace('EXTRA', 'NONE').replace('of EXTRA', 'of NONE') }, lists]).has('/v2/widgets/:id/parts'), false);
  });

  test('a register of the interface is an entry with that id, not a word in the text', () => {
    const ui = buildUiIndex([{ path: 'r.js', text: "const a = { id: 'widgets' }; const label = 'gadgets'; const b = { uuid: 'parts' };" }]);
    assert.equal(ui.has('widgets'), true);
    assert.equal(ui.has('gadgets'), false);
    assert.equal(ui.has('parts'), false);
  });

  test('a test is a test file that contains every mention; a path outside the tree is not read', () => {
    const tests = buildTestIndex((file) => (file === TEST_FILE ? 'RULE-A and RULE-B' : null));
    assert.equal(tests.has(TEST_FILE, ['RULE-A', 'RULE-B']), true);
    assert.equal(tests.has(TEST_FILE, ['RULE-A', 'RULE-C']), false);
    assert.equal(tests.has('apps/api/src/app.mjs', ['RULE-A']), false, 'not a test file');
    assert.equal(tests.has('apps/../../outside.test.mjs', ['RULE-A']), false);
    assert.equal(tests.has(TEST_FILE, []), true);
  });

  test('a status is derived from what exists: all five facets or it is not COVERED', () => {
    const present = (facet) => ({ facet, present: true });
    const all = FACETS.map(present);
    assert.equal(deriveStatus({ elements: all, gaps: 0, ruleFacetWaived: false }).status, 'COVERED');
    assert.equal(deriveStatus({ elements: all, gaps: 1, ruleFacetWaived: false }).status, 'PARTIAL');
    assert.equal(deriveStatus({ elements: all.filter((item) => item.facet !== 'rule'), gaps: 0, ruleFacetWaived: false }).status, 'PARTIAL');
    assert.equal(deriveStatus({ elements: all.filter((item) => item.facet !== 'rule'), gaps: 0, ruleFacetWaived: true }).status, 'COVERED');
    assert.equal(deriveStatus({ elements: all.filter((item) => item.facet !== 'test'), gaps: 0, ruleFacetWaived: true }).status, 'PARTIAL', 'the reason stands in for the rule and for nothing else');
    assert.equal(deriveStatus({ elements: [...all, { facet: 'data', present: false }], gaps: 0, ruleFacetWaived: false }).status, 'PARTIAL');
    assert.equal(deriveStatus({ elements: [{ facet: 'data', present: false }], gaps: 0, ruleFacetWaived: false }).status, 'NOT_COVERED');
    assert.equal(deriveStatus({ elements: [], gaps: 0, ruleFacetWaived: false }).status, 'NOT_COVERED');
  });

  test('the vocabularies keep the manufacturer and the producer apart', () => {
    assert.ok(ADDRESSEES.includes('manufacturer') && ADDRESSEES.includes('producer') && ADDRESSEES.includes('final_distributor'));
    assert.deepEqual(STATUSES, ['COVERED', 'PARTIAL', 'NOT_COVERED', 'AWAITING_ACT', 'OUTSIDE_SOFTWARE']);
    assert.deepEqual(ACT_SUPPLIES, ['criterion', 'method', 'part', 'nothing']);
    assert.deepEqual(OUTSIDE_REASONS, ['conduct', 'payment', 'physical', 'other_party']);
    assert.ok(NON_OBLIGATION_KINDS.includes('permission') && NON_OBLIGATION_KINDS.includes('exemption') && NON_OBLIGATION_KINDS.includes('definition'));
  });
});

describe('the schema reader', () => {
  test('comments and string literals cannot add or hide a statement', () => {
    const schema = schemaFrom({
      '001.sql': [
        '-- ALTER TABLE ghost ADD COLUMN phantom int;',
        '/* CREATE TABLE ghost (id int); /* nested */ still a comment */',
        "COMMENT ON TABLE widgets IS 'ALTER TABLE widgets ADD COLUMN phantom int; -- not a comment';",
        'CREATE TABLE widgets (id int, name text);',
      ].join('\n'),
    });
    assert.deepEqual([...schema.tables.keys()], ['widgets']);
    assert.deepEqual([...schema.tables.get('widgets').columns.keys()], ['id', 'name']);
    assert.deepEqual(schema.anomalies, []);
  });

  test('CREATE TABLE reads columns and skips constraints, with commas inside types and checks', () => {
    const schema = schemaFrom({
      '001.sql': `CREATE TABLE IF NOT EXISTS public.things (
        tenant_id uuid NOT NULL,
        mass numeric(14,6) CHECK (mass > 0),
        kind text CHECK (kind IN ('a','b','c')),
        "Quoted Name" text,
        unique_id int,
        PRIMARY KEY (tenant_id, mass),
        CONSTRAINT things_kind CHECK (kind <> ''),
        UNIQUE (kind, mass),
        FOREIGN KEY (tenant_id) REFERENCES tenants(id)
      );`,
    });
    assert.deepEqual([...schema.tables.get('things').columns.keys()], ['tenant_id', 'mass', 'kind', 'Quoted Name', 'unique_id']);
  });

  test('ALTER TABLE adds several columns at once, with and without COLUMN, and ignores constraints', () => {
    const schema = schemaFrom({
      '001.sql': 'CREATE TABLE t (id int);',
      '002.sql': [
        'ALTER TABLE t',
        '  ADD COLUMN a numeric(5,2) CHECK (a IN (1,2)),',
        '  ADD COLUMN IF NOT EXISTS b text,',
        '  ADD c text,',
        '  ADD CONSTRAINT t_a CHECK (a > 0),',
        '  ADD PRIMARY KEY (id),',
        '  ADD UNIQUE (b),',
        '  ADD FOREIGN KEY (c) REFERENCES t(id);',
        'ALTER TABLE t ENABLE ROW LEVEL SECURITY;',
        'ALTER TABLE t OWNER TO somebody;',
        'ALTER TABLE t ALTER COLUMN b SET NOT NULL;',
        'ALTER TABLE t DROP CONSTRAINT t_a;',
      ].join('\n'),
    });
    assert.deepEqual([...schema.tables.get('t').columns.keys()], ['id', 'a', 'b', 'c']);
    assert.deepEqual(schema.anomalies, []);
  });

  test('DROP COLUMN, RENAME COLUMN, RENAME TO and DROP TABLE change the schema', () => {
    const schema = schemaFrom({
      '001.sql': 'CREATE TABLE t (id int, old_name text, doomed text); CREATE TABLE gone (id int);',
      '002.sql': 'ALTER TABLE t DROP COLUMN doomed; ALTER TABLE t RENAME COLUMN old_name TO new_name; ALTER TABLE t RENAME TO u; DROP TABLE IF EXISTS gone CASCADE;',
    });
    assert.deepEqual([...schema.tables.keys()], ['u']);
    assert.deepEqual([...schema.tables.get('u').columns.keys()], ['id', 'new_name']);
  });

  test('a table that is dropped and created again has only its new columns', () => {
    const schema = schemaFrom({
      '001.sql': 'CREATE TABLE r (a int, b int);',
      '002.sql': 'DROP TABLE IF EXISTS r; CREATE TABLE r (c int);',
    });
    assert.deepEqual([...schema.tables.get('r').columns.keys()], ['c']);
  });

  test('migrations apply in file-name order, whatever order they are listed in', () => {
    const files = [
      { name: '010_later.sql', sql: 'ALTER TABLE t ADD COLUMN later int;' },
      { name: '002_early.sql', sql: 'CREATE TABLE t (id int);' },
    ];
    const schema = buildSchema(files);
    assert.deepEqual([...schema.tables.get('t').columns.keys()], ['id', 'later']);
    assert.deepEqual(schema.anomalies, []);
  });

  test('a change to a table nothing created is an anomaly, not a silent no-op', () => {
    const schema = schemaFrom({ '001.sql': 'ALTER TABLE nowhere ADD COLUMN x int;' });
    assert.equal(schema.anomalies.length, 1);
  });

  test('procedural blocks: ownership and security changes are fine, schema changes are anomalies', () => {
    const harmless = schemaFrom({
      '001.sql': [
        'CREATE TABLE t (id int);',
        "DO $$ DECLARE v text; BEGIN FOR v IN SELECT 't' LOOP EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v); END LOOP; END $$;",
        "DO $x$ BEGIN ALTER TABLE t ADD CONSTRAINT t_chk CHECK (id > 0); EXECUTE format('ALTER FUNCTION %s OWNER TO somebody', 'f'); END $x$;",
        "CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $body$ BEGIN CREATE TEMP TABLE scratch (x int); END $body$;",
      ].join('\n'),
    });
    assert.deepEqual(harmless.anomalies, [], 'a temporary table inside a function is not schema');
    const harmful = schemaFrom({
      '001.sql': 'CREATE TABLE t (id int);\nDO $$ BEGIN CREATE TABLE inside (id int); END $$;',
    });
    assert.equal(harmful.anomalies.length, 1);
  });

  test('stripSql returns the dollar-quoted bodies it removes', () => {
    const { code, bodies } = stripSql("SELECT $a$ one; two $a$, $$ three $$, 'it''s; fine';");
    assert.deepEqual(bodies.map((body) => body.trim()), ['one; two', 'three']);
    assert.ok(!code.includes('one'));
    assert.throws(() => stripSql('SELECT $x$ never closed'), /unterminated/u);
  });

  test('statementEffects is pure and returns nothing for statements that are not schema', () => {
    assert.deepEqual(statementEffects('CREATE INDEX i ON t (a)'), []);
    assert.deepEqual(statementEffects('COMMENT ON COLUMN t.a IS \'x\''), []);
    assert.deepEqual(statementEffects('ALTER TABLE t ADD COLUMN a int'), [{ type: 'addColumn', table: 't', column: 'a' }]);
  });

  test('the real migrations read without a single anomaly', () => {
    const files = readMigrationFiles(DEFAULT_PATHS.migrations);
    assert.ok(files.length >= 44, `expected at least 44 migrations, read ${files.length}`);
    const schema = buildSchema(files);
    assert.deepEqual(schema.anomalies, []);
    // Spot checks that cross several migrations: a column added by 041, one added by 043, a table created by
    // 042, one re-created by 024 after a drop.
    assert.ok(schema.tables.get('packaging').columns.has('mass_g'));
    assert.ok(schema.tables.get('packaging').columns.has('contact_sensitivity'));
    assert.ok(schema.tables.has('packaging_composition'));
    assert.deepEqual([...schema.tables.get('audit_action_registry').columns.keys()], ['action_pattern', 'allowed_principal']);
    assert.ok(schema.tables.get('evidence_files').columns.has('retention_operation_id'));
  });
});

// ---------------------------------------------------------------------------------------------------
// The same negatives, on the real schema, rule packages and source tree


// ---------------------------------------------------------------------------------------------------
// The real register on the real tree.

const real = () => loadInputs(DEFAULT_PATHS);
const documentText = () => readFileSync(join(ROOT, DOCUMENT_PATH), 'utf8').replace(/\r\n/gu, '\n');
const realEntry = (inputs, id) => inputs.registry.obligations.find((item) => item.id === id);
const firstCovered = (inputs, predicate) => inputs.registry.obligations.find((item) => item.status === 'COVERED' && predicate(item));

describe('the real register', () => {
  test('passes on the real tree, and the statuses it states are the statuses the code supports', () => {
    const result = evaluateCoverage(real());
    assert.deepEqual(result.findings.map((finding) => `${finding.code} ${finding.id}: ${finding.message}`), []);
    assert.deepEqual(result.counts, result.measured);
    assert.ok(result.measured.COVERED > 0 && result.measured.AWAITING_ACT > 0 && result.measured.OUTSIDE_SOFTWARE > 0);
  });

  test('every rule of the shipped packages is named by an entry or held outside with a reason', () => {
    const inputs = real();
    const named = new Set([...inputs.registry.obligations, ...inputs.registry.nonObligations].flatMap((item) => item.required?.ruleIds ?? []));
    for (const item of inputs.registry.rulesOutsideRegister) named.add(item.ruleId);
    const shipped = [...indexRulePackage(inputs.rulePackage).byId.keys()];
    assert.ok(shipped.length > 50);
    assert.deepEqual(shipped.filter((ruleId) => !named.has(ruleId)), []);
  });

  test('every identifier of version 1 is retired and none is used', () => {
    const { registry } = real();
    assert.equal(registry.retiredIds.length, 34);
    assert.deepEqual(registry.retiredIds.map((item) => item.id), Array.from({ length: 34 }, (_, index) => `PPWR-OBL-${String(index + 1).padStart(2, '0')}`));
    assert.equal([...registry.obligations, ...registry.nonObligations].filter((item) => /^PPWR-OBL-/u.test(item.id)).length, 0);
  });

  test('what version 1 counted as duties and is none is outside the denominator', () => {
    const { registry } = real();
    const kindOf = (formerId) => registry.nonObligations.filter((item) => item.formerId === formerId).map((item) => item.kind);
    assert.deepEqual(kindOf('PPWR-OBL-12'), ['permission'], 'Article 12(9): "may be identified"');
    assert.deepEqual(kindOf('PPWR-OBL-13'), ['duty_of_member_state'], 'Article 13');
    assert.deepEqual(kindOf('PPWR-OBL-34'), ['duty_of_member_state'], 'Article 68');
    assert.equal(registry.obligations.some((item) => ['PPWR-OBL-12', 'PPWR-OBL-13', 'PPWR-OBL-34'].includes(item.formerId)), false);
  });

  test('duties that depend on no act are not held back by one', () => {
    const inputs = real();
    for (const id of ['PPWR-A10-1', 'PPWR-A10-2', 'PPWR-A24-4', 'PPWR-A32-1', 'PPWR-A32-2', 'PPWR-A33-1', 'PPWR-A33-2', 'PPWR-A33-3', 'PPWR-A29-2', 'PPWR-A29-3']) {
      const item = realEntry(inputs, id);
      assert.ok(item, id);
      assert.notEqual(item.status, 'AWAITING_ACT', id);
    }
    for (const id of ['PPWR-A07-1', 'PPWR-A24-1']) {
      const item = realEntry(inputs, id);
      assert.equal(item.status, 'AWAITING_ACT', id);
      assert.equal(item.actDependency.some((link) => link.supplies === 'method'), true, id);
      assert.match(item.thresholdInText, /%/u, id);
    }
  });

  test('the manufacturer and the producer are different addressees', () => {
    const { registry } = real();
    const byArticle = (article) => registry.obligations.filter((item) => item.provision.article === article).flatMap((item) => item.addressees);
    assert.equal(byArticle(15).includes('producer'), false);
    assert.equal(byArticle(15).includes('manufacturer'), true);
    assert.equal(byArticle(44).includes('producer'), true);
    assert.equal(byArticle(44).includes('manufacturer'), false);
  });
});

describe('a COVERED entry of the real register is falsifiable on real data', () => {
  test('removing a column from the schema fails the entry that names it', () => {
    const inputs = real();
    const target = firstCovered(inputs, (item) => item.required.schema.some((part) => part.columns.length > 0));
    const { table, columns } = target.required.schema.find((part) => part.columns.length > 0);
    inputs.schema.tables.get(table).columns.delete(columns[0]);
    const result = evaluateCoverage(inputs);
    assert.ok(result.findings.some((finding) => finding.code === 'COVERED_WITHOUT_SCHEMA' && finding.id === target.id), `${target.id} ${table}.${columns[0]}`);
  });

  test('an API without mounted routes fails every COVERED entry', () => {
    const inputs = real();
    inputs.routes = buildRouteIndex([{ path: 'app.mjs', text: '' }]);
    const result = evaluateCoverage(inputs);
    const failed = new Set(result.findings.filter((finding) => finding.code === 'COVERED_WITHOUT_API_ROUTE').map((finding) => finding.id));
    const covered = inputs.registry.obligations.filter((item) => item.status === 'COVERED');
    assert.equal(failed.size, covered.length);
    assert.equal(result.measured.COVERED, 0);
    assert.equal(result.coverage.checkableToday.numerator, 0);
  });

  test('an interface without registers fails every COVERED entry', () => {
    const inputs = real();
    inputs.ui = buildUiIndex([{ path: 'empty.js', text: 'export const REGISTERS = [];' }]);
    const result = evaluateCoverage(inputs);
    const failed = new Set(result.findings.filter((finding) => finding.code === 'COVERED_WITHOUT_UI_REGISTER').map((finding) => finding.id));
    assert.equal(failed.size, inputs.registry.obligations.filter((item) => item.status === 'COVERED').length);
  });

  test('test files that say nothing fail every COVERED entry', () => {
    const inputs = real();
    inputs.tests = buildTestIndex(() => '// empty');
    const result = evaluateCoverage(inputs);
    const failed = new Set(result.findings.filter((finding) => finding.code === 'COVERED_WITHOUT_TEST').map((finding) => finding.id));
    assert.equal(failed.size, inputs.registry.obligations.filter((item) => item.status === 'COVERED').length);
  });

  test('removing a rule from the package fails the entry that names it', () => {
    const inputs = real();
    const target = firstCovered(inputs, (item) => item.required.ruleIds.length > 0);
    const [ruleId] = target.required.ruleIds;
    inputs.rulePackage = inputs.rulePackage.map((pack) => ({ ...pack, rules: pack.rules.filter((item) => item.ruleId !== ruleId) }));
    const result = evaluateCoverage(inputs);
    assert.ok(result.findings.some((finding) => finding.code === 'COVERED_WITHOUT_RULE' && finding.id === target.id));
  });

  test('source code that computes nothing fails the entries whose rules read derived inputs', () => {
    const inputs = real();
    inputs.sources = buildSourceIndex([{ path: 'empty.mjs', text: 'export const nothing = 1;' }]);
    const result = evaluateCoverage(inputs);
    assert.ok(result.findings.some((finding) => finding.code === 'COVERED_WITHOUT_RULE_INPUT'));
  });

  test('a new rule in the package that no entry names is reported', () => {
    const inputs = real();
    inputs.rulePackage = [...inputs.rulePackage, { rules: [{ ruleId: 'PPWR-NEW-RULE', version: '1.0.0', lifecycleStatus: 'draft', legalBasis: { article: 'Article 15', paragraph: '5' }, checks: [] }] }];
    assert.ok(evaluateCoverage(inputs).findings.some((finding) => finding.code === 'RULE_WITHOUT_ENTRY' && finding.id === 'PPWR-NEW-RULE'));
  });

  test('a threshold on a paragraph whose criterion waits for an act is refused in the real package', () => {
    const inputs = real();
    const target = inputs.registry.obligations.find((item) => item.status === 'AWAITING_ACT' && item.required.ruleIds.length > 0 && item.actDependency.every((link) => link.supplies !== 'method'));
    assert.ok(target, 'an awaiting entry with a rule and a criterion-type act');
    const [ruleId] = target.required.ruleIds;
    inputs.rulePackage = clone(inputs.rulePackage);
    for (const pack of inputs.rulePackage) for (const item of pack.rules) if (item.ruleId === ruleId) item.checks = [...(item.checks ?? []), { input: 'derived.invented', operator: 'gte', value: 70 }];
    assert.ok(evaluateCoverage(inputs).findings.some((finding) => finding.code === 'THRESHOLD_WITHOUT_ACT' && finding.id === target.id));
  });

  test('adopting the act makes AWAITING_ACT stale', () => {
    const inputs = real();
    inputs.registry = clone(inputs.registry);
    for (const item of inputs.registry.commissionActs) item.adopted = true;
    const result = evaluateCoverage(inputs);
    const stale = result.findings.filter((finding) => finding.code === 'AWAITING_ACT_WITHOUT_PENDING_ACT');
    assert.equal(stale.length, inputs.registry.obligations.filter((item) => item.status === 'AWAITING_ACT').length);
  });

  test('a COVERED entry that names an element the code does not have is caught', () => {
    const inputs = real();
    inputs.registry = clone(inputs.registry);
    const target = overclaim(inputs.registry);
    const result = evaluateCoverage(inputs);
    assert.ok(result.findings.some((finding) => finding.id === target.id && /^COVERED_/u.test(finding.code)));
    assert.equal(result.measured.COVERED, inputs.registry.obligations.filter((item) => item.status === 'COVERED').length - 1, 'the numerator does not follow the edit');
  });
});

describe('the reader document', () => {
  test('equals what the generator produces from the register and the measurement', () => {
    const inputs = real();
    const expected = renderCoverageDocument(inputs.registry, evaluateCoverage(inputs));
    assert.equal(documentText(), expected, 'run: node scripts/validation/ppwr-coverage-doc.mjs');
  });

  test('says at the top what coverage is not', () => {
    const text = documentText();
    const top = text.slice(0, 2500);
    assert.match(top, /describes the product, not the compliance/u);
    assert.match(top, /draft/u);
    assert.match(top, /without legal review/u);
    assert.match(top, /no warranty/iu);
    assert.match(top, /not legal advice/u);
  });

  test('has a row for every entry and the two ratios of the gate', () => {
    const inputs = real();
    const result = evaluateCoverage(inputs);
    const text = documentText();
    for (const item of [...inputs.registry.obligations, ...inputs.registry.nonObligations]) assert.ok(text.includes(item.id), item.id);
    const { checkableToday, includingAwaitingActs } = result.coverage;
    assert.ok(text.includes(`${checkableToday.numerator} of ${checkableToday.denominator}`));
    assert.ok(text.includes(`${includingAwaitingActs.numerator} of ${includingAwaitingActs.denominator}`));
  });

  test('changes when the register changes, so a stale document cannot pass', () => {
    const inputs = real();
    const before = renderCoverageDocument(inputs.registry, evaluateCoverage(inputs));
    const registry = clone(inputs.registry);
    registry.obligations[0].productDoes = 'Something else entirely.';
    assert.notEqual(renderCoverageDocument(registry, evaluateCoverage({ ...inputs, registry })), before);
  });

  test('the generator refuses to describe a register that the gate fails', () => {
    const inputs = real();
    const registry = clone(inputs.registry);
    overclaim(registry);
    assert.throws(() => renderCoverageDocument(registry, evaluateCoverage({ ...inputs, registry })), /finding/u);
  });
});

describe('the command line', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'ppwr-coverage-'));
  after(() => rmSync(scratch, { recursive: true, force: true }));
  const run = (script, args = []) => spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: 'utf8' });
  const registryPath = join(ROOT, 'scripts', 'validation', 'ppwr-obligations.json');

  test('prints the coverage with numerator and denominator and exits 0 on the real register', () => {
    const result = run(GATE);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^PPWR_COVERAGE_PASS obligations=\d+ covered=\d+ partial=\d+ not_covered=\d+ awaiting_act=\d+ outside_software=\d+ non_obligations=\d+ coverage_checkable_today=\d+\/\d+ \(\d+\.\d%\) coverage_including_awaiting_acts=\d+\/\d+ \(\d+\.\d%\) checked_by_rule=\d+ recorded_without_rule=\d+$/mu);
  });

  test('exits 1, names the finding and still prints the measured coverage on a register that claims too much', () => {
    const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
    const target = overclaim(registry);
    const file = join(scratch, 'claims-too-much.json');
    writeFileSync(file, JSON.stringify(registry));
    const result = run(GATE, ['--registry', file]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /PPWR_COVERAGE_FAIL findings=\d+/u);
    assert.ok(result.stderr.includes(target.id));
    assert.match(result.stderr, /PPWR_COVERAGE_MEASURED .*coverage_checkable_today=\d+\/\d+/u);
    assert.doesNotMatch(result.stdout, /PPWR_COVERAGE_PASS/u);
  });

  test('exits 1 on a register that is not JSON and on one that does not exist', () => {
    const file = join(scratch, 'broken.json');
    writeFileSync(file, '{ not json');
    assert.equal(run(GATE, ['--registry', file]).status, 1);
    const missing = run(GATE, ['--registry', join(scratch, 'absent.json')]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /INPUT_UNREADABLE/u);
  });

  test('exits 1 when the migrations cannot be read, instead of passing on an empty schema', () => {
    const result = run(GATE, ['--migrations', join(scratch, 'no-migrations')]);
    assert.equal(result.status, 1);
  });

  test('exits 2 on an unknown argument', () => {
    assert.equal(run(GATE, ['--nonsense']).status, 2);
  });

  test('the document check exits 0 on the committed document and 1 on a register that differs from it', () => {
    assert.equal(run(DOC, ['--check']).status, 0);
    const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
    registry.obligations[0].productDoes = 'Something else entirely.';
    const file = join(scratch, 'differs.json');
    writeFileSync(file, JSON.stringify(registry));
    const result = run(DOC, ['--check', '--registry', file]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /PPWR_COVERAGE_DOC_STALE/u);
  });

  test('the default rule package is the one a user receives, and nothing else', () => {
    const paths = defaultRulePackagePaths();
    assert.equal(paths.length, 1);
    assert.match(paths[0], /docs[\\/]examples[\\/]ppwr-k1-rule-package-2\.json$/u);
  });

  test('the rules of the register are in the shipped package: removing the rules of any covered entry from it is detected, entry by entry', () => {
    const inputs = real();
    const covered = inputs.registry.obligations.filter((item) => item.status === 'COVERED' && (item.required?.ruleIds ?? []).length > 0);
    assert.ok(covered.length >= 60, `entries with rules: ${covered.length}`);
    assert.deepEqual(codes(evaluateCoverage(inputs)), [], 'control: the untouched package passes');
    for (const item of covered) {
      const gone = new Set(item.required.ruleIds);
      const stripped = { ...inputs, rulePackage: inputs.rulePackage.map((pack) => ({ ...pack, rules: pack.rules.filter((rule) => !gone.has(rule.ruleId)) })) };
      const result = evaluateCoverage(stripped);
      assert.ok(result.findings.some((finding) => finding.id === item.id), `${item.id}: the removal of its rules is not reported`);
      assert.ok(result.coverage.checkableToday.numerator < 73, `${item.id}: the entry stayed covered`);
    }
  });
});

describe('the numbers the texts of 2.0.0 state are the numbers the gate measures', () => {
  // One pattern per language; each captures: covered, checkable today, covered, with awaited acts, covered, checked by a rule, recorded without a rule.
  const SENTENCES = {
    en: /(\d+) of the (\d+) duties that can be covered today, and for (\d+) of (\d+) including[^.]*\. Of the (\d+), (\d+) are judged by a rule; for (\d+) there is no rule/u,
    pl: /(\d+) z (\d+) obowiązków, które da się dziś pokryć, oraz dla (\d+) ze (\d+) łącznie[^.]*\. Z tych (\d+) obowiązków (\d+) ocenia reguła; dla (\d+) reguły nie ma/u,
    de: /(\d+) von (\d+) heute abdeckbaren Pflichten (?:einen Platz )?und für (\d+) von (\d+) einschließlich[^.]*\. Von den (\d+) beurteilt bei (\d+) eine Regel; für (\d+) gibt es keine Regel/u,
  };
  const FILES = [
    ['en', 'apps/web/src/site-sections.js', 'Checks and what they are not'],
    ['pl', 'apps/web/src/site-sections.js', 'Sprawdzenia i czym nie są'],
    ['de', 'apps/web/src/site-sections.js', 'Prüfungen und was sie nicht sind'],
    ['en', 'apps/web/src/docs-content.js', 'A place in the product for'],
    ['pl', 'apps/web/src/docs-content-pl-more.js', 'Miejsce w produkcie dla'],
    ['de', 'apps/web/src/docs-content-de-more.js', 'Ein Platz im Produkt für'],
  ];
  const measured = () => {
    const { coverage } = evaluateCoverage(real());
    return [coverage.checkableToday.numerator, coverage.checkableToday.denominator, coverage.includingAwaitingActs.numerator, coverage.includingAwaitingActs.denominator,
      coverage.checkedByRule.length + coverage.recordedWithoutRule.length, coverage.checkedByRule.length, coverage.recordedWithoutRule.length];
  };

  test('the split is part of the measurement: the covered duties are checked by a rule or recorded without one, and the two add up', () => {
    const { coverage, measured: counts } = evaluateCoverage(real());
    assert.equal(coverage.checkedByRule.length + coverage.recordedWithoutRule.length, counts.COVERED);
    assert.ok(coverage.recordedWithoutRule.every((item) => typeof item.reason === 'string' && item.reason.length > 0), 'every duty without a rule says why');
  });

  for (const [language, file, marker] of FILES) {
    test(`${language}: ${file} states the measured numbers`, () => {
      const text = readFileSync(join(ROOT, file), 'utf8');
      const start = text.indexOf(marker);
      assert.ok(start >= 0, `marker not found: ${marker}`);
      const found = SENTENCES[language].exec(text.slice(start));
      assert.ok(found, `the sentence of ${language} is not in the expected form`);
      assert.deepEqual(found.slice(1, 8).map(Number), measured());
    });
  }

  test('negative control: a text with another number does not match the measurement', () => {
    const wrong = SENTENCES.en.exec('place for 72 of the 73 duties that can be covered today, and for 72 of 104 including acts. Of the 72, 61 are judged by a rule; for 12 there is no rule');
    assert.notDeepEqual(wrong.slice(1, 8).map(Number), measured());
  });
});

describe('the subject of a rule', () => {
  const moved = (inputs, kind = 'operator_market') => {
    inputs.rulePackage.rules.push(rule('RULE-A', 60, '1', { version: '2.0.0', subjectKind: kind, requiredEvidence: ['WIDGET_DECLARATION'] }));
  };
  const stated = (inputs, kind = 'operator_market') => { entry(inputs, 'PPWR-A60-1').ruleSubjects = { 'RULE-A': kind }; };

  test('positive control: a rule that moved to another subject and an entry that says so produce no finding', () => {
    assert.deepEqual(codes(broken((inputs) => { moved(inputs); stated(inputs); })), []);
  });

  test('the package states a subject the entry does not: RULE_SUBJECT_MISMATCH', () => {
    assert.ok(codes(broken((inputs) => { moved(inputs); })).includes('RULE_SUBJECT_MISMATCH'));
  });

  test('the entry states a subject the package does not give: RULE_SUBJECT_MISMATCH', () => {
    assert.ok(codes(broken((inputs) => { stated(inputs); })).includes('RULE_SUBJECT_MISMATCH'));
  });

  test('a different subject than the package states: RULE_SUBJECT_MISMATCH', () => {
    assert.ok(codes(broken((inputs) => { moved(inputs); stated(inputs, 'operator_market_year'); })).includes('RULE_SUBJECT_MISMATCH'));
  });

  test('a rule that moved needs a unit test that names it: an integration test or no test is not enough', () => {
    assert.ok(codes(broken((inputs) => { moved(inputs); stated(inputs); entry(inputs, 'PPWR-A60-1').required.tests = [{ file: 'apps/api/test/widgets.integration.test.mjs', mentions: ['RULE-A'] }]; })).includes('RULE_SUBJECT_CHANGE_WITHOUT_TEST'));
    assert.ok(codes(broken((inputs) => { moved(inputs); stated(inputs); entry(inputs, 'PPWR-A60-1').required.tests = [{ file: TEST_FILE, mentions: ['widgets'] }]; })).includes('RULE_SUBJECT_CHANGE_WITHOUT_TEST'));
  });

  test('a subject that is not a kind, the default kind written out, a rule the entry does not list, and a value that is not an object are refused', () => {
    assert.ok(codes(broken((inputs) => { moved(inputs); stated(inputs, 'warehouse'); })).includes('RULE_SUBJECT_INVALID'));
    assert.ok(codes(broken((inputs) => { stated(inputs, 'packaging'); })).includes('RULE_SUBJECT_INVALID'));
    assert.ok(codes(broken((inputs) => { entry(inputs, 'PPWR-A60-1').ruleSubjects = { 'RULE-GHOST': 'operator' }; })).includes('RULE_SUBJECT_STALE'));
    assert.ok(codes(broken((inputs) => { entry(inputs, 'PPWR-A60-1').ruleSubjects = ['operator']; })).includes('RULE_SUBJECT_INVALID'));
  });

  test('the index reads the subject of every version, and a rule that states none is about a packaging', () => {
    const inputs = passing();
    moved(inputs);
    const index = indexRulePackage(inputs.rulePackage);
    assert.equal(index.byId.get('RULE-A').latest.subjectKind, 'operator_market');
    assert.deepEqual([...index.byId.get('RULE-A').subjectKinds].sort(), ['operator_market', 'packaging']);
    assert.equal(index.byId.get('RULE-FACT').latest.subjectKind, 'packaging');
  });

  test('the real register: every rule of a subject other than a packaging is stated by its entry, and the gate passes', () => {
    const inputs = loadInputs();
    const stated = inputs.registry.obligations.filter((item) => item.ruleSubjects);
    assert.equal(stated.length, 15, 'the register states the subjects of the producer, market and plant rules');
    const kindsOf = (id) => Object.values(inputs.registry.obligations.find((item) => item.id === id).ruleSubjects);
    for (const id of ['PPWR-A25-1', 'PPWR-A09-1', 'PPWR-A26-1']) assert.deepEqual(kindsOf(id), ['packaging_market'], id);
    for (const id of ['PPWR-A07-1', 'PPWR-A07-2']) assert.deepEqual(kindsOf(id), ['plant_year', 'plant_year', 'plant_year', 'plant_year'], id);
    assert.deepEqual(codes(evaluateCoverage(inputs)), []);
    // control: the same register with one subject removed fails
    const changed = { ...inputs, registry: clone(inputs.registry) };
    delete changed.registry.obligations.find((item) => item.ruleSubjects).ruleSubjects;
    assert.ok(codes(evaluateCoverage(changed)).includes('RULE_SUBJECT_MISMATCH'));
  });
});
