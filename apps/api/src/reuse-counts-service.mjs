// Articles 29(1), 29(5), 29(6), 29(10) and 30(1), 30(2) of Regulation (EU) 2025/40 (migration 095): the counts a re-use target
// is measured on. The text is quoted in the migration and in `packages/packaging-master/src/reuse-counts.mjs`.
//
// Pieces, sales units and litres as the operator counts them, summed exactly. No share is computed and none is compared with 40 %
// or 10 %: "equivalent units" has no definition until the implementing act of Article 30(3) exists.

import { withTenantTransaction as inTenantTransaction } from '@openppwr/database';
import { defineRegister, operatorScope, packagingScope } from './append-only-register.mjs';
import { registerAppendOnlyRoutes, standingRows } from './reuse-route-kit.mjs';
import { readBulkCsv, rowError } from './bulk-csv.mjs';
import { errorMessage, requestLocale } from './error-messages.mjs';
import { bulkColumn, bulkSpec, coerceCsvBody } from './prepared-acts-kit.mjs';
import { BEVERAGE_CLASSES, BEVERAGE_MEASURES, TRANSPORT_TARGETS, computeBeverageSales, computeFinalDistributorFacts, computeTransportUnits } from '../../../packages/packaging-master/src/reuse-counts.mjs';

const COUNTRY = { name: 'countryCode', column: 'country_code', type: 'country', required: true };
const YEAR = { name: 'calendarYear', column: 'calendar_year', type: 'integer', min: 2000, max: 2100, required: true };
const EVIDENCE = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };
const MAX_PIECES = Number.MAX_SAFE_INTEGER;

export const transportAnnualUnits = defineRegister({
  prefix: 'TRANSPORT_ANNUAL_UNITS',
  table: 'transport_packaging_annual_units',
  entityType: 'transport_packaging_annual_units',
  subject: 'packaging, Member State, year and target',
  audit: { recorded: 'packaging.transport_annual_units_recorded', corrected: 'packaging.transport_annual_units_corrected' },
  scope: packagingScope,
  fields: [
    COUNTRY, YEAR,
    { name: 'target', column: 'target', type: 'enum', values: TRANSPORT_TARGETS, required: true },
    { name: 'reusableInSystemUnits', column: 'reusable_in_system_units', type: 'integer', min: 0, max: MAX_PIECES, required: true },
    { name: 'otherUnits', column: 'other_units', type: 'integer', min: 0, max: MAX_PIECES, required: true },
    EVIDENCE,
  ],
  identity: ['countryCode', 'calendarYear', 'target'],
  originalKey: ['countryCode', 'calendarYear', 'target'],
  auditFields: ['countryCode', 'calendarYear', 'target', 'reusableInSystemUnits', 'otherUnits'],
  filters: [{ param: 'target', column: 'target', type: 'enum', values: TRANSPORT_TARGETS }],
});

const QUANTITY = { type: 'number', min: 0, max: 1e12, scale: 3, required: true };
export const beverageSales = defineRegister({
  prefix: 'BEVERAGE_SALES',
  table: 'beverage_sales_annual',
  entityType: 'beverage_sales_annual',
  subject: 'distributor, Member State, year, class and measure',
  audit: { recorded: 'operator.beverage_sales_recorded', corrected: 'operator.beverage_sales_corrected' },
  scope: operatorScope,
  fields: [
    COUNTRY, YEAR,
    { name: 'beverageClass', column: 'beverage_class', type: 'enum', values: BEVERAGE_CLASSES, required: true },
    { name: 'measure', column: 'measure', type: 'enum', values: BEVERAGE_MEASURES, required: true },
    { name: 'reusableInSystemQuantity', column: 'reusable_in_system_quantity', ...QUANTITY },
    { name: 'otherQuantity', column: 'other_quantity', ...QUANTITY },
    EVIDENCE,
  ],
  identity: ['countryCode', 'calendarYear', 'beverageClass', 'measure'],
  originalKey: ['countryCode', 'calendarYear', 'beverageClass', 'measure'],
  auditFields: ['countryCode', 'calendarYear', 'beverageClass', 'measure'],
});

