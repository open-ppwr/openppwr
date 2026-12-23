// Unit tests for the registers of migrations 070 to 073 that need no database: what a caller may send, the refusals the API
// makes before a constraint would, the shape of the codes, and that every audit action a register writes is registered by a
// migration. The database half is exercised in `reuse-registers.integration.test.mjs` (schema) and
// `reuse-registers-api.integration.test.mjs` (HTTP).

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { MINIMISATION_REGISTERS } from '../src/minimisation-service.mjs';
import { REUSE_SYSTEM_REGISTERS } from '../src/reuse-systems-service.mjs';
import { TRANSPORT_REGISTERS } from '../src/reuse-targets-service.mjs';
import { SITE_REGISTERS } from '../src/site-duties-service.mjs';

const NOW = new Date('2026-12-22T12:00:00.000Z');
const registers = { ...REUSE_SYSTEM_REGISTERS, ...MINIMISATION_REGISTERS, ...SITE_REGISTERS, ...TRANSPORT_REGISTERS };
const ID = '11111111-1111-4111-8111-111111111111';
const codeOf = (operation) => {
  try { operation(); } catch (error) { return error.code; }
  return undefined;
};
const statusOf = (operation) => {
  try { operation(); } catch (error) { return error.status; }
  return undefined;
};
const parse = (name, body) => registers[name].parse(body, { now: NOW });

test('nine registers, nine distinct prefixes and tables, every code starts with its prefix', () => {
  assert.equal(Object.keys(registers).length, 9);
  const prefixes = Object.values(registers).map((register) => register.prefix);
  assert.equal(new Set(prefixes).size, 9);
  assert.equal(new Set(Object.values(registers).map((register) => register.table)).size, 9);
  for (const register of Object.values(registers)) {
    for (const code of register.codes()) assert.ok(code.startsWith(`${register.prefix}_`), code);
  }
});

test('every audit action is registered by a migration, once for recording and once for correcting', async () => {
  const directory = new URL('../../../packages/database/migrations/', import.meta.url);
  let sql = '';
  for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql'))) sql += await readFile(new URL(file, directory), 'utf8');
  const seen = new Set();
  for (const register of Object.values(registers)) {
    for (const action of [register.audit.recorded, register.audit.corrected]) {
      assert.ok(sql.includes(`'${action}'`), `${action} is not registered by a migration`);
      assert.ok(!seen.has(action), `${action} is used by two registers`);
      seen.add(action);
    }
  }
  assert.equal(seen.size, 18);
  // The control: a name that no register uses is not found by the same search.
  assert.ok(!sql.includes("'reuse_system.fact_invented'"));
});

test('system facts and markets: a record states something, and an incentive description needs an incentive', () => {
  assert.equal(codeOf(() => parse('reuseSystemFacts', { statedOn: '2026-06-01' })), 'REUSE_SYSTEM_FACT_STATES_NOTHING');
  assert.equal(parse('reuseSystemFacts', { hasSystemOperator: false, statedOn: '2026-06-01' }).hasSystemOperator, false);
  assert.equal(codeOf(() => parse('reuseSystemMarkets', { countryCode: 'DE', statedOn: '2026-06-01' })), 'REUSE_SYSTEM_MARKET_STATES_NOTHING');
  assert.equal(codeOf(() => parse('reuseSystemMarkets', { countryCode: 'DE', hasCollectionIncentive: false, incentiveDescription: 'A deposit', statedOn: '2026-06-01' })), 'REUSE_SYSTEM_MARKET_FIELD_NOT_APPLICABLE');
  assert.equal(parse('reuseSystemMarkets', { countryCode: 'DE', hasCollectionIncentive: true, incentiveDescription: 'A deposit', statedOn: '2026-06-01' }).incentiveDescription, 'A deposit');
  assert.equal(codeOf(() => parse('reuseSystemMarkets', { countryCode: 'de', hasCollectionIncentive: true, statedOn: '2026-06-01' })), 'REUSE_SYSTEM_MARKET_FIELD_INVALID');
});

