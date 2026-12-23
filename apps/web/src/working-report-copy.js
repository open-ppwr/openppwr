// SPDX-License-Identifier: Apache-2.0
//
// The words of the working report button and its explanation, in English, Polish and German. One row is one string in three
// languages, `key: [en, pl, de]`. The explanation says what the report is and what it is not; it makes no statement about conformity.

const ROWS = {
  wrTitle: ['Working report', 'Raport roboczy', 'Arbeitsbericht'],
  wrExplain: [
    'The working report shows the state of the data now: results per packaging and rule, open gaps with their owner, what is still missing and where to record it, and the dates from which rules start to apply. It is made at any time, even when the review cannot be frozen.',
    'Raport roboczy pokazuje stan danych teraz: wyniki dla każdego opakowania i reguły, otwarte luki z właścicielem, czego jeszcze brakuje i gdzie to wpisać oraz daty, od których reguły zaczynają obowiązywać. Powstaje w dowolnej chwili, także wtedy, gdy przeglądu nie można zamrozić.',
    'Der Arbeitsbericht zeigt den aktuellen Stand der Daten: Ergebnisse je Verpackung und Regel, offene Lücken mit Verantwortlichem, was noch fehlt und wo es zu erfassen ist, sowie die Daten, ab denen Regeln gelten. Er entsteht jederzeit, auch wenn die Prüfung nicht eingefroren werden kann.',
  ],
  wrDifference: [
    'It is not the dossier. The dossier is frozen, has checksums and a signature, and is made only when no rule in force is FAIL or UNKNOWN and no gap is open. The working report is not frozen, has no checksums, is not stored, and every page says it is incomplete. It is not a legal assessment or a declaration of conformity.',
    'To nie jest dossier. Dossier jest zamrożone, ma sumy kontrolne i podpis, i powstaje tylko wtedy, gdy żadna obowiązująca reguła nie ma wyniku FAIL ani UNKNOWN i nie ma otwartej luki. Raport roboczy nie jest zamrożony, nie ma sum kontrolnych, nie jest przechowywany, a każda strona mówi, że jest niekompletny. Nie jest oceną prawną ani deklaracją zgodności.',
    'Es ist nicht das Dossier. Das Dossier ist eingefroren, hat Prüfsummen und eine Signatur und entsteht nur, wenn keine geltende Regel FAIL oder UNKNOWN ist und keine Lücke offen ist. Der Arbeitsbericht ist nicht eingefroren, hat keine Prüfsummen, wird nicht gespeichert, und jede Seite nennt ihn unvollständig. Er ist keine rechtliche Bewertung und keine Konformitätserklärung.',
  ],
  wrFormat: ['Format', 'Format', 'Format'],
  wrFormatPdf: ['PDF', 'PDF', 'PDF'],
  wrFormatJson: ['JSON', 'JSON', 'JSON'],
  wrFormatCsv: ['CSV', 'CSV', 'CSV'],
  wrDownload: ['Download working report', 'Pobierz raport roboczy', 'Arbeitsbericht herunterladen'],
  wrScopeFiltered: [
    'The report covers the packaging and the rule set in the filters above.',
    'Raport obejmuje opakowanie i regułę wpisane w filtrach powyżej.',
    'Der Bericht umfasst die Verpackung und die Regel aus den Filtern oben.',
  ],
  wrScopeAll: ['The report covers all packaging records and all rules.', 'Raport obejmuje wszystkie opakowania i wszystkie reguły.', 'Der Bericht umfasst alle Verpackungen und alle Regeln.'],
  wrBusy: ['Making the report.', 'Powstaje raport.', 'Der Bericht wird erstellt.'],
  wrFailed: [
    'The working report could not be made. Try again in a moment.',
    'Nie udało się utworzyć raportu roboczego. Spróbuj za chwilę.',
    'Der Arbeitsbericht konnte nicht erstellt werden. Versuchen Sie es gleich erneut.',
  ],
  wrTooLarge: [
    'The report would be too large. Select fewer packaging records or one rule.',
    'Raport byłby zbyt duży. Wybierz mniej opakowań albo jedną regułę.',
    'Der Bericht wäre zu groß. Wählen Sie weniger Verpackungen oder eine Regel.',
  ],
  wrOffered: [
    'You can still download the working report: it shows what is missing.',
    'Nadal możesz pobrać raport roboczy: pokazuje, czego brakuje.',
    'Sie können weiterhin den Arbeitsbericht herunterladen: er zeigt, was fehlt.',
  ],
};

const INDEX = { en: 0, pl: 1, de: 2 };

export const workingReportCopy = Object.fromEntries(
  Object.keys(INDEX).map((locale) => [
    locale,
    Object.fromEntries(Object.entries(ROWS).map(([key, texts]) => [key, texts[INDEX[locale]]])),
  ]),
);

export const workingReportCopyKeys = Object.freeze(Object.keys(ROWS));
