// SPDX-License-Identifier: Apache-2.0
//
// Inputs of the rules whose subject is a manufacturing plant in a calendar year (kind `plant_year`): Article 7(1) and 7(2), minimum recycled content in
// plastic packaging.
//
// The text states the minimum "per packaging type and format as referred to in Table 1 of Annex II, calculated as an average per manufacturing plant
// and year" (Article 7(1) and (2)). The average is therefore a figure of a plant and a year, whatever the number of packagings the plant made, and a
// shortfall is the shortfall of that plant in that year: one finding, however many packagings are in it. Judged per packaging, the same shortfall
// was repeated for each packaging of the plant, and a packaging made in two plants carried the verdict of the lower one.
//
// What this file computes, per plant and year:
//
//   the categories present      whether the plant made, in the year, a packaging of each of the four categories of Article 7(1) points (a) to (d)
//   the average per category    the lowest average, among the groups of that category (packaging type and format of Table 1 of Annex II), of the
//                               recycled share of the plastic, weighted by the plastic mass of each packaging times the pieces made
//   whether the duty is reached the year is within the period the text sets, and the implementing act of Article 7(8) allows the figure to be read
//
// The average is the WORKING calculation of `packages/packaging-master/src/plant-average.mjs`, not the method of the implementing act of Article
// 7(8), which is not adopted: while no act is recorded the date from which a figure is read is not known, the duty input is null, and every rule
// of the kind answers UNKNOWN with that reason; never FAIL, never PASS. No threshold and no method is taken from anywhere but the text.
//
// A packaging a plant made whose category, mass or share is not established is named with its reason and is never counted as zero. A plant
// with such a packaging has no complete average: a shortfall computed without it could be lifted by it. The average is read only when it is below the
// minimum even in the best case (every such packaging added at 100 % of its plastic, or at its recorded recycled mass), and then it is the shortfall that
// no gap can lift; otherwise it is null. A packaging with no group of Table 1 of Annex II recorded beside packagings that have one is such a packaging. A packaging the operator records as outside Article 7 (a ground of Article 7(4) or 7(5)(a), register `exemption_facts`) is not in the
// average. A packaging with no recorded production in any plant belongs to no subject of this kind and is named so that it is not dropped.
//
// Nothing here decides what a plant must do or says that anything is compliant.

import { RECYCLED_CONTENT_CATEGORIES, certainShortfall, computePlantYearAverage, computeRecycledContentActGate, minimumPercent } from '../../../packages/packaging-master/src/plant-average.mjs';
import { computeExemptions } from '../../../packages/packaging-master/src/derogations.mjs';
import { standingRows } from './reuse-route-kit.mjs';
import { loadPackagingProfiles } from './recycled-content-plants-service.mjs';
import { RECYCLED_CONTENT_ACT_ID } from './assessment-prepared-acts-inputs.mjs';

export const PLANT_SUBJECT_KIND = 'plant_year';
export const SUBJECT_KEY_SEPARATOR = '\u001f';
/** The link a packaging is missing when it belongs to no plant and year. */
export const MISSING_PLANT_PRODUCTION = 'plant_production';

/** The link a packaging is missing when production is recorded for it, but not for the year being assessed. */
export const missingProductionYear = (year) => `${MISSING_PLANT_PRODUCTION}_${year}`;

const isExcludedCategory = (category) => typeof category === 'string' && category.startsWith('excluded_');
const POINTS = Object.freeze(['a', 'b', 'c', 'd']);
const POINT_CATEGORY = Object.freeze(Object.fromEntries(Object.entries(RECYCLED_CONTENT_CATEGORIES).map(([category, point]) => [point, category])));
const PARAGRAPHS = Object.freeze({ 71: 'art_7_1', 72: 'art_7_2' });
/** The year from which each paragraph states its minimum: "By 1 January 2030" (7(1)) and "By 1 January 2040" (7(2)). */
export const DUTY_FROM_YEAR = Object.freeze({ 71: 2030, 72: 2040 });

