// SPDX-License-Identifier: Apache-2.0
//
// Screens of data collected for duties whose criterion or method waits for a Commission act (migrations 093, 096 and 126 to 129), in the
// format of `registers-spec.js`. A screen records what a person states; no screen judges it.
//
//   component-kinds            integrated or separate component (Article 6(9))                                   - component
//   recycled-origins           countries of collection and recycling (Article 7(3))                              - component
//   act-assessments            statements about criteria of adopted acts (read only: no act is adopted)          - packaging
//   recycling-design           elements of a packaging along Annex II, Table 4                                   - packaging
//   recycling-process          installation, technology and equivalence statements (Article 7(3), 7(9))          - packaging
//   beverage-sales-parts       categories of Article 29(7) and the own brand (Article 29(6))                     - operator
//   distributor-pools(-members) pools of final distributors (Article 29(12))                                     - operator
//   reuse-reports              submitted re-use reports (Article 31(1))                                          - operator
//   producer-draft-particulars, draft-report-categories  fields of the DRAFT of the act of Article 44(14)

export const DESIGN_PARAMETERS = ['additives', 'labels', 'sleeves', 'closures_small_components', 'adhesives', 'colours', 'material_composition', 'barriers_coatings', 'inks_lacquers_printing_coding', 'product_residues_ease_of_emptying', 'ease_of_dismantling'];
export const BEVERAGE_SALES_PARTS = ['art_29_7_a', 'art_29_7_b', 'art_29_7_c', 'art_29_7_d', 'art_29_7_e', 'own_brand'];
export const REUSE_REPORT_STATES = ['submitted', 'not_submitted'];
export const PERSON_TYPES = ['legal_person', 'natural_person'];
export const DRAFT_REPORT_CATEGORY_CODES = ['4.1', '5.1', '10.1', '12.1', '14.1', '15.1', '23'];
const COMPONENT_PARAMETERS = ['labels', 'sleeves', 'closures_small_components', 'adhesives', 'material_composition', 'ease_of_dismantling'];
const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];

const field = (name, type, options = {}) => ({ name, type, ...options });
const text = (name, options) => field(name, 'text', options);
const date = (name, options) => field(name, 'date', options);
const country = (name, options) => field(name, 'country', options);
const integer = (name, options) => field(name, 'integer', options);
const number = (name, options) => field(name, 'number', options);
const tri = (name, options) => field(name, 'tri', options);
const operator = (name, options) => field(name, 'operator', options);
const choice = (name, options_, options) => field(name, 'enum', { options: options_, ...options });
const evidence = () => ({ ...field('evidenceId', 'uuid'), type: 'evidenceFile' });
const supersedes = () => field('supersedesId', 'uuid', { hidden: true });
const col = (name, type = 'text', options = {}) => ({ name, type, ...options });
const stateColumns = [col('superseded', 'state')];
const onParameter = (parameters) => ({ showIf: (values) => parameters.includes(values.parameter) });
const MAX_QUANTITY = 1e12;
const year = (name) => integer(name, { required: true, min: 2000, max: 2100 });

const rows = ({ id }, group, scope, route, permission, columns, fields) => ({
  id, group, scope, view: 'rows', current: true, list: { route },
  columns: [...columns, ...stateColumns],
  write: { method: 'POST', route, permission, correction: true, fields: [...fields, supersedes()] },
});

