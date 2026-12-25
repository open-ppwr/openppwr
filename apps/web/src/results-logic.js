// SPDX-License-Identifier: Apache-2.0
//
// What the results screen needs to know about a rule, as data: where a person fixes a failed or unknown result.
//
// A result that only says FAIL leaves the reader to guess which of thirty-odd registers holds the missing fact. This
// module answers that per rule. Each entry names the registers (ids from `registers-spec.js`) where the data the rule
// reads is recorded, whether the evidence step applies, whether the answer is packaging master data (the import step)
// and, where nothing applies, the reason in words. `test/results-targets.test.mjs` reads the shipped rule package and
// fails when a rule has neither a target nor a stated reason, so a new rule cannot reach a user without a way forward.
//
// The module holds no copy. Reasons are translation keys; the labels come from `results-copy.js`.

import { REGISTER_BY_ID } from './registers-spec.js';

const target = (registers, { evidence = false, data = false, reason = null, masterData = false, remediate = false } = {}) => Object.freeze({ registers: Object.freeze(registers), evidence, data, reason, masterData, remediate });

// Rules whose figure is read from the stored recycled-content value of the packaging. Only for these does a
// remediation make sense with a recycled-content correction; for every other rule the field would write a number
// that the rule never looks at.
const RECYCLED_FIGURE_RULES = new Set(['OPENPPWR-DEMO-RC', 'DEMO-RECYCLED-CONSISTENCY']);

