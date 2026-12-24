// SPDX-License-Identifier: Apache-2.0
//
// The catalogue in version 2.
//
//   GET /v2/catalog/summary       the number of records of each collection
//   GET /v2/catalog/:resource     one collection (packaging, materials, components, boms, suppliers), paged by a cursor
//
// Everything the 1.4.0 catalogue showed is here, with two additions to a packaging:
//
//   legacy    the type, the country, the recycled content and its basis as they were stored before version 2 stopped keeping them on the
//             packaging. Read only: a file that is imported cannot set them (the import refuses the fields), and nothing here is judged by a
//             rule. The flat columns stay in the item as they were in 1.4.0, so no client loses a field.
//   markets   the Member States where the packaging is made available (the current record of each market), because the country of a
//             packaging is a list of markets in version 2, not one column.
//
// A supplier role holds `read-own`, not `read`, and is refused as in /v1.

import { PAGE_QUERY_SCHEMA, defineRouteContract, encodeCursor, pageSchema, parsePageQuery } from './api-version.mjs';
import { DAY, DECIMAL, NULLABLE_DECIMAL, TEXT_ID, COUNTRY_CODE, anyOf, array, closed, enumOf, text } from './v2-shapes.mjs';

const nullableText = text(256, { nullable: true });
const COUNT = { type: 'integer', minimum: 0 };
const RESOURCES = Object.freeze(['packaging', 'materials', 'components', 'boms', 'suppliers']);
const MARKETS_KEPT = 60;

const MARKET_SCHEMA = closed({
  countryCode: COUNTRY_CODE,
  marketRole: enumOf(['first_market', 'subsequent_market'], { nullable: true }),
  firstMadeAvailableOn: { type: ['string', 'null'], format: 'date' },
  withdrawnOn: { type: ['string', 'null'], format: 'date' },
});
const LEGACY_SCHEMA = closed({
  packagingType: enumOf(['sales', 'grouped', 'transport', 'ecommerce', 'reusable'], { nullable: true }),
  country: { type: ['string', 'null'], pattern: '^[A-Z]{2}$' },
  recycledContentPct: NULLABLE_DECIMAL,
  recycledContentBasis: enumOf(['declared', 'computed_from_bom'], { nullable: true }),
});

const PACKAGING_ITEM = closed({
  id: TEXT_ID, name: TEXT_ID,
  packaging_type: enumOf(['sales', 'grouped', 'transport', 'ecommerce', 'reusable'], { nullable: true }),
  packaging_level: enumOf(['sales', 'grouped', 'transport', 'ecommerce'], { nullable: true }),
  country: { type: ['string', 'null'], pattern: '^[A-Z]{2}$' }, supplier_id: TEXT_ID,
  mass_g: NULLABLE_DECIMAL, volume_cm3: NULLABLE_DECIMAL, recycled_content_pct: NULLABLE_DECIMAL,
  recycled_content_basis: enumOf(['declared', 'computed_from_bom'], { nullable: true }), status: TEXT_ID,
  legacy: LEGACY_SCHEMA, markets: array(MARKET_SCHEMA, { maxItems: MARKETS_KEPT }), marketsTotal: COUNT,
});
const CATALOGUE_ITEM = anyOf(
  PACKAGING_ITEM,
  closed({ id: TEXT_ID, name: TEXT_ID, family: TEXT_ID, polymer_code: nullableText, is_plastic: { type: ['boolean', 'null'] }, recycled_content_pct: NULLABLE_DECIMAL }),
  closed({ id: TEXT_ID, name: TEXT_ID, material_id: TEXT_ID, supplier_id: TEXT_ID, mass_g: DECIMAL, recycled_content_pct: NULLABLE_DECIMAL }),
  closed({ id: TEXT_ID, packaging_id: TEXT_ID, version: { type: 'integer', minimum: 1 }, status: enumOf(['draft', 'approved', 'superseded']) }),
  closed({ id: TEXT_ID, name: TEXT_ID, status: TEXT_ID }),
);

export const ROUTE_CONTRACT = defineRouteContract([
  {
    method: 'get', path: '/v2/catalog/summary', summary: 'Count the records of the catalogue: packaging, materials, components, bills of materials and suppliers', permission: 'read', limitClass: 'read',
    response: { status: 200, schema: closed({ packaging: COUNT, materials: COUNT, components: COUNT, boms: COUNT, suppliers: COUNT }) },
    errors: [401, 403, 404, 429],
  },
  {
    method: 'get', path: '/v2/catalog/:resource', summary: 'List one catalogue collection, paged by a cursor; a packaging carries its legacy block and its markets', permission: 'read', limitClass: 'read',
    request: { params: closed({ resource: enumOf(RESOURCES) }), query: PAGE_QUERY_SCHEMA },
    response: { status: 200, schema: pageSchema(CATALOGUE_ITEM) },
    errors: [400, 401, 403, 404, 429],
  },
]);

