// The EPR registers (migrations 067 to 069), the annual statement and the quantity import, through HTTP against a real
// database. Written to be run by `scripts/testing/run-integration-tests.mjs`; it is not part of the unit run.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/epr-routes.integration.test.mjs
//
// The routes are mounted the way the product mounts them: `createApp({ routeModules: [registerEprRoutes] })`.
//
// The annual total is checked against a figure worked out by hand (comments at `EXPECTED`), not against the function that
// computes it.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { registerEprRoutes } from '../src/epr-routes.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
let actorId;
let other;
const operators = {};
const storageRoot = resolve('.runtime-test', `epr-routes-${randomUUID()}`);

async function raw(path, { method = 'GET', as = 'compliance_manager', token, body, headers = {} } = {}) {
  return fetch(`${baseUrl}${path}`, { method, headers: { authorization: `Bearer ${token ?? identities[as].token}`, ...headers }, body });
}
async function call(path, { method = 'GET', as = 'compliance_manager', token, body } = {}) {
  const response = await raw(path, { method, as, token, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  return { status: response.status, body: await response.json() };
}
const codeOf = (response) => response.body.error?.code ?? response.body.code;
const admin = (sql, values = []) => database.admin.query(sql, values);

const line = (componentId) => ({ componentId, quantity: 1, unit: 'piece' });
const packagingRow = (id, componentIds) => ({
  id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40,
  bom: { id: `BOM-${id}`, version: 1, lines: componentIds.map(line) },
});
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [
    { id: 'MAT-PAPER', name: 'Board', family: 'paper' }, { id: 'MAT-PLASTIC', name: 'Film', family: 'plastic' },
    { id: 'MAT-GLASS', name: 'Glass', family: 'glass' }, { id: 'MAT-ALU', name: 'Foil', family: 'aluminium' },
    { id: 'MAT-METAL', name: 'Unspecified metal', family: 'metal' },
  ],
  components: [
    { id: 'CMP-PAPER', name: 'Box', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 10 },
    { id: 'CMP-PLASTIC', name: 'Wrap', materialId: 'MAT-PLASTIC', supplierId: 'SUP-1', massG: 2.5 },
    { id: 'CMP-GLASS', name: 'Jar', materialId: 'MAT-GLASS', supplierId: 'SUP-1', massG: 8 },
    { id: 'CMP-ALU', name: 'Lid', materialId: 'MAT-ALU', supplierId: 'SUP-1', massG: 2 },
    { id: 'CMP-METAL', name: 'Can', materialId: 'MAT-METAL', supplierId: 'SUP-1', massG: 4 },
  ],
  packaging: [
    packagingRow('PKG-A', ['CMP-PAPER', 'CMP-PLASTIC']), // 12.5 g per unit: 10 g paper + 2.5 g plastic
    packagingRow('PKG-B', ['CMP-GLASS', 'CMP-ALU']), // 10 g per unit: 8 g glass + 2 g aluminium
    packagingRow('PKG-M', ['CMP-METAL']), // 4 g per unit, material "metal" cannot be placed in one of the seven
  ],
};

// By hand, year 2025, quantities recorded in the tests below:
//   PKG-A, DE: 10 000 pieces (H1) + 5 000 pieces (H2) = 15 000 pieces x 12.5 g = 187 500 g -> paper 150 kg, plastic 37.5 kg
//   PKG-B, DE: 100 kg, split by the shares 8 : 2 of the bill of materials          -> glass 80 kg, aluminium 20 kg
//   PKG-A, FR: 2 000 pieces x 12.5 g = 25 000 g                                    -> paper 20 kg, plastic 5 kg
//   DE total 150 + 37.5 + 80 + 20 = 287.5 kg = 0.2875 t;   FR total 25 kg
//   PKG-M, DE: 10 pieces x 4 g = 40 g, material unmapped -> listed as unresolved, 0.04 kg known, NOT added to any total
const EXPECTED = {
  DE: { paper_cardboard: '150.000000', plastic: '37.500000', glass: '80.000000', aluminium: '20.000000', total: '287.500000', totalT: '0.287500000' },
  FR: { paper_cardboard: '20.000000', plastic: '5.000000', total: '25.000000' },
};

before(async () => {
  database = await startTestDatabase('api-epr-routes');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: {
      ...DEFAULT_RATE_LIMIT_RULES,
      gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }],
      read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }],
      import: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }],
    },
  });
  const secret = `epr-test-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory, routeModules: [registerEprRoutes] });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'epr-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  tenantId = (await admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  actorId = identities.compliance_manager.id;

  const seedOperator = async (name, country) => {
    const id = randomUUID();
    await admin(
      `INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
       VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin',$4,$5)`, [tenantId, id, name, country, actorId]);
    return id;
  };
  operators.producer = await seedOperator('Fictional Producer GmbH', 'DE');
  operators.representativeFr = await seedOperator('Fictional Representative SARL', 'FR');
  operators.platform = await seedOperator('Fictional Platform BV', 'NL');

  // A second tenant, directly.
  other = { tenantId: randomUUID(), actorId: randomUUID(), token: `other-token-${randomUUID()}` };
  await admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [other.tenantId, `other-${randomUUID().slice(0, 8)}`, 'Other tenant (fictional)', 'Synthetic.']);
  await admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'other admin','tenant_admin',NULL,$3)`, [other.tenantId, other.actorId, tokenHash(other.token)]);
  await admin(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'OTHER-SUP','Other supplier')`, [other.tenantId]);
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'OTHER-PKG','Other packaging','sales','DE','OTHER-SUP')`, [other.tenantId]);
  other.operatorId = randomUUID();
  await admin(
    `INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     VALUES ($1,$2,'Other producer','Strasse 2','10115','Berlin','DE',$3)`, [other.tenantId, other.operatorId, other.actorId]);
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const quantity = (extra = {}) => ({ countryCode: 'DE', periodStart: '2025-01-01', periodEnd: '2025-06-30', quantity: 10000, quantityUnit: 'piece', source: 'erp_extract', ...extra });

// ---------------------------------------------------------------------------------------------------
// Annex II categories

test('category: record, correct, a second original and a second correction are refused, a number outside 1..22 is refused', async () => {
  const first = await call('/v2/packaging/PKG-A/epr-categories', { method: 'POST', body: { annexIICategory: 3 } });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.annexIICategory, 3);
  assert.equal(first.body.supersedesId, null);
  assert.equal(codeOf(await call('/v2/packaging/PKG-A/epr-categories', { method: 'POST', body: { annexIICategory: 4 } })), 'EPR_CATEGORY_ALREADY_RECORDED');
  const corrected = await call('/v2/packaging/PKG-A/epr-categories', { method: 'POST', body: { annexIICategory: 4, supersedesId: first.body.id } });
  assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
  const again = await call('/v2/packaging/PKG-A/epr-categories', { method: 'POST', body: { annexIICategory: 5, supersedesId: first.body.id } });
  assert.equal(again.status, 409);
  assert.equal(codeOf(again), 'EPR_CATEGORY_ALREADY_SUPERSEDED');
  for (const bad of [0, 23, 1.5, '3']) assert.equal(codeOf(await call('/v2/packaging/PKG-B/epr-categories', { method: 'POST', body: { annexIICategory: bad } })), 'EPR_CATEGORY_FIELD_INVALID', String(bad));
  assert.equal(codeOf(await call('/v2/packaging/PKG-B/epr-categories', { method: 'POST', body: {} })), 'EPR_CATEGORY_FIELD_REQUIRED');
  const current = await call('/v2/packaging/PKG-A/epr-categories?current=true');
  assert.deepEqual(current.body.items.map((item) => item.annexIICategory), [4]);
  const second = await call('/v2/packaging/PKG-B/epr-categories', { method: 'POST', body: { annexIICategory: 1 } });
  assert.equal(second.status, 201);
});

// ---------------------------------------------------------------------------------------------------
// Quantities

test('quantity: write, correct within the same period, and the refusals that keep a total honest', async () => {
  const q1 = await call('/v2/packaging/PKG-A/market-quantities', { method: 'POST', body: quantity() });
  assert.equal(q1.status, 201, JSON.stringify(q1.body));
  assert.equal(q1.body.quantity, 10000);
  // A wrong figure, then its correction over the same period: the replaced row is not an overlap with its replacement.
  const wrong = await call('/v2/packaging/PKG-A/market-quantities', { method: 'POST', body: quantity({ periodStart: '2025-07-01', periodEnd: '2025-12-31', quantity: 4000, source: 'estimate' }) });
  assert.equal(wrong.status, 201);
  const fixed = await call('/v2/packaging/PKG-A/market-quantities', { method: 'POST', body: quantity({ periodStart: '2025-07-01', periodEnd: '2025-12-31', quantity: 5000, supersedesId: wrong.body.id }) });
  assert.equal(fixed.status, 201, JSON.stringify(fixed.body));
  // The replaced row cannot be corrected twice.
  assert.equal(codeOf(await call('/v2/packaging/PKG-A/market-quantities', { method: 'POST', body: quantity({ periodStart: '2025-07-01', periodEnd: '2025-12-31', quantity: 1, supersedesId: wrong.body.id }) })), 'EPR_QUANTITY_ALREADY_SUPERSEDED');
  // An overlapping addition would count the same units twice.
  const overlap = await call('/v2/packaging/PKG-A/market-quantities', { method: 'POST', body: quantity({ periodStart: '2025-06-30', periodEnd: '2025-07-15', quantity: 1 }) });
  assert.equal(overlap.status, 409);
  assert.equal(codeOf(overlap), 'EPR_QUANTITY_PERIOD_OVERLAP');
  // Another country or another packaging does not overlap.
  assert.equal((await call('/v2/packaging/PKG-A/market-quantities', { method: 'POST', body: quantity({ countryCode: 'FR', periodStart: '2025-01-01', periodEnd: '2025-12-31', quantity: 2000 }) })).status, 201);
  assert.equal((await call('/v2/packaging/PKG-B/market-quantities', { method: 'POST', body: quantity({ periodStart: '2025-01-01', periodEnd: '2025-12-31', quantity: 100, quantityUnit: 'kg' }) })).status, 201);
  // A recorded zero is a statement.
  assert.equal((await call('/v2/packaging/PKG-B/market-quantities', { method: 'POST', body: quantity({ countryCode: 'NL', periodStart: '2025-01-01', periodEnd: '2025-12-31', quantity: 0, quantityUnit: 'kg' }) })).status, 201);
  // Refusals.
  const refuse = async (extra, code, status = 422) => {
    const response = await call('/v2/packaging/PKG-B/market-quantities', { method: 'POST', body: quantity({ countryCode: 'AT', ...extra }) });
    assert.equal(response.status, status, JSON.stringify(response.body));
    assert.equal(codeOf(response), code);
  };
  await refuse({ periodStart: '2025-06-01', periodEnd: '2025-05-01' }, 'EPR_QUANTITY_PERIOD_INVALID');
  await refuse({ periodStart: '2025-12-01', periodEnd: '2026-01-31' }, 'EPR_QUANTITY_PERIOD_CROSSES_YEAR');
  await refuse({ quantity: -1 }, 'EPR_QUANTITY_FIELD_INVALID');
  await refuse({ quantity: 1.2345 }, 'EPR_QUANTITY_FIELD_INVALID');
  await refuse({ quantityUnit: 'tonne' }, 'EPR_QUANTITY_FIELD_INVALID');
  await refuse({ source: 'guess' }, 'EPR_QUANTITY_FIELD_INVALID');
  await refuse({ countryCode: 'de' }, 'EPR_QUANTITY_FIELD_INVALID');
  await refuse({ periodStart: '2099-01-01', periodEnd: '2099-12-31' }, 'EPR_QUANTITY_DATE_IN_FUTURE');
  await refuse({ tenantId: randomUUID() }, 'EPR_QUANTITY_FIELD_UNKNOWN');
  await refuse({ evidenceId: randomUUID() }, 'EPR_QUANTITY_REFERENCE_NOT_FOUND');
  assert.equal((await call('/v2/packaging/NO-SUCH/market-quantities', { method: 'POST', body: quantity() })).status, 404);
  // A correction names a row of the same packaging and country.
  assert.equal(codeOf(await call('/v2/packaging/PKG-B/market-quantities', { method: 'POST', body: quantity({ supersedesId: q1.body.id }) })), 'EPR_QUANTITY_SUPERSEDES_MISMATCH');
  // PUT and DELETE are refused; nothing is rewritten.
  for (const method of ['PUT', 'DELETE']) {
    const response = await call('/v2/packaging/PKG-A/market-quantities', { method, body: {} });
    // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
    assert.equal(response.status, 404);
    assert.equal(codeOf(response), 'RESOURCE_NOT_FOUND');
  }
  const list = await call('/v2/packaging/PKG-A/market-quantities?current=true&countryCode=DE');
  assert.deepEqual(list.body.items.map((item) => item.quantity).sort((a, b) => a - b), [5000, 10000]);
});

test('quantity: the database refuses an overlap that gets past the service, and a runtime principal cannot rewrite a row', async () => {
  await assert.rejects(
    admin(`INSERT INTO packaging_market_quantities (tenant_id,id,packaging_id,country_code,period_start,period_end,quantity,quantity_unit,source,recorded_by)
           VALUES ($1,gen_random_uuid(),'PKG-A','DE','2025-03-01','2025-03-31',1,'piece','erp_extract',$2)`, [tenantId, actorId]),
    (error) => error.code === '23P01',
  );
  // The same statement with a free period is accepted: the refusal above is the overlap and nothing else.
  const accepted = await admin(
    `INSERT INTO packaging_market_quantities (tenant_id,id,packaging_id,country_code,period_start,period_end,quantity,quantity_unit,source,recorded_by)
     VALUES ($1,gen_random_uuid(),'PKG-A','AT','2025-03-01','2025-03-31',1,'piece','erp_extract',$2) RETURNING id`, [tenantId, actorId]);
  assert.equal(accepted.rowCount, 1);
  await assert.rejects(
    withTenantTransaction(pool, { tenantId, actorId }, (client) => client.query('UPDATE packaging_market_quantities SET quantity = 1 WHERE tenant_id = $1', [tenantId])),
    (error) => error.code === '42501',
  );
  await assert.rejects(
    withTenantTransaction(pool, { tenantId, actorId }, (client) => client.query('DELETE FROM packaging_market_quantities WHERE tenant_id = $1', [tenantId])),
    (error) => error.code === '42501',
  );
  // A period across two years is refused by the table as well.
  await assert.rejects(
    admin(`INSERT INTO packaging_market_quantities (tenant_id,id,packaging_id,country_code,period_start,period_end,quantity,quantity_unit,source,recorded_by)
           VALUES ($1,gen_random_uuid(),'PKG-A','BE','2025-12-01','2026-01-31',1,'piece','erp_extract',$2)`, [tenantId, actorId]),
    (error) => error.code === '23514',
  );
  await admin(`DELETE FROM packaging_market_quantities WHERE tenant_id = $1 AND country_code = 'AT'`, [tenantId]);
});

// ---------------------------------------------------------------------------------------------------
// The annual statement

const cell = (statement, country, material) => statement.rows.filter((row) => row.countryCode === country && row.materialGroup === material);

test('annual statement equals the figure worked out by hand, in kg and in t', async () => {
  const response = await call('/v2/epr/annual-statement?year=2025');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const statement = response.body;
  assert.equal(statement.format, 'openppwr-epr-working-format-1');
  assert.match(statement.notice.en, /Article 44\(14\)/u);
  for (const [country, expected] of Object.entries(EXPECTED)) {
    for (const [material, mass] of Object.entries(expected)) {
      if (material === 'total' || material === 'totalT') continue;
      const rows = cell(statement, country, material);
      assert.equal(rows.length, 1, `${country} ${material}`);
      assert.equal(rows[0].massKg, mass, `${country} ${material}`);
    }
    assert.equal(statement.totalsByCountry.find((item) => item.countryCode === country).massKg, expected.total);
  }
  assert.equal(statement.totalsByCountry.find((item) => item.countryCode === 'DE').massT, EXPECTED.DE.totalT);
  // The category of PKG-A is the corrected one (4); PKG-B is category 1.
  assert.equal(cell(statement, 'DE', 'paper_cardboard')[0].annexIICategory, 4);
  assert.equal(cell(statement, 'DE', 'glass')[0].annexIICategory, 1);
  assert.equal(statement.unresolved.length, 0);
  assert.equal(statement.complete, true);
  // NL holds a recorded zero: it adds nothing and is not unresolved.
  assert.equal(statement.totalsByCountry.some((item) => item.countryCode === 'NL' && item.massKg !== '0.000000'), false);
  const de = statement.indicators.find((item) => item.countryCode === 'DE');
  assert.equal(de.art44_8_lessThanTenTonnes, true);
  assert.equal(de.art29_13_atMostOneThousandKg, true);
  // A country filter narrows without changing the figure.
  const fr = await call('/v2/epr/annual-statement?year=2025&countryCode=FR');
  assert.deepEqual(fr.body.totalsByCountry.map((item) => [item.countryCode, item.massKg]), [['FR', '25.000000']]);
});

test('annual statement: a quantity whose mass cannot be resolved is listed with a reason and never counted as zero', async () => {
  const added = await call('/v2/packaging/PKG-M/market-quantities', { method: 'POST', body: quantity({ periodStart: '2025-01-01', periodEnd: '2025-12-31', quantity: 10 }) });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const statement = (await call('/v2/epr/annual-statement?year=2025')).body;
  assert.equal(statement.totalsByCountry.find((item) => item.countryCode === 'DE').massKg, EXPECTED.DE.total, 'the resolved total is unchanged');
  assert.equal(statement.unresolved.length, 1);
  assert.equal(statement.unresolved[0].packagingId, 'PKG-M');
  assert.equal(statement.unresolved[0].reason, 'material_family_unmapped');
  assert.equal(statement.unresolved[0].knownMassKg, '0.040000');
  assert.equal(statement.complete, false);
  // With something unresolved, "below ten tonnes" is not determinable from a lower bound that is itself below the limit.
  assert.equal(statement.indicators.find((item) => item.countryCode === 'DE').art44_8_lessThanTenTonnes, null);
  // A quantity of a packaging with no approved bill of materials is unresolved too.
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'PKG-NOBOM','No BOM','sales','DE','SUP-1')`, [tenantId]);
  assert.equal((await call('/v2/packaging/PKG-NOBOM/market-quantities', { method: 'POST', body: quantity({ periodStart: '2025-01-01', periodEnd: '2025-12-31', quantity: 3 }) })).status, 201);
  const second = (await call('/v2/epr/annual-statement?year=2025')).body;
  assert.ok(second.unresolved.some((item) => item.packagingId === 'PKG-NOBOM' && item.reason === 'bom_not_approved'));
  // Take the two unresolved rows out of the later tests by correcting them to zero.
  const rows = (await call('/v2/packaging/PKG-M/market-quantities?current=true')).body.items;
  await call('/v2/packaging/PKG-M/market-quantities', { method: 'POST', body: quantity({ periodStart: '2025-01-01', periodEnd: '2025-12-31', quantity: 0, supersedesId: rows[0].id }) });
  const nobom = (await call('/v2/packaging/PKG-NOBOM/market-quantities?current=true')).body.items;
  await call('/v2/packaging/PKG-NOBOM/market-quantities', { method: 'POST', body: quantity({ periodStart: '2025-01-01', periodEnd: '2025-12-31', quantity: 0, supersedesId: nobom[0].id }) });
  assert.equal((await call('/v2/epr/annual-statement?year=2025')).body.unresolved.length, 0);
});