export const AWAITING_ACT_REGISTERS = [
  rows({ id: 'component-kinds' }, 'documentation', 'component', '/v2/components/:id/kind-statements', 'packaging:write',
    [col('componentKind', 'enum', { fact: true }), col('statedOn', 'date')],
    [choice('componentKind', ['integrated', 'separate'], { required: true }), date('statedOn', { required: true })]),
  rows({ id: 'recycled-origins' }, 'documentation', 'component', '/v2/components/:id/recycled-origin', 'packaging:write',
    [col('collectedCountry'), col('recycledCountry'), col('statedOn', 'date')],
    [country('collectedCountry'), country('recycledCountry'), date('statedOn', { required: true })]),
  {
    id: 'act-assessments', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/act-assessments' },
    columns: [col('actId', 'text'), col('provision', 'enum'), col('criterionReference', 'text'), col('criterionMet', 'tri', { fact: true }), col('statedOn', 'date'), ...stateColumns],
  },
  rows({ id: 'recycling-design' }, 'documentation', 'packaging', '/v2/packaging/:id/recycling-design-statements', 'packaging:write',
    [col('parameter', 'enum'), col('itemReference'), col('present', 'tri'), col('materialDescription'), col('coveragePercent', 'amount'), col('statedOn', 'date')],
    [choice('parameter', DESIGN_PARAMETERS, { required: true }), text('itemReference', { required: true }), tri('present', { required: true }), text('componentId'), text('description'),
      text('materialDescription', onParameter(['labels', 'sleeves', 'closures_small_components', 'adhesives', 'material_composition', 'barriers_coatings'])),
      text('adhesiveType', onParameter(['labels'])), number('coveragePercent', { min: 0, max: 100, ...onParameter(['labels', 'sleeves']) }),
      tri('separableByEndUser', onParameter(COMPONENT_PARAMETERS)), tri('separableInProcessing', onParameter(COMPONENT_PARAMETERS)),
      tri('firmlyAttached', onParameter(['closures_small_components', 'ease_of_dismantling'])), tri('washableAdhesive', onParameter(['adhesives'])),
      tri('containsSubstancesOfConcern', onParameter(['inks_lacquers_printing_coding'])), date('statedOn', { required: true }), evidence()]),
  rows({ id: 'recycling-process' }, 'documentation', 'packaging', '/v2/packaging/:id/recycling-process-statements', 'packaging:write',
    [col('componentId'), col('installationName'), col('installationCountry'), col('recyclingTechnology'), col('statedOn', 'date')],
    [text('componentId', { required: true }), tri('postConsumer'), text('installationName'), text('installationReference'), country('installationCountry'),
      tri('industrialEmissionsDirectiveApplies', { showIf: (values) => EU.includes(values.installationCountry) }),
      tri('thirdCountryEmissionRulesEquivalent', { showIf: (values) => Boolean(values.installationCountry) && !EU.includes(values.installationCountry) }),
      tri('collectionStandardEquivalent'), text('recyclingTechnology'), date('statedOn', { required: true }), evidence()]),
  rows({ id: 'beverage-sales-parts' }, 'reuse', 'operator', '/v2/economic-operators/:id/beverage-sales-parts', 'gap:manage',
    [col('countryCode'), col('calendarYear'), col('part', 'enum'), col('measure', 'enum'), col('reusableInSystemQuantity', 'amount'), col('otherQuantity', 'amount')],
    [country('countryCode', { required: true }), year('calendarYear'), choice('part', BEVERAGE_SALES_PARTS, { required: true }),
      choice('measure', ['sales_units', 'volume_litres'], { required: true }), number('reusableInSystemQuantity', { required: true, min: 0, max: MAX_QUANTITY }),
      number('otherQuantity', { required: true, min: 0, max: MAX_QUANTITY }), evidence()]),
  rows({ id: 'distributor-pools' }, 'reuse', 'operator', '/v2/economic-operators/:id/distributor-pools', 'gap:manage',
    [col('poolCode'), col('countryCode'), col('calendarYear'), col('beverageCategory'), col('marketSharePercent', 'amount'), col('sameBrandName', 'tri'), col('statedOn', 'date')],
    [text('poolCode', { required: true }), country('countryCode', { required: true }), year('calendarYear'), text('beverageCategory', { required: true }),
      number('marketSharePercent', { min: 0, max: 100 }), tri('sameBrandName'), text('contactPoint'), date('statedOn', { required: true })]),
  rows({ id: 'distributor-pool-members' }, 'reuse', 'operator', '/v2/economic-operators/:id/distributor-pool-members', 'gap:manage',
    [col('poolCode'), col('countryCode'), col('calendarYear'), col('memberOperatorId', 'operatorRef'), col('included', 'tri', { fact: true }), col('statedOn', 'date')],
    [text('poolCode', { required: true }), country('countryCode', { required: true }), year('calendarYear'),
      operator('memberOperatorId', { required: true }), tri('included', { required: true }), date('statedOn', { required: true })]),
  rows({ id: 'reuse-reports' }, 'reuse', 'operator', '/v2/economic-operators/:id/reuse-report-submissions', 'gap:manage',
    [col('countryCode'), col('reportingYear'), col('submissionState', 'enum'), col('submittedOn', 'date'), col('competentAuthority')],
    [country('countryCode', { required: true }), year('reportingYear'), choice('submissionState', REUSE_REPORT_STATES, { required: true }),
      date('submittedOn', { showIf: (values) => values.submissionState === 'submitted' }), text('competentAuthority'), text('submissionReference'), evidence()]),
  rows({ id: 'producer-draft-particulars' }, 'epr', 'operator', '/v2/economic-operators/:id/producer-draft-particulars', 'gap:manage',
    [col('countryCode'), col('personType', 'enum'), col('province'), col('wasteManagementSystem'), col('draftReference'), col('statedOn', 'date')],
    [country('countryCode', { required: true }), choice('personType', PERSON_TYPES),
      text('firstName', { showIf: (values) => values.personType === 'natural_person' }), text('lastName', { showIf: (values) => values.personType === 'natural_person' }),
      ...['streetName', 'streetNumber', 'province', 'otherIdentification',
        'contactPersonFirstName', 'contactPersonLastName', 'contactPersonPhone', 'contactPersonEmail', 'contactPersonStreetName', 'contactPersonStreetNumber', 'contactPersonPostalCode', 'contactPersonCity', 'wasteManagementSystem'].map((name) => text(name)),
      country('contactPersonCountry'), date('statedOn', { required: true })]),
  rows({ id: 'draft-report-categories' }, 'epr', 'packaging', '/v2/packaging/:id/draft-report-categories', 'packaging:write',
    [col('componentId'), col('categoryCode', 'enum'), col('draftReference'), col('statedOn', 'date')],
    [text('componentId'), choice('categoryCode', DRAFT_REPORT_CATEGORY_CODES, { required: true }), date('statedOn', { required: true })]),
];

