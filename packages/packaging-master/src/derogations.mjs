// Derogations and exemptions the Regulation keeps or names, as pure calculations over what an operator stated.
//
// 1. Article 70(3): Decisions 2001/171/EC (glass packaging) and 2009/292/EC (plastic crates and pallets) "shall remain in
//    force and continue to apply until repealed by delegated acts adopted pursuant to Article 5(8)". Their conditions are
//    mirrored fact by fact; nothing is concluded from the material or the packaging type (the operator states reliance).
// 2. The closed lists of grounds of Articles 6(11), 7(4), 7(5)(a), 12(11), 15(9), 15(11), 15(12), 24(5) and 29(4).
//
// Convention of the package: a missing statement is null, never false. A statement of `false` is a recorded fact.

const currentRows = (rows) => {
  const list = Array.isArray(rows) ? rows : [];
  const replaced = new Set(list.map((row) => row?.supersedesId ?? null).filter(Boolean));
  return list.filter((row) => row && !replaced.has(row.id));
};
const dayOf = (at) => {
  const instant = at instanceof Date ? at : new Date(at);
  return Number.isNaN(instant.valueOf()) ? new Date().toISOString().slice(0, 10) : instant.toISOString().slice(0, 10);
};
const statedDay = (value) => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.valueOf())) return null;
    // A DATE column arrives as local midnight: read the local calendar day (see dateOnly in index.mjs).
    const pad = (n) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return typeof value === 'string' ? value.slice(0, 10) : null;
};

export const DEROGATION_FACT_KINDS = Object.freeze([
  'glass_2001_171_reliance', 'glass_art4_no_intentional_introduction', 'glass_art4_excess_only_from_recycled_material',
  'glass_art5_average_exceeds_200_ppm', 'glass_art5_report_submitted',
  'crates_2009_292_reliance', 'crates_art2_closed_controlled_loop', 'crates_art3_controlled_recycling_process',
  'crates_art3_input_only_from_crates_pallets_max_20_percent', 'crates_art3_no_intentional_introduction', 'crates_art3_excess_only_from_recycling',
  'crates_art4_permanent_visible_identification', 'crates_art4_at_least_90_percent_returned', 'crates_art4_unsuitable_returns_disposed_or_recycled',
  'crates_art5_inventory_and_record_keeping', 'crates_art5_annual_declaration_and_report', 'crates_art5_documentation_kept_4_years',
]);

export const EXEMPTION_GROUND_KINDS = Object.freeze([
  'art_6_11_a_immediate_packaging_medicinal', 'art_6_11_b_contact_sensitive_medical_device', 'art_6_11_c_contact_sensitive_in_vitro_diagnostic',
  'art_6_11_d_outer_packaging_medicinal_quality', 'art_6_11_e_contact_sensitive_infant_formula_and_baby_food', 'art_6_11_f_dangerous_goods_transport',
  'art_6_11_g_sales_packaging_lightweight_wood_cork_textile_rubber_ceramic_porcelain_wax',
  'art_7_4_a_immediate_packaging_medicinal', 'art_7_4_b_contact_sensitive_plastic_medical_device', 'art_7_4_c_contact_sensitive_plastic_in_vitro_diagnostic',
  'art_7_4_d_outer_packaging_medicinal_quality', 'art_7_4_e_compostable_plastic', 'art_7_4_f_dangerous_goods_transport',
  'art_7_4_g_contact_sensitive_infant_food', 'art_7_4_h_medicinal_product_manufacturing_supplies',
  'art_7_5_a_food_contact_recycled_content_threatens_health',
  'art_12_11_a_no_space_due_to_other_labelling_requirements', 'art_12_11_b_labelling_could_jeopardise_safe_use',
  'art_15_9_reusable_placed_on_market_before_11_february_2025',
  'art_15_11_custom_made_transport_packaging_configurable_medical_devices',
  'art_15_12_micro_enterprise_designer_with_union_supplier',
  'art_29_4_a_dangerous_goods_transport', 'art_29_4_b_custom_designed_large_scale_machinery', 'art_29_4_c_flexible_food_contact_transport', 'art_29_4_d_cardboard_boxes',
  // Article 24(5): "economic operators using sales packaging as e-commerce packaging or using reusable packaging within a system
  // of re-use shall be exempt from the obligation laid down in paragraph 1" (added by migration 077).
  'art_24_5_sales_packaging_used_as_ecommerce_packaging', 'art_24_5_reusable_packaging_within_system_of_re_use',
]);