export const RULE_TARGETS = Object.freeze({
  'PPWR-ART12-8-MARKS-INVENTORY-NONE-MISLEADING': target(['packaging-marks']),
  'PPWR-ART6-10-INNOVATIVE-STATUS-NOT-REFUSED': target(['innovative-decisions']),
  'PPWR-ART16-1-SUPPLIER-INFORMATION-LANGUAGE': target(['language-records']),
  'PPWR-ART5-6-RESULTS-LINKED-TO-TEST-REPORTS': target(['substance-report-links', 'technical-documentation']),
  'PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED': target(['epr-status']),
  'PPWR-EPR-A45-3-REPRESENTATIVE-MANDATE-RECORDED': target(['epr-mandates']),
  'PPWR-EPR-A55-END-USER-INFORMATION-RECORDED': target(['epr-end-user-information']),
  'PPWR-ART26-1-REUSE-SYSTEM-INCENTIVE': target(['reuse-system-facts', 'reuse-system-markets']),
  'PPWR-ART26-2-PARTICIPANT-CONFIRMATIONS': target(['reuse-system-confirmations']),
  'PPWR-ART27-1-ANNEX-VI-PART-A-REQUIREMENTS': target(['reuse-system-requirements']),
  'PPWR-ART27-2-RECONDITIONING-PART-B': target(['reuse-system-requirements']),
  'PPWR-ART27-4-CLOSED-LOOP-RETURN': target(['reuse-system-facts']),
  'PPWR-ART10-1-MINIMISATION-ASSESSMENT-COMPLETE': target(['minimisation-assessments', 'minimisation-criteria']),
  'PPWR-ART10-2-NO-APPARENT-VOLUME-FEATURE': target(['minimisation-assessments']),
  'PPWR-K1-A5-4-HEAVY-METALS': target(['heavy-metals', 'heavy-metal-derogation-facts'], { evidence: true }),
  'PPWR-K1-A5-5A-PFAS-SINGLE': target(['pfas', 'substance-facts'], { evidence: true }),
  'PPWR-K1-A5-5B-PFAS-SUM': target(['pfas', 'substance-facts'], { evidence: true }),
  'PPWR-K1-A5-5C-PFAS-TOTAL': target(['pfas', 'substance-facts'], { evidence: true }),
  'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM': target(['claims', 'claims-reviews'], { evidence: true }),
  'PPWR-K1-A14-CLAIM-SCOPE-STATED': target(['claims', 'claims-reviews'], { evidence: true }),
  'PPWR-K1-A15-5-IDENTIFICATION': target(['identification']),
  'PPWR-K1-A15-6-MANUFACTURER-DETAILS': target(['packaging-operators', 'operators']),
  'PPWR-K1-A24-1-EMPTY-SPACE': target([], { data: true, reason: 'resultsReasonVolumeData' }),
  'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED': target(['corrective-measures']),
  'PPWR-ART15-8-AUTHORITIES-INFORMED': target(['measure-notifications', 'corrective-measures']),
  'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME': target(['authority-requests', 'authority-responses']),
  'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED': target([], { evidence: true }),
  'PPWR-ART17-MANDATE-CURRENT': target(['operator-mandates', 'operator-roles']),
  'PPWR-ART17-MANDATE-SCOPE-LAWFUL': target(['operator-mandates']),
  'PPWR-ART18-IMPORTER-VERIFICATIONS': target(['operator-verifications', 'packaging-operators']),
  'PPWR-ART18-IMPORTER-DETAILS': target(['packaging-operators', 'operator-verifications']),
  'PPWR-ART19-DISTRIBUTOR-VERIFICATIONS': target(['operator-verifications', 'packaging-operators']),
  'PPWR-ART21-DEEMED-PRODUCER': target(['deemed-manufacturer-facts']),
  'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE': target(['technical-documentation', 'annex-vii-exclusions', 'declaration']),
  'PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE': target(['change-log']),
  'PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED': target(['chain-of-custody']),
  'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT': target(['substances-assessments', 'substance-entries'], { evidence: true }),
  'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED': target(['reuse-conditions']),
  'PPWR-ART25-PROHIBITED-FORMATS': target(['format-classifications', 'format-derogations', 'directive-2019-904', 'markets']),
  'PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET': target(['substance-facts'], { data: true, reason: 'resultsReasonBomShare' }),
  'PPWR-ART7-1-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER': target(['substance-facts'], { data: true, reason: 'resultsReasonBomShare' }),
  'PPWR-ART7-1-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE': target(['beverage-bottle-fact'], { data: true, reason: 'resultsReasonBomShare' }),
  'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC': target([], { data: true, reason: 'resultsReasonBomShare' }),
  // Rules of package 2026.12.x. A statement is a fact only the operator can state; the register holds it, the rule reads it.
  'PPWR-ART24-4-EMPTY-SPACE-MINIMUM-NECESSARY': target(['statements']),
  'PPWR-ART15-7-INFORMATION-LEGIBLE': target(['statements']),
  'PPWR-ART18-4-IMPORTER-INFORMATION-LEGIBLE': target(['statements', 'packaging-operators']),
  'PPWR-ART12-8-MARKS-NOT-MISLEADING': target(['statements']),
  'PPWR-ART12-1-DEPOSIT-LABEL-PLACED': target(['statements']),
  'PPWR-ART17-2-REPRESENTATIVE-TASKS-PERFORMED': target(['statements', 'operator-mandates']),
  'PPWR-ART18-2-IMPORTER-WITHHOLDS-UNTIL-CONFORMITY': target(['statements', 'packaging-operators']),
  'PPWR-ART55-2-INFORMATION-UP-TO-DATE': target(['statements']),
  'PPWR-ART35-TEST-METHODS-RELIABLE': target(['statements']),
  'PPWR-ART39-2-DECLARATION-LANGUAGES': target(['statements', 'declaration', 'language-records']),
  'PPWR-ART39-2-DECLARATION-CURRENT': target(['change-log', 'declaration']),
  'PPWR-ART6-10-INNOVATIVE-NOTIFICATION': target(['innovative-notification']),
  'PPWR-ART18-6-IMPORTER-AUTHORITIES-INFORMED': target(['measure-notifications', 'corrective-measures']),
  'PPWR-ART19-5-DISTRIBUTOR-AUTHORITIES-INFORMED': target(['measure-notifications', 'corrective-measures']),
  'PPWR-ART18-8-IMPORTER-REQUEST-ANSWERED-IN-TIME': target(['authority-requests', 'authority-responses']),
  'PPWR-ART17-2D-REPRESENTATIVE-REQUEST-ANSWERED-IN-TIME': target(['authority-requests', 'authority-responses']),
  'PPWR-ART19-6-DISTRIBUTOR-REQUEST-ANSWERED': target(['authority-requests', 'authority-responses']),
  'PPWR-ART4-4-TRADE-FAIR-SHOWING': target(['statements']),
  'PPWR-K1-A5-5C-FLUORINE-PROOF-ON-REQUEST': target(['statements', 'pfas']),
  'PPWR-ART5-6-METALS-PFAS-IN-TECHNICAL-DOCUMENTATION': target(['statements', 'technical-documentation']),
  'PPWR-ART7-6-RECYCLED-CONTENT-DEMONSTRATED': target(['statements', 'exemption-facts']),
  'PPWR-ART16-2-CONTACT-SENSITIVE-DOCUMENTATION': target(['statements', 'substance-facts']),
  'PPWR-ART19-3-DISTRIBUTOR-WITHHOLDS-UNTIL-CONFORMITY': target(['statements']),
  'PPWR-ART58-4-ORDERED-MEASURE-IN-TIME': target(['corrective-measures']),
  'PPWR-ART60-3-ORDERED-MEASURE-IN-TIME': target(['corrective-measures']),
  'PPWR-EPR-A44-12-REGISTRATION-CHANGES-NOTIFIED': target(['epr-change-notifications', 'epr-status']),
  // Rules of the 1.4.0 package (2026.12.14): recorded facts beside the file-bound rules, the Article 44 records, compostability.
  'PPWR-K1-A14-CLAIM-DECLARED-NOT-BEYOND-MINIMUM': target(['claims', 'claims-reviews']),
  'PPWR-ART10-1-REDUCTION-OPPORTUNITIES-INVESTIGATED': target(['minimisation-assessments', 'minimisation-criteria']),
  'PPWR-ART10-1-NOT-MATERIAL-SUBSTITUTION-ONLY': target(['minimisation-assessments', 'minimisation-criteria']),
  'PPWR-K1-A5-4-HEAVY-METALS-EXCEEDANCE-RECORDED': target(['heavy-metals', 'heavy-metal-derogation-facts']),
  'PPWR-K1-A5-5A-PFAS-SINGLE-AT-OR-ABOVE-LIMIT-RECORDED': target(['pfas', 'substance-facts']),
  'PPWR-K1-A5-5B-PFAS-SUM-AT-OR-ABOVE-LIMIT-RECORDED': target(['pfas', 'substance-facts']),
  'PPWR-K1-A5-5C-PFAS-TOTAL-AT-OR-ABOVE-LIMIT-RECORDED': target(['pfas', 'substance-facts']),
  'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-DEFECT-RECORDED': target(['substances-assessments', 'substance-entries']),
  'PPWR-EPR-A44-2-APPLICATION-FILED': target(['epr-status', 'national-producer-registers']),
  'PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY': target(['epr-status', 'national-producer-registers', 'markets']),
  'PPWR-EPR-A44-5-APPLICATION-INFORMATION-RECORDED': target(['epr-status']),
  'PPWR-EPR-A44-7-ANNUAL-REPORT-SUBMITTED': target(['epr-report-submissions', 'national-producer-registers']),
  'PPWR-ART9-1-INDUSTRIAL-COMPOSTABLE': target(['art91-formats', 'industrial-compostability'], { evidence: true }),
  'PPWR-ART9-1-HOME-COMPOSTABLE': target(['art91-formats', 'home-composting', 'home-composting-requirements'], { evidence: true }),
  'PPWR-ART9-4-COMPOSTABILITY-DOCUMENTATION': target(['art91-formats', 'industrial-compostability', 'home-composting']),
  'PPWR-ART7-2-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET': target(['manufacturing-plants', 'plant-production'], { data: true, reason: 'resultsReasonBomShare' }),
  'PPWR-ART7-2-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER': target(['manufacturing-plants', 'plant-production'], { data: true, reason: 'resultsReasonBomShare' }),
  'PPWR-ART7-2-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE': target(['manufacturing-plants', 'plant-production', 'beverage-bottle-fact'], { data: true, reason: 'resultsReasonBomShare' }),
  'PPWR-ART7-2-RECYCLED-CONTENT-D-OTHER-PLASTIC': target(['manufacturing-plants', 'plant-production'], { data: true, reason: 'resultsReasonBomShare' }),
  // Rules of package 2026.12.11. The documentation rules read sections built from the registers named here; the
  // register rules read what an operator states, and a missing statement is UNKNOWN, never a pass.
  'PPWR-ART15-10-AUTHORITY-RESPONSES-COMPLETE': target(['authority-requests', 'authority-responses']),
  'PPWR-ART18-8-IMPORTER-RESPONSES-COMPLETE': target(['authority-requests', 'authority-responses']),
  'PPWR-ART17-2D-REPRESENTATIVE-RESPONSES-COMPLETE': target(['authority-requests', 'authority-responses']),
  'PPWR-ART22-CHAIN-OF-CUSTODY-RETENTION': target(['chain-of-custody']),
  'PPWR-ART22-1B-RECIPIENTS-COMPLETE': target(['recipient-completeness-statements', 'chain-of-custody']),
  'PPWR-ART14-2-CLAIMS-DEMONSTRATED-IN-DOCUMENTATION': target(['claims', 'technical-documentation']),
  'PPWR-ART11-3-REUSE-COMPLIANCE-DEMONSTRATED': target(['reuse-conditions', 'technical-documentation']),
  'PPWR-ART26-2-SYSTEM-DESCRIPTION-IN-DOCUMENTATION': target(['reuse-system-facts', 'technical-documentation']),
  'PPWR-ART10-4-MINIMISATION-DOCUMENTED': target(['minimisation-assessments', 'technical-documentation']),
  'PPWR-ART15-2-EU-DECLARATION-SIGNED': target(['declaration-signatures', 'declaration']),
  'PPWR-ART15-12-SUPPLIER-DEEMED-MANUFACTURER': target(['own-name-arrangements', 'operator-roles']),
  'PPWR-ART6-10-INNOVATIVE-WITHIN-FIVE-YEARS': target(['innovative-notification']),
  'PPWR-ART6-10-INNOVATIVE-TIMELINE-INCLUDED': target(['innovative-notification']),
  'PPWR-ART18-6-IMPORTER-MEASURE-TAKEN': target(['corrective-measures']),
  'PPWR-ART19-5-DISTRIBUTOR-MEASURE-TAKEN': target(['corrective-measures']),
  'PPWR-ART18-7-IMPORTER-RETENTION-RECORDED': target(['importer-retention-records', 'operator-roles']),
  'PPWR-EPR-A47-1-AUTHORISATION-APPLIED-FOR': target(['epr-authorisations', 'epr-status']),
  'PPWR-EPR-A47-4-AUTHORISATION-CHANGES-NOTIFIED': target(['epr-authorisation-changes', 'epr-authorisations']),
  'PPWR-ART17-2E-REPRESENTATIVE-TERMINATES-MANDATE': target(['statements', 'operator-mandates']),
  'PPWR-ART17-2C-REPRESENTATIVE-PROVIDES-INFORMATION': target(['statements', 'operator-mandates']),
  'PPWR-ART17-2B-REPRESENTATIVE-COOPERATES': target(['statements', 'operator-mandates']),
  'PPWR-ART29-2-OWN-SITES-REUSABLE': target(['transport-classifications', 'reuse-targets']),
  'PPWR-ART29-3-B2B-SAME-MEMBER-STATE-REUSABLE': target(['transport-classifications', 'reuse-targets']),
  // Demonstration rules. They read packaging master data, which this product changes by import only.
  'OPENPPWR-DEMO-RC': target([], { data: true }),
  // The guide rule of version 2 reads the recycled share worked out from the bill of materials: the finding is closed in the materials (master data).
  'OPENPPWR-DEMO-GUIDE': target([], { evidence: true, masterData: true }),
  // The four demonstration rules read figures a visitor corrects on the screen: the recycled content by remediating the gap, the
  // mass and the volumes in the master data update, the declaration of a supplier through the evidence step.
  'DEMO-MASS-BALANCE': target([], { masterData: true }),
  'DEMO-RECYCLED-CONSISTENCY': target([], { evidence: true, remediate: true }),
  // Version 2: the recycled share comes from the materials of the bill of materials, so the finding is closed in the master data, not by a typed figure.
  'DEMO-RECYCLED-SHARE': target([], { evidence: true, masterData: true }),
  'DEMO-EMPTY-SPACE': target([], { masterData: true }),
  'DEMO-CONTAINMENT': target([], { masterData: true }),
});

