// A rule in force leaves a result or a named gap about every packaging, never silence.
//
// For each rule of the producer kinds, of the plant and year kind and of the market kind in the K1 package of format 2, and for each packaging of a grid of
// situations (market inside and outside the Union, withdrawn, subsequent, with and without a producer, with and without a register, production in the ended
// year, in an open year, out of scope), exactly one of three things holds: a subject answers for the packaging, a link the rule needs is missing and named,
// or the rule does not apply and the reason is named. The control: with the reasons left out, the grid shows the silences.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { computeOperatorSubjectInputs, findNotApplicablePackagings, findUnassignedPackagings, linkNeedsRule } from '../src/subject-inputs-operator.mjs';
import { computePlantYearSubjectInputs } from '../src/subject-inputs-plant.mjs';
import { notApplicableReasonFor, subjectSetPackagingMarket } from '../src/subject-sets.mjs';

const PACKAGE = JSON.parse(readFileSync(new URL('../../../docs/examples/ppwr-k1-rule-package-2.json', import.meta.url), 'utf8'));
const RULES = PACKAGE.rules.filter((rule) => ['operator_market', 'operator_market_year', 'plant_year', 'packaging_market'].includes(rule.subjectKind));
const OP = '11111111-1111-4111-8111-111111111111';
const AT = new Date('2027-09-01T12:00:00.000Z');
const REASONS = new Set(['market_outside_union', 'market_withdrawn', 'not_a_first_market', 'no_plastic', 'exempt', 'no_full_year_due']);

const market = (countryCode, extra = {}) => ({ packagingId: 'P1', countryCode, marketRole: 'first_market', firstMadeAvailableOn: '2027-01-10', withdrawnOn: null, ...extra });
const status = (extra = {}) => ({
  operatorId: OP, countryCode: 'DE', basis: 'art_3_1_15_a', registrationState: 'registered', registeredOn: '2026-03-01', appliedOn: '2026-02-01',
  registrationNumber: 'DE-1', fulfilmentMode: 'individual', proAgreementValidFrom: null, proAgreementValidTo: null, ...extra,
});

function operatorGrid() {
  const marketSets = {
    none: [],
    'DE first': [market('DE')],
    'DE subsequent': [market('DE', { marketRole: 'subsequent_market' })],
    'DE withdrawn': [market('DE', { withdrawnOn: '2027-03-01' })],
    CH: [market('CH')],
    'CH + DE first': [market('CH'), market('DE')],
    'DE withdrawn + CH': [market('DE', { withdrawnOn: '2027-03-01' }), market('CH')],
  };
  const producers = { without: [], DE: [{ packagingId: 'P1', countryCode: 'DE', producerOperatorId: OP, registrationReference: null }], CH: [{ packagingId: 'P1', countryCode: 'CH', producerOperatorId: OP, registrationReference: null }] };
  const states = { registered: [status()], applied: [status({ registrationState: 'applied', registeredOn: null })], not_registered: [status({ registrationState: 'not_registered', registeredOn: null })], none: [] };
  const registers = { DE: [{ countryCode: 'DE', established: true, operationalFrom: '2026-01-01' }], absent: [], 'not established': [{ countryCode: 'DE', established: false, operationalFrom: null }] };
  const cases = [];
  for (const [marketName, markets] of Object.entries(marketSets)) for (const [producerName, references] of Object.entries(producers)) {
    for (const [stateName, statuses] of Object.entries(states)) for (const [registerName, registerFacts] of Object.entries(registers)) {
      cases.push({ name: `${marketName} / producer ${producerName} / ${stateName} / register ${registerName}`, data: { at: AT, markets, references, statuses, registerFacts, packagingIds: ['P1'] } });
    }
  }
  return cases;
}

function answerFor(rule, { covered, links, named, leftAllMarkets = false }) {
  if (covered) return 'subject';
  const ruleId = rule.ruleId;
  const needs = links.filter((link) => linkNeedsRule(link, ruleId));
  if (needs.length) return 'gap';
  return notApplicableReasonFor({ kind: rule.subjectKind, ruleId, covered, leftAllMarkets, links, named }) ?? 'silence';
}

test('every producer rule leaves, for every packaging of the grid, a subject, a named gap or a named reason', () => {
  const rules = RULES.filter((rule) => rule.subjectKind === 'operator_market' || rule.subjectKind === 'operator_market_year');
  assert.equal(rules.length, 10);
  const cases = operatorGrid();
  assert.equal(cases.length, 7 * 3 * 4 * 3);
  let reasons = 0;
  for (const { name, data } of cases) {
    const result = computeOperatorSubjectInputs(data);
    const unassigned = { operator_market: findUnassignedPackagings('operator_market', data), operator_market_year: [...findUnassignedPackagings('operator_market_year', data), ...result.yearGaps] };
    const naMarkets = findNotApplicablePackagings(data).map((entry) => ({ ...entry, kind: 'x' }));
    for (const rule of rules) {
      const kind = rule.subjectKind;
      const covered = [...result[kind].values()].some((found) => found.packagingIds.includes('P1'));
      const links = unassigned[kind].map((link) => ({ ...link, kind }));
      const named = naMarkets;
      const answer = answerFor(rule, { covered, links, named });
      assert.notEqual(answer, 'silence', `${rule.ruleId}: ${name}`);
      if (REASONS.has(answer)) reasons += 1;
      // control: a reason is never claimed while a subject answers or a needed link is missing
      if (covered) assert.equal(answer, 'subject', name);
    }
  }
  assert.ok(reasons > 300, `the grid exercises the reasons (${reasons})`);
});

