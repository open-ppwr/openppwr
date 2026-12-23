// Article 9(1) and 9(4) of Regulation (EU) 2025/40: compostable packaging, from the statements of the operator.
//
// Text (official English, line numbers of the consolidated text file the project keeps with the rule sources):
//   Article 9(1), line 785: "By way of derogation from Article 6(1), by 12 February 2028, where packaging referred to in
//     Article 3(1), point (1)(f), and sticky labels affixed to fruit and vegetables are placed on the market, that packaging
//     and sticky labels shall be compatible with the standard for composting in industrially controlled conditions in
//     bio-waste treatment facilities and shall be compatible, where required by the Member States, with the home-composting
//     standards referred to in paragraph 6 of this Article."
//   Article 3(1), point (1)(f), line 423: "a permeable tea, coffee or other beverage bag, or soft after-use system
//     single-serve unit that contains tea, coffee or another beverage, and which is intended to be used and disposed of
//     together with the product;"
//   Article 9(4), line 792: "Compliance with the requirements set out in paragraphs 1, 2 and 3, of this Article shall be
//     demonstrated in the technical information concerning the packaging referred to in Annex VII."
//
// What this module does NOT decide: which document is "the standard for composting in industrially controlled conditions".
// The harmonised standards of Article 9(6) do not exist yet; the name of the standard is the operator's statement and is
// kept as text. Convention of the package: a missing statement is null, never false; a statement of `false` is a recorded
// fact and is read whatever else is missing (a recorded "not compatible" is not hidden by a missing file).

import { currentRows } from './reuse-systems.mjs';

export const COMPOSTABILITY_EVIDENCE_TYPE = 'COMPOSTABILITY_CERTIFICATE';
export const ART_9_1_APPLIES_FROM = '2028-02-12';
export const COMPOSTING_KINDS = Object.freeze(['industrial', 'home']);
// The two formats the paragraph names, with the provision each comes from.
export const ART_9_1_FORMATS = Object.freeze({
  beverageBagOrSoftSingleServeUnit: 'Article 3(1), point (1)(f)',
  stickyLabelFruitVegetables: 'Article 9(1)',
});

const trimmed = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

// Whether a packaging is one of the formats of Article 9(1). true: at least one is stated as being the case; false: both are
// stated as not being the case; null: otherwise (nothing stated, or one stated "no" and the other not stated).
export function computeArt91Format({ declaration = null } = {}) {
  if (declaration === null || declaration === undefined) return { applies: null, reason: 'format_not_stated', formats: [] };
  const formats = Object.keys(ART_9_1_FORMATS).filter((name) => declaration[name] === true);
  if (formats.length > 0) return { applies: true, reason: null, formats };
  const stated = Object.keys(ART_9_1_FORMATS).map((name) => declaration[name]);
  if (stated.every((value) => value === false)) return { applies: false, reason: 'neither_format_stated', formats: [] };
  return { applies: null, reason: 'one_format_not_stated', formats: [] };
}

// The statement for industrial composting. `citableEvidenceIds` is the set of files that count as evidence on the day for
// this packaging (clean, accepted, unexpired, bound to this packaging, not replaced): a file outside it is no file.
export function computeIndustrialCompostability({ statements = [], citableEvidenceIds = new Set() } = {}) {
  const row = currentRows(statements).find((candidate) => candidate.compostingKind === 'industrial') ?? null;
  if (row === null) return { stated: null, reason: 'no_statement', standardReference: null, compatible: null, evidenceCitable: null };
  const standardReference = trimmed(row.standardReference);
  const evidenceCitable = row.evidenceId !== null && row.evidenceId !== undefined && citableEvidenceIds.has(row.evidenceId);
  const base = { standardReference, compatible: row.compatible === true, evidenceCitable };
  // A recorded "not compatible" is a recorded fact; it is read without the file.
  if (row.compatible === false) return { ...base, stated: false, reason: 'recorded_not_compatible' };
  if (standardReference === null) return { ...base, stated: null, reason: 'standard_not_named' };
  if (!evidenceCitable) return { ...base, stated: null, reason: row.evidenceId ? 'evidence_not_citable' : 'evidence_missing' };
  return { ...base, stated: true, reason: null };
}