const GLASS_CONDITIONS = ['glass_art4_no_intentional_introduction', 'glass_art4_excess_only_from_recycled_material'];
const CRATE_CONDITIONS = [
  'crates_art2_closed_controlled_loop', 'crates_art3_controlled_recycling_process', 'crates_art3_input_only_from_crates_pallets_max_20_percent',
  'crates_art3_no_intentional_introduction', 'crates_art3_excess_only_from_recycling', 'crates_art4_permanent_visible_identification',
  'crates_art4_at_least_90_percent_returned', 'crates_art4_unsuitable_returns_disposed_or_recycled', 'crates_art5_inventory_and_record_keeping',
  'crates_art5_annual_declaration_and_report', 'crates_art5_documentation_kept_4_years',
];
export const HEAVY_METALS_DEROGATION_STATES = Object.freeze(['none_relied', 'conditions_confirmed', 'conditions_not_met', 'conditions_incomplete']);

const all3 = (values) => (values.includes(false) ? false : (values.includes(null) ? null : true));

function factMap(facts, at) {
  const day = dayOf(at);
  const map = new Map();
  for (const row of currentRows(facts)) {
    const stated = statedDay(row.statedOn);
    if (stated === null || stated > day || typeof row.factValue !== 'boolean') continue;
    map.set(row.factKind, row.factValue);
  }
  return map;
}

// The Article 5(4) limit of 100 mg/kg and the two decisions that Article 70(3) keeps in force.
//
//   state   'none_relied'          no reliance is recorded as true: the limit behaves as without the derogations
//           'conditions_confirmed' reliance recorded and every condition of the decision recorded as met: the limit does not apply
//           'conditions_not_met'   reliance recorded and a condition recorded as NOT met: the limit applies
//           'conditions_incomplete' reliance recorded and a condition not recorded: the limit applies only if the result does
//                                  not exceed it; an exceedance is UNKNOWN, not FAIL
//   enforceable  true, or null when the state is 'conditions_incomplete' AND the sum exceeds the limit (null = UNKNOWN)
//
// Glass (Decision 2001/171/EC): Article 4 "No lead, cadmium, mercury or hexavalent chromium shall be intentionally
// introduced" and "may only exceed the concentration limits because of the addition of recycled materials"; Article 5 a
// report to the competent authorities where the average of twelve consecutive monthly controls exceeds 200 ppm (the
// report is a condition only when that average is stated to exceed 200 ppm). The Decision sets no ceiling other than the
// trigger of that report, so none is applied.
export function computeHeavyMetalsDerogation({ facts = [], sumMgPerKg = null, limitMgPerKg = 100, at = new Date() } = {}) {
  const map = factMap(facts, at);
  const get = (kind) => (map.has(kind) ? map.get(kind) : null);
  const evaluations = [];
  if (get('glass_2001_171_reliance') === true) {
    const exceeds = get('glass_art5_average_exceeds_200_ppm');
    const report = exceeds === false ? true : (exceeds === true ? get('glass_art5_report_submitted') : null);
    evaluations.push(all3([...GLASS_CONDITIONS.map(get), report]));
  }
  if (get('crates_2009_292_reliance') === true) evaluations.push(all3(CRATE_CONDITIONS.map(get)));
  let state = 'none_relied';
  if (evaluations.length) {
    if (evaluations.includes(true)) state = 'conditions_confirmed';
    else if (evaluations.includes(null)) state = 'conditions_incomplete';
    else state = 'conditions_not_met';
  }
  const sum = sumMgPerKg === null || sumMgPerKg === undefined ? null : Number(sumMgPerKg);
  const exceeded = sum !== null && Number.isFinite(sum) && sum > limitMgPerKg;
  return { state, enforceable: state === 'conditions_incomplete' && exceeded ? null : true };
}