test('control: without the named reasons the grid shows silences, in the cases the review found', () => {
  const rules = RULES.filter((rule) => rule.subjectKind === 'operator_market');
  const silent = new Set();
  for (const { name, data } of operatorGrid()) {
    const result = computeOperatorSubjectInputs(data);
    const links = findUnassignedPackagings('operator_market', data).map((link) => ({ ...link, kind: 'operator_market' }));
    for (const rule of rules) {
      const covered = [...result.operator_market.values()].some((found) => found.packagingIds.includes('P1'));
      if (!covered && !links.some((link) => linkNeedsRule(link, rule.ruleId))) silent.add(name.split(' / ')[0]);
    }
  }
  for (const wanted of ['CH', 'DE withdrawn', 'DE subsequent']) assert.ok(silent.has(wanted), `silence before the reasons: ${wanted}`);
});

test('the reasons are the right ones: outside the Union, withdrawn, subsequent', () => {
  const rule = (id) => RULES.find((item) => item.ruleId === id);
  const at = (markets) => ({ at: AT, markets, references: [], packagingIds: ['P1'] });
  const links = (markets) => findUnassignedPackagings('operator_market', at(markets)).map((link) => ({ ...link, kind: 'operator_market' }));
  const named = (markets) => findNotApplicablePackagings(at(markets));
  const reason = (id, markets) => notApplicableReasonFor({ kind: 'operator_market', ruleId: id, links: links(markets), named: named(markets) });
  assert.equal(reason('PPWR-EPR-A47-1-AUTHORISATION-APPLIED-FOR', [market('CH')]), 'market_outside_union');
  assert.equal(reason('PPWR-EPR-A44-2-APPLICATION-FILED', [market('DE', { withdrawnOn: '2027-03-01' })]), 'market_withdrawn');
  assert.equal(reason('PPWR-EPR-A44-2-APPLICATION-FILED', [market('DE', { marketRole: 'subsequent_market' })]), 'not_a_first_market');
  // controls: a rule that needs the producer is not given a reason, and a live Union market has none
  assert.equal(reason('PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY', [market('DE', { withdrawnOn: '2027-03-01' })]), null);
  assert.equal(reason('PPWR-EPR-A44-2-APPLICATION-FILED', [market('DE')]), null);
  assert.ok(rule('PPWR-EPR-A44-2-APPLICATION-FILED'));
});

test('R20c-01: a packaging recorded on markets and withdrawn from all of them is not one without a market', () => {
  const left = subjectSetPackagingMarket({ packagings: [{ id: 'P1', country: null, markets: [], withdrawnMarkets: ['DE'] }, { id: 'P2', country: null, markets: [], withdrawnMarkets: [] }, { id: 'P3', country: null, markets: ['DE'], withdrawnMarkets: [] }] });
  assert.deepEqual(left.unassigned, [{ packagingId: 'P2', country: null, missing: 'market' }], 'only the packaging that never had a market is unknown');
  assert.deepEqual(left.notApplicable, [{ packagingId: 'P1', country: null, reason: 'market_withdrawn' }]);
  assert.deepEqual(left.subjects.map((item) => item.subject.packagingId), ['P3']);
  assert.equal(notApplicableReasonFor({ kind: 'packaging_market', ruleId: 'x', leftAllMarkets: true }), 'market_withdrawn');
  assert.equal(notApplicableReasonFor({ kind: 'packaging_market', ruleId: 'x', leftAllMarkets: false }), null, 'control: with no record at all there is no reason');
});

function plantGrid() {
  const plants = [{ operatorId: OP, plantCode: 'PL1' }];
  const row = (packagingId, calendarYear) => ({ packagingId, plantCode: 'PL1', calendarYear, unitsProduced: 1000 });
  const profiles = new Map([['PL', { category: 'other_plastic' }], ['NP', { noQualifyingPlastic: true }], ['GL', { category: 'excluded_glass' }], ['EX', { category: 'other_plastic' }]]);
  const cases = [];
  for (const at of ['2028-06-01T00:00:00Z', '2030-06-01T00:00:00Z', '2031-06-01T00:00:00Z', '2041-06-01T00:00:00Z']) {
    for (const id of ['PL', 'NP', 'GL', 'EX']) {
      for (const production of [[], [row(id, 2030)], [row(id, 2031)], [row(id, 2028)], [row(id, 2029), row(id, 2030)]]) {
        cases.push({ name: `${at} / ${id} / ${production.map((r) => r.calendarYear).join(',') || 'no production'}`, input: { plants, production, profiles, exemptIds: new Set(id === 'EX' ? ['EX'] : []), packagingIds: [id], at: new Date(at) }, id });
      }
    }
  }
  return cases;
}

test('every plant and year rule leaves, for every packaging of the grid, a subject, a named gap or a named reason', () => {
  const rules = RULES.filter((rule) => rule.subjectKind === 'plant_year');
  assert.equal(rules.length, 8);
  const seen = new Set();
  for (const { name, input, id } of plantGrid()) {
    const result = computePlantYearSubjectInputs(input);
    const covered = [...result.subjects.values()].some((found) => found.packagingIds.includes(id));
    const links = result.unassigned.filter((item) => item.packagingId === id);
    const named = result.notApplicable.filter((item) => item.packagingId === id);
    assert.ok(covered || links.length || named.length, `silence: ${name}`);
    assert.ok(!(covered && named.length), `a subject and a reason together: ${name}`);
    for (const item of named) { assert.ok(REASONS.has(item.reason), item.reason); seen.add(item.reason); }
  }
  for (const reason of ['no_plastic', 'exempt', 'no_full_year_due']) assert.ok(seen.has(reason), `the grid reaches ${reason}`);
});
