// SPDX-License-Identifier: Apache-2.0
//
// Inputs of the rules whose subject is a producer and not a packaging: kinds `operator`, `operator_market` and `operator_market_year`.
//
// A rule about registration in a Member State, about the annual report of a year or about the mandate of an authorised representative is about
// ONE obligation of ONE party. Judged per packaging, the same missing registration became one finding for each packaging of the producer; judged
// per operator and Member State it is one finding, and it is the finding a person can act on.
//
// What this file computes, per kind:
//
//   operator              the manufacturer: the written mandate of its authorised representative (Article 17(1) and (2), last subparagraph)
//   operator_market       the producer in one Member State: registration (Article 44(2), (4), (5), (12)), the representative for the
//                         extended producer responsibility (Article 45(3)), the information for end users (Article 55(1)), the authorisation
//                         (Article 47(1), (4))
//   operator_market_year  the producer in one Member State and one calendar year: the annual report (Article 44(7))
//
// The calculations are the pure functions the per-packaging inputs use (`computeRegistrationInputs`, `computeEprRuleInputs`, ...), called with
// the markets of the producer in the country instead of the markets of one packaging. Those functions already read a violation recorded on one
// market as positive whatever else is unknown, and a country that is in order never makes an unknown one fine; this file keeps that property when
// it joins the packagings of the producer and adds nothing of its own to a verdict.
//
// A record that is not there is `null`, never `false` and never `0` (counts of records that do not exist are the exception the contract names).
// A packaging that cannot be joined to a producer (no producer linked to its market, no market, no manufacturer) belongs to no subject of these
// kinds and does not disappear: `findUnassignedPackagings` names it and the caller gives it an UNKNOWN result about the packaging.
//
// Nothing here queries a register, decides what a Member State specified, or says that something is compliant.

import { computeAuthorisedRepresentative } from '../../../packages/packaging-master/src/index.mjs';
import { computeCompostable } from '../../../packages/packaging-master/src/derogations.mjs';
import { computeEprRuleInputs } from '../../../packages/packaging-master/src/epr.mjs';
import { computeEprAuthorisationChanges } from '../../../packages/packaging-master/src/obligation-records.mjs';
import { EU_MEMBER_STATES, computeRegistrationInputs, fullYearsDue, registerStatus, reportDeadline } from '../../../packages/packaging-master/src/epr-registration.mjs';
import { loadRegistrationRecords } from './epr-registration-service.mjs';
import { RECORDED_MARKETS_CURRENT } from './market-origin.mjs';

/**
 * The rules about the first making available of a packaging in a Member State (Article 44(2), (4), (5) and the registration number). A market of
 * another role, with no producer linked, is not one they judge; the other rules about the pair still need the producer and name it.
 */
export const FIRST_MARKET_RULE_IDS = Object.freeze(new Set([
  'PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED', 'PPWR-EPR-A44-2-APPLICATION-FILED', 'PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY', 'PPWR-EPR-A44-5-APPLICATION-INFORMATION-RECORDED',
]));
/**
 * A market the packaging has left is judged only by the rules that look at a past period: Article 44(4) (registered before the first making available) and
 * 44(7) (the annual report of a year). Without a producer linked they still answer UNKNOWN about the packaging; every other rule of the pair skips the market.
 */
export const PAST_PERIOD_RULE_IDS = Object.freeze(new Set(['PPWR-EPR-A44-4-REGISTERED-BEFORE-AVAILABILITY', 'PPWR-EPR-A44-7-ANNUAL-REPORT-SUBMITTED']));

/** Whether a rule needs the producer that is missing in `link` (an item of `findUnassignedPackagings`): false when the link names the rule in `notFor` or leaves it out of `onlyFor`. */
export const linkNeedsRule = (link, ruleId) => !(link.notFor ?? []).includes(ruleId) && (link.onlyFor === undefined || link.onlyFor.includes(ruleId));

export const OPERATOR_SUBJECT_KINDS = Object.freeze(['operator', 'operator_market', 'operator_market_year']);

// The fields of each subject, in the order the key is built (the same order as the rule package format states).
const FIELDS = Object.freeze({
  operator: Object.freeze(['operatorId']),
  operator_market: Object.freeze(['operatorId', 'country']),
  operator_market_year: Object.freeze(['operatorId', 'country', 'year']),
});
export const SUBJECT_KEY_SEPARATOR = '\u001f';

