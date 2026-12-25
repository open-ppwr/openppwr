// Article 14, first paragraph, point (a) of Regulation (EU) 2025/40: an environmental claim about a packaging property for which the
// Regulation sets requirements may be made only where the property exceeds the applicable minimum requirement.
//
// This module compares the property a claim is about with the minimum, from what the product already records, and only where the
// text of the Regulation itself gives the minimum:
//
//   heavy_metals                  Article 5(4): the sum must not exceed 100 mg/kg, so "exceeding the minimum" is a sum below 100.
//   pfas                          Article 5(5): for food-contact packaging, from 12 August 2026; a result at or above a limit is not beyond.
//   recycled_content              Article 7(1) and 7(2): the percentages of the text, from the date the product reads as reached
//                                 (it depends on the implementing act of Article 7(8)); the figure must be above the percentage.
//   industrial_compostability     Article 9(1): for the two formats named there, from 12 February 2028, being compostable is the
//   home_compostability           minimum itself; home compostability is the minimum only where a Member State requires it.
//
// The other properties have no minimum the product can compare: recyclability grades (Article 6), rotations for re-use (Article 11)
// and the empty space method (Article 24(2)) wait for acts of the Commission, and minimisation (Article 10) and substances of
// concern (Article 5(1)) have no number in the text. Nothing is invented for them: such a claim is "not_comparable".
//
// Missing data is "unknown", never "beyond". A claim that states no property is "unknown" as well: nothing is concluded from silence.

import { minimumPercent } from './plant-average.mjs';

export const CLAIM_PROPERTIES = Object.freeze([
  'heavy_metals', 'pfas', 'recycled_content', 'industrial_compostability', 'home_compostability',
  'recyclability', 'reusability', 'minimisation', 'empty_space', 'substances_of_concern', 'other',
]);

const PACKAGING_APPLIES_FROM = '2026-08-12';
const ART_7_1_EARLIEST = '2030-01-01';
const ART_9_1_APPLIES_FROM = '2028-02-12';
const HEAVY_METALS_LIMIT_MG_PER_KG = 100;
const PFAS_LIMITS = Object.freeze({ singleMaxPpb: 25, targetedSumPpb: 250, totalPpm: 50 });

const known = (value) => value !== null && value !== undefined;

function heavyMetals({ sumMgPerKg = null, limitSatisfied = null } = {}) {
  if (limitSatisfied === false) return 'not_beyond';
  if (!known(sumMgPerKg)) return 'unknown';
  const sum = Number(sumMgPerKg);
  if (sum < HEAVY_METALS_LIMIT_MG_PER_KG) return 'beyond';
  // Exactly at the limit is met, not exceeded. Above it under a derogation, what the minimum is cannot be read from the record.
  return sum === HEAVY_METALS_LIMIT_MG_PER_KG ? 'not_beyond' : 'unknown';
}

function pfas({ foodContact = null, ...figures } = {}) {
  if (foodContact === false) return 'no_requirement';
  if (foodContact !== true) return 'unknown';
  const entries = Object.entries(PFAS_LIMITS).map(([name, limit]) => [figures[name], limit]);
  if (entries.some(([value, limit]) => known(value) && Number(value) >= limit)) return 'not_beyond';
  return entries.every(([value]) => known(value)) ? 'beyond' : 'unknown';
}

function recycledContent(day, { category = null, reached71 = null, average71 = null, reached72 = null, average72 = null } = {}) {
  if (day < ART_7_1_EARLIEST) return 'no_requirement';
  if (!known(category)) return 'unknown';
  const later = reached72 === true;
  if (!later && reached71 !== true) return 'unknown';
  const minimum = minimumPercent(later ? 'art_7_2' : 'art_7_1', category);
  if (minimum === null) return 'no_requirement';
  const average = later ? average72 : average71;
  if (!known(average)) return 'unknown';
  return Number(average) > minimum ? 'beyond' : 'not_beyond';
}

function compostability(day, kind, { formatApplies = null, homeRequiredMarketCount = null } = {}) {
  if (day < ART_9_1_APPLIES_FROM || formatApplies === false) return 'no_requirement';
  if (formatApplies !== true) return 'unknown';
  if (kind === 'industrial_compostability') return 'not_beyond';
  if (!known(homeRequiredMarketCount)) return 'unknown';
  return homeRequiredMarketCount > 0 ? 'not_beyond' : 'beyond';
}

export function compareClaimWithMinimum({ property = null, at = new Date(), record = {} } = {}) {
  const day = (at instanceof Date ? at : new Date(at)).toISOString().slice(0, 10);
  if (!known(property)) return 'unknown';
  if (day < PACKAGING_APPLIES_FROM) return 'no_requirement';
  switch (property) {
    case 'heavy_metals': return heavyMetals(record.heavyMetals);
    case 'pfas': return pfas(record.pfas);
    case 'recycled_content': return recycledContent(day, record.recycledContent);
    case 'industrial_compostability':
    case 'home_compostability': return compostability(day, property, record.compostability);
    default: return 'not_comparable';
  }
}

// comparableCount     standing claims that the record could be compared for, or that leave open whether it could
// notBeyondCount      claims the record shows as not exceeding the minimum; null while no such claim is found and one is open; 0 only
//                     when every comparable claim is shown to exceed it (and when there is nothing to compare)
export function computeClaimMinimumComparison({ claims = [], at = new Date(), record = {} } = {}) {
  const verdicts = claims.map((claim) => compareClaimWithMinimum({
    property: claim?.regulatedProperty ?? claim?.regulated_property ?? null, at, record,
  }));
  const comparable = verdicts.filter((verdict) => verdict !== 'not_comparable' && verdict !== 'no_requirement');
  const notBeyond = comparable.filter((verdict) => verdict === 'not_beyond').length;
  return {
    verdicts,
    comparableCount: comparable.length,
    notBeyondCount: notBeyond > 0 ? notBeyond : (comparable.includes('unknown') ? null : 0),
  };
}