test('annual statement: CSV export is RFC 4180 with a working-format name and carries the same figures', async () => {
  const response = await raw('/v2/epr/annual-statement.csv?year=2025');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/csv/u);
  assert.match(response.headers.get('content-disposition'), /working-format-2025\.csv/u);
  assert.match(response.headers.get('x-openppwr-notice'), /Article 44\(14\)/u);
  const text = await response.text();
  const lines = text.split('\r\n');
  assert.equal(lines[0], 'format,year,country_code,record_type,material_group,annex_ii_category,mass_kg,mass_t,packaging_id,reason');
  assert.ok(lines.includes('openppwr-epr-working-format-1,2025,DE,country_total_resolved,,,287.500000,0.287500000,,'), text);
  assert.ok(lines.includes('openppwr-epr-working-format-1,2025,DE,mass,paper_cardboard,4,150.000000,0.150000000,,'), text);
  // Bad selections are refused with a code, not served as if the parameter were absent.
  assert.equal(codeOf(await call('/v2/epr/annual-statement')), 'EPR_YEAR_INVALID');
  assert.equal(codeOf(await call('/v2/epr/annual-statement?year=1999')), 'EPR_YEAR_INVALID');
  assert.equal(codeOf(await call('/v2/epr/annual-statement?year[]=2025')), 'EPR_FORMAT_INVALID');
  // 2.0.0: format is no query parameter (the csv is its own path) and a strict query refuses it before the handler.
  assert.equal(codeOf(await call('/v2/epr/annual-statement?year=2025&format=xml')), 'QUERY_PARAMETER_UNKNOWN');
  assert.equal(codeOf(await call('/v2/epr/annual-statement?year=2025&producerOperatorId=nope')), 'EPR_FORMAT_INVALID');
  assert.equal((await call(`/v2/epr/annual-statement?year=2025&producerOperatorId=${randomUUID()}`)).status, 404);
});

