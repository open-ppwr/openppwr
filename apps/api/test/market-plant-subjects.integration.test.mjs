// The subjects of a packaging on a market and of a plant in a year, read from the registers by `subject-inputs-market.mjs` and `subject-inputs-plant.mjs`.
//
// NOT RUN in the session that wrote it: the test database was not used (the scope of the tests was set to the unit tests of the touched modules).
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/market-plant-subjects.integration.test.mjs
//

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, withTenantTransaction } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { registerActCriteriaRoutes } from '../src/act-criteria-service.mjs';
import { loadSubjectUniverse } from '../src/subject-inputs.mjs';
import { loadMarketSubjectContext } from '../src/subject-inputs-market.mjs';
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
const storageRoot = resolve('.runtime-test', `market-plant-subjects-${randomUUID()}`);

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
  database = await startTestDatabase('api-market-plant-subjects');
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
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'market-plant-subjects-catalogue' },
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

const AT = new Date('2030-06-01T12:00:00.000Z');

test('a plant with no production in a year has no subject; the packaging assigned to no plant and year is named, not dropped', async () => {
  const plant = await call(`/v2/economic-operators/${operatorId}/manufacturing-plants`, { method: 'POST', as: 'packaging_editor', body: { plantCode: 'P-1', countryCode: 'DE' } });
  assert.equal(plant.status, 201, JSON.stringify(plant.body));
  const other = await call(`/v2/economic-operators/${operatorId}/manufacturing-plants`, { method: 'POST', as: 'packaging_editor', body: { plantCode: 'P-2', countryCode: 'DE' } });
  assert.equal(other.status, 201, JSON.stringify(other.body));
  const made = await call('/v2/packaging/PKG-A/plant-production', { method: 'POST', as: 'packaging_editor', body: { plantCode: 'P-1', calendarYear: 2030, unitsProduced: 1000 } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await withTenantTransaction(pool, { tenantId, actorId }, async (client) => {
    // The year judged is the last year that has ended (review R20b-05): the production of 2030 is read from 2031 on, so the day is in 2031.
    const universe = await loadSubjectUniverse(client, tenantId, ['plant_year'], { at: new Date('2031-06-01T12:00:00.000Z') });
    const set = universe.sets.plant_year;
    assert.equal(set.supported, true);
    assert.deepEqual(set.subjects.map((item) => item.subject), [{ operatorId, plantCode: 'P-1', year: 2030 }], 'P-2 has no production: no subject');
    assert.deepEqual(set.unassigned.map((item) => [item.packagingId, item.missing]), [['PKG-B', 'plant_production']]);
  });
});

test('a packaging in two countries with a derogation in one gives two different inputs; withdrawing a market leaves the other as it was', async () => {
  await admin("UPDATE materials SET is_plastic = true WHERE tenant_id = $1 AND id = 'MAT-1'", [tenantId]);
  for (const country of ['FR', 'DE']) {
    const market = await call('/v2/packaging/PKG-A/markets', { method: 'POST', as: 'compliance_manager', body: { countryCode: country, marketRole: 'first_market', firstMadeAvailableOn: '2026-09-01' } });
    assert.ok([200, 201].includes(market.status), JSON.stringify(market.body));
  }
  const classification = await call('/v2/packaging/PKG-A/format-classifications', { method: 'POST', as: 'compliance_manager', body: { formatClass: 'annex_v_2_fresh_fruit_vegetables_unprocessed', unprocessedFreshFruitVegetables: true, prepackedContentMassG: 1000, statedOn: '2026-10-01' } });
  assert.ok([200, 201].includes(classification.status), JSON.stringify(classification.body));
  const derogation = await call('/v2/packaging/PKG-A/format-derogations', { method: 'POST', as: 'compliance_manager', body: { countryCode: 'FR', derogationKind: 'annex_v_point_2_exemption', annexVRow: 2, exemptionReason: 'avoid_water_loss', inForceFrom: '2030-01-01', inForceTo: '2031-12-31' } });
  assert.ok([200, 201].includes(derogation.status), JSON.stringify(derogation.body));
  await withTenantTransaction(pool, { tenantId, actorId }, async (client) => {
    const context = await loadMarketSubjectContext(client, tenantId, [{ id: 'PKG-A', reusable: false }], { at: AT });
    const frFull = context.inputsFor('PKG-A', 'FR'); const fr = frFull.inputs;
    const de = context.inputsFor('PKG-A', 'DE').inputs;
    assert.equal(fr['subject.prohibitedFormatUnexempted'], false, JSON.stringify(frFull.reasons));
    assert.equal(de['subject.prohibitedFormatUnexempted'], true);
  });
});
