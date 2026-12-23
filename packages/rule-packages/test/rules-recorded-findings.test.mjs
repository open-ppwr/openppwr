// A recorded finding must not disappear behind a missing file, a missing review or a record that is incomplete elsewhere.
//
// The engine answers UNKNOWN when a required input OR a required evidence file is missing, before it compares any check. A rule that
// requires a file therefore cannot show a violation the operator has already recorded. This file covers the rules that read such a fact on
// its own (no file, no review), and the corrected versions of rules whose text or verdict hid one.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';
import { validateRulePackage } from '../src/index.mjs';
import { computeEnvironmentalClaims, computeHeavyMetals, computeSubstancesAssessmentContent, computeAuthorityRequests } from '../../packaging-master/src/index.mjs';
import { computeHeavyMetalsLimitSatisfied } from '../../packaging-master/src/derogations.mjs';
import { computeMinimisationShortfalls, MINIMISATION_CRITERIA, computeMinimisation, minimisationInputs } from '../../packaging-master/src/minimisation.mjs';
import { computeMinimisationDocumentation, documentationInputs } from '../../packaging-master/src/documentation-sections.mjs';
import { computeImporterRetention } from '../../packaging-master/src/obligation-records.mjs';

const pack = validateRulePackage(JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url)), 'utf8')));
const rule = (id, version) => pack.rules.find((r) => r.ruleId === id && r.version === version);
const engine = (r) => ({
  id: r.ruleId, version: r.version, sourceReference: r.sourceReference, publicationDate: r.publicationDate, effectiveFrom: r.effectiveFrom,
  effectiveTo: r.effectiveTo, status: r.lifecycleStatus, reviewerStatus: r.reviewerStatus, requiredInputs: r.requiredInputs,
  requiredEvidence: r.requiredEvidence, applicability: r.applicability, checks: r.checks,
});
const AT = new Date('2031-03-01T12:00:00.000Z');
const run = (id, version, input, { files = false } = {}) => {
  const r = rule(id, version);
  assert.ok(r, `${id}@${version} exists`);
  return evaluateRuleForPackaging({
    assessmentId: 'recorded', rule: engine(r), input: { packagingType: 'sales', country: 'PL', ...input }, at: AT,
    evidence: files ? r.requiredEvidence.map((type, i) => ({ id: `e${i}`, type, status: 'accepted', scanStatus: 'clean', expired: false })) : [],
  }).outcome;
};

// ---- Article 14 ------------------------------------------------------------------------------------------------------------------------

test('Article 14: a claim recorded as not beyond the minimum is FAIL without a file and without a reviewed register; the file-bound rule stays UNKNOWN', () => {
  const unreviewed = computeEnvironmentalClaims({ claims: [{ id: 'c', declaredBeyondMinimum: false, scope: 'packaging_unit', createdAt: '2030-01-01' }], reviews: [], changes: [] });
  assert.equal(unreviewed.claimCount, null, 'the register is not reviewed');
  assert.equal(unreviewed.standingClaimCount, 1);
  assert.equal(unreviewed.declaredNotBeyondMinimumCount, 1);
  const input = { 'derived.environmentalClaimsStandingCount': unreviewed.standingClaimCount, 'derived.environmentalClaimsDeclaredNotBeyondMinimumCount': unreviewed.declaredNotBeyondMinimumCount };
  assert.equal(run('PPWR-K1-A14-CLAIM-DECLARED-NOT-BEYOND-MINIMUM', '1.0.0', input), 'FAIL');
  assert.equal(run('PPWR-K1-A14-CLAIM-BEYOND-MINIMUM', '2.1.0', { 'derived.environmentalClaimCount': unreviewed.claimCount, 'derived.environmentalClaimsNotBeyondMinimumCount': unreviewed.notBeyondMinimumCount }), 'UNKNOWN', 'control: the file-bound rule hides it');
});

