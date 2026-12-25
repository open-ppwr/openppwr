// SPDX-License-Identifier: Apache-2.0
//
// Technical documentation under Annex VII to Regulation (EU) 2025/40 (Module A, internal production control),
// assembled from the data the manufacturer entered (migration 049).
//
// What this module is, and is not
//
//   * It ASSEMBLES a document from rows. It does not assess conformity, does not infer a missing item and does
//     not fill one with a default. An item of Annex VII that was not entered leaves the document as an explicitly
//     named gap, with the point of the annex it belongs to and the status INCOMPLETE. A conformity document with
//     defaults in it looks finished, which is worse than having none.
//   * The wording of the items is the wording of the official text (Publications Office, CELEX 32025R0040), in
//     English, Polish and German. German regulatory text carries the same marker the German dossier carries
//     (`REQUIRES HUMAN DE REGULATORY REVIEW`, packages/dossier/src/index.mjs).
//   * It is not a declaration of conformity with the Regulation, it does not replace one and it is not legal advice.
//
// Shapes. `data` (the input of buildTechnicalDocumentation) is what loadTechnicalDocumentation returns: database
// rows in snake_case, as migration 049 names the columns. buildTechnicalDocumentation is pure: same data, locale and
// generatedAt give byte-identical output.

import { createHash } from 'node:crypto';

import { documentationSectionItems, judgeDocumentationSections, loadDocumentationSectionRows } from './technical-documentation-sections.mjs';
import { documentationRecordItems, loadDocumentationRecordRows } from './technical-documentation-records.mjs';

export const TECHNICAL_DOCUMENTATION_SCHEMA = 'openppwr.technical-documentation.v1';
export const SUPPORTED_DOCUMENT_LOCALES = Object.freeze(['en', 'pl', 'de']);

// The same string the German dossier carries in its header (packages/dossier/src/index.mjs, `dossierCatalogs.de.review`).
// It is repeated here, not imported: that file is frozen (a change of its bytes invalidates existing dossier evidence)
// and does not export its catalog. A test compares this constant with the source of that file.
export const DE_REGULATORY_REVIEW_MARKER = 'REQUIRES HUMAN DE REGULATORY REVIEW';

export const DOCUMENT_STATUS = Object.freeze({
  INCOMPLETE: 'INCOMPLETE',
  COMPLETE: 'COMPLETE',
});

export class DocumentValidationError extends Error {
  constructor(message, { code = 'DOCUMENT_INPUT_INVALID', details = [] } = {}) {
    super(message);
    this.name = 'DocumentValidationError';
    this.code = code;
    this.details = details;
  }
}

export function resolveDocumentLocale(locale) {
  if (!SUPPORTED_DOCUMENT_LOCALES.includes(locale)) {
    // No silent fall-back to English: a compliance document in a language nobody asked for is a defect, not a default.
    throw new DocumentValidationError(`Unsupported locale ${JSON.stringify(locale)}; expected one of ${SUPPORTED_DOCUMENT_LOCALES.join(', ')}.`, { code: 'DOCUMENT_LOCALE_UNSUPPORTED' });
  }
  return locale;
}

export function isPresent(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  return true;
}

export function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex');
}

// ---------------------------------------------------------------------------------------------------
// Texts. Item labels are the wording of the official text; everything else is the product's own wording and
// claims nothing about conformity.
export const SHARED_TEXT = Object.freeze({
  en: {
    missing: 'MISSING - not entered',
    provided: 'provided',
    gaps: 'Missing items',
    noGaps: 'No missing items in the data entered.',
    status: 'Status',
    statusIncomplete: 'INCOMPLETE - items of the annex are missing; this is a draft, not a finished document',
    statusComplete: 'All items of the annex are present in the data entered. The product has not assessed whether their content is correct or sufficient.',
    generated: 'Generated',
    packaging: 'Packaging',
    version: 'Version',
    regulation: 'Regulation (EU) 2025/40',
    manufacturer: 'Manufacturer',
    authorisedRepresentative: 'Authorised representative',
    notApplicableStated: 'not applicable (stated by the manufacturer)',
    entries: 'entries',
    none: '(none entered)',
  },
  pl: {
    missing: 'BRAK - nie wprowadzono',
    provided: 'wprowadzono',
    gaps: 'Brakujące pozycje',
    noGaps: 'Brak brakujących pozycji w wprowadzonych danych.',
    status: 'Status',
    statusIncomplete: 'NIEKOMPLETNY - brakuje pozycji załącznika; to jest szkic, nie gotowy dokument',
    statusComplete: 'Wszystkie pozycje załącznika występują w wprowadzonych danych. Produkt nie ocenił, czy ich treść jest poprawna ani wystarczająca.',
    generated: 'Wygenerowano',
    packaging: 'Opakowanie',
    version: 'Wersja',
    regulation: 'Rozporządzenie (UE) 2025/40',
    manufacturer: 'Wytwórca',
    authorisedRepresentative: 'Upoważniony przedstawiciel',
    notApplicableStated: 'nie dotyczy (oświadczenie wytwórcy)',
    entries: 'wpisy',
    none: '(nie wprowadzono żadnych)',
  },
  de: {
    missing: 'FEHLT - nicht erfasst',
    provided: 'erfasst',
    gaps: 'Fehlende Angaben',
    noGaps: 'Keine fehlenden Angaben in den erfassten Daten.',
    status: 'Status',
    statusIncomplete: 'UNVOLLSTÄNDIG - Angaben des Anhangs fehlen; dies ist ein Entwurf, kein fertiges Dokument',
    statusComplete: 'Alle Angaben des Anhangs liegen in den erfassten Daten vor. Das Produkt hat nicht geprüft, ob ihr Inhalt richtig oder ausreichend ist.',
    generated: 'Erstellt',
    packaging: 'Verpackung',
    version: 'Version',
    regulation: 'Verordnung (EU) 2025/40',
    manufacturer: 'Erzeuger',
    authorisedRepresentative: 'Bevollmächtigter',
    notApplicableStated: 'nicht zutreffend (Erklärung des Erzeugers)',
    entries: 'Einträge',
    none: '(keine erfasst)',
  },
});

