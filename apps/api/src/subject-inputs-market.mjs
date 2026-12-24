// SPDX-License-Identifier: Apache-2.0
//
// Inputs of the rules whose subject is a packaging on one market (kind `packaging_market`): Article 25 with Annex V, the home composting limb of
// Article 9(1), and Article 26(1).
//
// The text of each of these provisions ties the duty, or the derogation from it, to one Member State: Article 25(4) lets "Member States" allow
// micro-enterprises to place packaging on the market, Annex V point 2 lists exemptions "Member States may grant"; Article 9(1) asks for
// compatibility with the home-composting standards "where required by the Member States"; Article 26(1) asks for a system "in that Member State".
// Judged per packaging, a derogation of one State covered, or hid, the others. Judged per packaging and State, each State has its own result, its
// own gap and its own action to take.
//
// What this file computes is the fact of ONE country, by the same calculations the per-packaging inputs use (`computeProhibitedFormats`,
// `computeHomeComposting`, `computeReuseSystemObligations`), called with that country as the only market. Those calculations already keep three
// states apart (a fact recorded against the packaging, a fact recorded in favour of it, nothing recorded), so a State with no record stays unknown
// and a State with a recorded violation stays a violation whatever the other States hold: the result of one State never reads another State.
//
// A value that is not recorded is `null`, never `false`. `subject.countryIsMemberState` is the only input that is never null: it is a fact about the
// country code, from the list of the 27 Member States, and it lets a rule say with certainty that a market outside the Union is not its business.
//
// Nothing here queries a register of a Member State, decides what a Member State requires or allowed, or says that something is compliant.

import { EU_MEMBER_STATES, computePlasticPresence, computeProhibitedFormats } from '../../../packages/packaging-master/src/index.mjs';
import { COMPOSTABILITY_EVIDENCE_TYPE, computeHomeComposting } from '../../../packages/packaging-master/src/compostability.mjs';
import { computeReuseSystemObligations } from '../../../packages/packaging-master/src/reuse-systems.mjs';
import { loadCitableEvidence } from './evidence-scope.mjs';
import { loadReuseSystemRowsForRun } from './assessment-bulk-inputs.mjs';
import { loadBomLines } from './recycled-content-plants-service.mjs';
import { standingRows } from './reuse-route-kit.mjs';
import { RECORDED_MARKETS_CURRENT } from './market-origin.mjs';

export const MARKET_SUBJECT_INPUT_NAMES = Object.freeze([
  'subject.countryIsMemberState',
  'subject.prohibitedFormatUnexempted',
  'subject.homeCompostingRequired',
  'subject.homeCompostingIncompatible',
  'subject.reuseSystemIncentiveMissing',
]);

const isoDay = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

/** A count that decides, as a flag: positive is a violation, zero is none, an unknown count is unknown. */
const asViolation = (count) => (Number.isInteger(count) && count >= 0 ? count > 0 : null);

/**
 * The inputs of one packaging on one market.
 *
 * @param country             two capital letters
 * @param at                  the assessment date
 * @param reusable            the packaging's own flag (true, false or null)
 * @param plasticPresent      true, false or null (`computePlasticPresence`)
 * @param formatClassifications, formatDerogations, microStatements   the register rows of Article 25 (current rows, camelCase)
 * @param homeRequirements, homeStatements, citableEvidenceIds         the register rows of Article 9(1) home composting
 * @param marketRecorded      false when no market of a person (nor the copy of migration 056) states this country for the packaging: the country is then a supposition.
 *                            A violation the records show is kept (a person entered the country himself in the legacy field, and a missing market record cannot hide
 *                            a violation); nothing else is answered: no PASS and no NOT_APPLICABLE comes from the legacy field alone, those inputs are unknown
 * @param reuse               { system, facts, marketRows, requirements, confirmations } of the re-use system the packaging declares, or null
 * @returns { inputs, reasons }  `reasons` names, for each input that is null, why (shown next to the result; never read by a rule)
 */