test('Article 14: beyond the minimum is PASS, no claim at all is NOT_APPLICABLE, a claim with no statement on the point is not a statement', () => {
  const rows = (declared) => computeEnvironmentalClaims({ claims: [{ id: 'c', declaredBeyondMinimum: declared, createdAt: '2030-01-01' }] });
  const figures = (c) => ({ 'derived.environmentalClaimsStandingCount': c.standingClaimCount, 'derived.environmentalClaimsDeclaredNotBeyondMinimumCount': c.declaredNotBeyondMinimumCount });
  assert.equal(run('PPWR-K1-A14-CLAIM-DECLARED-NOT-BEYOND-MINIMUM', '1.0.0', figures(rows(true))), 'PASS');
  assert.equal(run('PPWR-K1-A14-CLAIM-DECLARED-NOT-BEYOND-MINIMUM', '1.0.0', figures(rows(null))), 'UNKNOWN', 'a claim with no statement is not a statement that it stays within the minimum');
  assert.equal(run('PPWR-K1-A14-CLAIM-DECLARED-NOT-BEYOND-MINIMUM', '1.0.0', figures(computeEnvironmentalClaims({ claims: [{ id: 'a', declaredBeyondMinimum: false, createdAt: '2030-01-01' }, { id: 'b', declaredBeyondMinimum: null, createdAt: '2030-01-01' }] }))), 'FAIL', 'a recorded statement outweighs an empty field');
  assert.equal(run('PPWR-K1-A14-CLAIM-DECLARED-NOT-BEYOND-MINIMUM', '1.0.0', figures(computeEnvironmentalClaims({ claims: [] }))), 'NOT_APPLICABLE');
  assert.equal(run('PPWR-K1-A14-CLAIM-DECLARED-NOT-BEYOND-MINIMUM', '1.0.0', {}), 'UNKNOWN', 'no figure, no verdict');
});

// ---- Article 10 and Annex IV -----------------------------------------------------------------------------------------------------------

const criterion = (name, over = {}) => ({
  id: `k-${name}`, criterion: name, designRequirementDescription: 'x', identificationMethodDescription: 'y', reasonsDescription: 'z',
  reductionOpportunitiesInvestigated: true, reliesOnMaterialSubstitutionOnly: false, statedOn: '2030-02-01', ...over,
});
const allCriteria = (over = {}) => MINIMISATION_CRITERIA.map((name) => criterion(name, over));
const assessment = (over = {}) => ({
  id: 'a', assessedOn: '2030-03-01', minimumWeightG: 10, minimumVolumeCm3: 100, calculationDescription: 'c', batchVariationDescription: 'b',
  assessmentMethodDescription: 'm', testResultsDescription: 't', evidenceId: null, ...over,
});

test('Annex IV: not investigated, or substitution alone, is counted from the criteria without a file and beside gaps in the other criteria', () => {
  const a = assessment();
  assert.deepEqual(computeMinimisationShortfalls({ assessment: a, criteria: allCriteria(), at: AT }), { reductionNotInvestigatedCount: 0, materialSubstitutionOnlyCount: 0 });
  const one = [criterion('logistics', { reductionOpportunitiesInvestigated: false, reliesOnMaterialSubstitutionOnly: true })];
  assert.deepEqual(computeMinimisationShortfalls({ assessment: a, criteria: one, at: AT }), { reductionNotInvestigatedCount: 1, materialSubstitutionOnlyCount: 1 }, 'seven criteria are missing and the statement still counts');
  assert.deepEqual(computeMinimisationShortfalls({ assessment: a, criteria: [criterion('logistics')], at: AT }), { reductionNotInvestigatedCount: null, materialSubstitutionOnlyCount: null }, 'a gap with no statement is not a finding');
  assert.deepEqual(computeMinimisationShortfalls({ assessment: assessment({ assessedOn: '2031-06-01' }), criteria: one, at: AT }), { reductionNotInvestigatedCount: null, materialSubstitutionOnlyCount: null }, 'an assessment dated after the day is not a statement about it');
  assert.deepEqual(computeMinimisationShortfalls({ assessment: a, criteria: [criterion('logistics', { reductionOpportunitiesInvestigated: false, statedOn: '2032-01-01' })], at: AT }).reductionNotInvestigatedCount, null, 'a criterion statement dated after the day is not counted');
  assert.equal(minimisationInputs(computeMinimisation({ assessment: a, criteria: one, at: AT }))['derived.minimisationReductionNotInvestigatedCount'], 1);
});