test('system requirements: the point is one of the Annex, the statement is met or not met, a date cannot lie in the future', () => {
  assert.equal(parse('reuseSystemRequirements', { requirementPoint: 'part_b_2_f_fitness_for_purpose_inspection', isMet: false, statedOn: '2026-06-01' }).isMet, false);
  assert.equal(codeOf(() => parse('reuseSystemRequirements', { requirementPoint: 'part_b_3_cleaning_repeated', isMet: true, statedOn: '2026-06-01' })), 'REUSE_SYSTEM_REQUIREMENT_FIELD_INVALID');
  assert.equal(codeOf(() => parse('reuseSystemRequirements', { requirementPoint: 'part_b_2_a_condition_assessment', statedOn: '2026-06-01' })), 'REUSE_SYSTEM_REQUIREMENT_FIELD_REQUIRED');
  assert.equal(codeOf(() => parse('reuseSystemRequirements', { requirementPoint: 'part_b_2_a_condition_assessment', isMet: true, statedOn: '2027-01-01' })), 'REUSE_SYSTEM_REQUIREMENT_DATE_IN_FUTURE');
  assert.equal(codeOf(() => parse('reuseSystemRequirements', { requirementPoint: 'part_b_2_a_condition_assessment', isMet: 'yes', statedOn: '2026-06-01' })), 'REUSE_SYSTEM_REQUIREMENT_FIELD_INVALID');
});

test('system confirmations: a received confirmation has a date, any other has none, and never before the request', () => {
  const base = { participantOperatorId: ID, participantAction: 'collects', requestedOn: '2026-06-10' };
  assert.equal(codeOf(() => parse('reuseSystemConfirmations', { ...base, confirmationStatus: 'received' })), 'REUSE_SYSTEM_CONFIRMATION_FIELD_REQUIRED');
  assert.equal(codeOf(() => parse('reuseSystemConfirmations', { ...base, confirmationStatus: 'requested', confirmedOn: '2026-06-11' })), 'REUSE_SYSTEM_CONFIRMATION_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parse('reuseSystemConfirmations', { ...base, confirmationStatus: 'received', confirmedOn: '2026-06-01' })), 'REUSE_SYSTEM_CONFIRMATION_PERIOD_INVALID');
  assert.equal(parse('reuseSystemConfirmations', { ...base, confirmationStatus: 'received', confirmedOn: '2026-06-11' }).confirmedOn, '2026-06-11');
  assert.equal(codeOf(() => parse('reuseSystemConfirmations', { ...base, participantAction: 'driving', confirmationStatus: 'requested' })), 'REUSE_SYSTEM_CONFIRMATION_FIELD_INVALID');
});

test('minimisation assessment: no zero or negative minimum, the facts of an exception only with the exception, protection before 2000 accepted', () => {
  const base = { assessedOn: '2026-06-01' };
  assert.equal(codeOf(() => parse('minimisationAssessments', { ...base, minimumWeightG: 0 })), 'MINIMISATION_ASSESSMENT_FIELD_INVALID');
  assert.equal(codeOf(() => parse('minimisationAssessments', { ...base, minimumVolumeCm3: -1 })), 'MINIMISATION_ASSESSMENT_FIELD_INVALID');
  assert.equal(parse('minimisationAssessments', { ...base, minimumWeightG: 41.5 }).minimumWeightG, 41.5);
  assert.equal(codeOf(() => parse('minimisationAssessments', { ...base, perceivedVolumeFeatureDescription: 'A double wall' })), 'MINIMISATION_ASSESSMENT_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parse('minimisationAssessments', { ...base, designOrTrademarkProtected: false, designOrTrademarkReference: 'EU design 1' })), 'MINIMISATION_ASSESSMENT_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parse('minimisationAssessments', { ...base, geographicalIndicationReference: 'PDO' })), 'MINIMISATION_ASSESSMENT_FIELD_NOT_APPLICABLE');
  const protectedDesign = parse('minimisationAssessments', { ...base, designOrTrademarkProtected: true, designOrTrademarkProtectedOn: '1998-05-04', requirementsWouldAlterDesignOrTrademark: true });
  assert.equal(protectedDesign.designOrTrademarkProtectedOn, '1998-05-04');
});

test('minimisation criteria: one of the eight of Annex IV Part A, and a record that states nothing is refused', () => {
  assert.equal(codeOf(() => parse('minimisationCriteria', { criterion: 'cost', reasonsDescription: 'x', statedOn: '2026-06-01' })), 'MINIMISATION_CRITERION_FIELD_INVALID');
  assert.equal(codeOf(() => parse('minimisationCriteria', { criterion: 'logistics', statedOn: '2026-06-01' })), 'MINIMISATION_CRITERION_STATES_NOTHING');
  assert.equal(parse('minimisationCriteria', { criterion: 'logistics', reliesOnMaterialSubstitutionOnly: false, statedOn: '2026-06-01' }).criterion, 'logistics');
});

