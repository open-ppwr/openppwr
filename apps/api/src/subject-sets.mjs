// SPDX-License-Identifier: Apache-2.0
//
// The set of subjects a rule is about.
//
// A rule has a subject kind (see `packages/assessment/src/subjects.mjs`); this file answers, per kind, which subjects there are for the rule to be
// judged about, from the data. The functions are pure: they take what the readers in `subject-inputs.mjs` loaded and return the subjects, in a fixed order.
//
//   packaging              every packaging
//   packaging_market       every packaging x every country it is made available in (the same set of countries the engine reads, `marketsOf`)
//   operator               the manufacturers (what `loadOperatorSubjectInputs` returns)
//   operator_market        the producers x the Member States where a packaging of theirs has a market
//   operator_market_year   the same pairs x the years for which a report is due or a quantity exists
//   plant_year             the plants of the tenant x the calendar years in which a packaging was produced there (what `loadPlantYearSubjectInputs`
//                          returns); without that data no subject exists and every packaging is named as without one
//
// A subject that cannot be established does not disappear. A packaging that belongs to no subject of a kind the rule needs (no producer linked to its
// market, no market, no manufacturer) is listed in `unassigned` with the link that is missing; the evaluation gives it a result about the packaging that
// is UNKNOWN and names the link (a missing record is neither a pass nor silence).

import { SUBJECT_KINDS, SUBJECT_KEY_SEPARATOR, marketsOf, subjectKey } from '@openppwr/assessment';

export const OPERATOR_KINDS = Object.freeze(['operator', 'operator_market', 'operator_market_year']);
// The kinds whose subjects are computed from their own registers and judged once each, whatever the number of their packagings.
export const COMPUTED_KINDS = Object.freeze([...OPERATOR_KINDS, 'plant_year']);
/** Kinds whose subject is a packaging: their results carry `packaging_id` and are written by the pass over the packagings. */
export const PACKAGING_KINDS = Object.freeze(['packaging', 'packaging_market']);
/** The link a packaging is missing when it belongs to no subject of a kind. */
export const MISSING_PLANT_YEAR_SUBJECTS = 'plant_year_subjects';
export const MISSING_MARKET = 'market';

