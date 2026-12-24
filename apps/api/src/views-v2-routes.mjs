// SPDX-License-Identifier: Apache-2.0
//
// Read-only views over what is recorded, and the comparison of a rule package with what it replaces, in version 2:
//
//   GET /v2/views/recycled-share-by-plant-year           the recycled share of the plastic a plant made in a year (Article 7), by category group
//   GET /v2/views/quantities-by-operator-market-year     the quantities made available, summed per producer, Member State and year
//   GET /v2/views/reuse-units-by-operator-market-year    the re-use pieces (Article 29(1), (5)), summed per producer, Member State, year and target
//   GET /v2/rule-packages/:id/impact                     per rule of a loaded package: the results of the rule it replaces, the results of the rule itself
//                                                        and how the two compare, with a change of subject reported apart from a change of outcome
//
// A view is information: it never changes a result, a gap or the readiness of a review, and it reads nothing a result is built from except by
// the same functions the assessment calls. A figure that cannot be established is `null` with a `reason`; a combination nothing was recorded for is
// absent from the list, not a row of zeros. No share of pieces is computed: Article 30(3) leaves the definition of equivalent units to an act that
// is not adopted. The supplier role has no business with any of these and is answered as if the routes did not exist.

import { PAGE_QUERY_SCHEMA, defineRouteContract, encodeCursor, pageSchema, parsePageQuery } from './api-version.mjs';
import { notFound } from './append-only-register.mjs';
import { loadPlantYearAverage } from './recycled-content-plants-service.mjs';
import { REUSE_COUNTS_NOTICE } from '../../../packages/packaging-master/src/reuse-counts.mjs';
import { WORKING_CALCULATION_NOTICE } from '../../../packages/packaging-master/src/plant-average.mjs';

const UUID = { type: 'string', format: 'uuid' };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const COUNTRY = { type: 'string', pattern: '^[A-Z]{2}$' };
const closed = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const nullable = (schema) => ({ ...schema, type: [schema.type, 'null'] });
const COUNT = { type: 'integer', minimum: 0 };
const DECIMAL_TEXT = { type: 'string', pattern: '^[0-9]+(\\.[0-9]+)?$' };

const bad = (message, code = 'PAGINATION_INVALID') => Object.assign(new Error(message), { code, status: 400 });
const cursorInvalid = () => bad('The cursor is not valid.', 'CURSOR_INVALID');

// ---- the three views ------------------------------------------------------------------------------------------------------------------------

const VIEW_QUERY = (extra = {}) => ({ type: 'object', properties: { ...PAGE_QUERY_SCHEMA.properties, year: { type: 'string', pattern: '^[0-9]{4}$' }, ...extra }, additionalProperties: false });
const NOTICE = { type: 'string' };

const PLANT_ITEM = closed({
  plantCode: { type: 'string', maxLength: 64 }, calendarYear: { type: 'integer' },
  groups: { type: 'array', items: closed({
    category: { type: 'string' }, annexIICategory: { type: ['integer', 'null'] }, averagePercent: { type: ['string', 'null'] },
    units: { type: 'string' }, packagingCount: COUNT,
  }) },
  undeterminedCount: COUNT, excludedCount: COUNT, complete: { type: 'boolean' },
  reason: { type: ['string', 'null'], enum: ['plant_average_not_established', 'no_qualifying_plastic', null] },
  informationOnly: { type: 'boolean', enum: [true] }, notice: NOTICE,
});
const QUANTITY_ITEM = closed({
  operatorId: { type: ['string', 'null'], format: 'uuid' }, countryCode: COUNTRY, calendarYear: { type: 'integer' }, quantityUnit: { type: 'string', enum: ['piece', 'kg'] },
  totalQuantity: DECIMAL_TEXT, packagingCount: COUNT, rowCount: COUNT, reason: { type: ['string', 'null'], enum: ['no_producer_linked', null] },
  informationOnly: { type: 'boolean', enum: [true] },
});
const REUSE_ITEM = closed({
  operatorId: { type: ['string', 'null'], format: 'uuid' }, countryCode: COUNTRY, calendarYear: { type: 'integer' }, target: { type: 'string', enum: ['art_29_1', 'art_29_5'] },
  reusableInSystemUnits: { type: 'string' }, otherUnits: { type: 'string' }, totalUnits: { type: 'string' }, packagingCount: COUNT,
  reason: { type: ['string', 'null'], enum: ['no_producer_linked', null] }, informationOnly: { type: 'boolean', enum: [true] }, notice: NOTICE,
});