const TECHNICAL_DOCUMENTATION_TEXT = Object.freeze({
  en: {
    title: 'Technical documentation (Annex VII to Regulation (EU) 2025/40, Module A)',
    disclaimer: 'Assembled by OpenPPWR Community from data entered by the user. This document is not a declaration of conformity with Regulation (EU) 2025/40, does not replace one, does not assess conformity and is not legal advice. The manufacturer is responsible for its content.',
    sectionTwo: 'Point 2 Technical documentation',
    pointThree: 'Point 3 Manufacturing',
    pointFour: 'Point 4 Retention (Article 15(3))',
    pointFive: 'Point 5 Authorised representative',
    retentionRule: 'Retention: 5 years after single-use packaging has been placed on the market, 10 years after reusable packaging has been placed on the market.',
    retentionUntil: 'Retention until',
    retentionNotComputed: 'End of the retention period not computed: reusability and the date of placing on the market are both required.',
    reusability: { single_use: 'single-use packaging (5 years)', reusable: 'reusable packaging (10 years)' },
    placedOnMarket: 'Placed on the market on',
    mandate: 'Mandate',
    mandateMismatch: 'The mandate does not name this authorised representative as representative of this manufacturer',
    kinds: { conceptual_design: 'conceptual design', manufacturing_drawing: 'manufacturing drawing', scheme: 'scheme' },
    scope: { full: 'applied in full', partial: 'applied in part' },
    partsApplied: 'parts applied',
    items: {
      requirements: 'The technical documentation shall specify the applicable requirements',
      risks: 'an adequate analysis and assessment of the risks of non-conformity',
      generalDescription: 'a general description of the packaging',
      intendedUse: 'its intended use',
      conceptualDesign: 'conceptual design',
      drawings: 'manufacturing drawings',
      materials: 'materials of components',
      explanations: 'descriptions and explanations necessary for the understanding of the drawings provided under point (b) and the schemes and operation of the packaging',
      harmonised: 'the harmonised standards, referred to in Article 36, applied in full or in part',
      common: 'the common specifications, referred to in Article 37, applied in full or in part',
      other: 'other relevant technical specifications used for measurement or calculation purposes',
      list: 'a list of the harmonised standards, the common specifications and other relevant technical specifications',
      notApplied: 'in the event of harmonised standards or common specifications not being applied, a description of the solutions adopted to meet the requirements referred to in point 1',
      assessments: 'a qualitative description of how the assessments provided for in Articles 6, 10 and 11 have been carried out',
      testReports: 'test reports',
      manufacturing: 'The manufacturer shall take all measures necessary so that the manufacturing process and the monitoring thereof ensure compliance of the manufactured packaging with the technical documentation referred to in point 2 and with the requirements referred to in point 1',
      reusabilityPeriod: 'for 5 years after single-use packaging has been placed on the market, and 10 years after reusable packaging has been placed on the market',
      placedOnMarketDate: 'the date of placing on the market, from which the retention period runs',
      manufacturerParty: 'The manufacturer shall establish the technical documentation',
      representative: 'The manufacturer\'s obligations set out in point 4 as regards keeping the technical documentation may be fulfilled by its authorised representative, provided that those obligations are specified in the mandate',
    },
  },
  pl: {
    title: 'Dokumentacja techniczna (załącznik VII do rozporządzenia (UE) 2025/40, moduł A)',
    disclaimer: 'Złożone przez OpenPPWR Community z danych wprowadzonych przez użytkownika. Ten dokument nie jest deklaracją zgodności z rozporządzeniem (UE) 2025/40, jej nie zastępuje, nie ocenia zgodności i nie jest poradą prawną. Za jego treść odpowiada wytwórca.',
    sectionTwo: 'Pkt 2 Dokumentacja techniczna',
    pointThree: 'Pkt 3 Wytwarzanie',
    pointFour: 'Pkt 4 Przechowywanie (art. 15 ust. 3)',
    pointFive: 'Pkt 5 Upoważniony przedstawiciel',
    retentionRule: 'Przechowywanie: pięć lat po wprowadzeniu do obrotu opakowania jednorazowego użytku i dziesięć lat po wprowadzeniu do obrotu opakowania wielokrotnego użytku.',
    retentionUntil: 'Przechowywać do',
    retentionNotComputed: 'Koniec okresu przechowywania nie został obliczony: potrzebne są obie dane, rodzaj opakowania (jednorazowe/wielokrotnego użytku) i data wprowadzenia do obrotu.',
    reusability: { single_use: 'opakowanie jednorazowego użytku (5 lat)', reusable: 'opakowanie wielokrotnego użytku (10 lat)' },
    placedOnMarket: 'Wprowadzono do obrotu dnia',
    mandate: 'Upoważnienie',
    mandateMismatch: 'Upoważnienie nie wskazuje tego upoważnionego przedstawiciela jako przedstawiciela tego wytwórcy',
    kinds: { conceptual_design: 'projekt koncepcyjny', manufacturing_drawing: 'rysunek techniczny', scheme: 'schemat' },
    scope: { full: 'zastosowano w pełnym zakresie', partial: 'zastosowano w częściowym zakresie' },
    partsApplied: 'zastosowane części',
    items: {
      requirements: 'Dokumentacja techniczna określa mające zastosowanie wymogi',
      risks: 'odpowiednią analizę i ocenę ryzyka niezgodności',
      generalDescription: 'ogólny opis opakowania',
      intendedUse: 'przeznaczenie opakowania',
      conceptualDesign: 'projekt koncepcyjny',
      drawings: 'rysunki techniczne',
      materials: 'materiały, z jakich wykonane są części składowe',
      explanations: 'opisy i wyjaśnienia niezbędne do zrozumienia rysunków, o których mowa w lit. b), oraz schematów i działania opakowania',
      harmonised: 'normy zharmonizowane, o których mowa w art. 36, stosowane w pełnym lub częściowym zakresie',
      common: 'wspólne specyfikacje, o których mowa w art. 37, stosowane w pełnym lub częściowym zakresie',
      other: 'inne specyfikacje techniczne wykorzystywane do celów pomiarowych lub obliczeniowych',
      list: 'wykaz norm zharmonizowanych, wspólnych specyfikacji i innych specyfikacji technicznych',
      notApplied: 'jeżeli nie zastosowano norm zharmonizowanych ani wspólnych specyfikacji - opis rozwiązań przyjętych w celu spełnienia wymogów, o których mowa w pkt 1',
      assessments: 'jakościowy opis sposobu, w jaki przeprowadzono oceny, o których mowa w art. 6, 10 i 11',
      testReports: 'sprawozdania z badań',
      manufacturing: 'Wytwórca wprowadza wszelkie niezbędne środki, tak aby proces wytwarzania i jego monitorowanie zapewniały zgodność wytwarzanego opakowania z dokumentacją techniczną, o której mowa w pkt 2, oraz z wymogami, o których mowa w pkt 1',
      reusabilityPeriod: 'przez okres pięciu lat po wprowadzeniu do obrotu opakowania jednorazowego użytku i dziesięciu lat po wprowadzeniu do obrotu opakowania wielokrotnego użytku',
      placedOnMarketDate: 'data wprowadzenia do obrotu, od której biegnie okres przechowywania',
      manufacturerParty: 'Wytwórca sporządza dokumentację techniczną',
      representative: 'Obowiązki wytwórcy określone w pkt 4, w odniesieniu do prowadzenia dokumentacji technicznej, mogą być wypełniane przez upoważnionego przedstawiciela, pod warunkiem że obowiązki te są wyszczególnione w upoważnieniu',
    },
  },
  de: {
    title: 'Technische Dokumentation (Anhang VII Nummer 2 der Verordnung (EU) 2025/40, Modul A)',
    disclaimer: 'Von OpenPPWR Community aus den vom Nutzer erfassten Daten zusammengestellt. Dieses Dokument ist keine Konformitätserklärung nach der Verordnung (EU) 2025/40, ersetzt keine, bewertet die Konformität nicht und ist keine Rechtsberatung. Für den Inhalt ist der Erzeuger verantwortlich.',
    sectionTwo: 'Nummer 2 Technische Dokumentation',
    pointThree: 'Nummer 3 Herstellung',
    pointFour: 'Nummer 4 Konformitätserklärung und Aufbewahrung (auch Artikel 15 Absatz 3)',
    pointFive: 'Nummer 5 Bevollmächtigter',
    retentionRule: 'Aufbewahrung: fünf Jahre nach dem Inverkehrbringen von Einwegverpackungen und zehn Jahre nach dem Inverkehrbringen von wiederverwendbaren Verpackungen.',
    retentionUntil: 'Aufbewahren bis',
    retentionNotComputed: 'Das Ende der Aufbewahrungsfrist wurde nicht berechnet: Es werden beide Angaben benötigt, Einweg/wiederverwendbar und Datum des Inverkehrbringens.',
    reusability: { single_use: 'Einwegverpackung (5 Jahre)', reusable: 'wiederverwendbare Verpackung (10 Jahre)' },
    placedOnMarket: 'In Verkehr gebracht am',
    mandate: 'Auftrag',
    mandateMismatch: 'Der Auftrag nennt diesen Bevollmächtigten nicht als Bevollmächtigten dieses Erzeugers',
    kinds: { conceptual_design: 'Entwurf', manufacturing_drawing: 'Fertigungszeichnung', scheme: 'Plan' },
    scope: { full: 'vollständig angewendet', partial: 'teilweise angewendet' },
    partsApplied: 'angewendete Teile',
    items: {
      requirements: 'In der technischen Dokumentation sind die geltenden Anforderungen aufzuführen',
      risks: 'eine angemessene Analyse und Bewertung der Risiken der Nichtkonformität',
      generalDescription: 'eine allgemeine Beschreibung der Verpackung',
      intendedUse: 'ihr vorgesehener Verwendungszweck',
      conceptualDesign: 'Entwürfe',
      drawings: 'Fertigungszeichnungen',
      materials: 'Materialien von Bauteilen',
      explanations: 'Beschreibungen und Erläuterungen, die zum Verständnis der Zeichnungen nach Buchstabe b und der Pläne sowie der Funktionsweise der Verpackung erforderlich sind',
      harmonised: 'die harmonisierten Normen gemäß Artikel 36, die ganz oder teilweise Anwendung finden',
      common: 'die gemeinsamen Spezifikationen gemäß Artikel 37, die vollständig oder teilweise angewendet wurden',
      other: 'sonstige einschlägige technische Spezifikationen, die für Mess- oder Berechnungszwecke verwendet werden',
      list: 'eine Liste der harmonisierten Normen, der gemeinsamen Spezifikationen und sonstiger einschlägiger technischer Spezifikationen',
      notApplied: 'falls harmonisierte Normen oder gemeinsame Spezifikationen nicht angewendet werden - eine Beschreibung der Lösungen, die zur Erfüllung der in Nummer 1 genannten Anforderungen gewählt wurden',
      assessments: 'eine qualitative Beschreibung der Art und Weise, wie die in den Artikeln 6, 10 und 11 vorgesehenen Bewertungen durchgeführt wurden',
      testReports: 'Prüfberichte',
      manufacturing: 'Der Erzeuger trifft alle erforderlichen Maßnahmen, damit der Herstellungsprozess und seine Überwachung die Konformität der Verpackung mit der in Nummer 2 genannten technischen Dokumentation und mit den Anforderungen gemäß Nummer 1 gewährleisten',
      reusabilityPeriod: 'fünf Jahre nach dem Inverkehrbringen von Einwegverpackungen und zehn Jahre nach dem Inverkehrbringen von wiederverwendbaren Verpackungen',
      placedOnMarketDate: 'Datum des Inverkehrbringens, ab dem die Aufbewahrungsfrist läuft',
      manufacturerParty: 'Der Erzeuger erstellt die technische Dokumentation',
      representative: 'Die in Nummer 4 genannten Verpflichtungen des Erzeugers in Bezug auf das Führen der technischen Dokumentation können von seinem Bevollmächtigten erfüllt werden, sofern diese Verpflichtungen im Auftrag festgelegt sind',
    },
  },
});