export const finalDistributorFacts = defineRegister({
  prefix: 'FINAL_DISTRIBUTOR_FACT',
  table: 'final_distributor_facts',
  entityType: 'final_distributor_fact',
  subject: 'distributor and year',
  audit: { recorded: 'operator.final_distributor_fact_recorded', corrected: 'operator.final_distributor_fact_corrected' },
  scope: operatorScope,
  fields: [YEAR, { name: 'salesAreaAtMost100M2', column: 'sales_area_at_most_100_m2', type: 'boolean', required: true }, { name: 'statedOn', column: 'stated_on', type: 'date', required: true }],
  identity: ['calendarYear'],
  originalKey: ['calendarYear'],
  auditFields: ['calendarYear', 'salesAreaAtMost100M2', 'statedOn'],
});

export const REUSE_COUNT_REGISTERS = Object.freeze({ transportAnnualUnits, beverageSales, finalDistributorFacts });

export async function loadTransportUnits(client, tenantId, { year = null } = {}) {
  const rows = await standingRows(client, tenantId, 'transport_packaging_annual_units', 'TRUE', []);
  const wanted = year === null ? rows : rows.filter((row) => Number(row.calendarYear) === year);
  return computeTransportUnits({ rows: wanted });
}

// Quantities are read as text so that no float ever touches them.
export async function loadBeverageSales(client, tenantId, operatorId) {
  const result = await client.query(
    `SELECT t.id, t.supersedes_id, t.country_code, t.calendar_year, t.beverage_class, t.measure,
            t.reusable_in_system_quantity::text AS reusable_in_system_quantity, t.other_quantity::text AS other_quantity
       FROM beverage_sales_annual_current t WHERE t.tenant_id = $1 AND t.operator_id = $2 ORDER BY t.seq`,
    [tenantId, operatorId],
  );
  return computeBeverageSales({ rows: result.rows.map((row) => ({
    id: row.id, supersedesId: row.supersedes_id, countryCode: row.country_code, calendarYear: row.calendar_year, beverageClass: row.beverage_class, measure: row.measure,
    reusableInSystemQuantity: row.reusable_in_system_quantity, otherQuantity: row.other_quantity,
  })) });
}

export async function loadFinalDistributorFacts(client, tenantId, operatorId) {
  const rows = await standingRows(client, tenantId, 'final_distributor_facts', 't.operator_id = $2', [operatorId]);
  return computeFinalDistributorFacts({ rows });
}

// ---------------------------------------------------------------------------------------------------------------------
// CSV import of the beverage sales (operator-scoped: the shared bulk module takes only packaging-scoped registers).
//
// One file, one transaction. Every row is read and validated; then every row is recorded, each with its own record and audit event, in a
// single transaction. A refusal on any row (a subject that already has a record, a value the register does not accept) rolls the whole file
// back: nothing is written, and the answer lists the refused rows with their line numbers. A dry run runs the very same transaction and
// rolls it back, so it refuses exactly what the import would refuse, including a subject recorded earlier and a subject that occurs twice in
// the file. Entries are append-only; a file that was written is corrected row by row, not undone.

export const BEVERAGE_SALES_CSV = Object.freeze({
  key: 'beverage-sales',
  columns: Object.freeze([
    bulkColumn('country_code', 'countryCode', 'country', { required: true }),
    bulkColumn('calendar_year', 'calendarYear', 'integer', { required: true }),
    bulkColumn('beverage_class', 'beverageClass', 'enum', { required: true, values: BEVERAGE_CLASSES }),
    bulkColumn('measure', 'measure', 'enum', { required: true, values: BEVERAGE_MEASURES }),
    bulkColumn('reusable_in_system_quantity', 'reusableInSystemQuantity', 'number', { required: true }),
    bulkColumn('other_quantity', 'otherQuantity', 'number', { required: true }),
    bulkColumn('evidence_id', 'evidenceId', 'uuid'),
  ]),
});

