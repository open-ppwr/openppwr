import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeExemptions, computeHeavyMetalsDerogation, DEROGATION_FACT_KINDS, EXEMPTION_GROUND_KINDS,
} from '../src/index.mjs';

const AT = new Date('2027-03-01T12:00:00Z');
let counter = 0;
const fact = (factKind, factValue, over = {}) => ({ id: `f${counter += 1}`, factKind, factValue, statedOn: '2027-01-01', ...over });
const glassComplete = (extra = []) => [
  fact('glass_2001_171_reliance', true), fact('glass_art4_no_intentional_introduction', true),
  fact('glass_art4_excess_only_from_recycled_material', true), fact('glass_art5_average_exceeds_200_ppm', false), ...extra,
];
const cratesComplete = () => [fact('crates_2009_292_reliance', true), ...[
  'crates_art2_closed_controlled_loop', 'crates_art3_controlled_recycling_process', 'crates_art3_input_only_from_crates_pallets_max_20_percent',
  'crates_art3_no_intentional_introduction', 'crates_art3_excess_only_from_recycling', 'crates_art4_permanent_visible_identification',
  'crates_art4_at_least_90_percent_returned', 'crates_art4_unsuitable_returns_disposed_or_recycled', 'crates_art5_inventory_and_record_keeping',
  'crates_art5_annual_declaration_and_report', 'crates_art5_documentation_kept_4_years'].map((kind) => fact(kind, true))];
const run = (facts, sumMgPerKg = 183) => computeHeavyMetalsDerogation({ facts, sumMgPerKg, at: AT });

test('B1 glass: no recorded reliance behaves as without the derogation (the 183 mg/kg case still has an enforceable limit)', () => {
  assert.deepEqual(run([]), { state: 'none_relied', enforceable: true });
  assert.deepEqual(run([fact('glass_2001_171_reliance', false)]), { state: 'none_relied', enforceable: true });
});

test('B1 glass: reliance with every condition confirmed lifts the limit; a condition recorded as unmet restores it', () => {
  assert.equal(run(glassComplete()).state, 'conditions_confirmed');
  assert.equal(run([...glassComplete().slice(0, 2), fact('glass_art4_excess_only_from_recycled_material', false), fact('glass_art5_average_exceeds_200_ppm', false)]).state, 'conditions_not_met');
  assert.equal(run([...glassComplete().slice(0, 2), fact('glass_art4_excess_only_from_recycled_material', false), fact('glass_art5_average_exceeds_200_ppm', false)]).enforceable, true);
});

test('B1 glass: an unrecorded condition is UNKNOWN on an exceedance and nothing otherwise', () => {
  const partial = [fact('glass_2001_171_reliance', true), fact('glass_art4_no_intentional_introduction', true)];
  assert.deepEqual(run(partial, 183), { state: 'conditions_incomplete', enforceable: null });
  assert.deepEqual(run(partial, 99), { state: 'conditions_incomplete', enforceable: true });
});

test('B1 glass: above 200 ppm the report to the authority is a condition; at or below it is not', () => {
  const base = glassComplete().filter((row) => row.factKind !== 'glass_art5_average_exceeds_200_ppm');
  assert.equal(run([...base, fact('glass_art5_average_exceeds_200_ppm', true)]).state, 'conditions_incomplete');
  assert.equal(run([...base, fact('glass_art5_average_exceeds_200_ppm', true), fact('glass_art5_report_submitted', true)]).state, 'conditions_confirmed');
  assert.equal(run([...base, fact('glass_art5_average_exceeds_200_ppm', true), fact('glass_art5_report_submitted', false)]).state, 'conditions_not_met');
});

test('B1 crates and pallets: eleven conditions, all confirmed, one unmet, one missing', () => {
  assert.equal(run(cratesComplete()).state, 'conditions_confirmed');
  const unmet = cratesComplete();
  unmet[3] = { ...unmet[3], factValue: false };
  assert.equal(run(unmet).state, 'conditions_not_met');
  assert.equal(run(cratesComplete().slice(0, 5)).state, 'conditions_incomplete');
});

test('B1: a correction replaces the row it names, and a statement dated after the assessment day is not read', () => {
  const rows = glassComplete();
  const replaced = [...rows, fact('glass_art4_no_intentional_introduction', false, { supersedesId: rows[1].id })];
  assert.equal(run(replaced).state, 'conditions_not_met');
  assert.equal(computeHeavyMetalsDerogation({ facts: glassComplete().map((row) => ({ ...row, statedOn: '2028-01-01' })), sumMgPerKg: 183, at: AT }).state, 'none_relied');
});

