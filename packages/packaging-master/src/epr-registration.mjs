// SPDX-License-Identifier: Apache-2.0
//
// Registration of producers in the national registers and the annual reports to them: pure functions, no I/O, no database.
//
// Regulation (EU) 2025/40, Article 44 and Annex IX, official English text. Provisions read:
//
//   44(1)   "Each Member State shall, within 18 months of the date of entry into force of first implementing act adopted pursuant to
//           paragraph 14, establish a national register". Whether the register of a State works, and since when, is a fact a PERSON
//           states with its source and the date of the source (`national_producer_register_facts`). Nothing here knows which States
//           have a register, and no register is queried.
//   44(2)   "Producers shall be obliged to register in the register referred to in paragraph 1 of this Article in each Member State
//           where they make packaging or packaged products available on the territory of the Member State for the first time [...]
//           by submitting an application for registration". A producer that entrusted a producer responsibility organisation under
//           Article 46(1) is covered by the second sentence: "the obligations set out in this Article shall be met by that
//           organisation, unless otherwise specified by the Member State". The second part ("unless otherwise specified") is NOT
//           modelled: the product cannot know what a Member State specified, so a producer with a valid recorded agreement is
//           outside the producer's own registration duty and nothing says that the Member State specified otherwise.
//   44(4)   "Producers shall not make available packaging or packaged products on the territory of a Member State for the first time
//           [...] if they or, where applicable, in accordance with Article 45, their authorised representatives for the extended
//           producer responsibility are not registered in that Member State." An APPLICATION is not a registration: 44(2) is met by
//           a state `applied`, 44(4) needs `registered` on the day of first making available (P9 of the specification).
//   44(5)   "The application for registration shall include the information to be provided in accordance with Part A of Annex IX."
//   44(7)   "[...] shall submit the information set out in Part B, point 1, of Annex IX to the competent authority responsible for the
//           register, by 1 June for each full preceding calendar year." Who submits "as stipulated by national law" is a recorded
//           fact (`submitted_by`); the rule does not decide it.
//   44(8)   below 10 tonnes in a calendar year: Part B, point 2. A Member State "may, for a specific calendar year, set a lower maximum
//           threshold": a recorded fact below 10 t. The variant is information here, never a verdict.
//   44(12)  "shall, without undue delay, notify the competent authority of any changes to the information contained in the registration".
//           No number of days: a notification not yet made is open, never late.
//
// What this file guarantees, for every function:
//
//   * A missing record is never a finding. A country without a fact about its register, a producer without a state, a year without
//     a report row: the answer is `null` (unknown) with a named reason, never a pass and never a failure.
//   * A recorded violation is read on its own. One country that is unknown does not hide a violation recorded in another, and one
//     country that is fine does not make the unknown one fine: a count is positive as soon as one violation is recorded, and it is 0
//     only when every country in scope was determined.
//   * An obligation is never judged before its own date: not in a country whose register is not operating on the day of the
//     assessment, not for a first making available that lies in the future, not for a year whose 1 June has not passed.
//   * The implementing act of Article 44(14) (format of registration and reporting) is NOT adopted. Nothing here is a national format.

import { parseDecimal, pow10 } from './epr.mjs';

// ---------------------------------------------------------------------------------------------------
// Closed vocabularies

