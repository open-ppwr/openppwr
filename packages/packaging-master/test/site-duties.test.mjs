import assert from 'node:assert/strict';
import test from 'node:test';
import { SITE_DUTIES, SITE_DUTY_KINDS, computeSiteDuties, evaluateSiteDuty } from '../src/site-duties.mjs';

const OPERATOR = 'op-1';
const at = (day) => new Date(`${day}T12:00:00.000Z`);
let counter = 0;
const site = (extra = {}) => ({
  id: `s${counter += 1}`, supersedesId: null, siteReference: 'SHOP-1', countryCode: 'DE', horecaSector: true, salesAreaM2: 120, makesBeveragesTakeAway: true,
  makesReadyFoodTakeAway: true, offersRefill: false, statedOn: '2026-06-01', ...extra,
});
const statement = (dutyKind, outcome = 'fulfilled', extra = {}) => ({
  id: `d${counter += 1}`, supersedesId: null, siteReference: 'SHOP-1', dutyKind, outcome, statedOn: '2026-06-02', ...extra,
});
const micro = (isMicroEnterprise, extra = {}) => ({ id: `m${counter += 1}`, supersedesId: null, operatorId: OPERATOR, isMicroEnterprise, validFrom: '2025-02-11', validTo: '2031-12-31', ...extra });
const duty = (result, kind) => result.sites[0].duties.find((item) => item.duty === kind);
const run = (day, { sites = [site()], statements = [], microStatements = [] } = {}) => computeSiteDuties({ operatorId: OPERATOR, sites, statements, microStatements, at: at(day) });