// ---------------------------------------------------------------------------------------------------
// CSV import

const header = 'packaging_id,country_code,period_start,period_end,quantity,quantity_unit,source,source_reference,evidence_id,supersedes_id';
const importCsv = (lines, { token } = {}) => raw('/v2/market-quantities/import', { method: 'POST', as: 'packaging_editor', token, body: [header, ...lines].join('\r\n'), headers: { 'content-type': 'text/csv' } });
const countRows = async () => Number((await admin('SELECT count(*) AS n FROM packaging_market_quantities WHERE tenant_id = $1', [tenantId])).rows[0].n);
const importEvents = async () => Number((await admin(`SELECT count(*) AS n FROM audit_events WHERE tenant_id = $1 AND action = 'packaging.epr_quantity_import_completed'`, [tenantId])).rows[0].n);

test('import: a good file is recorded whole, with one audit event for the import and one per row', async () => {
  const before = await countRows();
  const events = await importEvents();
  const response = await importCsv([
    'PKG-A,ES,2025-01-01,2025-06-30,100,piece,sales_records,"invoice 1, batch ""A""",,',
    'PKG-A,ES,2025-07-01,2025-12-31,200.5,piece,sales_records,,,',
    'PKG-B,ES,2025-01-01,2025-12-31,50,kg,pro_invoice,=1+1,,',
  ]);
  const body = await response.json();
  assert.equal(response.status, 201, JSON.stringify(body));
  assert.equal(body.imported, 3);
  assert.deepEqual(body.records.map((record) => record.row), [2, 3, 4]);
  assert.equal(await countRows(), before + 3);
  assert.equal(await importEvents(), events + 1);
  const stored = (await call('/v2/packaging/PKG-A/market-quantities?current=true&countryCode=ES')).body.items;
  assert.deepEqual(stored.map((item) => item.quantity).sort((a, b) => a - b), [100, 200.5]);
  assert.ok(stored.some((item) => item.sourceReference === 'invoice 1, batch "A"'));
});