// A rule from a package this repository never saw. It is shown with a reason rather than with nothing.
const UNKNOWN_RULE = target([], { reason: 'resultsReasonUnknownRule' });

export function targetsFor(ruleId) {
  return RULE_TARGETS[ruleId] || UNKNOWN_RULE;
}

export function hasWayForward(ruleId) {
  const found = targetsFor(ruleId);
  return found.registers.length > 0 || found.evidence || found.data || found.masterData || found.remediate || Boolean(found.reason);
}

// Every register id a rule points at must exist; used by the test and as a guard at render time.
export function knownRegisters(ruleId) {
  return targetsFor(ruleId).registers.filter((id) => REGISTER_BY_ID.has(id));
}

export function acceptsRecycledPatch(ruleId) {
  return RECYCLED_FIGURE_RULES.has(ruleId);
}

// ---------------------------------------------------------------------------------------------------
// Query strings for the filtered lists. Empty values are dropped, never sent as empty filters.
export function withQuery(path, filters = {}) {
  const parts = Object.entries(filters).filter(([, value]) => value !== '' && value !== null && value !== undefined && value !== false)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value === true ? 'true' : String(value))}`);
  if (parts.length === 0) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${parts.join('&')}`;
}

// The sentence(s) a row explains itself with, already in the language of the request (`messages`
// comes from the API). Passed checks are not part of the reason a result failed, so they are left out of FAIL
// and UNKNOWN rows; a PASS or NOT_APPLICABLE row shows what was checked.
export function explanationLines(row) {
  const messages = Array.isArray(row?.messages) ? row.messages.filter((text) => typeof text === 'string' && text) : [];
  // Version 2 sends the sentences (`messages`, in the language of the request) and, for a result, the trace they came from
  // (`explanationJson`). Message `i` belongs to trace item `i`; the pairing is used only when both have the same length, because
  // otherwise it is not known which sentence belongs to which check and every sentence is shown. A gap carries the same trace.
  let trace = [];
  if (typeof row?.explanationJson === 'string' && row.explanationJson) {
    try { const parsed = JSON.parse(row.explanationJson); trace = Array.isArray(parsed) ? parsed : []; } catch { trace = []; }
  }
  if (trace.length !== messages.length) return messages;
  const failing = row?.outcome === 'FAIL' || row?.outcome === 'UNKNOWN';
  const wanted = failing ? messages.filter((_, index) => trace[index]?.passed === false) : messages;
  return wanted.length > 0 ? wanted : messages;
}

