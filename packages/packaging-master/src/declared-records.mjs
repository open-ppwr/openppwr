// SPDX-License-Identifier: Apache-2.0
//
// Pure calculations over the records of migrations 120 to 123. Convention of the package: a missing record is unknown (null),
// never false and never a pass; a record that states a violation gives false whatever else is missing.
//
//   * substance_result_report_links   which test report of the technical documentation a substance result comes from (Article 5(6))
//   * packaging_language_records      languages understood, required and used (Articles 16(1) and 39(2))
//   * innovative_packaging_authority_decisions   the decision of a competent authority (Article 6(10))
//   * packaging_marks                 the inventory of the marks on a packaging (Article 12(8))

const currentRows = (rows) => {
  const list = Array.isArray(rows) ? rows : [];
  const replaced = new Set(list.map((row) => row?.supersedesId ?? null).filter(Boolean));
  return list.filter((row) => row && !replaced.has(row.id));
};
const dayOf = (at) => (at instanceof Date ? at : new Date(at)).toISOString().slice(0, 10);
const statedBy = (row, day) => typeof row.statedOn === 'string' && row.statedOn.slice(0, 10) <= day;

export const SUBSTANCE_RESULT_KINDS = Object.freeze(['heavy_metal', 'pfas']);

// Article 5(6): "Compliance with the requirements set out in paragraphs 4 and 5 of this Article shall be demonstrated in the
// technical documentation". A result is linked when its current link names a test report that the latest version of the
// technical documentation lists. `results`: [{ resultKind, id, supersedesId }]; `links`: [{ id, supersedesId, resultKind,
// resultId, reportReference, statedOn }]; `reportReferences`: the references of Annex VII point 2(f) of the latest version.
// `complete` is true only when there is at least one current result and every one is linked; otherwise null, because a
// link that is not recorded does not show that the report is missing.
export function computeSubstanceReportLinks({ results = [], links = [], reportReferences = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const references = new Set(reportReferences);
  const byResult = new Map(currentRows(links).filter((row) => statedBy(row, day)).map((row) => [`${row.resultKind}:${row.resultId}`, row]));
  const standing = currentRows(results);
  const unlinked = standing.filter((row) => {
    const link = byResult.get(`${row.resultKind}:${row.id}`);
    return !link || !references.has(link.reportReference);
  }).map((row) => ({ resultKind: row.resultKind, id: row.id }));
  return { resultCount: standing.length, unlinked, complete: standing.length > 0 && unlinked.length === 0 ? true : null };
}

export const LANGUAGE_RECORD_KINDS = Object.freeze(['understood_by_manufacturer', 'required_by_member_state', 'supplier_information', 'technical_documentation', 'declaration_of_conformity']);

// Articles 16(1) and 39(2). `records`: [{ id, supersedesId, recordKind, languageCode, countryCode, supplierId, applies, statedOn }];
// `supplierIds`: the supplier of every line of the approved bill of materials (null where a component names none);
// `marketCountries`: the Member States with a market of the packaging on the day; `statement`: the yes-or-no statement
// art_39_2_declaration_languages_cover_markets_of_placing, or null. A recorded mismatch is false whatever else is missing.
export function computeLanguageInputs({ records = [], supplierIds = [], marketCountries = [], statement = null, at = new Date() } = {}) {
  const day = dayOf(at);
  const standing = currentRows(records).filter((row) => statedBy(row, day) && row.applies === true);
  const languages = (kind, matches = () => true) => new Set(standing.filter((row) => row.recordKind === kind && matches(row)).map((row) => row.languageCode));

  const understood = languages('understood_by_manufacturer');
  let supplierInformationUnderstood = null;
  if (understood.size) {
    const known = [...new Set(supplierIds.filter(Boolean))];
    const results = known.map((supplierId) => {
      const used = [...languages('supplier_information', (row) => row.supplierId === supplierId)];
      return used.length ? used.some((code) => understood.has(code)) : null;
    });
    if (results.includes(false)) supplierInformationUnderstood = false;
    else if (known.length && supplierIds.every(Boolean) && !results.includes(null)) supplierInformationUnderstood = true;
  }

  const declared = languages('declaration_of_conformity');
  const markets = [...new Set(marketCountries)].map((country) => [...languages('required_by_member_state', (row) => row.countryCode === country)]);
  let declarationLanguagesCoverRequired = null;
  if (statement === false || (declared.size && markets.some((required) => required.some((code) => !declared.has(code))))) declarationLanguagesCoverRequired = false;
  else if (declared.size && markets.length && markets.every((required) => required.length)) declarationLanguagesCoverRequired = true;
  return { supplierInformationUnderstood, declarationLanguagesCoverRequired };
}

export const INNOVATIVE_DECISIONS = Object.freeze(['considered_innovative', 'considered_not_innovative', 'no_decision_received']);

// Article 6(10): "If the competent authority considers that the packaging is not innovative packaging, the economic operator
// shall comply with the existing design for recycling criteria." `decisions`: [{ id, supersedesId, decision, statedOn }].
export function computeInnovativeDecisions({ decisions = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const standing = currentRows(decisions).filter((row) => statedBy(row, day));
  return { recorded: standing.length > 0, notRefused: standing.length ? !standing.some((row) => row.decision === 'considered_not_innovative') : null };
}

export const MARK_KINDS = Object.freeze(['label', 'mark', 'symbol', 'inscription']);
export const MARK_SUBJECTS = Object.freeze(['sustainability_requirements', 'packaging_characteristics', 'waste_management_options', 'other']);

// Article 12(8). `marks`: [{ id, supersedesId, concerns, present, likelyToMislead, statedOn }]. A mark about something else is
// outside the ban. A present mark recorded as misleading is a violation whatever else is missing.
export function computeMarksInventory({ marks = [], at = new Date() } = {}) {
  const day = dayOf(at);
  const present = currentRows(marks).filter((row) => statedBy(row, day) && row.present === true);
  const covered = present.filter((row) => row.concerns !== 'other');
  if (covered.some((row) => row.likelyToMislead === true)) return { noneMisleading: false };
  return { noneMisleading: present.length && covered.every((row) => row.likelyToMislead === false) ? true : null };
}
