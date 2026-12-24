// The registers of migrations 070 to 073 through the HTTP API, against a real database, with the route modules of
// `reuse-systems-service.mjs`, `minimisation-service.mjs`, `site-duties-service.mjs` and `reuse-targets-service.mjs` mounted
// on the real application. Written to be run by `scripts/testing/run-integration-tests.mjs`.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/reuse-registers-api.integration.test.mjs
//
// Per register: record 201, correction 201, a second correction of the same row 409, a refusal 422, an unknown parent 404, PUT
// and DELETE 405, the permission split, and isolation of a second tenant. Then the read routes that compute a result.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { registerMinimisationRoutes } from '../src/minimisation-service.mjs';
import { registerReuseSystemsRoutes } from '../src/reuse-systems-service.mjs';
import { registerReuseTargetsRoutes } from '../src/reuse-targets-service.mjs';
import { registerSiteDutiesRoutes } from '../src/site-duties-service.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
let actorId;
const operators = {};
const foreign = {};
const context = {};
const storageRoot = resolve('.runtime-test', `reuse-registers-api-${randomUUID()}`);

async function call(path, { method = 'GET', as = 'compliance_manager', body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const codeOf = (response) => response.body.code ?? response.body.error?.code;
const admin = (sql, values = []) => database.admin.query(sql, values);

const line = (componentId) => ({ componentId, quantity: 1, unit: 'piece' });
const packagingRow = (id, extra = {}) => ({
  id, name: id, packagingType: 'transport', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40,
  bom: { id: `BOM-${id}`, version: 1, lines: [line('CMP-A')] }, ...extra,
});
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
  packaging: ['PKG-A', 'PKG-B', 'PKG-C', 'PKG-D', 'PKG-E', 'PKG-F'].map((id) => packagingRow(id, id === 'PKG-B' ? { reusable: false } : { reusable: true })),
};

async function seedOperator(tenant, name, roles) {
  const id = randomUUID();
  await admin(`INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin','DE',$4)`, [tenant, id, name, actorId]);
  for (const role of roles) await admin('INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,$3,$4)', [tenant, id, role, actorId]);
  return id;
}

before(async () => {
  database = await startTestDatabase('api-reuse-registers');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `reuse-${randomUUID()}-${randomUUID()}`;
  const app = createApp({
    pool, bootstrapToken: secret, storageRoot, rateLimiterFactory,
    routeModules: [registerReuseSystemsRoutes, registerMinimisationRoutes, registerSiteDutiesRoutes, registerReuseTargetsRoutes],
  });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'reuse-registers-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  tenantId = (await admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  actorId = identities.compliance_manager.id;
  // Version 2 does not take `country`; the country the 1.4.0 file stated is set the way a tenant updated from 1.4.0 holds it.
  await admin(`UPDATE packaging SET country = 'DE'`);
  // The market rows a deployment would hold (migration 056 copies packaging.country only when it runs).
  await admin(`INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, origin)
               SELECT tenant_id, gen_random_uuid(), id, country, 'backfilled_from_packaging_country' FROM packaging`);
  operators.manufacturer = await seedOperator(tenantId, 'Fictional Manufacturer GmbH', ['manufacturer']);
  operators.distributor = await seedOperator(tenantId, 'Fictional Distributor SA', ['distributor']);
  operators.micro = await seedOperator(tenantId, 'Fictional Micro Cafe', ['distributor']);
  // A second tenant with a system, an operator and a packaging of its own, created with the owner connection.
  foreign.tenantId = randomUUID();
  await admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [foreign.tenantId, `foreign-${randomUUID().slice(0, 8)}`, 'Foreign (fictional)', 'Synthetic.']);
  await admin(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'SUP','Supplier')`, [foreign.tenantId]);
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'FOREIGN-PKG','Foreign','sales','DE','SUP')`, [foreign.tenantId]);
  foreign.operatorId = await seedOperator(foreign.tenantId, 'Foreign Distributor', ['distributor']);
  foreign.systemId = randomUUID();
  await admin(`INSERT INTO reuse_systems (tenant_id, id, system_name, loop_type, recorded_by) VALUES ($1,$2,'Foreign pool','closed_loop',$3)`, [foreign.tenantId, foreign.systemId, actorId]);
  const system = await call('/v2/reuse-systems', { method: 'POST', as: 'packaging_editor', body: { systemName: 'Fictional open pool', loopType: 'open_loop' } });
  assert.equal(system.status, 201, JSON.stringify(system.body));
  context.systemId = system.body.id;
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------
// The sequence every register goes through

const families = [
  {
    name: 'system facts', table: 'reuse_system_facts', parent: () => `/v2/reuse-systems/${context.systemId}/facts`, missing: () => `/v2/reuse-systems/${randomUUID()}/facts`, foreign: () => `/v2/reuse-systems/${foreign.systemId}/facts`,
    writer: 'packaging_editor', denied: 'read_only_auditor',
    valid: () => ({ hasSystemOperator: false, statedOn: '2026-06-01' }), correction: () => ({ hasSystemOperator: true, statedOn: '2026-06-02' }),
    invalid: () => ({ statedOn: '2026-06-01' }), invalidCode: 'REUSE_SYSTEM_FACT_STATES_NOTHING',
  },
  {
    name: 'system markets', table: 'reuse_system_markets', parent: () => `/v2/reuse-systems/${context.systemId}/markets`, missing: () => `/v2/reuse-systems/${randomUUID()}/markets`, foreign: () => `/v2/reuse-systems/${foreign.systemId}/markets`,
    writer: 'packaging_editor', denied: 'read_only_auditor',
    valid: () => ({ countryCode: 'DE', hasCollectionIncentive: true, incentiveDescription: 'Deposit of 0.25 EUR', statedOn: '2026-06-01' }),
    correction: () => ({ countryCode: 'DE', hasCollectionIncentive: true, statedOn: '2026-06-02' }),
    invalid: () => ({ countryCode: 'DE', hasCollectionIncentive: false, incentiveDescription: 'Deposit', statedOn: '2026-06-01' }), invalidCode: 'REUSE_SYSTEM_MARKET_FIELD_NOT_APPLICABLE',
  },
  {
    name: 'system requirements', table: 'reuse_system_requirements', parent: () => `/v2/reuse-systems/${context.systemId}/requirements`, missing: () => `/v2/reuse-systems/${randomUUID()}/requirements`, foreign: () => `/v2/reuse-systems/${foreign.systemId}/requirements`,
    writer: 'packaging_editor', denied: 'read_only_auditor',
    valid: () => ({ requirementPoint: 'part_b_2_a_condition_assessment', isMet: true, statedOn: '2026-06-01' }),
    correction: () => ({ requirementPoint: 'part_b_2_a_condition_assessment', isMet: false, statedOn: '2026-06-02' }),
    invalid: () => ({ requirementPoint: 'part_b_3_cleaning_repeated', isMet: true, statedOn: '2026-06-01' }), invalidCode: 'REUSE_SYSTEM_REQUIREMENT_FIELD_INVALID',
  },
  {
    name: 'system confirmations', table: 'reuse_system_confirmations', parent: () => `/v2/reuse-systems/${context.systemId}/confirmations`, missing: () => `/v2/reuse-systems/${randomUUID()}/confirmations`, foreign: () => `/v2/reuse-systems/${foreign.systemId}/confirmations`,
    writer: 'packaging_editor', denied: 'read_only_auditor',
    valid: () => ({ participantOperatorId: operators.distributor, participantAction: 'collects', confirmationStatus: 'requested', requestedOn: '2026-06-01' }),
    correction: () => ({ participantOperatorId: operators.distributor, participantAction: 'collects', confirmationStatus: 'received', requestedOn: '2026-06-01', confirmedOn: '2026-06-10' }),
    invalid: () => ({ participantOperatorId: operators.distributor, participantAction: 'collects', confirmationStatus: 'received', requestedOn: '2026-06-01' }), invalidCode: 'REUSE_SYSTEM_CONFIRMATION_FIELD_REQUIRED',
  },
  {
    name: 'minimisation assessments', table: 'minimisation_assessments', parent: () => '/v2/packaging/PKG-A/minimisation-assessments', missing: () => '/v2/packaging/NO-SUCH/minimisation-assessments', foreign: () => '/v2/packaging/FOREIGN-PKG/minimisation-assessments',
    writer: 'packaging_editor', denied: 'read_only_auditor',
    valid: () => ({ assessedOn: '2026-06-01', minimumWeightG: 41.5, minimumVolumeCm3: 900, calculationDescription: 'Fictional calculation' }),
    correction: () => ({ assessedOn: '2026-06-02', minimumWeightG: 40, minimumVolumeCm3: 900 }),
    invalid: () => ({ assessedOn: '2026-06-01', perceivedVolumeFeatureDescription: 'A double wall' }), invalidCode: 'MINIMISATION_ASSESSMENT_FIELD_NOT_APPLICABLE',
  },
  {
    name: 'minimisation criteria', table: 'minimisation_assessment_criteria', parent: () => '/v2/packaging/PKG-A/minimisation-criteria', missing: () => '/v2/packaging/NO-SUCH/minimisation-criteria', foreign: () => '/v2/packaging/FOREIGN-PKG/minimisation-criteria',
    writer: 'packaging_editor', denied: 'read_only_auditor',
    valid: () => ({ criterion: 'logistics', reasonsDescription: 'The pallet pattern needs this wall.', statedOn: '2026-06-01' }),
    correction: () => ({ criterion: 'logistics', reasonsDescription: 'Revised.', statedOn: '2026-06-02' }),
    invalid: () => ({ criterion: 'cost', reasonsDescription: 'x', statedOn: '2026-06-01' }), invalidCode: 'MINIMISATION_CRITERION_FIELD_INVALID',
  },
  {
    name: 'distribution sites', table: 'distribution_sites', parent: () => `/v2/economic-operators/${operators.distributor}/distribution-sites`, missing: () => `/v2/economic-operators/${randomUUID()}/distribution-sites`, foreign: () => `/v2/economic-operators/${foreign.operatorId}/distribution-sites`,
    writer: 'packaging_editor', denied: 'read_only_auditor',
    valid: () => ({ siteReference: 'SHOP-1', countryCode: 'DE', horecaSector: true, salesAreaM2: 120.5, makesBeveragesTakeAway: true, statedOn: '2026-06-01' }),
    correction: () => ({ siteReference: 'SHOP-1', countryCode: 'DE', horecaSector: true, salesAreaM2: 130, makesBeveragesTakeAway: true, statedOn: '2026-06-02' }),
    invalid: () => ({ siteReference: 'SHOP-1', countryCode: 'DE', salesAreaM2: 0, statedOn: '2026-06-01' }), invalidCode: 'DISTRIBUTION_SITE_FIELD_INVALID',
  },
  {
    name: 'site duty statements', table: 'site_duty_statements', parent: () => `/v2/economic-operators/${operators.distributor}/site-duty-statements`, missing: () => `/v2/economic-operators/${randomUUID()}/site-duty-statements`, foreign: () => `/v2/economic-operators/${foreign.operatorId}/site-duty-statements`,
    writer: 'compliance_manager', denied: 'packaging_editor',
    valid: () => ({ siteReference: 'SHOP-1', dutyKind: 'art_32_1_own_container_beverages', outcome: 'fulfilled', statedOn: '2026-12-01' }),
    correction: () => ({ siteReference: 'SHOP-1', dutyKind: 'art_32_1_own_container_beverages', outcome: 'not_fulfilled', statedOn: '2026-12-02' }),
    invalid: () => ({ siteReference: 'SHOP-1', dutyKind: 'art_32_1_own_container_food', outcome: 'not_applicable', statedOn: '2026-12-01' }), invalidCode: 'SITE_DUTY_STATEMENT_OUTCOME_NOT_ACCEPTED',
  },
  {
    name: 'transport classifications', table: 'transport_packaging_classifications', parent: () => '/v2/packaging/PKG-A/transport-classifications', missing: () => '/v2/packaging/NO-SUCH/transport-classifications', foreign: () => '/v2/packaging/FOREIGN-PKG/transport-classifications',
    writer: 'packaging_editor', denied: 'read_only_auditor',
    valid: () => ({ flowKind: 'between_own_sites', transportFormat: 'plastic_crate', transportUse: true, statedOn: '2026-06-01' }),
    correction: () => ({ flowKind: 'between_own_sites', transportFormat: 'plastic_crate', transportUse: true, dangerousGoods: false, statedOn: '2026-06-02' }),
    invalid: () => ({ flowKind: 'between_own_sites', transportFormat: 'plastic_crate', cardboardBox: true, statedOn: '2026-06-01' }), invalidCode: 'TRANSPORT_CLASSIFICATION_FIELD_NOT_APPLICABLE',
  },
];

for (const family of families) {
  test(`${family.name}: record 201, correct 201, a second correction 409, a duplicate original 409, a refusal 422, 405 on PUT and DELETE`, async () => {
    const path = family.parent();
    if (family.table === 'site_duty_statements') {
      const site = await call(`/v2/economic-operators/${operators.distributor}/distribution-sites`, { method: 'POST', as: 'packaging_editor', body: { siteReference: 'SHOP-1', countryCode: 'DE', statedOn: '2026-06-01' } });
      assert.ok([201, 409].includes(site.status), JSON.stringify(site.body));
    }
    const created = await call(path, { method: 'POST', as: family.writer, body: family.valid() });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.supersedesId, null);
    assert.equal(created.body.superseded, false);
    assert.equal(created.body.recordedBy, identities[family.writer].id);

    const duplicate = await call(path, { method: 'POST', as: family.writer, body: family.valid() });
    assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
    assert.match(codeOf(duplicate), /_ALREADY_RECORDED$/u);

    const corrected = await call(path, { method: 'POST', as: family.writer, body: { ...family.correction(), supersedesId: created.body.id } });
    assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
    assert.equal(corrected.body.supersedesId, created.body.id);

    const again = await call(path, { method: 'POST', as: family.writer, body: { ...family.correction(), supersedesId: created.body.id } });
    assert.equal(again.status, 409, JSON.stringify(again.body));
    assert.match(codeOf(again), /_ALREADY_SUPERSEDED$/u);

    const mismatch = await call(path, { method: 'POST', as: family.writer, body: { ...family.correction(), supersedesId: randomUUID() } });
    assert.equal(mismatch.status, 422, JSON.stringify(mismatch.body));
    assert.match(codeOf(mismatch), /_SUPERSEDES_MISMATCH$/u);

    const refused = await call(path, { method: 'POST', as: family.writer, body: family.invalid() });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(codeOf(refused), family.invalidCode);
    const unknown = await call(path, { method: 'POST', as: family.writer, body: { ...family.valid(), notAField: 1 } });
    assert.equal(unknown.status, 422);
    assert.match(codeOf(unknown), /_FIELD_UNKNOWN$/u);

    const listed = await call(`${path}?current=true`);
    assert.equal(listed.status, 200);
    const ids = listed.body.items.map((item) => item.id);
    assert.ok(ids.includes(corrected.body.id) && !ids.includes(created.body.id), 'current=true shows only the correction');

    for (const method of ['PUT', 'DELETE']) {
      const rewrite = await call(path, { method, as: family.writer, body: {} });
      // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
      assert.equal(rewrite.status, 404, `${method}: ${JSON.stringify(rewrite.body)}`);
      assert.equal(codeOf(rewrite), 'RESOURCE_NOT_FOUND');
    }
  });

  test(`${family.name}: no permission 404 and nothing written, an unknown parent 404, another tenant's parent 404, reading allowed to the auditor`, async () => {
    const path = family.parent();
    const rows = async (tenant) => Number((await admin(`SELECT count(*) AS n FROM ${family.table} WHERE tenant_id = $1`, [tenant])).rows[0].n);
    const before = await rows(tenantId);
    const denied = await call(path, { method: 'POST', as: family.denied, body: family.valid() });
    assert.equal(denied.status, 404, JSON.stringify(denied.body));
    assert.equal(await rows(tenantId), before, 'a refused write leaves no row');
    assert.equal((await call(path, { as: 'read_only_auditor' })).status, 200);
    assert.equal((await call(family.missing(), { method: 'POST', as: family.writer, body: family.valid() })).status, 404);
    assert.equal((await call(family.missing())).status, 404);
    // Isolation: the identifier of another tenant is not found, for reading and for writing, and nothing is written there.
    assert.equal((await call(family.foreign())).status, 404);
    assert.equal((await call(family.foreign(), { method: 'POST', as: family.writer, body: family.valid() })).status, 404);
    assert.equal(await rows(foreign.tenantId), 0);
  });
}