test('Article 10: both Annex IV statements are FAIL with no file; the file-bound completeness rule stays UNKNOWN; complete criteria are PASS; none recorded is UNKNOWN', () => {
  const a = assessment();
  const inputs = (criteria) => minimisationInputs(computeMinimisation({ assessment: a, criteria, at: AT }));
  const bad = inputs([criterion('logistics', { reductionOpportunitiesInvestigated: false, reliesOnMaterialSubstitutionOnly: true })]);
  assert.equal(run('PPWR-ART10-1-REDUCTION-OPPORTUNITIES-INVESTIGATED', '1.0.0', bad), 'FAIL');
  assert.equal(run('PPWR-ART10-1-NOT-MATERIAL-SUBSTITUTION-ONLY', '1.0.0', bad), 'FAIL');
  assert.equal(run('PPWR-ART10-1-MINIMISATION-ASSESSMENT-COMPLETE', '1.0.0', bad), 'UNKNOWN', 'control: the file-bound rule hides it');
  const good = inputs(allCriteria());
  assert.equal(run('PPWR-ART10-1-REDUCTION-OPPORTUNITIES-INVESTIGATED', '1.0.0', good), 'PASS');
  assert.equal(run('PPWR-ART10-1-NOT-MATERIAL-SUBSTITUTION-ONLY', '1.0.0', good), 'PASS');
  assert.equal(run('PPWR-ART10-1-REDUCTION-OPPORTUNITIES-INVESTIGATED', '1.0.0', inputs([])), 'UNKNOWN');
  assert.equal(run('PPWR-ART10-1-REDUCTION-OPPORTUNITIES-INVESTIGATED', '1.0.0', inputs([criterion('logistics')])), 'UNKNOWN', 'one criterion recorded, seven not: not a pass');
  // Dated 2030: before the date the rule is not in force (the engine is given the day through `at`; selection is the caller's, tested elsewhere).
  assert.equal(rule('PPWR-ART10-1-REDUCTION-OPPORTUNITIES-INVESTIGATED', '1.0.0').effectiveFrom, '2030-01-01');
});

test('Article 10(4): documentation complete beside a recorded Annex IV shortfall is UNKNOWN in 1.1.0 and PASS in 1.0.0; without a shortfall both pass', () => {
  const docInputs = (criteria) => documentationInputs({
    minimisation: computeMinimisationDocumentation({ assessment: assessment(), criteria, at: AT }),
    reuseConditions: { complete: null, elements: [] }, claims: { complete: null, elements: [], claimCount: 0 }, reuseSystem: { complete: null, elements: [] },
  });
  const shortfall = docInputs(allCriteria({ reliesOnMaterialSubstitutionOnly: true }));
  assert.equal(shortfall['derived.minimisationDocumentationComplete'], true);
  assert.equal(shortfall['derived.minimisationDocumentationWithoutShortfall'], null);
  assert.deepEqual(shortfall['derived.minimisationDocumentationMissing'], ['annex_iv_shortfall_recorded']);
  assert.equal(run('PPWR-ART10-4-MINIMISATION-DOCUMENTED', '1.0.0', shortfall), 'PASS', 'the old version is unchanged and passes');
  assert.equal(run('PPWR-ART10-4-MINIMISATION-DOCUMENTED', '1.1.0', shortfall), 'UNKNOWN', 'the new version never passes beside the statement');
  const clean = docInputs(allCriteria());
  assert.equal(run('PPWR-ART10-4-MINIMISATION-DOCUMENTED', '1.1.0', clean), 'PASS');
  const notInvestigated = docInputs(allCriteria({ reductionOpportunitiesInvestigated: false }));
  assert.equal(run('PPWR-ART10-4-MINIMISATION-DOCUMENTED', '1.1.0', notInvestigated), 'UNKNOWN');
  assert.equal(run('PPWR-ART10-4-MINIMISATION-DOCUMENTED', '1.1.0', docInputs([])), 'UNKNOWN', 'an incomplete record stays open');
});

// ---- Texts of 11(3) and 26(2) ----------------------------------------------------------------------------------------------------------

