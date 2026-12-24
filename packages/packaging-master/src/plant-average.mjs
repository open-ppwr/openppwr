// Article 7 of Regulation (EU) 2025/40: minimum recycled content in plastic packaging, "calculated as an average per
// manufacturing plant and year".
//
// Text (official English, line numbers of the consolidated text file the project keeps with the rule sources):
//   Article 7(1), line 704: "By 1 January 2030 or 3 years from the date of entry into force of the implementing act referred
//     to in paragraph 8 of this Article, whichever is the latest, any plastic part of packaging placed on the market shall
//     contain the following minimum percentage of recycled content recovered from post-consumer plastic waste, per packaging
//     type and format as referred to in Table 1 of Annex II, calculated as an average per manufacturing plant and year:"
//     (a) line 706 "30 % for contact-sensitive packaging made from polyethylene terephthalate (PET) as the major component,
//     except single-use plastic beverage bottles;" (b) line 708 "10 % for contact-sensitive packaging made from plastic
//     materials other than PET, except single-use plastic beverage bottles;" (c) line 710 "30 % for single-use plastic
//     beverage bottles;" (d) line 712 "35 % for plastic packaging other than those referred to in points (a), (b) and (c) of
//     this paragraph."
//   Article 7(2), line 713: "By 1 January 2040, any plastic part of packaging placed on the market shall contain the
//     following minimum percentage of recycled content [...] calculated as an average per manufacturing plant and year:"
//     (a) line 715 "50 % for contact-sensitive packaging made from PET as the major component, except single-use plastic
//     beverage bottles;" (b) line 717 "25 % for contact-sensitive packaging made from plastic materials other than PET,
//     except single-use plastic beverage bottles;" (c) line 719 "65 % for single-use plastic beverage bottles;" (d) line 721
//     "65 % for plastic packaging other than those referred to in points (a), (b) and (c) of this paragraph."
//   Article 7(8), line 751: the Commission "shall adopt implementing acts establishing the methodology for the calculation and
//     verification of the percentage of recycled content".
//   Article 7(11), line 761: "By 1 January 2029 or 24 months from the date of entry into force of the implementing act
//     referred to in paragraph 8, whichever is the latest, the calculation and verification of the percentage of recycled
//     content contained in packaging under paragraph 1 shall comply with the rules laid down in the implementing act".
//   Article 7(13): the Commission may adjust the percentages of paragraphs 1 and 2 by delegated act; the figures below are the
//     figures of the text as published and are not read from any act.
//
// What the calculation here is: a WORKING calculation. The average per manufacturing plant and year is weighted by the
// plastic mass of each packaging times the number of pieces the plant made. It is not the methodology of the implementing act
// of Article 7(8), which does not exist yet, so nothing computed here is a verdict. A rule that uses it answers UNKNOWN until
// the date the act sets (`computeRecycledContentActGate`), never FAIL and never PASS before it.
//
// A packaging whose plastic mass or recycled share is not established is NAMED with its reason; it is never counted as zero.
// Sums and averages are exact (`exact-decimal.mjs`).

import { SCALE, formatDecimal, parseDecimal, percentOf } from './exact-decimal.mjs';

const lineOf = (text, line) => Object.freeze({ text, line });
const minimum = (percent, quote, line) => Object.freeze({ percent, quote, line });

// The four categories of Article 7(1) and 7(2), keyed as `computeRecycledContentCategory` names them.
export const RECYCLED_CONTENT_CATEGORIES = Object.freeze({
  contact_sensitive_pet: 'a',
  contact_sensitive_other_plastic: 'b',
  single_use_plastic_beverage_bottle: 'c',
  other_plastic: 'd',
});