// ---------------------------------------------------------------------------------------------------
// Statements that depend on a record of another register

test('a duty statement names a premises the operator has recorded, and a confirmation names an operator of the tenant', async () => {
  const unknownSite = await call(`/v2/economic-operators/${operators.distributor}/site-duty-statements`, {
    method: 'POST', body: { siteReference: 'NO-SUCH-SHOP', dutyKind: 'art_33_1_reuse_option', outcome: 'fulfilled', statedOn: '2026-12-01' },
  });
  assert.equal(unknownSite.status, 422, JSON.stringify(unknownSite.body));
  assert.equal(codeOf(unknownSite), 'SITE_DUTY_STATEMENT_SITE_UNKNOWN');
  const foreignParticipant = await call(`/v2/reuse-systems/${context.systemId}/confirmations`, {
    method: 'POST', as: 'packaging_editor',
    body: { participantOperatorId: foreign.operatorId, participantAction: 'fills', confirmationStatus: 'requested', requestedOn: '2026-06-01' },
  });
  assert.equal(foreignParticipant.status, 422, JSON.stringify(foreignParticipant.body));
  assert.equal(codeOf(foreignParticipant), 'REUSE_SYSTEM_CONFIRMATION_REFERENCE_NOT_FOUND');
});

// ---------------------------------------------------------------------------------------------------
// The result routes