test('import: one bad row rejects the whole file and every error is reported with its row', async () => {
  const before = await countRows();
  const response = await importCsv([
    'PKG-A,IT,2025-01-01,2025-06-30,100,piece,sales_records,,,', // valid
    'PKG-A,IT,2025-07-01,2025-12-31,-5,piece,sales_records,,,', // line 3: negative
    'PKG-A,IT,2025-07-01,2025-12-31,abc,piece,sales_records,,,', // line 4: not a number
    'PKG-A,IT,2025-12-01,2026-01-31,5,piece,sales_records,,,', // line 5: crosses the year
    'PKG-A,IT,2025-07-01,2025-12-31,5,tonne,sales_records,,,', // line 6: unit
    ',IT,2025-07-01,2025-12-31,5,piece,sales_records,,,', // line 7: no packaging
    'PKG-A,IT,2025-07-01', // line 8: width
  ]);
  const body = await response.json();
  assert.equal(response.status, 422, JSON.stringify(body));
  assert.equal(body.error.code, 'EPR_IMPORT_REJECTED');
  assert.equal(body.error.rowsChecked, 7);
  assert.deepEqual(body.error.rowErrors.map((error) => [error.row, error.code]), [
    [3, 'EPR_QUANTITY_FIELD_INVALID'], [4, 'EPR_QUANTITY_FIELD_INVALID'], [5, 'EPR_QUANTITY_PERIOD_CROSSES_YEAR'],
    [6, 'EPR_QUANTITY_FIELD_INVALID'], [7, 'EPR_QUANTITY_FIELD_REQUIRED'], [8, 'EPR_IMPORT_ROW_WIDTH_INVALID'],
  ]);
  assert.equal(body.error.rowErrors[0].field, 'quantity');
  assert.equal(await countRows(), before, 'the valid first row was not recorded');
  // The message is localised for the caller who asked for it.
  const german = await raw('/v2/market-quantities/import', { method: 'POST', as: 'packaging_editor', body: `${header}\r\nPKG-A,IT,2025-07-01,2025-12-31,-5,piece,sales_records,,,`, headers: { 'content-type': 'text/csv', 'accept-language': 'de' } });
  assert.match((await german.json()).error.message, /abgelehnt/u);
});