// ---- the impact of a rule package -----------------------------------------------------------------------------------------------------------

const OUTCOMES = Object.freeze(['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE']);
const SUBJECT_KINDS = ['packaging', 'packaging_market', 'operator', 'operator_market', 'operator_market_year', 'plant_year'];
const COUNTS = closed({ PASS: COUNT, FAIL: COUNT, UNKNOWN: COUNT, NOT_APPLICABLE: COUNT, total: COUNT });
const IMPACT_ITEM = closed({
  ruleId: { type: 'string' }, version: { type: 'string' }, subjectKind: { type: 'string', enum: SUBJECT_KINDS }, inForce: { type: 'boolean' },
  previousVersion: { type: ['string', 'null'] }, previousSubjectKind: { type: ['string', 'null'], enum: [...SUBJECT_KINDS, null] },
  subjectChange: { anyOf: [closed({ from: { type: 'string', enum: SUBJECT_KINDS }, to: { type: 'string', enum: SUBJECT_KINDS } }), { type: 'null' }] },
  before: { anyOf: [COUNTS, { type: 'null' }] }, after: { anyOf: [COUNTS, { type: 'null' }] },
  comparison: { anyOf: [closed({ unchanged: COUNT, changed: COUNT, onlyBefore: COUNT, onlyAfter: COUNT }), { type: 'null' }] },
  reason: { type: ['string', 'null'], enum: ['new_rule', 'previous_not_assessed', 'not_assessed_yet', 'subject_changed', null] },
});
const IMPACT_QUERY = { type: 'object', properties: { ...PAGE_QUERY_SCHEMA.properties, packageVersion: { type: 'string', maxLength: 64 } }, additionalProperties: false };

const IMPACT_PAGE = (() => {
  const page = pageSchema(IMPACT_ITEM);
  return { ...page, properties: { packageId: { type: 'string' }, packageVersion: { type: 'string' }, ruleCount: COUNT, ...page.properties }, required: ['packageId', 'packageVersion', 'ruleCount', ...page.required] };
})();

