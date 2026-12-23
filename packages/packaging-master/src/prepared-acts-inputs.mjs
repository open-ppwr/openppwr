// The assessment inputs that the rules of `docs/examples/fragments/ppwr-prepared-acts.json` read, built from the results of the
// calculations in this package. Pure: the caller loads the records (see `apps/api/src/compostability-service.mjs` and
// `apps/api/src/recycled-content-plants-service.mjs`) and passes the results in. A value that is not determined is `null`
// (never a default), because the engine reads `null` as "not recorded" and answers UNKNOWN.

import { minimumPercent, computeRecycledContentActGate, derivePlantAverageInput } from './plant-average.mjs';

export function deriveCompostabilityInputs({ format, industrial, home, documentation } = {}) {
  return {
    'derived.art91FormatApplies': format?.applies ?? null,
    'derived.industrialCompostingCompatibilityStated': industrial?.stated ?? null,
    'derived.homeCompostingRequiredMarketCount': home?.requiredMarketCount ?? null,
    'derived.homeCompostingIncompatibleMarketCount': home?.incompatibleMarketCount ?? null,
    'derived.compostabilityDocumentationComplete': documentation?.complete ?? null,
  };
}

// paragraph  'art_7_1' (rules at version 2.0.0) or 'art_7_2'
// category   the value of derived.recycledContentCategory of the packaging (null when not decided, or an `excluded_*` value)
// perPlant   [{ plantCode, result }] with `result` from computePlantYearAverage, one per plant that made the packaging in the year
// act        { enteredIntoForceOn } of the act of Article 7(8) from the dictionary of adopted acts, or null
export function deriveRecycledContentPlantInputs({ paragraph, packagingId, category, annexIICategory = null, perPlant = [], act = null, at = new Date() } = {}) {
  const gateName = paragraph === 'art_7_1' ? 'derived.recycledContentActDateReached71' : 'derived.recycledContentActDateReached72';
  // The figure is judged against the minimum of ITS paragraph (an undetermined plant hides a figure only above that minimum), so the
  // 7(2) rules read their own input and one packaging can be a shortfall under 7(2) and not under 7(1).
  const averageName = paragraph === 'art_7_1' ? 'derived.recycledContentPlantYearAverageLowest' : 'derived.recycledContentPlantYearAverageLowest72';
  const gate = computeRecycledContentActGate({ paragraph, act, at });
  const threshold = minimumPercent(paragraph, category);
  const average = threshold === null
    ? { value: null, reason: category === null || category === undefined ? 'category_not_established' : 'category_without_minimum' }
    : derivePlantAverageInput({ packagingId, category, annexIICategory, perPlant, thresholdPercent: threshold });
  return {
    inputs: { [gateName]: gate.reached, [averageName]: average.value },
    reasons: { gate: gate.reason, gateReachedOn: gate.reachedOn, average: average.reason },
  };
}
