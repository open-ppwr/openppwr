// SPDX-License-Identifier: Apache-2.0
//
// Screens of the registration records of Article 44 and Annex IX of Regulation (EU) 2025/40, in the format of `registers-spec.js`.
//
//   national-producer-registers   does the register of a Member State work, and from which day (Article 44(1))      - tenant
//   epr-simplified-thresholds     a lower threshold than 10 tonnes that a Member State set for a year (Article 44(8)) - tenant
//   epr-report-submissions        was the annual report of a year submitted (Article 44(7), (8), Annex IX Part B)   - operator
//   EPR_STATUS_REGISTRATION_FIELDS  the fields migration 091 adds to the producer status (`epr-status`): registration state,
//                                 application date, telephone numbers and the details of an organisation (Annex IX Part A)
//
// A screen records what a person states, with its source; it does not query a register and it does not say that a register
// accepted anything. The implementing act of Article 44(14) is not adopted, so no national format is kept.
//
// Wiring (the shared files are changed by the integration, not here): the three entries are appended to `REGISTERS` in
// `registers-spec.js`, the fields of `EPR_STATUS_REGISTRATION_FIELDS` and the two columns of `EPR_STATUS_REGISTRATION_COLUMNS` are
// added to the `epr-status` entry, `EPR_REGISTRATION_COPY` is spread into the rows of `registers-copy.js`, and
// `EPR_REGISTRATION_INDEX` into `registers-index.js`.

// The 27 Member States. The select of a country offers all countries; the API refuses the others.
export const REGISTRATION_STATES = ['not_registered', 'applied', 'registered'];
export const REPORT_KINDS = ['annex_ix_part_b_point_1', 'annex_ix_part_b_point_2'];
export const SUBMISSION_STATES = ['submitted', 'not_submitted'];
export const SUBMITTED_BY = ['producer', 'authorised_representative', 'producer_responsibility_organisation'];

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
const isValue = (name, expected) => (values) => values[name] === expected;
const isPro = isValue('fulfilmentMode', 'producer_responsibility_organisation');
const isState = (...states) => (values) => states.includes(values.registrationState);
const isSubmitted = isValue('submissionState', 'submitted');