const PROVISIONS = Object.freeze({
  art6: /^art_6_11_/u, art7: /^art_7_(4|5_a)_/u, art12: /^art_12_11_/u, art15Measures: /^art_15_9_/u,
  art15Documentation: /^art_15_11_/u, art15Supplier: /^art_15_12_/u, art24Empty: /^art_24_5_/u, art29: /^art_29_4_/u,
});

// Per provision: 'exempt' when a ground is recorded as applying; 'not_exempt' when every ground of the list is recorded as
// not applying; 'not_stated' otherwise. A rule left out of scope reads only 'exempt'; 'not_stated' keeps the duty in force,
// which is the position of the product before the table existed.
export function computeExemptions({ facts = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const stated = new Map();
  for (const row of currentRows(facts)) {
    const on = statedDay(row.statedOn);
    if (on === null || on > day || typeof row.applies !== 'boolean') continue;
    stated.set(row.groundKind, row.applies);
  }
  const result = {};
  for (const [name, pattern] of Object.entries(PROVISIONS)) {
    const grounds = EXEMPTION_GROUND_KINDS.filter((kind) => pattern.test(kind));
    if (grounds.some((kind) => stated.get(kind) === true)) result[name] = 'exempt';
    else if (grounds.every((kind) => stated.get(kind) === false)) result[name] = 'not_exempt';
    else result[name] = 'not_stated';
  }
  return result;
}

// Whether the packaging is compostable plastic packaging (ground art_7_4_e_compostable_plastic): true or false as the operator stated on or
// before the day, null when nothing is recorded. Read by the Article 55(1)(f) rule input (review R1b N5).
export function computeCompostable({ facts = [], at = new Date() } = {}) {
  const day = dayOf(at);
  let value = null;
  for (const row of currentRows(facts)) {
    const on = statedDay(row.statedOn);
    if (on === null || on > day || typeof row.applies !== 'boolean' || row.groundKind !== 'art_7_4_e_compostable_plastic') continue;
    value = row.applies;
  }
  return value;
}

// Article 5(4): the one value the K1 rule reads. true when the sum is within the limit or a derogation that Article 70(3) keeps
// in force has every condition recorded as met; false when the sum exceeds the limit and the limit applies (no derogation relied
// on, or a condition recorded as unmet); null (UNKNOWN) when the sum is not known, or it exceeds the limit and whether the limit
// applies is open (an unrecorded condition of a relied-on derogation, or the crystal-glass derogation not settled).
//   crystalEnforceable  the result of computeHeavyMetalsLimitEnforceable: true, or null while the crystal-glass derogation is open
//   exceedsLimit        true when the limit is surely exceeded although the sum is not known (measured metals alone exceed it); never false here
export function computeHeavyMetalsLimitSatisfied({ sumMgPerKg = null, limitMgPerKg = 100, crystalEnforceable = true, derogation = null, exceedsLimit = null } = {}) {
  const sumKnown = !(sumMgPerKg === null || sumMgPerKg === undefined || !Number.isFinite(Number(sumMgPerKg)));
  if (!sumKnown && exceedsLimit !== true) return null;
  if (sumKnown && Number(sumMgPerKg) <= limitMgPerKg) return true;
  const state = derogation?.state ?? 'none_relied';
  if (state === 'conditions_confirmed') return true;
  if (state === 'conditions_incomplete') return null;
  // An open crystal-glass derogation (Article 5(4), Decision 2026/1948) is independent of a 2001/171/EC or 2009/292/EC reliance: an unmet
  // condition of the other decision does not settle it.
  if (crystalEnforceable !== true) return null;
  return false;
}
