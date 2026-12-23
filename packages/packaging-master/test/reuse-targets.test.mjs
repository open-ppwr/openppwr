import assert from 'node:assert/strict';
import test from 'node:test';
import { TRANSPORT_FLOWS, TRANSPORT_FORMATS, classifyTransportPackaging, computeReuseTargets, exclusionsOf, microExemptionOf } from '../src/reuse-targets.mjs';

const AT = new Date('2030-03-01T12:00:00.000Z');
const row = (extra = {}) => ({
  id: 'c1', supersedesId: null, flowKind: 'between_own_sites', transportFormat: 'plastic_crate', transportUse: true, palletStabilisationUse: null,
  dangerousGoods: false, customDesignedMachinery: false, flexibleFoodFeedContact: false, cardboardBox: false,
  // Article 29(13): stated for the calendar year of the assessment: not a micro-enterprise, so not exempt.
  statedOn: '2030-01-15', microEnterprise: false, atMostOneThousandKg: false, ...extra,
});
const classify = (extra, context = {}) => classifyTransportPackaging({ row: row(extra), at: AT, ...context });

test('the formats of Article 29(1) and the four flows are named', () => {
  assert.equal(TRANSPORT_FORMATS.length, 12);
  assert.equal(TRANSPORT_FLOWS.length, 4);
});

test('29(2) and 29(3): a packaging in scope is previewed against "reusable within a re-use system" (100 %, not a share)', () => {
  const own = classify({}, { reusable: true, reuseSystemStated: true });
  assert.equal(own.paragraph, '29(2)');
  assert.equal(own.scope, 'in_scope');
  assert.equal(own.preview, 'MEETS_FROM_2030');
  assert.equal(own.informationOnly, true);
  assert.equal(classify({ flowKind: 'to_linked_or_partner_enterprise' }, { reusable: true, reuseSystemStated: true }).paragraph, '29(2)');
  const b2b = classify({ flowKind: 'to_other_operator_same_member_state' }, { reusable: false });
  assert.equal(b2b.paragraph, '29(3)');
  assert.equal(b2b.preview, 'DOES_NOT_MEET_FROM_2030');
});

test('UNKNOWN: reusable but no re-use system stated, or reusable not stated', () => {
  assert.equal(classify({}, { reusable: true, reuseSystemStated: false }).preview, 'UNKNOWN');
  assert.equal(classify({}, { reusable: true, reuseSystemStated: false }).reason, 'reuse_system_not_stated');
  assert.equal(classify({}, { reusable: null }).preview, 'UNKNOWN');
});

test('29(1): the remaining flows are a share target only; no share is computed', () => {
  const result = classify({ flowKind: 'other_flow' }, { reusable: false });
  assert.equal(result.paragraph, '29(1)');
  assert.equal(result.preview, 'SHARE_TARGET_ONLY');
  const whole = computeReuseTargets({ classifications: [row({ flowKind: 'other_flow' })], reusable: false, at: AT });
  assert.equal(whole.shares.art_29_1_forty_percent, null);
  assert.equal(whole.shares.art_29_5_ten_percent, null);
  assert.match(whole.shares.reason, /art_30_3/u);
  assert.equal(whole.informationOnly, true);
});

test('Article 29(4) excludes: dangerous goods, custom-designed machinery packaging, flexible food contact, cardboard boxes', () => {
  assert.equal(classify({ dangerousGoods: true }).scope, 'excluded_art_29_4');
  assert.equal(classify({ dangerousGoods: true }).reason, '29(4)(a)');
  assert.equal(classify({ customDesignedMachinery: true }).reason, '29(4)(b)');
  assert.equal(classify({ transportFormat: 'flexible_format', flexibleFoodFeedContact: true }).reason, '29(4)(c)');
  assert.equal(classify({ transportFormat: 'box', cardboardBox: true }).reason, '29(4)(d)');
  assert.equal(classify({ dangerousGoods: true, flowKind: 'other_flow' }).scope, 'excluded_art_29_4', 'the exclusions cover paragraphs 1, 2 and 3');
});

test('negative control: a flag of limb (c) or (d) on another format does not exclude', () => {
  assert.equal(classify({ transportFormat: 'plastic_crate', flexibleFoodFeedContact: true }).scope, 'in_scope');
  assert.equal(classify({ transportFormat: 'plastic_crate', cardboardBox: true }).scope, 'in_scope');
  assert.deepEqual(exclusionsOf(row({ transportFormat: 'plastic_crate', cardboardBox: true })).map((item) => item.stated), [false, false, false, false]);
});

test('Decision (EU) 2026/429: pallet wrappings and straps for stabilisation are exempt from 29(2) and (3), and NOT from 29(1)', () => {
  const wrapping = { transportFormat: 'pallet_wrapping_or_strap', palletStabilisationUse: true };
  assert.equal(classify({ ...wrapping, flowKind: 'between_own_sites' }).scope, 'exempt_decision_2026_429');
  assert.equal(classify({ ...wrapping, flowKind: 'to_other_operator_same_member_state' }).scope, 'exempt_decision_2026_429');
  const share = classify({ ...wrapping, flowKind: 'other_flow' });
  assert.equal(share.scope, 'in_scope', 'the 40 % of paragraph 1 stays');
  assert.equal(share.preview, 'SHARE_TARGET_ONLY');
  // Negative controls: a wrapping not used for stabilisation, and any other format, are not exempt.
  assert.equal(classify({ transportFormat: 'pallet_wrapping_or_strap', palletStabilisationUse: false }, { reusable: false }).scope, 'in_scope');
  assert.equal(classify({ transportFormat: 'pallet', palletStabilisationUse: true }, { reusable: false }).scope, 'in_scope');
  assert.equal(classify({ ...wrapping }, {}).scope, 'exempt_decision_2026_429');
  // Not stated whether the wrapping serves stabilisation: unknown, not exempt.
  assert.equal(classify({ transportFormat: 'pallet_wrapping_or_strap', palletStabilisationUse: null }).scope, 'unknown');
  // The decision is in force from 26 May 2026.
  assert.equal(classifyTransportPackaging({ row: row({ ...wrapping, statedOn: '2026-01-01' }), at: new Date('2026-05-25T12:00:00Z') }).scope, 'in_scope');
  assert.equal(classifyTransportPackaging({ row: row(wrapping), at: new Date('2026-05-26T12:00:00Z') }).scope, 'exempt_decision_2026_429');
});

