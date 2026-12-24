// SPDX-License-Identifier: Apache-2.0
//
// The guide section for the sample portfolio read by the four demonstration rules, in English, Polish and German. The figures come
// from `demo-figures.js`; the sentences are the only thing written here.

import { FOUR_RULES } from './demo-figures.js';

const p = (text) => ({ kind: 'p', text });
const ul = (items) => ({ kind: 'ul', items });
const h = (text) => ({ kind: 'h', text });
const line = (counts) => `${counts.PASS} PASS, ${counts.FAIL} FAIL, ${counts.UNKNOWN} UNKNOWN, ${counts.NOT_APPLICABLE} NOT APPLICABLE`;
const WAY = {
  en: { remediate: 'Remediate the gap on the gaps step and enter the recycled content', masterData: 'Data exchange, Update master data: correct the figures', materials: 'Data exchange, Update master data: import the material correction file acme-correction-materials.json and confirm the decision' },
  pl: { remediate: 'Działanie naprawcze do luki w kroku luk, z podaniem zawartości recyklatu', masterData: 'Wymiana danych, Aktualizacja danych podstawowych: popraw wartości', materials: 'Wymiana danych, Aktualizacja danych podstawowych: zaimportuj plik poprawki materiałów acme-correction-materials.json i potwierdź decyzję' },
  de: { remediate: 'Lücke im Schritt Lücken beheben und den Rezyklatanteil angeben', masterData: 'Datenaustausch, Stammdaten aktualisieren: Werte korrigieren', materials: 'Datenaustausch, Stammdaten aktualisieren: Korrekturdatei für Materialien acme-correction-materials.json importieren und die Entscheidung bestätigen' },
};
const gapLines = (locale) => FOUR_RULES.gaps.map((gap) => `${gap.id}, ${gap.rule}: ${WAY[locale][gap.way]} (${gap.value}).`);