test('11(3) and 26(2) 1.1.0 no longer describe a condition the code does not have; 1.0.0 is unchanged', () => {
  for (const id of ['PPWR-ART11-3-REUSE-COMPLIANCE-DEMONSTRATED', 'PPWR-ART26-2-SYSTEM-DESCRIPTION-IN-DOCUMENTATION']) {
    const old = rule(id, '1.0.0');
    const next = rule(id, '1.1.0');
    assert.match(old.sourceReference, /unless (another recorded condition already lacks its file|a stated one already lacks its description)/u, 'the old text is kept as released');
    assert.doesNotMatch(next.sourceReference, /unless (another recorded condition|a stated one)/u, id);
    assert.match(next.sourceReference, /never gives FAIL/u, id);
    for (const key of ['requiredInputs', 'requiredEvidence', 'applicability', 'checks', 'effectiveFrom']) assert.deepEqual(next[key], old[key], `${id} ${key}`);
  }
});

// ---- Article 18(7) ---------------------------------------------------------------------------------------------------------------------

test('18(7) 1.1.0: after every keeping period has ended the rule is NOT_APPLICABLE, not PASS; an active duty is judged as before', () => {
  const ended = { id: 'r', importerOperatorId: 'I', declarationCopyHeld: false, documentationAccessEnsured: false, keptUntil: '2031-01-01', retainUntil: '2031-02-01' };
  const active = { ...ended, retainUntil: '2035-01-01', keptUntil: '2035-01-01' };
  const figures = (records, importerIds = ['I']) => {
    const out = computeImporterRetention({ importerIds, records, at: AT });
    return { 'derived.importerRetentionActiveCount': out.activeCount, 'derived.importerRetentionObserved': out.observed };
  };
  assert.equal(run('PPWR-ART18-7-IMPORTER-RETENTION-RECORDED', '1.1.0', figures([ended])), 'NOT_APPLICABLE');
  assert.equal(run('PPWR-ART18-7-IMPORTER-RETENTION-RECORDED', '1.0.0', { 'derived.importerRetentionImporterCount': 1, 'derived.importerRetentionObserved': computeImporterRetention({ importerIds: ['I'], records: [ended], at: AT }).observed }), 'PASS', 'control: 1.0.0 passes after the period');
  assert.equal(run('PPWR-ART18-7-IMPORTER-RETENTION-RECORDED', '1.1.0', figures([active])), 'FAIL', 'a copy not held during the period is still a violation');
  assert.equal(run('PPWR-ART18-7-IMPORTER-RETENTION-RECORDED', '1.1.0', figures([], ['I'])), 'UNKNOWN', 'no record: the duty is in force and nothing is recorded');
  assert.equal(run('PPWR-ART18-7-IMPORTER-RETENTION-RECORDED', '1.1.0', figures([], [])), 'NOT_APPLICABLE', 'no importer linked');
  assert.equal(run('PPWR-ART18-7-IMPORTER-RETENTION-RECORDED', '1.1.0', figures([ended, { ...active, id: 's', importerOperatorId: 'J' }], ['I', 'J'])), 'FAIL', 'one importer ended, one still bound and not holding the copy');
  assert.equal(computeImporterRetention({ importerIds: ['I'], records: [ended] }).activeCount, 1, 'without a day nothing has ended');
});

// ---- Heavy metals, O1 ------------------------------------------------------------------------------------------------------------------