export const ROUTE_CONTRACT = defineRouteContract([
  {
    method: 'get', path: '/v2/views/recycled-share-by-plant-year', summary: 'The recycled share of the plastic a manufacturing plant made in a year, by category group; information only, and null with a reason where it cannot be established',
    permission: 'read', limitClass: 'read',
    request: { query: VIEW_QUERY({ plantCode: { type: 'string', maxLength: 64 }, q: { type: 'string', maxLength: 64, description: 'Part of the plant code.' } }) },
    response: { status: 200, schema: pageSchema(PLANT_ITEM) }, errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/views/quantities-by-operator-market-year', summary: 'The quantities made available, summed per producer, Member State, year and unit; a combination nothing was recorded for is absent',
    permission: 'read', limitClass: 'read',
    request: { query: VIEW_QUERY({ operatorId: UUID, country: COUNTRY }) },
    response: { status: 200, schema: pageSchema(QUANTITY_ITEM) }, errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/views/reuse-units-by-operator-market-year', summary: 'The re-use pieces recorded for the targets of Article 29(1) and (5), summed per producer, Member State, year and target; no share is computed',
    permission: 'read', limitClass: 'read',
    request: { query: VIEW_QUERY({ operatorId: UUID, country: COUNTRY }) },
    response: { status: 200, schema: pageSchema(REUSE_ITEM) }, errors: [400, 401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/rule-packages/:id/impact', summary: 'Compare, rule by rule, the results of a loaded rule package with the results of the rules it replaces; a change of subject is reported apart from a change of outcome',
    permission: 'read', limitClass: 'read',
    request: { params: closed({ id: { type: 'string', minLength: 1, maxLength: 256 } }), query: IMPACT_QUERY },
    response: { status: 200, schema: IMPACT_PAGE }, errors: [400, 401, 403, 404, 429],
  },
]);

// ---- reading the request --------------------------------------------------------------------------------------------------------------------

function readYear(query) {
  if (query?.year === undefined) return null;
  const year = Number(query.year);
  if (!/^[0-9]{4}$/u.test(String(query.year)) || year < 2000 || year > 2100) throw bad('year must be a four digit year between 2000 and 2100.');
  return year;
}
function readUuid(query, name) {
  if (query?.[name] === undefined) return null;
  if (typeof query[name] !== 'string' || !UUID_PATTERN.test(query[name])) throw bad(`${name} must be a UUID.`);
  return query[name].toLowerCase();
}
function readCountry(query) {
  if (query?.country === undefined) return null;
  if (typeof query.country !== 'string' || !/^[A-Z]{2}$/u.test(query.country)) throw bad('country must be a two letter code in capitals.');
  return query.country;
}
// A cursor of these lists holds exactly the named keys, each of the stated kind; any other cursor is refused and never read as a position.
function readPosition(position, shape) {
  if (position === null) return null;
  const keys = Object.keys(shape);
  if (Object.keys(position).length !== keys.length || !keys.every((key) => (shape[key] === 'string' ? typeof position[key] === 'string' && position[key].length <= 256 : Number.isInteger(position[key])))) throw cursorInvalid();
  return position;
}
const escapeLike = (text) => text.replace(/[\\%_]/gu, (character) => `\\${character}`);

// The producer of a quantity is the one the packaging's market of that country names; a packaging with none is listed under no producer.
const PRODUCER_OF = `(SELECT DISTINCT tenant_id, packaging_id, country_code, producer_operator_id FROM packaging_epr_references_current) r`;

export function registerViewsV2Routes(app, deps) {
  const { pool, rateLimit, asyncRoute, requirePermission, requireUuid, withTenantTransaction } = deps;
  const guarded = (permission, handler) => asyncRoute(async (request, response) => {
    if (request.identity?.role === 'supplier_user') throw notFound();
    requirePermission(request.identity, permission);
    await handler(request, response);
  });
  const send = (response, items, limit, position) => response.set('Cache-Control', 'no-store').json({ items: items.slice(0, limit), limit, nextCursor: items.length > limit ? encodeCursor(position(items[limit - 1])) : null });

  app.get('/v2/views/recycled-share-by-plant-year', rateLimit('read'), guarded('read', async (request, response) => {
    const { limit, position } = parsePageQuery(request.query);
    const after = readPosition(position, { p: 'string', y: 'integer' });
    const year = readYear(request.query);
    const plantCode = request.query.plantCode;
    if (plantCode !== undefined && (typeof plantCode !== 'string' || plantCode.length === 0 || plantCode.length > 64)) throw bad('plantCode must be text of 1 to 64 characters.');
    const q = request.query.q;
    if (q !== undefined && (typeof q !== 'string' || q.length === 0 || q.length > 64)) throw bad('q must be text of 1 to 64 characters.');
    const parameters = [];
    const bind = (value) => { parameters.push(value); return `$${parameters.length}`; };
    const conditions = [];
    if (year !== null) conditions.push(`calendar_year=${bind(year)}`);
    if (plantCode !== undefined) conditions.push(`plant_code=${bind(plantCode)}`);
    if (q !== undefined) conditions.push(`plant_code ILIKE ${bind(`%${escapeLike(q)}%`)}`);
    if (after) conditions.push(`(plant_code,calendar_year)>(${bind(after.p)},${bind(after.y)})`);
    const items = await withTenantTransaction(pool, request.identity, async (client) => {
      const pairs = (await client.query(
        `SELECT DISTINCT plant_code, calendar_year FROM packaging_plant_production_current ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY plant_code, calendar_year LIMIT ${bind(limit + 1)}`,
        parameters,
      )).rows;
      const built = [];
      for (const pair of pairs) {
        const average = await loadPlantYearAverage(client, request.identity.tenantId, pair.plant_code, pair.calendar_year);
        const groups = average.items.map((group) => ({ category: group.category, annexIICategory: group.annexIICategory, averagePercent: group.averagePercent, units: group.units, packagingCount: group.packagingIds.length }));
        let reason = null;
        if (groups.length === 0) reason = average.complete ? 'no_qualifying_plastic' : 'plant_average_not_established';
        built.push({
          plantCode: average.plantCode, calendarYear: average.calendarYear, groups, undeterminedCount: average.undetermined.length, excludedCount: average.excluded.length,
          complete: average.complete, reason, informationOnly: true, notice: WORKING_CALCULATION_NOTICE,
        });
      }
      return built;
    });
    send(response, items, limit, (last) => ({ p: last.plantCode, y: last.calendarYear }));
  }));

  // One grouped read; the grouping key is the cursor, so a page boundary never cuts a sum in two.
  const operatorView = ({ path, table, valueColumns, build }) => app.get(path, rateLimit('read'), guarded('read', async (request, response) => {
    const { limit, position } = parsePageQuery(request.query);
    const after = readPosition(position, { o: 'string', c: 'string', y: 'integer', k: 'string' });
    const year = readYear(request.query);
    const operatorId = readUuid(request.query, 'operatorId');
    const country = readCountry(request.query);
    const parameters = [];
    const bind = (value) => { parameters.push(value); return `$${parameters.length}`; };
    const conditions = [];
    if (year !== null) conditions.push(`${valueColumns.year} = ${bind(year)}`);
    if (operatorId !== null) conditions.push(`r.producer_operator_id = ${bind(operatorId)}::uuid`);
    if (country !== null) conditions.push(`q.country_code = ${bind(country)}`);
    const key = `(COALESCE(r.producer_operator_id::text,''), q.country_code, ${valueColumns.year}, ${valueColumns.kind})`;
    const having = after ? `HAVING ${key} > (${bind(after.o)}, ${bind(after.c)}, ${bind(after.y)}, ${bind(after.k)})` : '';
    const rows = (await withTenantTransaction(pool, request.identity, (client) => client.query(
      `SELECT r.producer_operator_id AS operator_id, q.country_code, ${valueColumns.year} AS calendar_year, ${valueColumns.kind} AS kind, ${valueColumns.select}, count(DISTINCT q.packaging_id)::int AS packaging_count, count(*)::int AS row_count
         FROM ${table} q LEFT JOIN ${PRODUCER_OF} ON r.tenant_id = q.tenant_id AND r.packaging_id = q.packaging_id AND r.country_code = q.country_code
        ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
        GROUP BY r.producer_operator_id, q.country_code, ${valueColumns.year}, ${valueColumns.kind} ${having}
        ORDER BY ${key} LIMIT ${bind(limit + 1)}`,
      parameters,
    ))).rows;
    response.set('Cache-Control', 'no-store').json({
      items: rows.slice(0, limit).map(build), limit,
      nextCursor: rows.length > limit ? encodeCursor({ o: rows[limit - 1].operator_id ?? '', c: rows[limit - 1].country_code, y: rows[limit - 1].calendar_year, k: rows[limit - 1].kind }) : null,
    });
  }));

  operatorView({
    path: '/v2/views/quantities-by-operator-market-year', table: 'packaging_market_quantities_current',
    valueColumns: { year: 'EXTRACT(YEAR FROM q.period_start)::int', kind: 'q.quantity_unit', select: 'SUM(q.quantity)::text AS total' },
    build: (row) => ({
      operatorId: row.operator_id ?? null, countryCode: row.country_code, calendarYear: row.calendar_year, quantityUnit: row.kind, totalQuantity: row.total,
      packagingCount: row.packaging_count, rowCount: row.row_count, reason: row.operator_id ? null : 'no_producer_linked', informationOnly: true,
    }),
  });
  operatorView({
    path: '/v2/views/reuse-units-by-operator-market-year', table: 'transport_packaging_annual_units_current',
    valueColumns: { year: 'q.calendar_year', kind: 'q.target', select: 'SUM(q.reusable_in_system_units)::numeric::text AS reusable, SUM(q.other_units)::numeric::text AS other, SUM(q.reusable_in_system_units + q.other_units)::numeric::text AS total' },
    build: (row) => ({
      operatorId: row.operator_id ?? null, countryCode: row.country_code, calendarYear: row.calendar_year, target: row.kind, reusableInSystemUnits: row.reusable, otherUnits: row.other, totalUnits: row.total,
      packagingCount: row.packaging_count, reason: row.operator_id ? null : 'no_producer_linked', informationOnly: true, notice: REUSE_COUNTS_NOTICE,
    }),
  });

  app.get('/v2/rule-packages/:id/impact', rateLimit('read'), guarded('read', async (request, response) => {
    const { limit, position } = parsePageQuery(request.query);
    const after = readPosition(position, { r: 'string', v: 'string' });
    const packageId = request.params.id;
    const requestedVersion = request.query.packageVersion;
    if (requestedVersion !== undefined && (typeof requestedVersion !== 'string' || requestedVersion.length === 0 || requestedVersion.length > 64)) throw bad('packageVersion must be text of 1 to 64 characters.');
    const body = await withTenantTransaction(pool, request.identity, async (client) => {
      const loaded = (await client.query(
        `SELECT package_id, package_version, rule_count FROM rule_packages WHERE package_id = $1 AND ($2::text IS NULL OR package_version = $2) ORDER BY imported_at DESC, package_version DESC LIMIT 1`,
        [packageId, requestedVersion ?? null],
      )).rows[0];
      if (!loaded) throw notFound();
      const rules = (await client.query(
        `SELECT rule_id, version, subject_kind, effective_from, effective_to, lifecycle_status FROM rule_versions WHERE package_id = $1 AND package_version = $2
          AND ($3::text IS NULL OR (rule_id, version) > ($3, $4)) ORDER BY rule_id, version LIMIT $5`,
        [loaded.package_id, loaded.package_version, after?.r ?? null, after?.v ?? null, limit + 1],
      )).rows;
      const items = [];
      for (const rule of rules.slice(0, limit)) items.push(await impactOf(client, rule));
      return { packageId: loaded.package_id, packageVersion: loaded.package_version, ruleCount: loaded.rule_count, items, limit, nextCursor: rules.length > limit ? encodeCursor({ r: rules[limit - 1].rule_id, v: rules[limit - 1].version }) : null };
    });
    response.set('Cache-Control', 'no-store').json(body);
  }));
}

// The newest result of each subject under one version of a rule, whether it is still the current one or a later run (of the next version) has replaced it:
// the comparison needs what the replaced version said, and a replaced result is kept, not deleted.
const LATEST_OF_RULE_VERSION = `SELECT DISTINCT ON (a.subject_key) a.subject_key, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
   WHERE a.rule_id = $1 AND a.rule_version = $2 AND a.status IN ('completed', 'superseded') ORDER BY a.subject_key, a.evaluated_at DESC, a.id DESC`;

const countsOf = async (client, ruleId, version) => {
  const rows = (await client.query(
    `WITH latest AS (${LATEST_OF_RULE_VERSION}) SELECT outcome, count(*)::int AS n FROM latest GROUP BY outcome`, [ruleId, version],
  )).rows;
  const counts = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0]));
  for (const row of rows) counts[row.outcome] = row.n;
  const total = OUTCOMES.reduce((sum, outcome) => sum + counts[outcome], 0);
  // Nothing assessed under that version is `null`, not a row of zeros: it says the rule has not been run, not that it found nothing.
  return total === 0 ? null : { ...counts, total };
};

