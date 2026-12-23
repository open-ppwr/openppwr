// Articles 29 to 31 of Regulation (EU) 2025/40: re-use targets for transport packaging. What can be done today is a
// classification of the packaging and of the flow it serves, and a preview of the binary obligations of Article 29(2) and (3).
// The result is INFORMATION. No percentage is computed: the 40 % of Article 29(1) and the 10 % of Article 29(5) are measured
// in "equivalent units" that the implementing act of Article 30(3), due by 30 June 2027, has yet to define, and the
// obligation to demonstrate them starts "from 1 January 2030 or 18 months from the date of entry into force of the
// implementing act [...] whichever is later" (Article 30(4)).
//
// Official English text:
//
//   Article 29(1)  from 1 January 2030, operators that use transport packaging, or sales packaging used for transporting
//                  products, "in the form of pallets, foldable-plastic boxes, boxes, trays, plastic crates, intermediate bulk
//                  containers, pails, drums and canisters of any size or material, including flexible formats or pallet
//                  wrappings or straps" shall ensure that at least 40 % of such packaging in total is reusable packaging
//                  within a re-use system.
//   Article 29(2)  "between different sites on which the operator performs its activity, or between any of the sites [...] and
//                  the sites of any other linked enterprise or partner enterprise": such packaging "is reusable within a re-use
//                  system" (by way of derogation from paragraph 1: all of it, not a share).
//   Article 29(3)  "to deliver products to another economic operator within the same Member State": the same.
//   Article 29(4)  paragraphs 1, 2 and 3 do not apply to packaging (a) for dangerous goods under Directive 2008/68/EC; (b) for
//                  large-scale machinery, equipment and commodities, custom-designed to the order; (c) in flexible format in
//                  direct contact with food and feed; (d) in the form of cardboard boxes.
//   Decision (EU) 2026/429 (art. 29(18)(a); published 6.5.2026, in force 26.5.2026), Article 1: "Economic operators that use
//                  pallet wrappings or straps for stabilisation and protection of products put on pallets during transport
//                  are exempted from the 100 % reuse requirements of these packaging formats established in Article 29(2)
//                  and (3)". The 40 % of paragraph 1 stays.
//   Article 29(13) "Economic operators shall be exempt from the obligation to meet the targets set out in this Article for a calendar
//                  year, if during that calendar year they: (a) made not more than 1 000 kg of packaging available on the territory of
//                  a Member State; and (b) fall within the definition of micro-enterprise". Read as reaching paragraphs 2 and 3: they
//                  are in "this Article", which is headed "Re-use targets" (a point put to a lawyer). Two statements of the operator,
//                  valid for the calendar year in which they are stated; a statement of another year does not count.
//   Article 31(1)  a yearly report to the competent authority, the first for 2030, due within six months of the year's end.
//                  (Not modelled: the formats are set by the competent authorities, Article 31(4).)
//
// The addressee of Article 29 is the economic operator that USES the packaging, not the manufacturer; the register states
// the flow and the facts of the use, and nothing here decides whose obligation it is.

import { currentRows, dayOf } from './reuse-systems.mjs';

export const TRANSPORT_FORMATS = Object.freeze([
  'pallet', 'foldable_plastic_box', 'box', 'tray', 'plastic_crate', 'intermediate_bulk_container', 'pail', 'drum', 'canister',
  'flexible_format', 'pallet_wrapping_or_strap', 'not_listed_in_art_29_1',
]);
export const TRANSPORT_FLOWS = Object.freeze(['between_own_sites', 'to_linked_or_partner_enterprise', 'to_other_operator_same_member_state', 'other_flow']);

export const REUSE_TARGETS_APPLY_FROM = '2030-01-01';
export const DECISION_2026_429_IN_FORCE_FROM = '2026-05-26';

const FLOW_PARAGRAPH = Object.freeze({
  between_own_sites: '29(2)', to_linked_or_partner_enterprise: '29(2)', to_other_operator_same_member_state: '29(3)', other_flow: '29(1)',
});