export async function importBeverageSalesCsv(pool, identity, operatorId, text, { dryRun = false, now = new Date(), register = beverageSales } = {}) {
  const read = readBulkCsv(text, BEVERAGE_SALES_CSV);
  const errors = read.errors.map((error) => ({ ...error }));
  const bodies = [];
  const firstLineOf = new Map();
  for (const row of read.rows) {
    const body = coerceCsvBody(row.body, { integers: ['calendarYear'], numbers: ['reusableInSystemQuantity', 'otherQuantity'] });
    try {
      register.parse(body, { now });
    } catch (error) {
      errors.push(rowError(row.line, null, error.code ?? 'BULK_ROW_INVALID', error.message));
      continue;
    }
    // The same subject twice in one file: the second row is named with the line of the first, before the database is touched.
    const key = [body.countryCode, body.calendarYear, body.beverageClass, body.measure].join('\u0000');
    if (firstLineOf.has(key)) errors.push({ ...rowError(row.line, null, 'BEVERAGE_SALES_DUPLICATE_IN_FILE', `The same country, year, class and measure occur on line ${firstLineOf.get(key)} of this file.`), firstLine: firstLineOf.get(key) });
    else { firstLineOf.set(key, row.line); bodies.push({ line: row.line, body }); }
  }
  const rejected = (list, checked) => Object.assign(new Error('The file was not imported: no row was written.'), { code: 'BULK_IMPORT_REJECTED', status: 422, rowErrors: list.slice(0, 50), rowErrorsTotal: list.length, rowsChecked: checked });
  if (errors.length > 0 || read.rows.length === 0) throw rejected(errors, read.rowsChecked);

  const DRY_RUN_DONE = Symbol('dry run');
  const records = [];
  try {
    await inTenantTransaction(pool, identity, async (client) => {
      await operatorScopeCheck(client, identity.tenantId, operatorId);
      // Each row in a savepoint: a refused row does not stop the others from being checked, so the answer names every refused line.
      const refused = [];
      for (const row of bodies) {
        await client.query('SAVEPOINT beverage_sales_row');
        try {
          const stored = await register.record(pool, identity, operatorId, row.body, { now, client });
          records.push({ row: row.line, id: stored.id });
          await client.query('RELEASE SAVEPOINT beverage_sales_row');
        } catch (error) {
          // Only a refusal the product itself words is a fact about the row. Anything else (a deadlock, a lost connection) goes to the shared
          // error handler, which answers without the database's own text.
          if (typeof error.status !== 'number' || error.status >= 500) throw error;
          await client.query('ROLLBACK TO SAVEPOINT beverage_sales_row');
          refused.push(rowError(row.line, null, error.code ?? 'BULK_ROW_INVALID', error.message));
        }
      }
      if (refused.length > 0) throw rejected(refused, read.rowsChecked);
      if (dryRun) throw DRY_RUN_DONE;
    }, { deadline: 'extended' });
  } catch (error) {
    if (error !== DRY_RUN_DONE) throw error;
    return { status: 'valid', dryRun: true, rowsChecked: read.rowsChecked, imported: 0 };
  }
  return { status: 'accepted', dryRun: false, rowsChecked: read.rowsChecked, imported: records.length, records };
}