// The checks of a FAIL or UNKNOWN result that did pass, as the sentences of the same request language: they say what is in order, so a
// person does not look for it. Empty when the trace and the sentences cannot be paired, or the row is not a failing one (those show
// every check already).
export function passedLines(row) {
  if (row?.outcome !== 'FAIL' && row?.outcome !== 'UNKNOWN') return [];
  const messages = Array.isArray(row?.messages) ? row.messages.filter((text) => typeof text === 'string' && text) : [];
  let trace = [];
  if (typeof row?.explanationJson === 'string' && row.explanationJson) {
    try { const parsed = JSON.parse(row.explanationJson); trace = Array.isArray(parsed) ? parsed : []; } catch { trace = []; }
  }
  if (trace.length !== messages.length) return [];
  return messages.filter((_, index) => trace[index]?.passed === true);
}

export function missingItems(row) {
  const inputs = missingInputDetails(row).map((item) => item.name);
  const evidence = Array.isArray(row?.missingEvidence) ? row.missingEvidence : [];
  return { inputs, evidence, any: inputs.length + evidence.length > 0 };
}

// The missing inputs of a row as { name, label, note }: the readable label and the note of `missingInputs` when the API
// sends them, the technical name alone otherwise. The name stays on the screen beside the label so the code can still be quoted.
export function missingInputDetails(row) {
  const items = Array.isArray(row?.missingInputs) ? row.missingInputs : [];
  return items.map((item) => (typeof item === 'string' ? { name: item, label: item, note: null } : item))
    .filter((item) => item && item.name)
    .map((item) => ({ name: String(item.name), label: item.label ? String(item.label) : String(item.name), note: item.note ? String(item.note) : null }));
}