// ---------------------------------------------------------------------------------------------------
// Pure helpers shared with the declaration module.
export function formatOperatorAddress(operator) {
  if (!operator) return null;
  const locality = [operator.postal_code, operator.city].filter(isPresent).join(' ');
  const parts = [operator.address_line, locality, operator.country_code].filter(isPresent);
  return parts.length ? parts.join(', ') : null;
}

export function addYearsIso(isoDate, years) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(isoDate ?? '');
  if (!match) return null;
  const [, year, month, day] = match;
  const target = new Date(Date.UTC(Number(year) + years, Number(month) - 1, Number(day)));
  // 29 February in a non-leap target year rolls to 1 March in Date; keep the last day of February instead.
  if (target.getUTCMonth() !== Number(month) - 1) target.setUTCDate(0);
  return target.toISOString().slice(0, 10);
}

function item(ref, label, value, extra = {}) {
  return { ref, label, status: isPresent(value) ? 'PROVIDED' : 'MISSING', value: isPresent(value) ? String(value) : null, ...extra };
}

function gapOf(entry) {
  return { ref: entry.ref, label: entry.label };
}

// ---------------------------------------------------------------------------------------------------
export function buildTechnicalDocumentation(data, { locale = 'en', generatedAt } = {}) {
  resolveDocumentLocale(locale);
  if (!data || typeof data !== 'object' || !data.documentation) {
    throw new DocumentValidationError('buildTechnicalDocumentation needs the data returned by loadTechnicalDocumentation.', { code: 'DOCUMENT_DATA_MISSING' });
  }
  if (!isPresent(generatedAt)) {
    throw new DocumentValidationError('generatedAt is required so that the output is reproducible.', { code: 'DOCUMENT_GENERATED_AT_MISSING' });
  }
  const text = TECHNICAL_DOCUMENTATION_TEXT[locale];
  const doc = data.documentation;
  const drawings = data.drawings ?? [];
  const standards = data.standards ?? [];
  const testReports = data.testReports ?? [];

  const entries = [];
  const push = (entry) => { entries.push(entry); return entry; };

  push(item('Annex VII point 1, 2', text.items.manufacturerParty, data.manufacturer?.legal_name));
  push(item('Annex VII point 2', text.items.requirements, doc.applicable_requirements_statement));
  push(item('Annex VII point 2', text.items.risks, doc.risk_analysis_of_non_conformity));
  push(item('Annex VII point 2(a)', text.items.generalDescription, doc.general_description));
  push(item('Annex VII point 2(a)', text.items.intendedUse, doc.intended_use));
  push(item('Annex VII point 2(b)', text.items.conceptualDesign, doc.conceptual_design_description));
  push(item('Annex VII point 2(b)', text.items.materials, doc.materials_of_components_description));
  const drawingList = drawings.map((d) => `${text.kinds[d.drawing_kind] ?? d.drawing_kind}: ${d.reference}`);
  push(item('Annex VII point 2(b)', text.items.drawings, drawingList.join('\n'), { entries: drawingList }));
  push(item('Annex VII point 2(c)', text.items.explanations, doc.drawings_explanations));

  const standardLine = (s) => {
    const scope = s.applied_scope ? ` [${text.scope[s.applied_scope]}${s.applied_parts ? `; ${text.partsApplied}: ${s.applied_parts}` : ''}]` : '';
    return `${s.reference}${scope}`;
  };
  const byKind = (kind) => standards.filter((s) => s.specification_kind === kind).map(standardLine);
  const harmonised = byKind('harmonised_standard');
  const common = byKind('common_specification');
  const other = byKind('other_technical_specification');
  if (standards.length === 0) {
    push(item('Annex VII point 2(d)', text.items.list, null));
  } else {
    push(item('Annex VII point 2(d)(i), (iv)', text.items.harmonised, harmonised.join('\n'), { entries: harmonised, optional: true }));
    push(item('Annex VII point 2(d)(ii), (iv)', text.items.common, common.join('\n'), { entries: common, optional: true }));
    push(item('Annex VII point 2(d)(iii)', text.items.other, other.join('\n'), { entries: other, optional: true }));
  }
  // (v) is required exactly when neither a harmonised standard nor a common specification is listed.
  const noStandardOrSpecification = harmonised.length === 0 && common.length === 0;
  push(item('Annex VII point 2(d)(v)', text.items.notApplied, doc.standards_not_applied_solutions_description, { optional: !noStandardOrSpecification }));
  push(item('Annex VII point 2(e)', text.items.assessments, doc.assessments_description));
  const reportList = testReports.map((r) => r.report_reference);
  push(item('Annex VII point 2(f)', text.items.testReports, reportList.join('\n'), { entries: reportList }));
  push(item('Annex VII point 3', text.items.manufacturing, doc.manufacturing_control_description));
  push(item('Annex VII point 4, Article 15(3)', text.items.reusabilityPeriod, doc.reusability ? text.reusability[doc.reusability] : null));
  push(item('Annex VII point 4, Article 15(3)', text.items.placedOnMarketDate, doc.placed_on_market_on));
  // Articles 10(4), 11(3), 14 (second paragraph) and 26(2): sections built from the registers (see technical-documentation-sections.mjs).
  if (data.sectionRows) {
    for (const entry of documentationSectionItems(data.sectionRows, judgeDocumentationSections(data.sectionRows, { at: new Date(generatedAt) }), locale)) push(entry);
  }

  // Records of migrations 120 and 121 (test report of a substance result, languages): only when recorded, always optional.
  if (data.recordRows) {
    for (const entry of documentationRecordItems(data.recordRows, { locale, generatedAt, reportReferences: reportList })) push(entry);
  }

  // Retention is computed only from two stated facts. One of them missing: no date, and the gap above says why.
  const years = doc.reusability === 'single_use' ? 5 : doc.reusability === 'reusable' ? 10 : null;
  const retentionEnd = years && isPresent(doc.placed_on_market_on) ? addYearsIso(doc.placed_on_market_on, years) : null;

  // Annex VII point 5: only meaningful when a representative is named. A mandate that names other parties is a gap.
  let representativeEntry = null;
  const mandateMismatch = Boolean(data.representative && data.mandate
    && (data.mandate.representative_operator_id !== doc.authorised_representative_operator_id
      || data.mandate.represented_operator_id !== doc.manufacturer_operator_id));
  if (doc.authorised_representative_operator_id) {
    representativeEntry = push(item('Annex VII point 5', text.items.representative, data.representative?.legal_name
      ? `${data.representative.legal_name}${data.mandate ? `; ${text.mandate}: ${data.mandate.written_mandate_reference}` : ''}` : null));
    if (mandateMismatch) {
      representativeEntry.status = 'MISSING';
      representativeEntry.value = null;
      representativeEntry.note = text.mandateMismatch;
    }
  }

  const required = entries.filter((e) => !e.optional);
  const gaps = required.filter((e) => e.status === 'MISSING').map(gapOf);
  const status = gaps.length === 0 ? DOCUMENT_STATUS.COMPLETE : DOCUMENT_STATUS.INCOMPLETE;

  const document = {
    schema: TECHNICAL_DOCUMENTATION_SCHEMA,
    kind: 'technical-documentation',
    regulation: 'Regulation (EU) 2025/40, Annex VII',
    locale,
    status,
    generatedAt,
    packaging: { id: doc.packaging_id, name: data.packaging?.name ?? null },
    version: doc.version,
    // The identifier of the recorded row: the EU declaration refers to it, and nothing else in the response names it.
    documentationId: doc.id,
    manufacturer: data.manufacturer ? { id: data.manufacturer.id, name: data.manufacturer.legal_name, address: formatOperatorAddress(data.manufacturer) } : null,
    authorisedRepresentative: data.representative ? { id: data.representative.id, name: data.representative.legal_name, address: formatOperatorAddress(data.representative) } : null,
    retention: { years, placedOnMarketOn: doc.placed_on_market_on ?? null, retainUntil: retentionEnd },
    items: entries,
    gaps,
    regulatoryReview: locale === 'de' ? DE_REGULATORY_REVIEW_MARKER : null,
    disclaimer: text.disclaimer,
  };
  document.text = renderTechnicalDocumentationText(document);
  return document;
}