test('import: a row that only fails against the database (overlap, unknown packaging) rolls back the rows before it', async () => {
  const before = await countRows();
  const events = await importEvents();
  const response = await importCsv([
    'PKG-A,IT,2025-01-01,2025-06-30,100,piece,sales_records,,,', // valid, recorded in the transaction
    'PKG-A,IT,2025-06-01,2025-08-31,5,piece,sales_records,,,', // line 3: overlaps the row above
    'NO-SUCH,IT,2025-01-01,2025-06-30,5,piece,sales_records,,,', // line 4: unknown packaging
    'PKG-B,IT,2025-01-01,2025-06-30,5,piece,sales_records,,,', // valid
  ]);
  const body = await response.json();
  assert.equal(response.status, 422, JSON.stringify(body));
  assert.deepEqual(body.error.rowErrors.map((error) => [error.row, error.code]), [[3, 'EPR_QUANTITY_PERIOD_OVERLAP'], [4, 'RESOURCE_NOT_FOUND']]);
  assert.equal(await countRows(), before);
  assert.equal(await importEvents(), events);
  const none = await call('/v2/packaging/PKG-A/market-quantities?countryCode=IT');
  assert.equal(none.body.items.length, 0);
  // A correction inside the file is allowed to name a row of the database.
  const standing = (await call('/v2/packaging/PKG-A/market-quantities?current=true&countryCode=ES')).body.items.find((item) => item.quantity === 100);
  const corrected = await importCsv([`PKG-A,ES,2025-01-01,2025-06-30,150,piece,sales_records,,,${standing.id}`]);
  assert.equal(corrected.status, 201, JSON.stringify(await corrected.json()));
  assert.equal((await call('/v2/packaging/PKG-A/market-quantities?current=true&countryCode=ES')).body.items.some((item) => item.quantity === 150), true);
});

test('import: the file itself is checked before any row', async () => {
  const send = (text, type = 'text/csv') => raw('/v2/market-quantities/import', { method: 'POST', as: 'packaging_editor', body: text, headers: { 'content-type': type } });
  const code = async (response) => (await response.json()).error.code;
  assert.equal(await code(await send(`${header}\r\n`)), 'EPR_IMPORT_INVALID'); // header only
  assert.equal(await code(await send('packaging_id,country_code\r\nPKG-A,DE')), 'EPR_IMPORT_INVALID'); // missing columns
  assert.equal(await code(await send(`${header},extra\r\nPKG-A,DE,2025-01-01,2025-02-01,1,piece,erp_extract,,,,x`)), 'EPR_IMPORT_INVALID'); // unknown column
  assert.equal(await code(await send('packaging_id,packaging_id\r\na,b')), 'EPR_IMPORT_INVALID'); // duplicate column
  assert.equal(await code(await send(`${header}\r\n"PKG-A,DE`)), 'EPR_IMPORT_INVALID'); // unterminated quote
  assert.equal(await code(await send(JSON.stringify({ a: 1 }), 'application/json')), 'EPR_IMPORT_INVALID'); // wrong type: not read as csv
  assert.equal((await send('')).status, 400);
});

// ---------------------------------------------------------------------------------------------------
// Operator-scoped registers