// The names are written out, so that each one can be found by searching for it.
const NAMES = Object.freeze({
  duty: Object.freeze({ 71: 'subject.recycledContentDutyReached71', 72: 'subject.recycledContentDutyReached72' }),
  present: Object.freeze({ a: 'subject.recycledContentPresentA', b: 'subject.recycledContentPresentB', c: 'subject.recycledContentPresentC', d: 'subject.recycledContentPresentD' }),
  average: Object.freeze({
    71: Object.freeze({ a: 'subject.recycledContentAverage71A', b: 'subject.recycledContentAverage71B', c: 'subject.recycledContentAverage71C', d: 'subject.recycledContentAverage71D' }),
    72: Object.freeze({ a: 'subject.recycledContentAverage72A', b: 'subject.recycledContentAverage72B', c: 'subject.recycledContentAverage72C', d: 'subject.recycledContentAverage72D' }),
  }),
});
const presentName = (point) => NAMES.present[point];
const averageName = (paragraph, point) => NAMES.average[paragraph][point];
const dutyName = (paragraph) => NAMES.duty[paragraph];

export const PLANT_SUBJECT_INPUT_NAMES = Object.freeze([
  ...Object.values(NAMES.duty),
  ...Object.values(NAMES.present),
  ...Object.values(NAMES.average).flatMap((byPoint) => Object.values(byPoint)),
]);
export { presentName as plantPresentInputName, averageName as plantAverageInputName, dutyName as plantDutyInputName };

export function plantSubjectKey(subject) {
  return [subject.operatorId, subject.plantCode, String(subject.year)].join(SUBJECT_KEY_SEPARATOR);
}

/**
 * Whether the plastic of a year is within the duty of a paragraph.
 *   true   the year starts on or after the date from which the figure is read
 *   false  the year ends before the date the text sets, or before the date the act sets
 *   null   no act is recorded (the date is not known), or the date falls inside the year (a question for legal review, not decided here)
 */
export function dutyReachedForYear({ paragraph, year, act = null }) {
  const key = PARAGRAPHS[paragraph];
  if (key === undefined) throw new TypeError(`paragraph must be 71 or 72, got ${String(paragraph)}`);
  if (year < DUTY_FROM_YEAR[paragraph]) return { reached: false, reason: 'year_before_the_date_of_the_text' };
  const start = computeRecycledContentActGate({ paragraph: key, act, at: new Date(`${year}-01-01T00:00:00.000Z`) });
  if (start.reached === true) return { reached: true, reason: null };
  if (start.reachedOn === null) return { reached: null, reason: start.reason };
  if (`${year}-12-31` < start.reachedOn) return { reached: false, reason: 'year_before_the_date_of_the_act' };
  return { reached: null, reason: 'the_date_of_the_act_falls_inside_the_year' };
}

/** The inputs of one plant in one year from its average (`computePlantYearAverage`). */
export function plantYearInputs({ result, year, act = null, at = null }) {
  const inputs = {};
  const reasons = {};
  // A year that has not ended is not a complete year of production: the average of a part of it says nothing of the year, so it is not compared.
  const yearOpen = at !== null && new Date(at).toISOString().slice(0, 10) <= `${year}-12-31`;
  for (const paragraph of Object.keys(PARAGRAPHS)) {
    const duty = dutyReachedForYear({ paragraph: Number(paragraph), year, act });
    inputs[dutyName(paragraph)] = duty.reached;
    if (duty.reached === null) reasons[dutyName(paragraph)] = duty.reason;
  }
  for (const point of POINTS) {
    const ofPoint = result.items.filter((item) => item.categoryPoint === point);
    // A packaging of the category that has no group of Table 1 of Annex II recorded is a packaging of undetermined group, not a group of its own: it may lie in any
    // group, or beside a group that has one, or beside other such packagings (two of them may be of two groups). Only a lone packaging with no group recorded and no
    // group beside it is a group by itself.
    const withoutGroup = ofPoint.filter((item) => item.annexIICategory === null);
    const withGroup = ofPoint.filter((item) => item.annexIICategory !== null);
    const mixed = withoutGroup.length > 0 && (withGroup.length > 0 || withoutGroup.reduce((sum, item) => sum + item.packagingIds.length, 0) > 1);
    const groups = mixed ? withGroup : ofPoint;
    const free = mixed ? withoutGroup.flatMap((item) => item.members.map((member) => ({ plasticMassG: member.weightedPlasticMassG, recycledMassG: member.weightedRecycledMassG }))) : [];
    const unknowns = result.undetermined.map((item) => ({ weightedPlasticMassG: item.weightedPlasticMassG ?? null, weightedRecycledMassG: item.weightedRecycledMassG ?? null }));
    const incomplete = result.complete !== true || mixed;
    // A category with no group is absent only when the plant's packagings are all settled: an undetermined packaging could be of that category.
    const present = ofPoint.length > 0 ? true : (incomplete ? null : false);
    inputs[presentName(point)] = present;
    if (present === null) reasons[presentName(point)] = 'a_packaging_of_the_plant_is_undetermined';
    for (const paragraph of Object.keys(PARAGRAPHS)) {
      const name = averageName(paragraph, point);
      const minimum = minimumPercent(PARAGRAPHS[paragraph], POINT_CATEGORY[point]);
      let value = null;
      if (present === false) {
        reasons[name] = 'no_packaging_of_the_category';
      } else {
        const figures = groups.map((group) => group.averageFloorValue ?? group.averageValue).filter((figure) => typeof figure === 'number');
        const lowest = figures.length > 0 ? Math.min(...figures) : null;
        // The lowest figure stands (PASS or FAIL) only when the plant is settled: every packaging has its category, mass and group. While it is not, the only figure
        // that stands is a shortfall that every completion of the data keeps (`certainShortfall`), and it is then below the minimum; an average above the minimum is never
        // a PASS on incomplete data, and a plant that could still land below the minimum is UNKNOWN.
        const settled = !incomplete && figures.length === groups.length;
        const shortfall = !settled && minimum !== null
          ? certainShortfall({ groups: groups.map((group) => ({ plasticMassG: group.weightedPlasticMassG, recycledMassG: group.weightedRecycledMassG })), free, unknowns, minimum })
          : { certain: false, floorValue: null };
        if (yearOpen) reasons[name] = 'year_not_ended';
        else if (lowest !== null && settled) value = lowest;
        else if (shortfall.certain) value = shortfall.floorValue;
        else reasons[name] = incomplete ? 'a_packaging_of_the_plant_is_undetermined' : 'average_not_established';
      }
      inputs[name] = value;
    }
  }
  return { inputs, reasons };
}

