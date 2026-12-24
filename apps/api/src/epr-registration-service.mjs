// Reading the records of Article 44 and Annex IX and computing the inputs of the registration rules and the variant of the annual
// report of Article 44(7) and (8).
//
// The computation is the pure functions of `packages/packaging-master/src/epr-registration.mjs`; this file only reads the standing
// rows of one tenant, explicitly by `tenant_id` in addition to the row-level security of the tenant transaction, and hands them over.
// One reader serves a single packaging and a whole run (`loadEprRegistrationInputsForRun`): the same function computes both, so the
// two cannot give different answers for the same records.
//
// Nothing here queries a register, and nothing says a register accepted anything. The implementing act of Article 44(14) is not adopted.

import { withTenantTransaction } from '@openppwr/database';
import { computeRegistrationInputs, reportVariant } from '../../../packages/packaging-master/src/epr-registration.mjs';
import { fail, notFound } from './append-only-register.mjs';
import { annualStatement } from './epr-service.mjs';
import { RECORDED_MARKETS_CURRENT } from './market-origin.mjs';

const unique = (values) => [...new Set(values.filter((value) => value !== null && value !== undefined))];

const STATUS_COLUMNS = `operator_id, country_code, basis, registration_state, registered_on::text AS registered_on, applied_on::text AS applied_on,
  registration_number, brand_names, national_identification_code, tax_identification_number, fulfilment_mode, pro_name,
  pro_national_identification_code, pro_agreement_valid_from::text AS pro_agreement_valid_from, pro_agreement_valid_to::text AS pro_agreement_valid_to,
  evidence_id, contact_telephone, representative_telephone, pro_street_and_number, pro_postal_code, pro_place, pro_country_code, pro_telephone,
  pro_web_address, pro_email, pro_mandate_reference, truth_statement_on::text AS truth_statement_on`;

const statusOf = (row) => ({
  operatorId: row.operator_id, countryCode: row.country_code, basis: row.basis, registrationState: row.registration_state, registeredOn: row.registered_on, appliedOn: row.applied_on,
  registrationNumber: row.registration_number, brandNames: row.brand_names, nationalIdentificationCode: row.national_identification_code,
  taxIdentificationNumber: row.tax_identification_number, fulfilmentMode: row.fulfilment_mode, proName: row.pro_name,
  proNationalIdentificationCode: row.pro_national_identification_code, proAgreementValidFrom: row.pro_agreement_valid_from, proAgreementValidTo: row.pro_agreement_valid_to,
  evidenceId: row.evidence_id, contactTelephone: row.contact_telephone, representativeTelephone: row.representative_telephone,
  proStreetAndNumber: row.pro_street_and_number, proPostalCode: row.pro_postal_code, proPlace: row.pro_place, proCountryCode: row.pro_country_code,
  proTelephone: row.pro_telephone, proWebAddress: row.pro_web_address, proEmail: row.pro_email, proMandateReference: row.pro_mandate_reference,
  truthStatementOn: row.truth_statement_on,
});

/**
 * The standing records of the producers `producers` that the registration calculations read: statuses, reports, change notifications, mandates, the
 * operators and their contact points, the certificates that count, and the facts about the national registers. One reader serves a single packaging,
 * a whole run and the operator subjects, so the three cannot disagree about what a record says.
 */