test('the duties of Articles 28, 32 and 33 and Part C are all named, with their article', () => {
  assert.equal(SITE_DUTY_KINDS.length, 14);
  for (const kind of SITE_DUTY_KINDS) assert.match(SITE_DUTIES[kind].article, /^(28|32|33)\(/u);
});

test('before the date of the article the duty is not applicable, with that reason', () => {
  assert.equal(duty(run('2026-12-22'), 'art_32_1_own_container_beverages').status, 'NOT_APPLICABLE');
  assert.equal(duty(run('2026-12-22'), 'art_32_1_own_container_beverages').reason, 'before_application_date');
  assert.equal(duty(run('2027-02-11'), 'art_32_2_information_boards').reason, 'before_application_date');
  assert.notEqual(duty(run('2027-02-12'), 'art_32_2_information_boards').reason, 'before_application_date');
  assert.equal(duty(run('2028-02-11'), 'art_33_1_reuse_option').reason, 'before_application_date');
  assert.equal(duty(run('2026-08-11', { sites: [site({ offersRefill: true })] }), 'art_28_1_refill_rules_informed').reason, 'before_application_date');
});

test('PASS: a duty that applies and is stated as fulfilled', () => {
  const result = run('2027-03-01', { statements: [statement('art_32_1_own_container_beverages'), statement('art_32_2_price_and_conditions')] });
  assert.equal(duty(result, 'art_32_1_own_container_beverages').status, 'PASS');
  assert.equal(duty(result, 'art_32_2_price_and_conditions').status, 'PASS');
});

test('FAIL: a duty that applies, whose date has come, stated as not fulfilled', () => {
  const result = run('2027-03-01', { statements: [statement('art_32_1_own_container_food', 'not_fulfilled')] });
  assert.equal(duty(result, 'art_32_1_own_container_food').status, 'FAIL');
  assert.equal(result.sites[0].overall, 'FAIL');
  assert.equal(result.counts.FAIL, 1);
});

test('UNKNOWN: no statement is not a breach, also after the date', () => {
  const result = run('2030-06-01');
  assert.equal(duty(result, 'art_32_1_own_container_beverages').status, 'UNKNOWN');
  assert.equal(duty(result, 'art_32_1_own_container_beverages').reason, 'not_stated');
  assert.equal(result.counts.FAIL, 0);
});

test('UNKNOWN: the facts that decide whether the duty applies are not stated, whatever is said about the duty', () => {
  const unknownSite = site({ horecaSector: null });
  const result = run('2027-06-01', { sites: [unknownSite], statements: [statement('art_32_1_own_container_beverages', 'not_fulfilled')] });
  assert.equal(duty(result, 'art_32_1_own_container_beverages').status, 'UNKNOWN');
  assert.equal(duty(result, 'art_32_1_own_container_beverages').reason, 'horeca_or_takeaway_not_stated');
  // A statement that the duty IS fulfilled needs no applicability.
  const fine = run('2027-06-01', { sites: [unknownSite], statements: [statement('art_32_1_own_container_beverages', 'fulfilled')] });
  assert.equal(duty(fine, 'art_32_1_own_container_beverages').status, 'PASS');
});

test('not applicable: a site outside the HORECA sector, or without take-away beverages or food', () => {
  const retail = run('2027-06-01', { sites: [site({ horecaSector: false })] });
  assert.equal(duty(retail, 'art_32_1_own_container_beverages').reason, 'not_horeca');
  assert.equal(duty(retail, 'art_32_2_information_boards').status, 'NOT_APPLICABLE');
  const onlyBeverages = run('2027-06-01', { sites: [site({ makesReadyFoodTakeAway: false })] });
  assert.equal(duty(onlyBeverages, 'art_32_1_own_container_food').status, 'NOT_APPLICABLE');
  assert.equal(duty(onlyBeverages, 'art_32_1_own_container_food').reason, 'no_takeaway_ready_food');
  assert.equal(duty(onlyBeverages, 'art_32_1_own_container_beverages').status, 'UNKNOWN');
  assert.equal(duty(onlyBeverages, 'art_32_2_price_and_conditions').status, 'UNKNOWN', 'it applies through the beverages');
});

test('Article 33(4): a micro-enterprise is exempt from Article 33 and NOT from Article 32', () => {
  const result = run('2028-06-01', { microStatements: [micro(true)], statements: [statement('art_32_1_own_container_beverages', 'not_fulfilled')] });
  assert.equal(result.microEnterprise, true);
  for (const kind of ['art_33_1_reuse_option', 'art_33_2_information_boards', 'art_33_3_price_and_conditions']) {
    assert.equal(duty(result, kind).status, 'NOT_APPLICABLE', kind);
    assert.equal(duty(result, kind).reason, 'micro_enterprise_exempt_art_33_4', kind);
  }
  assert.equal(duty(result, 'art_32_1_own_container_beverages').status, 'FAIL', 'Article 32 has no exemption for micro-enterprises');
  const later = run('2030-06-01', { microStatements: [micro(true)] });
  assert.equal(duty(later, 'art_33_5_reuse_share_endeavour').reason, 'micro_enterprise_exempt_art_33_4', 'Article 33(4) exempts from the whole Article, paragraph 5 included');
  assert.equal(duty(result, 'art_32_2_information_boards').status, 'UNKNOWN');
});

test('Article 33: an operator that is not a micro-enterprise is judged; an unstated status leaves a not-fulfilled statement UNKNOWN', () => {
  const notMicro = run('2028-06-01', { microStatements: [micro(false)], statements: [statement('art_33_1_reuse_option', 'not_fulfilled')] });
  assert.equal(duty(notMicro, 'art_33_1_reuse_option').status, 'FAIL');
  const unstated = run('2028-06-01', { statements: [statement('art_33_1_reuse_option', 'not_fulfilled')] });
  assert.equal(duty(unstated, 'art_33_1_reuse_option').status, 'UNKNOWN');
  assert.equal(duty(unstated, 'art_33_1_reuse_option').reason, 'micro_enterprise_status_not_stated');
  const expired = run('2030-06-01', { microStatements: [micro(true, { validTo: '2029-12-31' })], statements: [statement('art_33_1_reuse_option', 'not_fulfilled')] });
  assert.equal(duty(expired, 'art_33_1_reuse_option').status, 'UNKNOWN', 'a status that is not shown for the day is not assumed');
});

test('"shall endeavour" never fails: Articles 28(5) and 33(5)', () => {
  const area = run('2030-06-01', { sites: [site({ salesAreaM2: 900 })], microStatements: [micro(false)], statements: [statement('art_28_5_refill_area_endeavour', 'not_fulfilled'), statement('art_33_5_reuse_share_endeavour', 'not_fulfilled')] });
  assert.equal(duty(area, 'art_28_5_refill_area_endeavour').status, 'INFORMATION');
  assert.equal(duty(area, 'art_33_5_reuse_share_endeavour').status, 'INFORMATION');
  assert.equal(area.counts.FAIL, 0);
  const reached = run('2030-06-01', { sites: [site({ salesAreaM2: 900 })], statements: [statement('art_28_5_refill_area_endeavour', 'fulfilled')] });
  assert.equal(duty(reached, 'art_28_5_refill_area_endeavour').status, 'PASS');
  const small = run('2030-06-01', { sites: [site({ salesAreaM2: 400 })] });
  assert.equal(duty(small, 'art_28_5_refill_area_endeavour').status, 'NOT_APPLICABLE', 'more than 400 m2 means 400 is not enough');
  assert.equal(duty(small, 'art_28_5_refill_area_endeavour').reason, 'sales_area_not_above_400_m2');
  assert.equal(duty(run('2030-06-01', { sites: [site({ salesAreaM2: null })] }), 'art_28_5_refill_area_endeavour').status, 'UNKNOWN');
});

test('refill duties apply to a site that offers refill, and Article 28 has no micro-enterprise exemption', () => {
  const refill = run('2026-09-01', { sites: [site({ offersRefill: true })], microStatements: [micro(true)], statements: [statement('art_28_1_refill_rules_informed', 'not_fulfilled'), statement('art_28_2_refill_measuring_device')] });
  assert.equal(duty(refill, 'art_28_1_refill_rules_informed').status, 'FAIL');
  assert.equal(duty(refill, 'art_28_2_refill_measuring_device').status, 'PASS');
  assert.equal(duty(refill, 'art_28_2_refill_station_information').status, 'UNKNOWN');
  const none = run('2026-09-01');
  assert.equal(duty(none, 'art_28_1_refill_rules_informed').reason, 'no_refill_offered');
  assert.equal(duty(run('2026-09-01', { sites: [site({ offersRefill: null })] }), 'art_28_1_refill_rules_informed').status, 'UNKNOWN');
});

test('Article 28(3): a container that is not offered is stated not applicable; the statement counts only for that duty', () => {
  const refill = [site({ offersRefill: true })];
  const result = run('2026-09-01', { sites: refill, statements: [statement('art_28_3_containers_not_free_of_charge', 'not_applicable'), statement('art_28_1_refill_rules_informed', 'not_applicable')] });
  assert.equal(duty(result, 'art_28_3_containers_not_free_of_charge').status, 'NOT_APPLICABLE');
  assert.equal(duty(result, 'art_28_3_containers_not_free_of_charge').reason, 'stated_not_applicable');
  assert.equal(SITE_DUTIES.art_28_1_refill_rules_informed.mayBeNotApplicable, undefined, 'the register refuses it for the others; the calculation also keeps it for 28(3) only in the register');
});

test('a correction replaces its original; a statement dated after the day is not read; each site is judged on its own', () => {
  const original = statement('art_32_1_own_container_beverages', 'not_fulfilled', { id: 'orig' });
  const corrected = statement('art_32_1_own_container_beverages', 'fulfilled', { supersedesId: 'orig' });
  assert.equal(duty(run('2027-06-01', { statements: [original, corrected] }), 'art_32_1_own_container_beverages').status, 'PASS');
  assert.equal(duty(run('2027-06-01', { statements: [statement('art_32_1_own_container_beverages', 'fulfilled', { statedOn: '2027-09-01' })] }), 'art_32_1_own_container_beverages').status, 'UNKNOWN');
  const two = run('2027-06-01', {
    sites: [site(), site({ siteReference: 'SHOP-2', horecaSector: false })],
    statements: [statement('art_32_1_own_container_beverages', 'not_fulfilled'), statement('art_32_1_own_container_beverages', 'fulfilled', { siteReference: 'SHOP-2' })],
  });
  assert.equal(two.sites[0].overall, 'FAIL');
  assert.equal(two.sites[1].duties.find((d) => d.duty === 'art_32_1_own_container_beverages').status, 'NOT_APPLICABLE', 'a site outside the sector is not judged by a statement');
  assert.equal(two.overall, 'FAIL');
});

test('evaluateSiteDuty: a result for no site at all is UNKNOWN, not PASS', () => {
  assert.equal(run('2027-06-01', { sites: [] }).overall, 'UNKNOWN');
  assert.equal(evaluateSiteDuty({ duty: 'art_33_3_price_and_conditions', site: site(), micro: false, at: at('2028-03-01') }).status, 'UNKNOWN');
});