/**
 * The plant and year subjects and their inputs, from rows already read.
 *
 * @param plants       [{ operatorId, plantCode }] (current rows)
 * @param production   [{ packagingId, plantCode, calendarYear, unitsProduced }] (current rows)
 * @param profiles     Map packagingId -> profile (`buildPackagingProfile`)
 * @param exemptIds    Set of packagingIds the operator records as outside Article 7 (a ground applies)
 * @param packagingIds every packaging of the tenant (to name those with no production)
 * @param act          { enteredIntoForceOn } of the act of Article 7(8), or null
 * @returns { subjects: Map key -> { subject, inputs, reasons, packagingIds }, unassigned: [{ packagingId, country: null, missing }] }
 */
export function computePlantYearSubjectInputs({ plants = [], production = [], profiles = new Map(), exemptIds = new Set(), packagingIds = [], act = null, at = null } = {}) {
  const operatorOf = new Map(plants.map((plant) => [plant.plantCode, plant.operatorId]));
  const profileOf = (id) => {
    const profile = profiles instanceof Map ? profiles.get(id) : profiles[id];
    // A packaging the operator records as outside Article 7 is not part of any average.
    return exemptIds.has(id) ? { category: 'excluded_art7_exemption' } : profile;
  };
  // The year assessed is the last year that has ended: a year in progress is not a year of production yet and has no subject, so the review can be completed.
  const lastEndedYear = at === null ? null : new Date(at).getUTCFullYear() - 1;
  // A packaging outside Article 7 (a ground applies, or no plastic part of 5 % or more) belongs to no average and is not waited for.
  const outOfScope = (id) => {
    if (exemptIds.has(id)) return true;
    const profile = profiles instanceof Map ? profiles.get(id) : profiles[id];
    return profile?.noQualifyingPlastic === true || isExcludedCategory(profile?.category);
  };
  const pairs = new Map();
  for (const row of production) {
    if (!operatorOf.has(row.plantCode)) continue;
    if (lastEndedYear !== null && Number(row.calendarYear) > lastEndedYear) continue;
    const key = `${row.plantCode}${SUBJECT_KEY_SEPARATOR}${Number(row.calendarYear)}`;
    if (!pairs.has(key)) pairs.set(key, { plantCode: row.plantCode, year: Number(row.calendarYear), rows: [] });
    pairs.get(key).rows.push(row);
  }
  const subjects = new Map();
  for (const { plantCode, year, rows } of pairs.values()) {
    const proxy = new Map(rows.map((row) => [row.packagingId, profileOf(row.packagingId)]));
    const result = computePlantYearAverage({ plantCode, calendarYear: year, production: rows, profiles: proxy });
    const subject = { operatorId: operatorOf.get(plantCode), plantCode, year };
    const { inputs, reasons } = plantYearInputs({ result, year, act, at });
    const namedUndetermined = result.undetermined.map((item) => ({ packagingId: item.packagingId, reason: item.reason }));
    subjects.set(plantSubjectKey(subject), {
      subject, inputs, reasons, packagingIds: [...new Set(rows.map((row) => row.packagingId))].sort(), undetermined: namedUndetermined,
      // What the figure is: the method is named next to it, never presented as the method of the act.
      groups: result.items, excluded: result.excluded, notice: result.notice,
    });
  }
  const assigned = new Set(production.filter((row) => operatorOf.has(row.plantCode)).map((row) => row.packagingId));
  const unassigned = packagingIds.filter((id) => !assigned.has(id) && !outOfScope(id)).sort().map((packagingId) => ({ packagingId, country: null, missing: MISSING_PLANT_PRODUCTION }));
  // A packaging with production recorded, but none for the year being assessed (from the first year of the duty on), has no subject in that year: it is named
  // with the year, not left out and not judged on another year.
  if (at !== null) {
    const assessedYear = lastEndedYear;
    if (assessedYear >= Math.min(...Object.values(DUTY_FROM_YEAR))) {
      const inYear = new Set(production.filter((row) => operatorOf.has(row.plantCode) && Number(row.calendarYear) === assessedYear).map((row) => row.packagingId));
      for (const id of [...assigned].sort()) if (!inYear.has(id) && packagingIds.includes(id) && !outOfScope(id)) unassigned.push({ packagingId: id, country: null, missing: missingProductionYear(assessedYear) });
    }
  }
  // A packaging that belongs to no subject and is not named above is left out for a reason that is written down: it is outside Article 7 (a ground applies, or no plastic part
  // of 5 % or more), or it was produced only in a year that has not ended (nothing is due yet).
  const inSubject = new Set([...subjects.values()].flatMap((item) => item.packagingIds));
  const named = new Set(unassigned.map((item) => item.packagingId));
  const notApplicable = packagingIds.filter((id) => !inSubject.has(id) && !named.has(id)).sort().map((packagingId) => ({
    packagingId, country: null,
    reason: exemptIds.has(packagingId) ? 'exempt' : (outOfScope(packagingId) ? 'no_plastic' : 'no_full_year_due'),
  }));
  return { subjects: new Map([...subjects.entries()].sort(([left], [right]) => (left < right ? -1 : 1))), unassigned, notApplicable };
}