async function impactOf(client, rule) {
  const subjectKind = rule.subject_kind ?? 'packaging';
  const previous = (await client.query(
    `SELECT version, subject_kind FROM rule_versions WHERE rule_id = $1 AND version <> $2 AND (effective_from, version) < ($3::date, $2) ORDER BY effective_from DESC, version DESC LIMIT 1`,
    [rule.rule_id, rule.version, rule.effective_from],
  )).rows[0] ?? null;
  const inForce = rule.lifecycle_status !== 'withdrawn' && rule.effective_from <= new Date() && (!rule.effective_to || rule.effective_to >= new Date());
  const after = await countsOf(client, rule.rule_id, rule.version);
  const item = {
    ruleId: rule.rule_id, version: rule.version, subjectKind, inForce, previousVersion: previous?.version ?? null, previousSubjectKind: previous ? (previous.subject_kind ?? 'packaging') : null,
    subjectChange: null, before: null, after, comparison: null, reason: null,
  };
  if (!previous) { item.reason = 'new_rule'; return item; }
  item.before = await countsOf(client, rule.rule_id, previous.version);
  if (item.previousSubjectKind !== subjectKind) {
    // The two versions are about different things, so their results cannot be set side by side: the change is of subject, not of outcome.
    item.subjectChange = { from: item.previousSubjectKind, to: subjectKind };
    item.reason = 'subject_changed';
    return item;
  }
  if (item.before === null) { item.reason = 'previous_not_assessed'; return item; }
  if (after === null) { item.reason = 'not_assessed_yet'; return item; }
  const compared = (await client.query(
    `WITH b AS (${LATEST_OF_RULE_VERSION}), n AS (${LATEST_OF_RULE_VERSION.replaceAll('$2', '$3')})
     SELECT count(*) FILTER (WHERE b.outcome = n.outcome)::int AS unchanged, count(*) FILTER (WHERE b.outcome <> n.outcome)::int AS changed,
            count(*) FILTER (WHERE n.subject_key IS NULL)::int AS only_before, count(*) FILTER (WHERE b.subject_key IS NULL)::int AS only_after
       FROM b FULL JOIN n ON n.subject_key = b.subject_key`, [rule.rule_id, previous.version, rule.version],
  )).rows[0];
  item.comparison = { unchanged: compared.unchanged, changed: compared.changed, onlyBefore: compared.only_before, onlyAfter: compared.only_after };
  return item;
}