async function declare(packagingId, systemId) {
  const declared = await call(`/v2/packaging/${packagingId}/reuse-declarations`, { method: 'POST', as: 'packaging_editor', body: { reuseSystemId: systemId, rotationsDeclared: 10 } });
  assert.equal(declared.status, 201, JSON.stringify(declared.body));
}

test('reuse-system-obligations: UNKNOWN with nothing stated, a count of markets without an incentive, and a refused confirmation', async () => {
  const system = (await call('/v2/reuse-systems', { method: 'POST', as: 'packaging_editor', body: { systemName: 'Fictional pool for results', loopType: 'closed_loop' } })).body.id;
  await declare('PKG-C', system);
  const empty = await call('/v2/packaging/PKG-C/reuse-system-obligations');
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.equal(empty.body.inputs['derived.reuseSystemLoopType'], 'closed_loop');
  assert.equal(empty.body.inputs['derived.reuseSystemMarketsWithoutIncentiveCount'], null, 'nothing stated is UNKNOWN, not a failure');
  assert.equal(empty.body.inputs['derived.reuseSystemPartAUnmetCount'], null);
  assert.equal(empty.body.inputs['derived.reuseSystemConfirmationsOutstandingCount'], null, 'no request recorded: UNKNOWN');
  const covered = await call(`/v2/reuse-systems/${system}/markets`, { method: 'POST', as: 'packaging_editor', body: { countryCode: 'DE', hasCollectionIncentive: true, statedOn: '2026-06-01' } });
  assert.equal(covered.status, 201, JSON.stringify(covered.body));
  assert.equal((await call('/v2/packaging/PKG-C/reuse-system-obligations')).body.inputs['derived.reuseSystemMarketsWithoutIncentiveCount'], 0);
  const none = await call(`/v2/reuse-systems/${system}/markets`, { method: 'POST', as: 'packaging_editor', body: { countryCode: 'DE', hasCollectionIncentive: false, usesExistingSystem: false, statedOn: '2026-06-02', supersedesId: covered.body.id } });
  assert.equal(none.status, 201, JSON.stringify(none.body));
  const failing = await call('/v2/packaging/PKG-C/reuse-system-obligations');
  assert.equal(failing.body.inputs['derived.reuseSystemMarketsWithoutIncentiveCount'], 1);
  assert.deepEqual(failing.body.inputs['derived.reuseSystemMarketsWithoutIncentive'], ['DE']);
  const refused = await call(`/v2/reuse-systems/${system}/confirmations`, { method: 'POST', as: 'packaging_editor', body: { participantOperatorId: operators.distributor, participantAction: 'fills', confirmationStatus: 'refused', requestedOn: '2026-06-01' } });
  assert.equal(refused.status, 201, JSON.stringify(refused.body));
  // Article 26(2) makes the manufacturer REQUEST the confirmations (packages/packaging-master/src/reuse-systems.mjs, 1f9c493): a participant's refusal is
  // shown, not counted as a breach. Once a request is recorded the count is 0; before any request (checked above on a fresh system) it is null.
  assert.equal((await call('/v2/packaging/PKG-C/reuse-system-obligations')).body.inputs['derived.reuseSystemConfirmationsOutstandingCount'], 0);
  // Point 1(c) waits for the delegated act of Article 11(2): stating it moves nothing.
  const act = await call(`/v2/reuse-systems/${system}/requirements`, { method: 'POST', as: 'packaging_editor', body: { requirementPoint: 'part_a_1_c_minimum_rotations', isMet: false, statedOn: '2026-06-01' } });
  assert.equal(act.status, 201, JSON.stringify(act.body));
  const points = await call(`/v2/reuse-systems/${system}/annex-vi-points`);
  assert.equal(points.status, 200);
  const rotations = points.body.points.find((item) => item.point === 'part_a_1_c_minimum_rotations');
  assert.equal(rotations.status, 'UNKNOWN');
  assert.match(rotations.reason, /act_art_11_2/u);
  // A packaging that is not reusable gets no obligations.
  await declare('PKG-B', system);
  assert.equal((await call('/v2/packaging/PKG-B/reuse-system-obligations')).body.inputs['derived.reuseSystemMarketsWithoutIncentiveCount'], null);
  assert.equal((await call('/v2/packaging/NO-SUCH/reuse-system-obligations')).status, 404);
  assert.equal((await call('/v2/packaging/PKG-C/reuse-system-obligations?at=2026-13-45')).status, 422);
});