test('site duties: "not applicable" only for Article 28(3), the rules date only for Article 28(1), a positive area', () => {
  const base = { siteReference: 'SHOP-1', statedOn: '2026-12-01' };
  assert.equal(codeOf(() => parse('siteDutyStatements', { ...base, dutyKind: 'art_32_1_own_container_food', outcome: 'not_applicable' })), 'SITE_DUTY_STATEMENT_OUTCOME_NOT_ACCEPTED');
  assert.equal(parse('siteDutyStatements', { ...base, dutyKind: 'art_28_3_containers_not_free_of_charge', outcome: 'not_applicable' }).outcome, 'not_applicable');
  assert.equal(codeOf(() => parse('siteDutyStatements', { ...base, dutyKind: 'art_32_1_own_container_food', outcome: 'fulfilled', rulesUpdatedOn: '2026-07-01' })), 'SITE_DUTY_STATEMENT_FIELD_NOT_APPLICABLE');
  assert.equal(parse('siteDutyStatements', { ...base, dutyKind: 'art_28_1_refill_rules_informed', outcome: 'fulfilled', rulesUpdatedOn: '2026-07-01' }).rulesUpdatedOn, '2026-07-01');
  assert.equal(codeOf(() => parse('siteDutyStatements', { ...base, dutyKind: 'art_99_1_invented', outcome: 'fulfilled' })), 'SITE_DUTY_STATEMENT_FIELD_INVALID');
  assert.equal(codeOf(() => parse('distributionSites', { siteReference: 'SHOP-1', countryCode: 'DE', salesAreaM2: 0, statedOn: '2026-06-01' })), 'DISTRIBUTION_SITE_FIELD_INVALID');
  assert.equal(parse('distributionSites', { siteReference: 'SHOP-1', countryCode: 'DE', salesAreaM2: 400.5, statedOn: '2026-06-01' }).salesAreaM2, 400.5);
});

test('transport classification: a feature stays on the form it belongs to', () => {
  const base = { flowKind: 'between_own_sites', statedOn: '2026-06-01' };
  assert.equal(codeOf(() => parse('transportClassifications', { ...base, transportFormat: 'plastic_crate', palletStabilisationUse: true })), 'TRANSPORT_CLASSIFICATION_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parse('transportClassifications', { ...base, transportFormat: 'box', flexibleFoodFeedContact: true })), 'TRANSPORT_CLASSIFICATION_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => parse('transportClassifications', { ...base, transportFormat: 'tray', cardboardBox: true })), 'TRANSPORT_CLASSIFICATION_FIELD_NOT_APPLICABLE');
  assert.equal(parse('transportClassifications', { ...base, transportFormat: 'box', cardboardBox: true }).cardboardBox, true);
  assert.equal(parse('transportClassifications', { ...base, transportFormat: 'pallet_wrapping_or_strap', palletStabilisationUse: true }).palletStabilisationUse, true);
  assert.equal(codeOf(() => parse('transportClassifications', { ...base, transportFormat: 'bucket' })), 'TRANSPORT_CLASSIFICATION_FIELD_INVALID');
});

test('every register refuses an unknown field and a rewrite with 405', () => {
  const bodies = {
    reuseSystemFacts: { hasSystemOperator: true, statedOn: '2026-06-01' }, reuseSystemMarkets: { countryCode: 'DE', hasCollectionIncentive: true, statedOn: '2026-06-01' },
    reuseSystemRequirements: { requirementPoint: 'part_b_2_a_condition_assessment', isMet: true, statedOn: '2026-06-01' },
    reuseSystemConfirmations: { participantOperatorId: ID, participantAction: 'collects', confirmationStatus: 'requested', requestedOn: '2026-06-01' },
    minimisationAssessments: { assessedOn: '2026-06-01' }, minimisationCriteria: { criterion: 'logistics', reasonsDescription: 'x', statedOn: '2026-06-01' },
    distributionSites: { siteReference: 'S', countryCode: 'DE', statedOn: '2026-06-01' }, siteDutyStatements: { siteReference: 'S', dutyKind: 'art_33_1_reuse_option', outcome: 'fulfilled', statedOn: '2026-06-01' },
    transportClassifications: { flowKind: 'other_flow', transportFormat: 'drum', statedOn: '2026-06-01' },
  };
  for (const [name, body] of Object.entries(bodies)) {
    assert.ok(registers[name].parse(body, { now: NOW }), `${name}: the valid body is accepted`);
    assert.match(codeOf(() => registers[name].parse({ ...body, surprise: 1 }, { now: NOW })), /_FIELD_UNKNOWN$/u, name);
    assert.equal(registers[name].rejectRewrite().status, 405, name);
    assert.match(registers[name].rejectRewrite().code, /_RECORD_IMMUTABLE$/u, name);
  }
  assert.equal(statusOf(() => parse('reuseSystemFacts', 'text')), 400);
});