export async function loadRegistrationRecords(client, tenantId, producers, { at = new Date() } = {}) {
  let statuses = []; let reports = []; let changes = []; let mandates = []; let contactPoints = {}; let operators = {}; let usableEvidence = new Set();
  if (producers.length > 0) {
    statuses = (await client.query(`SELECT ${STATUS_COLUMNS} FROM producer_epr_status_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])`, [tenantId, producers])).rows.map(statusOf);
    reports = (await client.query(
      `SELECT operator_id, country_code, reporting_year, report_kind, submission_state, submitted_on::text AS submitted_on
         FROM epr_report_submissions_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])`,
      [tenantId, producers],
    )).rows.map((row) => ({
      operatorId: row.operator_id, countryCode: row.country_code, reportingYear: row.reporting_year, reportKind: row.report_kind,
      submissionState: row.submission_state, submittedOn: row.submitted_on,
    }));
    changes = (await client.query(
      'SELECT operator_id, country_code, changed_on::text AS changed_on, notified_on::text AS notified_on FROM epr_registration_change_notifications_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])',
      [tenantId, producers],
    )).rows.map((row) => ({ operatorId: row.operator_id, countryCode: row.country_code, changedOn: row.changed_on, notifiedOn: row.notified_on }));
    mandates = (await client.query(
      'SELECT operator_id, representative_operator_id, country_code, valid_from::text AS valid_from, valid_to::text AS valid_to FROM epr_representative_mandates_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])',
      [tenantId, producers],
    )).rows.map((row) => ({
      operatorId: row.operator_id, representativeOperatorId: row.representative_operator_id, countryCode: row.country_code, validFrom: row.valid_from, validTo: row.valid_to,
    }));
    const operatorIds = unique([...producers, ...mandates.map((mandate) => mandate.representativeOperatorId)]);
    operators = Object.fromEntries((await client.query(
      'SELECT id, legal_name, address_line, postal_code, city, country_code, contact_email, website_url FROM economic_operators WHERE tenant_id = $1 AND id = ANY($2::uuid[])',
      [tenantId, operatorIds],
    )).rows.map((row) => [row.id, {
      legalName: row.legal_name, addressLine: row.address_line, postalCode: row.postal_code, city: row.city, countryCode: row.country_code,
      contactEmail: row.contact_email, websiteUrl: row.website_url,
    }]));
    // The latest statement of each operator decides; no row means not stated.
    contactPoints = Object.fromEntries((await client.query(
      `SELECT DISTINCT ON (operator_id) operator_id, single_point_of_contact FROM economic_operator_contact_points
        WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[]) ORDER BY operator_id, seq DESC`,
      [tenantId, producers],
    )).rows.map((row) => [row.operator_id, row.single_point_of_contact]));
    // A certificate counts when it passed the scan, was accepted, has not expired and no newer accepted version has replaced it.
    const certificates = unique(statuses.map((status) => status.evidenceId));
    if (certificates.length > 0) {
      usableEvidence = new Set((await client.query(
        `SELECT f.id FROM evidence_files f
          WHERE f.tenant_id = $1 AND f.id = ANY($2::uuid[]) AND f.scan_status = 'clean' AND f.review_status = 'accepted'
            AND (f.expires_at IS NULL OR f.expires_at > $3::timestamptz)
            AND NOT EXISTS (SELECT 1 FROM evidence_files n WHERE n.tenant_id = f.tenant_id AND n.version > f.version AND n.scan_status = 'clean' AND n.review_status = 'accepted'
                              AND ((n.requirement_id = f.requirement_id AND f.requirement_id IS NOT NULL)
                                OR (n.document_kind = f.document_kind AND f.document_kind IS NOT NULL AND n.operator_id = f.operator_id)))`,
        [tenantId, certificates, at.toISOString()],
      )).rows.map((row) => row.id));
    }
  }
  const registerFacts = (await client.query(
    'SELECT country_code, register_established, operational_from::text AS operational_from FROM national_producer_register_facts_current WHERE tenant_id = $1',
    [tenantId],
  )).rows.map((row) => ({ countryCode: row.country_code, established: row.register_established, operationalFrom: row.operational_from }));
  return { statuses, reports, changes, mandates, contactPoints, operators, usableEvidence, registerFacts };
}

/**
 * The inputs of the registration rules for each packaging of `packagingIds`.
 * Returns a Map: packaging id -> { inputs, reasons } (see `computeRegistrationInputs`).
 */
