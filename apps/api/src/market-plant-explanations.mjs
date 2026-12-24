// SPDX-License-Identifier: Apache-2.0
//
// Explanation texts (EN, PL, DE) of the rules about a packaging on one market (Articles 25, 9(1) and 26(1)) and of the rules about a plant in a year
// (Article 7(1) and 7(2)). Merged into `ruleExplanations` by `rule-explanations.mjs`.
//
// Each sentence says what the recorded data shows for the one market or the one plant and year; none says that anything IS or IS NOT compliant.
// `pass` is the sentence for a check that holds, `fail` for a check that is recorded as not holding. UNKNOWN has no sentence of its own: it is a
// missing input, named next to the result.

const entry = (enPass, enFail, plPass, plFail, dePass, deFail) => ({
  en: { pass: enPass, fail: enFail },
  pl: { pass: plPass, fail: plFail },
  de: { pass: dePass, fail: deFail },
});

const CATEGORY = Object.freeze({
  contact_sensitive_pet: {
    en: 'contact-sensitive packaging made from PET as the major component', pl: 'opakowania wrażliwe na kontakt z PET jako głównym składnikiem', de: 'kontaktempfindliche Verpackung mit PET als Hauptbestandteil', point: '(a)',
  },
  contact_sensitive_other_plastic: {
    en: 'contact-sensitive packaging made from plastic other than PET', pl: 'opakowania wrażliwe na kontakt z tworzyw innych niż PET', de: 'kontaktempfindliche Verpackung aus anderem Kunststoff als PET', point: '(b)',
  },
  single_use_plastic_beverage_bottle: {
    en: 'single-use plastic beverage bottles', pl: 'jednorazowe plastikowe butelki na napoje', de: 'Einweg-Getränkeflaschen aus Kunststoff', point: '(c)',
  },
  other_plastic: {
    en: 'other plastic packaging', pl: 'pozostałe opakowania z tworzyw sztucznych', de: 'sonstige Kunststoffverpackungen', point: '(d)',
  },
});

const plantYear = (slug, paragraph) => {
  const c = CATEGORY[slug];
  const ref = { en: `Article 7(${paragraph}), point ${c.point}`, pl: `art. 7 ust. ${paragraph} lit. ${c.point.slice(1, -1)}`, de: `Artikel 7 Absatz ${paragraph} Buchstabe ${c.point.slice(1, -1)}` };
  return entry(
    `The lowest recorded average recycled share of the plastic in ${c.en}, for this plant in this calendar year, reaches the minimum (${ref.en}). The figure is the working calculation of the product, not the method of the implementing act of Article 7(8).`,
    `The lowest recorded average recycled share of the plastic in ${c.en}, for this plant in this calendar year, is below the minimum (${ref.en}). The figure is the working calculation of the product, not the method of the implementing act of Article 7(8); the packagings of the plant that make it up are listed with the result.`,
    `Najniższa zapisana średnia zawartość tworzywa z recyklingu w ${c.pl}, dla tego zakładu w tym roku kalendarzowym, osiąga wymagane minimum (${ref.pl}). Wartość jest obliczeniem roboczym produktu, nie metodą aktu wykonawczego z art. 7 ust. 8.`,
    `Najniższa zapisana średnia zawartość tworzywa z recyklingu w ${c.pl}, dla tego zakładu w tym roku kalendarzowym, jest niższa od wymaganego minimum (${ref.pl}). Wartość jest obliczeniem roboczym produktu, nie metodą aktu wykonawczego z art. 7 ust. 8; opakowania zakładu, z których się składa, wymieniono przy wyniku.`,
    `Der niedrigste erfasste durchschnittliche Rezyklatanteil des Kunststoffs bei ${c.de} erreicht für dieses Werk in diesem Kalenderjahr den Mindestwert (${ref.de}). Der Wert ist die Arbeitsberechnung des Produkts, nicht die Methode des Durchführungsrechtsakts nach Artikel 7 Absatz 8.`,
    `Der niedrigste erfasste durchschnittliche Rezyklatanteil des Kunststoffs bei ${c.de} liegt für dieses Werk in diesem Kalenderjahr unter dem Mindestwert (${ref.de}). Der Wert ist die Arbeitsberechnung des Produkts, nicht die Methode des Durchführungsrechtsakts nach Artikel 7 Absatz 8; die zugrunde liegenden Verpackungen des Werks sind beim Ergebnis aufgeführt.`,
  );
};