test('heavy metals: lead 5000 mg/kg in one component and an unusable result in another keeps the exceedance; the file-bound rule is UNKNOWN and the recorded-fact rule is FAIL', () => {
  const metal = (componentId, name, value, over = {}) => ({ id: `${componentId}-${name}`, componentId, metal: name, value, valueUnit: 'mg/kg', valueQualifier: 'measured', ...over });
  const results = [
    metal('C', 'lead', 5000), metal('C', 'cadmium', 1), metal('C', 'mercury', 1), metal('C', 'hexavalent_chromium', 1),
    metal('D', 'lead', 1, { valueUnit: 'furlong' }), metal('D', 'cadmium', 1), metal('D', 'mercury', 1), metal('D', 'hexavalent_chromium', 1),
  ];
  const figures = computeHeavyMetals({ componentIds: ['C', 'D'], results, at: AT });
  assert.equal(figures.sumMgPerKg, null);
  assert.equal(figures.indeterminateReason, 'result_unusable');
  assert.equal(figures.exceedsLimit, true, 'the exceedance is a fact although one result cannot be used');
  assert.deepEqual(figures.missing, ['D:lead']);
  const order = computeHeavyMetals({ componentIds: ['D', 'C'], results, at: AT });
  assert.equal(order.exceedsLimit, true, 'the order of the components does not matter');
  const control = computeHeavyMetals({ componentIds: ['C', 'D'], results: results.map((row) => (row.id === 'D-lead' ? { ...row, valueUnit: 'mg/kg' } : row)), at: AT });
  assert.equal(control.exceedsLimit, true);
  assert.equal(computeHeavyMetals({ componentIds: ['C', 'D'], results: results.map((row) => (row.componentId === 'C' && row.metal === 'lead' ? { ...row, value: 5 } : row)), at: AT }).exceedsLimit, null, 'nothing exceeds: stays open');
  const satisfied = computeHeavyMetalsLimitSatisfied({ sumMgPerKg: figures.sumMgPerKg, exceedsLimit: figures.exceedsLimit, crystalEnforceable: true });
  assert.equal(satisfied, false);
  assert.equal(run('PPWR-K1-A5-4-HEAVY-METALS', '3.0.0', { 'derived.heavyMetalsLimitSatisfied': satisfied }), 'UNKNOWN', 'control: no declaration file, no verdict');
  assert.equal(run('PPWR-K1-A5-4-HEAVY-METALS', '3.0.0', { 'derived.heavyMetalsLimitSatisfied': satisfied }, { files: true }), 'FAIL');
  assert.equal(run('PPWR-K1-A5-4-HEAVY-METALS-EXCEEDANCE-RECORDED', '1.0.0', { 'derived.heavyMetalsLimitSatisfied': satisfied }), 'FAIL');
  assert.equal(run('PPWR-K1-A5-4-HEAVY-METALS-EXCEEDANCE-RECORDED', '1.0.0', { 'derived.heavyMetalsLimitSatisfied': true }), 'NOT_APPLICABLE');
  assert.equal(run('PPWR-K1-A5-4-HEAVY-METALS-EXCEEDANCE-RECORDED', '1.0.0', {}), 'UNKNOWN');
});

// ---- PFAS, Article 16(1), Article 5(1) -------------------------------------------------------------------------------------------------

test('recorded laboratory figures at or above the PFAS limits are FAIL with no declaration file, below are NOT_APPLICABLE, unknown is UNKNOWN', () => {
  for (const [id, input, limit, bound] of [
    ['PPWR-K1-A5-5A-PFAS-SINGLE', 'derived.pfasSingleMaxPpb', 25, 'PPWR-K1-A5-5A-PFAS-SINGLE-AT-OR-ABOVE-LIMIT-RECORDED'],
    ['PPWR-K1-A5-5B-PFAS-SUM', 'derived.pfasTargetedSumPpb', 250, 'PPWR-K1-A5-5B-PFAS-SUM-AT-OR-ABOVE-LIMIT-RECORDED'],
    ['PPWR-K1-A5-5C-PFAS-TOTAL', 'derived.pfasTotalPpm', 50, 'PPWR-K1-A5-5C-PFAS-TOTAL-AT-OR-ABOVE-LIMIT-RECORDED'],
  ]) {
    assert.equal(run(id, '2.0.0', { 'substances.foodContact': true, [input]: limit }), 'UNKNOWN', `${id}: control, no file`);
    assert.equal(run(bound, '1.0.0', { [input]: limit }), 'FAIL', `${bound} at the limit`);
    assert.equal(run(bound, '1.0.0', { [input]: limit + 1 }), 'FAIL');
    assert.equal(run(bound, '1.0.0', { [input]: limit - 1 }), 'NOT_APPLICABLE', `${bound} below`);
    assert.equal(run(bound, '1.0.0', {}), 'UNKNOWN', `${bound} unknown`);
  }
});