export async function loadEprRegistrationInputsForRun(client, tenantId, packagingIds, { at = new Date() } = {}) {
  const result = new Map();
  if (packagingIds.length === 0) return result;
  // A row the upgrade to 2.0.0 copied from the country of the packaging is a supposition, not a recorded market (see market-origin.mjs); the rows of
  // migration 056, which 1.4.0 read as markets, stay markets. Without a recorded market the registration inputs are UNKNOWN, as they were.
  const marketRows = (await client.query(
    `SELECT packaging_id, country_code, market_role, first_made_available_on::text AS first_made_available_on, withdrawn_on::text AS withdrawn_on
       FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])
      ORDER BY packaging_id, country_code`,
    [tenantId, packagingIds],
  )).rows;
  const referenceRows = (await client.query(
    'SELECT packaging_id, country_code, producer_operator_id, registration_reference FROM packaging_epr_references_current WHERE tenant_id = $1 AND packaging_id = ANY($2::text[]) ORDER BY packaging_id, country_code, seq',
    [tenantId, packagingIds],
  )).rows;
  const producers = unique(referenceRows.map((row) => row.producer_operator_id));

  const { statuses, reports, changes, mandates, contactPoints, operators, usableEvidence, registerFacts } = await loadRegistrationRecords(client, tenantId, producers, { at });

  for (const packagingId of packagingIds) {
    const markets = marketRows.filter((row) => row.packaging_id === packagingId).map((row) => ({
      countryCode: row.country_code, marketRole: row.market_role, firstMadeAvailableOn: row.first_made_available_on, withdrawnOn: row.withdrawn_on,
    }));
    const references = referenceRows.filter((row) => row.packaging_id === packagingId).map((row) => ({ countryCode: row.country_code, producerOperatorId: row.producer_operator_id, registrationReference: row.registration_reference ?? null }));
    result.set(packagingId, computeRegistrationInputs({ markets, references, statuses, registerFacts, reports, changes, operators, contactPoints, mandates, usableEvidence, at }));
  }
  return result;
}

/** The registration inputs of one packaging (route `GET /v1/packaging/:id/epr-registration-inputs`). */
export async function loadEprRegistrationInputs(pool, identity, packagingId, { at = new Date() } = {}) {
  return withTenantTransaction(pool, identity, async (client) => {
    const exists = await client.query('SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = $2', [identity.tenantId, packagingId]);
    if (!exists.rowCount) throw notFound();
    return (await loadEprRegistrationInputsForRun(client, identity.tenantId, [packagingId], { at })).get(packagingId);
  });
}

/**
 * The variant of the annual report (Article 44(8)) of one calendar year: the statement's indicator for the Member State and the
 * Member State's lower threshold, when one is recorded for that year. Information only; it decides no duty.
 */
export async function loadReportVariants(pool, identity, { year, countryCode = null, producerOperatorId = null }) {
  const statement = await annualStatement(pool, identity, { year, countryCode, producerOperatorId });
  const facts = await withTenantTransaction(pool, identity, async (client) => (await client.query(
    'SELECT country_code, threshold_tonnes::text AS threshold_tonnes FROM epr_simplified_threshold_facts_current WHERE tenant_id = $1 AND calendar_year = $2',
    [identity.tenantId, year],
  )).rows);
  const thresholds = new Map(facts.map((row) => [row.country_code, { thresholdTonnes: row.threshold_tonnes }]));
  const countries = countryCode !== null ? [countryCode] : unique(statement.indicators.map((indicator) => indicator.countryCode));
  if (countries.length === 0) throw fail('EPR_NO_QUANTITIES', 'No quantity of the year is recorded for the request; the variant cannot be determined.', 404);
  return {
    year,
    variants: countries.map((country) => reportVariant({
      year, countryCode: country,
      indicator: statement.indicators.find((indicator) => indicator.countryCode === country) ?? null,
      thresholdFact: thresholds.get(country) ?? null,
    })),
  };
}
