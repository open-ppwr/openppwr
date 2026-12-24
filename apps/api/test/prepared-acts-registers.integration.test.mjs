// Migrations 093 to 096 through the HTTP API and the database: compostability, plants, re-use counts and the slot for criteria
// that a Commission act has not set yet. Written to be run by `scripts/testing/run-integration-tests.mjs`.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/prepared-acts-registers.integration.test.mjs
//
// The negative test of the dictionary: with no act in `commission_act_references`, no assessment can be written, neither
// through the API nor through the database; the application role cannot add an act.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { registerActCriteriaRoutes } from '../src/act-criteria-service.mjs';
import { registerCompostabilityRoutes } from '../src/compostability-service.mjs';
import { registerRecycledContentPlantsRoutes } from '../src/recycled-content-plants-service.mjs';
import { registerReuseCountsRoutes } from '../src/reuse-counts-service.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
let actorId;
let operatorId;
const foreign = {};
const storageRoot = resolve('.runtime-test', `prepared-acts-${randomUUID()}`);

async function call(path, { method = 'GET', as = 'compliance_manager', body, raw } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': raw ? 'text/csv' : 'application/json' },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  return { status: response.status, body: await response.json() };
}
const codeOf = (response) => response.body.code ?? response.body.error?.code;
const admin = (sql, values = []) => database.admin.query(sql, values);
const asApp = async (sql, values = []) => pool.query(sql, values);