// The rules about a producer in one Member State (and one calendar year): the sentence speaks of this State, this year and this producer, where the
// sentence of the same Article for a packaging speaks of every State. The key of such a rule ends in `.subject`.
export const PRODUCER_SUBJECT_EXPLANATIONS = Object.freeze({
  'assessment.epr.a44.registration_recorded.subject': entry(
    'A producer registration is recorded for this producer in this Member State of first making available (Article 44).',
    'This producer has no registration recorded in this Member State of first making available (Article 44). Another Member State is judged on its own.',
    'Dla tego producenta w tym państwie członkowskim pierwszego udostępnienia zapisano rejestrację producenta (art. 44).',
    'Ten producent nie ma zapisanej rejestracji w tym państwie członkowskim pierwszego udostępnienia (art. 44). Inne państwo członkowskie jest oceniane osobno.',
    'Für diesen Hersteller ist in diesem Mitgliedstaat der erstmaligen Bereitstellung eine Registrierung erfasst (Artikel 44).',
    'Dieser Hersteller hat in diesem Mitgliedstaat der erstmaligen Bereitstellung keine erfasste Registrierung (Artikel 44). Ein anderer Mitgliedstaat wird für sich bewertet.',
  ),
  'assessment.epr.a44_2.application_filed.subject': entry(
    'In this Member State of first making available, whose register works, this producer has stated that it applied for registration or is registered (Article 44(2)).',
    'In this Member State of first making available, whose register works, this producer has stated that it has not applied for registration (Article 44(2)). Another Member State is judged on its own.',
    'W tym państwie członkowskim pierwszego udostępnienia, w którym rejestr działa, ten producent oświadczył, że złożył wniosek o rejestrację albo jest zarejestrowany (art. 44 ust. 2).',
    'W tym państwie członkowskim pierwszego udostępnienia, w którym rejestr działa, ten producent oświadczył, że nie złożył wniosku o rejestrację (art. 44 ust. 2). Inne państwo członkowskie jest oceniane osobno.',
    'In diesem Mitgliedstaat der erstmaligen Bereitstellung, dessen Register arbeitet, hat dieser Hersteller erklärt, die Registrierung beantragt zu haben oder registriert zu sein (Artikel 44 Absatz 2).',
    'In diesem Mitgliedstaat der erstmaligen Bereitstellung, dessen Register arbeitet, hat dieser Hersteller erklärt, die Registrierung nicht beantragt zu haben (Artikel 44 Absatz 2). Ein anderer Mitgliedstaat wird für sich bewertet.',
  ),
  'assessment.epr.a44_4.registered_before_availability.subject': entry(
    'In this Member State, whose register works, the registration of this producer is recorded on or before the day the packaging was first made available there (Article 44(4)).',
    'In this Member State, whose register works, a packaging of this producer was first made available before the recorded registration day, or the producer is recorded as not registered (Article 44(4)). Another Member State is judged on its own.',
    'W tym państwie członkowskim, w którym rejestr działa, rejestrację tego producenta zapisano w dniu pierwszego udostępnienia opakowania lub przed tym dniem (art. 44 ust. 4).',
    'W tym państwie członkowskim, w którym rejestr działa, opakowanie tego producenta udostępniono po raz pierwszy przed zapisanym dniem rejestracji albo producent jest zapisany jako niezarejestrowany (art. 44 ust. 4). Inne państwo członkowskie jest oceniane osobno.',
    'In diesem Mitgliedstaat, dessen Register arbeitet, ist die Registrierung dieses Herstellers am Tag der erstmaligen Bereitstellung der Verpackung oder davor erfasst (Artikel 44 Absatz 4).',
    'In diesem Mitgliedstaat, dessen Register arbeitet, wurde eine Verpackung dieses Herstellers vor dem erfassten Registrierungstag erstmals bereitgestellt, oder der Hersteller ist als nicht registriert erfasst (Artikel 44 Absatz 4). Ein anderer Mitgliedstaat wird für sich bewertet.',
  ),
  'assessment.epr.a44_5.application_information_complete.subject': entry(
    'The information that Annex IX Part A lists for the application of this producer in this Member State is recorded (Article 44(5)).',
    'Information that Annex IX Part A lists for the application of this producer in this Member State is recorded as missing (Article 44(5)); the product treats a missing item as a gap to complete, not as a finding.',
    'Informacje, które część A załącznika IX wymienia dla wniosku tego producenta w tym państwie członkowskim, zapisano (art. 44 ust. 5).',
    'Informacje wymienione w części A załącznika IX dla wniosku tego producenta w tym państwie członkowskim zapisano jako brakujące (art. 44 ust. 5); produkt traktuje brak pozycji jako lukę do uzupełnienia, nie jako ustalenie.',
    'Die Angaben, die Anhang IX Teil A für den Antrag dieses Herstellers in diesem Mitgliedstaat nennt, sind erfasst (Artikel 44 Absatz 5).',
    'Angaben, die Anhang IX Teil A für den Antrag dieses Herstellers in diesem Mitgliedstaat nennt, sind als fehlend erfasst (Artikel 44 Absatz 5); das Produkt behandelt eine fehlende Angabe als zu ergänzende Lücke, nicht als Feststellung.',
  ),
  'assessment.epr.a44_7.annual_report_submitted.subject': entry(
    'For this calendar year, whose reporting day of 1 June has passed, a submitted annual report of this producer in this Member State is recorded on or before that day (Article 44(7)).',
    'For this calendar year, whose reporting day of 1 June has passed, the annual report of this producer in this Member State is recorded as submitted later or as not submitted (Article 44(7)). Another year is judged on its own.',
    'Dla tego roku kalendarzowego, w którym minął termin sprawozdawczy 1 czerwca, zapisano złożone sprawozdanie roczne tego producenta w tym państwie członkowskim w tym dniu lub przed nim (art. 44 ust. 7).',
    'Dla tego roku kalendarzowego, w którym minął termin sprawozdawczy 1 czerwca, sprawozdanie roczne tego producenta w tym państwie członkowskim zapisano jako złożone później albo jako niezłożone (art. 44 ust. 7). Inny rok jest oceniany osobno.',
    'Für dieses Kalenderjahr, dessen Meldetag 1. Juni verstrichen ist, ist ein eingereichter Jahresbericht dieses Herstellers in diesem Mitgliedstaat am oder vor diesem Tag erfasst (Artikel 44 Absatz 7).',
    'Für dieses Kalenderjahr, dessen Meldetag 1. Juni verstrichen ist, ist der Jahresbericht dieses Herstellers in diesem Mitgliedstaat als später eingereicht oder als nicht eingereicht erfasst (Artikel 44 Absatz 7). Ein anderes Jahr wird für sich bewertet.',
  ),
  'assessment.k1.epr_authorisation.applied_for.subject': entry(
    'This producer, which fulfils its extended producer responsibility individually in this Member State, states that it has applied for the authorisation, or holds it (Article 47(1)).',
    'This producer, which fulfils its extended producer responsibility individually in this Member State, states that it has not applied for the authorisation (Article 47(1)). Another Member State is judged on its own.',
    'Ten producent, który realizuje rozszerzoną odpowiedzialność producenta indywidualnie w tym państwie członkowskim, oświadcza, że złożył wniosek o zezwolenie albo je posiada (art. 47 ust. 1).',
    'Ten producent, który realizuje rozszerzoną odpowiedzialność producenta indywidualnie w tym państwie członkowskim, oświadcza, że nie złożył wniosku o zezwolenie (art. 47 ust. 1). Inne państwo członkowskie jest oceniane osobno.',
    'Dieser Hersteller, der seine erweiterte Herstellerverantwortung in diesem Mitgliedstaat individuell erfüllt, erklärt, dass er die Genehmigung beantragt hat oder besitzt (Artikel 47 Absatz 1).',
    'Dieser Hersteller, der seine erweiterte Herstellerverantwortung in diesem Mitgliedstaat individuell erfüllt, erklärt, dass er die Genehmigung nicht beantragt hat (Artikel 47 Absatz 1). Ein anderer Mitgliedstaat wird für sich bewertet.',
  ),
});