export const RECYCLED_CONTENT_MINIMA = Object.freeze({
  'art_7_1': Object.freeze({
    appliesFrom: lineOf('1 January 2030', 704),
    contact_sensitive_pet: minimum(30, '30 % for contact-sensitive packaging made from polyethylene terephthalate (PET) as the major component, except single-use plastic beverage bottles;', 706),
    contact_sensitive_other_plastic: minimum(10, '10 % for contact-sensitive packaging made from plastic materials other than PET, except single-use plastic beverage bottles;', 708),
    single_use_plastic_beverage_bottle: minimum(30, '30 % for single-use plastic beverage bottles;', 710),
    other_plastic: minimum(35, '35 % for plastic packaging other than those referred to in points (a), (b) and (c) of this paragraph.', 712),
  }),
  'art_7_2': Object.freeze({
    appliesFrom: lineOf('1 January 2040', 713),
    contact_sensitive_pet: minimum(50, '50 % for contact-sensitive packaging made from PET as the major component, except single-use plastic beverage bottles;', 715),
    contact_sensitive_other_plastic: minimum(25, '25 % for contact-sensitive packaging made from plastic materials other than PET, except single-use plastic beverage bottles;', 717),
    single_use_plastic_beverage_bottle: minimum(65, '65 % for single-use plastic beverage bottles;', 719),
    other_plastic: minimum(65, '65 % for plastic packaging other than those referred to in points (a), (b) and (c) of this paragraph.', 721),
  }),
});

export const ART_7_2_APPLIES_FROM = '2040-01-01';
export const WORKING_CALCULATION_NOTICE = 'Working calculation, not the method of the implementing act of Article 7(8): the average per manufacturing plant and year is weighted by the plastic mass of each packaging times the pieces made. It is information, not a result of conformity.';

export function minimumPercent(paragraph, category) {
  const table = RECYCLED_CONTENT_MINIMA[paragraph];
  const entry = table?.[category];
  return entry === undefined || typeof entry.percent !== 'number' ? null : entry.percent;
}

// ---------------------------------------------------------------------------------------------------------------------
// Dates: "3 years" and "24 months" from the entry into force of the act of Article 7(8).

export function addMonths(isoDate, months) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(isoDate ?? '');
  if (match === null) return null;
  const year = Number(match[1]);
  const index = (Number(match[2]) - 1) + months;
  const targetYear = year + Math.floor(index / 12);
  const targetMonth = ((index % 12) + 12) % 12;
  const last = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const day = Math.min(Number(match[3]), last);
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// The date from which a recycled-content result may be read against the methodology of the act of Article 7(8).
//   art_7_1  "By 1 January 2030 or 3 years from the date of entry into force of the implementing act [...], whichever is the
//            latest" (line 704): the later of 2030-01-01 and the day 36 months after the entry into force.
//   art_7_2  Article 7(11), line 761: "By 1 January 2029 or 24 months from the date of entry into force of the implementing
//            act [...], whichever is the latest" the calculation and verification comply with the act: the later of
//            2029-01-01 and the day 24 months after the entry into force. (The 2040 date of Article 7(2) is the rule's own
//            `effectiveFrom`.)
// `reached` is true on or after that date; before it, and while no act is in force, it is null: the question is not
// decided, which is UNKNOWN with a reason, never "does not apply" and never a result. The exact day a period "from the date of
// entry into force" ends is a question for a lawyer; the day computed here is the same calendar day of the later month.
export function computeRecycledContentActGate({ paragraph, act = null, at = new Date() } = {}) {
  const rule = { art_7_1: { floor: '2030-01-01', months: 36 }, art_7_2: { floor: '2029-01-01', months: 24 } }[paragraph];
  if (rule === undefined) throw new TypeError(`paragraph must be art_7_1 or art_7_2, got ${String(paragraph)}`);
  const day = (at instanceof Date ? at : new Date(at)).toISOString().slice(0, 10);
  const enteredIntoForceOn = act?.enteredIntoForceOn ?? null;
  if (enteredIntoForceOn === null) return { reached: null, reachedOn: null, reason: 'implementing_act_not_in_force' };
  const later = addMonths(enteredIntoForceOn, rule.months);
  const reachedOn = later === null ? null : (later > rule.floor ? later : rule.floor);
  if (reachedOn === null) return { reached: null, reachedOn: null, reason: 'implementing_act_date_invalid' };
  return day >= reachedOn ? { reached: true, reachedOn, reason: null } : { reached: null, reachedOn, reason: 'before_date_set_by_act' };
}