test('Article 16(1) and 5(1): a recorded refusal or a recorded defect is FAIL with no file; accepted is NOT_APPLICABLE', () => {
  assert.equal(run('PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED', '1.0.0', { 'derived.supplierInformationProvided': false }), 'UNKNOWN', 'control');
  assert.equal(run('PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT', '1.0.0', { 'derived.substancesAssessmentRecorded': false }), 'UNKNOWN', 'control');
  assert.equal(run('PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED', '1.0.0', { 'derived.substancesAssessmentContentComplete': false }), 'FAIL');
  assert.equal(run('PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED', '1.0.0', { 'derived.substancesAssessmentContentComplete': true }), 'NOT_APPLICABLE');
  assert.equal(run('PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED', '1.0.0', {}), 'UNKNOWN');
});

// ---- The whole package -----------------------------------------------------------------------------------------------------------------

// Every rule that requires an evidence file cannot show a violation the operator recorded while the file is missing. Each such rule (newest
// version) is either paired with a rule that reads the recorded fact alone, or is named here with the reason it needs no pair. A new rule
// that requires a file and appears in neither list fails this test.
const FILE_GATED = {
  'PPWR-K1-A5-4-HEAVY-METALS': 'PPWR-K1-A5-4-HEAVY-METALS-EXCEEDANCE-RECORDED',
  'PPWR-K1-A5-5A-PFAS-SINGLE': 'PPWR-K1-A5-5A-PFAS-SINGLE-AT-OR-ABOVE-LIMIT-RECORDED',
  'PPWR-K1-A5-5B-PFAS-SUM': 'PPWR-K1-A5-5B-PFAS-SUM-AT-OR-ABOVE-LIMIT-RECORDED',
  'PPWR-K1-A5-5C-PFAS-TOTAL': 'PPWR-K1-A5-5C-PFAS-TOTAL-AT-OR-ABOVE-LIMIT-RECORDED',
  'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM': 'PPWR-K1-A14-CLAIM-DECLARED-NOT-BEYOND-MINIMUM',
  'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT': 'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED',
  'PPWR-ART10-1-MINIMISATION-ASSESSMENT-COMPLETE': 'PPWR-ART10-1-REDUCTION-OPPORTUNITIES-INVESTIGATED',
};
const FILE_GATED_NO_PAIR_NEEDED = {
  'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED': 'a refused, infected or expired file is a state of the file, not a record that the supplier refused to provide the information; no register holds such a refusal, so no rule can read one',
  'PPWR-K1-A14-CLAIM-SCOPE-STATED': 'the scope is one of three fixed values or not stated; a claim with no scope is a gap, not a statement that violates the text',
};

test('every rule that requires a file has a rule that reads the recorded violation without one, or a stated reason why none is needed', () => {
  const newest = new Map();
  for (const r of pack.rules) if (!newest.has(r.ruleId) || newest.get(r.ruleId).version.localeCompare(r.version, undefined, { numeric: true }) < 0) newest.set(r.ruleId, r);
  const gated = [...newest.values()].filter((r) => r.requiredEvidence.length > 0).map((r) => r.ruleId).sort();
  const covered = [...Object.keys(FILE_GATED), ...Object.keys(FILE_GATED_NO_PAIR_NEEDED)].sort();
  assert.deepEqual(gated, covered, 'the rules that require a file are exactly the ones listed here');
  for (const [gate, pair] of Object.entries(FILE_GATED)) {
    const pairRule = newest.get(pair);
    assert.ok(pairRule, `${pair} exists`);
    assert.deepEqual(pairRule.requiredEvidence, [], `${pair} requires no file`);
    assert.ok(gate !== pair);
  }
});

test('the rule fix leaves every rule version released with 1.2.0 unchanged (new rules and new versions only)', () => {
  const released = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/rules-1.2.0.json', import.meta.url)), 'utf8'));
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package.json', import.meta.url)), 'utf8')).rules;
  for (const old of released) assert.deepEqual(raw.find((r) => r.ruleId === old.ruleId && r.version === old.version), old, `${old.ruleId}@${old.version}`);
});