/** The key of a subject: its fields in the fixed order of its kind, joined by U+001F. It does not leave the service. */
export function operatorSubjectKey(kind, subject) {
  const fields = FIELDS[kind];
  if (!fields) throw new TypeError(`Unknown operator subject kind: ${String(kind)}`);
  return fields.map((field) => {
    const value = subject?.[field];
    if (value === undefined || value === null || value === '') throw new TypeError(`Subject of kind ${kind} lacks ${field}`);
    return String(value);
  }).join(SUBJECT_KEY_SEPARATOR);
}

const isoDay = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
const dayOrNull = (value) => (value === null || value === undefined || value === '' ? null : isoDay(value));
const unique = (values) => [...new Set(values)];
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
const pairKey = (operatorId, country) => `${operatorId}${SUBJECT_KEY_SEPARATOR}${country}`;

// A count that decides: positive as soon as one violation is recorded, whatever else is open; 0 only when nothing is open.
const asCount = (value) => (Number.isInteger(value) && value >= 0 ? value : null);
const asBoolean = (count) => (count === null || count === undefined ? null : count > 0);

// ---------------------------------------------------------------------------------------------------
// Pure calculation

/**
 * The records the calculation reads. `markets` and `references` are rows of the whole tenant (packaging_id included); the rest is what
 * `loadRegistrationRecords` and `loadOperatorSubjectData` return. Every field has an empty default, which is the state of a tenant that
 * recorded nothing: no subject, no input.
 */
