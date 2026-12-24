// Reading and computing the EPR figures of Regulation (EU) 2025/40 (Article 44(7), 44(8), Annex IX Part B, Annex II
// Table 1), and the all-or-nothing CSV import of quantities.
//
// Three things are computed here from what is recorded, and none is stored:
//   * the annual statement - quantities x the component masses of the latest APPROVED bill of materials, exact in kg and t
//     (`packages/packaging-master/src/epr.mjs`); a quantity whose mass cannot be resolved is listed as unresolved with a
//     named reason and is never counted as zero;
//   * the inputs of the EPR rules of the K1 package (`docs/examples/ppwr-k1-rule-package.json`), read once per run;
//   * the working-format export. The implementing act of Article 44(14) is NOT adopted; national registers and their
//     deadlines remain separate.
//
// Every query names `tenant_id` explicitly in addition to the row-level security of the tenant transaction.

import { randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { computeCompostable } from '../../../packages/packaging-master/src/derogations.mjs';
import { computeAnnualStatement, computeEprRuleInputs, parseCsv, statementToCsvRows, STATEMENT_CSV_COLUMNS, toCsv } from '../../../packages/packaging-master/src/epr.mjs';
import { fail, notFound } from './append-only-register.mjs';
import { eprQuantities } from './epr-registers.mjs';
import { RECORDED_MARKETS_CURRENT } from './market-origin.mjs';

export const IMPORT_LIMITS = Object.freeze({ maxRows: 5000, maxBytes: 2 * 1024 * 1024, maxReportedErrors: 200 });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const COUNTRY = /^[A-Z]{2}$/u;

// ---------------------------------------------------------------------------------------------------
// The annual statement

export async function loadStatementInputs(client, tenantId, { year, countryCode = null, producerOperatorId = null }) {
  const parameters = [tenantId, year];
  const conditions = ['q.tenant_id = $1', 'q.period_start >= make_date($2, 1, 1)', 'q.period_start <= make_date($2, 12, 31)'];
  if (countryCode !== null) { parameters.push(countryCode); conditions.push(`q.country_code = $${parameters.length}`); }
  if (producerOperatorId !== null) {
    parameters.push(producerOperatorId);
    conditions.push(`EXISTS (SELECT 1 FROM packaging_epr_references_current r WHERE r.tenant_id = q.tenant_id AND r.packaging_id = q.packaging_id
                              AND r.country_code = q.country_code AND r.producer_operator_id = $${parameters.length})`);
  }
  const quantityRows = await client.query(
    `SELECT q.id, q.packaging_id, q.country_code, q.period_start::text AS period_start, q.period_end::text AS period_end,
            q.quantity::text AS quantity, q.quantity_unit, q.source
       FROM packaging_market_quantities_current q WHERE ${conditions.join(' AND ')} ORDER BY q.country_code, q.period_start, q.packaging_id, q.id`,
    parameters,
  );
  const quantities = quantityRows.rows.map((row) => ({
    id: row.id, packagingId: row.packaging_id, countryCode: row.country_code, periodStart: row.period_start, periodEnd: row.period_end,
    quantity: row.quantity, quantityUnit: row.quantity_unit, source: row.source,
  }));
  // Packaging on a market in the year, with or without a quantity: a year with no quantity row must not read as a year with no packaging.
  const marketConditions = ['m.tenant_id = $1', "(m.first_made_available_on IS NULL OR m.first_made_available_on <= make_date($2, 12, 31))", "(m.withdrawn_on IS NULL OR m.withdrawn_on >= make_date($2, 1, 1))"];
  const marketParameters = [tenantId, year];
  if (countryCode !== null) { marketParameters.push(countryCode); marketConditions.push(`m.country_code = $${marketParameters.length}`); }
  if (producerOperatorId !== null) {
    marketParameters.push(producerOperatorId);
    marketConditions.push(`EXISTS (SELECT 1 FROM packaging_epr_references_current r WHERE r.tenant_id = m.tenant_id AND r.packaging_id = m.packaging_id
                              AND r.country_code = m.country_code AND r.producer_operator_id = $${marketParameters.length})`);
  }
  const marketed = (await client.query(
    `SELECT DISTINCT m.country_code, m.packaging_id FROM ${RECORDED_MARKETS_CURRENT} m WHERE ${marketConditions.join(' AND ')} ORDER BY m.country_code, m.packaging_id`,
    marketParameters,
  )).rows.map((row) => ({ countryCode: row.country_code, packagingId: row.packaging_id }));
  const packagingIds = [...new Set(quantities.map((row) => row.packagingId))];
  const packaging = {};
  for (const id of packagingIds) packaging[id] = { lines: null, annexIICategory: null };
  if (packagingIds.length > 0) {
    // The bill of materials of the PERIOD, not the latest one. A bill has no validity dates, so its creation day is the only evidence of when it
    // applied: with ONE version ever recorded that version is the only candidate (it may have been entered after the year, for the year); with
    // several, the newest version created on or before the last day of the year is read, and the packaging is marked undetermined (an open item,
    // not the mass of some other version) when none was created by then or one was created within the year next to an earlier one (the
    // composition changed during the period).
    const boms = await client.query(
      `SELECT b.id, b.packaging_id, b.version, b.created_at::date <= make_date($3, 12, 31) AS by_year_end, b.created_at::date >= make_date($3, 1, 1) AS created_in_year
         FROM boms b
        WHERE b.tenant_id = $1 AND b.packaging_id = ANY($2::text[]) AND b.status IN ('approved', 'superseded')
        ORDER BY b.packaging_id, b.version`,
      [tenantId, packagingIds, year],
    );
    const versionsOf = new Map();
    for (const row of boms.rows) { if (!versionsOf.has(row.packaging_id)) versionsOf.set(row.packaging_id, []); versionsOf.get(row.packaging_id).push(row); }
    const chosen = new Map();
    for (const [packagingId, versions] of versionsOf) {
      if (versions.length === 1) { chosen.set(packagingId, { id: versions[0].id, undetermined: false }); continue; }
      const byEnd = versions.filter((version) => version.by_year_end);
      if (!byEnd.length) { chosen.set(packagingId, { id: versions.at(-1).id, undetermined: true }); continue; }
      const inYear = byEnd.filter((version) => version.created_in_year).length;
      chosen.set(packagingId, { id: byEnd.at(-1).id, undetermined: inYear > 0 && byEnd.length > 1 });
    }
    const chosenIds = [...chosen.values()].map((entry) => entry.id);
    const lines = chosenIds.length === 0 ? { rows: [] } : await client.query(
      `SELECT b.packaging_id, l.component_id, l.quantity_base::text AS quantity_base, l.quantity_kind, c.mass_g::text AS mass_g, m.family, m.is_plastic
         FROM boms b
         JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
         JOIN components c ON c.tenant_id = l.tenant_id AND c.id = l.component_id
         JOIN materials m ON m.tenant_id = c.tenant_id AND m.id = c.material_id
        WHERE b.tenant_id = $1 AND b.id = ANY($2::text[])
        ORDER BY b.packaging_id, l.component_id`,
      [tenantId, chosenIds],
    );
    for (const [packagingId, entry] of chosen) {
      packaging[packagingId].lines = [];
      if (entry.undetermined) packaging[packagingId].bomUndetermined = true;
    }
    for (const line of lines.rows) {
      packaging[line.packaging_id].lines.push({
        componentId: line.component_id, quantityKind: line.quantity_kind, quantityBase: line.quantity_base, componentMassG: line.mass_g,
        materialFamily: line.family, isPlastic: line.is_plastic,
      });
    }
    const categories = await client.query(
      'SELECT packaging_id, annex_ii_category FROM packaging_epr_categories_current WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])',
      [tenantId, packagingIds],
    );
    for (const row of categories.rows) packaging[row.packaging_id].annexIICategory = row.annex_ii_category;
  }
  return { quantities, packaging, marketed };
}

export async function annualStatement(pool, identity, { year, countryCode = null, producerOperatorId = null }) {
  return withTenantTransaction(pool, identity, async (client) => {
    if (producerOperatorId !== null) {
      const found = await client.query('SELECT 1 FROM economic_operators WHERE tenant_id = $1 AND id = $2', [identity.tenantId, producerOperatorId]);
      if (!found.rowCount) throw fail('EPR_PRODUCER_NOT_FOUND', 'The producer named in the request is not an operator of this tenant.', 404);
    }
    const inputs = await loadStatementInputs(client, identity.tenantId, { year, countryCode, producerOperatorId });
    return computeAnnualStatement({ year, countryCode, ...inputs });
  });
}

export function statementCsv(statement) {
  return toCsv(STATEMENT_CSV_COLUMNS, statementToCsvRows(statement));
}

// ---------------------------------------------------------------------------------------------------
// The inputs of the draft rules, from the standing records of one packaging

export async function loadRuleInputs(pool, identity, packagingId, { at = new Date() } = {}) {
  return withTenantTransaction(pool, identity, async (client) => {
    const tenantId = identity.tenantId;
    const exists = await client.query('SELECT 1 FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, packagingId]);
    if (!exists.rowCount) throw notFound();
    const markets = (await client.query(
      `SELECT country_code, market_role, withdrawn_on::text AS withdrawn_on FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets WHERE tenant_id = $1 AND packaging_id = $2 ORDER BY country_code`,
      [tenantId, packagingId],
    )).rows.map((row) => ({ countryCode: row.country_code, marketRole: row.market_role, withdrawnOn: row.withdrawn_on }));
    const references = (await client.query(
      'SELECT country_code, producer_operator_id, registration_reference FROM packaging_epr_references_current WHERE tenant_id = $1 AND packaging_id = $2 ORDER BY country_code, seq',
      [tenantId, packagingId],
    )).rows.map((row) => ({ countryCode: row.country_code, producerOperatorId: row.producer_operator_id, registrationReference: row.registration_reference }));
    const producers = [...new Set(references.map((row) => row.producerOperatorId).filter((id) => id !== null))];
    let statuses = []; let mandates = []; let endUserInfo = []; let authorisations = [];
    if (producers.length > 0) {
      statuses = (await client.query(
        `SELECT operator_id, country_code, basis, registration_number, fulfilment_mode, pro_agreement_valid_from::text AS pro_from, pro_agreement_valid_to::text AS pro_to
           FROM producer_epr_status_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])`,
        [tenantId, producers],
      )).rows.map((row) => ({
        operatorId: row.operator_id, countryCode: row.country_code, basis: row.basis, registrationNumber: row.registration_number,
        fulfilmentMode: row.fulfilment_mode, proAgreementValidFrom: row.pro_from, proAgreementValidTo: row.pro_to,
      }));
      mandates = (await client.query(
        `SELECT operator_id, representative_operator_id, country_code, valid_from::text AS valid_from, valid_to::text AS valid_to
           FROM epr_representative_mandates_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])`,
        [tenantId, producers],
      )).rows.map((row) => ({
        representedOperatorId: row.operator_id, representativeOperatorId: row.representative_operator_id, countryCode: row.country_code,
        validFrom: row.valid_from, validTo: row.valid_to,
      }));
      endUserInfo = (await client.query(
        'SELECT operator_id, country_code, item, state FROM epr_end_user_information_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])',
        [tenantId, producers],
      )).rows.map((row) => ({ operatorId: row.operator_id, countryCode: row.country_code, item: row.item, state: row.state }));
      authorisations = (await client.query(
        'SELECT id, supersedes_id, operator_id, country_code, authorisation_status FROM epr_authorisations_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])',
        [tenantId, producers],
      )).rows.map((row) => ({ id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, countryCode: row.country_code, authorisationStatus: row.authorisation_status }));
    }
    // Point (f) of Article 55(1) applies to compostable packaging only: the statement comes from the register of exemption facts.
    const compostableFacts = (await client.query(
      "SELECT id, supersedes_id, ground_kind, applies, stated_on::text AS stated_on FROM exemption_facts_current WHERE tenant_id = $1 AND packaging_id = $2 AND ground_kind = 'art_7_4_e_compostable_plastic'",
      [tenantId, packagingId],
    )).rows.map((row) => ({ id: row.id, supersedesId: row.supersedes_id, groundKind: row.ground_kind, applies: row.applies, statedOn: row.stated_on }));
    return computeEprRuleInputs({ markets, references, statuses, mandates, endUserInfo, authorisations, compostable: computeCompostable({ facts: compostableFacts, at }), at });
  });
}

// ---------------------------------------------------------------------------------------------------
// CSV import of quantities: all or nothing, with a report per row

const COLUMN_FIELDS = Object.freeze({
  packaging_id: 'packagingId', country_code: 'countryCode', period_start: 'periodStart', period_end: 'periodEnd', quantity: 'quantity',
  quantity_unit: 'quantityUnit', source: 'source', source_reference: 'sourceReference', evidence_id: 'evidenceId', supersedes_id: 'supersedesId',
});
const REQUIRED_COLUMNS = Object.freeze(['packaging_id', 'country_code', 'period_start', 'period_end', 'quantity', 'quantity_unit', 'source']);
const QUANTITY_TEXT = /^[0-9]{1,12}(\.[0-9]{1,3})?$/u;

const fieldOf = (message) => /(?:Field|Pole|Das Feld) "?„?([A-Za-z]+)/u.exec(String(message ?? ''))?.[1] ?? null;
const rowError = (row, code, message) => ({ row, field: fieldOf(message), code, message });

// Reads the file into rows of request bodies and the errors found while reading. Nothing is written.
export function readQuantityCsv(text, { now = new Date() } = {}) {
  const errors = [];
  const bad = (code, message) => { throw fail(code, message, 400); };
  if (typeof text !== 'string') bad('EPR_IMPORT_INVALID', 'The import body is not text.');
  const parsed = parseCsv(text, { maxRecords: IMPORT_LIMITS.maxRows + 1 });
  if (parsed.errors.some((error) => error.code === 'CSV_TOO_MANY_RECORDS')) bad('EPR_IMPORT_TOO_LARGE', `The file has more than ${IMPORT_LIMITS.maxRows} rows.`);
  if (parsed.errors.length > 0) {
    throw Object.assign(fail('EPR_IMPORT_INVALID', 'The file is not valid CSV.', 400), { rowErrors: parsed.errors.slice(0, IMPORT_LIMITS.maxReportedErrors).map((error) => ({ row: error.line, field: null, code: error.code, message: 'The CSV syntax is invalid at this record.' })) });
  }
  if (parsed.records.length === 0) bad('EPR_IMPORT_INVALID', 'The file is empty; the first record is the header.');
  const header = parsed.records[0].fields.map((name) => name.trim());
  const unknown = header.filter((name) => !(name in COLUMN_FIELDS));
  if (unknown.length > 0) bad('EPR_IMPORT_INVALID', `The header names columns that are not accepted: ${unknown.slice(0, 5).map((name) => name.slice(0, 40).replace(/[^\x20-\x7e]/gu, '?')).join(', ')}.`);
  if (new Set(header).size !== header.length) bad('EPR_IMPORT_INVALID', 'The header names a column twice.');
  const missing = REQUIRED_COLUMNS.filter((name) => !header.includes(name));
  if (missing.length > 0) bad('EPR_IMPORT_INVALID', `The header lacks the columns: ${missing.join(', ')}.`);

  const rows = [];
  for (const record of parsed.records.slice(1)) {
    if (record.fields.length !== header.length) {
      errors.push(rowError(record.line, 'EPR_IMPORT_ROW_WIDTH_INVALID', `The row has ${record.fields.length} values; the header has ${header.length} columns.`));
      continue;
    }
    const body = {};
    header.forEach((name, index) => {
      const value = record.fields[index].trim();
      if (value !== '') body[COLUMN_FIELDS[name]] = value;
    });
    const { packagingId, ...fields } = body;
    if (packagingId === undefined) { errors.push(rowError(record.line, 'EPR_QUANTITY_FIELD_REQUIRED', 'Field "packagingId" is required.')); continue; }
    if (fields.quantity !== undefined) {
      if (!QUANTITY_TEXT.test(fields.quantity)) { errors.push(rowError(record.line, 'EPR_QUANTITY_FIELD_INVALID', 'Field "quantity" must be a plain number with at most three decimals.')); continue; }
      fields.quantity = Number(fields.quantity);
    }
    try {
      eprQuantities.parse(fields, { now });
    } catch (error) {
      errors.push(rowError(record.line, error.code ?? 'EPR_IMPORT_INVALID', error.message));
      continue;
    }
    rows.push({ line: record.line, packagingId, body: fields });
  }
  return { rows, errors, rowsChecked: parsed.records.length - 1 };
}

// One transaction; a savepoint per row so that every failing row is reported, not only the first. The register's own
// `record` opens and ends its own transaction, so it is handed a connection whose BEGIN, COMMIT and ROLLBACK do nothing:
// the outer transaction is the only one.
function singleTransactionPool(client) {
  const swallowed = /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;?\s*$/iu;
  const wrapper = {
    query: (sql, parameters) => (typeof sql === 'string' && swallowed.test(sql) ? Promise.resolve({ rows: [], rowCount: 0 }) : client.query(sql, parameters)),
    release() {},
    // `withTenantTransaction` assigns the credential on the connection it is handed; the outer transaction already set it.
    get openppwrActorCredential() { return client.openppwrActorCredential; },
    set openppwrActorCredential(_value) {},
  };
  return { connect: async () => wrapper };
}

class ImportRejected extends Error {
  constructor(rowErrors, rowsChecked) { super('import rejected'); this.rowErrors = rowErrors; this.rowsChecked = rowsChecked; }
}

export async function importQuantities(pool, identity, text, { now = new Date() } = {}) {
  const read = readQuantityCsv(text, { now });
  if (read.errors.length > 0) throw rejection(read.errors, read.rowsChecked);
  if (read.rows.length === 0) throw fail('EPR_IMPORT_INVALID', 'The file has a header and no rows.', 400);
  try {
    return await withTenantTransaction(pool, identity, async (client) => {
      const inner = singleTransactionPool(client);
      const errors = [];
      const created = [];
      for (const [index, row] of read.rows.entries()) {
        const savepoint = `epr_import_row_${index}`;
        await client.query(`SAVEPOINT ${savepoint}`);
        try {
          const stored = await eprQuantities.record(inner, identity, row.packagingId, row.body, { now });
          created.push({ row: row.line, id: stored.id });
          await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        } catch (error) {
          await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          if (error?.code === '23P01') errors.push(rowError(row.line, 'EPR_QUANTITY_PERIOD_OVERLAP', 'The period overlaps a standing quantity of the same packaging and Member State.'));
          else if (typeof error?.code === 'string' && /^[A-Z_]+$/u.test(error.code)) errors.push(rowError(row.line, error.code, error.message));
          else throw error;
        }
      }
      if (errors.length > 0) throw new ImportRejected(errors, read.rows.length);
      await appendAudit(client, {
        action: 'packaging.epr_quantity_import_completed',
        entityType: 'packaging_market_quantity_import', entityId: randomUUID(),
        payload: { rows: created.length },
      });
      return { imported: created.length, records: created };
    }, { deadline: 'extended' });
  } catch (error) {
    if (error instanceof ImportRejected) throw rejection(error.rowErrors, error.rowsChecked);
    throw error;
  }
}

function rejection(rowErrors, rowsChecked) {
  return Object.assign(fail('EPR_IMPORT_REJECTED', 'The import was rejected as a whole; no row was recorded.', 422), {
    rowsChecked, rowErrorsTotal: rowErrors.length, rowErrors: rowErrors.slice(0, IMPORT_LIMITS.maxReportedErrors),
  });
}

export const isUuid = (value) => typeof value === 'string' && UUID.test(value);
export const isCountry = (value) => typeof value === 'string' && COUNTRY.test(value);
