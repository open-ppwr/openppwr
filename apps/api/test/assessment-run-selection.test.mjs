import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CALENDAR_COUNT_INPUTS, CHANGE_MARGIN_SECONDS, CHUNK_SIZE, DATE_INDEPENDENT_INPUTS, INCREMENTAL_PAIRS_SQL, SNAPSHOT_MATCH_SQL, chunkKeys, createIncrementalPairFilter,
  describeRules, pairKey, ruleDependsOnDate, ruleInputNames, scopePackagingIds, scopeRuleIds, selectIncrementalPairs,
} from '../src/assessment-run-selection.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SERVICE = readFileSync(join(here, '..', 'src', 'assessment-service.mjs'), 'utf8');
const K1 = JSON.parse(readFileSync(join(here, '..', '..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));

// A bracket-aware scanner: the end of the expression that starts at `from` (a comma or closing bracket at depth 0).
function expressionEnd(source, from, stops) {
  let depth = 0;
  let quote = null;
  for (let index = from; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === '\\') index += 1; else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') { quote = char; continue; }
    if (char === '/' && source[index + 1] === '/') { index = source.indexOf('\n', index); if (index < 0) return source.length; continue; }
    if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) { if (depth === 0) return index; depth -= 1; }
    else if (depth === 0 && stops.includes(char)) return index;
  }
  return source.length;
}
const stripComments = (text) => text.replace(/\/\/[^\n]*/g, '');
export function inputExpression(source, name) {
  const marker = `'${name}':`;
  const bare = `\n        ${name}:`;
  let start = source.indexOf(marker);
  let length = marker.length;
  if (start < 0) { start = source.indexOf(bare); length = bare.length; }
  if (start < 0) return null;
  const from = start + length;
  return stripComments(source.slice(from, expressionEnd(source, from, [','])));
}
function declaration(source, identifier) {
  const match = new RegExp(`\\b(?:const|let)\\s+${identifier}\\s*=`, 'u').exec(source);
  if (!match) return null;
  const from = match.index + match[0].length;
  return stripComments(source.slice(from, expressionEnd(source, from, [';'])));
}
const CLOCK = /\bat\b|\batDay\b|Date\.now|new Date\(\)|\bnow\b|resultHistory|failingFindings|correctiveMeasure/u;
const rootIdentifiers = (expression) => [...new Set([...expression.matchAll(/(?<![.\w'])([A-Za-z_]\w*)/gu)].map((m) => m[1]))]
  .filter((id) => !['item', 'null', 'true', 'false', 'Number', 'Math', 'undefined', 'Boolean', 'String'].includes(id));

// Pinned hash of the normalized assignment of every independent input: when the text that assembles one changes, a person has to look
// at it again and re-pin it here, deciding whether it still reads no date.
const normalise = (text) => text.replace(/\s+/gu, ' ').trim();
const hash = (text) => createHash('sha256').update(normalise(text)).digest('hex').slice(0, 16);

test('every date independent input is assigned in the assessment service by an expression without a clock', () => {
  for (const name of DATE_INDEPENDENT_INPUTS) {
    const expression = inputExpression(SERVICE, name);
    assert.notEqual(expression, null, `${name} is not assigned in assessment-service.mjs`);
    assert.doesNotMatch(expression, CLOCK, `${name}: the assigning expression reads the evaluation date or a result history`);
    for (const identifier of rootIdentifiers(expression)) {
      const body = declaration(SERVICE, identifier);
      if (body !== null) assert.doesNotMatch(body, CLOCK, `${name}: ${identifier} is derived from the evaluation date or a result history`);
    }
  }
});

test('the scanner catches an input that starts to read the date (negative control)', () => {
  const mutated = SERVICE.replace("'derived.occupiedVolumeCm3': volume.occupiedVolumeCm3", "'derived.occupiedVolumeCm3': volume.occupiedVolumeCm3 + (at ? 0 : 1)");
  assert.notEqual(mutated, SERVICE, 'the mutation did not apply: the source changed shape, update the control');
  assert.match(inputExpression(mutated, 'derived.occupiedVolumeCm3'), CLOCK);
  const viaVariable = SERVICE.replace(/const volume = computeVolumeRelation\(\{/u, 'const volume = computeVolumeRelation({ at,');
  assert.notEqual(viaVariable, SERVICE);
  assert.match(declaration(viaVariable, 'volume'), CLOCK);
});

// Re-pin only after reading the changed assignment and deciding that it still reads no date and no history of results.
const PINNED_ASSIGNMENTS = {
 "packagingId": "b0e79df665826a67",
 "packagingType": "af98c359628e15c2",
 "country": "f922d6e03f204a7c",
 "markets": "00a0f4a880481120",
 "recycledContentPct": "64b2543c6a9ba7d3",
 "packagingLevel": "95e409f4d940bb6c",
 "reusable": "35482c5d98abb144",
 "massGrams": "02aaf1358d520e8e",
 "volumeCm3": "7a5ab9476283e729",
 "bom.totalMassGrams": "8a97be04786f8afb",
 "composition.childVolumeCm3": "6556e4af0e7dab4d",
 "composition.childCount": "a2072d71e7938964",
 "derived.massBalanceVarianceGrams": "c2a30ed603e1f30d",
 "derived.massBalanceVarianceRatio": "b76d3f1cf346f017",
 "derived.occupiedVolumeCm3": "5cd09cc84553c3d9",
 "derived.emptySpaceRatio": "a0c4e7c437d48431",
 "derived.containmentRatio": "f99e570148edaff5",
 "recycledContentBasis": "fb04a57fbf11f90e",
 "contactSensitivity": "91737c75ba87bf18",
 "bom.plasticMassGrams": "dd21b4a606af7294",
 "bom.recycledPlasticMassGrams": "ac85bd0905853c6f",
 "derived.recycledSharePlasticFromBom": "d3522f8a33d0a041",
 "derived.recycledShareDeclaredMinusComputed": "f9e00b6ea8146988",
 "derived.recycledShareDeviation": "92dce468881bf188",
 "derived.declarationDatedAfterLatestRequiredChange": "120884b20ef2b07c",
 "derived.recycledContentDutyApplies": "69fa9404fb3ab455",
 "derived.recycledContentCategory": "0a208a5ebbb9ec69",
 "derived.contactSensitivePackaging": "7949a706b6afbd7d",
 "derived.distributorAuthorityRequestCount": "431c6e33dbe6a73a",
 "derived.distributorAuthorityResponsesComplete": "ec6274362a36ef49",
 "derived.documentationRetentionObserved": "c87004631a5b11e8",
 "derived.technicalDocumentationComplete": "42295b85730059c7",
 "derived.euDeclarationSigned": "0931c2e90e79f6ea",
 "derived.reassessmentRequiredChangeCount": "7ce330b5d201c9c9",
 "derived.reassessmentLinkedAfterChange": "578d57fa3cad1fa0",
 "substances.foodContact": "0154614fa5b86d36",
 "claims.environmental.reviewed": "fbc4b6288a7494c6",
 "derived.environmentalClaimCount": "20648e0511f1e5b7",
 "derived.environmentalClaimsNotBeyondMinimumCount": "ad5913fbd163fdd9",
 "derived.environmentalClaimsMissingScopeCount": "39234be66abbb91d",
 "derived.environmentalClaimsStandingCount": "b0bd3be250830093",
 "derived.environmentalClaimsDeclaredNotBeyondMinimumCount": "9d692d8ff884bf31",
 "derived.identificationElementDeclared": "80441c2b1bf2b645"
};

test('the assignments of the independent inputs are pinned', () => {
  const pins = Object.fromEntries(DATE_INDEPENDENT_INPUTS.map((name) => [name, hash(inputExpression(SERVICE, name))]));
  if (process.env.OPENPPWR_PRINT_PINS) console.log(JSON.stringify(pins, null, 1));
  assert.deepEqual(pins, PINNED_ASSIGNMENTS);
});

test('a changed assignment is noticed by the pin (negative control)', () => {
  const mutated = SERVICE.replace("'derived.occupiedVolumeCm3': volume.occupiedVolumeCm3", "'derived.occupiedVolumeCm3': volume.occupiedVolumeCm3 + 1");
  assert.notEqual(mutated, SERVICE);
  assert.notEqual(hash(inputExpression(mutated, 'derived.occupiedVolumeCm3')), PINNED_ASSIGNMENTS['derived.occupiedVolumeCm3']);
});

test('inputs that read the date, or the history of results, are not on the list', () => {
  for (const name of ['derived.failingFindingCount', 'derived.correctiveMeasureCount', 'derived.supplierInformationProvided', 'derived.heavyMetalsLimitEnforceable']) {
    assert.ok(!DATE_INDEPENDENT_INPUTS.includes(name), name);
  }
  assert.equal(ruleDependsOnDate({ requiredInputs: ['massGrams', 'derived.somethingNew'], checks: [] }), true);
  assert.equal(ruleDependsOnDate({ requiredInputs: ['massGrams'], checks: [{ input: 'volumeCm3' }], applicability: { inputConditions: [{ input: 'country' }] } }), false);
  assert.equal(ruleDependsOnDate({ requiredInputs: ['massGrams'], checks: [{ input: 'volumeCm3' }], applicability: { inputConditions: [{ input: 'derived.eprRegistered' }] } }), true);
});

test('the K1 rule package: how many of its rules a pair-level skip can ever apply to', () => {
  const rules = K1.rules.map((rule) => ({ id: rule.ruleId ?? rule.id, version: rule.version, requiredInputs: rule.requiredInputs, requiredEvidence: rule.requiredEvidence, applicability: rule.applicability, checks: rule.checks }));
  const independent = rules.filter((rule) => !ruleDependsOnDate(rule));
  assert.equal(rules.length, 145);
  console.log(`K1: ${independent.length} of ${rules.length} rules are date independent`);
  assert.ok(independent.length > 0 && independent.length < rules.length);
  for (const rule of rules) assert.ok(ruleInputNames(rule).length >= 0);
});

test('chunks hold at most 25 packagings, sorted, with nothing lost or repeated', () => {
  const ids = Array.from({ length: 60 }, (_, index) => `PK-${String(60 - index).padStart(3, '0')}`);
  const chunks = chunkKeys(ids);
  assert.deepEqual(chunks.map((chunk) => chunk.length), [25, 25, 10]);
  assert.deepEqual(chunks.flat(), [...ids].sort());
  assert.equal(CHUNK_SIZE, 25);
  assert.deepEqual(chunkKeys([]), []);
});

test('the incremental selection SQL carries each of the six conditions', () => {
  for (const fragment of ['cur.recorded_at IS NULL', 'cur.rule_version <> r.version', 'r.date_dependent', 'assessment_input_changes', "c.packaging_id = ''",
    'packaging_composition', "r.effective_from > (cur.recorded_at AT TIME ZONE 'UTC')::date", 'r.effective_to', 'has_evidence', 'f.expires_at > cur.recorded_at']) {
    assert.ok(INCREMENTAL_PAIRS_SQL.includes(fragment), fragment);
  }
  assert.ok(CHANGE_MARGIN_SECONDS >= 60);
});

test('selectIncrementalPairs passes the packagings, the described rules, the instant and the margin', async () => {
  let call = null;
  const client = { query: async (sql, parameters) => { call = { sql, parameters }; return { rows: [{ packaging_id: 'P1', rule_id: 'R1' }] }; } };
  const rules = [{ id: 'R1', version: '1.0.0', requiredInputs: ['massGrams'], requiredEvidence: [], checks: [], effectiveFrom: '2026-01-01', effectiveTo: null }];
  const selected = await selectIncrementalPairs(client, { packagingIds: ['P1'], rules, at: new Date('2027-03-01T00:00:00Z') });
  assert.deepEqual([...selected], [pairKey('P1', 'R1')]);
  assert.deepEqual(call.parameters[0], ['P1']);
  assert.equal(JSON.parse(call.parameters[1])[0].date_dependent, false);
  assert.equal(call.parameters[2], '2027-03-01T00:00:00.000Z');
  assert.equal(call.parameters[3], CHANGE_MARGIN_SECONDS);
  assert.equal((await selectIncrementalPairs(client, { packagingIds: [], rules, at: new Date() })).size, 0);
  assert.equal(describeRules(rules)[0].has_evidence, false);
});

test('the dates of the selection are calendar days in UTC, as the evaluation reads them, not days of the session time zone', () => {
  assert.doesNotMatch(INCREMENTAL_PAIRS_SQL, /recorded_at::date|\$3::timestamptz::date/u);
  assert.equal((INCREMENTAL_PAIRS_SQL.match(/AT TIME ZONE 'UTC'/gu) || []).length, 3);
});

test('the calendar inputs the second gate leaves out are the ones the review freeze leaves out', () => {
  const dossier = readFileSync(join(here, '..', 'src', 'dossier-service.mjs'), 'utf8');
  const line = dossier.split('\n').find((text) => text.startsWith('const CALENDAR_COUNTS = new Set('));
  assert.ok(line, 'CALENDAR_COUNTS is no longer declared in dossier-service.mjs: update the drift guard');
  const names = [...line.matchAll(/'([^']+)'/gu)].map((match) => match[1]).sort();
  assert.deepEqual(names, [...CALENDAR_COUNT_INPUTS].sort());
  assert.match(SNAPSHOT_MATCH_SQL, /input_snapshot - \$3::text\[\]\) = \(\$4::jsonb - \$3::text\[\]/u);
});

test('scope helpers: no restriction is null, a list is sorted and unique', () => {
  assert.equal(scopeRuleIds({}), null);
  assert.equal(scopeRuleIds({ ruleIds: [] }), null);
  assert.deepEqual([...scopeRuleIds({ ruleIds: ['b', 'a', 'a'] })].sort(), ['a', 'b']);
  assert.equal(scopePackagingIds(undefined), null);
  assert.deepEqual(scopePackagingIds({ packagingIds: ['P2', 'P1', 'P2'] }), ['P1', 'P2']);
});

// --- the pair filter: both gates, against a client that answers each query by its text -------------------------------------
const RULES = [
  { id: 'R-A', version: '1.0.0', requiredInputs: ['massGrams'], requiredEvidence: [], checks: [], effectiveFrom: '2026-01-01', effectiveTo: null },
  { id: 'R-B', version: '1.0.0', requiredInputs: ['massGrams', 'derived.something'], requiredEvidence: [], checks: [], effectiveFrom: '2026-01-01', effectiveTo: null },
  { id: 'R-C', version: '1.0.0', requiredInputs: ['volumeCm3'], requiredEvidence: [], checks: [], effectiveFrom: '2026-01-01', effectiveTo: null },
];
function fakeClient({ selected = [], matched = [] } = {}) {
  const calls = [];
  return {
    calls,
    query: async (sql, parameters) => {
      calls.push({ sql, parameters });
      if (sql === INCREMENTAL_PAIRS_SQL) return { rows: selected.map(([packaging_id, rule_id]) => ({ packaging_id, rule_id })) };
      if (sql === SNAPSHOT_MATCH_SQL) return { rows: matched.map((rule_id) => ({ rule_id })) };
      throw new Error('unexpected query');
    },
  };
}
const at = new Date('2027-03-01T00:00:00Z');
const item = { id: 'P1' };
const evidenceFor = () => [];

test('the filter evaluates what the six conditions select, what is date dependent, and what no stored assessment matches', async () => {
  // R-B is date dependent by its input; R-A is selected by the six conditions; R-C is skipped by them.
  const client = fakeClient({ selected: [['P1', 'R-A'], ['P1', 'R-B']], matched: ['R-C'] });
  const filter = createIncrementalPairFilter({ client, packagingIds: ['P1'], at });
  const evaluate = await filter({ item, input: { massGrams: 5, volumeCm3: 1 }, rules: RULES, evidenceFor });
  assert.deepEqual([...evaluate].sort(), ['R-A', 'R-B']);
  assert.equal(client.calls.length, 2);
  const [, described] = client.calls[0].parameters;
  assert.equal(JSON.parse(described).find((rule) => rule.rule_id === 'R-B').date_dependent, true);
  assert.equal(JSON.parse(described).find((rule) => rule.rule_id === 'R-C').date_dependent, false);
  const gate = client.calls[1].parameters;
  assert.deepEqual(JSON.parse(gate[1]).map((entry) => entry.rule_id), ['R-C']);
  assert.deepEqual(gate[2], [...CALENDAR_COUNT_INPUTS]);
  assert.deepEqual(JSON.parse(gate[3]), { massGrams: 5, volumeCm3: 1 });
});

test('the second gate adds a pair the six conditions left out when its stored input is not the input now (negative control: without the gate it is skipped)', async () => {
  const client = fakeClient({ selected: [], matched: [] });
  const withGate = await createIncrementalPairFilter({ client, packagingIds: ['P1'], at })({ item, input: {}, rules: [RULES[2]], evidenceFor });
  assert.deepEqual([...withGate], ['R-C']);
  const without = await createIncrementalPairFilter({ client: fakeClient(), packagingIds: ['P1'], at, verifySnapshots: false })({ item, input: {}, rules: [RULES[2]], evidenceFor });
  assert.deepEqual([...without], [], 'the mutation: with the gate off, the pair is skipped');
});

test('the six conditions are decided once per chunk, and a chunk whose pairs are all selected asks nothing more', async () => {
  const client = fakeClient({ selected: [['P1', 'R-C'], ['P2', 'R-C']] });
  const filter = createIncrementalPairFilter({ client, packagingIds: ['P1', 'P2'], at });
  await filter({ item: { id: 'P1' }, input: {}, rules: [RULES[2]], evidenceFor });
  await filter({ item: { id: 'P2' }, input: {}, rules: [RULES[2]], evidenceFor });
  assert.equal(client.calls.length, 1);
});

test('weakening the selection is visible to the comparison: an input moved to the independent list makes its rule skippable (the mutation of the date list)', () => {
  const independent = new Set([...DATE_INDEPENDENT_INPUTS, 'derived.something']);
  assert.equal(ruleDependsOnDate(RULES[1]), true);
  assert.equal(ruleDependsOnDate(RULES[1], independent), false);
  assert.equal(describeRules([RULES[1]], independent)[0].date_dependent, false);
});