export function computeOperatorSubjectInputs({
  at = new Date(),
  markets = [], references = [], statuses = [], registerFacts = [], reports = [], changes = [], mandates = [], operators = {}, contactPoints = {},
  usableEvidence = new Set(), endUserInfo = [], authorisations = [], authorisationChanges = [], compostableByPackaging = new Map(),
  quantityYears = [], manufacturers = [], packagingLinks = [], representativeMandates = [],
} = {}) {
  const day = isoDay(at instanceof Date ? at : new Date(at));
  const result = { operator: new Map(), operator_market: new Map(), operator_market_year: new Map(), yearGaps: [] };

  // ---- the pairs: a producer and a Member State in which one of its packagings has a market ---------------------------------------
  const referenceBy = new Map();
  for (const row of references) referenceBy.set(`${row.packagingId}${SUBJECT_KEY_SEPARATOR}${row.countryCode}`, row);
  const entriesBy = new Map();
  for (const market of markets) {
    const reference = referenceBy.get(`${market.packagingId}${SUBJECT_KEY_SEPARATOR}${market.countryCode}`);
    if (!reference || reference.producerOperatorId === null || reference.producerOperatorId === undefined) continue;
    const key = pairKey(reference.producerOperatorId, market.countryCode);
    if (!entriesBy.has(key)) entriesBy.set(key, { operatorId: reference.producerOperatorId, country: market.countryCode, entries: [] });
    entriesBy.get(key).entries.push({ packagingId: market.packagingId, market, reference });
  }

  const statusOf = (operatorId, country) => statuses.find((item) => item.operatorId === operatorId && item.countryCode === country) ?? null;
  const factOf = (country) => registerFacts.find((item) => item.countryCode === country) ?? null;

  for (const { operatorId, country, entries } of entriesBy.values()) {
    const marketRows = entries.map((entry) => entry.market);
    // The number a person recorded on any packaging of the pair counts for the pair; the registration is the producer's, not the packaging's.
    const registrationReference = entries.map((entry) => entry.reference.registrationReference).find(hasText) ?? null;
    const pairReferences = [{ countryCode: country, producerOperatorId: operatorId, registrationReference }];
    const own = {
      statuses: statuses.filter((row) => row.operatorId === operatorId),
      mandates: mandates.filter((row) => row.operatorId === operatorId),
    };

    const registration = computeRegistrationInputs({
      markets: marketRows, references: pairReferences, statuses: own.statuses, registerFacts, reports, changes, operators, contactPoints,
      mandates: own.mandates, usableEvidence, at,
    });
    const inputs = registration.inputs;

    // Whether any packaging supplied in the country is compostable decides point (f) of Article 55(1): true if one is, false only when every
    // one is recorded as not, otherwise not known.
    const compostableValues = entries.map((entry) => compostableByPackaging.get(entry.packagingId) ?? null);
    const compostable = compostableValues.includes(true) ? true : (compostableValues.every((value) => value === false) ? false : null);
    const duties = computeEprRuleInputs({
      markets: marketRows.map((market) => ({ countryCode: market.countryCode, marketRole: market.marketRole, withdrawnOn: market.withdrawnOn ?? null })),
      references: pairReferences, statuses: own.statuses,
      mandates: own.mandates.map((row) => ({ representedOperatorId: row.operatorId, representativeOperatorId: row.representativeOperatorId, countryCode: row.countryCode, validFrom: row.validFrom, validTo: row.validTo })),
      endUserInfo: endUserInfo.filter((row) => row.operatorId === operatorId),
      authorisations: authorisations.filter((row) => row.operatorId === operatorId),
      compostable, at,
    });
    const duty = duties.inputs;
    const authorisationChange = computeEprAuthorisationChanges({
      changes: authorisationChanges.filter((row) => row.operatorId === operatorId),
      marketCountries: [country], at,
    });

    // Article 45(3): "not required" is a positive finding only when the status says the producer is not one of the two kinds that need a
    // representative; the old calculation answers 0 then, and null while nothing is recorded.
    const representativeRequired = asBoolean(duty['derived.eprRepresentativeRequiredCountryCount']);
    const mandateMissing = duty['derived.eprRepresentativeMandateMissingCount'];
    // The calculation never answers a positive "missing": a mandate that is not recorded is a gap to fill, not a finding.
    const representativeMandateCurrent = representativeRequired === true ? (mandateMissing === 0 ? true : null) : null;

    // The registers of Article 44 are those of the Member States: a market outside the Union (Switzerland, say) is not in one. The gates of the Article 44 rules read 0 there,
    // so each of them is NOT_APPLICABLE for the pair instead of waiting for a register fact that does not exist; the year of the report is not asked for either.
    const outsideUnion = !EU_MEMBER_STATES.includes(country);
    const subject = { operatorId, country };
    result.operator_market.set(operatorSubjectKey('operator_market', subject), {
      subject,
      inputs: {
        'subject.eprRegisterOperatingPackagingCount': outsideUnion ? 0 : asCount(inputs['derived.eprRegisterOperatingFirstMarketCount']),
        'subject.eprRegistrationNumberMissingCount': asCount(inputs['derived.eprRegisterOperatingRegistrationNumberMissingCount']),
        'subject.eprRegistrationNotAppliedPackagingCount': asCount(inputs['derived.eprRegistrationNotAppliedCount']),
        'subject.eprAvailabilityUnderRegisterPackagingCount': outsideUnion ? 0 : asCount(inputs['derived.eprAvailabilityUnderRegisterCount']),
        'subject.eprMadeAvailableWhileUnregisteredPackagingCount': asCount(inputs['derived.eprMadeAvailableWhileUnregisteredCount']),
        'subject.eprApplicationPackagingCount': outsideUnion ? 0 : asCount(inputs['derived.eprApplicationCountryCount']),
        'subject.eprApplicationInformationComplete': inputs['derived.eprApplicationInformationComplete'] === true ? true : null,
        'subject.eprRegistrationChangeCount': asCount(inputs['derived.eprRegisteredChangeCount']),
        'subject.eprRegistrationChangesNotified': inputs['derived.eprRegisteredChangesNotified'] === true ? true : null,
        'subject.eprRepresentativeRequired': representativeRequired,
        'subject.eprRepresentativeMandateCurrent': representativeMandateCurrent,
        'subject.eprEndUserInformationDuty': asBoolean(duty['derived.eprEndUserInformationDutyCountryCount']),
        'subject.eprEndUserInformationNotProvidedCount': asCount(duty['derived.eprEndUserInformationNotProvidedCount']),
        'subject.eprAuthorisationDuty': asBoolean(duty['derived.eprAuthorisationDutyCount']),
        'subject.eprAuthorisationNotAppliedCount': asCount(duty['derived.eprAuthorisationNotAppliedCount']),
        'subject.eprAuthorisationChangeCount': asCount(authorisationChange.count),
        'subject.eprAuthorisationChangesNotified': authorisationChange.notified === true ? true : (authorisationChange.notified === false ? false : null),
      },
      reasons: [...registration.reasons, ...duties.reasons],
      packagingIds: unique(entries.map((entry) => entry.packagingId)).sort(),
    });

    if (outsideUnion) continue;

    // ---- the years of the pair ---------------------------------------------------------------------------------------------------
    const years = new Set();
    for (const row of reports) if (row.operatorId === operatorId && row.countryCode === country) years.add(row.reportingYear);
    for (const row of quantityYears) if (row.countryCode === country && entries.some((entry) => entry.packagingId === row.packagingId)) years.add(row.year);
    const status = statusOf(operatorId, country);
    const register = registerStatus(factOf(country), day);
    const registeredOn = dayOrNull(status?.registeredOn);
    if (register.kind === 'operating' && status?.registrationState === 'registered' && registeredOn !== null) {
      const start = registeredOn > register.from ? registeredOn : register.from;
      for (const year of fullYearsDue(start, day)) years.add(year);
    }
    // The annual subject arises from a report, a quantity or a known date of registration. Where none of them exists and the record that would make one is
    // not there, the pair is not left without a word: each packaging of it is named with the missing record (Article 44(7)).
    if (years.size === 0) {
      const missing = register.kind === 'unknown' ? 'epr_register_fact'
        : (register.kind === 'operating' && status?.registrationState === 'registered' && registeredOn === null ? 'registered_on'
          : (register.kind === 'operating' && !['registered', 'applied', 'not_registered'].includes(status?.registrationState ?? '') ? 'registration_state' : null));
      if (missing !== null) for (const packagingId of unique(entries.map((entry) => entry.packagingId)).sort()) result.yearGaps.push({ packagingId, country, missing });
    }
    for (const year of [...years].sort((left, right) => left - right)) {
      const yearSubject = { operatorId, country, year };
      result.operator_market_year.set(operatorSubjectKey('operator_market_year', yearSubject), {
        subject: yearSubject,
        ...annualReportInputs({ operatorId, country, year, day, entries, status, register, reports }),
        packagingIds: unique(entries.map((entry) => entry.packagingId)).sort(),
      });
    }
  }

  // ---- the manufacturers ---------------------------------------------------------------------------------------------------------
  const linksInForce = packagingLinks;
  for (const operatorId of unique(manufacturers)) {
    const packagingsOfOperator = new Set(linksInForce.filter((link) => link.role === 'manufacturer' && link.operatorId === operatorId).map((link) => link.packagingId));
    const linkedRepresentatives = unique(linksInForce.filter((link) => link.role === 'authorised_representative' && packagingsOfOperator.has(link.packagingId)).map((link) => link.operatorId));
    // A mandate in force names a representative even when no packaging record says so; one that has ended names nobody, so an ended appointment
    // is not read as a missing one.
    const mandatesOfOperator = representativeMandates.filter((row) => row.representedOperatorId === operatorId);
    const inForce = mandatesOfOperator.filter((row) => dayOrNull(row.validFrom) <= day && (!row.validTo || dayOrNull(row.validTo) >= day)).map((row) => row.representativeOperatorId);
    const representatives = unique([...linkedRepresentatives, ...inForce]);
    const answer = computeAuthorisedRepresentative({
      operators: [{ operatorId, role: 'manufacturer' }, ...representatives.map((id) => ({ operatorId: id, role: 'authorised_representative' }))],
      mandates: mandatesOfOperator, at,
    });
    const subject = { operatorId };
    result.operator.set(operatorSubjectKey('operator', subject), {
      subject,
      inputs: {
        'subject.authorisedRepresentativeDesignated': answer.designated,
        'subject.authorisedRepresentativeMandateCurrent': answer.mandateCurrent,
        'subject.authorisedRepresentativeMandateScopeLawful': answer.scopeLawful,
      },
      reasons: [],
      packagingIds: [...packagingsOfOperator].sort(),
    });
  }
  return result;
}