/** Reads the registers and computes. `at` decides the exemption facts in force and the act. */
export async function loadPlantYearSubjectInputs(client, tenantId, { at = new Date() } = {}) {
  const [plants, production] = await Promise.all([
    standingRows(client, tenantId, 'manufacturing_plants'),
    standingRows(client, tenantId, 'packaging_plant_production'),
  ]);
  const packagingIds = (await client.query('SELECT id FROM packaging WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows.map((row) => row.id);
  // Every packaging is read, not only those with production: one that holds no plastic or is outside Article 7 is not waited for.
  const producedIds = packagingIds;
  const profiles = await loadPackagingProfiles(client, tenantId, producedIds);
  const exemptFacts = producedIds.length ? await standingRows(client, tenantId, 'exemption_facts', 't.packaging_id = ANY($2::text[])', [producedIds]) : [];
  const factsOf = new Map();
  for (const row of exemptFacts) { if (!factsOf.has(row.packagingId)) factsOf.set(row.packagingId, []); factsOf.get(row.packagingId).push(row); }
  const exemptIds = new Set();
  for (const [id, rows] of factsOf) {
    const result = computeExemptions({ facts: rows.map((row) => ({ id: row.id, supersedesId: row.supersedesId, groundKind: row.groundKind, applies: row.applies, statedOn: row.statedOn })), at });
    if (result.art7 === 'exempt') exemptIds.add(id);
  }
  const actRow = (await client.query('SELECT entered_into_force_on::text AS entered_into_force_on FROM commission_act_references WHERE act_id = $1', [RECYCLED_CONTENT_ACT_ID])).rows[0];
  const act = actRow ? { enteredIntoForceOn: actRow.entered_into_force_on } : null;
  return computePlantYearSubjectInputs({
    plants: plants.map((row) => ({ operatorId: row.operatorId, plantCode: row.plantCode })),
    production: production.map((row) => ({ packagingId: row.packagingId, plantCode: row.plantCode, calendarYear: row.calendarYear, unitsProduced: row.unitsProduced })),
    profiles, exemptIds, packagingIds, act, at,
  });
}

