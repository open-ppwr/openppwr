// SPDX-License-Identifier: Apache-2.0
//
// Screens of the records behind migrations 120 to 123, in the format of `registers-spec.js`.
//
//   substance-report-links   the test report of the technical documentation a substance result comes from (Article 5(6))   - packaging
//
//   language-records         languages understood, required and used (Articles 16(1) and 39(2))                           - packaging
//   innovative-decisions     the decision of a competent authority on the innovative status (Article 6(10))              - packaging
//   packaging-marks          the inventory of the marks on a packaging (Article 12(8))                                    - packaging
//
// A screen records what a person states.

export const INNOVATIVE_DECISIONS = ['considered_innovative', 'considered_not_innovative', 'no_decision_received'];
export const MARK_KINDS = ['label', 'mark', 'symbol', 'inscription'];
export const MARK_SUBJECTS = ['sustainability_requirements', 'packaging_characteristics', 'waste_management_options', 'other'];
export const SUBSTANCE_RESULT_KINDS = ['heavy_metal', 'pfas'];
export const LANGUAGE_RECORD_KINDS = ['understood_by_manufacturer', 'required_by_member_state', 'supplier_information', 'technical_documentation', 'declaration_of_conformity'];

const field = (name, type, options = {}) => ({ name, type, ...options });
const text = (name, options) => field(name, 'text', options);
const date = (name, options) => field(name, 'date', options);
const country = (name, options) => field(name, 'country', options);
const tri = (name, options) => field(name, 'tri', options);
const substanceResult = (name, options) => field(name, 'substanceResult', options);
const choice = (name, options_, options) => field(name, 'enum', { options: options_, ...options });
const evidence = () => ({ ...field('evidenceId', 'uuid'), type: 'evidenceFile' });
const supersedes = () => field('supersedesId', 'uuid', { hidden: true });
const col = (name, type = 'text', options = {}) => ({ name, type, ...options });
const stateColumns = [col('superseded', 'state')];

