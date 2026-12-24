// Shared set-up of the bulk integration tests: a database, an application with the bulk and supplier-access route modules
// mounted the way the product mounts them, a tenant with a small catalogue and three operators, and a second tenant.
// Not a test file (the runner picks files by the `.test.mjs` suffix).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPool, migrate, tokenHash } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { createSupplierAccessRoutes } from '../src/supplier-access-service.mjs';
import { buildV2Modules } from '../src/route-modules.mjs';
import { catalogueV2, clientOf, importRegister } from './v2-client.mjs';

const packagingRow = (id, supplierId) => ({
  id, name: `Packaging ${id}`, packagingType: 'sales', country: 'DE', supplierId, recycledContentPct: 40,
  bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }, { componentId: 'CMP-PLASTIC', quantity: 2, unit: 'piece' }] },
});
export const CATALOGUE = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }, { id: 'SUP-2', name: 'Fictional supplier two' }],
  materials: [{ id: 'MAT-PAPER', name: 'Board', family: 'paper' }, { id: 'MAT-PLASTIC', name: 'Film', family: 'plastic' }],
  components: [
    { id: 'CMP-PAPER', name: 'Box', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 10 },
    { id: 'CMP-PLASTIC', name: 'Wrap', materialId: 'MAT-PLASTIC', supplierId: 'SUP-1', massG: 2.5 },
  ],
  packaging: [packagingRow('PKG-A', 'SUP-1'), packagingRow('PKG-B', 'SUP-2'), packagingRow('PKG-C', 'SUP-1')],
};

export async function startHarness(name, { extraRouteModules = [] } = {}) {
  const h = { storageRoot: resolve('.runtime-test', `${name}-${randomUUID()}`), operators: {} };
  h.database = await startTestDatabase(name);
  await migrate(h.database.adminUrl);
  h.pool = createPool(h.database.runtimeUrl);
  h.supplierAccessPool = h.database.supplierAccessUrl ? createPool(h.database.supplierAccessUrl) : null;
  assert.ok(h.supplierAccessPool, 'the test database must expose the supplier access principal');
  h.staffAccessPool = h.database.staffAccessUrl ? createPool(h.database.staffAccessUrl) : null;
  assert.ok(h.staffAccessPool, 'the test database must expose the staff access principal');
  const big = [{ dimension: 'subject', windowMs: 60_000, max: 1_000_000 }];
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, read: big, import: big, gapWrite: big, credentialRotate: big, accountManage: big, surveyManage: big, surveyAnswer: big, assessmentRun: big, reviewFreeze: big, bulkExport: big, workingReport: big, dossierGenerate: big },
  });
  const bootstrapSecret = `bulk-${randomUUID()}-${randomUUID()}`;
  const app = createApp({
    pool: h.pool, bootstrapToken: bootstrapSecret, storageRoot: h.storageRoot, rateLimiterFactory,
    routeModules: [createSupplierAccessRoutes({ credentialPool: h.supplierAccessPool }), ...extraRouteModules],
    v2Modules: buildV2Modules({ staffAccessPool: h.staffAccessPool }),
  });
  await new Promise((done) => { h.server = app.listen(0, '127.0.0.1', done); });
  h.baseUrl = `http://127.0.0.1:${h.server.address().port}`;
  const created = await fetch(`${h.baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  h.identities = bootstrapped.identities;
  const imported = await fetch(`${h.baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${h.identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'bulk-catalogue' },
    body: JSON.stringify(catalogueV2(CATALOGUE)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  h.admin = (sql, values = []) => h.database.admin.query(sql, values);
  h.tenantId = (await h.admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  h.actorId = h.identities.compliance_manager.id;

  const seedOperator = async (tenantId, actorId, name, country, roles) => {
    const id = randomUUID();
    await h.admin(
      `INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
       VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin',$4,$5)`, [tenantId, id, name, country, actorId]);
    for (const role of roles) await h.admin('INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,$3,$4)', [tenantId, id, role, actorId]);
    return id;
  };
  h.operators.producer = await seedOperator(h.tenantId, h.actorId, 'Fictional Producer GmbH', 'DE', ['manufacturer']);
  h.operators.importer = await seedOperator(h.tenantId, h.actorId, 'Fictional Importer BV', 'NL', ['importer']);
  h.operators.distributor = await seedOperator(h.tenantId, h.actorId, 'Fictional Distributor SA', 'FR', ['distributor']);

  const otherToken = `opp_test_${randomUUID().replaceAll('-', '')}`;
  h.other = { tenantId: randomUUID(), actorId: randomUUID(), token: otherToken };
  await h.admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [h.other.tenantId, `other-${randomUUID().slice(0, 8)}`, 'Other tenant (fictional)', 'Synthetic.']);
  await h.admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'other admin','tenant_admin',NULL,$3)`, [h.other.tenantId, h.other.actorId, tokenHash(otherToken)]);
  await h.admin(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'OTHER-SUP','Other supplier')`, [h.other.tenantId]);
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'OTHER-PKG','Other packaging','sales','DE','OTHER-SUP')`, [h.other.tenantId]);
  h.other.operatorA = await seedOperator(h.other.tenantId, h.other.actorId, 'Other producer', 'DE', ['manufacturer']);
  h.other.operatorB = await seedOperator(h.other.tenantId, h.other.actorId, 'Other importer', 'DE', ['importer']);

  h.raw = (path, { method = 'GET', as = 'compliance_manager', token, body, headers = {} } = {}) =>
    fetch(`${h.baseUrl}${path}`, { method, headers: { ...(as === null && token === undefined ? {} : { authorization: `Bearer ${token ?? h.identities[as].token}` }), ...headers }, body }); // `as: null` sends no credential (the public routes)
  h.json = async (path, options = {}) => {
    const response = await h.raw(path, { ...options, body: options.body === undefined ? undefined : JSON.stringify(options.body), headers: { 'content-type': 'application/json', ...(options.headers ?? {}) } });
    return { status: response.status, body: await response.json() };
  };
  h.client = clientOf(h);
  // A CSV of one register through the unified import (`kind=register:<key>`); `dryRun` validates, otherwise the file is applied.
  h.importCsv = (register, text, { key, dryRun = false, as = 'compliance_manager', token, lang } = {}) => importRegister(h.client, register, text, { key, dryRun, as, token, lang });
  h.stop = async () => {
    h.server?.closeAllConnections?.();
    await new Promise((done) => h.server?.close(done));
    await h.pool?.end();
    await h.supplierAccessPool?.end();
    await h.staffAccessPool?.end();
    await h.database?.stop();
    await rm(h.storageRoot, { recursive: true, force: true });
  };
  return h;
}

// A tiny CSV reader for assertions on exports (the product's reader is the thing under test elsewhere).
export function splitCsv(text) {
  const rows = [];
  let row = []; let field = ''; let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index += 1; } else if (char === '"') quoted = false; else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; } else if (char === '\n') { row.push(field.replace(/\r$/u, '')); rows.push(row); row = []; field = ''; } else field += char;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