// Days since the non-conformity was identified, for an open corrective measure of Article 18(6) or 19(5). A count only: no
// verdict, no limit, no colour. Absent or not a whole number of days means nothing is shown.
export function daysSinceIdentified(row) {
  const value = row?.daysSinceIdentified;
  return Number.isInteger(value) && value >= 0 ? value : null;
}

// Rules are keyed `ruleId@version` in the workbench; the legal basis (article) lives on the rule.
export function ruleIndex(items = []) {
  const index = new Map();
  for (const rule of items) index.set(`${rule.ruleId}@${rule.version}`, rule);
  return index;
}

// "Article 7" + "1, point (a)" -> "Article 7(1), point (a)" in English, "art. 7 ust. 1 lit. a" in Polish and
// "Artikel 7 Absatz 1 Buchstabe a" in German. The legal basis is stored in English; the screen is not.
export function articleOf(rule, locale = 'en') {
  const basis = rule?.legalBasis;
  if (!basis?.article) return null;
  const number = /^Article\s+(.+)$/u.exec(basis.article)?.[1] ?? basis.article;
  const paragraph = String(basis.paragraph ?? '');
  const match = /^(\d+)(?:,\s*point\s*\(([a-z]+)\))?$/u.exec(paragraph);
  if (locale === 'pl') return `art. ${number}${match ? ` ust. ${match[1]}${match[2] ? ` lit. ${match[2]}` : ''}` : (paragraph ? ` ${paragraph}` : '')}`;
  if (locale === 'de') return `Artikel ${number}${match ? ` Absatz ${match[1]}${match[2] ? ` Buchstabe ${match[2]}` : ''}` : (paragraph ? ` ${paragraph}` : '')}`;
  return `Article ${number}${match ? `(${match[1]})${match[2] ? `, point (${match[2]})` : ''}` : (paragraph ? `, ${paragraph}` : '')}`;
}