export const DECLARED_REGISTERS = [
  {
    id: 'substance-report-links', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/substance-report-links' },
    columns: [col('resultKind', 'enum'), col('resultId', 'text'), col('reportReference', 'text', { fact: true }), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/substance-report-links', permission: 'packaging:write', correction: true,
      fields: [choice('resultKind', SUBSTANCE_RESULT_KINDS, { required: true }), substanceResult('resultId', { required: true }), text('reportReference', { required: true }), date('statedOn', { required: true }), supersedes()],
    },
  },
  {
    id: 'language-records', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/language-records' },
    columns: [col('recordKind', 'enum'), col('languageCode', 'text', { fact: true }), col('countryCode'), col('supplierId'), col('applies', 'tri'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/language-records', permission: 'packaging:write', correction: true,
      fields: [
        choice('recordKind', LANGUAGE_RECORD_KINDS, { required: true }), text('languageCode', { required: true }),
        country('countryCode', { showIf: (values) => values.recordKind === 'required_by_member_state' }),
        text('supplierId', { showIf: (values) => values.recordKind === 'supplier_information' }),
        tri('applies', { required: true }), date('statedOn', { required: true }), supersedes(),
      ],
    },
  },
  {
    id: 'innovative-decisions', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/innovative-decisions' },
    columns: [col('countryCode'), col('decision', 'enum'), col('decidedOn', 'date'), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/innovative-decisions', permission: 'packaging:write', correction: true,
      fields: [
        country('countryCode', { required: true }), choice('decision', INNOVATIVE_DECISIONS, { required: true }),
        date('decidedOn', { showIf: (values) => values.decision !== 'no_decision_received' }), date('statedOn', { required: true }), evidence(), supersedes(),
      ],
    },
  },
  {
    id: 'packaging-marks', group: 'documentation', scope: 'packaging', view: 'rows', current: true,
    list: { route: '/v2/packaging/:id/marks' },
    columns: [col('markReference'), col('markKind', 'enum'), col('description'), col('concerns', 'enum'), col('present', 'tri'), col('likelyToMislead', 'tri', { fact: true }), col('statedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v2/packaging/:id/marks', permission: 'packaging:write', correction: true,
      fields: [
        text('markReference', { required: true }), choice('markKind', MARK_KINDS, { required: true }), text('description', { required: true }),
        choice('concerns', MARK_SUBJECTS, { required: true }), tri('present', { required: true }), tri('likelyToMislead'),
        date('statedOn', { required: true }), evidence(), supersedes(),
      ],
    },
  },
];

export const DECLARED_INDEX = Object.freeze({
  'innovative-decisions': { roles: ['producer'], provisions: ['Art. 6(10)'] },
  'packaging-marks': { roles: ['producer'], provisions: ['Art. 12(8)'] },
  'language-records': { roles: ['producer'], provisions: ['Art. 16(1)', 'Art. 39(2)'] },
  'substance-report-links': { roles: ['producer'], provisions: ['Art. 5(6)'] },
});

export const DECLARED_COPY = {
  rg_packaging_marks: ['Marks on the packaging', 'Oznaczenia na opakowaniu', 'Kennzeichnungen der Verpackung'],
  rgHelp_packaging_marks: [
    'Each label, mark, symbol or inscription on the packaging, what it is about and whether it is likely to mislead (Article 12(8)). A removed mark is corrected with "no" for present. An entry that is not judged stays unknown.',
    'Każda etykieta, oznaczenie, symbol lub napis na opakowaniu, czego dotyczy i czy może wprowadzać w błąd (art. 12 ust. 8). Usunięte oznaczenie koryguje się przez „nie” w polu obecności. Wpis bez oceny pozostaje nieznany.',
    'Jedes Etikett, jede Markierung, jedes Symbol oder jede Aufschrift der Verpackung, worauf sie sich bezieht und ob sie irreführen kann (Artikel 12 Absatz 8). Eine entfernte Kennzeichnung wird mit „nein“ bei „vorhanden“ berichtigt. Ein nicht beurteilter Eintrag bleibt unbekannt.',
  ],
  rf_markReference: ['Reference of the mark', 'Numer oznaczenia', 'Kennung der Kennzeichnung'],
  rf_markKind: ['Kind of mark', 'Rodzaj oznaczenia', 'Art der Kennzeichnung'],
  rf_concerns: ['What it is about', 'Czego dotyczy', 'Worauf sie sich bezieht'],
  rf_present: ['Present on the packaging', 'Obecne na opakowaniu', 'Auf der Verpackung vorhanden'],
  rf_likelyToMislead: ['Likely to mislead or confuse', 'Może wprowadzać w błąd', 'Kann irreführen oder verwirren'],
  rv_label: ['Label', 'Etykieta', 'Etikett'],
  rv_mark: ['Mark', 'Znak', 'Markierung'],
  rv_symbol: ['Symbol', 'Symbol', 'Symbol'],
  rv_inscription: ['Inscription', 'Napis', 'Aufschrift'],
  rv_sustainability_requirements: ['Sustainability requirements', 'Wymagania zrównoważonego rozwoju', 'Nachhaltigkeitsanforderungen'],
  rv_packaging_characteristics: ['Other packaging characteristics', 'Inne cechy opakowania', 'Sonstige Verpackungsmerkmale'],
  rv_waste_management_options: ['Waste management options', 'Możliwości gospodarowania odpadami', 'Möglichkeiten der Abfallbewirtschaftung'],
  rv_other: ['Something else', 'Coś innego', 'Etwas anderes'],
  rg_innovative_decisions: ['Decisions on the innovative status', 'Decyzje o statusie opakowania innowacyjnego', 'Entscheidungen zum innovativen Status'],
  rgHelp_innovative_decisions: [
    'What the competent authority of a Member State decided about the innovative status, or that no decision was received (Article 6(10)). One record per Member State; a later decision corrects it.',
    'Co właściwy organ państwa członkowskiego zdecydował o statusie opakowania innowacyjnego albo informacja, że decyzji nie otrzymano (art. 6 ust. 10). Jeden zapis na państwo; późniejsza decyzja go koryguje.',
    'Was die zuständige Behörde eines Mitgliedstaats zum innovativen Status entschieden hat oder dass keine Entscheidung vorliegt (Artikel 6 Absatz 10). Ein Eintrag je Mitgliedstaat; eine spätere Entscheidung berichtigt ihn.',
  ],
  rf_decision: ['Decision', 'Decyzja', 'Entscheidung'],
  rf_decidedOn: ['Date of the decision', 'Data decyzji', 'Datum der Entscheidung'],
  rv_considered_innovative: ['Considered innovative', 'Uznane za innowacyjne', 'Als innovativ angesehen'],
  rv_considered_not_innovative: ['Considered not innovative (refused)', 'Uznane za nieinnowacyjne (odmowa)', 'Als nicht innovativ angesehen (abgelehnt)'],
  rv_no_decision_received: ['No decision received', 'Nie otrzymano decyzji', 'Keine Entscheidung erhalten'],
  rg_language_records: ['Languages', 'Języki', 'Sprachen'],
  rgHelp_language_records: [
    'One row per language: understood by the manufacturer, required by a Member State, or used by the information of a supplier, the technical documentation or the EU declaration (Articles 16(1) and 39(2)). Write the language as two letters, for example de. A language that no longer applies is corrected with "no".',
    'Jeden wiersz na język: zrozumiały dla wytwórcy, wymagany przez państwo członkowskie albo użyty w informacjach dostawcy, dokumentacji technicznej lub deklaracji zgodności UE (art. 16 ust. 1 i art. 39 ust. 2). Język wpisuje się dwiema literami, np. de. Język, który przestał obowiązywać, koryguje się na „nie”.',
    'Eine Zeile je Sprache: vom Erzeuger verstanden, von einem Mitgliedstaat verlangt oder verwendet in den Informationen eines Lieferanten, der technischen Dokumentation oder der EU-Konformitätserklärung (Artikel 16 Absatz 1 und Artikel 39 Absatz 2). Die Sprache wird mit zwei Buchstaben angegeben, zum Beispiel de. Eine nicht mehr geltende Sprache wird mit „nein“ berichtigt.',
  ],
  rf_recordKind: ['Kind of record', 'Rodzaj zapisu', 'Art des Eintrags'],
  rf_languageCode: ['Language (two letters)', 'Język (dwie litery)', 'Sprache (zwei Buchstaben)'],
  rv_understood_by_manufacturer: ['Understood by the manufacturer', 'Zrozumiały dla wytwórcy', 'Vom Erzeuger verstanden'],
  rv_required_by_member_state: ['Required by a Member State', 'Wymagany przez państwo członkowskie', 'Von einem Mitgliedstaat verlangt'],
  rv_supplier_information: ['Information of a supplier', 'Informacje dostawcy', 'Informationen eines Lieferanten'],
  rv_technical_documentation: ['Technical documentation', 'Dokumentacja techniczna', 'Technische Dokumentation'],
  rv_declaration_of_conformity: ['EU declaration of conformity', 'Deklaracja zgodności UE', 'EU-Konformitätserklärung'],
  rg_substance_report_links: ['Test reports behind substance results', 'Sprawozdania z badań stojące za wynikami substancji', 'Prüfberichte zu Stoffergebnissen'],
  rgHelp_substance_report_links: [
    'For each heavy-metal or PFAS result, the test report of the technical documentation it comes from, named by its reference in the latest version (Article 5(6)). The identifier of the result is shown in the register of results.',
    'Dla każdego wyniku metalu ciężkiego lub PFAS: sprawozdanie z badań z dokumentacji technicznej, z którego pochodzi, wskazane jego numerem z najnowszej wersji (art. 5 ust. 6). Identyfikator wyniku widać w rejestrze wyników.',
    'Zu jedem Ergebnis zu Schwermetallen oder PFAS der Prüfbericht der technischen Dokumentation, aus dem es stammt, benannt mit seiner Angabe in der neuesten Fassung (Artikel 5 Absatz 6). Die Kennung des Ergebnisses steht im Ergebnisregister.',
  ],
  rf_resultKind: ['Kind of result', 'Rodzaj wyniku', 'Art des Ergebnisses'],
  rf_resultId: ['Identifier of the result', 'Identyfikator wyniku', 'Kennung des Ergebnisses'],
  rf_reportReference: ['Reference of the test report', 'Numer sprawozdania z badań', 'Angabe des Prüfberichts'],
  rv_heavy_metal: ['Heavy metal', 'Metal ciężki', 'Schwermetall'],
  rv_pfas: ['PFAS', 'PFAS', 'PFAS'],
};