test('out of scope: a format that is not in the list of Article 29(1), or packaging not used for transport', () => {
  assert.equal(classify({ transportFormat: 'not_listed_in_art_29_1' }).scope, 'out_of_scope');
  assert.equal(classify({ transportUse: false }).reason, 'not_used_for_transport');
  assert.equal(classify({ transportUse: false }).preview, null);
});

test('UNKNOWN: format, use or an exclusion limb not stated', () => {
  assert.equal(classify({ transportFormat: null }).scope, 'unknown');
  assert.equal(classify({ transportUse: null }).scope, 'unknown');
  const open = classify({ dangerousGoods: null }, { reusable: true, reuseSystemStated: true });
  assert.equal(open.scope, 'unknown');
  assert.equal(open.preview, 'UNKNOWN', 'an exclusion that may apply keeps the preview open');
  assert.equal(computeReuseTargets({ classifications: [], at: AT }).classified, false);
});

test('a correction replaces its original', () => {
  const result = computeReuseTargets({ classifications: [row({ id: 'a', dangerousGoods: true }), row({ id: 'b', supersedesId: 'a', dangerousGoods: false })], reusable: false, at: AT });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].scope, 'in_scope');
});

test('Article 29(13): both conditions true for this calendar year exempt; one false does not; unstated or another year is open', () => {
  const exempt = classify({ microEnterprise: true, atMostOneThousandKg: true }, { reusable: false });
  assert.equal(exempt.scope, 'exempt_art_29_13');
  assert.equal(exempt.preview, null);
  assert.equal(classify({ microEnterprise: true, atMostOneThousandKg: false }, { reusable: false }).preview, 'DOES_NOT_MEET_FROM_2030', 'over 1 000 kg: not exempt');
  assert.equal(classify({ microEnterprise: false, atMostOneThousandKg: true }, { reusable: false }).preview, 'DOES_NOT_MEET_FROM_2030', 'not a micro-enterprise: not exempt');
  const unstated = classify({ microEnterprise: true, atMostOneThousandKg: null }, { reusable: false });
  assert.equal(unstated.scope, 'unknown');
  assert.equal(unstated.reason, 'art_29_13_conditions_not_stated');
  const otherYear = classify({ microEnterprise: true, atMostOneThousandKg: true, statedOn: '2029-12-31' }, { reusable: false });
  assert.equal(otherYear.scope, 'unknown');
  assert.equal(otherYear.reason, 'art_29_13_statement_for_another_calendar_year');
  assert.equal(microExemptionOf({ statedOn: '2030-02-01', microEnterprise: true, atMostOneThousandKg: true }, '2030-06-01').state, 'exempt');
  assert.equal(microExemptionOf({ statedOn: '2030-02-01' }, '2030-06-01').state, 'open');
});

test('rule inputs of Article 29(2) and (3): per paragraph, no share, no quantity', async () => {
  const { reuseTargetRuleInputs } = await import('../src/reuse-targets.mjs');
  const inputs = (rows, context = {}) => reuseTargetRuleInputs({ classifications: rows, at: AT, ...context });
  // Nothing classified: a transport packaging cannot be judged (null), another packaging has no stated duty (0).
  assert.deepEqual(inputs([], { packagingType: 'transport' }).inputs, { 'derived.reuseTargetPara2RowCount': null, 'derived.reuseTargetPara2NotMetCount': null, 'derived.reuseTargetPara3RowCount': null, 'derived.reuseTargetPara3NotMetCount': null });
  assert.equal(inputs([], { packagingType: 'sales' }).inputs['derived.reuseTargetPara2RowCount'], 0);
  // Own sites, not reusable: paragraph 2 not met; paragraph 3 has no flow.
  const own = inputs([row()], { reusable: false }).inputs;
  assert.equal(own['derived.reuseTargetPara2RowCount'], 1);
  assert.equal(own['derived.reuseTargetPara2NotMetCount'], 1);
  assert.equal(own['derived.reuseTargetPara3RowCount'], 0);
  // Reusable within a stated system: met (0). Reusable without a stated system: open (null). Excluded by 29(4)(a): the duty does not arise.
  assert.equal(inputs([row()], { reusable: true, reuseSystemStated: true }).inputs['derived.reuseTargetPara2NotMetCount'], 0);
  assert.equal(inputs([row()], { reusable: true, reuseSystemStated: false }).inputs['derived.reuseTargetPara2NotMetCount'], null);
  assert.equal(inputs([row({ dangerousGoods: true })], { reusable: false }).inputs['derived.reuseTargetPara2RowCount'], 0);
  // A flow recorded as not met decides, even beside an open one.
  const mixed = inputs([row(), row({ id: 'c2', flowKind: 'to_linked_or_partner_enterprise', dangerousGoods: null })], { reusable: false }).inputs;
  assert.equal(mixed['derived.reuseTargetPara2NotMetCount'], 1);
  // Paragraph 1 ("other_flow") is a share target: no input reads it.
  assert.equal(inputs([row({ flowKind: 'other_flow' })], { reusable: false }).inputs['derived.reuseTargetPara2RowCount'], 0);
});