export function registerReuseCountsRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission, requirePkgId, requireUuid, withTenantTransaction } = deps;
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/transport-annual-units', register: transportAnnualUnits, scopeOf: (request) => requirePkgId(request.params.id) });
  const operatorOf = (request) => requireUuid(request.params.id);
  registerAppendOnlyRoutes(app, deps, { path: '/v2/economic-operators/:id/beverage-sales', register: beverageSales, scopeOf: operatorOf, permission: 'gap:manage' });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/economic-operators/:id/final-distributor-facts', register: finalDistributorFacts, scopeOf: operatorOf, permission: 'gap:manage' });
  app.get('/v2/reuse-counts/transport', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const raw = Array.isArray(request.query?.year) ? request.query.year[0] : request.query?.year;
    const year = raw === undefined || raw === '' ? null : Number(raw);
    if (year !== null && (!Number.isInteger(year) || year < 2000 || year > 2100)) {
      throw Object.assign(new Error('Parameter "year" must be a calendar year between 2000 and 2100.'), { code: 'TRANSPORT_ANNUAL_UNITS_FIELD_INVALID', status: 422 });
    }
    response.json(await withTenantTransaction(pool, request.identity, (client) => loadTransportUnits(client, request.identity.tenantId, { year })));
  }));
  app.get('/v2/economic-operators/:id/beverage-sales/totals', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const operatorId = operatorOf(request);
    response.json(await withTenantTransaction(pool, request.identity, async (client) => {
      await operatorScopeCheck(client, request.identity.tenantId, operatorId);
      return { operatorId, ...(await loadBeverageSales(client, request.identity.tenantId, operatorId)), finalDistributor: await loadFinalDistributorFacts(client, request.identity.tenantId, operatorId) };
    }));
  }));
  app.post('/v2/economic-operators/:id/beverage-sales/import', rateLimit('import'), express.raw({ type: ['text/csv'], limit: 1024 * 1024 }), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'gap:manage');
    const operatorId = operatorOf(request);
    const text = Buffer.isBuffer(request.body) ? request.body.toString('utf8') : '';
    const dryRun = request.query?.dryRun === 'true';
    try {
      response.status(dryRun ? 200 : 201).json(await importBeverageSalesCsv(pool, request.identity, operatorId, text, { dryRun }));
    } catch (error) {
      if (!Array.isArray(error?.rowErrors)) throw error;
      // The shared error responder carries a code and a message only; the list of refused lines is the point of this answer.
      const locale = requestLocale(request.get('accept-language'));
      const localize = (code, fallback) => (locale === 'en' ? fallback : errorMessage(locale, code, fallback));
      response.status(Number(error.status) || 422).json({ error: {
        code: error.code, message: localize(error.code, error.message), rowsChecked: error.rowsChecked ?? null, rowErrorsTotal: error.rowErrorsTotal ?? error.rowErrors.length,
        rowErrors: error.rowErrors.map((item) => ({ ...item, message: localize(item.code, item.message) })),
      } });
    }
  }));
}

async function operatorScopeCheck(client, tenantId, operatorId) {
  const found = await client.query('SELECT 1 FROM economic_operators WHERE tenant_id = $1 AND id = $2', [tenantId, operatorId]);
  if (!found.rowCount) throw Object.assign(new Error('Resource not found.'), { code: 'RESOURCE_NOT_FOUND', status: 404 });
}

export const REUSE_COUNT_BULK_REGISTERS = Object.freeze([
  bulkSpec({
    key: 'transport-annual-units', title: 'Pieces of transport packaging per year (Article 30(1))', permission: 'packaging:write',
    columns: [
      bulkColumn('country_code', 'countryCode', 'country', { required: true }),
      bulkColumn('calendar_year', 'calendarYear', 'integer', { required: true }),
      bulkColumn('target', 'target', 'enum', { required: true, values: TRANSPORT_TARGETS }),
      bulkColumn('reusable_in_system_units', 'reusableInSystemUnits', 'integer', { required: true }),
      bulkColumn('other_units', 'otherUnits', 'integer', { required: true }),
      bulkColumn('evidence_id', 'evidenceId', 'uuid', { ref: 'evidence_files' }),
    ],
    coerce: { integers: ['calendarYear', 'reusableInSystemUnits', 'otherUnits'] },
    record: (pool, identity, packagingId, body, options) => transportAnnualUnits.record(pool, identity, packagingId, body, options),
  }),
]);