export function renderTechnicalDocumentationText(document) {
  const locale = resolveDocumentLocale(document.locale);
  const text = TECHNICAL_DOCUMENTATION_TEXT[locale];
  const shared = SHARED_TEXT[locale];
  const lines = [];
  lines.push(text.title);
  if (document.regulatoryReview) lines.push(document.regulatoryReview);
  lines.push(`${shared.status}: ${document.status === DOCUMENT_STATUS.COMPLETE ? shared.statusComplete : shared.statusIncomplete}`);
  lines.push(`${shared.packaging}: ${document.packaging.id}${document.packaging.name ? ` (${document.packaging.name})` : ''}; ${shared.version}: ${document.version}`);
  lines.push(`${shared.generated}: ${document.generatedAt}`);
  lines.push('');
  for (const entry of document.items) {
    lines.push(`[${entry.ref}] ${entry.label}`);
    if (entry.status === 'PROVIDED') {
      for (const line of String(entry.value).split('\n')) lines.push(`    ${line}`);
    } else if (entry.optional) {
      lines.push(`    ${shared.none}`);
    } else {
      lines.push(`    ${shared.missing} [${entry.ref}]${entry.note ? ` - ${entry.note}` : ''}`);
    }
  }
  lines.push('');
  lines.push(text.retentionRule);
  lines.push(document.retention.retainUntil ? `${text.retentionUntil}: ${document.retention.retainUntil}` : text.retentionNotComputed);
  lines.push('');
  lines.push(`${shared.gaps}: ${document.gaps.length}`);
  if (document.gaps.length === 0) lines.push(shared.noGaps);
  for (const gap of document.gaps) lines.push(`  - [${gap.ref}] ${gap.label}`);
  lines.push('');
  lines.push(document.disclaimer);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------
// Input validation for recording. Whitelisted keys, bounded strings; a blank string is "not entered", and the
// column stays NULL. Nothing is defaulted.
const TECHNICAL_DOCUMENTATION_FIELDS = Object.freeze({
  applicableRequirementsStatement: 'applicable_requirements_statement',
  riskAnalysisOfNonConformity: 'risk_analysis_of_non_conformity',
  generalDescription: 'general_description',
  intendedUse: 'intended_use',
  conceptualDesignDescription: 'conceptual_design_description',
  materialsOfComponentsDescription: 'materials_of_components_description',
  drawingsExplanations: 'drawings_explanations',
  standardsNotAppliedSolutionsDescription: 'standards_not_applied_solutions_description',
  assessmentsDescription: 'assessments_description',
  manufacturingControlDescription: 'manufacturing_control_description',
});
const MAX_LONG_TEXT = 20000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function optionalText(name, value, max = MAX_LONG_TEXT) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new DocumentValidationError(`${name} must be a string.`, { details: [name] });
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > max) throw new DocumentValidationError(`${name} is longer than ${max} characters.`, { details: [name] });
  return trimmed;
}

