// Article 14(a) end to end: the regulated property recorded through the API (migration 124) is compared with what the database holds.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { runAssessments } from '../src/assessment-service.mjs';
import { catalogueV2 } from './v2-client.mjs';

const RULE = 'PPWR-K1-A14-CLAIM-RECORD-NOT-BEYOND-MINIMUM';
const IDS = ['X-FAIL', 'X-PASS', 'X-UNSTATED', 'X-NOFIGURE', 'X-NOTCOMPARED'];
const storageRoot = resolve('.runtime-test', `claim-minimums-${randomUUID()}`);
let database; let pool; let server; let baseUrl; let identities; let identity; let tenantId;

const call = async (path, role, body, headers = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${identities[role].token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};

before(async () => {
  database = await startTestDatabase('api-claim-minimums');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const bootstrapValue = randomUUID().repeat(2);
  const app = createApp({ pool, bootstrapToken: bootstrapValue, storageRoot });
  await new Promise((done) => { server = app.listen(0, '127.0.0.1', done); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapValue }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  tenantId = bootstrapped.tenantId;
  identities = bootstrapped.identities;
  identity = { tenantId, actorId: identities.compliance_manager.id, credentialHash: tokenHash(identities.compliance_manager.token) };
  const catalogue = {
    schemaVersion: '1.1', suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }], materials: [{ id: 'MAT-1', name: 'Fictional glass', family: 'glass' }],
    components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
    packaging: IDS.map((id) => ({ id, name: id, packagingType: 'sales', country: 'PL', supplierId: 'SUP-1',
      bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-A', quantity: 1, unit: 'piece' }] } })),
  };
  const imported = await call('/v2/imports?kind=master-data&mode=apply', 'packaging_editor', catalogueV2(catalogue), { 'idempotency-key': 'claim-minimums' });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const pack = JSON.parse(await readFile(resolve(import.meta.dirname, '..', '..', '..', 'docs', 'examples', 'ppwr-k1-rule-package-2.json'), 'utf8'));
  const loaded = await call('/v2/rule-packages', 'tenant_admin', pack);
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((done) => server?.close(done));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const metals = async (packagingId, value) => {
  for (const metal of ['lead', 'cadmium', 'mercury', 'hexavalent_chromium']) {
    await database.admin.query(
      `INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,recorded_by)
       VALUES ($1,$2,$3,'CMP-A',$4,$5,'mg/kg','measured',$6)`,
      [tenantId, randomUUID(), packagingId, metal, value, randomUUID()]);
  }
};

test('the record is compared whatever the claim declares; unknown where it cannot be decided', async () => {
  const claim = async (id, regulatedProperty) => {
    const response = await call(`/v2/packaging/${id}/environmental-claims`, 'packaging_editor',
      { claimText: 'Fictional claim', scope: 'packaging_unit', declaredBeyondMinimum: true, ...(regulatedProperty ? { regulatedProperty } : {}) });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.regulatedProperty, regulatedProperty ?? null);
  };
  await metals('X-FAIL', 40); // four times 40 mg/kg: above 100
  await metals('X-PASS', 5);
  // Without a statement that it is not crystal glass an exceedance stays open (derogation), so it is stated here.
  await database.admin.query("UPDATE packaging SET crystal_glass = 'none' WHERE tenant_id = $1", [tenantId]);
  await claim('X-FAIL', 'heavy_metals');
  await claim('X-PASS', 'heavy_metals');
  await claim('X-UNSTATED', null);
  await claim('X-NOFIGURE', 'heavy_metals');
  await claim('X-NOTCOMPARED', 'recyclability');
  const invalid = await call('/v2/packaging/X-PASS/environmental-claims', 'packaging_editor', { claimText: 'x', regulatedProperty: 'colour' });
  assert.equal(invalid.status, 422, JSON.stringify(invalid.body));

  const run = await runAssessments(pool, identity, { packagingIds: IDS, at: new Date('2026-12-28T12:00:00.000Z') });
  const outcome = (id) => run.results.find((item) => item.packagingId === id && item.ruleId === RULE)?.outcome;
  assert.equal(outcome('X-FAIL'), 'FAIL');
  assert.equal(outcome('X-PASS'), 'PASS');
  assert.equal(outcome('X-UNSTATED'), 'UNKNOWN');
  assert.equal(outcome('X-NOFIGURE'), 'UNKNOWN');
  assert.equal(outcome('X-NOTCOMPARED'), 'NOT_APPLICABLE');
});
