// User-facing texts (EN, PL, DE) of migrations 093 to 096: the error codes of the registers, the explanation of each rule of
// `docs/examples/fragments/ppwr-prepared-acts.json`, and the labels of the inputs those rules read. German regulatory wording is
// part of the product's pending human review (REQUIRES HUMAN DE REGULATORY REVIEW).
//
// Wiring (the shared files are not changed by this module): `error-messages.mjs` appends `PREPARED_ACTS_REGISTER_PREFIXES` to
// `REGISTER_PREFIXES` and merges `PREPARED_ACTS_ERROR_MESSAGES[locale]`; `rule-explanations.mjs` merges
// `PREPARED_ACTS_RULE_EXPLANATIONS`; `input-labels.mjs` merges `PREPARED_ACTS_INPUT_LABELS`.
//
// Each rule explanation says what the recorded data shows; none says that a packaging IS or IS NOT compliant.

import { RECYCLED_CONTENT_MINIMA } from '../../../packages/packaging-master/src/plant-average.mjs';

export const PREPARED_ACTS_REGISTER_PREFIXES = Object.freeze([
  'ART91_FORMAT', 'INDUSTRIAL_COMPOSTABILITY', 'HOME_COMPOSTABILITY', 'HOME_COMPOSTING_REQUIREMENT', 'MANUFACTURING_PLANT', 'PLANT_PRODUCTION',
  'COMPONENT_KIND', 'RECYCLED_ORIGIN', 'TRANSPORT_ANNUAL_UNITS', 'BEVERAGE_SALES', 'FINAL_DISTRIBUTOR_FACT', 'ACT_ASSESSMENT',
]);

export const PREPARED_ACTS_ERROR_MESSAGES = Object.freeze({
  en: {
    MANUFACTURING_PLANT_PLANT_CODE_TAKEN: 'This plant code names a plant of another operator in this tenant. Plant codes are unique per tenant.',
    PLANT_PRODUCTION_PLANT_NOT_FOUND: 'Field "plantCode" names no manufacturing plant of this tenant. The plant is recorded first.',
    ACT_ASSESSMENT_ACT_NOT_ADOPTED: 'Field "actId" names an act that is not in the dictionary of adopted acts. No criterion exists to assess against, so no assessment can be recorded yet.',
    ACT_ASSESSMENT_ACT_PROVISION_MISMATCH: 'Field "actId" names an act that does not supply the criterion of the provision named in the request.',
  },
  pl: {
    MANUFACTURING_PLANT_PLANT_CODE_TAKEN: 'Ten kod zakładu oznacza zakład innego podmiotu w tym najemcy. Kody zakładów są unikalne w obrębie najemcy.',
    PLANT_PRODUCTION_PLANT_NOT_FOUND: 'Pole „plantCode” nie wskazuje żadnego zakładu produkcyjnego tego najemcy. Najpierw zapisz zakład.',
    ACT_ASSESSMENT_ACT_NOT_ADOPTED: 'Pole „actId” wskazuje akt, którego nie ma w słowniku przyjętych aktów. Nie istnieje kryterium, względem którego można oceniać, więc nie można jeszcze zapisać oceny.',
    ACT_ASSESSMENT_ACT_PROVISION_MISMATCH: 'Pole „actId” wskazuje akt, który nie dostarcza kryterium dla przepisu podanego w żądaniu.',
  },
  de: {
    MANUFACTURING_PLANT_PLANT_CODE_TAKEN: 'Dieser Werkscode bezeichnet ein Werk eines anderen Akteurs in diesem Mandanten. Werkscodes sind je Mandant eindeutig.',
    PLANT_PRODUCTION_PLANT_NOT_FOUND: 'Das Feld „plantCode” bezeichnet kein Produktionswerk dieses Mandanten. Das Werk wird zuerst erfasst.',
    ACT_ASSESSMENT_ACT_NOT_ADOPTED: 'Das Feld „actId” bezeichnet einen Rechtsakt, der nicht im Verzeichnis der erlassenen Rechtsakte steht. Es gibt kein Kriterium, gegen das bewertet werden könnte; eine Bewertung kann daher noch nicht erfasst werden.',
    ACT_ASSESSMENT_ACT_PROVISION_MISMATCH: 'Das Feld „actId” bezeichnet einen Rechtsakt, der das Kriterium der in der Anfrage genannten Vorschrift nicht liefert.',
  },
});