export function requireUuid(name, value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new DocumentValidationError(`${name} must be a UUID.`, { details: [name] });
  return value.toLowerCase();
}

export function optionalUuid(name, value) {
  return value === undefined || value === null ? null : requireUuid(name, value);
}

export function rejectUnknownKeys(name, input, allowed) {
  const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new DocumentValidationError(`${name} has unknown field(s): ${unknown.join(', ')}.`, { details: unknown });
}

export function optionalIsoDate(name, value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw new DocumentValidationError(`${name} must be a calendar date YYYY-MM-DD.`, { details: [name] });
  }
  return value;
}

// ---------------------------------------------------------------------------------------------------
// Database access. `client` is a node-postgres client inside a tenant transaction (`set_config('openppwr.tenant_id', …)`);
// row-level security does the isolation, the tenant is never a parameter.
export async function recordTechnicalDocumentation(client, { actorId, packagingId, manufacturerOperatorId, authorisedRepresentative = null, fields = {}, drawings = [], standards = [], testReports = [], reusability = null, placedOnMarketOn = null } = {}) {
  const actor = requireUuid('actorId', actorId);
  if (!isPresent(packagingId) || typeof packagingId !== 'string') throw new DocumentValidationError('packagingId is required.', { details: ['packagingId'] });
  const manufacturer = requireUuid('manufacturerOperatorId', manufacturerOperatorId);
  rejectUnknownKeys('fields', fields, Object.keys(TECHNICAL_DOCUMENTATION_FIELDS));
  const columns = {};
  for (const [key, column] of Object.entries(TECHNICAL_DOCUMENTATION_FIELDS)) columns[column] = optionalText(key, fields[key]);
  if (reusability !== null && !['single_use', 'reusable'].includes(reusability)) throw new DocumentValidationError('reusability must be single_use, reusable or omitted.', { details: ['reusability'] });
  const placed = optionalIsoDate('placedOnMarketOn', placedOnMarketOn);
  let representativeId = null;
  let mandateId = null;
  if (authorisedRepresentative !== null) {
    rejectUnknownKeys('authorisedRepresentative', authorisedRepresentative, ['operatorId', 'mandateId']);
    representativeId = requireUuid('authorisedRepresentative.operatorId', authorisedRepresentative.operatorId);
    mandateId = requireUuid('authorisedRepresentative.mandateId', authorisedRepresentative.mandateId);
  }
  const cleanDrawings = drawings.map((d, index) => {
    rejectUnknownKeys(`drawings[${index}]`, d, ['kind', 'reference', 'evidenceId']);
    if (!['conceptual_design', 'manufacturing_drawing', 'scheme'].includes(d.kind)) throw new DocumentValidationError(`drawings[${index}].kind is invalid.`, { details: [`drawings[${index}].kind`] });
    const reference = optionalText(`drawings[${index}].reference`, d.reference, 500);
    if (!reference) throw new DocumentValidationError(`drawings[${index}].reference is required.`, { details: [`drawings[${index}].reference`] });
    return { kind: d.kind, reference, evidenceId: optionalUuid(`drawings[${index}].evidenceId`, d.evidenceId) };
  });
  const cleanStandards = standards.map((s, index) => {
    rejectUnknownKeys(`standards[${index}]`, s, ['kind', 'reference', 'appliedScope', 'appliedParts']);
    if (!['harmonised_standard', 'common_specification', 'other_technical_specification'].includes(s.kind)) throw new DocumentValidationError(`standards[${index}].kind is invalid.`, { details: [`standards[${index}].kind`] });
    const reference = optionalText(`standards[${index}].reference`, s.reference, 500);
    if (!reference) throw new DocumentValidationError(`standards[${index}].reference is required.`, { details: [`standards[${index}].reference`] });
    const appliedScope = s.appliedScope ?? null;
    if (appliedScope !== null && !['full', 'partial'].includes(appliedScope)) throw new DocumentValidationError(`standards[${index}].appliedScope is invalid.`, { details: [`standards[${index}].appliedScope`] });
    const appliedParts = optionalText(`standards[${index}].appliedParts`, s.appliedParts, 2000);
    if ((appliedScope === 'partial') !== (appliedParts !== null)) throw new DocumentValidationError(`standards[${index}]: the parts applied are required exactly when the scope is partial (Annex VII point 2(d)(iv)).`, { details: [`standards[${index}].appliedParts`] });
    if (s.kind === 'other_technical_specification' && appliedScope !== null) throw new DocumentValidationError(`standards[${index}]: appliedScope applies to harmonised standards and common specifications only.`, { details: [`standards[${index}].appliedScope`] });
    return { kind: s.kind, reference, appliedScope, appliedParts };
  });
  const cleanReports = testReports.map((r, index) => {
    rejectUnknownKeys(`testReports[${index}]`, r, ['reference', 'evidenceId']);
    const reference = optionalText(`testReports[${index}].reference`, r.reference, 500);
    if (!reference) throw new DocumentValidationError(`testReports[${index}].reference is required.`, { details: [`testReports[${index}].reference`] });
    return { reference, evidenceId: optionalUuid(`testReports[${index}].evidenceId`, r.evidenceId) };
  });

  // One writer per packaging at a time, so that two concurrent saves cannot compute the same version.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('technical_documentation:' || openppwr_current_tenant()::text || ':' || $1))`, [packagingId]);
  const next = await client.query('SELECT coalesce(max(version), 0) + 1 AS version FROM technical_documentation WHERE packaging_id = $1', [packagingId]);
  const names = Object.keys(columns);
  const inserted = await client.query(
    `INSERT INTO technical_documentation (tenant_id, id, packaging_id, version, manufacturer_operator_id, authorised_representative_operator_id,
       authorised_representative_mandate_id, reusability, placed_on_market_on, ${names.join(', ')}, recorded_by)
     VALUES (openppwr_current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, ${names.map((_, i) => `$${i + 8}`).join(', ')}, $${names.length + 8})
     RETURNING id, version`,
    [packagingId, next.rows[0].version, manufacturer, representativeId, mandateId, reusability, placed, ...names.map((n) => columns[n]), actor]);
  const { id, version } = inserted.rows[0];
  for (const d of cleanDrawings) {
    await client.query(`INSERT INTO technical_documentation_drawings (tenant_id, id, documentation_id, drawing_kind, reference, evidence_id, recorded_by)
      VALUES (openppwr_current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5)`, [id, d.kind, d.reference, d.evidenceId, actor]);
  }
  for (const s of cleanStandards) {
    await client.query(`INSERT INTO technical_documentation_standards (tenant_id, id, documentation_id, specification_kind, reference, applied_scope, applied_parts, recorded_by)
      VALUES (openppwr_current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6)`, [id, s.kind, s.reference, s.appliedScope, s.appliedParts, actor]);
  }
  for (const r of cleanReports) {
    await client.query(`INSERT INTO technical_documentation_test_reports (tenant_id, id, documentation_id, report_reference, evidence_id, recorded_by)
      VALUES (openppwr_current_tenant(), gen_random_uuid(), $1, $2, $3, $4)`, [id, r.reference, r.evidenceId, actor]);
  }
  return { id, version };
}