/**
 * Article 44(7): the report "by 1 June for each full preceding calendar year" of one producer, one Member State and one year.
 *
 *   subject.eprAnnualReportDue              true when the register works, the producer is registered, the year is a full year of that registration
 *                                           whose 1 June has passed and a packaging of the producer was on the market in it; false when one of
 *                                           these is recorded as not so; null when it is not known (no register fact, no registration state, no
 *                                           date of registration, a market whose role is not stated)
 *   subject.eprAnnualReportSubmittedOnTime  true: a report is recorded as submitted on or before the day; false: the producer recorded that it was
 *                                           not submitted or submitted later; null: nothing is recorded for the year
 */
function annualReportInputs({ operatorId, country, year, day, entries, status, register, reports }) {
  const reasons = [];
  const note = (input, reason) => reasons.push({ input, countryCode: country, year, reason });
  const due = (() => {
    if (register.kind === 'unknown') { note('subject.eprAnnualReportDue', 'register_fact_not_recorded'); return null; }
    if (register.kind !== 'operating') return false; // a register that did not hold for a full year leaves no year to report
    const state = status?.registrationState ?? null;
    if (state === 'applied' || state === 'not_registered') return false; // no full year of registration yet
    if (state !== 'registered') { note('subject.eprAnnualReportDue', 'registration_state_not_recorded'); return null; }
    const registeredOn = dayOrNull(status.registeredOn);
    if (registeredOn === null) { note('subject.eprAnnualReportDue', 'registered_on_not_recorded'); return null; }
    const start = registeredOn > register.from ? registeredOn : register.from;
    if (!fullYearsDue(start, day).includes(year)) return false;
    // A market with no stated role may have been a first market, withdrawn or not: it counts when it overlaps the year.
    const overlaps = (market) => !((dayOrNull(market.firstMadeAvailableOn) ?? '0000-01-01') > `${year}-12-31` || (dayOrNull(market.withdrawnOn) ?? '9999-12-31') < `${year}-01-01`);
    const roleUnstated = entries.map((entry) => entry.market).some((market) => overlaps(market) && market.marketRole !== 'first_market' && market.marketRole !== 'subsequent_market');
    const onMarket = entries.map((entry) => entry.market).filter((market) => market.marketRole === 'first_market').some((market) => {
      const firstOn = dayOrNull(market.firstMadeAvailableOn) ?? '0000-01-01';
      const withdrawnOn = dayOrNull(market.withdrawnOn) ?? '9999-12-31';
      return !(firstOn > `${year}-12-31` || withdrawnOn < `${year}-01-01`);
    });
    if (onMarket) return true;
    if (roleUnstated) { note('subject.eprAnnualReportDue', 'market_role_not_stated'); return null; }
    return false; // no packaging of the producer was on this market in that year
  })();

  const rows = reports.filter((row) => row.operatorId === operatorId && row.countryCode === country && row.reportingYear === year);
  const deadline = reportDeadline(year);
  const onTime = rows.some((row) => row.submissionState === 'submitted' && dayOrNull(row.submittedOn) !== null && dayOrNull(row.submittedOn) <= deadline);
  const recordedFailure = rows.some((row) => row.submissionState === 'not_submitted' || (row.submissionState === 'submitted' && dayOrNull(row.submittedOn) !== null && dayOrNull(row.submittedOn) > deadline));
  if (!onTime && !recordedFailure) note('subject.eprAnnualReportSubmittedOnTime', `no_report_recorded_for_${year}`);
  return {
    inputs: {
      'subject.eprAnnualReportDue': due,
      'subject.eprAnnualReportSubmittedOnTime': onTime ? true : (recordedFailure ? false : null),
    },
    reasons,
  };
}