const entry = (enPass, enFail, plPass, plFail, dePass, deFail) => ({ en: { pass: enPass, fail: enFail }, pl: { pass: plPass, fail: plFail }, de: { pass: dePass, fail: deFail } });

const CATEGORY_TEXT = {
  contact_sensitive_pet: { point: 'a', en: 'contact-sensitive packaging made from PET as the major component', pl: 'opakowania wrażliwego na kontakt wykonanego głównie z PET', de: 'kontaktsensible Verpackung mit PET als Hauptbestandteil' },
  contact_sensitive_other_plastic: { point: 'b', en: 'contact-sensitive packaging made from plastic other than PET', pl: 'opakowania wrażliwego na kontakt wykonanego z tworzywa innego niż PET', de: 'kontaktsensible Verpackung aus einem anderen Kunststoff als PET' },
  single_use_plastic_beverage_bottle: { point: 'c', en: 'a single-use plastic beverage bottle', pl: 'jednorazowej plastikowej butelki na napoje', de: 'eine Einweg-Getränkeflasche aus Kunststoff' },
  other_plastic: { point: 'd', en: 'plastic packaging in the remaining category', pl: 'opakowania z tworzywa w pozostałej kategorii', de: 'Kunststoffverpackung der übrigen Kategorie' },
};

const recycled = {};
for (const [paragraph, year, ref] of [['art_7_1', '2030', { en: 'Article 7(1)', pl: 'art. 7 ust. 1', de: 'Artikel 7 Absatz 1' }], ['art_7_2', '2040', { en: 'Article 7(2)', pl: 'art. 7 ust. 2', de: 'Artikel 7 Absatz 2' }]]) {
  for (const [category, text] of Object.entries(CATEGORY_TEXT)) {
    const percent = RECYCLED_CONTENT_MINIMA[paragraph][category].percent;
    recycled[`assessment.prepared.recycled_content.${year}.${category}`] = entry(
      `The lowest average recycled content per manufacturing plant and year recorded for ${text.en} is at least ${percent} % (${ref.en}, point (${text.point})). It is a working calculation weighted by plastic mass and pieces made, not the methodology of Article 7(8), which does not exist yet.`,
      `The lowest average recycled content per manufacturing plant and year recorded for ${text.en} is below ${percent} % (${ref.en}, point (${text.point})). It is a working calculation weighted by plastic mass and pieces made, not the methodology of Article 7(8), which does not exist yet.`,
      `Najniższa zapisana średnia zawartość materiału z recyklingu na zakład produkcyjny i rok dla ${text.pl} wynosi co najmniej ${percent} % (${ref.pl} lit. ${text.point}). To obliczenie robocze ważone masą tworzywa i liczbą wyprodukowanych sztuk, a nie metodyka z art. 7 ust. 8, która jeszcze nie istnieje.`,
      `Najniższa zapisana średnia zawartość materiału z recyklingu na zakład produkcyjny i rok dla ${text.pl} wynosi poniżej ${percent} % (${ref.pl} lit. ${text.point}). To obliczenie robocze ważone masą tworzywa i liczbą wyprodukowanych sztuk, a nie metodyka z art. 7 ust. 8, która jeszcze nie istnieje.`,
      `Der niedrigste erfasste durchschnittliche Rezyklatanteil je Produktionswerk und Jahr beträgt bei ${text.de} mindestens ${percent} % (${ref.de} Buchstabe ${text.point}). Es ist eine mit Kunststoffmasse und Stückzahl gewichtete Arbeitsrechnung, nicht die Methode nach Artikel 7 Absatz 8, die es noch nicht gibt.`,
      `Der niedrigste erfasste durchschnittliche Rezyklatanteil je Produktionswerk und Jahr beträgt bei ${text.de} weniger als ${percent} % (${ref.de} Buchstabe ${text.point}). Es ist eine mit Kunststoffmasse und Stückzahl gewichtete Arbeitsrechnung, nicht die Methode nach Artikel 7 Absatz 8, die es noch nicht gibt.`,
    );
  }
}

