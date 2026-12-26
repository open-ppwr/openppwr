// SPDX-License-Identifier: Apache-2.0
//
// The working report: a document for a person who has open gaps and results that are not yet passes, and who wants to see them in
// one place BEFORE a review is frozen. It is not a dossier and cannot be mistaken for one:
//
//   * its kind is `working_report`, it says `frozen: false` and `reviewSnapshotId: null`, and its schema is its own;
//   * it has no checksum manifest, no signature and no ZIP, and nothing about it is stored in `review_snapshots`;
//   * its file names end in `-INCOMPLETE`;
//   * every page of the PDF carries a coloured bar at the top and at the bottom and a diagonal watermark that say it is
//     incomplete, in English, Polish and German; the JSON and CSV carry the same notice in their first lines;
//   * the German notice carries `REQUIRES HUMAN DE REGULATORY REVIEW` on every page, as the German dossier does.
//
// It states what the record holds and lacks. It is not a legal assessment and not a declaration of conformity.
//
// Pure functions: the data is gathered by the caller (`apps/api/src/working-report-service.mjs`), nothing here reads a database.

import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { recordFacts } from './v2/records.mjs';

export const WORKING_REPORT_KIND = 'working_report';
export const WORKING_REPORT_SCHEMA = 'openppwr.working-report/1.0.0';
export const DE_REVIEW_MARKER = 'REQUIRES HUMAN DE REGULATORY REVIEW';
export const WORKING_REPORT_FORMATS = Object.freeze(['pdf', 'json', 'csv']);
export const WORKING_REPORT_LOCALES = Object.freeze(['en', 'pl', 'de']);
// The most rows each list of the PDF carries. Drawing costs time and memory in proportion to the rows, so the PDF is bounded per list; the same
// report as JSON or CSV carries every row (the service bounds all three together). What the PDF leaves out is stated in the PDF, beside the list.
export const WORKING_REPORT_PDF_LIMITS = Object.freeze({ results: 400, gaps: 300, toComplete: 400, missingAssessments: 300, evidenceOutstanding: 300, operatorRecords: 300 });

// The report as the PDF prints it: each list cut to its limit, and what was left out counted. The report itself is not changed.
export function limitForPdf(report, limits = WORKING_REPORT_PDF_LIMITS) {
  const printable = { ...report };
  const omitted = {};
  const open = (rows) => rows;
  for (const [name, max] of Object.entries(limits)) {
    const rows = open(list(report[name]));
    if (rows.length > max) { printable[name] = rows.slice(0, max); omitted[name] = { shown: max, total: rows.length }; }
  }
  return { printable, omitted };
}

const require = createRequire(import.meta.url);
const regularFont = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const boldFont = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

// What every page says, in all three languages whatever the language of the report.
export const NOTICE = Object.freeze({
  en: 'WORKING REPORT - INCOMPLETE. Not a review dossier, not a legal assessment, not a declaration of conformity.',
  pl: 'RAPORT ROBOCZY - NIEKOMPLETNY. To nie jest dossier przeglądu, ocena prawna ani deklaracja zgodności.',
  de: 'ARBEITSBERICHT - UNVOLLSTÄNDIG. Kein Prüf-Dossier, keine rechtliche Bewertung, keine Konformitätserklärung.',
});