export function computeMarketSubjectInputs({
  country, at = new Date(), reusable = null, plasticPresent = null,
  formatClassifications = [], formatDerogations = [], microStatements = [],
  homeRequirements = [], homeStatements = [], citableEvidenceIds = new Set(),
  reuse = null, marketRecorded = true,
} = {}) {
  if (typeof country !== 'string' || !/^[A-Z]{2}$/u.test(country)) throw new TypeError(`A market is a country of two capital letters, got ${String(country)}`);
  const when = at instanceof Date ? at : new Date(at);
  const day = isoDay(when);
  const isMemberState = EU_MEMBER_STATES.includes(country);
  const reasons = {};
  // ---- Article 25(1) with Annex V ------------------------------------------------------------------------------------------------
  // The calculation of the whole packaging, with this country as its only market. A country outside the Member States is left out by the
  // calculation (the Regulation judges the 27), which makes the answer unknown there; the rule does not read it because it is out of scope.
  const formats = computeProhibitedFormats({
    classifications: formatClassifications, derogations: formatDerogations, markets: [country], reusable, plasticPresent, microStatements, at: when,
  });
  const prohibitedFormatUnexempted = asViolation(formats.unexemptedMarketCount);
  if (prohibitedFormatUnexempted === null) {
    reasons['subject.prohibitedFormatUnexempted'] = formats.restricted === null ? 'format_not_established' : (isMemberState ? 'derogation_not_established' : 'not_a_member_state');
  }

  // ---- Article 9(1), home composting ---------------------------------------------------------------------------------------------
  const home = computeHomeComposting({
    markets: [country], requirements: homeRequirements, statements: homeStatements.map((row) => ({ ...row, compostingKind: 'home' })), citableEvidenceIds,
  }).perMarket[0];
  let homeCompostingRequired = null;
  if (home.state === 'not_required') homeCompostingRequired = false;
  else if (home.state !== 'requirement_not_stated') homeCompostingRequired = true;
  // A recorded "not compatible" is a violation. A "compatible" statement that names its standard and a usable file is none. A missing statement,
  // a standard that is not named and a file that does not count leave the question open. A country that does not require it has nothing to be
  // compatible with.
  let homeCompostingIncompatible = null;
  if (home.state === 'incompatible') homeCompostingIncompatible = true;
  else if (home.state === 'compatible' || home.state === 'not_required') homeCompostingIncompatible = false;
  if (homeCompostingRequired === null) reasons['subject.homeCompostingRequired'] = 'requirement_not_stated';
  if (homeCompostingIncompatible === null) reasons['subject.homeCompostingIncompatible'] = home.state;

  // ---- Article 26(1) ---------------------------------------------------------------------------------------------------------------
  const obligations = computeReuseSystemObligations({
    reusable, system: reuse?.system ?? null, facts: reuse?.facts ?? null, marketRows: reuse?.marketRows ?? [], requirements: reuse?.requirements ?? [],
    confirmations: reuse?.confirmations ?? [], packagingMarkets: [country], at: when,
  });
  const reuseSystemIncentiveMissing = asViolation(obligations.marketsWithoutIncentive.count);
  if (reuseSystemIncentiveMissing === null) {
    reasons['subject.reuseSystemIncentiveMissing'] = reusable !== true ? 'packaging_not_stated_reusable' : (reuse?.system ? (isMemberState ? 'no_statement_for_the_country' : 'not_a_member_state') : 'no_system_stated');
  }

  const inputs = {
      'subject.countryIsMemberState': isMemberState,
      'subject.prohibitedFormatUnexempted': prohibitedFormatUnexempted,
      'subject.homeCompostingRequired': homeCompostingRequired,
      'subject.homeCompostingIncompatible': homeCompostingIncompatible,
      'subject.reuseSystemIncentiveMissing': reuseSystemIncentiveMissing,
  };
  if (marketRecorded !== true) return { ...withoutSupposition(inputs, reasons), day };
  return { inputs, reasons, day };
}

// What a country that nobody recorded as a market may still say: a violation, with the two inputs that make it a violation of a rule that applies (the
// country is a Member State; home composting is required). Every other input is unknown, named `market_not_recorded`.
function withoutSupposition(inputs, reasons) {
  const violations = ['subject.prohibitedFormatUnexempted', 'subject.homeCompostingIncompatible', 'subject.reuseSystemIncentiveMissing'].filter((name) => inputs[name] === true);
  const keep = new Set(violations);
  if (violations.length > 0 && inputs['subject.countryIsMemberState'] === true) keep.add('subject.countryIsMemberState');
  if (inputs['subject.homeCompostingIncompatible'] === true && inputs['subject.homeCompostingRequired'] === true) keep.add('subject.homeCompostingRequired');
  const kept = {};
  const named = { ...reasons };
  for (const [name, value] of Object.entries(inputs)) {
    if (keep.has(name)) { kept[name] = value; delete named[name]; } else { kept[name] = null; named[name] = 'market_not_recorded'; }
  }
  return { inputs: kept, reasons: named };
}

