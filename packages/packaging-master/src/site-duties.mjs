// Articles 28, 32 and 33 and Annex VI, Part C, of Regulation (EU) 2025/40: the duties of the operator that offers refill or,
// as a final distributor in the HORECA sector, take-away products. They bind a premises, not a packaging, so this is a
// calculation of its own: the rule engine assesses packaging, and the result of a site is read by its own route.
//
// Official English text:
//
//   Article 28(1)  "Economic operators who offer the possibility to purchase products through refill shall inform end users"
//                  of the rules for refill (types of containers, hygiene standards, the end user's responsibility), "regularly
//                  updated" and "clearly displayed on the premises or otherwise provided".
//   Article 28(2)  refill stations comply with Part C of Annex VI: (a) clear information on hygiene standards, types of
//                  containers and contact details of the final distributor; (b) a measuring device or alternative means;
//                  (c) "the price paid by end users does not include the weight of the container".
//   Article 28(3)  packaging or containers offered at refill stations "are not provided free of charge" unless they meet Annex
//                  VI or are part of a deposit and return system.
//   Article 28(5)  "From 1 January 2030, final distributors with a sales area of more than 400 m 2 shall endeavour to dedicate
//                  10 % of that sales area to refill stations".
//   Article 32(1)  "By 12 February 2027" HORECA final distributors that make available hot or cold beverages (a) or
//                  ready-prepared food (b) in take-away packaging "shall provide a system for consumers to bring their own
//                  container to be filled"; 32(2) at no higher cost and no less favourable conditions, with information boards.
//   Article 33(1)  "By 12 February 2028" the same distributors "shall give consumers the option of obtaining the products in
//                  re-useable packaging within a system for re-use"; (2) information boards; (3) no higher cost; (4) "Final
//                  distributors shall be exempt from the application of this Article if they fall within the definition of a
//                  micro-enterprise"; (5) "From 2030, final distributors shall endeavour to offer 10 % of products".
//   Article 71     the Regulation applies from 12 August 2026.
//
// The micro-enterprise exemption is in Article 33(4) only. Article 32 has none and a micro-enterprise is judged under it.
// "Shall endeavour" (28(5), 33(5)) is never a failure: the result is INFORMATION.
//
// Statuses of a duty: PASS, FAIL, UNKNOWN, NOT_APPLICABLE, INFORMATION. FAIL comes only from a recorded statement that the
// duty is not fulfilled, for a duty that applies and whose date has come. A missing statement is UNKNOWN, also after the date.

import { dayOf, statedBy } from './reuse-systems.mjs';
import { resolveMicroEnterpriseStatus } from './index.mjs';

export const SITE_DUTIES = Object.freeze({
  art_28_1_refill_rules_informed: { article: '28(1)', from: '2026-08-12', group: 'refill' },
  art_28_2_refill_station_information: { article: '28(2), Annex VI Part C (a)', from: '2026-08-12', group: 'refill' },
  art_28_2_refill_measuring_device: { article: '28(2), Annex VI Part C (b)', from: '2026-08-12', group: 'refill' },
  art_28_2_refill_price_excludes_container_weight: { article: '28(2), Annex VI Part C (c)', from: '2026-08-12', group: 'refill' },
  art_28_3_containers_not_free_of_charge: { article: '28(3)', from: '2026-08-12', group: 'refill', mayBeNotApplicable: true },
  art_28_5_refill_area_endeavour: { article: '28(5)', from: '2030-01-01', group: 'refill_area', endeavour: true },
  art_32_1_own_container_beverages: { article: '32(1)(a)', from: '2027-02-12', group: 'own_container_beverages' },
  art_32_1_own_container_food: { article: '32(1)(b)', from: '2027-02-12', group: 'own_container_food' },
  art_32_2_price_and_conditions: { article: '32(2)', from: '2027-02-12', group: 'takeaway' },
  art_32_2_information_boards: { article: '32(2)', from: '2027-02-12', group: 'takeaway' },
  art_33_1_reuse_option: { article: '33(1)', from: '2028-02-12', group: 'takeaway_reuse_offer', microExempt: true },
  art_33_2_information_boards: { article: '33(2)', from: '2028-02-12', group: 'takeaway_reuse_offer', microExempt: true },
  art_33_3_price_and_conditions: { article: '33(3)', from: '2028-02-12', group: 'takeaway_reuse_offer', microExempt: true },
  art_33_5_reuse_share_endeavour: { article: '33(5)', from: '2030-01-01', group: 'takeaway_reuse_offer', microExempt: true, endeavour: true },
});
export const SITE_DUTY_KINDS = Object.freeze(Object.keys(SITE_DUTIES));
export const REFILL_AREA_THRESHOLD_M2 = 400;

// Three-valued helpers: true / false / null.
const and3 = (...values) => (values.some((v) => v === false) ? false : (values.every((v) => v === true) ? true : null));
const or3 = (...values) => (values.some((v) => v === true) ? true : (values.every((v) => v === false) ? false : null));

