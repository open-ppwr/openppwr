// SPDX-License-Identifier: Apache-2.0
//
// Readable names (EN, PL, DE) for the inputs that the rules of the second coverage round read, so that a gap says "Recipients complete:
// statement of each supplying operator" and not `derived.recipientsCompleteStated` (review R1c, C5). The result and gap routes add
// `localized_missing_inputs` ([{ name, label }]) beside `missing_inputs`; an input without an entry here keeps its code as the label, so a
// screen can always show something. Labels name the record to complete, never a verdict.

const l = (en, pl, de) => ({ en, pl, de });

export const INPUT_LABELS = Object.freeze({
  'derived.minimisationDocumentationComplete': l('Minimisation assessment: method, design requirements per criterion and test results (Article 10(4))', 'Ocena minimalizacji: metoda, wymagania projektowe dla każdego kryterium i wyniki badań (art. 10 ust. 4)', 'Minimierungsbewertung: Methode, Auslegungsanforderungen je Kriterium und Prüfergebnisse (Artikel 10 Absatz 4)'),
  'derived.minimisationAssessmentComplete': l('Minimisation assessment recorded for every criterion (Article 10(1))', 'Ocena minimalizacji zapisana dla każdego kryterium (art. 10 ust. 1)', 'Minimierungsbewertung für jedes Kriterium erfasst (Artikel 10 Absatz 1)'),
  'derived.reuseConditionsDocumentationComplete': l('Conditions of Article 11(1), points (a) to (i): a statement and a file for each', 'Warunki z art. 11 ust. 1 lit. a–i: oświadczenie i plik dla każdego', 'Bedingungen nach Artikel 11 Absatz 1 Buchstaben a bis i: Erklärung und Datei je Bedingung'),
  'derived.reusableConditionsComplete': l('Conditions of Article 11(1) stated for reusable packaging', 'Warunki z art. 11 ust. 1 podane dla opakowania wielokrotnego użytku', 'Bedingungen nach Artikel 11 Absatz 1 für Mehrwegverpackung erfasst'),
  'derived.environmentalClaimsDocumentationComplete': l('Environmental claims: minimum, method, scope and a usable file for each claim (Article 14)', 'Oświadczenia środowiskowe: minimum, metoda, zakres i użyteczny plik dla każdego (art. 14)', 'Umweltaussagen: Mindestanforderung, Methode, Geltungsbereich und verwendbare Datei je Aussage (Artikel 14)'),
  'derived.environmentalClaimsRecordedCount': l('Number of environmental claims recorded', 'Liczba zapisanych oświadczeń środowiskowych', 'Anzahl erfasster Umweltaussagen'),
  'derived.reuseSystemDescriptionComplete': l('Description of the reuse system: basis of each Annex VI point stated as met, incentive per Member State (Article 26(2))', 'Opis systemu ponownego użycia: podstawa każdego punktu załącznika VI uznanego za spełniony, zachęta w każdym państwie członkowskim (art. 26 ust. 2)', 'Beschreibung des Mehrwegsystems: Grundlage jedes als erfüllt erklärten Punkts aus Anhang VI, Anreiz je Mitgliedstaat (Artikel 26 Absatz 2)'),
  'derived.reuseSystemMarketsWithoutIncentiveCount': l('Reuse system: collection incentive per Member State of the market (Article 26(1))', 'System ponownego użycia: zachęta do zwrotu w każdym państwie członkowskim rynku (art. 26 ust. 1)', 'Mehrwegsystem: Rückgabeanreiz je Mitgliedstaat des Marktes (Artikel 26 Absatz 1)'),
  'derived.reuseSystemConfirmationsOutstandingCount': l('Reuse system: request for written confirmations of the participants recorded (Article 26(2))', 'System ponownego użycia: zapisane wystąpienie o pisemne potwierdzenia uczestników (art. 26 ust. 2)', 'Mehrwegsystem: Anforderung der schriftlichen Bestätigungen der Teilnehmer erfasst (Artikel 26 Absatz 2)'),
  'derived.reuseSystemPartAUnmetCount': l('Annex VI Part A: a statement for every requirement', 'Załącznik VI część A: oświadczenie dla każdego wymagania', 'Anhang VI Teil A: Erklärung für jede Anforderung'),
  'derived.reuseSystemPartBUnmetCount': l('Annex VI Part B: a statement for every requirement', 'Załącznik VI część B: oświadczenie dla każdego wymagania', 'Anhang VI Teil B: Erklärung für jede Anforderung'),
  'derived.reuseSystemClosedLoopReturnUnmetCount': l('Annex VI, closed loop: statement on return to collection points (Article 27(4))', 'Załącznik VI, obieg zamknięty: oświadczenie o zwrocie do punktów zbiórki (art. 27 ust. 4)', 'Anhang VI, geschlossener Kreislauf: Erklärung zur Rückgabe an Sammelstellen (Artikel 27 Absatz 4)'),
  'derived.art1512ArrangementCount': l('Arrangements under which the packaging bears the brand owner\'s own name', 'Ustalenia, na podstawie których opakowanie nosi nazwę właściciela marki', 'Vereinbarungen, nach denen die Verpackung den Namen des Markeninhabers trägt'),
  'derived.art1512SupplierDeemedManufacturer': l('Brand owner micro-enterprise statement and the supplier\'s seat in the Union (Article 15(12))', 'Oświadczenie o statusie mikroprzedsiębiorstwa właściciela marki i siedziba dostawcy w Unii (art. 15 ust. 12)', 'Erklärung zum Kleinstunternehmen des Markeninhabers und Sitz des Lieferanten in der Union (Artikel 15 Absatz 12)'),
  'derived.art1512SupplierHoldsManufacturerRole': l('Manufacturer recorded on the packaging (the supplier holds the manufacturer role)', 'Producent zapisany przy opakowaniu (dostawca pełni rolę producenta)', 'Hersteller bei der Verpackung erfasst (der Lieferant hat die Herstellerrolle)'),
  'derived.importerRetentionImporterCount': l('Importers linked to the packaging', 'Importerzy powiązani z opakowaniem', 'Mit der Verpackung verknüpfte Einführer'),
  'derived.importerRetentionObserved': l('Importer: copy of the declaration held and access to the documentation ensured, for the whole period (Article 18(7))', 'Importer: kopia deklaracji przechowywana i dostęp do dokumentacji zapewniony przez cały okres (art. 18 ust. 7)', 'Einführer: Kopie der Erklärung aufbewahrt und Zugang zur Dokumentation für den gesamten Zeitraum gesichert (Artikel 18 Absatz 7)'),
  'derived.recipientSupplierCount': l('Operators that supplied the packaging onward', 'Podmioty, które dostarczyły opakowanie dalej', 'Wirtschaftsakteure, die die Verpackung weitergegeben haben'),
  'derived.recipientsCompleteStated': l('Statement of each supplying operator that its recorded recipients are all of them (Article 22(1)(b))', 'Oświadczenie każdego dostarczającego podmiotu, że zapisani odbiorcy są wszystkimi (art. 22 ust. 1 lit. b)', 'Erklärung jedes liefernden Wirtschaftsakteurs, dass seine erfassten Empfänger vollständig sind (Artikel 22 Absatz 1 Buchstabe b)'),
  'derived.chainOfCustodyRecorded': l('Transfer recorded to every importer and distributor linked to the packaging (Article 22(1))', 'Zapisane przekazanie do każdego importera i dystrybutora powiązanego z opakowaniem (art. 22 ust. 1)', 'Übergabe an jeden verknüpften Einführer und Händler erfasst (Artikel 22 Absatz 1)'),
  'derived.chainOfCustodyRetentionObserved': l('Retention date of each transfer, and reusability stated (Article 22(2))', 'Data przechowywania każdego przekazania i podana wielokrotność użycia (art. 22 ust. 2)', 'Aufbewahrungsdatum jeder Übergabe und Angabe zur Wiederverwendbarkeit (Artikel 22 Absatz 2)'),
  'derived.eprAuthorisationDutyCount': l('Who fulfils the producer duty in each Member State: individually or through an organisation', 'Kto wypełnia obowiązek producenta w każdym państwie członkowskim: indywidualnie lub przez organizację', 'Wer die Herstellerpflicht in jedem Mitgliedstaat erfüllt: einzeln oder über eine Organisation'),
  'derived.eprAuthorisationNotAppliedCount': l('Application for authorisation of each individually fulfilling producer, in every Member State of the market (Article 47(1))', 'Wniosek o zezwolenie każdego producenta wypełniającego obowiązek indywidualnie, w każdym państwie członkowskim rynku (art. 47 ust. 1)', 'Zulassungsantrag jedes einzeln erfüllenden Herstellers in jedem Mitgliedstaat des Marktes (Artikel 47 Absatz 1)'),
  'derived.eprAuthorisationChangeCount': l('Changes of the authorisation recorded', 'Zapisane zmiany zezwolenia', 'Erfasste Änderungen der Zulassung'),
  'derived.eprAuthorisationChangesNotified': l('Notification of each change of the authorisation (Article 47(4))', 'Zgłoszenie każdej zmiany zezwolenia (art. 47 ust. 4)', 'Meldung jeder Änderung der Zulassung (Artikel 47 Absatz 4)'),
  'derived.reuseTargetPara2RowCount': l('Transport packaging classification and own-site reuse target (Article 29(2))', 'Klasyfikacja opakowań transportowych i cel ponownego użycia we własnych lokalizacjach (art. 29 ust. 2)', 'Klassifizierung der Transportverpackung und Wiederverwendungsziel an eigenen Standorten (Artikel 29 Absatz 2)'),
  'derived.reuseTargetPara2NotMetCount': l('Share of reusable transport packaging between own sites (Article 29(2))', 'Udział opakowań transportowych wielokrotnego użytku między własnymi lokalizacjami (art. 29 ust. 2)', 'Anteil wiederverwendbarer Transportverpackung zwischen eigenen Standorten (Artikel 29 Absatz 2)'),
  'derived.reuseTargetPara3RowCount': l('Transport packaging classification and B2B target within one Member State (Article 29(3))', 'Klasyfikacja opakowań transportowych i cel B2B w jednym państwie członkowskim (art. 29 ust. 3)', 'Klassifizierung der Transportverpackung und B2B-Ziel innerhalb eines Mitgliedstaats (Artikel 29 Absatz 3)'),
  'derived.reuseTargetPara3NotMetCount': l('Share of reusable transport packaging in B2B within one Member State (Article 29(3))', 'Udział opakowań transportowych wielokrotnego użytku w B2B w jednym państwie członkowskim (art. 29 ust. 3)', 'Anteil wiederverwendbarer Transportverpackung im B2B innerhalb eines Mitgliedstaats (Artikel 29 Absatz 3)'),
  'derived.importerCorrectiveMeasureCount': l('Corrective measures of the importer recorded', 'Zapisane działania naprawcze importera', 'Erfasste Korrekturmaßnahmen des Einführers'),
  'derived.importerCorrectiveMeasureTaken': l('Importer: the day the measure was taken (Article 18(6))', 'Importer: dzień podjęcia środka (art. 18 ust. 6)', 'Einführer: Tag der Maßnahme (Artikel 18 Absatz 6)'),
  'derived.importerCorrectiveMeasureAuthoritiesInformed': l('Importer: notice to the authorities of every Member State of the market (Article 18(6))', 'Importer: powiadomienie organów w każdym państwie członkowskim rynku (art. 18 ust. 6)', 'Einführer: Unterrichtung der Behörden jedes Mitgliedstaats des Marktes (Artikel 18 Absatz 6)'),
  'derived.distributorCorrectiveMeasureCount': l('Corrective measures of the distributor recorded', 'Zapisane działania naprawcze dystrybutora', 'Erfasste Korrekturmaßnahmen des Händlers'),
  'derived.distributorCorrectiveMeasureTaken': l('Distributor: the day the measure was taken (Article 19(5))', 'Dystrybutor: dzień podjęcia środka (art. 19 ust. 5)', 'Händler: Tag der Maßnahme (Artikel 19 Absatz 5)'),
  'derived.distributorCorrectiveMeasureAuthoritiesInformed': l('Distributor: notice to the authorities of every Member State of the market (Article 19(5))', 'Dystrybutor: powiadomienie organów w każdym państwie członkowskim rynku (art. 19 ust. 5)', 'Händler: Unterrichtung der Behörden jedes Mitgliedstaats des Marktes (Artikel 19 Absatz 5)'),
  'derived.heavyMetalsLimitSatisfied': l('Results for lead, cadmium, mercury and hexavalent chromium of every component (Article 5(4))', 'Wyniki dla ołowiu, kadmu, rtęci i chromu sześciowartościowego każdego komponentu (art. 5 ust. 4)', 'Ergebnisse für Blei, Cadmium, Quecksilber und sechswertiges Chrom jeder Komponente (Artikel 5 Absatz 4)'),
  'derived.correctiveMeasureRecordedForFinding': l('Corrective measure of the manufacturer for each failing finding (Article 15(8))', 'Działanie naprawcze producenta dla każdego ustalenia z wynikiem negatywnym (art. 15 ust. 8)', 'Korrekturmaßnahme des Herstellers für jede fehlgeschlagene Feststellung (Artikel 15 Absatz 8)'),
});