test('the mirrored lists have no duplicates and match the migration', async () => {
  assert.equal(new Set(DEROGATION_FACT_KINDS).size, DEROGATION_FACT_KINDS.length);
  assert.equal(new Set(EXEMPTION_GROUND_KINDS).size, EXEMPTION_GROUND_KINDS.length);
  const { readFile } = await import('node:fs/promises');
  // The 066 list plus the two grounds of Article 24(5) that migration 077 adds to the check constraint.
  const sql = await readFile(new URL('../../database/migrations/066_derogation_and_exemption_facts.sql', import.meta.url), 'utf8')
    + await readFile(new URL('../../database/migrations/077_packaging_statements_and_annex_vii_exclusions.sql', import.meta.url), 'utf8');
  for (const kind of [...DEROGATION_FACT_KINDS, ...EXEMPTION_GROUND_KINDS]) assert.ok(sql.includes(`'${kind}'`), kind);
});

test('L7: the closed lists are literal; one ground that applies is enough, all grounds stated as not applying says not exempt', () => {
  const ground = (groundKind, applies) => ({ id: `g${counter += 1}`, groundKind, applies, statedOn: '2027-01-01' });
  assert.equal(computeExemptions({ facts: [], at: AT }).art7, 'not_stated');
  assert.equal(computeExemptions({ facts: [ground('art_7_4_e_compostable_plastic', true)], at: AT }).art7, 'exempt');
  const allSeven = EXEMPTION_GROUND_KINDS.filter((kind) => /^art_7_(4|5_a)_/u.test(kind)).map((kind) => ground(kind, false));
  assert.equal(allSeven.length, 9);
  assert.equal(computeExemptions({ facts: allSeven, at: AT }).art7, 'not_exempt');
  assert.equal(computeExemptions({ facts: allSeven.slice(1), at: AT }).art7, 'not_stated');
  // The lists of Articles 6(11) and 7(4) differ: a ground of 6(11) never exempts from Article 7.
  assert.equal(computeExemptions({ facts: [ground('art_6_11_g_sales_packaging_lightweight_wood_cork_textile_rubber_ceramic_porcelain_wax', true)], at: AT }).art7, 'not_stated');
  assert.equal(computeExemptions({ facts: [ground('art_15_11_custom_made_transport_packaging_configurable_medical_devices', true)], at: AT }).art15Documentation, 'exempt');
  assert.equal(computeExemptions({ facts: [ground('art_15_9_reusable_placed_on_market_before_11_february_2025', true)], at: AT }).art15Measures, 'exempt');
  // A correction replaces; a later-dated statement is not yet read.
  const first = ground('art_7_4_e_compostable_plastic', true);
  assert.equal(computeExemptions({ facts: [first, { ...ground('art_7_4_e_compostable_plastic', false), supersedesId: first.id }], at: AT }).art7, 'not_stated');
  assert.equal(computeExemptions({ facts: [{ ...first, statedOn: '2028-01-01' }], at: AT }).art7, 'not_stated');
});

test('Article 24(5): either ground exempts from the 24(1) rule, both stated as not applying says not exempt, nothing stated leaves the duty', () => {
  const at = new Date('2030-06-01T00:00:00.000Z');
  const row = (groundKind, applies) => ({ id: groundKind, groundKind, applies, statedOn: '2030-01-01' });
  assert.equal(computeExemptions({ at }).art24Empty, 'not_stated');
  assert.equal(computeExemptions({ facts: [row('art_24_5_sales_packaging_used_as_ecommerce_packaging', true)], at }).art24Empty, 'exempt');
  assert.equal(computeExemptions({ facts: [row('art_24_5_reusable_packaging_within_system_of_re_use', true)], at }).art24Empty, 'exempt');
  assert.equal(computeExemptions({ facts: [row('art_24_5_sales_packaging_used_as_ecommerce_packaging', false), row('art_24_5_reusable_packaging_within_system_of_re_use', false)], at }).art24Empty, 'not_exempt');
  assert.equal(computeExemptions({ facts: [row('art_24_5_sales_packaging_used_as_ecommerce_packaging', false)], at }).art24Empty, 'not_stated');
  // The ground of another article never leaks into this provision.
  assert.equal(computeExemptions({ facts: [row('art_29_4_d_cardboard_boxes', true)], at }).art24Empty, 'not_stated');
});