export function fourRulesBlocks(locale) {
  const n = FOUR_RULES.gaps.length;
  if (locale === 'pl') {
    return [
      h('Ten sam zbiór na czterech regułach demonstracyjnych'),
      p(`Zbiór ACME niesie też wartości, które czytają cztery reguły z docs/examples/demonstration-rule-package.json: masę każdego opakowania, objętości opakowań zbiorczych, transportowych i e-commerce oraz status tworzywa i udział recyklatu każdego materiału. Reguły i progi są fikcyjne i nie są oceną prawną. Ta ścieżka prowadzi od czystego środowiska do dokumentacji i da się ją przejść wyłącznie na ekranie.`),
      ul([
        'Zresetuj środowisko. Jako administrator najemcy wczytaj pakiet reguł demonstracyjnych: pobierz plik w sekcji Reguły i wybierz go w polu pliku.',
        `Jako Packaging Editor zaimportuj acme-import-valid.json (28 rekordów) i acme-import-supplemental.csv (4 rekordy): ${FOUR_RULES.records} opakowania.`,
        'Jako Evidence Contributor wgraj po jednej deklaracji zawartości recyklatu na dostawcę (cztery wgrania); jako Evidence Reviewer zatwierdź je po skanowaniu.',
        `Jako Compliance Manager uruchom ocenę: cztery reguły na ${FOUR_RULES.records} rekordach dają ${FOUR_RULES.results} wyników, czyli ${line(FOUR_RULES.first)}.`,
        `Spróbuj zamrozić przegląd. Odmowa wymienia, czego brakuje, i prowadzi odnośnikiem do każdej z ${n} otwartych luk (sześć rekordów).`,
        `Zamknij luki: przypisz właściciela, zapisz działanie naprawcze, oceń lukę ponownie. Masę i objętości poprawia się w Wymianie danych, w zakładce Aktualizacja danych podstawowych, w formularzu „Popraw rekordy opakowań tutaj”; aktualizacja wymaga decyzji człowieka i potwierdzenia zapisu. Jako Packaging Editor.`,
        `Po zamknięciu wszystkich luk wynik to ${line(FOUR_RULES.final)}. Zamroź przegląd, wygeneruj dokumentację i pobierz cztery artefakty.`,
      ]),
      p('Luki pierwszej oceny i sposób zamknięcia każdej:'),
      ul(gapLines('pl')),
      p('Wyniki NOT APPLICABLE nie zmieniają się: reguła nie dotyczy rodzaju opakowania i nie staje się PASS, gdy poprawia się coś innego. To jest kontrola danych przykładu względem testowych reguł, a nie stwierdzenie zgodności.'),
    ];
  }
  if (locale === 'de') {
    return [
      h('Derselbe Datensatz mit den vier Demonstrationsregeln'),
      p(`Der ACME-Datensatz trägt auch die Werte, die die vier Regeln aus docs/examples/demonstration-rule-package.json lesen: die Masse jeder Verpackung, die Volumen der Sammel-, Transport- und E-Commerce-Verpackungen sowie Kunststoffstatus und Rezyklatanteil jedes Materials. Regeln und Schwellen sind fiktiv und keine Rechtsbewertung. Dieser Weg führt von einer leeren Umgebung zum Dossier und lässt sich ausschließlich auf dem Bildschirm gehen.`),
      ul([
        'Umgebung zurücksetzen. Als Mandantenadministrator das Demonstrationsregelpaket laden: Datei im Abschnitt Regeln herunterladen und im Dateifeld wählen.',
        `Als Packaging Editor acme-import-valid.json (28 Datensätze) und acme-import-supplemental.csv (4 Datensätze) importieren: ${FOUR_RULES.records} Verpackungen.`,
        'Als Evidence Contributor je Lieferant eine Rezyklatanteil-Erklärung hochladen (vier Uploads); als Evidence Reviewer nach dem Scan freigeben.',
        `Als Compliance Manager die Bewertung starten: vier Regeln über ${FOUR_RULES.records} Datensätze ergeben ${FOUR_RULES.results} Ergebnisse, nämlich ${line(FOUR_RULES.first)}.`,
        `Das Einfrieren versuchen. Die Ablehnung nennt, was fehlt, und führt per Link zu jeder der ${n} offenen Lücken (sechs Datensätze).`,
        `Lücken schließen: Verantwortlichen zuweisen, Maßnahme erfassen, Lücke neu bewerten. Masse und Volumen werden im Datenaustausch im Reiter Stammdaten aktualisieren im Formular „Verpackungen hier korrigieren“ korrigiert; die Aktualisierung verlangt eine menschliche Entscheidung und die Bestätigung des Schreibens. Als Packaging Editor.`,
        `Nach dem Schließen aller Lücken lautet das Ergebnis ${line(FOUR_RULES.final)}. Einfrieren, Dossier erzeugen und die vier Artefakte herunterladen.`,
      ]),
      p('Die Lücken der ersten Bewertung und der Weg, jede zu schließen:'),
      ul(gapLines('de')),
      p('NOT APPLICABLE bleibt unverändert: Eine Regel, die für eine Verpackungsart nicht gilt, wird nicht zu PASS, wenn etwas anderes korrigiert wird. Das ist eine Prüfung der Beispieldaten gegen Testregeln, keine Aussage über Konformität.'),
    ];
  }
  return [
    h('The same portfolio against the four demonstration rules'),
    p(`The ACME sample also carries the figures the four rules of docs/examples/demonstration-rule-package.json read: the mass of every packaging record, the volumes of the grouped, transport and e-commerce records, and the plastic status and recycled share of every material. The rules and thresholds are fictional and are not a legal assessment. This path leads from a clean environment to a dossier and can be walked on the screen alone.`),
    ul([
      'Reset the environment. As tenant administrator load the demonstration rule package: download the file in the Rules section and choose it in the file picker.',
      `As Packaging Editor import acme-import-valid.json (28 records) and acme-import-supplemental.csv (4 records): ${FOUR_RULES.records} packaging records.`,
      'As Evidence Contributor upload one recycled-content declaration per supplier (four uploads); as Evidence Reviewer accept them after the scan.',
      `As Compliance Manager run the assessment: four rules over ${FOUR_RULES.records} records give ${FOUR_RULES.results} results, that is ${line(FOUR_RULES.first)}.`,
      `Try the freeze. The refusal names what is missing and links to each of the ${n} open gaps (six records).`,
      `Close the gaps: assign an owner, record the remediation, reassess the gap. Mass and volumes are corrected in Data exchange, on the Update master data tab, in the form "Correct packaging records here"; the update asks for a human decision and for the write to be confirmed. As Packaging Editor.`,
      `With every gap closed the result is ${line(FOUR_RULES.final)}. Freeze the review, generate the dossier and download the four artifacts.`,
    ]),
    p('The gaps of the first assessment and the way each is closed:'),
    ul(gapLines('en')),
    p('NOT APPLICABLE does not move: a rule that does not apply to a packaging type does not become PASS when something else is fixed. This is a check of the sample data against test rules, not a statement of conformity.'),
  ];
}