// The label of one input in the language (EN when the language is unknown); the code itself when no label exists.
export function inputLabel(name, locale = 'en') {
  const entry = INPUT_LABELS[name];
  return entry ? (entry[locale] ?? entry.en) : name;
}

// Said beside the label of `derived.heavyMetalsLimitSatisfied` when the recorded sum of the four metals is above the limit but the rule cannot
// decide yet (review R1c, O1): the gap names the exceedance and does not hide it behind the missing fact of the derogation.
const EXCEEDED_NOTE = Object.freeze({
  en: 'The recorded sum of lead, cadmium, mercury and hexavalent chromium is above the limit of Article 5(4); the facts of the derogation are missing.',
  pl: 'Zapisana suma ołowiu, kadmu, rtęci i chromu sześciowartościowego przekracza wartość z art. 5 ust. 4; brakuje faktów dotyczących odstępstwa.',
  de: 'Die erfasste Summe aus Blei, Cadmium, Quecksilber und sechswertigem Chrom liegt über dem Wert aus Artikel 5 Absatz 4; die Angaben zur Ausnahme fehlen.',
});

// `missing_inputs` as stored (an array of codes, or null) -> [{ name, label }]. `metalsSumExceedsLimit` is the recorded fact of the same assessment.
export function localizedMissingInputs(missingInputs, locale = 'en', { metalsSumExceedsLimit = false } = {}) {
  return (Array.isArray(missingInputs) ? missingInputs : []).filter((name) => typeof name === 'string').map((name) => ({
    name,
    label: inputLabel(name, locale),
    ...(metalsSumExceedsLimit === true && name === 'derived.heavyMetalsLimitSatisfied' ? { note: EXCEEDED_NOTE[locale] ?? EXCEEDED_NOTE.en } : {}),
  }));
}