test('producer status: record, one original, correction, the PRO fields only with a PRO, a number needs its date', async () => {
  const path = `/v2/economic-operators/${operators.producer}/epr-status`;
  const first = await call(path, { method: 'POST', as: 'compliance_manager', body: { countryCode: 'FR', basis: 'art_3_1_15_d', fulfilmentMode: 'individual' } });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(codeOf(await call(path, { method: 'POST', body: { countryCode: 'FR', basis: 'art_3_1_15_c' } })), 'EPR_STATUS_ALREADY_RECORDED');
  const corrected = await call(path, { method: 'POST', body: { countryCode: 'FR', basis: 'art_3_1_15_d', fulfilmentMode: 'producer_responsibility_organisation', proName: 'Fictional PRO', proAgreementValidFrom: '2025-01-01', proAgreementValidTo: '2026-12-31', supersedesId: first.body.id } });
  assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
  assert.equal(corrected.body.proName, 'Fictional PRO');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { countryCode: 'ES', basis: 'art_3_1_15_a', fulfilmentMode: 'individual', proName: 'Not a PRO' } })), 'EPR_STATUS_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { countryCode: 'ES', basis: 'art_3_1_15_a', registeredOn: '2025-02-01' } })), 'EPR_STATUS_FIELD_REQUIRED');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { countryCode: 'ES', basis: 'art_3_1_15_f' } })), 'EPR_STATUS_FIELD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { countryCode: 'ES', basis: 'art_3_1_15_a', fulfilmentMode: 'producer_responsibility_organisation', proAgreementValidFrom: '2026-02-01', proAgreementValidTo: '2026-01-01' } })), 'EPR_STATUS_PERIOD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { countryCode: 'ES', basis: 'art_3_1_15_a', supersedesId: first.body.id } })), 'EPR_STATUS_SUPERSEDES_MISMATCH');
  // The registration number is free text: no format is imposed while the act of Article 44(14) is not adopted.
  const registered = await call(path, { method: 'POST', body: { countryCode: 'DE', basis: 'art_3_1_15_a', registrationNumber: 'WEEE-like 12/34', registeredOn: '2025-02-01', fulfilmentMode: 'individual' } });
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  assert.equal((await call(`/v2/economic-operators/${randomUUID()}/epr-status`, { method: 'POST', body: { countryCode: 'DE', basis: 'art_3_1_15_a' } })).status, 404);
  // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
  assert.equal((await call(path, { method: 'PUT', body: {} })).status, 404);
  // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
  assert.equal((await call(path, { method: 'DELETE' })).status, 404);
});

test('representative mandate: written reference required, not the producer itself, established in the State of the mandate', async () => {
  const path = `/v2/economic-operators/${operators.producer}/epr-mandates`;
  const body = (extra = {}) => ({ representativeOperatorId: operators.representativeFr, countryCode: 'FR', writtenMandateReference: 'Mandate 2025/17', validFrom: '2025-01-01', ...extra });
  const first = await call(path, { method: 'POST', body: body() });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(codeOf(await call(path, { method: 'POST', body: body() })), 'EPR_MANDATE_ALREADY_RECORDED');
  const corrected = await call(path, { method: 'POST', body: body({ validTo: '2027-12-31', supersedesId: first.body.id }) });
  assert.equal(corrected.status, 201);
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ writtenMandateReference: undefined, validFrom: '2026-01-01' }) })), 'EPR_MANDATE_FIELD_REQUIRED');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ representativeOperatorId: operators.producer, validFrom: '2026-02-01' }) })), 'EPR_MANDATE_REPRESENTATIVE_IS_PRODUCER');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ countryCode: 'ES', validFrom: '2026-03-01' }) })), 'EPR_MANDATE_REPRESENTATIVE_COUNTRY_MISMATCH');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ validFrom: '2026-04-01', validTo: '2026-03-01' }) })), 'EPR_MANDATE_PERIOD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ representativeOperatorId: randomUUID(), validFrom: '2026-05-01' }) })), 'EPR_MANDATE_REFERENCE_NOT_FOUND');
  // The represented operator of another tenant is not found, whatever it is called.
  assert.equal((await call(`/v2/economic-operators/${other.operatorId}/epr-mandates`, { method: 'POST', body: body({ validFrom: '2026-06-01' }) })).status, 404);
});

test('data transfers: something stated, a self-certification whole, a contract only with a fulfilment provider', async () => {
  const path = `/v2/economic-operators/${operators.producer}/epr-data-transfers`;
  const body = (extra = {}) => ({ recipientKind: 'online_platform', recipientName: 'Fictional marketplace', countryCode: 'FR', transferredOn: '2025-03-01', registrationReference: 'FR-EPR-0001', ...extra });
  const first = await call(path, { method: 'POST', body: body() });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const corrected = await call(path, { method: 'POST', body: body({ registrationReference: 'FR-EPR-0002', supersedesId: first.body.id }) });
  assert.equal(corrected.status, 201);
  const withSelfCertification = await call(path, { method: 'POST', body: body({ recipientKind: 'fulfilment_service_provider', recipientName: 'Fictional 3PL', recipientOperatorId: operators.platform, contractReference: 'Contract 7', registrationReference: undefined, selfCertifiedOn: '2025-03-01', selfCertifiedBy: 'A. Signatory' }) });
  assert.equal(withSelfCertification.status, 201, JSON.stringify(withSelfCertification.body));
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ registrationReference: undefined }) })), 'EPR_TRANSFER_NOTHING_STATED');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ selfCertifiedOn: '2025-03-01' }) })), 'EPR_TRANSFER_FIELD_REQUIRED');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ contractReference: 'Contract 8' }) })), 'EPR_TRANSFER_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ recipientOperatorId: operators.producer }) })), 'EPR_TRANSFER_RECIPIENT_IS_PRODUCER');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ recipientKind: 'carrier' }) })), 'EPR_TRANSFER_FIELD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ transferredOn: '2099-01-01' }) })), 'EPR_TRANSFER_DATE_IN_FUTURE');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ recipientKind: 'fulfilment_service_provider', supersedesId: first.body.id }) })), 'EPR_TRANSFER_SUPERSEDES_MISMATCH');
});