test('a statement made on an earlier version of a system still counts after the system is corrected', async () => {
  const first = (await call('/v2/reuse-systems', { method: 'POST', as: 'packaging_editor', body: { systemName: 'Fictional lineage pool', loopType: 'closed_loop' } })).body;
  await declare('PKG-D', first.id);
  const market = await call(`/v2/reuse-systems/${first.id}/markets`, { method: 'POST', as: 'packaging_editor', body: { countryCode: 'DE', hasCollectionIncentive: true, statedOn: '2026-06-01' } });
  assert.equal(market.status, 201);
  const second = await call('/v2/reuse-systems', { method: 'POST', as: 'packaging_editor', body: { systemName: 'Fictional lineage pool (renamed)', loopType: 'closed_loop', supersedesId: first.id } });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const result = await call('/v2/packaging/PKG-D/reuse-system-obligations');
  assert.equal(result.body.inputs['derived.reuseSystemMarketsWithoutIncentiveCount'], 0, 'the statement of the first version is read through the chain');
  assert.equal((await call(`/v2/reuse-systems/${second.body.id}/markets`)).body.items.length, 0, 'the list route shows only the rows of its own identifier');
  const newer = await call(`/v2/reuse-systems/${second.body.id}/markets`, { method: 'POST', as: 'packaging_editor', body: { countryCode: 'DE', hasCollectionIncentive: false, usesExistingSystem: false, statedOn: '2026-07-01' } });
  assert.equal(newer.status, 201, JSON.stringify(newer.body));
  assert.equal((await call('/v2/packaging/PKG-D/reuse-system-obligations')).body.inputs['derived.reuseSystemMarketsWithoutIncentiveCount'], 1);
});