// The 27 Member States, ISO 3166-1 alpha-2 (Greece is GR, as in every other register of this product).
export const EU_MEMBER_STATES = Object.freeze(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']);
export const REGISTRATION_STATES = Object.freeze(['not_registered', 'applied', 'registered']);
export const REPORT_KINDS = Object.freeze(['annex_ix_part_b_point_1', 'annex_ix_part_b_point_2']);
export const SUBMISSION_STATES = Object.freeze(['submitted', 'not_submitted']);
export const SUBMITTED_BY = Object.freeze(['producer', 'authorised_representative', 'producer_responsibility_organisation']);
export const FULFILMENT_PRO = 'producer_responsibility_organisation';
// Article 44(8): "less than 10 tonnes during one calendar year". The only number of this file, and it is in the text.
export const SIMPLIFIED_REPORT_THRESHOLD_TONNES = 10;

export const REGISTRATION_NOTICE = Object.freeze({
  en: 'Working view of OpenPPWR. The implementing act of Article 44(14) of Regulation (EU) 2025/40 is not adopted; national registers, formats and deadlines remain separate. A recorded state is what a person stated, not an answer of a register. Not a declaration of compliance.',
  pl: 'Widok roboczy OpenPPWR. Akt wykonawczy z art. 44 ust. 14 rozporządzenia (UE) 2025/40 nie został przyjęty; krajowe rejestry, formaty i terminy pozostają odrębne. Zapisany stan jest tym, co wskazała osoba, a nie odpowiedzią rejestru. Nie jest deklaracją zgodności.',
  de: 'Arbeitsansicht von OpenPPWR. Der Durchführungsrechtsakt nach Artikel 44 Absatz 14 der Verordnung (EU) 2025/40 ist nicht erlassen; nationale Register, Formate und Fristen bleiben davon getrennt. Ein erfasster Zustand ist die Angabe einer Person, nicht die Antwort eines Registers. Keine Konformitätserklärung. REQUIRES HUMAN DE REGULATORY REVIEW.',
});

// ---------------------------------------------------------------------------------------------------
// Annex IX, Parts A and B, transcribed from the text and set against the columns that already exist.
//
// `quote` is a verbatim passage of the Annex (a test compares it with the text). `source` names where the data lives: a column that
// existed before migrations 090 to 092 is NOT stored a second time; `new` marks the columns those migrations add, and only where no
// column held the item. `required: false` is the Annex's own "if any" / "if available".

const A = (id, annex, quote, source, options = {}) => Object.freeze({ id, annex, quote, source: Object.freeze(source), required: true, when: 'always', ...options });

export const ANNEX_IX_PART_A = Object.freeze([
  // Point 1(a): the producer.
  A('a1a_name', 'Part A, point 1(a)', 'name and brand names (if available) under which the producer makes its packaging', { table: 'economic_operators', column: 'legal_name' }),
  A('a1a_brand_names', 'Part A, point 1(a)', 'name and brand names (if available) under which the producer makes its packaging', { table: 'producer_epr_status', column: 'brand_names' }, { required: false }),
  A('a1a_street_and_number', 'Part A, point 1(a)', 'street and number, country, telephone, if any, web address and e-mail address', { table: 'economic_operators', column: 'address_line' }),
  A('a1a_postal_code', 'Part A, point 1(a)', 'including postal code and place, street and number, country', { table: 'economic_operators', column: 'postal_code' }),
  A('a1a_place', 'Part A, point 1(a)', 'including postal code and place, street and number, country', { table: 'economic_operators', column: 'city' }),
  A('a1a_country', 'Part A, point 1(a)', 'including postal code and place, street and number, country', { table: 'economic_operators', column: 'country_code' }),
  A('a1a_telephone', 'Part A, point 1(a)', 'country, telephone, if any, web address and e-mail address', { table: 'producer_epr_status', column: 'contact_telephone', new: true }, { required: false }),
  A('a1a_web_address', 'Part A, point 1(a)', 'country, telephone, if any, web address and e-mail address', { table: 'economic_operators', column: 'website_url' }),
  A('a1a_email', 'Part A, point 1(a)', 'country, telephone, if any, web address and e-mail address', { table: 'economic_operators', column: 'contact_email' }),
  A('a1a_single_contact_point', 'Part A, point 1(a)', 'indicating a single contact point', { table: 'economic_operator_contact_points', column: 'single_point_of_contact' }),
  // Point 1(b): the authorised representative for the extended producer responsibility, where one is authorised.
  A('a1b_representative_name', 'Part A, point 1(b)', 'name and address including postal code and place, street and number, country, telephone and e-mail address of the authorised representative', { table: 'economic_operators', column: 'legal_name', via: 'epr_representative_mandates' }, { when: 'representative' }),
  A('a1b_representative_street_and_number', 'Part A, point 1(b)', 'name and address including postal code and place, street and number, country, telephone and e-mail address of the authorised representative', { table: 'economic_operators', column: 'address_line', via: 'epr_representative_mandates' }, { when: 'representative' }),
  A('a1b_representative_postal_code', 'Part A, point 1(b)', 'name and address including postal code and place, street and number, country, telephone and e-mail address of the authorised representative', { table: 'economic_operators', column: 'postal_code', via: 'epr_representative_mandates' }, { when: 'representative' }),
  A('a1b_representative_place', 'Part A, point 1(b)', 'name and address including postal code and place, street and number, country, telephone and e-mail address of the authorised representative', { table: 'economic_operators', column: 'city', via: 'epr_representative_mandates' }, { when: 'representative' }),
  A('a1b_representative_country', 'Part A, point 1(b)', 'name and address including postal code and place, street and number, country, telephone and e-mail address of the authorised representative', { table: 'economic_operators', column: 'country_code', via: 'epr_representative_mandates' }, { when: 'representative' }),
  A('a1b_representative_telephone', 'Part A, point 1(b)', 'name and address including postal code and place, street and number, country, telephone and e-mail address of the authorised representative', { table: 'producer_epr_status', column: 'representative_telephone', new: true }, { when: 'representative' }),
  A('a1b_representative_email', 'Part A, point 1(b)', 'name and address including postal code and place, street and number, country, telephone and e-mail address of the authorised representative', { table: 'economic_operators', column: 'contact_email', via: 'epr_representative_mandates' }, { when: 'representative' }),
  // Point 1(c): the national identification code.
  A('a1c_national_identification_code', 'Part A, point 1(c)', 'national identification code of the producer, including its trade register number or equivalent official registration number', { table: 'producer_epr_status', column: 'national_identification_code' }),
  A('a1c_tax_identification_number', 'Part A, point 1(c)', 'and the European or national tax identification number', { table: 'producer_epr_status', column: 'tax_identification_number' }),
  // Point 1(d): the declaration on Article 45, with the certificate of the organisation where Article 46(1) applies.
  A('a1d_responsibility_declaration', 'Part A, point 1(d)', 'a declaration on how the producer meets its responsibilities under Article 45', { table: 'producer_epr_status', column: 'fulfilment_mode' }),
  A('a1d_pro_certificate', 'Part A, point 1(d)', 'including a certificate issued by the producer responsibility organisation where Article 46(1) applies', { table: 'producer_epr_status', column: 'evidence_id' }, { when: 'pro' }),
  // Point 2: where a producer responsibility organisation is entrusted.
  A('a2_pro_name', 'Part A, point 2', 'the information to be provided by the producer shall include the name and contact details', { table: 'producer_epr_status', column: 'pro_name' }, { when: 'pro' }),
  A('a2_pro_street_and_number', 'Part A, point 2', 'including postal code and place, street and number, country, telephone, web address and e-mail address', { table: 'producer_epr_status', column: 'pro_street_and_number', new: true }, { when: 'pro' }),
  A('a2_pro_postal_code', 'Part A, point 2', 'including postal code and place, street and number, country, telephone, web address and e-mail address', { table: 'producer_epr_status', column: 'pro_postal_code', new: true }, { when: 'pro' }),
  A('a2_pro_place', 'Part A, point 2', 'including postal code and place, street and number, country, telephone, web address and e-mail address', { table: 'producer_epr_status', column: 'pro_place', new: true }, { when: 'pro' }),
  A('a2_pro_country', 'Part A, point 2', 'including postal code and place, street and number, country, telephone, web address and e-mail address', { table: 'producer_epr_status', column: 'pro_country_code', new: true }, { when: 'pro' }),
  A('a2_pro_telephone', 'Part A, point 2', 'including postal code and place, street and number, country, telephone, web address and e-mail address', { table: 'producer_epr_status', column: 'pro_telephone', new: true }, { when: 'pro' }),
  A('a2_pro_web_address', 'Part A, point 2', 'including postal code and place, street and number, country, telephone, web address and e-mail address', { table: 'producer_epr_status', column: 'pro_web_address', new: true }, { when: 'pro' }),
  A('a2_pro_email', 'Part A, point 2', 'including postal code and place, street and number, country, telephone, web address and e-mail address', { table: 'producer_epr_status', column: 'pro_email', new: true }, { when: 'pro' }),
  A('a2_pro_national_identification_code', 'Part A, point 2', 'the national identification code of the producer responsibility organisation, including the trade register number or an equivalent official registration number and the European or national tax identification number of the producer responsibility organisation', { table: 'producer_epr_status', column: 'pro_national_identification_code' }, { when: 'pro' }),
  A('a2_producer_mandate', 'Part A, point 2', "the represented producer's mandate", { table: 'producer_epr_status', column: 'pro_mandate_reference', new: true }, { when: 'pro' }),
  A('a2_truth_statement', 'Part A, point 2', 'a statement by the producer or, where applicable, producer’s authorised representative for the extended producer responsibility or the producer responsibility organisation stating that the information provided is true', { table: 'producer_epr_status', column: 'truth_statement_on', new: true }, { when: 'pro' }),
]);

// Point 3 is the information of an ORGANISATION that registers on behalf of the producers it represents. The registrant of this product is
// an operator; the data of the represented producers are their own status rows. Not modelled as a separate set of fields.
export const ANNEX_IX_PART_A_POINT_3 = Object.freeze({
  annex: 'Part A, point 3',
  quote: 'carries out the obligation to register set out in Article 44, it shall, in addition to the information required under point 1 of this Part, provide',
  modelled: false,
  reason: 'The registrant is the organisation, and each represented producer already has its own status row; no separate field set is kept.',
});

const B = (id, annex, quote, source, options = {}) => Object.freeze({ id, annex, quote, source: Object.freeze(source), ...options });

export const ANNEX_IX_PART_B = Object.freeze({
  point1: Object.freeze([
    B('b1a_national_identification_code', 'Part B, point 1(a)', 'national identification code of the producer', { table: 'producer_epr_status', column: 'national_identification_code' }),
    B('b1b_reporting_period', 'Part B, point 1(b)', 'reporting period', { table: 'epr_report_submissions', column: 'reporting_year' }),
    B('b1c_quantities_by_category', 'Part B, point 1(c)', 'quantities by weight of packaging categories as set out in Table 1 of Annex II', { table: 'packaging_market_quantities', column: 'quantity', computed: 'annual_statement.byCategory' }),
    B('b1d_arrangements', 'Part B, point 1(d)', 'arrangements to ensure the producer responsibility regarding the packaging made available for the first time', { table: 'producer_epr_status', column: 'fulfilment_mode' }),
  ]),
  point2: Object.freeze([
    B('b2a_national_identification_code', 'Part B, point 2(a)', 'national identification code of the producer', { table: 'producer_epr_status', column: 'national_identification_code' }),
    B('b2b_reporting_period', 'Part B, point 2(b)', 'reporting period', { table: 'epr_report_submissions', column: 'reporting_year' }),
    B('b2c_quantities_by_material', 'Part B, point 2(c)', 'information on packaging types set out in Table 1 of this point', { table: 'packaging_market_quantities', column: 'quantity', computed: 'annual_statement.byMaterial' }),
    B('b2d_arrangements', 'Part B, point 2(d)', 'arrangements to ensure the producer responsibility regarding the packaging made available for the first time', { table: 'producer_epr_status', column: 'fulfilment_mode' }),
  ]),
  // Article 44(10): reported by the organisation, the re-use system operator or the authority, not by a producer on its own account.
  point3: Object.freeze({
    annex: 'Part B, point 3', modelled: false,
    quote: 'quantities, by weight, per category of packaging waste, as defined in Table 2 of Annex II, collected in the Member State and sent for sorting',
    reason: 'Reported under Article 44(10) by an organisation, a re-use system operator or an authority; outside the producer registration and the reports of Article 44(7) and (8).',
  }),
});

// ---------------------------------------------------------------------------------------------------
// Small helpers

const isoDay = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
const inPeriod = (from, to, day) => (from === null || from === undefined || isoDay(from) <= day) && (to === null || to === undefined || day <= isoDay(to));
const dayOrNull = (value) => (value === null || value === undefined || value === '' ? null : isoDay(value));

/** The last day on which the report of `year` is "by 1 June" (Article 44(7)): 1 June of the following year. */
export const reportDeadline = (year) => `${year + 1}-06-01`;

// What the register of a country is on the day of the assessment, from the fact a person stated.
export function registerStatus(fact, day) {
  if (fact === null || fact === undefined) return { kind: 'unknown', from: null };
  if (fact.established === false) return { kind: 'absent', from: null };
  const from = dayOrNull(fact.operationalFrom);
  if (fact.established === true && from !== null) return { kind: day >= from ? 'operating' : 'not_yet', from };
  return { kind: 'unknown', from: null };
}

// Whether the producer's duties under Article 44 are met by an organisation on the day: 'valid', 'unclear' (PRO without the start of
// the agreement), or 'none'. Only a recorded agreement valid on the day removes the producer's own duty.
export function organisationCover(status, day) {
  if (!status || status.fulfilmentMode !== FULFILMENT_PRO) return 'none';
  const from = dayOrNull(status.proAgreementValidFrom);
  if (from === null) return 'unclear';
  return inPeriod(from, dayOrNull(status.proAgreementValidTo), day) ? 'valid' : 'none';
}

// ---------------------------------------------------------------------------------------------------
// Part A: completeness of the application (Article 44(5))

const addressOf = (operator) => ({
  street: hasText(operator?.addressLine), postal: hasText(operator?.postalCode), place: hasText(operator?.city), country: hasText(operator?.countryCode),
  email: hasText(operator?.contactEmail), web: hasText(operator?.websiteUrl), name: hasText(operator?.legalName),
});

/**
 * Which items of Part A the records of one producer in one Member State hold.
 *
 *   operator            { legalName, addressLine, postalCode, city, countryCode, contactEmail, websiteUrl }   (economic_operators)
 *   contactPointStated  true | false | null   the latest `single_point_of_contact` of the operator; null: none recorded
 *   status              the standing producer_epr_status row of the country, with the application columns
 *   representative      null (no current mandate) or { operator, telephone }
 *   usableEvidence      Set of evidence ids that are accepted, clean and not expired
 *
 * `complete` is true or null, never false: an item that is not recorded is a gap to fill, not a finding. `required: false` items
 * (the Annex's own "if any" and "if available") are shown and never block.
 */
export function computeApplicationCompleteness({ operator = null, contactPointStated = null, status = null, representative = null, usableEvidence = new Set() } = {}) {
  const own = addressOf(operator);
  const rep = addressOf(representative?.operator);
  const pro = status?.fulfilmentMode === FULFILMENT_PRO;
  const present = {
    a1a_name: own.name, a1a_brand_names: hasText(status?.brandNames), a1a_street_and_number: own.street, a1a_postal_code: own.postal, a1a_place: own.place,
    a1a_country: own.country, a1a_telephone: hasText(status?.contactTelephone), a1a_web_address: own.web, a1a_email: own.email,
    a1a_single_contact_point: contactPointStated === true,
    a1b_representative_name: rep.name, a1b_representative_street_and_number: rep.street, a1b_representative_postal_code: rep.postal,
    a1b_representative_place: rep.place, a1b_representative_country: rep.country, a1b_representative_telephone: hasText(representative?.telephone ?? status?.representativeTelephone),
    a1b_representative_email: rep.email,
    a1c_national_identification_code: hasText(status?.nationalIdentificationCode), a1c_tax_identification_number: hasText(status?.taxIdentificationNumber),
    a1d_responsibility_declaration: status?.fulfilmentMode === 'individual' || pro,
    a1d_pro_certificate: typeof status?.evidenceId === 'string' && usableEvidence.has(status.evidenceId),
    a2_pro_name: hasText(status?.proName), a2_pro_street_and_number: hasText(status?.proStreetAndNumber), a2_pro_postal_code: hasText(status?.proPostalCode),
    a2_pro_place: hasText(status?.proPlace), a2_pro_country: hasText(status?.proCountryCode), a2_pro_telephone: hasText(status?.proTelephone),
    a2_pro_web_address: hasText(status?.proWebAddress), a2_pro_email: hasText(status?.proEmail),
    a2_pro_national_identification_code: hasText(status?.proNationalIdentificationCode), a2_producer_mandate: hasText(status?.proMandateReference),
    a2_truth_statement: dayOrNull(status?.truthStatementOn) !== null,
  };
  const applies = (item) => item.when === 'always' || (item.when === 'pro' && pro) || (item.when === 'representative' && representative !== null);
  const items = ANNEX_IX_PART_A.map((item) => ({ id: item.id, annex: item.annex, required: item.required && applies(item), applies: applies(item), present: present[item.id] === true }));
  const missing = items.filter((item) => item.required && !item.present).map((item) => item.id);
  return { items, missing, complete: missing.length === 0 ? true : null };
}

// ---------------------------------------------------------------------------------------------------
// The inputs of the rules

const unique = (values) => [...new Set(values)];

// Years whose report is due by `day`: full calendar years of registration whose 1 June has passed. A year is full when the registration
// and the register both held on its first day. `start` is the later of the day of registration and the day the register began.
export function fullYearsDue(start, day) {
  const first = Number(start.slice(0, 4)) + (start.slice(5) === '01-01' ? 0 : 1);
  const current = Number(day.slice(0, 4));
  const last = day > `${current}-06-01` ? current - 1 : current - 2;
  const years = [];
  for (let year = first; year <= last; year += 1) years.push(year);
  return years;
}

const NULLS = Object.freeze({
  'derived.eprRegisterOperatingFirstMarketCount': null,
  'derived.eprRegisterOperatingRegistrationNumberMissingCount': null,
  'derived.eprRegistrationNotAppliedCount': null,
  'derived.eprAvailabilityUnderRegisterCount': null,
  'derived.eprMadeAvailableWhileUnregisteredCount': null,
  'derived.eprApplicationCountryCount': null,
  'derived.eprApplicationInformationComplete': null,
  'derived.eprReportingYearsDueCount': null,
  'derived.eprAnnualReportsLateOrMissingCount': null,
  'derived.eprRegisteredChangeCount': null,
  'derived.eprRegisteredChangesNotified': null,
});

// count: > 0 when at least one finding stands; 0 only when nothing was left undetermined; null otherwise.
const countOf = (found, undetermined) => (found > 0 ? found : (undetermined ? null : 0));

/**
 * The inputs of the five registration rules for ONE packaging.
 *
 *   markets        standing rows { countryCode, marketRole, firstMadeAvailableOn, withdrawnOn }
 *   references     standing EPR references { countryCode, producerOperatorId }
 *   statuses       standing producer statuses of the producers of the packaging, with registrationState, registeredOn, appliedOn and the
 *                  application columns
 *   registerFacts  standing facts { countryCode, established, operationalFrom }
 *   reports        standing report submissions { operatorId, countryCode, reportingYear, reportKind, submissionState, submittedOn }
 *   changes        standing registration change notifications { operatorId, countryCode, changedOn, notifiedOn }
 *   operators      { [operatorId]: operator row } for the producers and their representatives
 *   contactPoints  { [operatorId]: true | false | null }
 *   mandates       standing EPR mandates { operatorId, representativeOperatorId, countryCode, validFrom, validTo }
 *   usableEvidence Set of evidence ids that are accepted, clean and not expired
 *   at             the date of the assessment
 *
 * Every input is a count, a boolean or null; `reasons` explains each null in words a person can act on.
 */
export function computeRegistrationInputs({
  markets = [], references = [], statuses = [], registerFacts = [], reports = [], changes = [], operators = {}, contactPoints = {}, mandates = [],
  usableEvidence = new Set(), at = new Date(),
} = {}) {
  const day = isoDay(at instanceof Date ? at : new Date(at));
  const reasons = [];
  const note = (input, countryCode, reason) => reasons.push({ input, countryCode, reason });
  const inputs = { ...NULLS };
  if (markets.length === 0) {
    reasons.push({ input: 'derived.eprRegisterOperatingFirstMarketCount', countryCode: null, reason: 'no_market_recorded' });
    return { inputs, reasons };
  }

  const live = markets.filter((market) => market.withdrawnOn === null || market.withdrawnOn === undefined || isoDay(market.withdrawnOn) > day);
  const firstMarkets = live.filter((market) => market.marketRole === 'first_market');
  // A market with no stated role may be a first market: it cannot be called "not first", so the scope is open.
  const roleUnstated = live.some((market) => market.marketRole !== 'first_market' && market.marketRole !== 'subsequent_market');
  if (roleUnstated) note('derived.eprRegisterOperatingFirstMarketCount', null, 'market_role_not_stated');

  const referenceOf = (country) => references.find((item) => item.countryCode === country) ?? null;
  const statusOf = (operatorId, country) => statuses.find((item) => item.operatorId === operatorId && item.countryCode === country) ?? null;
  const factOf = (country) => registerFacts.find((item) => item.countryCode === country) ?? null;

  const context = (market) => {
    const producer = referenceOf(market.countryCode)?.producerOperatorId ?? null;
    return {
      market, country: market.countryCode, producer, status: producer === null ? null : statusOf(producer, market.countryCode),
      register: registerStatus(factOf(market.countryCode), day), firstOn: dayOrNull(market.firstMadeAvailableOn),
    };
  };
  const contexts = firstMarkets.map(context);

  // ---- Article 44(2): the producer registers --------------------------------------------------------
  {
    const input = 'derived.eprRegistrationNotAppliedCount';
    let duty = 0; let violations = 0; let open = roleUnstated; let numberMissing = 0;
    for (const c of contexts) {
      if (c.register.kind === 'unknown') { open = true; note(input, c.country, 'register_fact_not_recorded'); continue; }
      if (c.register.kind !== 'operating') continue; // no register working in the country on the day: no duty there
      // Without the date of the first making available it is not known whether the duty has arisen (Article 44(4) says the same of this fact).
      if (c.firstOn === null) { open = true; note(input, c.country, 'first_availability_date_not_recorded'); continue; }
      if (c.firstOn > day) continue; // not yet made available: the duty has not arisen
      if (c.producer === null) { open = true; note(input, c.country, 'no_producer_linked_to_market'); continue; }
      const cover = organisationCover(c.status, day);
      if (cover === 'valid') continue; // Article 44(2), second sentence
      if (cover === 'unclear') { open = true; note(input, c.country, 'pro_agreement_start_not_recorded'); continue; }
      duty += 1;
      const state = c.status?.registrationState ?? null;
      if (state === 'not_registered') violations += 1;
      else if (state !== 'applied' && state !== 'registered') { open = true; note(input, c.country, 'registration_state_not_recorded'); }
      const number = c.status?.registrationNumber ?? referenceOf(c.country)?.registrationReference ?? null;
      if (!(typeof number === 'string' && number.trim().length > 0)) numberMissing += 1;
    }
    inputs['derived.eprRegisterOperatingFirstMarketCount'] = countOf(duty, open);
    // For the rule that reads the recorded number: 0, or null while a number is missing or the register of a market is not known. Never positive,
    // because a missing number is a gap to fill and not a finding.
    inputs['derived.eprRegisterOperatingRegistrationNumberMissingCount'] = open || numberMissing > 0 ? null : 0;
    inputs[input] = violations > 0 ? violations : (open ? null : 0);
  }

  // ---- Article 44(4): not made available while unregistered -------------------------------------------
  {
    const input = 'derived.eprMadeAvailableWhileUnregisteredCount';
    let duty = 0; let violations = 0; let open = roleUnstated;
    // A first making available that happened stays a fact after the market is withdrawn, so withdrawn markets are judged too; and an agreement with
    // an organisation is read on the day of that making available, not on the day of the assessment.
    for (const c of markets.filter((item) => item.marketRole === 'first_market').map(context)) {
      if (c.register.kind === 'unknown') { open = true; note(input, c.country, 'register_fact_not_recorded'); continue; }
      if (c.register.kind !== 'operating') continue;
      if (c.firstOn === null) { open = true; note(input, c.country, 'first_availability_date_not_recorded'); continue; }
      if (c.firstOn > day) continue; // the first making available lies ahead
      if (c.firstOn < c.register.from) continue; // made available before the register existed: it could not be registered in
      if (c.producer === null) { open = true; note(input, c.country, 'no_producer_linked_to_market'); continue; }
      const cover = organisationCover(c.status, c.firstOn);
      if (cover === 'valid') continue;
      if (cover === 'unclear') { open = true; note(input, c.country, 'pro_agreement_start_not_recorded'); continue; }
      duty += 1;
      const state = c.status?.registrationState ?? null;
      if (state === 'registered') {
        const registeredOn = dayOrNull(c.status.registeredOn);
        if (registeredOn === null) { open = true; note(input, c.country, 'registered_on_not_recorded'); } else if (registeredOn > c.firstOn) violations += 1;
      } else if (state === 'applied' || state === 'not_registered') violations += 1;
      else { open = true; note(input, c.country, 'registration_state_not_recorded'); }
    }
    inputs['derived.eprAvailabilityUnderRegisterCount'] = countOf(duty, open);
    inputs[input] = violations > 0 ? violations : (open ? null : 0);
  }

  // ---- Article 44(5): the application holds the information of Part A ---------------------------------
  {
    const input = 'derived.eprApplicationInformationComplete';
    let applications = 0; let incomplete = false; let open = roleUnstated;
    for (const c of contexts) {
      if (c.register.kind === 'unknown') { open = true; note(input, c.country, 'register_fact_not_recorded'); continue; }
      if (c.register.kind !== 'operating') continue;
      if (c.producer === null) { open = true; note(input, c.country, 'no_producer_linked_to_market'); continue; }
      const state = c.status?.registrationState ?? null;
      if (state === 'not_registered') continue; // no application exists
      if (state !== 'applied' && state !== 'registered') { open = true; note(input, c.country, 'registration_state_not_recorded'); continue; }
      applications += 1;
      const mandate = mandates.find((item) => item.operatorId === c.producer && item.countryCode === c.country && inPeriod(item.validFrom, item.validTo, day)) ?? null;
      const representative = mandate === null ? null : { operator: operators[mandate.representativeOperatorId] ?? null, telephone: c.status?.representativeTelephone ?? null };
      const result = computeApplicationCompleteness({
        operator: operators[c.producer] ?? null, contactPointStated: contactPoints[c.producer] ?? null, status: c.status, representative, usableEvidence,
      });
      if (result.complete !== true) { incomplete = true; note(input, c.country, `application_information_missing:${result.missing.join(',')}`); }
    }
    inputs['derived.eprApplicationCountryCount'] = countOf(applications, open);
    inputs[input] = applications > 0 && !incomplete && !open ? true : null;
  }

  // ---- Article 44(7): the annual report by 1 June ------------------------------------------------------
  {
    const input = 'derived.eprAnnualReportsLateOrMissingCount';
    let due = 0; let violations = 0; let open = roleUnstated;
    for (const market of markets.filter((item) => item.marketRole === 'first_market')) {
      const country = market.countryCode;
      const producer = referenceOf(country)?.producerOperatorId ?? null;
      const register = registerStatus(factOf(country), day);
      if (register.kind === 'unknown') { open = true; note(input, country, 'register_fact_not_recorded'); continue; }
      if (register.kind !== 'operating') continue; // a register that did not hold for a full year leaves no year to report
      if (producer === null) { open = true; note(input, country, 'no_producer_linked_to_market'); continue; }
      const status = statusOf(producer, country);
      const state = status?.registrationState ?? null;
      if (state === 'applied' || state === 'not_registered') continue; // no full year of registration yet
      if (state !== 'registered') { open = true; note(input, country, 'registration_state_not_recorded'); continue; }
      const registeredOn = dayOrNull(status.registeredOn);
      if (registeredOn === null) { open = true; note(input, country, 'registered_on_not_recorded'); continue; }
      const start = registeredOn > register.from ? registeredOn : register.from;
      const firstOn = dayOrNull(market.firstMadeAvailableOn) ?? '0000-01-01';
      const withdrawnOn = dayOrNull(market.withdrawnOn) ?? '9999-12-31';
      for (const year of fullYearsDue(start, day)) {
        if (firstOn > `${year}-12-31` || withdrawnOn < `${year}-01-01`) continue; // the packaging was not on this market in that year
        due += 1;
        const rows = reports.filter((row) => row.operatorId === producer && row.countryCode === country && row.reportingYear === year);
        const deadline = reportDeadline(year);
        const onTime = rows.some((row) => row.submissionState === 'submitted' && dayOrNull(row.submittedOn) !== null && dayOrNull(row.submittedOn) <= deadline);
        if (onTime) continue;
        const recordedFailure = rows.some((row) => row.submissionState === 'not_submitted' || (row.submissionState === 'submitted' && dayOrNull(row.submittedOn) > deadline));
        if (recordedFailure) violations += 1;
        else { open = true; note(input, country, `no_report_recorded_for_${year}`); }
      }
    }
    inputs['derived.eprReportingYearsDueCount'] = countOf(due, open);
    inputs[input] = violations > 0 ? violations : (open ? null : 0);
  }

  // ---- Article 44(12): a change of the registration is notified ---------------------------------------
  {
    const input = 'derived.eprRegisteredChangesNotified';
    const countries = unique(markets.map((market) => market.countryCode));
    // Only a change of the producer this packaging is linked to in that country: the changes of other producers of the same run are not its own.
    const stated = changes.filter((row) => countries.includes(row.countryCode) && referenceOf(row.countryCode)?.producerOperatorId === row.operatorId
      && dayOrNull(row.changedOn) !== null && dayOrNull(row.changedOn) <= day);
    let counted = 0; let open = false; let notified = true;
    for (const change of stated) {
      const state = statusOf(change.operatorId, change.countryCode)?.registrationState ?? null;
      if (state === 'applied' || state === 'not_registered') continue; // there is no registration whose information changed
      if (state !== 'registered') { open = true; note(input, change.countryCode, 'registration_state_not_recorded'); continue; }
      counted += 1;
      const notifiedOn = dayOrNull(change.notifiedOn);
      if (!(notifiedOn !== null && notifiedOn >= dayOrNull(change.changedOn) && notifiedOn <= day)) notified = false;
    }
    inputs['derived.eprRegisteredChangeCount'] = countOf(counted, open);
    inputs[input] = counted > 0 && notified && !open ? true : null;
  }

  return { inputs, reasons };
}

// ---------------------------------------------------------------------------------------------------
// Article 44(8): which report applies. Information, not a verdict.

/**
 * The variant of the annual report of one Member State and year.
 *
 *   indicator       one entry of `annualStatement.indicators`: { resolvedLowerBoundKg, art44_8_lessThanTenTonnes, art44_8_reason }
 *   thresholdFact   null, or { thresholdTonnes } the lower maximum a Member State set for this calendar year
 *
 * The statutory figure is 10 tonnes ("less than 10 tonnes during one calendar year"); a fact can only lower it. `lessThanThreshold` is
 * true, false or null (the recorded quantities do not settle it), and the variant is null in that case: it is never guessed.
 */
export function reportVariant({ year, countryCode, indicator = null, thresholdFact = null } = {}) {
  const thresholdTonnes = thresholdFact !== null && thresholdFact !== undefined ? String(thresholdFact.thresholdTonnes) : String(SIMPLIFIED_REPORT_THRESHOLD_TONNES);
  const scaled = parseDecimal(thresholdTonnes, 3);
  if (scaled === null || scaled <= 0n || scaled > BigInt(SIMPLIFIED_REPORT_THRESHOLD_TONNES) * 1000n) {
    throw Object.assign(new Error('The threshold must be a positive number of tonnes not above 10.'), { code: 'EPR_THRESHOLD_INVALID' });
  }
  const source = thresholdFact !== null && thresholdFact !== undefined ? 'member_state_fact' : 'regulation';
  let lessThan = null;
  let reason = null;
  if (indicator === null || indicator === undefined) {
    reason = 'no_quantity_recorded';
  } else if (source === 'regulation') {
    lessThan = indicator.art44_8_lessThanTenTonnes ?? null;
    reason = indicator.art44_8_reason ?? null;
  } else {
    // tonnes (3 decimals) x 1000 kg per tonne x 1000 = kg with six decimals.
    const lowerBound = parseDecimal(indicator.resolvedLowerBoundKg, 6);
    const limit = scaled * pow10(6);
    if (lowerBound === null) reason = 'no_quantity_recorded';
    else if (lowerBound >= limit) lessThan = false;
    else if (indicator.art44_8_reason) reason = indicator.art44_8_reason;
    else lessThan = true;
  }
  return {
    year, countryCode, thresholdTonnes: source === 'regulation' ? String(SIMPLIFIED_REPORT_THRESHOLD_TONNES) : thresholdTonnes, thresholdSource: source,
    lessThanThreshold: lessThan, reportKind: lessThan === null ? null : (lessThan ? 'annex_ix_part_b_point_2' : 'annex_ix_part_b_point_1'),
    reason: lessThan === null ? (reason ?? 'quantities_not_determined') : null,
    scope: 'recorded_quantities_of_the_request_only', notice: REGISTRATION_NOTICE,
  };
}