const TEXT = {
  en: {
    title: 'Working report', subtitle: 'Current state of the data, results, gaps and what is still missing',
    differs: 'This is not the dossier. The dossier is frozen, checksummed and made only when no rule in force is FAIL or UNKNOWN and no gap is open. This report is made at any time, is not frozen, has no checksums or signature and is not stored.',
    generated: 'Generated', organization: 'Organization', reportId: 'Report ID', scope: 'Scope', allPackaging: 'all packaging records', allRules: 'all rules',
    packagingOf: 'Packaging records in this report: {n} of {total}', rulesFilter: 'Rules selected: {list}', packagingFilter: 'Packaging selected: {list}',
    notFound: 'Packaging identifiers not found: {list}',
    freezeTitle: 'What stops the freeze', freezeReady: 'The readiness check finds nothing that stops the freeze at the date of this report. The freeze also recomputes the assessments, so it can still be refused.', freezeCode: 'Refusal the freeze would give: {code}',
    freezeCounts: 'Packaging records: {packaging}. Rules in force: {rules}. Assessments expected: {expected}. Missing: {missing}. FAIL or UNKNOWN: {blocking}. Open gaps: {gaps}. Out of date: {stale}.',
    noRules: 'No rule is in force today.',
    summaryTitle: 'Summary of this report', summaryOutcomes: 'Current results under rules in force: {list}', summaryNone: 'none',
    summaryGaps: 'Open gaps under rules in force: {n}. Unassigned: {u}.', summaryMissing: 'Assessments missing: {n}. Out of date: {s}.', summaryHistorical: 'Results under rules no longer in force (kept for the record): {n}.',
    resultsTitle: 'Results per packaging record and rule', noResults: 'No current result.', standingHistorical: 'historical', rule: 'Rule', version: 'version',
    missingAssessmentsTitle: 'Assessments missing', gapsTitle: 'Open gaps', owner: 'owner', unassigned: 'no owner', status: 'status',
    toCompleteTitle: 'Register to complete: missing inputs and evidence', kindInput: 'input', kindEvidence: 'evidence', kindAssessment: 'assessment', kindReassess: 'run the assessment again',
    registers: 'where to record it', dataImport: 'catalogue import', evidenceStep: 'evidence step',
    evidenceTitle: 'Evidence still owed by suppliers', evidenceNotProvided: 'not provided', evidenceRejected: 'rejected or expired',
    recordsTitle: 'Operator records (not assessed)', recordsNote: 'Entries of the registers as the operator recorded them. No rule judges them and the product does not check them.', recordsWithheld: 'personal data not included',
    rulesTitle: 'Rules in force', upcomingTitle: 'Rules that start later', startsOn: 'in force from', none: 'none',
    omitted: '{shown} of {total} rows are printed here; {left} are left out of this PDF. Every row is in the JSON and CSV forms of this report: make the report again with format json or csv.',
    footer: 'Working report - incomplete - not a review dossier', barOpen: 'open gaps', barUnknown: 'unknown', barGenerated: 'generated', page: 'page',
    watermark: 'INCOMPLETE',
    outcomeLabel: { PASS: 'PASS', FAIL: 'FAIL', UNKNOWN: 'UNKNOWN', NOT_APPLICABLE: 'NOT_APPLICABLE' },
    missingReason: 'missing', evidenceLabels: { RECYCLED_CONTENT_DECLARATION: 'Declaration of the recycled content', SUBSTANCES_OF_CONCERN_ASSESSMENT: 'Assessment of substances of concern' },
    evidencePrefix: 'Evidence',
  },
  pl: {
    title: 'Raport roboczy', subtitle: 'Bieżący stan danych, wyniki, luki i to, czego jeszcze brakuje',
    differs: 'To nie jest dossier. Dossier jest zamrożone, ma sumy kontrolne i powstaje dopiero, gdy żadna obowiązująca reguła nie ma wyniku FAIL ani UNKNOWN i nie ma otwartych luk. Ten raport powstaje w dowolnej chwili, nie jest zamrożony, nie ma sum kontrolnych ani podpisu i nie jest przechowywany.',
    generated: 'Wygenerowano', organization: 'Organizacja', reportId: 'Identyfikator raportu', scope: 'Zakres', allPackaging: 'wszystkie opakowania', allRules: 'wszystkie reguły',
    packagingOf: 'Opakowania w tym raporcie: {n} z {total}', rulesFilter: 'Wybrane reguły: {list}', packagingFilter: 'Wybrane opakowania: {list}',
    notFound: 'Nie znaleziono identyfikatorów opakowań: {list}',
    freezeTitle: 'Co blokuje zamrożenie', freezeReady: 'Kontrola gotowości nie znajduje w dniu tego raportu niczego, co blokuje zamrożenie. Zamrożenie przelicza jeszcze oceny, więc nadal może zostać odmówione.', freezeCode: 'Odmowa, jaką dałoby zamrożenie: {code}',
    freezeCounts: 'Opakowania: {packaging}. Reguły obowiązujące: {rules}. Oczekiwane oceny: {expected}. Brakujące: {missing}. FAIL lub UNKNOWN: {blocking}. Otwarte luki: {gaps}. Nieaktualne: {stale}.',
    noRules: 'Dziś nie obowiązuje żadna reguła.',
    summaryTitle: 'Podsumowanie raportu', summaryOutcomes: 'Bieżące wyniki dla reguł obowiązujących: {list}', summaryNone: 'brak',
    summaryGaps: 'Otwarte luki dla reguł obowiązujących: {n}. Bez właściciela: {u}.', summaryMissing: 'Brakujące oceny: {n}. Nieaktualne: {s}.', summaryHistorical: 'Wyniki dla reguł, które już nie obowiązują (zachowane w zapisie): {n}.',
    resultsTitle: 'Wyniki wg opakowania i reguły', noResults: 'Brak bieżącego wyniku.', standingHistorical: 'historyczna', rule: 'Reguła', version: 'wersja',
    missingAssessmentsTitle: 'Brakujące oceny', gapsTitle: 'Otwarte luki', owner: 'właściciel', unassigned: 'bez właściciela', status: 'stan',
    toCompleteTitle: 'Rejestr do uzupełnienia: brakujące dane i dowody', kindInput: 'dana', kindEvidence: 'dowód', kindAssessment: 'ocena', kindReassess: 'uruchom ocenę ponownie',
    registers: 'gdzie to zapisać', dataImport: 'import katalogu', evidenceStep: 'krok dowodów',
    evidenceTitle: 'Dowody, które są jeszcze winni dostawcy', evidenceNotProvided: 'nie dostarczono', evidenceRejected: 'odrzucony lub wygasły',
    recordsTitle: 'Zapisy operatora (nieoceniane)', recordsNote: 'Wpisy rejestrów w brzmieniu zapisanym przez operatora. Żadna reguła ich nie ocenia, a produkt ich nie sprawdza.', recordsWithheld: 'danych osobowych nie dołączono',
    rulesTitle: 'Reguły obowiązujące', upcomingTitle: 'Reguły, które zaczną obowiązywać później', startsOn: 'obowiązuje od', none: 'brak',
    omitted: 'Wydrukowano {shown} z {total} wierszy; {left} pominięto w tym PDF. Każdy wiersz jest w formach JSON i CSV tego raportu: utwórz raport ponownie z formatem json lub csv.',
    footer: 'Raport roboczy - niekompletny - nie jest dossier przeglądu', barOpen: 'otwarte luki', barUnknown: 'unknown', barGenerated: 'wygenerowano', page: 'strona',
    watermark: 'INCOMPLETE',
    outcomeLabel: { PASS: 'PASS', FAIL: 'FAIL', UNKNOWN: 'UNKNOWN', NOT_APPLICABLE: 'NOT_APPLICABLE' },
    missingReason: 'brak', evidenceLabels: { RECYCLED_CONTENT_DECLARATION: 'Deklaracja udziału recyklatu', SUBSTANCES_OF_CONCERN_ASSESSMENT: 'Ocena substancji zanieczyszczających' },
    evidencePrefix: 'Dowód',
  },
  de: {
    title: 'Arbeitsbericht', subtitle: 'Aktueller Stand der Daten, Ergebnisse, Lücken und was noch fehlt',
    differs: 'Dies ist nicht das Dossier. Das Dossier ist eingefroren, mit Prüfsummen versehen und entsteht erst, wenn keine geltende Regel FAIL oder UNKNOWN ist und keine Lücke offen ist. Dieser Bericht entsteht jederzeit, ist nicht eingefroren, hat weder Prüfsummen noch Unterschrift und wird nicht gespeichert.',
    generated: 'Erstellt', organization: 'Organisation', reportId: 'Berichtskennung', scope: 'Umfang', allPackaging: 'alle Verpackungen', allRules: 'alle Regeln',
    packagingOf: 'Verpackungen in diesem Bericht: {n} von {total}', rulesFilter: 'Ausgewählte Regeln: {list}', packagingFilter: 'Ausgewählte Verpackungen: {list}',
    notFound: 'Nicht gefundene Verpackungskennungen: {list}',
    freezeTitle: 'Was das Einfrieren verhindert', freezeReady: 'Die Bereitschaftsprüfung findet zum Zeitpunkt dieses Berichts nichts, was das Einfrieren verhindert. Das Einfrieren berechnet die Bewertungen zusätzlich neu und kann daher dennoch abgelehnt werden.', freezeCode: 'Ablehnung, die das Einfrieren ergäbe: {code}',
    freezeCounts: 'Verpackungen: {packaging}. Geltende Regeln: {rules}. Erwartete Bewertungen: {expected}. Fehlend: {missing}. FAIL oder UNKNOWN: {blocking}. Offene Lücken: {gaps}. Veraltet: {stale}.',
    noRules: 'Heute gilt keine Regel.',
    summaryTitle: 'Zusammenfassung des Berichts', summaryOutcomes: 'Aktuelle Ergebnisse zu geltenden Regeln: {list}', summaryNone: 'keine',
    summaryGaps: 'Offene Lücken zu geltenden Regeln: {n}. Ohne Verantwortlichen: {u}.', summaryMissing: 'Fehlende Bewertungen: {n}. Veraltet: {s}.', summaryHistorical: 'Ergebnisse zu nicht mehr geltenden Regeln (zur Dokumentation erhalten): {n}.',
    resultsTitle: 'Ergebnisse je Verpackung und Regel', noResults: 'Kein aktuelles Ergebnis.', standingHistorical: 'historisch', rule: 'Regel', version: 'Version',
    missingAssessmentsTitle: 'Fehlende Bewertungen', gapsTitle: 'Offene Lücken', owner: 'Verantwortlicher', unassigned: 'ohne Verantwortlichen', status: 'Status',
    toCompleteTitle: 'Zu ergänzendes Register: fehlende Eingaben und Nachweise', kindInput: 'Eingabe', kindEvidence: 'Nachweis', kindAssessment: 'Bewertung', kindReassess: 'Bewertung erneut ausführen',
    registers: 'wo zu erfassen', dataImport: 'Katalogimport', evidenceStep: 'Nachweisschritt',
    evidenceTitle: 'Nachweise, die Lieferanten noch schulden', evidenceNotProvided: 'nicht geliefert', evidenceRejected: 'abgelehnt oder abgelaufen',
    recordsTitle: 'Erfassungen des Akteurs (nicht bewertet)', recordsNote: 'Einträge der Register, wie der Akteur sie erfasst hat. Keine Regel beurteilt sie, und das Produkt prüft sie nicht.', recordsWithheld: 'personenbezogene Daten nicht enthalten',
    rulesTitle: 'Geltende Regeln', upcomingTitle: 'Regeln, die später gelten', startsOn: 'gilt ab', none: 'keine',
    omitted: '{shown} von {total} Zeilen sind hier gedruckt; {left} fehlen in diesem PDF. Jede Zeile steht in den Formen JSON und CSV dieses Berichts: Bericht erneut mit dem Format json oder csv erstellen.',
    footer: 'Arbeitsbericht - unvollständig - kein Prüf-Dossier', barOpen: 'offene Lücken', barUnknown: 'unknown', barGenerated: 'erstellt', page: 'Seite',
    watermark: 'INCOMPLETE',
    outcomeLabel: { PASS: 'PASS', FAIL: 'FAIL', UNKNOWN: 'UNKNOWN', NOT_APPLICABLE: 'NOT_APPLICABLE' },
    missingReason: 'fehlt', evidenceLabels: { RECYCLED_CONTENT_DECLARATION: 'Erklärung zum Rezyklatanteil', SUBSTANCES_OF_CONCERN_ASSESSMENT: 'Bewertung bedenklicher Stoffe' },
    evidencePrefix: 'Nachweis',
  },
};