export const PREPARED_ACTS_RULE_EXPLANATIONS = Object.freeze({
  'assessment.prepared.compostability.industrial': entry(
    'For this packaging of Article 9(1) the operator states compatibility with the standard for composting in industrially controlled conditions, names the standard and cites a file that counts as evidence.',
    'For this packaging of Article 9(1) the operator records that it is not compatible with the standard for composting in industrially controlled conditions.',
    'Dla tego opakowania z art. 9 ust. 1 podmiot oświadcza spełnienie normy dotyczącej kompostowania w przemysłowo kontrolowanych warunkach, podaje nazwę normy i wskazuje plik, który liczy się jako dowód.',
    'Dla tego opakowania z art. 9 ust. 1 podmiot zapisał, że nie spełnia ono normy dotyczącej kompostowania w przemysłowo kontrolowanych warunkach.',
    'Für diese Verpackung nach Artikel 9 Absatz 1 erklärt der Akteur die Vereinbarkeit mit der Norm für die Kompostierung unter industriell kontrollierten Bedingungen, nennt die Norm und verweist auf eine als Nachweis zählende Datei.',
    'Für diese Verpackung nach Artikel 9 Absatz 1 hat der Akteur erfasst, dass sie mit der Norm für die Kompostierung unter industriell kontrollierten Bedingungen nicht vereinbar ist.',
  ),
  'assessment.prepared.compostability.home': entry(
    'No Member State that requires home composting has a recorded statement of "not compatible" for this packaging of Article 9(1).',
    'At least one Member State that requires home composting has a recorded statement of "not compatible" for this packaging of Article 9(1).',
    'Żadne państwo członkowskie wymagające kompostowania domowego nie ma zapisanego oświadczenia „nie spełnia normy” dla tego opakowania z art. 9 ust. 1.',
    'Co najmniej jedno państwo członkowskie wymagające kompostowania domowego ma zapisane oświadczenie „nie spełnia normy” dla tego opakowania z art. 9 ust. 1.',
    'Für keinen Mitgliedstaat, der die Heimkompostierung verlangt, liegt für diese Verpackung nach Artikel 9 Absatz 1 eine erfasste Erklärung „nicht vereinbar” vor.',
    'Für mindestens einen Mitgliedstaat, der die Heimkompostierung verlangt, liegt für diese Verpackung nach Artikel 9 Absatz 1 eine erfasste Erklärung „nicht vereinbar” vor.',
  ),
  'assessment.prepared.compostability.documentation': entry(
    'The technical information records every element of Article 9(4) for this packaging: the format, the industrial result with the standard and a file, and for each market that requires it the home-composting result with the standard and a file.',
    'An element of Article 9(4) is missing from the technical information of this packaging; the list of missing elements is in the result.',
    'Informacje techniczne zawierają wszystkie elementy z art. 9 ust. 4 dla tego opakowania: format, wynik dla kompostowania przemysłowego z normą i plikiem oraz dla każdego rynku, który tego wymaga, wynik dla kompostowania domowego z normą i plikiem.',
    'W informacjach technicznych tego opakowania brakuje elementu z art. 9 ust. 4; lista brakujących elementów jest w wyniku.',
    'Die technischen Informationen enthalten für diese Verpackung alle Elemente nach Artikel 9 Absatz 4: das Format, das Ergebnis der industriellen Kompostierung mit Norm und Datei sowie für jeden Markt, der sie verlangt, das Ergebnis der Heimkompostierung mit Norm und Datei.',
    'In den technischen Informationen dieser Verpackung fehlt ein Element nach Artikel 9 Absatz 4; die Liste der fehlenden Elemente steht im Ergebnis.',
  ),
  ...recycled,
});