const LISTS = Object.freeze({
  // The columns migrations 041-043 added are listed because a catalogue that does not show them leaves an operator unable to see the data
  // their assessments are decided by. Every one of them is nullable.
  packaging: { sql: 'SELECT id,name,packaging_type,packaging_level,country,supplier_id,mass_g,volume_cm3,recycled_content_pct,recycled_content_basis,status FROM packaging', key: 'id' },
  materials: { sql: 'SELECT id,name,family,polymer_code,is_plastic,recycled_content_pct FROM materials', key: 'id' },
  components: { sql: 'SELECT id,name,material_id,supplier_id,mass_g,recycled_content_pct FROM components', key: 'id' },
  boms: { sql: 'SELECT id,packaging_id,version,status FROM boms', key: 'id' },
  suppliers: { sql: 'SELECT id,name,status FROM suppliers', key: 'id' },
});

const day = (value) => (value === null || value === undefined ? null : (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)));

/** One packaging row as the item of the catalogue: the flat columns of 1.4.0, the legacy block and the markets. */
export function packagingItem(row, markets) {
  const kept = markets.slice(0, MARKETS_KEPT).map((market) => ({
    countryCode: market.country_code, marketRole: market.market_role ?? null, firstMadeAvailableOn: day(market.first_made_available_on), withdrawnOn: day(market.withdrawn_on),
  }));
  return {
    ...row,
    legacy: { packagingType: row.packaging_type ?? null, country: row.country ?? null, recycledContentPct: row.recycled_content_pct ?? null, recycledContentBasis: row.recycled_content_basis ?? null },
    markets: kept, marketsTotal: markets.length,
  };
}

export function registerCatalogV2Routes(app, deps) {
  const { pool, rateLimit, asyncRoute, requirePermission, withTenantTransaction } = deps;

  app.get('/v2/catalog/summary', rateLimit('read'), asyncRoute(async (request, response) => {
    requirePermission(request.identity, 'read');
    const result = await withTenantTransaction(pool, request.identity, (client) => client.query(
      `SELECT (SELECT count(*)::int FROM packaging) AS packaging, (SELECT count(*)::int FROM materials) AS materials, (SELECT count(*)::int FROM components) AS components,
              (SELECT count(*)::int FROM boms) AS boms, (SELECT count(*)::int FROM suppliers) AS suppliers`,
    ));
    response.set('Cache-Control', 'no-store').json(result.rows[0]);
  }));

  app.get('/v2/catalog/:resource', rateLimit('read'), asyncRoute(async (request, response) => {
    const list = Object.hasOwn(LISTS, request.params.resource) ? LISTS[request.params.resource] : null;
    if (list === null) throw Object.assign(new Error('Resource not found.'), { code: 'RESOURCE_NOT_FOUND', status: 404 });
    requirePermission(request.identity, 'read');
    const { limit, position } = parsePageQuery(request.query);
    if (position !== null && (Object.keys(position).join() !== 'i' || typeof position.i !== 'string' || position.i.length > 256)) {
      throw Object.assign(new Error('The cursor is not valid.'), { code: 'CURSOR_INVALID', status: 400 });
    }
    const body = await withTenantTransaction(pool, request.identity, async (client) => {
      const rows = (await client.query(
        `${list.sql} ${position === null ? '' : 'WHERE id > $2'} ORDER BY id LIMIT $1`,
        position === null ? [limit + 1] : [limit + 1, position.i],
      )).rows;
      const page = rows.slice(0, limit);
      let items = page;
      if (request.params.resource === 'packaging' && page.length > 0) {
        const markets = (await client.query(
          `SELECT packaging_id, country_code, market_role, first_made_available_on, withdrawn_on FROM packaging_markets_current WHERE packaging_id = ANY($1::text[]) ORDER BY packaging_id, country_code`,
          [page.map((row) => row.id)],
        )).rows;
        const byPackaging = new Map();
        for (const market of markets) { if (!byPackaging.has(market.packaging_id)) byPackaging.set(market.packaging_id, []); byPackaging.get(market.packaging_id).push(market); }
        items = page.map((row) => packagingItem(row, byPackaging.get(row.id) ?? []));
      }
      return { items, limit, nextCursor: rows.length > limit ? encodeCursor({ i: page[page.length - 1].id }) : null };
    });
    response.set('Cache-Control', 'no-store').json(body);
  }));
}