const byKey = (left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
const entry = (kind, subject) => ({ kind, subject, key: subjectKey(kind, subject) });

/**
 * The countries a packaging is made available in, sorted: the set the engine reads (`marketsOf`: the markets in `input.markets` and the main country).
 * `input` has `country` and `markets`; a value that is not two capital letters (an empty country of a packaging that has none) is not a market.
 */
export function packagingMarketCountries(input) {
  return [...marketsOf(input)].filter((country) => typeof country === 'string' && /^[A-Z]{2}$/u.test(country)).sort();
}

export function subjectSetPackaging({ packagings }) {
  return { kind: 'packaging', supported: true, subjects: packagings.map((item) => entry('packaging', { packagingId: item.id })).sort(byKey), unassigned: [] };
}

export function subjectSetPackagingMarket({ packagings }) {
  const subjects = [];
  const unassigned = [];
  const notApplicable = [];
  for (const item of packagings) {
    const countries = packagingMarketCountries(item);
    // A packaging recorded on markets it has all left is not one that lacks a market: the rules about a market do not apply to it now.
    if (!countries.length && (item.withdrawnMarkets ?? []).length) { notApplicable.push({ packagingId: item.id, country: null, reason: 'market_withdrawn' }); continue; }
    if (!countries.length) { unassigned.push({ packagingId: item.id, country: null, missing: MISSING_MARKET }); continue; }
    for (const country of countries) subjects.push(entry('packaging_market', { packagingId: item.id, country }));
  }
  return { kind: 'packaging_market', supported: true, subjects: subjects.sort(byKey), unassigned: unassigned.sort((left, right) => (left.packagingId < right.packagingId ? -1 : 1)), notApplicable };
}

/** `operator` is what `loadOperatorSubjectInputs` returns: Maps from the key to { subject, inputs } per kind, and `unassigned` per kind. */
export function subjectSetOperator(kind, { operator }) {
  if (!OPERATOR_KINDS.includes(kind)) throw new TypeError(`Not an operator subject kind: ${String(kind)}`);
  const found = operator?.[kind];
  const subjects = [...(found?.values() ?? [])].map((item) => entry(kind, item.subject)).sort(byKey);
  return { kind, supported: true, subjects, unassigned: [...(operator?.unassigned?.[kind] ?? [])], notApplicable: [...(operator?.notApplicable?.[kind] ?? [])] };
}

// A plant and year is a subject only where a packaging was produced in that plant in that year (`plant` is what `loadPlantYearSubjectInputs` returns:
// a Map from the key to { subject, inputs }, and the packagings that belong to none). Without plant data a rule of this kind has no subject, and the result
// is not silence: every packaging is named as without one.
export function subjectSetPlantYear({ packagings, plant = null }) {
  if (plant) {
    const subjects = [...plant.subjects.values()].map((item) => entry('plant_year', item.subject)).sort(byKey);
    return { kind: 'plant_year', supported: true, subjects, unassigned: [...plant.unassigned], notApplicable: [...(plant.notApplicable ?? [])] };
  }
  return { kind: 'plant_year', supported: false, subjects: [], unassigned: packagings.map((item) => ({ packagingId: item.id, country: null, missing: MISSING_PLANT_YEAR_SUBJECTS })).sort((left, right) => (left.packagingId < right.packagingId ? -1 : 1)) };
}

/** `data`: { packagings: [{ id, country, markets }], operator } (see `loadSubjectUniverse`). */
export function subjectSetOf(kind, data) {
  switch (kind) {
    case 'packaging': return subjectSetPackaging(data);
    case 'packaging_market': return subjectSetPackagingMarket(data);
    case 'operator': case 'operator_market': case 'operator_market_year': return subjectSetOperator(kind, data);
    case 'plant_year': return subjectSetPlantYear(data);
    default: throw Object.assign(new TypeError(`Unknown subject kind: ${String(kind)}`), { code: 'SUBJECT_KIND_UNKNOWN' });
  }
}

// ---- the identifiers a background run puts in its chunks ---------------------------------------------------------------------------------
//
// A chunk is a list of text keys. A packaging is its own identifier (as before); every other subject is `<kind>U+001F<key of the subject>`. A packaging
// identifier cannot contain U+001F, so the two are never confused.

export function chunkKeyOf(kind, subject) {
  return kind === 'packaging' ? subject.packagingId : `${kind}${SUBJECT_KEY_SEPARATOR}${subjectKey(kind, subject)}`;
}

/** { kind, key } of a chunk key, or null for a key that fits no kind. */
export function parseChunkKey(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  const separator = text.indexOf(SUBJECT_KEY_SEPARATOR);
  if (separator < 0) return { kind: 'packaging', key: text };
  const kind = text.slice(0, separator);
  if (!SUBJECT_KINDS.includes(kind) || kind === 'packaging') return null;
  return { kind, key: text.slice(separator + 1) };
}

/** Splits the keys of a chunk into packaging identifiers and the keys of other subjects, by kind. */
export function splitChunkKeys(keys) {
  const packagingIds = [];
  const subjects = new Map();
  for (const text of keys) {
    const parsed = parseChunkKey(text);
    if (!parsed) throw Object.assign(new TypeError('A chunk holds a key that fits no subject kind.'), { code: 'CHUNK_KEY_INVALID' });
    if (parsed.kind === 'packaging') { packagingIds.push(parsed.key); continue; }
    if (!subjects.has(parsed.kind)) subjects.set(parsed.kind, new Set());
    subjects.get(parsed.kind).add(parsed.key);
  }
  return { packagingIds, subjects };
}

/** The reasons of a NOT_APPLICABLE result about a packaging, as written in its trace; each has a sentence in every language (`localizedTrace`). */
export const NOT_APPLICABLE_REASONS = Object.freeze(['market_outside_union', 'market_withdrawn', 'not_a_first_market', 'no_plastic', 'exempt', 'no_full_year_due']);

/** The codes of a result about a packaging that only say the packaging has no subject to be judged as: the gap guard (migration 116) does not count them as a judgement of the packaging. */
export const NO_SUBJECT_RESULT_CODES = Object.freeze(['subject_unassigned', 'subject_assigned', ...NOT_APPLICABLE_REASONS]);

/** Why a link that does not need a rule leaves that rule without a producer to judge: the reason of the NOT_APPLICABLE result about the packaging, or null. */
export const linkExcludedReason = (link, ruleId) => {
  if ((link.notFor ?? []).includes(ruleId)) return 'not_a_first_market';
  if (link.onlyFor !== undefined && !link.onlyFor.includes(ruleId)) return 'market_withdrawn';
  return null;
};

/**
 * Why a rule of a kind other than packaging does not apply to a packaging that belongs to no subject of the kind and misses no link for the rule; null when it does
 * apply or a subject answers for it. A rule in force always leaves a result or a named gap about each packaging, and this is the "does not apply" half of it.
 *   covered          a subject of the kind has the packaging among its packagings
 *   leftAllMarkets   (kind packaging_market) the packaging was recorded on markets and has left every one of them
 *   links            the unassigned links of the packaging for this kind (items with notFor / onlyFor)
 *   named            the entries of the set's `notApplicable` for the packaging: [{ reason }]
 */
export function notApplicableReasonFor({ kind, ruleId, covered = false, leftAllMarkets = false, links = [], named = [] }) {
  if (kind === 'packaging_market') return leftAllMarkets ? 'market_withdrawn' : null;
  if (covered) return null;
  for (const link of links) {
    const reason = linkExcludedReason(link, ruleId);
    if (reason) return reason;
  }
  if (named.length) return named[0].reason;
  return kind === 'operator_market_year' ? 'no_full_year_due' : null;
}

/** The packagings the rules of a kind do not apply to, with the reason, per packaging: Map packagingId -> [{ kind, country, reason }]. */
export function notApplicableByPackaging(sets) {
  const found = new Map();
  for (const set of sets) {
    for (const item of set.notApplicable ?? []) {
      if (!found.has(item.packagingId)) found.set(item.packagingId, []);
      found.get(item.packagingId).push({ kind: set.kind, country: item.country, reason: item.reason });
    }
  }
  return found;
}

/** The packagings that belong to no subject of the kind, with the link missing, grouped per packaging. */
export function unassignedByPackaging(sets) {
  const found = new Map();
  for (const set of sets) {
    for (const item of set.unassigned) {
      if (!found.has(item.packagingId)) found.set(item.packagingId, []);
      found.get(item.packagingId).push({ kind: set.kind, country: item.country, missing: item.missing, ...(item.notFor ? { notFor: item.notFor } : {}), ...(item.onlyFor ? { onlyFor: item.onlyFor } : {}) });
    }
  }
  return found;
}