export const AWAITING_ACT_INDEX = Object.freeze({
  'component-kinds': { roles: ['producer'], provisions: ['Art. 6(9)'] },
  'recycled-origins': { roles: ['producer'], provisions: ['Art. 7(3)'] },
  'act-assessments': { roles: ['producer'], provisions: ['Art. 6(3)', 'Art. 7(11)', 'Art. 12(1)'] },
  'recycling-design': { roles: ['producer'], provisions: ['Art. 6(4)'] },
  'recycling-process': { roles: ['producer', 'importer'], provisions: ['Art. 7(3)', 'Art. 7(9)'] },
  'beverage-sales-parts': { roles: ['distributor'], provisions: ['Art. 29(6)', 'Art. 29(7)'] },
  'distributor-pools': { roles: ['distributor'], provisions: ['Art. 29(12)'] },
  'distributor-pool-members': { roles: ['distributor'], provisions: ['Art. 29(12)'] },
  'reuse-reports': { roles: ['producer', 'importer', 'distributor'], provisions: ['Art. 31(1)'] },
  'producer-draft-particulars': { roles: ['producer'], provisions: ['Art. 44(5)', 'Art. 44(14)'] },
  'draft-report-categories': { roles: ['producer'], provisions: ['Art. 44(7)', 'Art. 44(14)'] },
});

const DRAFT_NOTE = [
  'From the published DRAFT of the implementing act of Article 44(14) (Ares(2026)7688068, 6 August 2026). It is not adopted: these fields may change.',
  'Z opublikowanego PROJEKTU aktu wykonawczego z art. 44 ust. 14 (Ares(2026)7688068, 6 sierpnia 2026). Akt nie jest przyjęty: pola mogą się zmienić.',
  'Aus dem veröffentlichten ENTWURF des Durchführungsrechtsakts nach Artikel 44 Absatz 14 (Ares(2026)7688068, 6. August 2026). Nicht angenommen: die Felder können sich ändern.',
];
const draftHelp = (en, pl, de) => [`${DRAFT_NOTE[0]} ${en}`, `${DRAFT_NOTE[1]} ${pl}`, `${DRAFT_NOTE[2]} ${de}`];

