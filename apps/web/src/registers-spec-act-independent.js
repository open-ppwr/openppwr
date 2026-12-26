// SPDX-License-Identifier: Apache-2.0
//
// Screens of facts the text of the Regulation names without a delegated or implementing act (migrations 130 to 132), in the format of
// `registers-spec.js`. A screen records what a person states; no screen judges it.
//
//   component-separability   integrated component that can become separated under mechanical stress (Article 6(9))  - packaging
//   label-statements         labels of Article 12(1), (2) and (4) and their placement (Article 12(5))                - packaging
//   data-carriers            QR codes and other data carriers (Article 12(1), (2) and (5))                           - packaging
//   sales-area-exemptions    facts of the exemptions of Article 29(11)                                               - operator

export const LABEL_KINDS = ['material_composition', 'reusable', 'recycled_content_share', 'biobased_plastic_share'];
export const LABEL_PLACEMENTS = ['packaging', 'grouped_packaging', 'single_readable_code'];
export const DATA_CARRIER_TYPES = ['qr_code', 'other_digital_carrier', 'electronically_readable_code'];
export const DATA_CARRIER_PLACEMENTS = ['packaging', 'grouped_packaging'];
export const TRIP_CALCULATIONS = ['trips_and_rotations', 'average_estimation', 'not_calculated'];

const field = (name, type, options = {}) => ({ name, type, ...options });
const text = (name, options) => field(name, 'text', options);
const date = (name, options) => field(name, 'date', options);
const country = (name, options) => field(name, 'country', options);
const integer = (name, options) => field(name, 'integer', options);
const number = (name, options) => field(name, 'number', options);
const tri = (name, options) => field(name, 'tri', options);
const choice = (name, choices, options) => field(name, 'enum', { options: choices, ...options });
const evidence = () => ({ ...field('evidenceId', 'uuid'), type: 'evidenceFile' });
const supersedes = () => field('supersedesId', 'uuid', { hidden: true });
const col = (name, type = 'text', options = {}) => ({ name, type, ...options });
const onlyWhen = (test) => ({ showIf: test });
const separable = onlyWhen((values) => values.separableUnderStress === 'true' || values.separableUnderStress === true);
const present = onlyWhen((values) => values.present === 'true' || values.present === true);

const rows = ({ id }, group, scope, route, permission, columns, fields) => ({
  id, group, scope, view: 'rows', current: true, list: { route },
  columns: [...columns, col('superseded', 'state')],
  write: { method: 'POST', route, permission, correction: true, fields: [...fields, supersedes()] },
});

