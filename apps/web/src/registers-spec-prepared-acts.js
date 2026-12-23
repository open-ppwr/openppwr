// SPDX-License-Identifier: Apache-2.0
//
// Screens of the records behind migrations 093 to 096 (compostability, manufacturing plants and the pieces they made, the annual
// counts of the re-use targets, and the criteria that wait for a Commission act), in the format of `registers-spec.js`.
//
//   art91-formats                   which of the two formats of Article 9(1) a packaging is, or neither            - packaging
//   industrial-compostability       the industrial composting statement, the standard and the file (Article 9(1), 9(4)) - packaging
//   home-composting                 the home composting statement per Member State (Article 9(1))                   - packaging
//   home-composting-requirements    whether a Member State requires home composting (Article 9(1))                  - packaging
//   manufacturing-plants            a plant that makes packaging (Article 7(1))                                     - operator
//   plant-production                the pieces of a packaging a plant made in a year (Article 7(1))                  - packaging
//   transport-annual-units          pieces of transport packaging per year and target (Article 30(1))              - packaging
//   beverage-sales                  sales units or litres of beverages per year (Article 30(2))                     - operator
//   final-distributor-facts         whether the sales area was at most 100 m2 in a year (Article 29(10))            - operator
//   compostability, reuse-counts-transport, beverage-sales-totals, act-criteria   result screens (read only)
//
// A screen records what a person states. No screen shows a share of equivalent units (the definition is for the act of Article
// 30(3)), no screen offers a criterion that no act has set, and the screen of the act criteria has no form: the dictionary of
// adopted acts is empty, so nothing can be assessed yet.
//
// Wiring (the shared files are changed by the integration, not here): the entries of `PREPARED_ACTS_REGISTERS` are appended to
// `REGISTERS` in `registers-spec.js`, `PREPARED_ACTS_COPY` is spread into the rows of `registers-copy.js`, and
// `PREPARED_ACTS_INDEX` into `registers-index.js`. The component-scoped registers (kind and recycled origin of a component) have no
// screen: the screens know the scopes tenant, operator, packaging and re-use system.

export const ART_91_TARGETS = ['art_29_1', 'art_29_5'];
export const BEVERAGE_CLASSES = ['alcoholic', 'non_alcoholic'];
export const BEVERAGE_MEASURES = ['sales_units', 'volume_litres'];

const field = (name, type, options = {}) => ({ name, type, ...options });
const text = (name, options) => field(name, 'text', options);
const date = (name, options) => field(name, 'date', options);
const country = (name, options) => field(name, 'country', options);
const integer = (name, options) => field(name, 'integer', options);
const number = (name, options) => field(name, 'number', options);
const choice = (name, options_, options) => field(name, 'enum', { options: options_, ...options });
const tri = (name, options) => field(name, 'tri', options);
const supersedes = () => field('supersedesId', 'uuid', { hidden: true });
const evidence = () => ({ ...field('evidenceId', 'uuid'), type: 'evidenceFile' });
const col = (name, type = 'text', options = {}) => ({ name, type, ...options });
const stateColumns = [col('superseded', 'state')];
const isTrue = (name) => (values) => values[name] === true;
const MAX_PIECES = 9007199254740991;