export const AWAITING_ACT_COPY = {
  rg_component_kinds: ['Kind of component', 'Rodzaj komponentu', 'Art der Komponente'],
  rgHelp_component_kinds: ['Whether a component is integrated into the unit or separate (Article 6(9)). The assessment against design for recycling criteria waits for the act.', 'Czy komponent jest zintegrowany z jednostką, czy odrębny (art. 6 ust. 9). Ocena według kryteriów projektowania pod recykling czeka na akt.', 'Ob eine Komponente in die Einheit integriert oder getrennt ist (Artikel 6 Absatz 9). Die Bewertung nach den Kriterien für recyclinggerechtes Design wartet auf den Rechtsakt.'],
  rg_recycled_origins: ['Origin of the recycled content', 'Pochodzenie recyklatu', 'Herkunft des Rezyklats'],
  rgHelp_recycled_origins: ['The country where the plastic waste was collected and the country where it was recycled (Article 7(3)). State at least one.', 'Państwo zbiórki odpadów z tworzyw i państwo ich recyklingu (art. 7 ust. 3). Trzeba podać co najmniej jedno.', 'Das Land der Sammlung der Kunststoffabfälle und das Land des Recyclings (Artikel 7 Absatz 3). Mindestens eines angeben.'],
  rg_act_assessments: ['Statements by a Commission act', 'Oceny według aktu Komisji', 'Angaben nach einem Rechtsakt der Kommission'],
  rgHelp_act_assessments: ['Statements about a criterion of an adopted act. No act of the dictionary is adopted, so nothing can be recorded and the list is empty.', 'Oświadczenia o kryterium z przyjętego aktu. Żaden akt ze słownika nie jest przyjęty, więc nie można niczego zapisać, a lista jest pusta.', 'Angaben zu einem Kriterium eines angenommenen Rechtsakts. Kein Rechtsakt des Verzeichnisses ist angenommen, daher kann nichts erfasst werden und die Liste ist leer.'],
  rg_recycling_design: ['Parameters of design for recycling', 'Parametry projektowania pod recykling', 'Parameter des recyclinggerechten Designs'],
  rgHelp_recycling_design: ['One element of the packaging under one parameter of Annex II, Table 4. The criteria and grades wait for the act of Article 6(4); nothing is judged.', 'Jeden element opakowania w jednym parametrze z załącznika II, tabela 4. Kryteria i klasy czekają na akt z art. 6 ust. 4; nic nie jest oceniane.', 'Ein Element der Verpackung zu einem Parameter aus Anhang II Tabelle 4. Kriterien und Leistungsstufen warten auf den Rechtsakt nach Artikel 6 Absatz 4; nichts wird bewertet.'],
  rg_recycling_process: ['Recycling of the recycled content', 'Recykling recyklatu', 'Recycling des Rezyklats'],
  rgHelp_recycling_process: ['The installation, the technology and the statements about equivalence for one component (Article 7(3) and 7(9)). The sustainability criteria and the method wait for acts.', 'Instalacja, technologia i oświadczenia o równoważności dla jednego komponentu (art. 7 ust. 3 i 9). Kryteria zrównoważoności i metoda czekają na akty.', 'Anlage, Technologie und Angaben zur Gleichwertigkeit für eine Komponente (Artikel 7 Absätze 3 und 9). Nachhaltigkeitskriterien und Methode warten auf Rechtsakte.'],
  rg_beverage_sales_parts: ['Beverage sales: excluded categories and own brand', 'Sprzedaż napojów: kategorie wyłączone i marka własna', 'Getränkeabsatz: ausgenommene Kategorien und Eigenmarke'],
  rgHelp_beverage_sales_parts: ['Quantities of the categories of Article 29(7), to which the targets do not apply, and of products under the own brand (Article 29(6)). Recorded on their own: nothing is added to or subtracted from the sales figures.', 'Ilości kategorii z art. 29 ust. 7, do których cele nie mają zastosowania, oraz produktów marki własnej (art. 29 ust. 6). Zapisywane osobno: nic nie jest dodawane do sprzedaży ani od niej odejmowane.', 'Mengen der Kategorien nach Artikel 29 Absatz 7, für die die Ziele nicht gelten, und der Eigenmarkenprodukte (Artikel 29 Absatz 6). Getrennt erfasst: nichts wird zu den Absatzzahlen addiert oder davon abgezogen.'],
  rg_distributor_pools: ['Pools of final distributors', 'Pule dystrybutorów końcowych', 'Pools von Endvertreibern'],
  rgHelp_distributor_pools: ['Choose the pool manager. One row per pool and beverage category (Article 29(12)). The detailed conditions wait for the delegated act; the share is not compared with a limit.', 'Wybierz zarządcę puli. Jeden wiersz na pulę i kategorię napojów (art. 29 ust. 12). Szczegółowe warunki czekają na akt delegowany; udział nie jest porównywany z limitem.', 'Den Poolmanager wählen. Eine Zeile je Pool und Getränkekategorie (Artikel 29 Absatz 12). Die Einzelbedingungen warten auf den delegierten Rechtsakt; der Anteil wird nicht mit einer Grenze verglichen.'],
  rg_distributor_pool_members: ['Members of a pool', 'Członkowie puli', 'Mitglieder eines Pools'],
  rgHelp_distributor_pool_members: ['The final distributors in a pool of this pool manager (Article 29(12)). Record the pool first. A member that left is corrected with "no".', 'Dystrybutorzy końcowi w puli tego zarządcy (art. 29 ust. 12). Najpierw zapisz pulę. Członka, który wystąpił, koryguje się na „nie”.', 'Die Endvertreiber in einem Pool dieses Poolmanagers (Artikel 29 Absatz 12). Zuerst den Pool erfassen. Ein ausgeschiedenes Mitglied wird mit „nein“ berichtigt.'],
  rg_reuse_reports: ['Submitted re-use reports', 'Złożone raporty o ponownym użyciu', 'Eingereichte Berichte zur Wiederverwendung'],
  rgHelp_reuse_reports: ['Whether the report on the re-use targets of a year was submitted, when and to which authority (Article 31). The first reporting year is 2030; the format is set by the authority.', 'Czy raport o celach ponownego użycia za dany rok złożono, kiedy i do jakiego organu (art. 31). Pierwszym rokiem sprawozdawczym jest 2030; format ustala organ.', 'Ob der Bericht zu den Wiederverwendungszielen eines Jahres eingereicht wurde, wann und bei welcher Behörde (Artikel 31). Erstes Berichtsjahr ist 2030; das Format legt die Behörde fest.'],
  rg_producer_draft_particulars: ['Producer details (draft format, may change)', 'Dane producenta (projekt formatu, może się zmienić)', 'Angaben für das Herstellerregister (Formatentwurf, Änderungen möglich)'],
  rgHelp_producer_draft_particulars: draftHelp('Per operator and Member State, only the fields that the operator record does not hold.', 'Na podmiot i państwo, tylko pola, których nie ma w kartotece podmiotu.', 'Je Akteur und Mitgliedstaat, nur Felder, die der Akteursdatensatz nicht enthält.'),
  rg_draft_report_categories: ['Reporting category of the draft (may change)', 'Kategoria raportowa z projektu (może się zmienić)', 'Berichtskategorie des Entwurfs (Änderungen möglich)'],
  rgHelp_draft_report_categories: draftHelp('The categories the draft adds to Table 1 of Annex II, for the packaging or a separate component. No report is computed from them.', 'Kategorie, które projekt dodaje do tabeli 1 załącznika II, dla opakowania lub odrębnego komponentu. Nie powstaje z nich żaden raport.', 'Die Kategorien, die der Entwurf Tabelle 1 des Anhangs II hinzufügt, für die Verpackung oder eine getrennte Komponente. Daraus wird kein Bericht berechnet.'),
  rf_componentKind: ['Kind of component', 'Rodzaj komponentu', 'Art der Komponente'],
  rv_integrated: ['Integrated', 'Zintegrowany', 'Integriert'],
  rv_separate: ['Separate', 'Odrębny', 'Getrennt'],
  rf_collectedCountry: ['Country of collection', 'Państwo zbiórki', 'Land der Sammlung'],
  rf_recycledCountry: ['Country of recycling', 'Państwo recyklingu', 'Land des Recyclings'],
  rf_actId: ['Act', 'Akt', 'Rechtsakt'],
  rf_provision: ['Provision', 'Przepis', 'Bestimmung'],
  rf_criterionReference: ['Criterion', 'Kryterium', 'Kriterium'],
  rf_criterionMet: ['Criterion met', 'Kryterium spełnione', 'Kriterium erfüllt'],
  rv_art_6_3_recyclability_grade: ['Article 6(3), recyclability grade', 'Art. 6 ust. 3, klasa recyklingowalności', 'Artikel 6 Absatz 3, Recyclingfähigkeitsklasse'],
  rv_art_7_11_recycled_content_calculation: ['Article 7(11), calculation of recycled content', 'Art. 7 ust. 11, obliczanie recyklatu', 'Artikel 7 Absatz 11, Berechnung des Rezyklatanteils'],
  rv_art_12_1_material_label: ['Article 12(1), material label', 'Art. 12 ust. 1, etykieta materiałowa', 'Artikel 12 Absatz 1, Materialkennzeichnung'],
  rv_art_12_1_substances_marking: ['Article 12(1), marking of substances', 'Art. 12 ust. 1, oznaczenie substancji', 'Artikel 12 Absatz 1, Kennzeichnung von Stoffen'],
  rv_art_12_2_reusable_label: ['Article 12(2), re-usable label', 'Art. 12 ust. 2, etykieta opakowania wielokrotnego użytku', 'Artikel 12 Absatz 2, Mehrwegkennzeichnung'],
  rv_art_12_4_recycled_content_label: ['Article 12(4), recycled content label', 'Art. 12 ust. 4, etykieta recyklatu', 'Artikel 12 Absatz 4, Rezyklatkennzeichnung'],
  rv_art_12_5_label_presentation: ['Article 12(5), presentation of the label', 'Art. 12 ust. 5, sposób umieszczenia etykiety', 'Artikel 12 Absatz 5, Anbringung der Kennzeichnung'],
  rf_parameter: ['Parameter of Table 4', 'Parametr z tabeli 4', 'Parameter der Tabelle 4'],
  rf_itemReference: ['Reference of the element', 'Oznaczenie elementu', 'Kennung des Elements'],
  rf_materialDescription: ['Material', 'Materiał', 'Material'],
  rf_adhesiveType: ['Type of glue or adhesive', 'Rodzaj kleju', 'Art des Leims oder Klebstoffs'],
  rf_coveragePercent: ['Coverage rate (%)', 'Stopień pokrycia (%)', 'Deckungsgrad (%)'],
  rf_separableByEndUser: ['Separable by hand by the end user', 'Oddzielany ręcznie przez użytkownika', 'Vom Endnutzer von Hand trennbar'],
  rf_separableInProcessing: ['Separable in processing plants', 'Oddzielany w zakładach przetwarzania', 'In Verarbeitungsanlagen trennbar'],
  rf_firmlyAttached: ['Firmly attached', 'Trwale przymocowany', 'Fest verbunden'],
  rf_washableAdhesive: ['Washable adhesive', 'Klej zmywalny', 'Abwaschbarer Klebstoff'],
  rf_containsSubstancesOfConcern: ['Contains substances of concern', 'Zawiera substancje potencjalnie niebezpieczne', 'Enthält besorgniserregende Stoffe'],
  rv_additives: ['Additives', 'Dodatki', 'Zusatzstoffe'],
  rv_labels: ['Labels', 'Etykiety', 'Etiketten'],
  rv_sleeves: ['Sleeves', 'Rękawy', 'Sleeves'],
  rv_closures_small_components: ['Closures and other small components', 'Zamknięcia i inne małe elementy', 'Verschlüsse und andere kleine Bestandteile'],
  rv_adhesives: ['Adhesives', 'Kleje', 'Klebstoffe'],
  rv_colours: ['Colours', 'Barwniki', 'Farben'],
  rv_material_composition: ['Material composition', 'Skład materiałowy', 'Materialzusammensetzung'],
  rv_barriers_coatings: ['Barriers and coatings', 'Bariery i powłoki', 'Barrieren und Beschichtungen'],
  rv_inks_lacquers_printing_coding: ['Inks, lacquers, printing and coding', 'Farby, lakiery, nadruk i kodowanie', 'Druckfarben, Lacke, Druck und Codierung'],
  rv_product_residues_ease_of_emptying: ['Product residues and ease of emptying', 'Pozostałości produktu i opróżnialność', 'Produktreste und Entleerbarkeit'],
  rv_ease_of_dismantling: ['Ease of dismantling', 'Łatwość rozdzielenia', 'Leichte Demontierbarkeit'],
  rf_postConsumer: ['Post-consumer plastic waste', 'Odpady pokonsumenckie', 'Kunststoffabfälle nach dem Verbrauch'],
  rf_installationName: ['Recycling installation', 'Instalacja recyklingu', 'Recyclinganlage'],
  rf_installationReference: ['Permit or reference of the installation', 'Pozwolenie lub numer instalacji', 'Genehmigung oder Kennung der Anlage'],
  rf_installationCountry: ['Country of the installation', 'Państwo instalacji', 'Land der Anlage'],
  rf_industrialEmissionsDirectiveApplies: ['Directive 2010/75/EU applies', 'Objęta dyrektywą 2010/75/UE', 'Richtlinie 2010/75/EU gilt'],
  rf_thirdCountryEmissionRulesEquivalent: ['Emission rules equivalent (third country)', 'Zasady emisyjne równoważne (państwo trzecie)', 'Emissionsvorschriften gleichwertig (Drittland)'],
  rf_collectionStandardEquivalent: ['Collection standard equivalent (third country)', 'Standard zbiórki równoważny (państwo trzecie)', 'Sammelstandard gleichwertig (Drittland)'],
  rf_recyclingTechnology: ['Recycling technology', 'Technologia recyklingu', 'Recyclingtechnologie'],
  rf_part: ['Category or own brand', 'Kategoria lub marka własna', 'Kategorie oder Eigenmarke'],
  rv_art_29_7_a: ['29(7)(a): highly perishable beverages, milk and dairy analogues', '29 ust. 7 lit. a: napoje łatwo psujące się, mleko i analogi', '29 Abs. 7 Buchst. a: leicht verderbliche Getränke, Milch und Analoge'],
  rv_art_29_7_b: ['29(7)(b): categories of grapevine products', '29 ust. 7 lit. b: kategorie wyrobów winiarskich', '29 Abs. 7 Buchst. b: Kategorien von Weinbauerzeugnissen'],
  rv_art_29_7_c: ['29(7)(c): aromatised wine products', '29 ust. 7 lit. c: aromatyzowane produkty sektora wina', '29 Abs. 7 Buchst. c: aromatisierte Weinerzeugnisse'],
  rv_art_29_7_d: ['29(7)(d): similar fermented beverages (CN 2206 00)', '29 ust. 7 lit. d: podobne napoje fermentowane (CN 2206 00)', '29 Abs. 7 Buchst. d: ähnliche gegorene Getränke (KN 2206 00)'],
  rv_art_29_7_e: ['29(7)(e): spirit drinks (CN 2208)', '29 ust. 7 lit. e: napoje spirytusowe (CN 2208)', '29 Abs. 7 Buchst. e: Spirituosen (KN 2208)'],
  rv_own_brand: ['Own brand', 'Marka własna', 'Eigenmarke'],
  rf_poolCode: ['Reference of the pool', 'Oznaczenie puli', 'Kennung des Pools'],
  rf_beverageCategory: ['Beverage category', 'Kategoria napojów', 'Getränkekategorie'],
  rf_marketSharePercent: ['Market share of the pool (%)', 'Udział puli w rynku (%)', 'Marktanteil des Pools (%)'],
  rf_sameBrandName: ['Same brand name', 'Ta sama marka', 'Derselbe Markenname'],
  rf_contactPoint: ['Contact point', 'Punkt kontaktowy', 'Kontaktstelle'],
  rf_memberOperatorId: ['Final distributor in the pool', 'Dystrybutor w puli', 'Endvertreiber im Pool'],
  rf_included: ['Included in the pool', 'Należy do puli', 'Im Pool enthalten'],
  rf_competentAuthority: ['Competent authority', 'Właściwy organ', 'Zuständige Behörde'],
  rf_submissionReference: ['Reference of the submission', 'Numer zgłoszenia', 'Kennung der Einreichung'],
  rf_notificationKind: ['Kind of notification', 'Rodzaj zgłoszenia', 'Art der Mitteilung'],
  rv_changed_information: ['Changed information', 'Zmiana danych', 'Geänderte Angaben'],
  rv_permanent_cessation: ['Permanent cessation', 'Trwałe zaprzestanie', 'Dauerhafte Einstellung'],
  rf_draftReference: ['Draft reference (may change)', 'Numer projektu (może się zmienić)', 'Entwurfskennung (Änderungen möglich)'],
  rf_personType: ['Legal or natural person', 'Osoba prawna czy fizyczna', 'Juristische oder natürliche Person'],
  rv_legal_person: ['Legal person', 'Osoba prawna', 'Juristische Person'],
  rv_natural_person: ['Natural person', 'Osoba fizyczna', 'Natürliche Person'],
  rf_firstName: ['First name', 'Imię', 'Vorname'],
  rf_lastName: ['Last name', 'Nazwisko', 'Nachname'],
  rf_streetName: ['Street name', 'Ulica', 'Straße'],
  rf_streetNumber: ['Street number', 'Numer', 'Hausnummer'],
  rf_province: ['Province', 'Województwo lub region', 'Provinz oder Region'],
  rf_otherIdentification: ['Other identification (third country)', 'Inna identyfikacja (państwo trzecie)', 'Sonstige Kennung (Drittland)'],
  rf_contactPersonFirstName: ['Contact person: first name', 'Osoba kontaktowa: imię', 'Kontaktperson: Vorname'],
  rf_contactPersonLastName: ['Contact person: last name', 'Osoba kontaktowa: nazwisko', 'Kontaktperson: Nachname'],
  rf_contactPersonPhone: ['Contact person: phone', 'Osoba kontaktowa: telefon', 'Kontaktperson: Telefon'],
  rf_contactPersonEmail: ['Contact person: e-mail', 'Osoba kontaktowa: e-mail', 'Kontaktperson: E-Mail'],
  rf_contactPersonStreetName: ['Contact person: street', 'Osoba kontaktowa: ulica', 'Kontaktperson: Straße'],
  rf_contactPersonStreetNumber: ['Contact person: street number', 'Osoba kontaktowa: numer', 'Kontaktperson: Hausnummer'],
  rf_contactPersonPostalCode: ['Contact person: postal code', 'Osoba kontaktowa: kod pocztowy', 'Kontaktperson: Postleitzahl'],
  rf_contactPersonCity: ['Contact person: city', 'Osoba kontaktowa: miejscowość', 'Kontaktperson: Ort'],
  rf_contactPersonCountry: ['Contact person: country', 'Osoba kontaktowa: państwo', 'Kontaktperson: Land'],
  rf_wasteManagementSystem: ['System of packaging waste management', 'System gospodarowania odpadami opakowaniowymi', 'System der Verpackungsabfallbewirtschaftung'],
  rf_categoryCode: ['Category number of the draft', 'Numer kategorii z projektu', 'Kategorienummer des Entwurfs'],
  'rv_4.1': ['4.1: single-use beverage container, ferrous metal, up to 3 l', '4.1: jednorazowy pojemnik na napoje, metal żelazny, do 3 l', '4.1: Einweg-Getränkebehälter, Eisenmetall, bis 3 l'],
  'rv_5.1': ['5.1: single-use beverage container, aluminium, rigid, up to 3 l', '5.1: jednorazowy pojemnik na napoje, aluminium, sztywny, do 3 l', '5.1: Einweg-Getränkebehälter, Aluminium, starr, bis 3 l'],
  'rv_10.1': ['10.1: single-use beverage bottle of PE, up to 3 l', '10.1: jednorazowa butelka na napoje z PE, do 3 l', '10.1: Einweg-Getränkeflasche aus PE, bis 3 l'],
  'rv_12.1': ['12.1: single-use plastic beverage bottle, PP, up to 3 l', '12.1: jednorazowa butelka na napoje z PP, do 3 l', '12.1: Einweg-Getränkeflasche aus PP, bis 3 l'],
  'rv_14.1': ['14.1: single-use plastic beverage bottle, HDPE or PP, up to 3 l', '14.1: jednorazowa butelka na napoje z HDPE lub PP, do 3 l', '14.1: Einweg-Getränkeflasche aus HDPE oder PP, bis 3 l'],
  'rv_15.1': ['15.1: single-use plastic beverage bottle, PS or XPS, up to 3 l', '15.1: jednorazowa butelka na napoje z PS lub XPS, do 3 l', '15.1: Einweg-Getränkeflasche aus PS oder XPS, bis 3 l'],
  rv_23: ['23: any other material', '23: każdy inny materiał', '23: sonstiges Material'],
};