test('minimisation: UNKNOWN until the assessment is whole, no failure before 2030, a failure from 2030 for a recorded feature without an exception', async () => {
  const none = await call('/v2/packaging/PKG-E/minimisation?at=2030-06-01');
  assert.equal(none.status, 200, JSON.stringify(none.body));
  assert.equal(none.body.inputs['derived.minimisationAssessmentComplete'], null);
  assert.equal(none.body.inputs['derived.minimisationApparentFeatureUnexceptedCount'], null);
  const stated = await call('/v2/packaging/PKG-E/minimisation-assessments', {
    method: 'POST', as: 'packaging_editor',
    body: { assessedOn: '2026-06-01', minimumWeightG: 20, minimumVolumeCm3: 500, perceivedVolumeFeature: true, perceivedVolumeFeatureDescription: 'A false bottom', designOrTrademarkProtected: false, geographicalIndicationOrQualityScheme: false },
  });
  assert.equal(stated.status, 201, JSON.stringify(stated.body));
  assert.equal((await call('/v2/packaging/PKG-E/minimisation?at=2029-12-31')).body.inputs['derived.minimisationApparentFeatureUnexceptedCount'], null, 'no failure before 1 January 2030');
  assert.equal((await call('/v2/packaging/PKG-E/minimisation?at=2030-01-01')).body.inputs['derived.minimisationApparentFeatureUnexceptedCount'], 1);
  const excepted = await call('/v2/packaging/PKG-E/minimisation-assessments', {
    method: 'POST', as: 'packaging_editor',
    body: { assessedOn: '2026-06-02', perceivedVolumeFeature: true, geographicalIndicationOrQualityScheme: true, geographicalIndicationReference: 'PDO (fictional)', supersedesId: stated.body.id },
  });
  assert.equal(excepted.status, 201, JSON.stringify(excepted.body));
  assert.equal((await call('/v2/packaging/PKG-E/minimisation?at=2030-01-01')).body.inputs['derived.minimisationApparentFeatureUnexceptedCount'], 0);
  assert.equal((await call('/v2/packaging/NO-SUCH/minimisation')).status, 404);
});