export const ACT_INDEPENDENT_REGISTERS = [
  rows({ id: 'component-separability' }, 'documentation', 'packaging', '/v2/packaging/:id/component-separability-statements', 'packaging:write',
    [col('componentId'), col('separableUnderStress', 'tri', { fact: true }), col('separatesFromComponentId'), col('statedOn', 'date')],
    [text('componentId', { required: true }), tri('separableUnderStress', { required: true }), tri('separableInTransport', separable), tri('separableInSorting', separable),
      text('separatesFromComponentId', separable), text('basisDescription'), date('statedOn', { required: true }), evidence()]),
  rows({ id: 'label-statements' }, 'documentation', 'packaging', '/v2/packaging/:id/label-statements', 'packaging:write',
    [col('labelKind', 'enum'), col('present', 'tri', { fact: true }), col('placement', 'enum'), col('languageCodes'), col('statedOn', 'date')],
    [choice('labelKind', LABEL_KINDS, { required: true }), tri('present', { required: true }), choice('placement', LABEL_PLACEMENTS, present),
      text('placementReason', onlyWhen((values) => Boolean(values.placement) && values.placement !== 'packaging')), tri('visiblyLegiblyFirmly', present),
      tri('availableBeforeOnlinePurchase'), text('languageCodes'), tri('distinguishedAtPointOfSale', onlyWhen((values) => values.labelKind === 'reusable')),
      date('statedOn', { required: true }), evidence()]),
  rows({ id: 'data-carriers' }, 'documentation', 'packaging', '/v2/packaging/:id/data-carriers', 'packaging:write',
    [col('carrierReference'), col('carrierType', 'enum'), col('present', 'tri', { fact: true }), col('placement', 'enum'), col('statedOn', 'date')],
    [text('carrierReference', { required: true }), choice('carrierType', DATA_CARRIER_TYPES, { required: true }), tri('present', { required: true }),
      choice('placement', DATA_CARRIER_PLACEMENTS, present), text('encodedAddress'), tri('componentDestinationInformation'), tri('reuseSystemInformation'),
      tri('collectionPointInformation'), tri('labelInformation'), tri('tripTracking'), choice('tripCalculation', TRIP_CALCULATIONS), tri('visiblyLegiblyFirmly', present),
      tri('sharedWithProductInformation'), tri('easilyDistinguishable', onlyWhen((values) => values.sharedWithProductInformation === 'true' || values.sharedWithProductInformation === true)),
      tri('shownWithMarketing'), tri('personalDataLimitedToAccess'), date('statedOn', { required: true }), evidence()]),
  rows({ id: 'sales-area-exemptions' }, 'reuse', 'operator', '/v2/economic-operators/:id/sales-area-exemption-statements', 'gap:manage',
    [col('countryCode'), col('calendarYear'), col('salesAreaReference'), col('exemptedByMemberState', 'tri', { fact: true }), col('takeBackArranged', 'tri'), col('statedOn', 'date')],
    [country('countryCode', { required: true }), integer('calendarYear', { required: true, min: 2000, max: 2100 }), text('salesAreaReference', { required: true }), tri('onIsland'),
      integer('islandPopulation', { min: 0, max: 2000000000, ...onlyWhen((values) => values.onIsland === 'true' || values.onIsland === true) }),
      number('municipalityPopulationDensity', { min: 0, max: 1000000 }), tri('inPopulationCentreOver5000'), tri('exemptedByMemberState'),
      text('exemptionReference', onlyWhen((values) => values.exemptedByMemberState === 'true' || values.exemptedByMemberState === true)),
      tri('reusableBeveragesSold', onlyWhen((values) => values.exemptedByMemberState === 'true' || values.exemptedByMemberState === true)),
      tri('takeBackArranged', onlyWhen((values) => values.reusableBeveragesSold === 'true' || values.reusableBeveragesSold === true)),
      date('statedOn', { required: true }), evidence()]),
];

export const ACT_INDEPENDENT_INDEX = Object.freeze({
  'component-separability': { roles: ['producer'], provisions: ['Art. 6(9)'] },
  'label-statements': { roles: ['producer', 'importer'], provisions: ['Art. 12(1)', 'Art. 12(2)', 'Art. 12(4)', 'Art. 12(5)'] },
  'data-carriers': { roles: ['producer', 'importer'], provisions: ['Art. 12(1)', 'Art. 12(2)', 'Art. 12(5)'] },
  'sales-area-exemptions': { roles: ['distributor'], provisions: ['Art. 29(11)'] },
});