// ---------------------------------------------------------------------------------------------------------------------
// The average per manufacturing plant and year.

const intOf = (value) => {
  if (typeof value === 'bigint') return value > 0n ? value : null;
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : (typeof value === 'string' ? value.trim() : '');
  return /^[0-9]+$/u.test(text) && BigInt(text) > 0n ? BigInt(text) : null;
};

const isExcluded = (category) => typeof category === 'string' && category.startsWith('excluded_');

/**
 * @param plantCode      the plant the average is for
 * @param calendarYear   the year
 * @param production     rows { packagingId, plantCode, calendarYear, unitsProduced } (current rows only)
 * @param profiles       Map or object packagingId -> { category, categoryReason, plasticMassG, recycledPlasticMassG,
 *                       massReason, annexIICategory }; masses per piece in grams, null when the bill of materials does not
 *                       establish them
 */
// The percentage cut off (not rounded) at `places` decimals, as a number.
function floorPercent(numerator, denominator, places) {
  if (denominator <= 0n || numerator < 0n) return null;
  const factor = 10n ** BigInt(places);
  const scaled = (numerator * 100n * factor) / denominator;
  return Number(`${(scaled / factor).toString()}.${(scaled % factor).toString().padStart(places, '0')}`);
}

// What is known of the weight of an undetermined packaging, so that the effect it could have on an average can be bounded: the plastic mass of the
// pieces made and, when the recycled mass is established, the recycled mass of them. Null when the figure is not known.
function knownMasses(profile, units) {
  const plastic = profile ? parseDecimal(profile.plasticMassG) : null;
  const recycled = profile ? parseDecimal(profile.recycledPlasticMassG) : null;
  return {
    weightedPlasticMassG: plastic !== null && plastic > 0n && units !== null ? formatDecimal(plastic * units) : null,
    weightedRecycledMassG: recycled !== null && units !== null ? formatDecimal(recycled * units) : null,
  };
}