// Whether the duty applies to the site: { applies: true|false|null, reason }.
function applicability(duty, site, micro) {
  const definition = SITE_DUTIES[duty];
  const horeca = site.horecaSector ?? null;
  const beverages = site.makesBeveragesTakeAway ?? null;
  const food = site.makesReadyFoodTakeAway ?? null;
  const horecaBeverages = and3(horeca, beverages);
  const horecaFood = and3(horeca, food);
  let applies;
  let reasonWhenFalse;
  let reasonWhenNull;
  switch (definition.group) {
    case 'refill':
      applies = site.offersRefill ?? null; reasonWhenFalse = 'no_refill_offered'; reasonWhenNull = 'refill_not_stated'; break;
    case 'refill_area': {
      const area = site.salesAreaM2 ?? null;
      applies = area === null ? null : Number(area) > REFILL_AREA_THRESHOLD_M2;
      reasonWhenFalse = 'sales_area_not_above_400_m2'; reasonWhenNull = 'sales_area_not_stated'; break;
    }
    case 'own_container_beverages':
      applies = horecaBeverages; reasonWhenFalse = horeca === false ? 'not_horeca' : 'no_takeaway_beverages'; reasonWhenNull = 'horeca_or_takeaway_not_stated'; break;
    case 'own_container_food':
      applies = horecaFood; reasonWhenFalse = horeca === false ? 'not_horeca' : 'no_takeaway_ready_food'; reasonWhenNull = 'horeca_or_takeaway_not_stated'; break;
    default:
      applies = or3(horecaBeverages, horecaFood); reasonWhenFalse = horeca === false ? 'not_horeca' : 'no_takeaway_products'; reasonWhenNull = 'horeca_or_takeaway_not_stated';
  }
  if (applies === false) return { applies: false, reason: reasonWhenFalse };
  if (definition.microExempt) {
    // Article 33(4), and nowhere else.
    if (micro === true) return { applies: false, reason: 'micro_enterprise_exempt_art_33_4' };
    if (micro === null) return { applies: null, reason: applies === null ? reasonWhenNull : 'micro_enterprise_status_not_stated' };
  }
  if (applies === null) return { applies: null, reason: reasonWhenNull };
  return { applies: true, reason: null };
}

export function evaluateSiteDuty({ duty, site, statement = null, micro = null, at = new Date() }) {
  const definition = SITE_DUTIES[duty];
  const day = dayOf(at);
  const base = { duty, article: definition.article, from: definition.from, endeavour: definition.endeavour === true };
  if (day < definition.from) return { ...base, status: 'NOT_APPLICABLE', reason: 'before_application_date' };
  const where = applicability(duty, site, micro);
  if (where.applies === false) return { ...base, status: 'NOT_APPLICABLE', reason: where.reason };
  const outcome = statement?.outcome ?? null;
  if (outcome === 'fulfilled') return { ...base, status: 'PASS', reason: where.applies === null ? `applicability_unresolved_${where.reason}` : null };
  if (where.applies === null) return { ...base, status: 'UNKNOWN', reason: where.reason };
  if (outcome === 'not_applicable') return { ...base, status: 'NOT_APPLICABLE', reason: 'stated_not_applicable' };
  if (outcome === 'not_fulfilled') {
    // "Shall endeavour" is an effort, not a result: it never fails.
    return definition.endeavour ? { ...base, status: 'INFORMATION', reason: 'endeavour_not_reached' } : { ...base, status: 'FAIL', reason: 'stated_not_fulfilled' };
  }
  return { ...base, status: 'UNKNOWN', reason: 'not_stated' };
}

const overall = (duties) => {
  const statuses = duties.map((item) => item.status);
  if (statuses.includes('FAIL')) return 'FAIL';
  if (statuses.includes('UNKNOWN')) return 'UNKNOWN';
  if (statuses.includes('PASS')) return 'PASS';
  return statuses.length ? 'NOT_APPLICABLE' : 'UNKNOWN';
};

// The results of every site of one operator. `sites` are the current rows of `distribution_sites`, `statements` the current
// rows of `site_duty_statements`, `microStatements` the operator's micro-enterprise statements in the shape of
// `resolveMicroEnterpriseStatus` (operatorId, isMicroEnterprise, validFrom, validTo, supersedesId, id).
export function computeSiteDuties({ operatorId = null, sites = [], statements = [], microStatements = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const standingSites = statedBy(sites, day);
  const standingStatements = statedBy(statements, day);
  const micro = resolveMicroEnterpriseStatus({ statements: microStatements, operatorId, at });
  const results = standingSites.map((site) => {
    const duties = SITE_DUTY_KINDS.map((duty) => evaluateSiteDuty({
      duty, site, micro, at,
      statement: standingStatements.find((row) => row.siteReference === site.siteReference && row.dutyKind === duty) ?? null,
    }));
    return { siteReference: site.siteReference, countryCode: site.countryCode, overall: overall(duties), duties };
  });
  const counts = { PASS: 0, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 0, INFORMATION: 0 };
  for (const result of results) for (const item of result.duties) counts[item.status] += 1;
  return { operatorId, microEnterprise: micro, siteCount: results.length, overall: results.length ? overall(results.flatMap((r) => r.duties)) : 'UNKNOWN', counts, sites: results };
}