export const ACT_INDEPENDENT_COPY = {
  rg_component_separability: ['Components separating under stress', 'Rozdzielanie komponentów pod naprężeniem', 'Trennung von Bestandteilen unter Belastung'],
  rgHelp_component_separability: [
    'Whether an integrated component can become separated as a result of mechanical stress during transportation or sorting; such a component is assessed separately (Article 6(9)). The criteria wait for the acts; nothing is judged and the kind of the component is not changed.',
    'Czy komponent zintegrowany może się oddzielić wskutek naprężenia mechanicznego w transporcie lub sortowaniu; taki komponent ocenia się osobno (art. 6 ust. 9). Kryteria czekają na akty; nic nie jest oceniane, a rodzaj komponentu się nie zmienia.',
    'Ob sich ein integrierter Bestandteil durch mechanische Belastung beim Transport oder Sortieren lösen kann; ein solcher Bestandteil wird gesondert bewertet (Artikel 6 Absatz 9). Die Kriterien warten auf die Rechtsakte; nichts wird bewertet, die Art des Bestandteils bleibt unverändert.',
  ],
  rg_label_statements: ['Labels on the packaging', 'Etykiety na opakowaniu', 'Kennzeichnungen auf der Verpackung'],
  rgHelp_label_statements: [
    'Whether a label is there, where it is placed, in which languages, and whether it is available before an online purchase (Article 12(1), (2), (4) and (5)). The harmonised label waits for the implementing act; its content is not checked. The deposit label is recorded under the statements.',
    'Czy etykieta jest, gdzie ją umieszczono, w jakich językach i czy informacja jest dostępna przed zakupem przez internet (art. 12 ust. 1, 2, 4 i 5). Zharmonizowana etykieta czeka na akt wykonawczy; treść nie jest sprawdzana. Etykietę kaucyjną zapisuje się w oświadczeniach.',
    'Ob eine Kennzeichnung vorhanden ist, wo sie angebracht ist, in welchen Sprachen und ob die Angaben vor einem Online-Kauf verfügbar sind (Artikel 12 Absätze 1, 2, 4 und 5). Die harmonisierte Kennzeichnung wartet auf den Durchführungsrechtsakt; der Inhalt wird nicht geprüft. Die Pfandkennzeichnung wird unter den Erklärungen erfasst.',
  ],
  rg_data_carriers: ['QR codes and data carriers', 'Kody QR i nośniki danych', 'QR-Codes und Datenträger'],
  rgHelp_data_carriers: [
    'One data carrier and what it gives access to (Article 12(1), (2) and (5)). The specifications wait for the implementing act; nothing is judged and the address is not opened.',
    'Jeden nośnik danych i to, do czego daje dostęp (art. 12 ust. 1, 2 i 5). Specyfikacje czekają na akt wykonawczy; nic nie jest oceniane, a adres nie jest otwierany.',
    'Ein Datenträger und wozu er Zugang gibt (Artikel 12 Absätze 1, 2 und 5). Die Spezifikationen warten auf den Durchführungsrechtsakt; nichts wird bewertet, die Adresse wird nicht geöffnet.',
  ],
  rg_sales_area_exemptions: ['Exempted sales areas', 'Zwolnione powierzchnie sprzedaży', 'Befreite Verkaufsflächen'],
  rgHelp_sales_area_exemptions: [
    'Choose the final distributor. The facts about one sales area in one year and the exemption the Member State gives (Article 29(11)). The product compares no figure with the limits of the Article and decides no exemption.',
    'Wybierz dystrybutora końcowego. Fakty o jednej powierzchni sprzedaży w danym roku i zwolnienie przyznane przez państwo członkowskie (art. 29 ust. 11). Produkt nie porównuje liczb z progami artykułu i nie rozstrzyga o zwolnieniu.',
    'Den Endvertreiber wählen. Die Angaben zu einer Verkaufsfläche in einem Jahr und die vom Mitgliedstaat gewährte Befreiung (Artikel 29 Absatz 11). Das Produkt vergleicht keine Zahl mit den Grenzen des Artikels und entscheidet über keine Befreiung.',
  ],
  rf_separableUnderStress: ['Can separate under mechanical stress', 'Może się oddzielić pod naprężeniem', 'Kann sich unter Belastung lösen'],
  rf_separableInTransport: ['During transportation', 'Podczas transportu', 'Beim Transport'],
  rf_separableInSorting: ['During sorting', 'Podczas sortowania', 'Beim Sortieren'],
  rf_separatesFromComponentId: ['Separates from component', 'Oddziela się od komponentu', 'Löst sich von Bestandteil'],
  rf_labelKind: ['Kind of label', 'Rodzaj etykiety', 'Art der Kennzeichnung'],
  rv_recycled_content_share: ['Share of recycled content', 'Udział recyklatu', 'Rezyklatanteil'],
  rv_biobased_plastic_share: ['Share of bio-based plastic', 'Udział tworzyw z bioproduktów', 'Anteil biobasierter Kunststoffe'],
  rf_placement: ['Placement', 'Miejsce umieszczenia', 'Anbringungsort'],
  rv_packaging: ['On the packaging', 'Na opakowaniu', 'Auf der Verpackung'],
  rv_grouped_packaging: ['On the grouped packaging', 'Na opakowaniu zbiorczym', 'Auf der Sammelverpackung'],
  rv_single_readable_code: ['Single readable code or data carrier', 'Jeden kod lub nośnik danych', 'Ein lesbarer Code oder Datenträger'],
  rf_placementReason: ['Why not on the packaging', 'Dlaczego nie na opakowaniu', 'Warum nicht auf der Verpackung'],
  rf_visiblyLegiblyFirmly: ['Visible, legible and firmly affixed', 'Widoczne, czytelne i trwale naniesione', 'Sichtbar, lesbar und fest angebracht'],
  rf_availableBeforeOnlinePurchase: ['Available before online purchase', 'Dostępne przed zakupem przez internet', 'Vor dem Online-Kauf verfügbar'],
  rf_languageCodes: ['Languages (codes, e.g. pl,de)', 'Języki (kody, np. pl,de)', 'Sprachen (Codes, z. B. pl,de)'],
  rf_distinguishedAtPointOfSale: ['Distinguished from single-use at point of sale', 'Odróżnione od jednorazowych w punkcie sprzedaży', 'Am Verkaufsort von Einwegverpackungen unterschieden'],
  rf_carrierReference: ['Reference of the data carrier', 'Oznaczenie nośnika danych', 'Kennung des Datenträgers'],
  rf_carrierType: ['Type of data carrier', 'Rodzaj nośnika danych', 'Art des Datenträgers'],
  rv_qr_code: ['QR code', 'Kod QR', 'QR-Code'],
  rv_other_digital_carrier: ['Other open digital data carrier', 'Inny otwarty cyfrowy nośnik danych', 'Anderer offener digitaler Datenträger'],
  rv_electronically_readable_code: ['Electronically readable code', 'Kod odczytywalny elektronicznie', 'Elektronisch lesbarer Code'],
  rf_encodedAddress: ['Encoded address or identifier', 'Zakodowany adres lub identyfikator', 'Kodierte Adresse oder Kennung'],
  rf_componentDestinationInformation: ['Destination of each separate component', 'Przeznaczenie każdego odrębnego komponentu', 'Bestimmungsort jedes getrennten Bestandteils'],
  rf_reuseSystemInformation: ['Re-use system information', 'Informacje o systemie ponownego użycia', 'Angaben zum Wiederverwendungssystem'],
  rf_collectionPointInformation: ['Collection point information', 'Informacje o punktach zbiórki', 'Angaben zu Sammelstellen'],
  rf_labelInformation: ['Information of the labels', 'Informacje z etykiet', 'Angaben der Kennzeichnungen'],
  rf_tripTracking: ['Facilitates tracking of the packaging', 'Ułatwia śledzenie opakowania', 'Erleichtert die Rückverfolgung der Verpackung'],
  rf_tripCalculation: ['Trips and rotations', 'Przejścia i obroty', 'Umläufe und Rotationen'],
  rv_trips_and_rotations: ['Calculated', 'Obliczane', 'Berechnet'],
  rv_average_estimation: ['Average estimate', 'Średnie oszacowanie', 'Durchschnittsschätzung'],
  rv_not_calculated: ['Neither', 'Żadne', 'Keines'],
  rf_sharedWithProductInformation: ['Shared with product information', 'Wspólny z informacjami o produkcie', 'Gemeinsam mit Produktangaben'],
  rf_easilyDistinguishable: ['Both easily distinguishable', 'Obie informacje łatwe do rozróżnienia', 'Beide leicht unterscheidbar'],
  rf_shownWithMarketing: ['Shown with sales or marketing content', 'Wyświetlane z treściami sprzedażowymi lub marketingowymi', 'Mit Verkaufs- oder Werbeinhalten angezeigt'],
  rf_personalDataLimitedToAccess: ['Personal data limited to giving access', 'Dane osobowe tylko w celu udostępnienia informacji', 'Personendaten nur zur Gewährung des Zugangs'],
  rf_salesAreaReference: ['Reference of the sales area', 'Oznaczenie powierzchni sprzedaży', 'Kennung der Verkaufsfläche'],
  rf_onIsland: ['On an island', 'Na wyspie', 'Auf einer Insel'],
  rf_islandPopulation: ['Population of the island', 'Liczba mieszkańców wyspy', 'Einwohnerzahl der Insel'],
  rf_municipalityPopulationDensity: ['Municipality: inhabitants per km²', 'Gmina: mieszkańcy na km²', 'Gemeinde: Einwohner je km²'],
  rf_inPopulationCentreOver5000: ['In a population centre over 5 000 inhabitants', 'W ośrodku powyżej 5 000 mieszkańców', 'In einem Siedlungszentrum mit über 5 000 Einwohnern'],
  rf_exemptedByMemberState: ['Exempted by the Member State', 'Zwolnione przez państwo członkowskie', 'Vom Mitgliedstaat befreit'],
  rf_exemptionReference: ['National act or decision', 'Akt lub decyzja krajowa', 'Nationaler Rechtsakt oder Bescheid'],
  rf_reusableBeveragesSold: ['Sells in reusable packaging', 'Sprzedaje w opakowaniach wielokrotnego użytku', 'Verkauft in wiederverwendbaren Verpackungen'],
  rf_takeBackArranged: ['Take-back arranged', 'Zorganizowany odbiór zwrotny', 'Rücknahme eingerichtet'],
};
