// SPDX-License-Identifier: Apache-2.0
//
// Where the inputs of a result come from, by the kind of its subject, and what exists to be judged.
//
//   packaging              the inputs of the packaging, assembled by `assessment-service.mjs` (the contract names them without a subject prefix)
//   packaging_market       the same inputs, narrowed to one country: `country` is the country of the subject and `markets` lists it alone, so that a
//                          rule about a country reads the market it is judged for and no other
//   operator               `subject-inputs-operator.mjs` (the inputs `subject.*` of the contract)
//   operator_market        `subject-inputs-operator.mjs`
//   operator_market_year   `subject-inputs-operator.mjs`
//   plant_year             `subject-inputs-plant.mjs`: the average of a plant in a year and the gates of its period
//
// `loadSubjectUniverse` reads, once, what the subject sets of the kinds in use need, so that planning a run, assessing, deciding the readiness of
// a review and recomputing at the freeze all see the same subjects, built by the same functions.

import { OPERATOR_SUBJECT_KINDS, loadOperatorSubjectInputs } from './subject-inputs-operator.mjs';
import { subjectSetOf, packagingMarketCountries } from './subject-sets.mjs';
import { loadPlantYearSubjectInputs } from './subject-inputs-plant.mjs';
import { RECORDED_MARKETS_CURRENT } from './market-origin.mjs';

export const SUBJECT_INPUT_SOURCES = Object.freeze({
  packaging: 'packaging',
  packaging_market: 'packaging-narrowed-to-country',
  operator: 'operator-subjects',
  operator_market: 'operator-subjects',
  operator_market_year: 'operator-subjects',
  plant_year: 'plant-year-subjects',
});

/** The inputs of a packaging on one market: the packaging's inputs with `country` and `markets` narrowed to the country of the subject. */
export function packagingMarketInput(input, subject) {
  return { ...input, country: subject.country, markets: [subject.country] };
}

/** The packagings with the fields a market set is built from: { id, country, markets } for every packaging, in identifier order. */
export async function loadPackagingsWithMarkets(client, tenantId) {
  const packagings = (await client.query('SELECT id, country FROM packaging WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows;
  const markets = new Map();
  for (const row of (await client.query(`SELECT packaging_id, country_code FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets WHERE tenant_id = $1 AND withdrawn_on IS NULL ORDER BY packaging_id, country_code`, [tenantId])).rows) {
    if (!markets.has(row.packaging_id)) markets.set(row.packaging_id, []);
    markets.get(row.packaging_id).push(row.country_code);
  }
  // The markets a packaging was recorded on and has left: told apart from a packaging with no market recorded at all.
  const withdrawn = new Map();
  for (const row of (await client.query(`SELECT packaging_id, country_code FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets WHERE tenant_id = $1 AND withdrawn_on IS NOT NULL ORDER BY packaging_id, country_code`, [tenantId])).rows) {
    if (!withdrawn.has(row.packaging_id)) withdrawn.set(row.packaging_id, []);
    withdrawn.get(row.packaging_id).push(row.country_code);
  }
  return packagings.map((row) => ({ id: row.id, country: row.country ?? null, markets: [...new Set([...(row.country ? [row.country] : []), ...(markets.get(row.id) ?? [])])].sort(), withdrawnMarkets: withdrawn.get(row.id) ?? [] }));
}

/**
 * What exists to be judged, for the subject kinds `kinds` (a Set or array), on the day of `at`:
 *   { packagings, operator, sets }   `operator` is read only when an operator kind is asked for; `sets` maps each kind to its subject set.
 */
export async function loadSubjectUniverse(client, tenantId, kinds, { at = new Date(), packagings = null } = {}) {
  const wanted = new Set(kinds);
  const needsPackagings = [...wanted].some((kind) => kind === 'packaging' || kind === 'packaging_market' || kind === 'plant_year');
  const loaded = needsPackagings ? (packagings ?? await loadPackagingsWithMarkets(client, tenantId)) : (packagings ?? []);
  const operator = [...wanted].some((kind) => OPERATOR_SUBJECT_KINDS.includes(kind)) ? await loadOperatorSubjectInputs(client, tenantId, { at }) : null;
  const plant = wanted.has('plant_year') ? await loadPlantYearSubjectInputs(client, tenantId, { at }) : null;
  const data = { packagings: loaded, operator, plant };
  const sets = {};
  for (const kind of wanted) sets[kind] = subjectSetOf(kind, data);
  return { packagings: loaded, operator, plant, sets };
}

/** The inputs of one subject of an operator kind: { subject, inputs, reasons, packagingIds } or null. */
export function operatorSubjectEntry(universe, kind, key) {
  if (kind === 'plant_year') return universe.plant?.subjects.get(key) ?? null;
  return universe.operator?.[kind]?.get(key) ?? null;
}

export { packagingMarketCountries };