test('end-user information: a means for what is provided, none for what is not, an address that is a web address', async () => {
  const path = `/v2/economic-operators/${operators.producer}/epr-end-user-information`;
  const body = (extra = {}) => ({ countryCode: 'FR', item: 'art_55_1_a_prevention_role', state: 'provided', providedBy: 'producer', channel: 'electronic_communication', informationUrl: 'https://example.invalid/prevention', informationUpdatedOn: '2025-05-01', ...extra });
  const first = await call(path, { method: 'POST', body: body() });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(codeOf(await call(path, { method: 'POST', body: body() })), 'EPR_END_USER_INFO_ALREADY_RECORDED');
  // The same item by another means is a second original; the same means is corrected.
  assert.equal((await call(path, { method: 'POST', body: body({ channel: 'signposting', informationUrl: undefined }) })).status, 201);
  const corrected = await call(path, { method: 'POST', body: body({ informationUpdatedOn: '2025-06-01', supersedesId: first.body.id }) });
  assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
  assert.equal((await call(path, { method: 'POST', body: { countryCode: 'FR', item: 'art_55_1_e_discarding_impact', state: 'not_provided' } })).status, 201);
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ item: 'art_55_1_b_reuse_arrangements', channel: undefined }) })), 'EPR_END_USER_INFO_FIELD_REQUIRED');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { countryCode: 'FR', item: 'art_55_1_c_separate_collection', state: 'not_provided', channel: 'signposting' } })), 'EPR_END_USER_INFO_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ item: 'art_55_1_c_separate_collection', informationUrl: 'javascript:alert(1)' }) })), 'EPR_END_USER_INFO_FIELD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ item: 'art_55_1_c_separate_collection', informationUrl: 'ftp://example.invalid/x' }) })), 'EPR_END_USER_INFO_FIELD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ item: 'art_55_2_a_website' }) })), 'EPR_END_USER_INFO_FIELD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'POST', body: body({ item: 'art_55_1_c_separate_collection', providedBy: 'consumer' }) })), 'EPR_END_USER_INFO_FIELD_INVALID');
});

// ---------------------------------------------------------------------------------------------------
// Inputs of the draft rules

test('rule inputs: absent records are null (unknown) with a reason, a recorded fact moves the value', async () => {
  await admin(
    `INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, market_role, first_made_available_on, origin, recorded_by)
     VALUES ($1, gen_random_uuid(), 'PKG-B', 'ES', 'first_market', '2025-03-01', 'recorded', $2)`, [tenantId, actorId]);
  const none = await call('/v2/packaging/PKG-B/epr-rule-inputs');
  assert.equal(none.status, 200, JSON.stringify(none.body));
  assert.equal(none.body.inputs['derived.eprFirstMarketCount'], 1);
  assert.equal(none.body.inputs['derived.eprFirstMarketRegistrationMissingCount'], null, 'a missing registration number is unknown, never a positive count');
  assert.ok(none.body.reasons.length > 0);
  const market = (await admin(`SELECT id FROM packaging_markets WHERE tenant_id = $1 AND packaging_id = 'PKG-B' AND country_code = 'ES'`, [tenantId])).rows[0].id;
  await admin(
    `INSERT INTO packaging_epr_references (tenant_id, id, packaging_id, market_id, country_code, producer_operator_id, identified_by_data_carrier, recorded_by)
     VALUES ($1, gen_random_uuid(), 'PKG-B', $2, 'ES', $3, true, $4)`, [tenantId, market, operators.producer, actorId]);
  const statusPath = `/v2/economic-operators/${operators.producer}/epr-status`;
  const linked = await call('/v2/packaging/PKG-B/epr-rule-inputs');
  assert.equal(linked.body.inputs['derived.eprFirstMarketRegistrationMissingCount'], null);
  assert.equal(linked.body.inputs['derived.eprRepresentativeRequiredCountryCount'], null, 'no status recorded: not "no mandate needed"');
  assert.equal((await call(statusPath, { method: 'POST', body: { countryCode: 'ES', basis: 'art_3_1_15_d', registrationNumber: 'ES-123', fulfilmentMode: 'individual' } })).status, 201);
  const registered = await call('/v2/packaging/PKG-B/epr-rule-inputs');
  assert.equal(registered.body.inputs['derived.eprFirstMarketRegistrationMissingCount'], 0);
  assert.equal(registered.body.inputs['derived.eprRepresentativeRequiredCountryCount'], 1);
  assert.equal(registered.body.inputs['derived.eprRepresentativeMandateMissingCount'], null);
  assert.equal(registered.body.inputs['derived.eprEndUserInformationNotProvidedCount'], null);
  assert.equal((await call('/v2/packaging/NO-SUCH/epr-rule-inputs')).status, 404);
});

// ---------------------------------------------------------------------------------------------------
// Permissions and tenants

test('permissions: reads for every reading role, quantity writes for the packaging roles, operator writes for the GRC roles', async () => {
  const quantityPath = '/v2/packaging/PKG-A/market-quantities';
  const attempt = quantity({ countryCode: 'PT', periodStart: '2025-01-01', periodEnd: '2025-12-31', quantity: 1 });
  for (const role of ['read_only_auditor', 'evidence_contributor', 'supplier_user']) {
    assert.equal((await call(quantityPath, { method: 'POST', as: role, body: attempt })).status, 404, role);
    assert.equal((await importCsv([], { token: identities[role].token })).status, 404, role);
  }
  const operatorPath = `/v2/economic-operators/${operators.producer}/epr-status`;
  for (const role of ['read_only_auditor', 'packaging_editor', 'evidence_contributor']) {
    assert.equal((await call(operatorPath, { method: 'POST', as: role, body: { countryCode: 'PT', basis: 'art_3_1_15_a' } })).status, 404, role);
  }
  assert.equal((await call(quantityPath, { method: 'POST', as: 'packaging_editor', body: attempt })).status, 201);
  assert.equal((await call(operatorPath, { method: 'POST', as: 'tenant_admin', body: { countryCode: 'PT', basis: 'art_3_1_15_a' } })).status, 201);
  for (const path of [quantityPath, operatorPath, '/v2/epr/annual-statement?year=2025', '/v2/packaging/PKG-A/epr-rule-inputs']) {
    assert.equal((await call(path, { as: 'read_only_auditor' })).status, 200, path);
    assert.equal((await call(path, { as: 'supplier_user' })).status, 404, path);
  }
  const anonymous = await fetch(`${baseUrl}/v2/epr/annual-statement?year=2025`);
  assert.equal(anonymous.status, 401);
  // The product answers a refused permission with 404, as everywhere (permissions.mjs `requirePermission`): it does not
  // say whether the resource exists. A refused write left nothing behind: exactly the one accepted row exists.
  assert.equal((await call(`${quantityPath}?countryCode=PT`)).body.items.length, 1);
});