const fill = (text, values) => String(text).replace(/\{(\w+)\}/gu, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match));
const textFor = (locale) => TEXT[locale] ?? TEXT.en;

// A readable name for an evidence type. Known types have a sentence in the three languages; any other type is shown as its
// code with underscores turned into spaces, never as an invented sentence.
export function evidenceLabel(type, locale = 'en') {
  const text = textFor(locale);
  const known = text.evidenceLabels[type];
  if (known) return known;
  return `${text.evidencePrefix}: ${String(type).replace(/_/gu, ' ').toLowerCase()}`;
}

export const workingReportFileName = (generatedAt, extension) => `working-report-${String(generatedAt).slice(0, 10)}-INCOMPLETE.${extension}`;

function requireText(value, name) {
  if (typeof value !== 'string' || value === '') throw new TypeError(`Working report input needs "${name}".`);
  return value;
}
const list = (value) => (Array.isArray(value) ? value : []);
const byKey = (...keys) => (left, right) => {
  for (const key of keys) {
    const a = String(left[key] ?? ''); const b = String(right[key] ?? '');
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
};

// Builds the report object from what the service gathered. Nothing is stored and nothing is computed from outside the input.
export function buildWorkingReport(input) {
  if (!input || typeof input !== 'object') throw new TypeError('Working report input is required.');
  const locale = WORKING_REPORT_LOCALES.includes(input.locale) ? input.locale : 'en';
  const reportId = requireText(input.reportId, 'reportId');
  const generatedAt = requireText(input.generatedAt, 'generatedAt');
  const registerFor = typeof input.registerFor === 'function' ? input.registerFor : () => ({ registers: [], evidence: false, data: false });

  const packaging = list(input.packaging).map((item) => ({ id: item.id, name: item.name ?? null, packagingType: item.packagingType ?? null, country: item.country ?? null, supplierId: item.supplierId ?? null, supplierName: item.supplierName ?? null })).sort(byKey('id'));
  const results = list(input.results).map((row) => ({
    packagingId: row.packagingId, packagingName: row.packagingName ?? null, ruleId: row.ruleId, ruleVersion: row.ruleVersion,
    standing: row.standing === 'historical' ? 'historical' : 'in_force', standingReason: row.standingReason ?? null,
    outcome: row.outcome, evaluatedAt: row.evaluatedAt ?? null,
    explanation: list(row.explanation).map(String),
    missingInputs: list(row.missingInputs).map((item) => ({ name: String(item.name), label: String(item.label ?? item.name), ...(item.note ? { note: String(item.note) } : {}) })),
    missingEvidence: list(row.missingEvidence).map((type) => ({ type: String(type), label: evidenceLabel(String(type), locale) })),
  })).sort(byKey('packagingId', 'ruleId', 'ruleVersion'));
  const gaps = list(input.gaps).map((row) => ({
    id: row.id, packagingId: row.packagingId, ruleId: row.ruleId, ruleVersion: row.ruleVersion, status: row.status,
    ownerId: row.ownerId ?? null, standing: row.standing === 'historical' ? 'historical' : 'in_force', updatedAt: row.updatedAt ?? null,
  })).sort(byKey('packagingId', 'ruleId', 'id'));
  const missingAssessments = list(input.missingAssessments).map((row) => ({ packagingId: row.packagingId, ruleId: row.ruleId, ruleVersion: row.ruleVersion })).sort(byKey('packagingId', 'ruleId', 'ruleVersion'));
  const stale = list(input.stale).map((row) => ({ packagingId: String(row.packagingId ?? row) })).sort(byKey('packagingId'));
  const evidenceOutstanding = list(input.evidenceOutstanding).map((row) => ({
    packagingId: row.packagingId, supplierId: row.supplierId, supplierName: row.supplierName ?? null, evidenceType: row.evidenceType,
    evidenceLabel: evidenceLabel(String(row.evidenceType), locale), ruleId: row.ruleId, ruleVersion: row.ruleVersion, state: row.state,
  })).sort(byKey('packagingId', 'evidenceType', 'ruleId'));
  const rulesInForce = list(input.rulesInForce).map((row) => ({ ruleId: row.ruleId, version: row.version, sourceReference: row.sourceReference ?? null, effectiveFrom: row.effectiveFrom ?? null, effectiveTo: row.effectiveTo ?? null })).sort(byKey('ruleId', 'version'));
  const upcomingRules = list(input.upcomingRules).map((row) => ({ ruleId: row.ruleId, version: row.version, sourceReference: row.sourceReference ?? null, effectiveFrom: row.effectiveFrom })).sort(byKey('effectiveFrom', 'ruleId', 'version'));

  // Records of the registers: statements of the operator, kept apart from results and never counted as one.
  const operatorRecords = list(input.operatorRecords);

  // The register to complete: one line per packaging, rule and thing that is missing, with the readable name and where it is recorded.
  const toComplete = [];
  const target = (ruleId) => { const found = registerFor(ruleId, locale) ?? {}; return { registers: list(found.registers).map((entry) => ({ id: String(entry.id), name: String(entry.name ?? entry.id) })), evidence: found.evidence === true, data: found.data === true }; };
  for (const row of results) {
    if (row.standing !== 'in_force' || !['FAIL', 'UNKNOWN'].includes(row.outcome)) continue;
    const where = target(row.ruleId);
    for (const item of row.missingInputs) toComplete.push({ kind: 'input', packagingId: row.packagingId, ruleId: row.ruleId, ruleVersion: row.ruleVersion, code: item.name, label: item.label, note: item.note ?? null, ...where });
    for (const item of row.missingEvidence) toComplete.push({ kind: 'evidence', packagingId: row.packagingId, ruleId: row.ruleId, ruleVersion: row.ruleVersion, code: item.type, label: item.label, note: null, ...where, evidence: true });
  }
  for (const row of missingAssessments) toComplete.push({ kind: 'assessment', packagingId: row.packagingId, ruleId: row.ruleId, ruleVersion: row.ruleVersion, code: row.ruleId, label: row.ruleId, note: null, registers: [], evidence: false, data: false });
  for (const row of stale) toComplete.push({ kind: 'reassess', packagingId: row.packagingId, ruleId: null, ruleVersion: null, code: 'stale_assessment', label: row.packagingId, note: null, registers: [], evidence: false, data: false });
  toComplete.sort((a, b) => byKey('packagingId', 'ruleId', 'kind', 'code')(a, b));

  const inForceResults = results.filter((row) => row.standing === 'in_force');
  const outcomes = {};
  for (const row of inForceResults) outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + 1;
  const openGaps = gaps.filter((row) => row.standing === 'in_force' && row.status !== 'closed');
  const summary = {
    packagingInReport: packaging.length,
    results: results.length,
    resultsInForce: inForceResults.length,
    outcomes: Object.fromEntries(Object.entries(outcomes).sort(([a], [b]) => (a < b ? -1 : 1))),
    fail: outcomes.FAIL ?? 0,
    unknown: outcomes.UNKNOWN ?? 0,
    openGaps: openGaps.length,
    openGapsWithoutOwner: openGaps.filter((row) => !row.ownerId).length,
    missingAssessments: missingAssessments.length,
    staleAssessments: stale.length,
    historicalResults: results.length - inForceResults.length,
    toComplete: toComplete.length,
    evidenceOutstanding: evidenceOutstanding.length,
    operatorRecords: operatorRecords.length,
  };
  const freeze = input.freeze ?? {};
  return {
    documentKind: WORKING_REPORT_KIND,
    frozen: false,
    reviewSnapshotId: null,
    complete: false,
    schema: WORKING_REPORT_SCHEMA,
    notice: { ...NOTICE },
    review: DE_REVIEW_MARKER,
    reportId, generatedAt, generatorVersion: input.generatorVersion ?? 'unknown', locale,
    organization: { name: input.organization?.name ?? null, disclaimer: input.organization?.disclaimer ?? null },
    scope: {
      packagingTotal: Number.isInteger(input.packagingTotal) ? input.packagingTotal : packaging.length,
      packagingIds: input.filters?.packagingIds ?? null,
      ruleIds: input.filters?.ruleIds ?? null,
      packagingIdsNotFound: list(input.filters?.packagingIdsNotFound),
    },
    summary,
    freezeReadiness: {
      ready: freeze.code === null || freeze.code === undefined,
      refusalCode: freeze.code ?? null,
      packagingCount: freeze.packagingCount ?? 0, rulesInForce: freeze.rulesInForce ?? rulesInForce.length, expectedAssessments: freeze.expectedAssessments ?? 0,
      missingAssessments: freeze.missingCount ?? 0, blockingOutcomes: freeze.blockingCount ?? 0, openGaps: freeze.openGapCount ?? 0, staleAssessments: freeze.staleCount ?? 0,
      noRulesInForce: freeze.noRulesInForce === true,
    },
    packaging, results, missingAssessments, staleAssessments: stale, gaps, toComplete, evidenceOutstanding, rulesInForce, upcomingRules, operatorRecords,
    truncated: input.truncated === true,
  };
}

export function renderWorkingReportJson(report) {
  assertWorkingReport(report);
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function assertWorkingReport(report) {
  if (report?.documentKind !== WORKING_REPORT_KIND || report.frozen !== false || report.reviewSnapshotId !== null) throw new TypeError('Not a working report.');
}

const CSV_COLUMNS = Object.freeze([
  'row_type', 'packaging_id', 'packaging_name', 'rule_id', 'rule_version', 'rule_standing', 'outcome', 'status', 'owner_id',
  'item_kind', 'item_code', 'item_label', 'registers', 'supplier_id', 'supplier_name', 'effective_from', 'message', 'count',
]);

// `cell` is the CSV cell function of the product (`csvCell` of the packaging-master package): it puts an apostrophe before a value a
// spreadsheet would read as a formula. It is passed in so that this package keeps one CSV rule and does not hold a second one.
export function renderWorkingReportCsv(report, { cell } = {}) {
  assertWorkingReport(report);
  if (typeof cell !== 'function') throw new TypeError('renderWorkingReportCsv needs the CSV cell function of the product.');
  const lines = [];
  const width = CSV_COLUMNS.length;
  const put = (values, { numericAt = -1 } = {}) => {
    const row = Array.from({ length: width }, (_, index) => cell(values[index], { numeric: index === numericAt }));
    lines.push(row.join(','));
  };
  const column = (name) => CSV_COLUMNS.indexOf(name);
  const record = (type, fields) => { const row = new Array(width).fill(''); row[0] = type; for (const [name, value] of Object.entries(fields)) row[column(name)] = value ?? ''; put(row, { numericAt: column('count') }); };
  // The notice comes first, in three languages, as rows of the same width as the data.
  const header = (name, value) => { const row = new Array(width).fill(''); row[0] = name; row[column('message')] = value; put(row); };
  header('document_kind', WORKING_REPORT_KIND);
  header('frozen', 'false');
  header('complete', 'false');
  header('notice_en', NOTICE.en);
  header('notice_pl', NOTICE.pl);
  header('notice_de', NOTICE.de);
  header('review', DE_REVIEW_MARKER);
  header('report_id', report.reportId);
  header('generated_at', report.generatedAt);
  header('schema', report.schema);
  put(CSV_COLUMNS);
  const summary = report.summary;
  for (const [code, count] of Object.entries({
    packaging_in_report: summary.packagingInReport, results: summary.results, results_in_force: summary.resultsInForce, fail: summary.fail, unknown: summary.unknown,
    open_gaps: summary.openGaps, open_gaps_without_owner: summary.openGapsWithoutOwner, missing_assessments: summary.missingAssessments, stale_assessments: summary.staleAssessments,
    historical_results: summary.historicalResults, to_complete: summary.toComplete, evidence_outstanding: summary.evidenceOutstanding,
    operator_records: summary.operatorRecords,
  })) record('summary', { item_code: code, count });
  record('freeze', { item_code: report.freezeReadiness.ready ? 'ready' : 'refused', status: report.freezeReadiness.refusalCode, count: report.freezeReadiness.expectedAssessments });
  for (const row of report.results) record('result', { packaging_id: row.packagingId, packaging_name: row.packagingName, rule_id: row.ruleId, rule_version: row.ruleVersion, rule_standing: row.standing, outcome: row.outcome, message: row.explanation.join(' | ') });
  for (const row of report.missingAssessments) record('missing_assessment', { packaging_id: row.packagingId, rule_id: row.ruleId, rule_version: row.ruleVersion });
  for (const row of report.gaps) record('gap', { item_code: row.id, packaging_id: row.packagingId, rule_id: row.ruleId, rule_version: row.ruleVersion, rule_standing: row.standing, status: row.status, owner_id: row.ownerId });
  for (const row of report.toComplete) record('to_complete', { packaging_id: row.packagingId, rule_id: row.ruleId, rule_version: row.ruleVersion, item_kind: row.kind, item_code: row.code, item_label: row.label, registers: row.registers.map((entry) => entry.id).join(' '), message: row.note });
  for (const row of report.evidenceOutstanding) record('evidence_outstanding', { packaging_id: row.packagingId, rule_id: row.ruleId, rule_version: row.ruleVersion, item_code: row.evidenceType, item_label: row.evidenceLabel, status: row.state, supplier_id: row.supplierId, supplier_name: row.supplierName });
  for (const row of report.rulesInForce) record('rule_in_force', { rule_id: row.ruleId, rule_version: row.version, effective_from: row.effectiveFrom, message: row.sourceReference });
  for (const row of list(report.operatorRecords)) record('operator_record', { packaging_id: row.record.packagingId, item_kind: row.register, item_code: row.record.id, item_label: row.title, message: recordFacts(row.record) });
  for (const row of report.upcomingRules) record('upcoming_rule', { rule_id: row.ruleId, rule_version: row.version, effective_from: row.effectiveFrom, message: row.sourceReference });
  return `${lines.join('\r\n')}\r\n`;
}

// ---- PDF ---------------------------------------------------------------------------------------------------------------

// The line of the bar at the top and the bottom of every page. English, as the specification words it.
export function workingReportBarText(report) {
  return `WORKING REPORT \u2014 INCOMPLETE \u2014 NOT A REVIEW DOSSIER \u2014 open gaps: ${report.summary.openGaps}, unknown: ${report.summary.unknown} \u2014 generated ${report.generatedAt}`;
}

// The text lines of the body, by section, so that the wording can be tested without reading a PDF.
export function workingReportLines(report, { omitted = {} } = {}) {
  assertWorkingReport(report);
  const t = textFor(report.locale);
  const out = [];
  const add = (style, text) => out.push({ style, text });
  const left = (name) => { const o = omitted[name]; if (o) add('note', fill(t.omitted, { shown: o.shown, total: o.total, left: o.total - o.shown })); };
  const s = report.summary;
  const scope = report.scope;
  add('title', t.title);
  add('sub', t.subtitle);
  add('note', t.differs);
  add('text', `${t.generated}: ${report.generatedAt}`);
  add('text', `${t.organization}: ${report.organization.name ?? '-'}`);
  add('text', `${t.reportId}: ${report.reportId}`);
  add('text', `${t.scope}: ${fill(t.packagingOf, { n: s.packagingInReport, total: scope.packagingTotal })}; ${scope.ruleIds ? fill(t.rulesFilter, { list: scope.ruleIds.join(', ') }) : t.allRules}${scope.packagingIds ? `; ${fill(t.packagingFilter, { list: scope.packagingIds.join(', ') })}` : ''}`);
  if (scope.packagingIdsNotFound.length) add('text', fill(t.notFound, { list: scope.packagingIdsNotFound.join(', ') }));
  add('h', t.freezeTitle);
  const f = report.freezeReadiness;
  if (f.ready) add('text', t.freezeReady);
  else {
    add('text', fill(t.freezeCode, { code: f.refusalCode }));
    add('text', fill(t.freezeCounts, { packaging: f.packagingCount, rules: f.rulesInForce, expected: f.expectedAssessments, missing: f.missingAssessments, blocking: f.blockingOutcomes, gaps: f.openGaps, stale: f.staleAssessments }));
    if (f.noRulesInForce) add('text', t.noRules);
  }
  add('h', t.summaryTitle);
  const outcomes = Object.entries(s.outcomes).map(([key, value]) => `${t.outcomeLabel[key] ?? key}=${value}`).join(', ') || t.summaryNone;
  add('text', fill(t.summaryOutcomes, { list: outcomes }));
  add('text', fill(t.summaryGaps, { n: s.openGaps, u: s.openGapsWithoutOwner }));
  add('text', fill(t.summaryMissing, { n: s.missingAssessments, s: s.staleAssessments }));
  if (s.historicalResults) add('text', fill(t.summaryHistorical, { n: s.historicalResults }));

  add('h', t.gapsTitle);
  left('gaps');
  const gapRows = report.gaps.filter((row) => row.status !== 'closed');
  if (!gapRows.length) add('text', t.none);
  for (const row of gapRows) add('text', `${row.id} | ${row.packagingId} | ${row.ruleId} ${row.ruleVersion}${row.standing === 'historical' ? ` [${t.standingHistorical}]` : ''} | ${t.status}: ${row.status} | ${t.owner}: ${row.ownerId ?? t.unassigned}`);

  add('h', t.toCompleteTitle);
  left('toComplete');
  if (!report.toComplete.length) add('text', t.none);
  for (const row of report.toComplete) {
    const kind = { input: t.kindInput, evidence: t.kindEvidence, assessment: t.kindAssessment, reassess: t.kindReassess }[row.kind] ?? row.kind;
    const where = [...row.registers.map((entry) => entry.name), ...(row.data ? [t.dataImport] : []), ...(row.evidence && row.kind === 'input' ? [t.evidenceStep] : [])];
    add('text', `${row.packagingId} | ${row.ruleId ?? '-'} ${row.ruleVersion ?? ''} | ${kind}: ${row.label}${row.code !== row.label ? ` (${row.code})` : ''}${where.length ? ` | ${t.registers}: ${where.join('; ')}` : ''}`);
    if (row.note) add('small', row.note);
  }

  add('h', t.missingAssessmentsTitle);
  left('missingAssessments');
  if (!report.missingAssessments.length) add('text', t.none);
  for (const row of report.missingAssessments) add('text', `${row.packagingId} | ${row.ruleId} ${row.ruleVersion}`);

  add('h', t.evidenceTitle);
  left('evidenceOutstanding');
  if (!report.evidenceOutstanding.length) add('text', t.none);
  for (const row of report.evidenceOutstanding) add('text', `${row.packagingId} | ${row.supplierName ?? row.supplierId} | ${row.evidenceLabel} | ${row.ruleId} ${row.ruleVersion} | ${row.state === 'not_provided' ? t.evidenceNotProvided : t.evidenceRejected}`);

  add('h', t.resultsTitle);
  left('results');
  if (!report.results.length) add('text', t.noResults);
  let current = null;
  for (const row of report.results) {
    if (row.packagingId !== current) { current = row.packagingId; add('sub', `${row.packagingName ?? ''} (${row.packagingId})`.trim()); }
    add('text', `${row.ruleId} ${row.ruleVersion}${row.standing === 'historical' ? ` [${t.standingHistorical}]` : ''}: ${t.outcomeLabel[row.outcome] ?? row.outcome}`);
    for (const reason of row.explanation) add('small', reason);
    for (const item of row.missingInputs) add('small', `${t.missingReason}: ${item.label}${item.label !== item.name ? ` (${item.name})` : ''}`);
    for (const item of row.missingEvidence) add('small', `${t.missingReason}: ${item.label}`);
  }

  if (list(report.operatorRecords).length) {
    add('h', t.recordsTitle);
    add('note', t.recordsNote);
    left('operatorRecords');
    for (const { title, record, withheldFields } of report.operatorRecords) add('small', `${title} | ${recordFacts(record)} | ${record.recordedAt}${withheldFields?.length ? ` | ${t.recordsWithheld}: ${withheldFields.join(', ')}` : ''}`);
  }

  add('h', t.rulesTitle);
  if (!report.rulesInForce.length) add('text', t.none);
  for (const row of report.rulesInForce) add('text', `${row.ruleId} ${row.version}${row.effectiveFrom ? ` | ${t.startsOn} ${row.effectiveFrom}` : ''}`);
  add('h', t.upcomingTitle);
  if (!report.upcomingRules.length) add('text', t.none);
  for (const row of report.upcomingRules) add('text', `${row.ruleId} ${row.version} | ${t.startsOn} ${row.effectiveFrom}`);
  return out;
}

const BAR_FILL = '#7A3E00';
const PAGE_MARGIN = 56;
const TOP_AREA = 92;
const BOTTOM_AREA = 56;

// Renders the PDF and returns the bytes with what was drawn, so that a test can count the bars against the pages.
// `limited` is given by a caller that has already cut the lists (`limitForPdf`) before handing the report to another thread, so that only
// the rows that are drawn are copied; the report is then drawn as it is.
export async function renderWorkingReportPdfWithMeta(report, { limited = null } = {}) {
  assertWorkingReport(report);
  const t = textFor(report.locale);
  // Each list is cut to its limit and the PDF says, beside the list, how many rows it leaves out and where the whole is.
  const { printable, omitted } = limited ?? limitForPdf(report);
  const lines = workingReportLines(printable, { omitted });
  const timestamp = new Date(report.generatedAt);
  const pdf = new PDFDocument({
    size: 'A4', margins: { top: TOP_AREA, bottom: BOTTOM_AREA, left: PAGE_MARGIN, right: PAGE_MARGIN }, bufferPages: true, pdfVersion: '1.4', compress: false,
    info: { Title: `${t.title} - INCOMPLETE`, Subject: 'WORKING REPORT - INCOMPLETE - NOT A REVIEW DOSSIER', Keywords: `working_report ${DE_REVIEW_MARKER}`, Author: 'OpenPPWR Community', Creator: 'OpenPPWR', Producer: 'OpenPPWR', CreationDate: timestamp, ModDate: timestamp },
  });
  const chunks = [];
  pdf.on('data', (chunk) => chunks.push(chunk));
  const finished = new Promise((resolvePdf, rejectPdf) => { pdf.on('end', () => resolvePdf(Buffer.concat(chunks))); pdf.on('error', rejectPdf); });
  const width = pdf.page.width - 2 * PAGE_MARGIN;
  let watermarks = 0;
  // The watermark is drawn when the page is created, so that it lies under the text.
  const watermark = () => {
    pdf.save();
    pdf.fillColor('#7A3E00').fillOpacity(0.09).font(boldFont).fontSize(96);
    pdf.rotate(-45, { origin: [pdf.page.width / 2, pdf.page.height / 2] });
    pdf.text(t.watermark, 0, pdf.page.height / 2 - 48, { width: pdf.page.width, align: 'center', lineBreak: false });
    pdf.restore();
    watermarks += 1;
    pdf.x = PAGE_MARGIN; pdf.y = TOP_AREA;
  };
  pdf.on('pageAdded', watermark);
  watermark();

  pdf.fillColor('#000000').fillOpacity(1);
  for (const line of lines) {
    pdf.fillColor('#000000');
    if (line.style === 'title') pdf.font(boldFont).fontSize(18).text(line.text, PAGE_MARGIN, undefined, { width });
    else if (line.style === 'sub') { pdf.moveDown(0.3); pdf.font(boldFont).fontSize(10.5).text(line.text, PAGE_MARGIN, undefined, { width }); }
    else if (line.style === 'h') { pdf.moveDown(0.8); pdf.font(boldFont).fontSize(12.5).text(line.text, PAGE_MARGIN, undefined, { width }); pdf.moveDown(0.2); }
    else if (line.style === 'note') { pdf.font(regularFont).fontSize(9).fillColor('#333333').text(line.text, PAGE_MARGIN, undefined, { width, lineGap: 2 }); pdf.moveDown(0.4); }
    else if (line.style === 'small') pdf.font(regularFont).fontSize(8.5).fillColor('#333333').text(line.text, PAGE_MARGIN + 14, undefined, { width: width - 14, lineGap: 1 });
    else pdf.font(regularFont).fontSize(9.5).text(line.text, PAGE_MARGIN, undefined, { width, lineGap: 2 });
  }

  // The bars go on every page once the page count is known. They lie in the margins, so the margin that would turn a write there
  // into a new page is lifted while the bar is drawn.
  const range = pdf.bufferedPageRange();
  const bar = workingReportBarText(report);
  let topBars = 0; let bottomBars = 0;
  for (let index = 0; index < range.count; index += 1) {
    pdf.switchToPage(range.start + index);
    const page = pdf.page;
    const saved = { ...page.margins };
    page.margins = { top: 0, bottom: 0, left: 0, right: 0 };
    pdf.save();
    pdf.rect(PAGE_MARGIN, 12, width, 74).fill(BAR_FILL);
    pdf.fillColor('#FFFFFF').font(boldFont).fontSize(7.2).text(bar, PAGE_MARGIN + 6, 16, { width: width - 12 });
    pdf.font(regularFont).fontSize(6.8);
    pdf.text(NOTICE.en, PAGE_MARGIN + 6, 38, { width: width - 12 });
    pdf.text(NOTICE.pl, PAGE_MARGIN + 6, 49, { width: width - 12 });
    pdf.text(`${NOTICE.de} ${DE_REVIEW_MARKER}`, PAGE_MARGIN + 6, 60, { width: width - 12 });
    topBars += 1;
    const bottom = page.height - 54;
    pdf.rect(PAGE_MARGIN, bottom, width, 44).fill(BAR_FILL);
    pdf.fillColor('#FFFFFF').font(boldFont).fontSize(7.2).text(bar, PAGE_MARGIN + 6, bottom + 4, { width: width - 12 });
    pdf.font(regularFont).fontSize(6.8).text(`${t.footer} | ${DE_REVIEW_MARKER} | ${t.page} ${index + 1}/${range.count}`, PAGE_MARGIN + 6, bottom + 28, { width: width - 12 });
    bottomBars += 1;
    pdf.restore();
    page.margins = saved;
  }
  pdf.end();
  const bytes = await finished;
  return { pdf: bytes, pageCount: range.count, topBars, bottomBars, watermarks, omitted };
}

export async function renderWorkingReportPdf(report) {
  return (await renderWorkingReportPdfWithMeta(report)).pdf;
}