export function computePlantYearAverage({ plantCode, calendarYear, production = [], profiles = {} } = {}) {
  const profileOf = (id) => (profiles instanceof Map ? profiles.get(id) : profiles[id]);
  const rows = production.filter((row) => row.plantCode === plantCode && Number(row.calendarYear) === Number(calendarYear));
  const groups = new Map();
  const undetermined = [];
  const excluded = [];
  for (const row of rows) {
    const units = intOf(row.unitsProduced);
    const profile = profileOf(row.packagingId);
    if (units === null) { undetermined.push({ packagingId: row.packagingId, reason: 'units_not_a_positive_whole_number', ...knownMasses(null, null) }); continue; }
    if (profile === undefined || profile === null) { undetermined.push({ packagingId: row.packagingId, reason: 'packaging_profile_missing', ...knownMasses(null, units) }); continue; }
    if (isExcluded(profile.category)) { excluded.push({ packagingId: row.packagingId, reason: profile.category }); continue; }
    if (profile.category === null || profile.category === undefined) { undetermined.push({ packagingId: row.packagingId, reason: profile.categoryReason ?? 'category_not_established', ...knownMasses(profile, units) }); continue; }
    // Every plastic part is below 5 % of the unit (Article 7(5)(b)) or the packaging holds no plastic: nothing of it is in the average.
    if (profile.noQualifyingPlastic === true) { excluded.push({ packagingId: row.packagingId, reason: 'no_plastic_part_of_five_percent_or_more' }); continue; }
    const plastic = parseDecimal(profile.plasticMassG);
    const recycled = parseDecimal(profile.recycledPlasticMassG);
    if (plastic === null || recycled === null || plastic <= 0n) { undetermined.push({ packagingId: row.packagingId, reason: profile.massReason ?? 'plastic_mass_not_established', ...knownMasses(profile, units) }); continue; }
    const key = `${profile.category}|${profile.annexIICategory ?? ''}`;
    const group = groups.get(key) ?? { category: profile.category, annexIICategory: profile.annexIICategory ?? null, packagingIds: [], members: [], units: 0n, plasticMass: 0n, recycledMass: 0n };
    group.packagingIds.push(row.packagingId);
    group.members.push({ packagingId: row.packagingId, weightedPlasticMassG: formatDecimal(plastic * units), weightedRecycledMassG: formatDecimal(recycled * units) });
    group.units += units;
    group.plasticMass += plastic * units;
    group.recycledMass += recycled * units;
    groups.set(key, group);
  }
  // An undetermined packaging could belong to any group, so no average of this plant is complete while one is named.
  const complete = undetermined.length === 0;
  const items = [...groups.values()].sort((a, b) => `${a.category}${a.annexIICategory}`.localeCompare(`${b.category}${b.annexIICategory}`)).map((group) => {
    const average = percentOf(group.recycledMass, group.plasticMass, 6);
    return {
      category: group.category,
      categoryPoint: RECYCLED_CONTENT_CATEGORIES[group.category] ?? null,
      annexIICategory: group.annexIICategory,
      packagingIds: group.packagingIds.sort(),
      // The packagings of the group one by one (masses weighted by the pieces made), for the bound that must treat each packaging on its own.
      members: group.members.sort((a, b) => a.packagingId.localeCompare(b.packagingId)),
      units: group.units.toString(),
      weightedPlasticMassG: formatDecimal(group.plasticMass),
      weightedRecycledMassG: formatDecimal(group.recycledMass),
      averagePercent: average === null ? null : average.text,
      averageValue: average === null ? null : average.value,
      // The figure a rule compares: the average cut off, never rounded up, at the same six places. A rounded 35.000000 may stand for 34.9999997, which is below 35.
      averageFloorValue: average === null ? null : floorPercent(group.recycledMass, group.plasticMass, 6),
      exact: average === null ? null : average.exact,
      complete,
    };
  });
  return { plantCode, calendarYear: Number(calendarYear), items, undetermined, excluded, complete, scale: SCALE, notice: WORKING_CALCULATION_NOTICE, informationOnly: true };
}

// The figure a rule compares for ONE packaging: the lowest average among the plants that made it in the year.
// A plant with an undetermined packaging has no usable average. If every plant has one, the figure is the lowest. If some
// plant has none, the figure is the lowest KNOWN one only when it is already below the minimum (a recorded shortfall is not
// hidden by an unknown plant); otherwise null, because the unknown plant could be the one below the minimum.
export function derivePlantAverageInput({ packagingId, category, annexIICategory = null, perPlant = [], thresholdPercent } = {}) {
  if (typeof thresholdPercent !== 'number') throw new TypeError('thresholdPercent is required');
  if (perPlant.length === 0) return { value: null, reason: 'no_plant_production_recorded' };
  const known = [];
  let unknown = 0;
  for (const plant of perPlant) {
    const group = plant.result?.complete === true
      ? plant.result.items.find((item) => item.category === category && item.annexIICategory === (annexIICategory ?? null) && item.packagingIds.includes(packagingId))
      : undefined;
    if (group === undefined || group.averageValue === null) unknown += 1;
    else known.push(group.averageFloorValue ?? group.averageValue);
  }
  if (known.length === 0) return { value: null, reason: 'plant_average_not_established' };
  const lowest = Math.min(...known);
  if (unknown === 0) return { value: lowest, reason: null };
  return lowest < thresholdPercent ? { value: lowest, reason: null } : { value: null, reason: 'a_plant_average_is_not_established' };
}