test('tenants: a second tenant sees none of it, by the API and by row-level security alone', async () => {
  const token = other.token;
  assert.equal((await call('/v2/packaging/PKG-A/market-quantities', { token })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-A/market-quantities', { token, method: 'POST', body: quantity() })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-A/epr-categories', { token })).status, 404);
  assert.equal((await call(`/v2/economic-operators/${operators.producer}/epr-status`, { token })).status, 404);
  assert.equal((await call(`/v2/economic-operators/${operators.producer}/epr-end-user-information`, { token, method: 'POST', body: { countryCode: 'DE', item: 'art_55_1_a_prevention_role', state: 'not_provided' } })).status, 404);
  // Its own statement is empty, and an operator of the first tenant is not a producer it can filter by.
  const own = await call('/v2/epr/annual-statement?year=2025', { token });
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.rows, []);
  assert.deepEqual(own.body.totalsByCountry, []);
  assert.equal((await call(`/v2/epr/annual-statement?year=2025&producerOperatorId=${operators.producer}`, { token })).status, 404);
  // Its own packaging works, and a correction cannot name a row of the first tenant.
  const mine = await call('/v2/packaging/OTHER-PKG/market-quantities', { token, method: 'POST', body: quantity() });
  assert.equal(mine.status, 201, JSON.stringify(mine.body));
  const stolen = (await call('/v2/packaging/PKG-A/market-quantities?current=true&countryCode=FR')).body.items[0];
  assert.equal(codeOf(await call('/v2/packaging/OTHER-PKG/market-quantities', { token, method: 'POST', body: quantity({ supersedesId: stolen.id, periodStart: '2025-07-01', periodEnd: '2025-12-31' }) })), 'EPR_QUANTITY_SUPERSEDES_MISMATCH');
  // Row-level security, with no application code in between: each tenant's transaction reads only its own rows.
  const tables = ['packaging_market_quantities', 'packaging_epr_categories', 'producer_epr_status', 'epr_representative_mandates', 'epr_data_transfers', 'epr_end_user_information'];
  for (const table of tables) {
    const seen = await withTenantTransaction(pool, { tenantId: other.tenantId, actorId: other.actorId }, async (client) => (await client.query(`SELECT DISTINCT tenant_id FROM ${table}`)).rows.map((row) => row.tenant_id));
    assert.ok(seen.every((id) => id === other.tenantId), table);
    const mineSeen = await withTenantTransaction(pool, { tenantId, actorId }, async (client) => Number((await client.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n));
    const total = Number((await admin(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`, [tenantId])).rows[0].n);
    assert.equal(mineSeen, total, table);
    assert.ok(total > 0, `${table} holds rows of the first tenant, so the comparison above is not about empty tables`);
  }
  // A write for the other tenant's rows is refused by the policy even when the SQL names the tenant.
  await assert.rejects(
    withTenantTransaction(pool, { tenantId: other.tenantId, actorId: other.actorId }, (client) => client.query(
      `INSERT INTO packaging_epr_categories (tenant_id,id,packaging_id,annex_ii_category,recorded_by) VALUES ($1,gen_random_uuid(),'PKG-A',1,$2)`, [tenantId, other.actorId])),
    (error) => error.code === '42501',
  );
  // The statement of the first tenant is untouched by what the second recorded.
  const first = await call('/v2/epr/annual-statement?year=2025&countryCode=DE');
  assert.equal(first.body.totalsByCountry[0].massKg, EXPECTED.DE.total);
});

test('audit: every write left an event under a registered action', async () => {
  const rows = (await admin(`SELECT action, count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND (action LIKE 'packaging.epr\\_%' OR action LIKE 'economic_operator.epr\\_%') GROUP BY action ORDER BY action`, [tenantId])).rows;
  const actions = Object.fromEntries(rows.map((row) => [row.action, row.n]));
  for (const action of [
    'packaging.epr_category_recorded', 'packaging.epr_category_corrected', 'packaging.epr_quantity_recorded', 'packaging.epr_quantity_corrected',
    'packaging.epr_quantity_import_completed', 'economic_operator.epr_status_recorded', 'economic_operator.epr_status_corrected',
    'economic_operator.epr_mandate_recorded', 'economic_operator.epr_mandate_corrected', 'economic_operator.epr_data_transfer_recorded',
    'economic_operator.epr_data_transfer_corrected', 'economic_operator.epr_end_user_information_recorded', 'economic_operator.epr_end_user_information_corrected',
  ]) assert.ok(actions[action] >= 1, `${action} was never written: ${JSON.stringify(actions)}`);
  const registered = (await admin(`SELECT action_pattern FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND (action_pattern LIKE 'packaging.epr\\_%' OR action_pattern LIKE 'economic_operator.epr\\_%')`)).rows.map((row) => row.action_pattern);
  assert.ok(Object.keys(actions).every((action) => registered.includes(action)));
});

test('review R1 W15: a year without a recorded quantity is not a complete statement', async () => {
  const response = await call('/v2/epr/annual-statement?year=2031');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.complete, false);
  assert.equal(response.body.noQuantityRecorded, true);
  assert.equal((await call('/v2/epr/annual-statement?year=2025')).body.noQuantityRecorded, false, 'control: a year with quantities');
});