test('Article 5(1): the defect rule reads the content of the assessment, never the state of its file', () => {
  const content = (assessments, items = []) => ({ 'derived.substancesAssessmentContentComplete': computeSubstancesAssessmentContent({ assessments, items, at: new Date('2030-06-01T00:00:00Z') }) });
  const identified = { id: 'a1', seq: 1, assessedOn: '2030-01-01', outcome: 'substances_identified', measuresDescription: '' };
  assert.equal(run('PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED', '1.0.0', content([identified])), 'FAIL', 'substances identified, none named, no measure');
  assert.equal(run('PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED', '1.0.0', content([{ ...identified, measuresDescription: 'm' }], [{ id: 'i', assessmentId: 'a1' }])), 'NOT_APPLICABLE');
  // A file in any state is not read: the same assessment with a complete content gives no finding, whatever happened to its file.
  assert.equal(run('PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED', '1.0.0', content([{ id: 'a2', seq: 1, assessedOn: '2030-01-01', outcome: 'none_identified', evidenceId: 'expired-file' }])), 'NOT_APPLICABLE');
  assert.equal(run('PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED', '1.0.0', content([])), 'UNKNOWN');
});

test('review R3: the released rules keep reading the calendar count; the new versions read the next working day and the supplier information', () => {
  const at = new Date('2026-07-01T00:00:00Z');
  const request = { id: 'r', receivedOn: '2026-06-03', responseDueOn: '2026-06-13' };
  const answered = computeAuthorityRequests({ requests: [request], responses: [{ requestId: 'r', respondedOn: '2026-06-15', completeness: 'complete' }], at });
  const old = { 'derived.authorityRequestCount': answered.count, 'derived.authorityRequestsAnsweredInTime': answered.inTime };
  const next = { 'derived.authorityRequestCount': answered.count, 'derived.authorityRequestsAnsweredByNextWorkingDay': answered.inTimeByNextWorkingDay };
  assert.equal(run('PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME', '1.1.0', old), 'FAIL', 'as released: the calendar count');
  assert.equal(run('PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME', '1.2.0', next), 'UNKNOWN');
  assert.equal(run('PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME', '1.2.0', { ...next, 'derived.authorityRequestsAnsweredByNextWorkingDay': false }), 'FAIL', 'a breach beyond the next working day is still a FAIL');
  assert.equal(run('PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME', '1.2.0', old), 'UNKNOWN', 'the new version does not read the old input');
  const retention = { 'derived.chainOfCustodyRetentionOfSupplierInformationObserved': false };
  assert.equal(run('PPWR-ART22-CHAIN-OF-CUSTODY-RETENTION', '1.1.0', retention), 'FAIL');
  assert.equal(run('PPWR-ART22-CHAIN-OF-CUSTODY-RETENTION', '1.1.0', { 'derived.chainOfCustodyRetentionObserved': false }), 'UNKNOWN');
  assert.equal(run('PPWR-ART22-CHAIN-OF-CUSTODY-RETENTION', '1.0.0', { 'derived.chainOfCustodyRetentionObserved': false }), 'FAIL', 'as released');
});

test('review R3: the new version of the Article 44(2) registration rule leaves no gap for a register recorded as not working; the released version keeps its reading', () => {
  const id = 'PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED';
  const outside = { 'derived.eprRegisterOperatingFirstMarketCount': 0, 'derived.eprRegisterOperatingRegistrationNumberMissingCount': 0 };
  assert.equal(run(id, '1.1.0', outside), 'NOT_APPLICABLE');
  assert.equal(run(id, '1.1.0', { 'derived.eprRegisterOperatingFirstMarketCount': null, 'derived.eprRegisterOperatingRegistrationNumberMissingCount': null }), 'UNKNOWN');
  assert.equal(run(id, '1.1.0', { 'derived.eprRegisterOperatingFirstMarketCount': 1, 'derived.eprRegisterOperatingRegistrationNumberMissingCount': null }), 'UNKNOWN');
  assert.equal(run(id, '1.1.0', { 'derived.eprRegisterOperatingFirstMarketCount': 1, 'derived.eprRegisterOperatingRegistrationNumberMissingCount': 0 }), 'PASS');
  assert.equal(run(id, '1.0.0', { 'derived.eprFirstMarketCount': 1, 'derived.eprFirstMarketRegistrationMissingCount': null }), 'UNKNOWN', 'as released');
});