// The exclusions of Article 29(4), as flags stated by the operator. Each limb is true / false / null.
export function exclusionsOf(row) {
  const flexible = row.transportFormat === 'flexible_format';
  const box = row.transportFormat === 'box';
  return [
    { limb: '29(4)(a)', stated: row.dangerousGoods ?? null },
    { limb: '29(4)(b)', stated: row.customDesignedMachinery ?? null },
    // Limb (c) concerns "flexible format"; limb (d) "cardboard boxes". Flags on any other format do not apply.
    { limb: '29(4)(c)', stated: flexible ? (row.flexibleFoodFeedContact ?? null) : false },
    { limb: '29(4)(d)', stated: box ? (row.cardboardBox ?? null) : false },
  ];
}

// One classification row. Returns the classification and an information-only preview.
//
//   paragraph        '29(2)' (own sites, linked or partner enterprises), '29(3)' (B2B in the same Member State), '29(1)' (the
//                    remaining flows: a share target only)
//   scope            'excluded_art_29_4' | 'exempt_decision_2026_429' | 'exempt_art_29_13' | 'out_of_scope' | 'in_scope' | 'unknown'
//   preview          'MEETS_FROM_2030' | 'DOES_NOT_MEET_FROM_2030' | 'UNKNOWN' for paragraph 29(2) and (3) in scope;
//                    'SHARE_TARGET_ONLY' for 29(1); null otherwise
// Article 29(13): 'exempt' (both conditions stated true for this calendar year), 'not_exempt' (one stated false for this year) or
// 'open' (a condition not stated, or stated for another calendar year).
export function microExemptionOf(row, day) {
  const sameYear = row.statedOn !== null && row.statedOn !== undefined && String(row.statedOn).slice(0, 4) === day.slice(0, 4);
  const micro = sameYear ? (row.microEnterprise ?? null) : null;
  const light = sameYear ? (row.atMostOneThousandKg ?? null) : null;
  if (micro === false || light === false) return { state: 'not_exempt', reason: null };
  if (micro === true && light === true) return { state: 'exempt', reason: null };
  return { state: 'open', reason: sameYear ? 'art_29_13_conditions_not_stated' : 'art_29_13_statement_for_another_calendar_year' };
}

export function classifyTransportPackaging({ row, reusable = null, reuseSystemStated = null, at = new Date() } = {}) {
  const day = dayOf(at);
  const paragraph = FLOW_PARAGRAPH[row.flowKind] ?? null;
  const base = { flowKind: row.flowKind, transportFormat: row.transportFormat, paragraph, appliesFrom: REUSE_TARGETS_APPLY_FROM, informationOnly: true, shareComputed: false };
  if (row.transportFormat === 'not_listed_in_art_29_1' || row.transportUse === false) {
    return { ...base, scope: 'out_of_scope', reason: row.transportUse === false ? 'not_used_for_transport' : 'format_not_listed_in_art_29_1', preview: null };
  }
  if (row.transportFormat === null || row.transportFormat === undefined || row.transportUse === null || row.transportUse === undefined) {
    return { ...base, scope: 'unknown', reason: 'format_or_use_not_stated', preview: null };
  }
  const exclusions = exclusionsOf(row);
  const excludedBy = exclusions.filter((item) => item.stated === true).map((item) => item.limb);
  if (excludedBy.length) return { ...base, scope: 'excluded_art_29_4', reason: excludedBy.join(', '), exclusions: excludedBy, preview: null };
  const exclusionsOpen = exclusions.some((item) => item.stated === null);
  // The decision exempts from 29(2) and (3) only; paragraph 1 stays.
  const decisionApplies = row.transportFormat === 'pallet_wrapping_or_strap' && row.palletStabilisationUse === true && day >= DECISION_2026_429_IN_FORCE_FROM;
  if (decisionApplies && (paragraph === '29(2)' || paragraph === '29(3)')) {
    return { ...base, scope: 'exempt_decision_2026_429', reason: 'decision_2026_429_art_1', preview: null };
  }
  const micro = microExemptionOf(row, day);
  if (micro.state === 'exempt') return { ...base, scope: 'exempt_art_29_13', reason: 'art_29_13_micro_enterprise_up_to_1000_kg', preview: null };
  if (paragraph === '29(1)') {
    return { ...base, scope: exclusionsOpen ? 'unknown' : 'in_scope', reason: exclusionsOpen ? 'art_29_4_exclusions_not_stated' : 'share_target_art_30_3_act_pending', preview: 'SHARE_TARGET_ONLY' };
  }
  if (row.transportFormat === 'pallet_wrapping_or_strap' && row.palletStabilisationUse === null) {
    return { ...base, scope: 'unknown', reason: 'pallet_wrapping_use_not_stated', preview: 'UNKNOWN' };
  }
  if (exclusionsOpen) return { ...base, scope: 'unknown', reason: 'art_29_4_exclusions_not_stated', preview: 'UNKNOWN' };
  if (micro.state === 'open') return { ...base, scope: 'unknown', reason: micro.reason, preview: 'UNKNOWN' };
  let preview = 'UNKNOWN';
  if (reusable === true && reuseSystemStated === true) preview = 'MEETS_FROM_2030';
  else if (reusable === false) preview = 'DOES_NOT_MEET_FROM_2030';
  return { ...base, scope: 'in_scope', reason: reusable === true && reuseSystemStated !== true ? 'reuse_system_not_stated' : null, preview };
}