test('site duty results: UNKNOWN without a statement, FAIL from a recorded "not fulfilled" once the date has come, and the micro-enterprise exemption of Article 33(4)', async () => {
  const sitePath = (operator) => `/v2/economic-operators/${operator}/distribution-sites`;
  for (const [operator, reference] of [[operators.distributor, 'SHOP-2'], [operators.micro, 'CAFE-1']]) {
    const site = await call(sitePath(operator), { method: 'POST', as: 'packaging_editor', body: { siteReference: reference, countryCode: 'DE', horecaSector: true, makesBeveragesTakeAway: true, statedOn: '2026-06-01' } });
    assert.equal(site.status, 201, JSON.stringify(site.body));
  }
  const open = await call(`/v2/economic-operators/${operators.distributor}/site-duty-results?at=2027-03-01`);
  assert.equal(open.status, 200, JSON.stringify(open.body));
  assert.equal(open.body.informationOnly, true);
  const dutyOf = (site, kind) => site.duties.find((item) => [item.duty, item.dutyKind, item.kind].includes(kind));
  const shop = open.body.sites.find((item) => item.siteReference === 'SHOP-2');
  assert.equal(dutyOf(shop, 'art_32_1_own_container_beverages').status, 'UNKNOWN');
  const statement = await call(`/v2/economic-operators/${operators.distributor}/site-duty-statements`, { method: 'POST', as: 'compliance_manager', body: { siteReference: 'SHOP-2', dutyKind: 'art_32_1_own_container_beverages', outcome: 'not_fulfilled', statedOn: '2026-12-01' } });
  assert.equal(statement.status, 201, JSON.stringify(statement.body));
  const failing = (await call(`/v2/economic-operators/${operators.distributor}/site-duty-results?at=2027-03-01`)).body.sites.find((item) => item.siteReference === 'SHOP-2');
  assert.equal(dutyOf(failing, 'art_32_1_own_container_beverages').status, 'FAIL');
  const early = (await call(`/v2/economic-operators/${operators.distributor}/site-duty-results?at=2026-12-01`)).body.sites.find((item) => item.siteReference === 'SHOP-2');
  assert.notEqual(dutyOf(early, 'art_32_1_own_container_beverages').status, 'FAIL', 'before 12 February 2027 the duty does not yet apply');
  // Article 33(4): a micro-enterprise is exempt from Article 33, and the exemption is not extended to Article 32.
  const micro = await call(`/v2/economic-operators/${operators.micro}/micro-enterprise-statements`, { method: 'POST', as: 'compliance_manager', body: { isMicroEnterprise: true, validFrom: '2025-02-11', validTo: '2030-12-31', basisReference: 'Register extract (fictional)' } });
  assert.equal(micro.status, 201, JSON.stringify(micro.body));
  for (const dutyKind of ['art_33_1_reuse_option', 'art_32_1_own_container_beverages']) {
    const stated = await call(`/v2/economic-operators/${operators.micro}/site-duty-statements`, { method: 'POST', as: 'compliance_manager', body: { siteReference: 'CAFE-1', dutyKind, outcome: 'not_fulfilled', statedOn: '2026-12-01' } });
    assert.equal(stated.status, 201, JSON.stringify(stated.body));
  }
  const cafe = (await call(`/v2/economic-operators/${operators.micro}/site-duty-results?at=2028-03-01`)).body.sites.find((item) => item.siteReference === 'CAFE-1');
  assert.equal(dutyOf(cafe, 'art_33_1_reuse_option').status, 'NOT_APPLICABLE', 'Article 33(4)');
  assert.equal(dutyOf(cafe, 'art_32_1_own_container_beverages').status, 'FAIL', 'Article 32 has no micro-enterprise exemption');
  assert.equal((await call(`/v2/economic-operators/${foreign.operatorId}/site-duty-results`)).status, 404);
});