/**
 * The packagings that belong to no subject of a kind, with the link that is missing. A rule about a producer must not let such a packaging
 * fall out of the assessment without a word: the caller gives it a result of kind `packaging` that is UNKNOWN and names the link.
 *
 *   operator_market, operator_market_year   a market of the packaging with no producer linked in that country (`producer_operator`), or a
 *                                           packaging with no market at all (`market`)
 *   operator                                a packaging with no manufacturer in force (`manufacturer_operator`)
 *
 * Returns [{ packagingId, country|null, missing }].
 */
export function findUnassignedPackagings(kind, { at = new Date(), markets = [], references = [], packagingIds = [], packagingLinks = [] } = {}) {
  if (!OPERATOR_SUBJECT_KINDS.includes(kind)) throw new TypeError(`Unknown operator subject kind: ${String(kind)}`);
  if (kind === 'operator') {
    const withManufacturer = new Set(packagingLinks.filter((link) => link.role === 'manufacturer').map((link) => link.packagingId));
    return packagingIds.filter((id) => !withManufacturer.has(id)).sort().map((packagingId) => ({ packagingId, country: null, missing: 'manufacturer_operator' }));
  }
  const referenced = new Set(references.filter((row) => row.producerOperatorId !== null && row.producerOperatorId !== undefined)
    .map((row) => `${row.packagingId}${SUBJECT_KEY_SEPARATOR}${row.countryCode}`));
  const withMarket = new Set(markets.map((market) => market.packagingId));
  const day = isoDay(at instanceof Date ? at : new Date(at));
  const found = [];
  for (const market of markets) {
    if (referenced.has(`${market.packagingId}${SUBJECT_KEY_SEPARATOR}${market.countryCode}`)) continue;
    // The duties are those of a producer in a Member State: a market outside the Union has none, and a market the packaging has left is not one now.
    if (!EU_MEMBER_STATES.includes(market.countryCode)) continue;
    const withdrawn = market.withdrawnOn !== null && market.withdrawnOn !== undefined && isoDay(market.withdrawnOn) <= day;
    // The rules that do not judge this market, by rule id: a market of another role is not judged by the rules of the first making available (`notFor`), and a market the
    // packaging has left only by the rules of a past period (`onlyFor`). Every other rule of the pair needs the producer and names it: a rule in force never leaves a
    // packaging in silence.
    found.push({
      packagingId: market.packagingId, country: market.countryCode, missing: 'producer_operator',
      ...(market.marketRole === 'subsequent_market' ? { notFor: [...FIRST_MARKET_RULE_IDS].sort() } : {}),
      ...(withdrawn ? { onlyFor: [...PAST_PERIOD_RULE_IDS].sort() } : {}),
    });
  }
  for (const id of packagingIds) if (!withMarket.has(id)) found.push({ packagingId: id, country: null, missing: 'market' });
  return found.sort((left, right) => (left.packagingId + (left.country ?? '')).localeCompare(right.packagingId + (right.country ?? '')));
}

