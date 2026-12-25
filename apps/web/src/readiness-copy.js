// SPDX-License-Identifier: Apache-2.0
//
// The words of the readiness notice of the freeze and of the marks of rules that are no longer in force, in English, Polish and
// German. One row is one string in three languages, `key: [en, pl, de]`.

const ROWS = {
  rdTitle: ['The review cannot be frozen yet', 'Przegląd nie może jeszcze zostać zamrożony', 'Die Prüfung kann noch nicht eingefroren werden'],
  rdIntro: [
    'Nothing was frozen. The deployment names what is missing; fix it and freeze again.',
    'Nic nie zostało zamrożone. Wdrożenie wymienia, czego brakuje; uzupełnij to i zamroź ponownie.',
    'Es wurde nichts eingefroren. Die Installation nennt, was fehlt; beheben Sie es und frieren Sie erneut ein.',
  ],
  rdCounts: [
    'Packaging records: {packaging}. Rules in force: {rules}. Assessments expected: {expected}.',
    'Rekordy opakowań: {packaging}. Reguły obowiązujące: {rules}. Oczekiwane oceny: {expected}.',
    'Verpackungen: {packaging}. Geltende Regeln: {rules}. Erwartete Bewertungen: {expected}.',
  ],
  rdNoRules: [
    'No rule is in force today. Load a rule package first.',
    'Dziś nie obowiązuje żadna reguła. Najpierw wczytaj pakiet reguł.',
    'Heute gilt keine Regel. Laden Sie zuerst ein Regelpaket.',
  ],
  rdNoPackaging: ['No packaging record exists. Import the catalogue first.', 'Nie ma żadnego rekordu opakowania. Najpierw zaimportuj katalog.', 'Es gibt keine Verpackung. Importieren Sie zuerst den Katalog.'],
  rdGaps: ['Open gaps: {count}', 'Otwarte luki: {count}', 'Offene Lücken: {count}'],
  rdGapsHelp: ['A gap stays open until its reassessment closes it. Correcting the data is not enough.', 'Luka pozostaje otwarta, dopóki ponowna ocena jej nie zamknie. Sama poprawka danych nie wystarcza.', 'Eine Lücke bleibt offen, bis die erneute Bewertung sie schließt. Die Korrektur der Daten genügt nicht.'],
  rdMissing: ['Assessments missing: {count}', 'Brakujące oceny: {count}', 'Fehlende Bewertungen: {count}'],
  rdMissingHelp: ['Run the assessment: every packaging record needs a current result for every rule in force.', 'Uruchom ocenę: każde opakowanie potrzebuje bieżącego wyniku dla każdej obowiązującej reguły.', 'Starten Sie die Bewertung: jede Verpackung braucht ein aktuelles Ergebnis für jede geltende Regel.'],
  rdBlocking: ['Results that block: {count}', 'Wyniki blokujące: {count}', 'Blockierende Ergebnisse: {count}'],
  rdBlockingHelp: ['A result of FAIL or UNKNOWN under a rule in force blocks the freeze.', 'Wynik FAIL lub UNKNOWN dla obowiązującej reguły blokuje zamrożenie.', 'Ein Ergebnis FAIL oder UNKNOWN zu einer geltenden Regel blockiert das Einfrieren.'],
  rdStale: ['Results out of date: {count}', 'Nieaktualne wyniki: {count}', 'Veraltete Ergebnisse: {count}'],
  rdStaleHelp: ['The data of these packaging records changed after their last assessment. Run the assessment again, then freeze.', 'Dane tych opakowań zmieniły się po ostatniej ocenie. Uruchom ocenę ponownie i zamroź przegląd.', 'Die Daten dieser Verpackungen haben sich seit der letzten Bewertung geändert. Starten Sie die Bewertung erneut und frieren Sie dann ein.'],
  rdGoRunAssessment: ['Run the assessment', 'Uruchom ocenę', 'Bewertung starten'],
  rdTruncated: ['Only the first {shown} of {count} are listed.', 'Wymieniono tylko pierwsze {shown} z {count}.', 'Aufgeführt sind nur die ersten {shown} von {count}.'],
  rdGoGap: ['Go to the gap', 'Przejdź do luki', 'Zur Lücke'],
  rdGoAssessment: ['Go to the assessment', 'Przejdź do oceny', 'Zur Bewertung'],
  rdGoResults: ['Go to the results', 'Przejdź do wyników', 'Zu den Ergebnissen'],
  rdLoadGapsFirst: ['If the gap is not in the table, load the gaps first.', 'Jeśli luki nie ma w tabeli, najpierw wczytaj luki.', 'Fehlt die Lücke in der Tabelle, laden Sie zuerst die Lücken.'],
  rdColPackaging: ['Packaging', 'Opakowanie', 'Verpackung'],
  rdColRule: ['Rule', 'Reguła', 'Regel'],
  rdColVersion: ['Version', 'Wersja', 'Version'],
  rdColOutcome: ['Result', 'Wynik', 'Ergebnis'],
  rdColGap: ['Gap', 'Luka', 'Lücke'],
  rdColStatus: ['Status', 'Stan', 'Status'],
  rdColJump: ['Go to', 'Przejdź', 'Gehe zu'],
  rdPlantYear: ['Plant {plant}, year {year}', 'Zakład {plant}, rok {year}', 'Werk {plant}, Jahr {year}'],
  rdInfRecord: ['Record as a stated infringement', 'Zapisz jako stwierdzone naruszenie', 'Als festgestellten Verstoß erfassen'],
  rdInfHelp: [
    'For a shortfall of recycled content in an ended year (Article 7). The result stays FAIL and the dossier shows this record; the review can then be completed. The record is kept and ends when the figures or the rule change. After saving, freeze again.',
    'Dla niedoboru recyklatu w zakończonym roku (art. 7). Wynik pozostaje FAIL, a dossier pokazuje ten zapis; przegląd można wtedy ukończyć. Zapis zostaje w rejestrze i przestaje działać, gdy zmienią się liczby lub reguła. Po zapisaniu zamroź przegląd ponownie.',
    'Für einen Fehlbetrag an Rezyklat in einem abgelaufenen Jahr (Artikel 7). Das Ergebnis bleibt FAIL und das Dossier zeigt diesen Eintrag; die Prüfung kann dann abgeschlossen werden. Der Eintrag bleibt erhalten und verliert seine Wirkung, wenn sich die Zahlen oder die Regel ändern. Nach dem Speichern erneut einfrieren.',
  ],
  rdInfNote: ['What happened', 'Co się stało', 'Was ist passiert'],
  rdInfActions: ['Actions taken or planned', 'Działania podjęte lub planowane', 'Ergriffene oder geplante Maßnahmen'],
  rdInfSave: ['Save the record', 'Zapisz', 'Eintrag speichern'],
  rdInfSaved: ['Recorded. Freeze the review again.', 'Zapisano. Zamroź przegląd ponownie.', 'Erfasst. Frieren Sie die Prüfung erneut ein.'],
  rdStanding_withdrawn: ['Withdrawn, historical', 'Wycofana, historyczna', 'Zurückgezogen, historisch'],
  rdStanding_historical: ['Not in force, historical', 'Nieobowiązująca, historyczna', 'Nicht mehr gültig, historisch'],
  rdStanding_notYet: ['Not yet in force', 'Jeszcze nie obowiązuje', 'Gilt noch nicht'],
  rdStandingHelp: ['Kept for the record. Not part of the current review.', 'Zachowana w zapisie. Nie należy do bieżącego przeglądu.', 'Zur Dokumentation erhalten. Gehört nicht zur aktuellen Prüfung.'],
};

const INDEX = { en: 0, pl: 1, de: 2 };

export const readinessCopy = Object.fromEntries(
  Object.keys(INDEX).map((locale) => [
    locale,
    Object.fromEntries(Object.entries(ROWS).map(([key, texts]) => [key, texts[INDEX[locale]]])),
  ]),
);

export const readinessCopyKeys = Object.freeze(Object.keys(ROWS));