const l = (en, pl, de) => ({ en, pl, de });
export const PREPARED_ACTS_INPUT_LABELS = Object.freeze({
  'derived.art91FormatApplies': l('Format of Article 9(1): the packaging is a tea, coffee or beverage bag or soft single-serve unit, or a sticky label on fruit and vegetables, or neither', 'Format z art. 9 ust. 1: opakowanie jest torebką na herbatę, kawę lub napój albo miękką jednodawkową jednostką, albo naklejką na owocach i warzywach, albo żadnym z nich', 'Format nach Artikel 9 Absatz 1: Beutel für Tee, Kaffee oder Getränke, weiche Einzelportionseinheit oder Klebeetikett auf Obst und Gemüse, oder keines davon'),
  'derived.industrialCompostingCompatibilityStated': l('Industrial composting: statement of compatibility, name of the standard and a file (Article 9(1))', 'Kompostowanie przemysłowe: oświadczenie o spełnieniu normy, nazwa normy i plik (art. 9 ust. 1)', 'Industrielle Kompostierung: Erklärung der Vereinbarkeit, Name der Norm und Datei (Artikel 9 Absatz 1)'),
  'derived.homeCompostingRequiredMarketCount': l('Home composting: for each market of the packaging, whether the Member State requires it (Article 9(1))', 'Kompostowanie domowe: dla każdego rynku opakowania, czy państwo członkowskie tego wymaga (art. 9 ust. 1)', 'Heimkompostierung: für jeden Markt der Verpackung, ob der Mitgliedstaat sie verlangt (Artikel 9 Absatz 1)'),
  'derived.homeCompostingIncompatibleMarketCount': l('Home composting: for each market that requires it, the statement of compatibility, the standard and a file (Article 9(1))', 'Kompostowanie domowe: dla każdego rynku, który tego wymaga, oświadczenie o spełnieniu normy, norma i plik (art. 9 ust. 1)', 'Heimkompostierung: für jeden Markt, der sie verlangt, Erklärung der Vereinbarkeit, Norm und Datei (Artikel 9 Absatz 1)'),
  'derived.compostabilityDocumentationComplete': l('Technical information on compostability: every element recorded (Article 9(4))', 'Informacje techniczne o kompostowalności: każdy element zapisany (art. 9 ust. 4)', 'Technische Informationen zur Kompostierbarkeit: jedes Element erfasst (Artikel 9 Absatz 4)'),
  'derived.recycledContentActDateReached71': l('Implementing act of Article 7(8): entered into force, and the date of Article 7(1) reached', 'Akt wykonawczy z art. 7 ust. 8: wszedł w życie i nastąpiła data z art. 7 ust. 1', 'Durchführungsrechtsakt nach Artikel 7 Absatz 8: in Kraft getreten und Datum nach Artikel 7 Absatz 1 erreicht'),
  'derived.recycledContentActDateReached72': l('Implementing act of Article 7(8): entered into force, and the date of Article 7(11) reached', 'Akt wykonawczy z art. 7 ust. 8: wszedł w życie i nastąpiła data z art. 7 ust. 11', 'Durchführungsrechtsakt nach Artikel 7 Absatz 8: in Kraft getreten und Datum nach Artikel 7 Absatz 11 erreicht'),
  'derived.recycledContentPlantYearAverageLowest': l('Recycled content per manufacturing plant and year: the plants that made the packaging, the pieces made per year and a computable mass for every packaging of each plant (Article 7(1), 7(2))', 'Zawartość materiału z recyklingu na zakład produkcyjny i rok: zakłady, które wyprodukowały opakowanie, liczba sztuk na rok i możliwa do obliczenia masa każdego opakowania zakładu (art. 7 ust. 1 i 2)', 'Rezyklatanteil je Produktionswerk und Jahr: die Werke, die die Verpackung hergestellt haben, die Stückzahl je Jahr und eine berechenbare Masse jeder Verpackung des Werks (Artikel 7 Absätze 1 und 2)'),
  'derived.recycledContentPlantYearAverageLowest72': l('Recycled content per manufacturing plant and year: the plants that made the packaging, the pieces made per year and a computable mass for every packaging of each plant (Article 7(1), 7(2))', 'Zawartość materiału z recyklingu na zakład produkcyjny i rok: zakłady, które wyprodukowały opakowanie, liczba sztuk na rok i możliwa do obliczenia masa każdego opakowania zakładu (art. 7 ust. 1 i 2)', 'Rezyklatanteil je Produktionswerk und Jahr: die Werke, die die Verpackung hergestellt haben, die Stückzahl je Jahr und eine berechenbare Masse jeder Verpackung des Werks (Artikel 7 Absätze 1 und 2)'),
});