// ---------------------------------------------------------------------------------------------------
// The state of a generated Annex VII / VIII document, as the screen states it. Mirrors the notice printed on the first
// page of the PDF (`packages/dossier/src/annex-pdf.mjs`), so the screen and the file cannot disagree about whether a
// document is a complete record. `blocking` means the document must not be mistaken for a finished one.
export function documentBannerKey(document) {
  if (!document) return null;
  const gapCount = Array.isArray(document.gaps) ? document.gaps.length : 0;
  if (document.kind === 'eu-declaration-of-conformity') {
    if (document.status === 'SIGNATURE_DIGEST_MISMATCH') return { level: 'blocking', key: 'regBannerMismatch' };
    if (document.status === 'INCOMPLETE' || gapCount > 0) return { level: 'blocking', key: 'regBannerIncomplete' };
    if (document.status === 'COMPLETE_UNSIGNED') return { level: 'blocking', key: 'regBannerUnsigned' };
    return { level: 'ok', key: 'regBannerComplete' };
  }
  if (document.status === 'INCOMPLETE' || gapCount > 0) return { level: 'blocking', key: 'regBannerIncomplete' };
  return { level: 'ok', key: 'regBannerComplete' };
}

export const DOCUMENT_FORMATS = Object.freeze([
  { format: 'pdf', extension: 'pdf', labelKey: 'regDownloadPdf', mime: 'application/pdf' },
  { format: 'json', extension: 'json', labelKey: 'regDownloadJson', mime: 'application/json' },
  { format: 'text', extension: 'txt', labelKey: 'regDownloadText', mime: 'text/plain' },
]);

// The file name a download is saved under: the document kind, its recorded version and the language it was
// generated in, the same pattern the API's `Content-Disposition` uses for the PDF.
export function documentFilename(document, locale, extension) {
  const kind = String(document?.kind || 'document').replace(/[^a-z0-9-]/giu, '');
  const version = Number.isInteger(document?.version) ? `-v${document.version}` : '';
  return `${kind}${version}-${locale}.${extension}`;
}

// The standing of a rule version for display. A result or a gap under a version that is not in force stays on the screen and is
// marked, never hidden: `withdrawn` (an operator withdrew it), `notYet` (its period has not begun) and `historical` (replaced by a
// newer version or expired). A rule that is in force, and a rule the screen has not loaded, have no mark.
export function ruleStanding(rule, today = new Date().toISOString().slice(0, 10)) {
  if (!rule || typeof rule !== 'object') return null;
  if (rule.lifecycleStatus === 'withdrawn') return 'withdrawn';
  if (rule.inForce !== false) return null;
  if (typeof rule.effectiveFrom === 'string' && rule.effectiveFrom > today) return 'notYet';
  return 'historical';
}