export const PREPARED_ACTS_REGISTERS = [
  {
    id: 'art91-formats', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/art91-formats' },
    columns: [col('beverageBagOrSoftSingleServeUnit', 'tri', { fact: true }), col('stickyLabelFruitVegetables', 'tri', { fact: true }), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/art91-formats', permission: 'packaging:write', correction: true,
      fields: [tri('beverageBagOrSoftSingleServeUnit'), tri('stickyLabelFruitVegetables'), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'industrial-compostability', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/industrial-compostability' },
    columns: [col('compatible', 'tri', { fact: true }), col('standardReference', 'text'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/industrial-compostability', permission: 'packaging:write', correction: true,
      fields: [tri('compatible', { required: true }), text('standardReference', { showIf: isTrue('compatible') }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'home-composting', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/home-composting' },
    columns: [col('countryCode'), col('compatible', 'tri', { fact: true }), col('standardReference', 'text'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/home-composting', permission: 'packaging:write', correction: true,
      fields: [country('countryCode', { required: true }), tri('compatible', { required: true }), text('standardReference', { showIf: isTrue('compatible') }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'home-composting-requirements', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/home-composting-requirements' },
    columns: [col('countryCode'), col('required', 'tri', { fact: true }), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/home-composting-requirements', permission: 'packaging:write', correction: true,
      fields: [country('countryCode', { required: true }), tri('required', { required: true }), date('statedOn', { required: true }), evidence(), supersedes()],
    },
  },
  {
    id: 'compostability', group: 'documentation', scope: 'packaging', view: 'custom', custom: 'result-tree',
    list: { route: '/v1/packaging/:id/compostability' },
    columns: [],
  },
  {
    id: 'manufacturing-plants', group: 'documentation', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v1/economic-operators/:id/manufacturing-plants' },
    columns: [col('plantCode'), col('plantName', 'text'), col('countryCode'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/economic-operators/:id/manufacturing-plants', permission: 'packaging:write', correction: true,
      fields: [text('plantCode', { required: true }), text('plantName'), country('countryCode', { required: true }), supersedes()],
    },
  },
  {
    id: 'plant-production', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/plant-production' },
    columns: [col('plantCode'), col('calendarYear', 'text'), col('unitsProduced', 'text'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/plant-production', permission: 'packaging:write', correction: true,
      fields: [text('plantCode', { required: true }), integer('calendarYear', { required: true, min: 2000, max: 2100 }), integer('unitsProduced', { required: true, min: 1, max: MAX_PIECES }), evidence(), supersedes()],
    },
  },
  {
    id: 'transport-annual-units', group: 'reuse', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v1/packaging/:id/transport-annual-units' },
    columns: [col('countryCode'), col('calendarYear', 'text'), col('target', 'enum'), col('reusableInSystemUnits', 'text'), col('otherUnits', 'text'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/packaging/:id/transport-annual-units', permission: 'packaging:write', correction: true,
      fields: [
        country('countryCode', { required: true }), integer('calendarYear', { required: true, min: 2000, max: 2100 }), choice('target', ART_91_TARGETS, { required: true }),
        integer('reusableInSystemUnits', { required: true, min: 0, max: MAX_PIECES }), integer('otherUnits', { required: true, min: 0, max: MAX_PIECES }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'reuse-counts-transport', group: 'reuse', scope: 'tenant', view: 'custom', custom: 'result-tree',
    list: { route: '/v1/reuse-counts/transport' },
    columns: [],
  },
  {
    id: 'beverage-sales', group: 'reuse', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v1/economic-operators/:id/beverage-sales' },
    columns: [col('countryCode'), col('calendarYear', 'text'), col('beverageClass', 'enum'), col('measure', 'enum'), col('reusableInSystemQuantity', 'text'), col('otherQuantity', 'text'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/economic-operators/:id/beverage-sales', permission: 'gap:manage', correction: true,
      fields: [
        country('countryCode', { required: true }), integer('calendarYear', { required: true, min: 2000, max: 2100 }), choice('beverageClass', BEVERAGE_CLASSES, { required: true }),
        choice('measure', BEVERAGE_MEASURES, { required: true }), number('reusableInSystemQuantity', { required: true, min: 0, max: 1e12 }), number('otherQuantity', { required: true, min: 0, max: 1e12 }),
        evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'beverage-sales-totals', group: 'reuse', scope: 'operator', view: 'custom', custom: 'result-tree',
    list: { route: '/v1/economic-operators/:id/beverage-sales/totals' },
    columns: [],
  },
  {
    id: 'final-distributor-facts', group: 'reuse', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v1/economic-operators/:id/final-distributor-facts' },
    columns: [col('calendarYear', 'text'), col('salesAreaAtMost100M2', 'tri', { fact: true }), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/economic-operators/:id/final-distributor-facts', permission: 'gap:manage', correction: true,
      fields: [integer('calendarYear', { required: true, min: 2000, max: 2100 }), tri('salesAreaAtMost100M2', { required: true }), date('statedOn', { required: true }), supersedes()],
    },
  },
  {
    id: 'act-criteria', group: 'documentation', scope: 'tenant', view: 'custom', custom: 'result-tree',
    list: { route: '/v1/act-criteria' },
    columns: [],
  },
];

export const PREPARED_ACTS_INDEX = {
  'art91-formats': { roles: ['manufacturer'], provisions: ['Art. 9(1)', 'Art. 3(1)'] },
  'industrial-compostability': { roles: ['manufacturer'], provisions: ['Art. 9(1)', 'Art. 9(4)'] },
  'home-composting': { roles: ['manufacturer'], provisions: ['Art. 9(1)', 'Art. 9(4)'] },
  'home-composting-requirements': { roles: ['manufacturer'], provisions: ['Art. 9(1)'] },
  compostability: { roles: ['manufacturer'], provisions: ['Art. 9(1)', 'Art. 9(4)'] },
  'manufacturing-plants': { roles: ['manufacturer'], provisions: ['Art. 7(1)', 'Art. 7(2)'] },
  'plant-production': { roles: ['manufacturer'], provisions: ['Art. 7(1)', 'Art. 7(2)'] },
  'transport-annual-units': { roles: ['producer', 'importer', 'distributor'], provisions: ['Art. 29(1)', 'Art. 29(5)', 'Art. 30(1)'] },
  'reuse-counts-transport': { roles: ['producer', 'importer', 'distributor'], provisions: ['Art. 30(1)'] },
  'beverage-sales': { roles: ['distributor'], provisions: ['Art. 29(6)', 'Art. 30(2)'] },
  'beverage-sales-totals': { roles: ['distributor'], provisions: ['Art. 30(2)'] },
  'final-distributor-facts': { roles: ['distributor'], provisions: ['Art. 29(10)'] },
  'act-criteria': { roles: ['manufacturer'], provisions: ['Art. 6(3)', 'Art. 7(11)', 'Art. 12'] },
};

// One row is one string in three languages, `key: [en, pl, de]` (as in `registers-copy.js`). German regulatory wording is part of the
// pending human review (`REQUIRES HUMAN DE REGULATORY REVIEW`).
export const PREPARED_ACTS_COPY = {
  rg_art91_formats: ['Formats of Article 9(1)', 'Formaty z art. 9 ust. 1', 'Formate nach Artikel 9 Absatz 1'],
  rgHelp_art91_formats: [
    'Whether the packaging is a tea, coffee or beverage bag or a soft single-serve unit, or a sticky label on fruit and vegetables. State "no" for both when it is neither. A packaging with no entry is not "neither": the format is unknown.',
    'Czy opakowanie jest torebką na herbatę, kawę lub napój albo miękką jednodawkową jednostką, albo naklejką na owocach i warzywach. Gdy jest żadnym z nich, wpisz „nie” przy obu. Opakowanie bez wpisu nie jest „żadnym z nich”: format jest nieznany.',
    'Ob die Verpackung ein Beutel für Tee, Kaffee oder Getränke, eine weiche Einzelportionseinheit oder ein Klebeetikett auf Obst und Gemüse ist. Bei keinem von beiden beide Felder auf „nein“ setzen. Eine Verpackung ohne Eintrag ist nicht „keines von beiden“: das Format ist unbekannt.',
  ],
  rg_industrial_compostability: ['Industrial composting', 'Kompostowanie przemysłowe', 'Industrielle Kompostierung'],
  rgHelp_industrial_compostability: [
    'The statement that the packaging is compatible with the standard for composting in industrially controlled conditions, with the name of the standard and the file that documents it (Article 9(1), 9(4)). The product holds no list of standards.',
    'Oświadczenie, że opakowanie jest zgodne z normą dotyczącą kompostowania w przemysłowo kontrolowanych warunkach, z nazwą normy i plikiem, który to dokumentuje (art. 9 ust. 1 i 4). Produkt nie przechowuje listy norm.',
    'Die Erklärung, dass die Verpackung mit der Norm für die Kompostierung unter industriell kontrollierten Bedingungen vereinbar ist, mit dem Namen der Norm und der Datei, die sie belegt (Artikel 9 Absätze 1 und 4). Das Produkt führt keine Liste der Normen.',
  ],
  rg_home_composting: ['Home composting per Member State', 'Kompostowanie domowe według państw członkowskich', 'Heimkompostierung je Mitgliedstaat'],
  rgHelp_home_composting: [
    'The statement per Member State that the packaging is compatible with the home-composting standard, where that Member State requires it (Article 9(1)).',
    'Oświadczenie dla każdego państwa członkowskiego, że opakowanie jest zgodne z normą kompostowania domowego, gdy to państwo tego wymaga (art. 9 ust. 1).',
    'Die Erklärung je Mitgliedstaat, dass die Verpackung mit der Norm für die Heimkompostierung vereinbar ist, soweit dieser Mitgliedstaat sie verlangt (Artikel 9 Absatz 1).',
  ],
  rg_home_composting_requirements: ['Home composting required by a Member State', 'Kompostowanie domowe wymagane przez państwo członkowskie', 'Von einem Mitgliedstaat verlangte Heimkompostierung'],
  rgHelp_home_composting_requirements: [
    'Whether a Member State in which the packaging is made available requires home composting. You state it; the Regulation holds no list. A Member State with no entry is unknown, not "not required".',
    'Czy państwo członkowskie, w którym udostępnia się opakowanie, wymaga kompostowania domowego. Wpisujesz to Ty; rozporządzenie nie zawiera listy. Państwo bez wpisu jest nieznane, a nie „niewymagające”.',
    'Ob ein Mitgliedstaat, in dem die Verpackung bereitgestellt wird, die Heimkompostierung verlangt. Sie tragen es ein; die Verordnung enthält keine Liste. Ein Mitgliedstaat ohne Eintrag ist unbekannt, nicht „nicht verlangt“.',
  ],
  rg_compostability: ['Compostability result (Article 9)', 'Wynik kompostowalności (art. 9)', 'Ergebnis zur Kompostierbarkeit (Artikel 9)'],
  rgHelp_compostability: [
    'The format, the industrial and the home-composting statements and the elements of Article 9(4) that are still missing. From 12 February 2028 an unstated format is shown as unknown with the reason; it is never "not applicable".',
    'Format, oświadczenia o kompostowaniu przemysłowym i domowym oraz elementy z art. 9 ust. 4, których jeszcze brakuje. Od 12 lutego 2028 niepodany format jest pokazany jako nieznany z powodem; nigdy jako „nie dotyczy”.',
    'Das Format, die Erklärungen zur industriellen und zur Heimkompostierung und die noch fehlenden Elemente nach Artikel 9 Absatz 4. Ab dem 12. Februar 2028 wird ein nicht erklärtes Format mit Grund als unbekannt gezeigt, nie als „nicht anwendbar“.',
  ],
  rg_manufacturing_plants: ['Manufacturing plants', 'Zakłady produkcyjne', 'Produktionswerke'],
  rgHelp_manufacturing_plants: [
    'A plant that makes packaging, with a code that is unique in this tenant (Article 7(1): the recycled content is calculated as an average per manufacturing plant and year).',
    'Zakład, który wytwarza opakowania, z kodem unikalnym w tym najemcy (art. 7 ust. 1: zawartość materiału z recyklingu liczy się jako średnia na zakład produkcyjny i rok).',
    'Ein Werk, das Verpackungen herstellt, mit einem in diesem Mandanten eindeutigen Code (Artikel 7 Absatz 1: der Rezyklatanteil wird als Durchschnitt je Produktionswerk und Jahr berechnet).',
  ],
  rg_plant_production: ['Pieces made per plant and year', 'Sztuki wyprodukowane na zakład i rok', 'Hergestellte Stückzahl je Werk und Jahr'],
  rgHelp_plant_production: [
    'How many pieces of this packaging a plant made in a calendar year (Article 7(1)). The average recycled content of the plant is weighted by these pieces. A plant and year with no entry is unknown, not zero.',
    'Ile sztuk tego opakowania zakład wyprodukował w roku kalendarzowym (art. 7 ust. 1). Średnia zawartość materiału z recyklingu zakładu jest ważona tymi sztukami. Zakład i rok bez wpisu są nieznane, a nie zerowe.',
    'Wie viele Stücke dieser Verpackung ein Werk in einem Kalenderjahr hergestellt hat (Artikel 7 Absatz 1). Der durchschnittliche Rezyklatanteil des Werks wird mit diesen Stückzahlen gewichtet. Ein Werk und Jahr ohne Eintrag ist unbekannt, nicht null.',
  ],
  rg_transport_annual_units: ['Pieces of transport packaging per year', 'Sztuki opakowań transportowych na rok', 'Stückzahlen von Transportverpackungen je Jahr'],
  rgHelp_transport_annual_units: [
    'Pieces used in a calendar year in a Member State, for the target of Article 29(1) or Article 29(5): reusable within a re-use system, and other (Article 30(1)). These are pieces, not equivalent units; no share is computed.',
    'Sztuki użyte w roku kalendarzowym w państwie członkowskim, dla celu z art. 29 ust. 1 lub art. 29 ust. 5: wielokrotnego użytku w systemie ponownego użycia oraz pozostałe (art. 30 ust. 1). To sztuki, a nie jednostki równoważne; udział nie jest obliczany.',
    'Im Kalenderjahr in einem Mitgliedstaat verwendete Stücke, für das Ziel nach Artikel 29 Absatz 1 oder Artikel 29 Absatz 5: wiederverwendbar innerhalb eines Wiederverwendungssystems und übrige (Artikel 30 Absatz 1). Es sind Stücke, keine Äquivalenzeinheiten; ein Anteil wird nicht berechnet.',
  ],
  rg_reuse_counts_transport: ['Totals of the pieces per year', 'Sumy sztuk na rok', 'Summen der Stückzahlen je Jahr'],
  rgHelp_reuse_counts_transport: [
    'The recorded pieces added up per year, target and Member State. Information only: no share, and no comparison with 40 % or 10 %, because equivalent units are not defined yet (Article 30(3)).',
    'Zapisane sztuki zsumowane na rok, cel i państwo członkowskie. Tylko informacja: bez udziału i bez porównania z 40 % lub 10 %, ponieważ jednostki równoważne nie są jeszcze zdefiniowane (art. 30 ust. 3).',
    'Die erfassten Stücke, summiert je Jahr, Ziel und Mitgliedstaat. Nur Information: kein Anteil und kein Vergleich mit 40 % oder 10 %, weil Äquivalenzeinheiten noch nicht definiert sind (Artikel 30 Absatz 3).',
  ],
  rg_beverage_sales: ['Annual beverage sales', 'Roczna sprzedaż napojów', 'Jährlicher Getränkeabsatz'],
  rgHelp_beverage_sales: [
    'Sales units or litres of alcoholic and non-alcoholic beverages made available in a Member State in a calendar year, in reusable packaging within a re-use system and in other packaging (Article 29(6), 30(2)). Sales units and litres are separate rows and are never added together.',
    'Jednostki sprzedaży lub litry napojów alkoholowych i bezalkoholowych udostępnionych w państwie członkowskim w roku kalendarzowym, w opakowaniach wielokrotnego użytku w systemie ponownego użycia oraz w innych (art. 29 ust. 6, art. 30 ust. 2). Jednostki sprzedaży i litry to osobne wiersze i nigdy się ich nie sumuje.',
    'Verkaufseinheiten oder Liter alkoholischer und alkoholfreier Getränke, die in einem Mitgliedstaat im Kalenderjahr bereitgestellt wurden, in wiederverwendbaren Verpackungen innerhalb eines Wiederverwendungssystems und in anderen Verpackungen (Artikel 29 Absatz 6, Artikel 30 Absatz 2). Verkaufseinheiten und Liter sind getrennte Zeilen und werden nie addiert.',
  ],
  rg_beverage_sales_totals: ['Beverage sales: totals', 'Sprzedaż napojów: sumy', 'Getränkeabsatz: Summen'],
  rgHelp_beverage_sales_totals: [
    'The recorded quantities added up exactly per Member State, year, class and measure. A class with no entry is named as missing, not counted as zero. No share is computed.',
    'Zapisane ilości zsumowane dokładnie na państwo członkowskie, rok, klasę i miarę. Klasa bez wpisu jest wskazana jako brakująca, a nie liczona jako zero. Udział nie jest obliczany.',
    'Die erfassten Mengen, exakt summiert je Mitgliedstaat, Jahr, Klasse und Maß. Eine Klasse ohne Eintrag wird als fehlend genannt, nicht als null gezählt. Ein Anteil wird nicht berechnet.',
  ],
  rg_final_distributor_facts: ['Sales area of a final distributor', 'Powierzchnia sprzedaży sprzedawcy detalicznego', 'Verkaufsfläche eines Endvertreibers'],
  rgHelp_final_distributor_facts: [
    'Whether the final distributor had a sales area of not more than 100 m2 in a calendar year (Article 29(10)). The product states the fact and concludes nothing from it.',
    'Czy sprzedawca detaliczny miał w roku kalendarzowym powierzchnię sprzedaży nie większą niż 100 m2 (art. 29 ust. 10). Produkt zapisuje fakt i niczego z niego nie wnioskuje.',
    'Ob der Endvertreiber im Kalenderjahr eine Verkaufsfläche von höchstens 100 m2 hatte (Artikel 29 Absatz 10). Das Produkt hält die Tatsache fest und folgert nichts daraus.',
  ],
  rg_act_criteria: ['Criteria that wait for a Commission act', 'Kryteria czekające na akt Komisji', 'Kriterien, die auf einen Rechtsakt der Kommission warten'],
  rgHelp_act_criteria: [
    'The twelve obligations whose criterion, grade, label specification or calculation is set by a Commission act that is not adopted yet, and the act each waits for. The product holds no criterion for them; there is nothing to assess until an act is adopted.',
    'Dwanaście obowiązków, których kryterium, klasę, specyfikację oznakowania lub obliczenie określa akt Komisji, który nie został jeszcze przyjęty, oraz akt, na który każdy czeka. Produkt nie zawiera dla nich kryterium; do czasu przyjęcia aktu nie ma czego oceniać.',
    'Die zwölf Pflichten, deren Kriterium, Klasse, Kennzeichnungsspezifikation oder Berechnung ein noch nicht erlassener Rechtsakt der Kommission festlegt, und der Rechtsakt, auf den jede wartet. Das Produkt enthält dafür kein Kriterium; bis zum Erlass eines Rechtsakts gibt es nichts zu bewerten.',
  ],
  rf_beverageBagOrSoftSingleServeUnit: ['Beverage bag or soft single-serve unit', 'Torebka na napój lub miękka jednodawkowa jednostka', 'Getränkebeutel oder weiche Einzelportionseinheit'],
  rf_stickyLabelFruitVegetables: ['Sticky label on fruit and vegetables', 'Naklejka na owocach i warzywach', 'Klebeetikett auf Obst und Gemüse'],
  rf_compatible: ['Compatible', 'Zgodne', 'Vereinbar'],
  rf_standardReference: ['Name of the standard', 'Nazwa normy', 'Name der Norm'],
  rf_required: ['Required by the Member State', 'Wymagane przez państwo członkowskie', 'Vom Mitgliedstaat verlangt'],
  rf_plantCode: ['Plant code', 'Kod zakładu', 'Werkscode'],
  rf_plantName: ['Plant name', 'Nazwa zakładu', 'Werksname'],
  rf_calendarYear: ['Calendar year', 'Rok kalendarzowy', 'Kalenderjahr'],
  rf_unitsProduced: ['Pieces made', 'Wyprodukowane sztuki', 'Hergestellte Stücke'],
  rf_target: ['Target', 'Cel', 'Ziel'],
  rf_reusableInSystemUnits: ['Pieces reusable within a re-use system', 'Sztuki wielokrotnego użytku w systemie ponownego użycia', 'Stücke, wiederverwendbar innerhalb eines Wiederverwendungssystems'],
  rf_otherUnits: ['Other pieces', 'Pozostałe sztuki', 'Übrige Stücke'],
  rf_beverageClass: ['Class of beverage', 'Klasa napoju', 'Getränkeklasse'],
  rf_measure: ['Measure', 'Miara', 'Maß'],
  rf_reusableInSystemQuantity: ['Quantity in reusable packaging within a re-use system', 'Ilość w opakowaniach wielokrotnego użytku w systemie ponownego użycia', 'Menge in wiederverwendbaren Verpackungen innerhalb eines Wiederverwendungssystems'],
  rf_otherQuantity: ['Quantity in other packaging', 'Ilość w pozostałych opakowaniach', 'Menge in übrigen Verpackungen'],
  rf_salesAreaAtMost100M2: ['Sales area of at most 100 m2', 'Powierzchnia sprzedaży do 100 m2', 'Verkaufsfläche von höchstens 100 m2'],
  rv_art_29_1: ['Article 29(1): formats of transport packaging', 'Art. 29 ust. 1: formaty opakowań transportowych', 'Artikel 29 Absatz 1: Formate von Transportverpackungen'],
  rv_art_29_5: ['Article 29(5): grouped packaging in boxes', 'Art. 29 ust. 5: opakowania zbiorcze w pudłach', 'Artikel 29 Absatz 5: Sammelverpackungen in Kartons'],
  rv_alcoholic: ['Alcoholic beverages', 'Napoje alkoholowe', 'Alkoholische Getränke'],
  rv_non_alcoholic: ['Non-alcoholic beverages', 'Napoje bezalkoholowe', 'Alkoholfreie Getränke'],
  rv_sales_units: ['Sales units', 'Jednostki sprzedaży', 'Verkaufseinheiten'],
  rv_volume_litres: ['Litres', 'Litry', 'Liter'],
};