// Every current classification of one packaging.
export function computeReuseTargets({ classifications = [], reusable = null, reuseSystemStated = null, at = new Date() } = {}) {
  const rows = currentRows(classifications);
  const results = rows.map((row) => classifyTransportPackaging({ row, reusable, reuseSystemStated, at }));
  const counts = {};
  for (const item of results) counts[item.preview ?? item.scope] = (counts[item.preview ?? item.scope] ?? 0) + 1;
  return {
    classified: rows.length > 0, appliesFrom: REUSE_TARGETS_APPLY_FROM, informationOnly: true,
    // The shares are not computed, and the text names the act that will say how.
    shares: { art_29_1_forty_percent: null, art_29_5_ten_percent: null, reason: 'equivalent_units_defined_by_implementing_act_art_30_3_not_adopted' },
    results, counts,
  };
}

// The inputs of the rules for Article 29(2) and 29(3) (review: the obligation "shall ensure that such packaging is reusable within
// a re-use system" does not wait for the act of Article 30(3); Article 30(4) concerns demonstrating shares, which no rule here reads).
// One pair per paragraph:
//   RowCount     the classified flows of that paragraph that are in scope or not yet decidable (excluded by Article 29(4), exempt by
//                Decision (EU) 2026/429 or Article 29(13), or out of scope, do not count). 0 = the duty does not arise on what is
//                stated; null = the packaging is a transport packaging and no flow is classified, so nothing can be said.
//   NotMetCount  how many of those flows are recorded as "not reusable"; null while a flow is undecided and none is recorded as not met.
// No share, no quantity, no percentage.
export function reuseTargetRuleInputs({ classifications = [], reusable = null, reuseSystemStated = null, packagingType = null, at = new Date() } = {}) {
  const rows = currentRows(classifications);
  const results = rows.map((row) => classifyTransportPackaging({ row, reusable, reuseSystemStated, at }));
  const inputs = {};
  const reasons = [];
  for (const [paragraph, name] of [['29(2)', 'Para2'], ['29(3)', 'Para3']]) {
    const rowKey = `derived.reuseTarget${name}RowCount`;
    const notMetKey = `derived.reuseTarget${name}NotMetCount`;
    if (rows.length === 0) {
      inputs[rowKey] = packagingType === 'transport' ? null : 0;
      inputs[notMetKey] = packagingType === 'transport' ? null : 0;
      if (packagingType === 'transport') reasons.push({ input: rowKey, reason: 'no_transport_classification_recorded' });
      continue;
    }
    const relevant = results.filter((item) => item.paragraph === paragraph && (item.scope === 'in_scope' || item.scope === 'unknown'));
    const notMet = relevant.filter((item) => item.preview === 'DOES_NOT_MEET_FROM_2030').length;
    const open = relevant.filter((item) => item.scope === 'unknown' || item.preview === 'UNKNOWN');
    inputs[rowKey] = relevant.length;
    inputs[notMetKey] = notMet > 0 ? notMet : (open.length ? null : 0);
    for (const item of open) if (notMet === 0) reasons.push({ input: notMetKey, flowKind: item.flowKind, reason: item.reason ?? 'reuse_not_stated' });
  }
  return { inputs, reasons };
}