export const EPR_REGISTRATION_REGISTERS = [
  {
    id: 'national-producer-registers', group: 'epr', scope: 'tenant', view: 'rows', current: true,
    list: { route: '/v1/national-producer-registers' },
    columns: [col('countryCode'), col('registerEstablished', 'tri', { fact: true }), col('operationalFrom', 'date', { fact: true }), col('sourceDescription', 'text'), col('sourceDatedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/national-producer-registers', permission: 'gap:manage', correction: true,
      fields: [
        country('countryCode', { required: true }), tri('registerEstablished', { required: true }), date('operationalFrom', { allowFuture: true, showIf: isValue('registerEstablished', true) }),
        text('sourceDescription', { required: true }), date('sourceDatedOn', { required: true }), supersedes(),
      ],
    },
  },
  {
    id: 'epr-simplified-thresholds', group: 'epr', scope: 'tenant', view: 'rows', current: true,
    list: { route: '/v1/epr-simplified-thresholds' },
    columns: [col('countryCode'), col('calendarYear', 'text'), col('thresholdTonnes', 'text'), col('sourceDescription', 'text'), col('sourceDatedOn', 'date'), ...stateColumns],
    write: {
      method: 'POST', route: '/v1/epr-simplified-thresholds', permission: 'gap:manage', correction: true,
      fields: [
        country('countryCode', { required: true }), integer('calendarYear', { required: true, min: 2000, max: 2100 }),
        number('thresholdTonnes', { required: true, min: 0, max: 9.999 }), text('sourceDescription', { required: true }), date('sourceDatedOn', { required: true }), supersedes(),
      ],
    },
  },
  {
    id: 'epr-report-submissions', group: 'epr', scope: 'operator', view: 'rows', current: true,
    list: { route: '/v1/economic-operators/:id/epr-report-submissions' },
    columns: [
      col('countryCode'), col('reportingYear', 'text'), col('reportKind', 'enum'), col('submissionState', 'enum'),
      col('submittedOn', 'date', { fact: true }), col('submittedBy', 'enum', { fact: true }), ...stateColumns,
    ],
    write: {
      method: 'POST', route: '/v1/economic-operators/:id/epr-report-submissions', permission: 'gap:manage', correction: true,
      fields: [
        country('countryCode', { required: true }), integer('reportingYear', { required: true, min: 2000, max: 2100 }), choice('reportKind', REPORT_KINDS, { required: true }),
        choice('submissionState', SUBMISSION_STATES, { required: true }), date('submittedOn', { showIf: isSubmitted }), choice('submittedBy', SUBMITTED_BY, { showIf: isSubmitted }),
        evidence(), supersedes(),
      ],
    },
  },
];

// Added to the fields of `epr-status` (after `registeredOn`, before `fulfilmentMode`), and its columns.
export const EPR_STATUS_REGISTRATION_FIELDS = [
  choice('registrationState', REGISTRATION_STATES), date('appliedOn', { showIf: isState('applied', 'registered') }),
  text('contactTelephone'), text('representativeTelephone'),
];
export const EPR_STATUS_ORGANISATION_FIELDS = [
  text('proStreetAndNumber', { showIf: isPro }), text('proPostalCode', { showIf: isPro }), text('proPlace', { showIf: isPro }),
  country('proCountryCode', { showIf: isPro }), text('proTelephone', { showIf: isPro }), text('proWebAddress', { showIf: isPro }),
  text('proEmail', { showIf: isPro }), text('proMandateReference', { showIf: isPro }), date('truthStatementOn', { showIf: isPro }),
];
export const EPR_STATUS_REGISTRATION_COLUMNS = [col('registrationState', 'enum', { fact: true }), col('appliedOn', 'date', { fact: true })];

export const EPR_REGISTRATION_INDEX = {
  'national-producer-registers': { roles: ['producer'], provisions: ['Art. 44(1)'] },
  'epr-simplified-thresholds': { roles: ['producer'], provisions: ['Art. 44(8)'] },
  'epr-report-submissions': { roles: ['producer'], provisions: ['Art. 44(7)', 'Art. 44(8)', 'Annex IX'] },
};

// One row is one string in three languages, `key: [en, pl, de]` (as in `registers-copy.js`). German regulatory wording is part of the
// pending human review (`REQUIRES HUMAN DE REGULATORY REVIEW`).
export const EPR_REGISTRATION_COPY = {
  rg_national_producer_registers: ['National registers of producers', 'Krajowe rejestry producentów', 'Nationale Herstellerregister'],
  rgHelp_national_producer_registers: [
    'Whether the register of a Member State works, and from which day, as stated by a person with the source and its date (Article 44(1)). A country with no entry is not recorded, which is not "no register". The product does not query a register.',
    'Czy rejestr państwa członkowskiego działa i od którego dnia, według oświadczenia osoby wraz ze źródłem i jego datą (art. 44 ust. 1). Kraj bez wpisu jest niezapisany, co nie znaczy „brak rejestru”. Produkt nie odpytuje rejestru.',
    'Ob das Register eines Mitgliedstaats in Betrieb ist und ab welchem Tag, nach Angabe einer Person mit Quelle und deren Datum (Artikel 44 Absatz 1). Ein Land ohne Eintrag ist nicht erfasst, das heißt nicht „kein Register“. Das Produkt fragt kein Register ab.',
  ],
  rg_epr_simplified_thresholds: ['Lower thresholds for the simplified report', 'Niższe progi sprawozdania uproszczonego', 'Niedrigere Schwellen für die vereinfachte Meldung'],
  rgHelp_epr_simplified_thresholds: [
    'A lower maximum threshold than 10 tonnes that a Member State set for a calendar year (Article 44(8)). Without an entry the figure of the text, 10 tonnes, applies.',
    'Niższy próg maksymalny niż 10 ton, który państwo członkowskie ustaliło na rok kalendarzowy (art. 44 ust. 8). Bez wpisu obowiązuje wartość z tekstu, 10 ton.',
    'Eine niedrigere Höchstschwelle als 10 Tonnen, die ein Mitgliedstaat für ein Kalenderjahr festgelegt hat (Artikel 44 Absatz 8). Ohne Eintrag gilt der Wert des Textes, 10 Tonnen.',
  ],
  rg_epr_report_submissions: ['Annual reports to the register', 'Sprawozdania roczne do rejestru', 'Jahresmeldungen an das Register'],
  rgHelp_epr_report_submissions: [
    'Whether the annual report of a producer for a full calendar year was submitted to the competent authority, and on which day (Article 44(7), (8), Annex IX Part B). The report content is not stored here, and an entry is not an acceptance by a register.',
    'Czy sprawozdanie roczne producenta za pełny rok kalendarzowy zostało złożone organowi właściwemu i którego dnia (art. 44 ust. 7 i 8, załącznik IX część B). Treść sprawozdania nie jest tu przechowywana, a wpis nie jest przyjęciem przez rejestr.',
    'Ob die Jahresmeldung eines Erzeugers für ein volles Kalenderjahr bei der zuständigen Behörde eingereicht wurde und an welchem Tag (Artikel 44 Absätze 7 und 8, Anhang IX Teil B). Der Inhalt der Meldung wird hier nicht gespeichert, und ein Eintrag ist keine Annahme durch ein Register.',
  ],
  rf_registerEstablished: ['Register works', 'Rejestr działa', 'Register in Betrieb'],
  rf_operationalFrom: ['Works from', 'Działa od', 'In Betrieb ab'],
  rf_sourceDescription: ['Source', 'Źródło', 'Quelle'],
  rf_sourceDatedOn: ['Date of the source', 'Data źródła', 'Datum der Quelle'],
  rf_calendarYear: ['Calendar year', 'Rok kalendarzowy', 'Kalenderjahr'],
  rf_thresholdTonnes: ['Threshold (tonnes, below 10)', 'Próg (tony, poniżej 10)', 'Schwelle (Tonnen, unter 10)'],
  rf_reportingYear: ['Reporting year', 'Rok sprawozdawczy', 'Berichtsjahr'],
  rf_reportKind: ['Kind of report', 'Rodzaj sprawozdania', 'Art der Meldung'],
  rf_submissionState: ['State of the report', 'Stan sprawozdania', 'Stand der Meldung'],
  rf_submittedOn: ['Submitted on', 'Złożono dnia', 'Eingereicht am'],
  rf_submittedBy: ['Submitted by', 'Złożył', 'Eingereicht von'],
  rv_annex_ix_part_b_point_1: ['Annex IX, Part B, point 1', 'Załącznik IX, część B, pkt 1', 'Anhang IX Teil B Nummer 1'],
  rv_annex_ix_part_b_point_2: ['Annex IX, Part B, point 2 (under 10 tonnes)', 'Załącznik IX, część B, pkt 2 (poniżej 10 ton)', 'Anhang IX Teil B Nummer 2 (unter 10 Tonnen)'],
  rv_submitted: ['Submitted', 'Złożone', 'Eingereicht'],
  rv_not_submitted: ['Not submitted', 'Niezłożone', 'Nicht eingereicht'],
  rf_registrationState: ['Registration state', 'Stan rejestracji', 'Registrierungsstand'],
  rv_not_registered: ['Not registered', 'Niezarejestrowany', 'Nicht registriert'],
  rv_applied: ['Application submitted', 'Wniosek złożony', 'Antrag gestellt'],
  rv_registered: ['Registered', 'Zarejestrowany', 'Registriert'],
  rf_appliedOn: ['Application submitted on', 'Wniosek złożono dnia', 'Antrag gestellt am'],
  rf_contactTelephone: ['Telephone of the producer (if any)', 'Telefon producenta (jeśli jest)', 'Telefon des Erzeugers (falls vorhanden)'],
  rf_representativeTelephone: ['Telephone of the authorised representative', 'Telefon upoważnionego przedstawiciela', 'Telefon des Bevollmächtigten'],
  rf_proStreetAndNumber: ['Organisation: street and number', 'Organizacja: ulica i numer', 'Organisation: Straße und Nummer'],
  rf_proPostalCode: ['Organisation: postal code', 'Organizacja: kod pocztowy', 'Organisation: Postleitzahl'],
  rf_proPlace: ['Organisation: place', 'Organizacja: miejscowość', 'Organisation: Ort'],
  rf_proCountryCode: ['Organisation: country', 'Organizacja: kraj', 'Organisation: Land'],
  rf_proTelephone: ['Organisation: telephone', 'Organizacja: telefon', 'Organisation: Telefon'],
  rf_proWebAddress: ['Organisation: web address', 'Organizacja: adres internetowy', 'Organisation: Webadresse'],
  rf_proEmail: ['Organisation: e-mail address', 'Organizacja: adres e-mail', 'Organisation: E-Mail-Adresse'],
  rf_proMandateReference: ['Mandate of the represented producer', 'Mandat reprezentowanego producenta', 'Mandat des vertretenen Erzeugers'],
  rf_truthStatementOn: ['Statement that the information is true, dated', 'Oświadczenie o prawdziwości informacji z dnia', 'Erklärung zur Richtigkeit der Angaben vom'],
};