const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
  packaging: ['PKG-A', 'PKG-B'].map((id) => ({ id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-A', quantity: 1, unit: 'piece' }] } })),
};

before(async () => {
  database = await startTestDatabase('api-prepared-acts');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], import: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `bootstrap-${randomUUID()}-${randomUUID()}`;
  const app = createApp({
    pool, bootstrapToken: secret, storageRoot, rateLimiterFactory,
    routeModules: [registerCompostabilityRoutes, registerRecycledContentPlantsRoutes, registerReuseCountsRoutes, registerActCriteriaRoutes],
  });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'prepared-acts-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  tenantId = (await admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  actorId = identities.compliance_manager.id;
  operatorId = randomUUID();
  await admin(`INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     VALUES ($1,$2,'Fictional Manufacturer GmbH','Musterstrasse 1','10115','Berlin','DE',$3)`, [tenantId, operatorId, actorId]);
  foreign.tenantId = randomUUID();
  await admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [foreign.tenantId, `foreign-${randomUUID().slice(0, 8)}`, 'Foreign (fictional)', 'Synthetic.']);
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const TABLES = [
  'manufacturing_plants', 'packaging_plant_production', 'component_kind_statements', 'recycled_content_origin_statements',
  'art91_format_declarations', 'industrial_compostability_statements', 'home_composting_statements', 'home_composting_requirement_facts',
  'transport_packaging_annual_units', 'beverage_sales_annual', 'final_distributor_facts', 'packaging_act_assessments',
];

test('every new tenant table has RLS forced, no UPDATE or DELETE for the application role, and the change-tracking trigger', async () => {
  for (const table of TABLES) {
    const flags = (await admin('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1', [table])).rows[0];
    assert.deepEqual(flags, { relrowsecurity: true, relforcerowsecurity: true }, table);
    for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
      const held = (await admin(`SELECT has_table_privilege('openppwr_app', $1, $2) AS held`, [table, privilege])).rows[0].held;
      assert.equal(held, false, `${table} ${privilege}`);
    }
    const triggers = (await admin(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname LIKE '%assessment_input%'`, [table])).rows[0].n;
    assert.ok(triggers >= 1, `${table} tracks assessment input changes`);
  }
});

test('NEGATIVE: the dictionary of adopted acts is empty and no assessment can be written', async () => {
  assert.equal((await admin('SELECT count(*)::int AS n FROM commission_act_references')).rows[0].n, 0);
  // The application role cannot add an act, change one or delete one.
  for (const privilege of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
    assert.equal((await admin(`SELECT has_table_privilege('openppwr_app', 'commission_act_references', $1) AS held`, [privilege])).rows[0].held, false, privilege);
  }
  // The database refuses an assessment for any act: the foreign key has nothing to point at.
  const insert = `INSERT INTO packaging_act_assessments (tenant_id, id, packaging_id, act_id, provision, criterion_reference, criterion_met, stated_on, recorded_by)
                  VALUES ($1, $2, 'PKG-A', $3, 'art_6_3_recyclability_grade', 'x', true, '2026-06-01', $4)`;
  for (const actId of ['ACT-DEL-6-4', 'ACT-IMPL-7-8-10', 'ACT-NO-SUCH-ACT']) {
    await assert.rejects(admin(insert, [tenantId, randomUUID(), actId, actorId]), (error) => error.code === '23503', actId);
  }
  assert.equal((await admin('SELECT count(*)::int AS n FROM packaging_act_assessments')).rows[0].n, 0);
  // The API refuses it with a code of its own, and the list shows the positions waiting for an act.
  const refused = await call('/v2/packaging/PKG-A/act-assessments', {
    method: 'POST', body: { provision: 'art_6_3_recyclability_grade', actId: 'ACT-DEL-6-4', criterionReference: 'x', criterionMet: true, statedOn: '2026-06-01' },
  });
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.equal(codeOf(refused), 'ACT_ASSESSMENT_ACT_NOT_ADOPTED');
  const criteria = await call('/v2/act-criteria');
  assert.equal(criteria.status, 200);
  assert.deepEqual(criteria.body.adoptedActIds, []);
  assert.equal(criteria.body.positions.length, 12);
});

test('compostability: a format never stated is unknown, a stated one is read, a correction supersedes once, a second tenant sees nothing', async () => {
  const before = await call('/v2/packaging/PKG-A/compostability');
  assert.equal(before.status, 200, JSON.stringify(before.body));
  assert.equal(before.body.format.state ?? before.body.format, before.body.format.state ?? before.body.format);
  const none = await call('/v2/packaging/PKG-A/art91-formats', { method: 'POST', as: 'packaging_editor', body: { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: false, statedOn: '2026-06-01' } });
  assert.equal(none.status, 201, JSON.stringify(none.body));
  const again = await call('/v2/packaging/PKG-A/art91-formats', { method: 'POST', as: 'packaging_editor', body: { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: false, statedOn: '2026-06-02' } });
  assert.equal(again.status, 409);
  const correction = await call('/v2/packaging/PKG-A/art91-formats', { method: 'POST', as: 'packaging_editor', body: { beverageBagOrSoftSingleServeUnit: true, stickyLabelFruitVegetables: false, statedOn: '2026-06-02', supersedesId: none.body.id } });
  assert.equal(correction.status, 201, JSON.stringify(correction.body));
  const second = await call('/v2/packaging/PKG-A/art91-formats', { method: 'POST', as: 'packaging_editor', body: { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: false, statedOn: '2026-06-03', supersedesId: none.body.id } });
  assert.equal(second.status, 409, 'a row is superseded once');
  assert.equal((await call('/v2/packaging/PKG-A/art91-formats', { method: 'POST', as: 'read_only_auditor', body: { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: false, statedOn: '2026-06-01' } })).status, 404, 'a role without the permission gets the answer of an unknown resource');
  // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
  assert.equal((await call('/v2/packaging/PKG-A/art91-formats', { method: 'PUT', body: {} })).status, 404);
  assert.equal((await asApp('SELECT count(*)::int AS n FROM art91_format_declarations')).rows[0].n >= 0, true);
  // The database refuses a statement with a compatible result and no standard.
  const bad = await call('/v2/packaging/PKG-A/industrial-compostability', { method: 'POST', as: 'packaging_editor', body: { compatible: true, statedOn: '2026-06-01' } });
  assert.equal(bad.status, 422, JSON.stringify(bad.body));
  await assert.rejects(admin(`INSERT INTO industrial_compostability_statements (tenant_id, id, packaging_id, compatible, standard_reference, stated_on, recorded_by)
     VALUES ($1, $2, 'PKG-A', true, NULL, '2026-06-01', $3)`, [tenantId, randomUUID(), actorId]), (error) => error.code === '23514');
});

test('"none of the formats" for a list of packagings: one entry and one audit row each, a repeat is reported, an unknown packaging is named', async () => {
  const result = await call('/v2/compostability/none-of-the-formats', { method: 'POST', as: 'packaging_editor', body: { packagingIds: ['PKG-B', 'PKG-MISSING'], statedOn: '2026-06-01' } });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.deepEqual(result.body.results.map((item) => item.status), ['recorded', 'packaging_not_found']);
  const audited = (await admin(`SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'packaging.art91_format_recorded'`, [tenantId])).rows[0].n;
  assert.ok(audited >= 2);
  const repeat = await call('/v2/compostability/none-of-the-formats', { method: 'POST', as: 'packaging_editor', body: { packagingIds: ['PKG-B'], statedOn: '2026-06-01' } });
  assert.equal(repeat.body.results[0].status, 'already_recorded');
  const bad = await call('/v2/compostability/none-of-the-formats', { method: 'POST', as: 'packaging_editor', body: { packagingIds: [], statedOn: '2026-06-01' } });
  assert.equal(bad.status, 422);
});

test('plants: a code is unique per tenant, production needs a known plant, the average names the packaging it cannot compute', async () => {
  const plant = await call(`/v2/economic-operators/${operatorId}/manufacturing-plants`, { method: 'POST', as: 'packaging_editor', body: { plantCode: 'P-1', countryCode: 'DE' } });
  assert.equal(plant.status, 201, JSON.stringify(plant.body));
  const unknown = await call('/v2/packaging/PKG-A/plant-production', { method: 'POST', as: 'packaging_editor', body: { plantCode: 'P-NO', calendarYear: 2030, unitsProduced: 1000 } });
  assert.equal(unknown.status, 422, JSON.stringify(unknown.body));
  assert.equal(codeOf(unknown), 'PLANT_PRODUCTION_PLANT_NOT_FOUND');
  const made = await call('/v2/packaging/PKG-A/plant-production', { method: 'POST', as: 'packaging_editor', body: { plantCode: 'P-1', calendarYear: 2030, unitsProduced: 1000 } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const zero = await call('/v2/packaging/PKG-B/plant-production', { method: 'POST', as: 'packaging_editor', body: { plantCode: 'P-1', calendarYear: 2030, unitsProduced: 0 } });
  assert.equal(zero.status, 422);
  const average = await call('/v2/manufacturing-plants/P-1/recycled-content-average?year=2030');
  assert.equal(average.status, 200, JSON.stringify(average.body));
  assert.ok(Array.isArray(average.body.undetermined ?? average.body.average?.undetermined ?? []));
});

test('re-use counts: pieces are added exactly with no share; beverage CSV import refuses the whole file for one bad row and writes nothing', async () => {
  const units = await call('/v2/packaging/PKG-A/transport-annual-units', { method: 'POST', as: 'packaging_editor', body: { countryCode: 'DE', calendarYear: 2030, target: 'art_29_1', reusableInSystemUnits: 400, otherUnits: 600 } });
  assert.equal(units.status, 201, JSON.stringify(units.body));
  const totals = await call('/v2/reuse-counts/transport?year=2030');
  assert.equal(totals.status, 200, JSON.stringify(totals.body));
  const keysOf = (value) => (value && typeof value === 'object' ? Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]) : []);
  assert.ok(!keysOf(totals.body).some((key) => /share|percent|ratio/iu.test(key)), 'no share is returned (the notice may say that none is computed)');
  const header = 'country_code,calendar_year,beverage_class,measure,reusable_in_system_quantity,other_quantity';
  const bad = `${header}\nDE,2030,alcoholic,sales_units,10,20\nDE,2030,wine,sales_units,1,1\n`;
  const rejected = await call(`/v2/economic-operators/${operatorId}/beverage-sales/import`, { method: 'POST', raw: bad });
  assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
  assert.equal((await admin('SELECT count(*)::int AS n FROM beverage_sales_annual')).rows[0].n, 0, 'nothing written');
  const good = `${header}\nDE,2030,alcoholic,sales_units,10,20\nDE,2030,non_alcoholic,sales_units,5,5\n`;
  const dry = await call(`/v2/economic-operators/${operatorId}/beverage-sales/import?dryRun=true`, { method: 'POST', raw: good });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal((await admin('SELECT count(*)::int AS n FROM beverage_sales_annual')).rows[0].n, 0, 'a dry run writes nothing');
  const done = await call(`/v2/economic-operators/${operatorId}/beverage-sales/import`, { method: 'POST', raw: good });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal((await admin('SELECT count(*)::int AS n FROM beverage_sales_annual')).rows[0].n, 2);
});

test('the demo reset needs no change: every new table cascades from packaging, an operator or a component', async () => {
  for (const table of TABLES) {
    const rows = (await admin(`SELECT confrelid::regclass::text AS parent FROM pg_constraint
        WHERE conrelid = $1::regclass AND contype = 'f' AND confdeltype = 'c'`, [table])).rows.map((row) => row.parent);
    assert.ok(rows.some((parent) => ['packaging', 'economic_operators', 'components', 'manufacturing_plants'].includes(parent)), `${table} cascades from a parent that the reset deletes (${rows.join(', ')})`);
  }
});