// ---------------------------------------------------------------------------------------------------------------------
// The shortfall that no completion of the data can lift.
//
// A packaging of the plant whose group of Table 1 of Annex II, category, mass or share is not established could land in any group of the plant, or in a
// group of its own, or (when its category is not established) outside the category altogether. A verdict may stand on incomplete data only in one
// direction: a shortfall that exists in EVERY such completion. A figure above the minimum is never a PASS then, however it was computed.
//
// Every group is judged by the sign of  excess = recycled * 100 - minimum * plastic  (exact, no division). The excess of a group is the sum of the excess of
// its packagings, so a partition of the packagings into groups always leaves the sum of the excess of all groups as it was, whatever the partition.
//   - A group whose excess stays negative even when every packaging that could join it brings its best excess (a packaging that is not established joins
//     with its recorded recycled mass, or with 100 % of its plastic when that is not recorded) is below the minimum in every completion.
//   - If the excess of all established groups, of the packagings of an undetermined group (each of them counted, they are in the category) and of the
//     best excess of the packagings that may lie outside the category is negative, some group is below the minimum in every completion, because the
//     excess of the groups adds up to that sum.
// A packaging whose plastic mass is not known has no bound: nothing is certain then.
//
//   groups     [{ plasticMassG, recycledMassG }]  established groups (decimal texts of `computePlantYearAverage`, weighted by the pieces made)
//   free       [{ plasticMassG, recycledMassG }]  packagings of the category whose group of Annex II is not recorded, one by one
//   unknowns   [{ weightedPlasticMassG, weightedRecycledMassG }]  packagings that may belong to the category or lie outside it
//   minimum    the minimum in percent, a number with at most six decimals
// Returns { certain, floorValue }: `floorValue` is the figure to compare, cut off at six decimals, below the minimum, when `certain` is true.
export function certainShortfall({ groups = [], free = [], unknowns = [], minimum }) {
  if (typeof minimum !== 'number') throw new TypeError('minimum is required');
  const none = { certain: false, floorValue: null };
  const limit = BigInt(Math.round(minimum * 1_000_000));
  const excessOf = (plastic, recycled) => recycled * 100_000_000n - limit * plastic;
  let lift = 0n; // what the packagings that could join a group bring at best
  let pooledPlastic = 0n;
  let pooledRecycled = 0n;
  let pooledExcess = 0n;
  for (const item of free) {
    const plastic = parseDecimal(item.plasticMassG);
    const recycled = parseDecimal(item.recycledMassG);
    if (plastic === null || recycled === null || plastic <= 0n) return none;
    const excess = excessOf(plastic, recycled);
    if (excess > 0n) lift += excess;
    pooledPlastic += plastic; pooledRecycled += recycled; pooledExcess += excess;
  }
  for (const item of unknowns) {
    const plastic = parseDecimal(item.weightedPlasticMassG);
    if (plastic === null || plastic <= 0n) return none;
    const known = parseDecimal(item.weightedRecycledMassG);
    const recycled = known === null || known > plastic ? plastic : known;
    const excess = excessOf(plastic, recycled);
    if (excess > 0n) { lift += excess; pooledPlastic += plastic; pooledRecycled += recycled; pooledExcess += excess; }
  }
  const figures = [];
  for (const group of groups) {
    const plastic = parseDecimal(group.plasticMassG);
    const recycled = parseDecimal(group.recycledMassG);
    if (plastic === null || recycled === null || plastic <= 0n) return none;
    const excess = excessOf(plastic, recycled);
    pooledPlastic += plastic; pooledRecycled += recycled; pooledExcess += excess;
    if (excess + lift < 0n) figures.push(floorPercent(recycled, plastic, 6));
  }
  if (pooledExcess < 0n && pooledPlastic > 0n) figures.push(floorPercent(pooledRecycled, pooledPlastic, 6));
  const usable = figures.filter((figure) => typeof figure === 'number');
  return usable.length === 0 ? none : { certain: true, floorValue: Math.min(...usable) };
}