const OPERATOR_COLUMNS = 'id, legal_name, address_line, postal_code, city, country_code';

// Returns null when the packaging has no documentation (or belongs to another tenant: row-level security hides it,
// and the two cases are deliberately indistinguishable).
export async function loadTechnicalDocumentation(client, { packagingId, version = null } = {}) {
  if (!isPresent(packagingId) || typeof packagingId !== 'string') throw new DocumentValidationError('packagingId is required.', { details: ['packagingId'] });
  const found = await client.query(
    `SELECT *, placed_on_market_on::text AS placed_on_market_on
       FROM technical_documentation WHERE packaging_id = $1 AND ($2::int IS NULL OR version = $2)
      ORDER BY version DESC LIMIT 1`, [packagingId, version]);
  if (found.rowCount === 0) return null;
  const documentation = found.rows[0];
  const [packaging, drawings, standards, testReports, manufacturer, representative, mandate] = await Promise.all([
    client.query('SELECT id, name FROM packaging WHERE id = $1', [packagingId]),
    client.query('SELECT drawing_kind, reference, evidence_id FROM technical_documentation_drawings WHERE documentation_id = $1 ORDER BY created_at, id', [documentation.id]),
    client.query('SELECT specification_kind, reference, applied_scope, applied_parts FROM technical_documentation_standards WHERE documentation_id = $1 ORDER BY created_at, id', [documentation.id]),
    client.query('SELECT report_reference, evidence_id FROM technical_documentation_test_reports WHERE documentation_id = $1 ORDER BY created_at, id', [documentation.id]),
    client.query(`SELECT ${OPERATOR_COLUMNS} FROM economic_operators WHERE id = $1`, [documentation.manufacturer_operator_id]),
    documentation.authorised_representative_operator_id
      ? client.query(`SELECT ${OPERATOR_COLUMNS} FROM economic_operators WHERE id = $1`, [documentation.authorised_representative_operator_id])
      : { rows: [] },
    documentation.authorised_representative_mandate_id
      ? client.query('SELECT id, represented_operator_id, representative_operator_id, scope, written_mandate_reference FROM authorised_representative_mandates WHERE id = $1', [documentation.authorised_representative_mandate_id])
      : { rows: [] },
  ]);
  return {
    documentation,
    packaging: packaging.rows[0] ?? null,
    drawings: drawings.rows,
    standards: standards.rows,
    testReports: testReports.rows,
    manufacturer: manufacturer.rows[0] ?? null,
    representative: representative.rows[0] ?? null,
    mandate: mandate.rows[0] ?? null,
    sectionRows: await loadDocumentationSectionRows(client, { packagingId }),
    recordRows: await loadDocumentationRecordRows(client, { packagingId }),
  };
}

// The call a route handler makes. Throws DocumentValidationError(code DOCUMENT_NOT_FOUND) when there is nothing to render.
export async function generateTechnicalDocumentation(client, { packagingId, version = null, locale = 'en', generatedAt = new Date().toISOString() } = {}) {
  resolveDocumentLocale(locale);
  const data = await loadTechnicalDocumentation(client, { packagingId, version });
  if (!data) throw new DocumentValidationError('No technical documentation recorded for this packaging.', { code: 'DOCUMENT_NOT_FOUND' });
  return buildTechnicalDocumentation(data, { locale, generatedAt });
}