// Home composting, market by market. `markets` are the country codes the packaging is made available in; a market with no
// recorded requirement is not "not required".
//   incompatibleMarketCount  a count of markets that require it and have a recorded "not compatible"; null when none is
//                            recorded and some market is not settled (no requirement fact, or a requirement with no usable
//                            statement)
//   requiredMarketCount      a count of markets that require it; when none does, 0 only if every market has a recorded fact
export function computeHomeComposting({ markets = [], requirements = [], statements = [], citableEvidenceIds = new Set() } = {}) {
  const requirementOf = new Map(currentRows(requirements).map((row) => [row.countryCode, row]));
  const statementOf = new Map(currentRows(statements).filter((row) => row.compostingKind === 'home').map((row) => [row.countryCode, row]));
  const countries = [...new Set(markets)].sort();
  const perMarket = countries.map((countryCode) => {
    const requirement = requirementOf.get(countryCode);
    if (requirement === undefined) return { countryCode, state: 'requirement_not_stated' };
    if (requirement.required === false) return { countryCode, state: 'not_required' };
    const row = statementOf.get(countryCode);
    if (row === undefined) return { countryCode, state: 'statement_missing' };
    if (row.compatible === false) return { countryCode, state: 'incompatible' };
    const standardReference = trimmed(row.standardReference);
    if (standardReference === null) return { countryCode, state: 'standard_not_named' };
    if (row.evidenceId === null || row.evidenceId === undefined || !citableEvidenceIds.has(row.evidenceId)) return { countryCode, state: 'evidence_not_citable', standardReference };
    return { countryCode, state: 'compatible', standardReference };
  });
  const count = (state) => perMarket.filter((item) => item.state === state).length;
  const required = perMarket.filter((item) => !['not_required', 'requirement_not_stated'].includes(item.state)).length;
  const settled = perMarket.every((item) => ['not_required', 'compatible'].includes(item.state));
  const noMarkets = perMarket.length === 0;
  return {
    perMarket,
    incompatibleMarketCount: noMarkets ? null : (count('incompatible') > 0 ? count('incompatible') : (settled ? 0 : null)),
    requiredMarketCount: noMarkets ? null : (required > 0 ? required : (count('requirement_not_stated') === 0 ? 0 : null)),
  };
}

// The elements Article 9(4) puts into the technical information, for the formats of Article 9(1): the format, the name of the
// standard, the result, the file, and the same for each market that requires home composting. `complete` is true only when
// every element is recorded and none of the recorded results is "not compatible"; it is never false (an element not recorded, or a recorded
// "not compatible", is not a demonstration: unknown here, while the breach itself is the finding of the rule of Article 9(1)).
export function computeCompostabilityDocumentation({ format, industrial, home } = {}) {
  const missing = [];
  if (format?.applies !== true) missing.push('format');
  if (industrial === undefined || industrial === null || industrial.reason === 'no_statement') missing.push('industrial_result');
  else if (industrial.stated === false) {
    // The documentation would hold a recorded result that says the opposite of what Article 9(4) asks it to demonstrate: it is not complete as a demonstration.
    missing.push('industrial_recorded_not_compatible');
  } else {
    if (industrial.standardReference === null) missing.push('industrial_standard');
    if (!industrial.evidenceCitable) missing.push('industrial_evidence');
  }
  for (const item of home?.perMarket ?? []) {
    if (item.state === 'not_required') continue;
    if (item.state === 'incompatible') missing.push(`home_recorded_not_compatible:${item.countryCode}`);
    else if (item.state === 'requirement_not_stated') missing.push(`home_requirement:${item.countryCode}`);
    else if (item.state === 'statement_missing') missing.push(`home_result:${item.countryCode}`);
    else if (item.state === 'standard_not_named') missing.push(`home_standard:${item.countryCode}`);
    else if (item.state === 'evidence_not_citable') missing.push(`home_evidence:${item.countryCode}`);
  }
  return { complete: missing.length === 0 ? true : null, missing };
}

// The section "Compostability (Article 9)" of the technical documentation, printed only for the formats of Article 9(1).
export function buildCompostabilitySection({ format, industrial, home, documentation } = {}) {
  return {
    title: 'Compostability (Article 9)',
    printed: format?.applies === true,
    formats: format?.formats ?? [],
    industrial: industrial === undefined || industrial === null ? null : {
      compatible: industrial.stated, standardReference: industrial.standardReference, evidenceCitable: industrial.evidenceCitable, reason: industrial.reason,
    },
    homeMarkets: home?.perMarket ?? [],
    complete: documentation?.complete ?? null,
    missing: documentation?.missing ?? [],
  };
}