export const MARKET_PLANT_RULE_EXPLANATIONS = Object.freeze({
  'assessment.k1.prohibited_formats.market_covered': entry(
    'The packaging is not recorded in a format listed in Annex V, or a derogation shown to be in force in this Member State covers the format on the assessment date (Article 25(1), Annex V).',
    'The packaging is recorded in a format listed in Annex V and no derogation shown to be in force in this Member State covers it on the assessment date (Article 25(1), Annex V). Another Member State is judged on its own.',
    'Opakowanie nie jest zapisane w formacie wymienionym w załączniku V albo odstępstwo wykazane jako obowiązujące w tym państwie członkowskim obejmuje format w dniu oceny (art. 25 ust. 1, załącznik V).',
    'Opakowanie jest zapisane w formacie wymienionym w załączniku V i żadne odstępstwo wykazane jako obowiązujące w tym państwie członkowskim nie obejmuje go w dniu oceny (art. 25 ust. 1, załącznik V). Inne państwo członkowskie jest oceniane osobno.',
    'Die Verpackung ist nicht in einem in Anhang V aufgeführten Format erfasst, oder eine als geltend nachgewiesene Ausnahme in diesem Mitgliedstaat deckt das Format am Bewertungstag ab (Artikel 25 Absatz 1, Anhang V).',
    'Die Verpackung ist in einem in Anhang V aufgeführten Format erfasst, und keine als geltend nachgewiesene Ausnahme in diesem Mitgliedstaat deckt sie am Bewertungstag ab (Artikel 25 Absatz 1, Anhang V). Ein anderer Mitgliedstaat wird für sich bewertet.',
  ),
  'assessment.prepared.compostability.home.market': entry(
    'No statement of "not compatible" with the home-composting standards is recorded for the packaging in this Member State, which is recorded as requiring it (Article 9(1)).',
    'The packaging is recorded as not compatible with the home-composting standards in this Member State, which is recorded as requiring it (Article 9(1)). Another Member State is judged on its own.',
    'Dla opakowania nie zapisano w tym państwie członkowskim, które wymaga kompostowania domowego, oświadczenia o braku zgodności z normami kompostowania domowego (art. 9 ust. 1).',
    'Opakowanie jest zapisane jako niezgodne z normami kompostowania domowego w tym państwie członkowskim, które wymaga kompostowania domowego (art. 9 ust. 1). Inne państwo członkowskie jest oceniane osobno.',
    'Für die Verpackung ist in diesem Mitgliedstaat, der die Heimkompostierung verlangt, keine Erklärung der fehlenden Vereinbarkeit mit den Normen zur Heimkompostierung erfasst (Artikel 9 Absatz 1).',
    'Die Verpackung ist in diesem Mitgliedstaat, der die Heimkompostierung verlangt, als nicht mit den Normen zur Heimkompostierung vereinbar erfasst (Artikel 9 Absatz 1). Ein anderer Mitgliedstaat wird für sich bewertet.',
  ),
  'assessment.k1.reuse_system.market_covered': entry(
    'For this Member State the operator states a system with a collection incentive, or the use of an existing system (Article 26(1)).',
    'For this Member State the operator states neither a system with a collection incentive nor the use of an existing system (Article 26(1)). Another Member State is judged on its own.',
    'Dla tego państwa członkowskiego operator wskazuje system z bodźcem do zbiórki albo korzystanie z istniejącego systemu (art. 26 ust. 1).',
    'Dla tego państwa członkowskiego operator nie wskazuje ani systemu z bodźcem do zbiórki, ani korzystania z istniejącego systemu (art. 26 ust. 1). Inne państwo członkowskie jest oceniane osobno.',
    'Für diesen Mitgliedstaat gibt der Wirtschaftsakteur ein System mit Sammelanreiz oder die Nutzung eines bestehenden Systems an (Artikel 26 Absatz 1).',
    'Für diesen Mitgliedstaat gibt der Wirtschaftsakteur weder ein System mit Sammelanreiz noch die Nutzung eines bestehenden Systems an (Artikel 26 Absatz 1). Ein anderer Mitgliedstaat wird für sich bewertet.',
  ),
  ...Object.fromEntries(Object.keys(CATEGORY).flatMap((slug) => [
    [`assessment.prepared.recycled_content.plant_year.2030.${slug}`, plantYear(slug, 1)],
    [`assessment.prepared.recycled_content.plant_year.2040.${slug}`, plantYear(slug, 2)],
  ])),
});