// ---------------------------------------------------------------------------------------------------
// Reading the records

/**
 * Reads, once for a run, the registers the inputs above are built from, for the packagings in `packagings` ({ id, reusable }).
 * Returns `{ inputsFor(packagingId, country) }`, which is `computeMarketSubjectInputs` on the rows of that packaging. The registers read are the
 * ones the per-packaging inputs read (`packaging_format_classifications`, `packaging_format_derogations`, the micro-enterprise statements, the
 * home composting requirement facts and statements, the re-use system the packaging declares and the approved bill of materials for plastic
 * presence), through the same current-row views.
 */
export async function loadMarketSubjectContext(client, tenantId, packagings, { at = new Date() } = {}) {
  const ids = packagings.map((item) => item.id);
  const day = isoDay(at);
  const where = 't.packaging_id = ANY($2::text[])';
  const empty = { inputsFor: () => { throw new TypeError('The market context holds no packaging.'); } };
  if (ids.length === 0) return empty;
  const [classifications, derogations, micro, homeRequirements, homeStatements] = await Promise.all([
    standingRows(client, tenantId, 'packaging_format_classifications', where, [ids]),
    standingRows(client, tenantId, 'packaging_format_derogations', where, [ids]),
    standingRows(client, tenantId, 'operator_micro_enterprise_statements'),
    standingRows(client, tenantId, 'home_composting_requirement_facts', where, [ids]),
    standingRows(client, tenantId, 'home_composting_statements', where, [ids]),
  ]);
  const citable = await loadCitableEvidence(client, tenantId, ids, { at, evidenceTypes: [COMPOSTABILITY_EVIDENCE_TYPE] });
  const lines = await loadBomLines(client, tenantId, ids);
  const reuseRows = await loadReuseSystemRowsForRun(client, tenantId, packagings.map((item) => ({ id: item.id, reusable: item.reusable ?? null })), { at });
  const by = (rows) => { const map = new Map(); for (const row of rows) { if (!map.has(row.packagingId)) map.set(row.packagingId, []); map.get(row.packagingId).push(row); } return map; };
  const [classificationsOf, derogationsOf, requirementsOf, statementsOf] = [classifications, derogations, homeRequirements, homeStatements].map(by);
  const microStatements = micro.map((row) => ({ id: row.id, supersedesId: row.supersedesId, operatorId: row.operatorId, isMicroEnterprise: row.isMicroEnterprise, validFrom: row.validFrom, validTo: row.validTo }));
  const recorded = new Set((await client.query(`SELECT packaging_id, country_code FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])`, [tenantId, ids])).rows.map((row) => `${row.packaging_id}|${row.country_code}`));
  const reusableOf = new Map(packagings.map((item) => [item.id, item.reusable ?? null]));
  return {
    inputsFor(packagingId, country) {
      const declared = reuseRows.declarations.has(packagingId) ? reuseRows.loadedBySystem.get(reuseRows.declarations.get(packagingId)) : null;
      return computeMarketSubjectInputs({
        country, at, marketRecorded: recorded.has(`${packagingId}|${country}`),
        reusable: reusableOf.get(packagingId) ?? null,
        plasticPresent: computePlasticPresence({ lines: lines.get(packagingId) ?? [] }),
        // A classification is read from the day it was stated; a derogation names its own period.
        formatClassifications: (classificationsOf.get(packagingId) ?? []).filter((row) => String(row.statedOn).slice(0, 10) <= day),
        formatDerogations: (derogationsOf.get(packagingId) ?? []).map((row) => ({ ...row, kind: row.derogationKind, effect: row.derogationEffect })),
        microStatements,
        homeRequirements: requirementsOf.get(packagingId) ?? [], homeStatements: statementsOf.get(packagingId) ?? [], citableEvidenceIds: citable.get(packagingId) ?? new Set(),
        reuse: declared,
      });
    },
  };
}