test('reuse-targets: information only, the exemption of Decision (EU) 2026/429 covers 29(2) and (3) and not 29(1), and no share is computed', async () => {
  const path = '/v2/packaging/PKG-F/transport-classifications';
  const wrapping = { transportFormat: 'pallet_wrapping_or_strap', transportUse: true, palletStabilisationUse: true, dangerousGoods: false, customDesignedMachinery: false, statedOn: '2026-06-01' };
  assert.equal((await call(path, { method: 'POST', as: 'packaging_editor', body: { flowKind: 'between_own_sites', ...wrapping } })).status, 201);
  assert.equal((await call(path, { method: 'POST', as: 'packaging_editor', body: { flowKind: 'other_flow', ...wrapping } })).status, 201);
  const result = await call('/v2/packaging/PKG-F/reuse-targets?at=2030-06-01');
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.informationOnly, true);
  assert.equal(result.body.shares.art_29_1_forty_percent, null);
  const own = result.body.results.find((item) => item.flowKind === 'between_own_sites');
  const other = result.body.results.find((item) => item.flowKind === 'other_flow');
  assert.equal(own.scope, 'exempt_decision_2026_429');
  assert.equal(other.scope, 'in_scope');
  assert.equal(other.preview, 'SHARE_TARGET_ONLY');
  assert.equal((await call('/v2/packaging/NO-SUCH/reuse-targets')).status, 404);
  assert.equal((await call('/v2/packaging/PKG-F/reuse-targets', { as: 'read_only_auditor' })).status, 200);
});