// ---------------------------------------------------------------------------------------------------
// Reading

/**
 * The packagings on a market outside the Union: the duties of a producer in a Member State do not reach them, whether a producer is linked or not, so no
 * rule of the kind judges them there. Returns [{ packagingId, country, reason }]; the caller writes a NOT_APPLICABLE result about the packaging when it
 * belongs to no subject of the kind.
 */
export function findNotApplicablePackagings({ markets = [] } = {}) {
  return markets.filter((market) => !EU_MEMBER_STATES.includes(market.countryCode))
    .map((market) => ({ packagingId: market.packagingId, country: market.countryCode, reason: 'market_outside_union' }))
    .sort((left, right) => (left.packagingId + left.country).localeCompare(right.packagingId + right.country));
}

/** Every record the calculation reads, for the whole tenant, explicitly by tenant id in addition to the row-level security of the transaction. */
export async function loadOperatorSubjectData(client, tenantId, { at = new Date() } = {}) {
  const atDay = isoDay(at instanceof Date ? at : new Date(at));
  const marketRows = (await client.query(
    `SELECT packaging_id, country_code, market_role, first_made_available_on::text AS first_made_available_on, withdrawn_on::text AS withdrawn_on
       FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets WHERE tenant_id = $1 ORDER BY packaging_id, country_code`,
    [tenantId],
  )).rows;
  const referenceRows = (await client.query(
    'SELECT packaging_id, country_code, producer_operator_id, registration_reference FROM packaging_epr_references_current WHERE tenant_id = $1 ORDER BY packaging_id, country_code, seq',
    [tenantId],
  )).rows;
  const markets = marketRows.map((row) => ({
    packagingId: row.packaging_id, countryCode: row.country_code, marketRole: row.market_role, firstMadeAvailableOn: row.first_made_available_on, withdrawnOn: row.withdrawn_on,
  }));
  const references = referenceRows.map((row) => ({
    packagingId: row.packaging_id, countryCode: row.country_code, producerOperatorId: row.producer_operator_id, registrationReference: row.registration_reference ?? null,
  }));
  const producers = unique(references.map((row) => row.producerOperatorId).filter((id) => id !== null));
  const records = await loadRegistrationRecords(client, tenantId, producers, { at: at instanceof Date ? at : new Date(at) });

  let endUserInfo = []; let authorisations = []; let authorisationChanges = [];
  if (producers.length > 0) {
    endUserInfo = (await client.query(
      'SELECT operator_id, country_code, item, state FROM epr_end_user_information_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])',
      [tenantId, producers],
    )).rows.map((row) => ({ operatorId: row.operator_id, countryCode: row.country_code, item: row.item, state: row.state }));
    authorisations = (await client.query(
      'SELECT id, supersedes_id, operator_id, country_code, authorisation_status FROM epr_authorisations_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])',
      [tenantId, producers],
    )).rows.map((row) => ({ id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, countryCode: row.country_code, authorisationStatus: row.authorisation_status }));
    authorisationChanges = (await client.query(
      `SELECT id, supersedes_id, operator_id, country_code, changed_on::text AS changed_on, notification_state, notified_on::text AS notified_on
         FROM epr_authorisation_change_notifications_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])`,
      [tenantId, producers],
    )).rows.map((row) => ({
      id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, countryCode: row.country_code, changedOn: row.changed_on,
      notificationState: row.notification_state, notifiedOn: row.notified_on,
    }));
  }
  const compostableRows = (await client.query(
    "SELECT packaging_id, id, supersedes_id, ground_kind, applies, stated_on::text AS stated_on FROM exemption_facts_current WHERE tenant_id = $1 AND ground_kind = 'art_7_4_e_compostable_plastic'",
    [tenantId],
  )).rows;
  const compostableByPackaging = new Map();
  for (const id of unique(marketRows.map((row) => row.packaging_id))) {
    compostableByPackaging.set(id, computeCompostable({
      facts: compostableRows.filter((row) => row.packaging_id === id).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, groundKind: row.ground_kind, applies: row.applies, statedOn: row.stated_on })),
      at,
    }));
  }
  const quantityYears = (await client.query(
    'SELECT DISTINCT packaging_id, country_code, EXTRACT(YEAR FROM period_start)::int AS year FROM packaging_market_quantities_current WHERE tenant_id = $1',
    [tenantId],
  )).rows.map((row) => ({ packagingId: row.packaging_id, countryCode: row.country_code, year: row.year }));
  const manufacturers = (await client.query("SELECT operator_id FROM economic_operator_roles WHERE tenant_id = $1 AND role = 'manufacturer' ORDER BY operator_id", [tenantId])).rows.map((row) => row.operator_id);
  const packagingLinks = (await client.query(
    `SELECT packaging_id, operator_id, role FROM packaging_operators
      WHERE tenant_id = $1 AND role IN ('manufacturer', 'authorised_representative') AND valid_from <= $2::date AND (valid_to IS NULL OR valid_to >= $2::date)
      ORDER BY packaging_id, role, operator_id`,
    [tenantId, atDay],
  )).rows.map((row) => ({ packagingId: row.packaging_id, operatorId: row.operator_id, role: row.role }));
  const representativeMandates = (await client.query(
    `SELECT represented_operator_id, representative_operator_id, scope, excludes_reserved_tasks, written_mandate_reference, valid_from::text AS valid_from, valid_to::text AS valid_to
       FROM authorised_representative_mandates WHERE tenant_id = $1 ORDER BY valid_from, id`,
    [tenantId],
  )).rows.map((row) => ({
    representedOperatorId: row.represented_operator_id, representativeOperatorId: row.representative_operator_id, scope: row.scope,
    excludesReservedTasks: row.excludes_reserved_tasks, writtenMandateReference: row.written_mandate_reference, validFrom: row.valid_from, validTo: row.valid_to,
  }));
  const packagingIds = (await client.query('SELECT id FROM packaging WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows.map((row) => row.id);
  return {
    at, markets, references, ...records, endUserInfo, authorisations, authorisationChanges, compostableByPackaging, quantityYears, manufacturers, packagingLinks,
    representativeMandates, packagingIds,
  };
}

/**
 * The subjects of the three kinds with their inputs, for one tenant on the day of `at`.
 * Returns { operator, operator_market, operator_market_year } (Maps from the subject key to { subject, inputs, reasons, packagingIds }) and
 * `unassigned`: for each kind the packagings that belong to no subject of it (see `findUnassignedPackagings`).
 */
export async function loadOperatorSubjectInputs(client, tenantId, { at = new Date() } = {}) {
  const data = await loadOperatorSubjectData(client, tenantId, { at });
  const result = computeOperatorSubjectInputs(data);
  const unassigned = Object.fromEntries(OPERATOR_SUBJECT_KINDS.map((kind) => [kind, findUnassignedPackagings(kind, data)]));
  unassigned.operator_market_year = [...unassigned.operator_market_year, ...result.yearGaps]
    .sort((left, right) => (left.packagingId + (left.country ?? '') + left.missing).localeCompare(right.packagingId + (right.country ?? '') + right.missing));
  const notApplicable = Object.fromEntries(OPERATOR_SUBJECT_KINDS.map((kind) => [kind, kind === 'operator' ? [] : findNotApplicablePackagings(data)]));
  return { ...result, unassigned, notApplicable };
}
