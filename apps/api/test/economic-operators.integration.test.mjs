// Economic operators of Regulation (EU) 2025/40 (migration 045): the parties, the roles they hold, the mandate of
// an authorised representative, the packaging each is linked to, and the chain of supply that Article 22 asks an
// operator to produce on request.
//
// The shape of this file follows the claim being made. A model that records who the importer is has to show
// four things the schema alone cannot: that a role outside the six is refused, that a party which must be
// reachable by post cannot be recorded without an address, that one tenant cannot see or reference another's
// parties, and that a caller without the permission is refused. Each has a negative control here, and where a
// refusal exists in two places (the application and the database) both are exercised, because a rule that only
// the application enforces is a rule the next writer can bypass.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let tenantId;
let identities;
let other; // a second tenant, seeded directly: the product supports one tenant per deployment, so isolation is a database property to prove here
const storageRoot = resolve('.runtime-test', `operators-${randomUUID()}`);
const ids = {};

async function call(path, { method = 'GET', as = 'packaging_editor', token, body, raw } = {}) {
  const bearer = token ?? identities[as].token;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  return { status: response.status, body: await response.json() };
}

const line = (componentId) => ({ componentId, quantity: 1, unit: 'piece' });
const base = { packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40 };
const packagingRow = (id, overrides = {}) => ({ id, name: id, ...base, bom: { id: `BOM-${id}`, version: 1, lines: [line('CMP-A')] }, ...overrides });
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }, { id: 'SUP-2', name: 'Fictional second supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
  packaging: [
    packagingRow('PKG-SINGLE', { reusable: false }),
    packagingRow('PKG-REUSABLE', { reusable: true }),
    packagingRow('PKG-UNSTATED'),
    packagingRow('PKG-DISPOSABLE', { reusable: false }),
  ],
};

const address = (overrides = {}) => ({ line: 'Musterstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE', ...overrides });

async function createOperator(body, as = 'packaging_editor') {
  const created = await call('/v2/economic-operators', { method: 'POST', as, body });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body;
}

async function assignRole(operatorId, body, as = 'packaging_editor') {
  return call(`/v2/economic-operators/${operatorId}/roles`, { method: 'POST', as, body });
}

before(async () => {
  database = await startTestDatabase('api-economic-operators');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  // The real limiter on the real rule names, with the write budget raised: this file performs well over sixty
  // writes in a few seconds, which is the intended behaviour of the 60-a-minute interactive limit. Keeping the
  // real limiter means a route that named an unknown rule would still fail at registration.
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `bootstrap-${randomUUID()}-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  tenantId = bootstrapped.tenantId;
  identities = bootstrapped.identities;
  // The import route reads a raw body and wants an idempotency key, so it does not go through `call`.
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'operators-catalogue' },
    // catalogueV2 states `reusable` for every row; a packaging whose reusability is NOT stated (PKG-UNSTATED) has to leave the field out.
    body: JSON.stringify((() => { const document = catalogueV2(catalogue); document.packaging.forEach((row, index) => { if (!Object.hasOwn(catalogue.packaging[index], 'reusable')) delete row.reusable; }); return document; })()),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));

  // A second tenant, directly. Everything it holds is invisible to the first through row-level security alone.
  other = { tenantId: randomUUID(), actorId: randomUUID(), token: `other-tenant-${randomUUID()}` };
  await database.admin.query('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [other.tenantId, `other-${randomUUID().slice(0, 8)}`, 'Other tenant (fictional)', 'Synthetic.']);
  await database.admin.query(
    `INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'other admin','tenant_admin',NULL,$3)`,
    [other.tenantId, other.actorId, tokenHash(other.token)],
  );
  await database.admin.query(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'OTHER-SUP','Other supplier')`, [other.tenantId]);
  await database.admin.query(
    `INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'OTHER-PKG','Other packaging','sales','DE','OTHER-SUP')`,
    [other.tenantId],
  );
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------
// The schema

test('every new table forces row-level security and the runtime role can only read and insert', async () => {
  const tables = ['economic_operators', 'economic_operator_roles', 'authorised_representative_mandates', 'packaging_operators', 'packaging_chain_of_custody'];
  for (const table of tables) {
    const flags = (await database.admin.query('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1', [table])).rows[0];
    assert.deepEqual([flags.relrowsecurity, flags.relforcerowsecurity], [true, true], `${table} must enable and force row-level security`);
    const policy = await database.admin.query(`SELECT 1 FROM pg_policies WHERE tablename = $1 AND policyname = 'tenant_isolation'`, [table]);
    assert.equal(policy.rowCount, 1, `${table} has no tenant isolation policy`);
    const privileges = (await database.admin.query(
      `SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) AS held FROM information_schema.table_privileges WHERE grantee = 'openppwr_app' AND table_name = $1`, [table],
    )).rows[0].held;
    assert.equal(privileges, 'INSERT,SELECT', `${table}: the runtime role holds ${privileges}`);
    const tenantColumn = await database.admin.query(
      `SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = $1::regclass AND i.indisprimary AND a.attname = 'tenant_id'`, [table]);
    assert.equal(tenantColumn.rowCount, 1, `${table} must carry tenant_id in its primary key`);
    for (const principal of ['openppwr_worker', 'openppwr_auth', 'openppwr_maintenance', 'openppwr_rotation']) {
      const read = (await database.admin.query('SELECT has_table_privilege($1, $2, $3) AS ok', [principal, table, 'SELECT'])).rows[0].ok;
      assert.equal(read, false, `${principal} must not read ${table}`);
    }
  }
});

test('the runtime role cannot rewrite or remove a record, even in its own tenant', async () => {
  const operator = await createOperator({ legalName: 'Immutable Fictional GmbH', address: address() });
  for (const statement of [
    `UPDATE economic_operators SET legal_name = 'Altered' WHERE id = $1`,
    `DELETE FROM economic_operators WHERE id = $1`,
  ]) {
    await assert.rejects(
      withTenantTransaction(pool, { tenantId, actorId: identities.tenant_admin.id }, (client) => client.query(statement, [operator.id])),
      (error) => error.code === '42501',
      `expected permission denied for: ${statement}`,
    );
  }
});

// ---------------------------------------------------------------------------------------------------
// Operators

test('an operator is recorded with every identification field, and without a registry number', async () => {
  const manufacturer = await createOperator({
    legalName: 'Fictional Packaging GmbH',
    registeredTradeName: 'FictPack',
    trademark: 'FICTPACK(R)',
    address: address(),
    contactEmail: 'contact@fictpack.example',
    websiteUrl: 'https://fictpack.example/about',
    externalIdentifier: 'ERP:VENDOR-100',
    supplierId: 'SUP-1',
  });
  ids.manufacturer = manufacturer.id;
  assert.equal(manufacturer.legalName, 'Fictional Packaging GmbH');
  assert.deepEqual(manufacturer.address, { line: 'Musterstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE' });
  assert.equal(manufacturer.producerRegistry, null, 'the registry number is optional: the Article 44(14) format does not exist yet');
  assert.equal(manufacturer.supplierId, 'SUP-1');
  assert.deepEqual(manufacturer.roles, []);

  // A registry number travels with the country of its register, and is accepted in any shape.
  const registered = await createOperator({ legalName: 'Registered Fictional AB', address: address({ city: 'Stockholm', countryCode: 'SE' }), producerRegistryNumber: 'any format at all #1', producerRegistryCountry: 'se' });
  assert.deepEqual(registered.producerRegistry, { number: 'any format at all #1', country: 'SE' });
});

test('a registry number is nullable in the database and carries no format or uniqueness rule', async () => {
  const column = (await database.admin.query(
    `SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'economic_operators' AND column_name = 'producer_registry_number'`,
  )).rows[0];
  assert.deepEqual([column.is_nullable, column.column_default], ['YES', null]);
  // Two operators may carry the same number until a format exists to compare against.
  await createOperator({ legalName: 'Twin One AB', producerRegistryNumber: 'SAME-123', producerRegistryCountry: 'SE' });
  await createOperator({ legalName: 'Twin Two AB', producerRegistryNumber: 'SAME-123', producerRegistryCountry: 'SE' });
});

test('malformed operator input is refused with a stable code', async () => {
  const cases = [
    [{ legalName: 'X', surprise: 1 }, 'OPERATOR_FIELD_UNKNOWN'],
    [{}, 'OPERATOR_FIELD_REQUIRED'],
    [{ legalName: '   ' }, 'OPERATOR_FIELD_REQUIRED'],
    [{ legalName: 'X', address: { line: 'Street 1', countryCode: 'DE' } }, 'OPERATOR_ADDRESS_INCOMPLETE'],
    [{ legalName: 'X', address: { postalCode: '10115' } }, 'OPERATOR_ADDRESS_INCOMPLETE'],
    [{ legalName: 'X', address: address({ countryCode: 'GERMANY' }) }, 'OPERATOR_COUNTRY_INVALID'],
    [{ legalName: 'X', producerRegistryNumber: 'N-1' }, 'OPERATOR_REGISTRY_INCOMPLETE'],
    [{ legalName: 'X', contactEmail: 'not-an-address' }, 'OPERATOR_FIELD_INVALID'],
    [{ legalName: 'X', websiteUrl: 'javascript:alert(1)' }, 'OPERATOR_FIELD_INVALID'],
    [{ legalName: 'X', websiteUrl: 'https://user:secret@host.example/' }, 'OPERATOR_FIELD_INVALID'],
    [{ legalName: 'X\u202eevil' }, 'OPERATOR_FIELD_INVALID'],
    [{ legalName: 'x'.repeat(301) }, 'OPERATOR_FIELD_INVALID'],
    [{ legalName: 42 }, 'OPERATOR_FIELD_INVALID'],
    [{ legalName: 'X', supplierId: 'NO-SUCH-SUPPLIER' }, 'RESOURCE_NOT_FOUND'],
  ];
  for (const [body, code] of cases) {
    const result = await call('/v2/economic-operators', { method: 'POST', body });
    assert.equal(result.body.error?.code, code, `${JSON.stringify(body)} -> ${JSON.stringify(result.body)}`);
    assert.ok(result.status >= 400 && result.status < 500, `${JSON.stringify(body)} answered ${result.status}`);
  }
  const notAnObject = await call('/v2/economic-operators', { method: 'POST', raw: '[1,2]' });
  assert.equal(notAnObject.status, 400);
  assert.equal(notAnObject.body.error.code, 'REQUEST_BODY_INVALID');
});

test('the external identifier and the supplier link are unique within the tenant', async () => {
  const duplicate = await call('/v2/economic-operators', { method: 'POST', body: { legalName: 'Copy GmbH', externalIdentifier: 'ERP:VENDOR-100' } });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error.code, 'OPERATOR_EXTERNAL_IDENTIFIER_EXISTS');
  const sameSupplier = await call('/v2/economic-operators', { method: 'POST', body: { legalName: 'Copy GmbH', supplierId: 'SUP-1' } });
  assert.equal(sameSupplier.status, 409);
  assert.equal(sameSupplier.body.error.code, 'OPERATOR_SUPPLIER_ALREADY_LINKED');
});

// ---------------------------------------------------------------------------------------------------
// Roles

test('one operator holds several roles: an importer treated as the manufacturer holds both (Article 21)', async () => {
  const importer = await createOperator({ legalName: 'Fictional Import Sp. z o.o.', registeredTradeName: 'FictImport', address: address({ line: 'ul. Przykladowa 5', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL' }) });
  ids.importer = importer.id;
  const asImporter = await assignRole(importer.id, { role: 'importer' });
  assert.equal(asImporter.status, 201, JSON.stringify(asImporter.body));
  const both = await assignRole(importer.id, { role: 'manufacturer' });
  assert.equal(both.status, 201, JSON.stringify(both.body));
  assert.deepEqual(both.body.roles, ['importer', 'manufacturer']);

  const manufacturer = await assignRole(ids.manufacturer, { role: 'manufacturer' });
  assert.equal(manufacturer.status, 201, JSON.stringify(manufacturer.body));
  const asImporterToo = await assignRole(ids.manufacturer, { role: 'importer' });
  assert.equal(asImporterToo.status, 201, JSON.stringify(asImporterToo.body));

  const distributor = await createOperator({ legalName: 'Fictional Distribution Ltd' });
  ids.distributor = distributor.id;
  const asDistributor = await assignRole(distributor.id, { role: 'distributor' });
  assert.equal(asDistributor.status, 201, 'a distributor is not required to have an address');

  const second = await createOperator({ legalName: 'Second Fictional Maker SpA', address: address({ city: 'Milano', countryCode: 'IT' }) });
  ids.secondManufacturer = second.id;
  assert.equal((await assignRole(second.id, { role: 'manufacturer' })).status, 201);

  const filtered = await call('/v2/economic-operators?role=importer');
  assert.deepEqual(filtered.body.items.map((item) => item.legalName).sort(), ['Fictional Import Sp. z o.o.', 'Fictional Packaging GmbH']);
});

test('NEGATIVE: a role outside the closed set is refused by the application and by the database', async () => {
  const bad = await assignRole(ids.importer, { role: 'regulator' });
  assert.equal(bad.status, 422);
  assert.equal(bad.body.error.code, 'OPERATOR_ROLE_INVALID');
  for (const spelling of ['Manufacturer', 'MANUFACTURER', ' importer', '', null, 7, ['importer']]) {
    const result = await assignRole(ids.importer, { role: spelling });
    assert.ok([400, 422].includes(result.status), `${JSON.stringify(spelling)} answered ${result.status}`);
  }
  const missing = await assignRole(ids.importer, {});
  assert.equal(missing.body.error.code, 'OPERATOR_FIELD_REQUIRED');
  // The database is the boundary: a writer that skips the application still cannot invent a seventh role.
  await assert.rejects(
    database.admin.query(`INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,'regulator',$3)`, [tenantId, ids.distributor, randomUUID()]),
    (error) => error.code === '23514' && /role_check/u.test(error.message),
  );
  const held = await call('/v2/economic-operators?role=distributor');
  assert.deepEqual(held.body.items[0].roles, ['distributor'], 'the refused role was not recorded');
});

test('NEGATIVE: an importer without a postal address is refused by the application and by the database', async () => {
  const bare = await createOperator({ legalName: 'No Address Trading', contactEmail: 'info@noaddress.example' });
  ids.bare = bare.id;
  for (const role of ['importer', 'manufacturer']) {
    const refused = await assignRole(bare.id, { role });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, 'OPERATOR_ADDRESS_REQUIRED');
  }
  // Roles that do not require an address are still allowed.
  assert.equal((await assignRole(bare.id, { role: 'supplier' })).status, 201);
  assert.equal((await assignRole(bare.id, { role: 'fulfilment_service_provider' })).status, 201);
  // And around the application.
  await assert.rejects(
    database.admin.query(`INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,'importer',$3)`, [tenantId, bare.id, randomUUID()]),
    (error) => error.code === '23514' && /postal address/u.test(error.message),
  );
  const stored = await database.admin.query(`SELECT role FROM economic_operator_roles WHERE operator_id = $1 ORDER BY role`, [bare.id]);
  assert.deepEqual(stored.rows.map((row) => row.role), ['fulfilment_service_provider', 'supplier']);
});

test('assigning the same role twice is a conflict, not a duplicate', async () => {
  const again = await assignRole(ids.importer, { role: 'importer' });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'OPERATOR_ROLE_ALREADY_ASSIGNED');
});

// ---------------------------------------------------------------------------------------------------
// Article 17: the written mandate

test('NEGATIVE: an authorised representative without a mandate is refused by the application and by the database', async () => {
  const representative = await createOperator({ legalName: 'Fictional Representation SARL', address: address({ city: 'Lyon', countryCode: 'FR' }) });
  ids.representative = representative.id;
  const without = await assignRole(representative.id, { role: 'authorised_representative' });
  assert.equal(without.status, 422);
  assert.equal(without.body.error.code, 'OPERATOR_MANDATE_REQUIRED');
  const stored = await database.admin.query(`SELECT 1 FROM economic_operator_roles WHERE operator_id = $1`, [representative.id]);
  assert.equal(stored.rowCount, 0, 'the refused role left nothing behind');

  // Around the application: the role row alone cannot be committed. The check is deferred to the end of the
  // transaction so that the role and its mandate can be written together, which this connection does not do.
  const client = await database.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,'authorised_representative',$3)`, [tenantId, representative.id, randomUUID()]);
    await assert.rejects(client.query('COMMIT'), (error) => error.code === '23514' && /without a written mandate/u.test(error.message));
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
  assert.equal((await database.admin.query(`SELECT 1 FROM economic_operator_roles WHERE operator_id = $1`, [representative.id])).rowCount, 0);
});

test('an authorised representative is recorded together with its mandate', async () => {
  const mandate = { representedOperatorId: ids.manufacturer, scope: 'Keeps the declaration of conformity and the technical documentation available and answers market surveillance requests.', writtenMandateReference: 'MANDATE-2026-001 (signed 2026-01-05)', validFrom: '2026-01-01', validTo: '2026-12-31' };
  const recorded = await assignRole(ids.representative, { role: 'authorised_representative', mandate });
  assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
  assert.deepEqual(recorded.body.roles, ['authorised_representative']);
  assert.equal(recorded.body.mandates.length, 1);
  const stored = recorded.body.mandates[0];
  assert.equal(stored.representedOperatorId, ids.manufacturer);
  assert.equal(stored.representativeOperatorId, ids.representative);
  assert.equal(stored.validFrom, '2026-01-01');
  assert.equal(stored.validTo, '2026-12-31');
  assert.equal(stored.writtenMandateReference, 'MANDATE-2026-001 (signed 2026-01-05)');
  // The represented party sees the same mandate from its side.
  const manufacturer = (await call('/v2/economic-operators')).body.items.find((item) => item.id === ids.manufacturer);
  assert.equal(manufacturer.mandates.some((item) => item.id === stored.id), true);
});

test('NEGATIVE: a mandate must come from a manufacturer, from another party, and name a written document', async () => {
  const fresh = await createOperator({ legalName: 'Representative Two NV', address: address({ city: 'Amsterdam', countryCode: 'NL' }) });
  const mandate = (overrides) => ({ representedOperatorId: ids.manufacturer, scope: 'Documentation.', writtenMandateReference: 'MANDATE-2', validFrom: '2026-01-01', ...overrides });
  const cases = [
    [mandate({ representedOperatorId: ids.distributor }), 'OPERATOR_MANDATE_REPRESENTED_NOT_MANUFACTURER'],
    [mandate({ representedOperatorId: fresh.id }), 'OPERATOR_MANDATE_SELF'],
    [mandate({ representedOperatorId: randomUUID() }), 'RESOURCE_NOT_FOUND'],
    [mandate({ writtenMandateReference: '' }), 'OPERATOR_FIELD_REQUIRED'],
    [mandate({ excludesReservedTasks: 'false' }), 'OPERATOR_FIELD_INVALID'],
    [mandate({ scope: undefined }), 'OPERATOR_FIELD_REQUIRED'],
    [mandate({ validTo: '2025-12-31' }), 'OPERATOR_PERIOD_INVALID'],
    [mandate({ validFrom: '2026-02-30' }), 'OPERATOR_DATE_INVALID'],
    [mandate({ validFrom: undefined }), 'OPERATOR_FIELD_REQUIRED'],
    [mandate({ extra: true }), 'OPERATOR_FIELD_UNKNOWN'],
  ];
  for (const [body, code] of cases) {
    const result = await assignRole(fresh.id, { role: 'authorised_representative', mandate: body });
    assert.equal(result.body.error?.code, code, `${JSON.stringify(body)} -> ${JSON.stringify(result.body)}`);
  }
  assert.equal((await call('/v2/economic-operators')).body.items.find((item) => item.id === fresh.id).roles.length, 0, 'no refused attempt left a role behind');
  // A mandate is not meaningful on any other role.
  const misplaced = await assignRole(ids.distributor, { role: 'supplier', mandate: mandate({}) });
  assert.equal(misplaced.body.error.code, 'OPERATOR_MANDATE_NOT_APPLICABLE');
});

test('a representative may hold a further mandate for another manufacturer, and only a representative may', async () => {
  const body = { representedOperatorId: ids.secondManufacturer, scope: 'Same tasks for the second manufacturer.', writtenMandateReference: 'MANDATE-2026-002', validFrom: '2026-02-01', excludesReservedTasks: true };
  const added = await call(`/v2/economic-operators/${ids.representative}/mandates`, { method: 'POST', body });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.equal(added.body.mandates.length, 2);
  const duplicate = await call(`/v2/economic-operators/${ids.representative}/mandates`, { method: 'POST', body });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error.code, 'OPERATOR_MANDATE_EXISTS');
  const notRepresentative = await call(`/v2/economic-operators/${ids.distributor}/mandates`, { method: 'POST', body });
  assert.equal(notRepresentative.status, 422);
  assert.equal(notRepresentative.body.error.code, 'OPERATOR_ROLE_NOT_HELD');
  // The database says the same through the composite foreign keys, with no application involved.
  await assert.rejects(
    database.admin.query(
      `INSERT INTO authorised_representative_mandates (tenant_id,id,represented_operator_id,representative_operator_id,scope,written_mandate_reference,valid_from,created_by)
       VALUES ($1,$2,$3,$4,'x','x','2026-01-01',$5)`, [tenantId, randomUUID(), ids.distributor, ids.representative, randomUUID()]),
    (error) => error.code === '23503',
    'a mandate whose represented party is not a manufacturer must be refused by the foreign key',
  );
});

// ---------------------------------------------------------------------------------------------------
// Packaging links

test('a manufacturer link carries the Article 15(5) identification and the Article 15(6) location', async () => {
  const link = await call('/v2/packaging/PKG-SINGLE/operators', {
    method: 'POST',
    body: { operatorId: ids.manufacturer, role: 'manufacturer', validFrom: '2026-01-01', typeNumber: 'TYPE-001', batchNumber: 'B-2026-07', serialNumber: 'S-0001', manufacturerDetailsLocation: 'in_code' },
  });
  assert.equal(link.status, 201, JSON.stringify(link.body));
  assert.equal(link.body.operatorName, 'Fictional Packaging GmbH');
  assert.deepEqual(link.body.marking, { designationBasis: null, typeNumber: 'TYPE-001', batchNumber: 'B-2026-07', serialNumber: 'S-0001', manufacturerDetailsLocation: 'in_code' });
  const listed = await call('/v2/packaging/PKG-SINGLE/operators');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.items.length, 1);
  assert.equal(listed.body.items[0].validFrom, '2026-01-01');
  assert.equal(listed.body.items[0].validTo, null);

  const onPackaging = await call('/v2/packaging/PKG-REUSABLE/operators', { method: 'POST', body: { operatorId: ids.manufacturer, role: 'manufacturer', validFrom: '2026-01-01', manufacturerDetailsLocation: 'on_packaging' } });
  assert.equal(onPackaging.status, 201);
  const elsewhere = await call('/v2/packaging/PKG-UNSTATED/operators', { method: 'POST', body: { operatorId: ids.manufacturer, role: 'manufacturer', validFrom: '2026-01-01', manufacturerDetailsLocation: 'on_the_moon' } });
  assert.equal(elsewhere.body.error.code, 'OPERATOR_FIELD_INVALID', 'the location is a closed set of two');
  // The statement of Article 17(2) is stored as made; a mandate recorded without it reads null, not false.
  const stated = (await database.admin.query(`SELECT written_mandate_reference AS ref, excludes_reserved_tasks AS value FROM authorised_representative_mandates WHERE tenant_id = $1`, [tenantId])).rows;
  assert.equal(stated.find((row) => row.ref === 'MANDATE-2026-002')?.value, true);
  assert.equal(stated.find((row) => row.ref.startsWith('MANDATE-2026-001'))?.value, null);
});

test('NEGATIVE: a link is refused for a role the operator does not hold, a marking on another role, and an unfounded basis', async () => {
  const link = (overrides) => call('/v2/packaging/PKG-UNSTATED/operators', { method: 'POST', body: { operatorId: ids.distributor, role: 'distributor', validFrom: '2026-03-01', ...overrides } });
  const cases = [
    [{ role: 'importer' }, 'OPERATOR_ROLE_NOT_HELD'],
    [{ typeNumber: 'TYPE-9' }, 'PACKAGING_OPERATOR_FIELD_NOT_APPLICABLE'],
    [{ manufacturerDetailsLocation: 'in_code' }, 'PACKAGING_OPERATOR_FIELD_NOT_APPLICABLE'],
    [{ importerDetailsLocation: 'on_packaging' }, 'PACKAGING_OPERATOR_IMPORTER_FIELD_NOT_APPLICABLE'],
    [{ importerDetailsLocation: 'in_code' }, 'OPERATOR_FIELD_INVALID'],
    [{ operatorId: ids.secondManufacturer, role: 'manufacturer', designationBasis: 'modification' }, 'PACKAGING_DESIGNATION_BASIS_UNSUPPORTED'],
    [{ operatorId: randomUUID() }, 'RESOURCE_NOT_FOUND'],
    [{ operatorId: 'not-an-id' }, 'OPERATOR_ID_INVALID'],
    [{ role: 'regulator' }, 'OPERATOR_ROLE_INVALID'],
    [{ validFrom: '2026-03-01', validTo: '2026-02-01' }, 'OPERATOR_PERIOD_INVALID'],
    [{ validFrom: undefined }, 'OPERATOR_FIELD_REQUIRED'],
  ];
  for (const [overrides, code] of cases) {
    const result = await link(overrides);
    assert.equal(result.body.error?.code, code, `${JSON.stringify(overrides)} -> ${JSON.stringify(result.body)}`);
  }
  const unknownPackaging = await call('/v2/packaging/NO-SUCH-PACKAGING/operators', { method: 'POST', body: { operatorId: ids.distributor, role: 'distributor', validFrom: '2026-03-01' } });
  assert.equal(unknownPackaging.status, 404);
  const none = await call('/v2/packaging/PKG-UNSTATED/operators');
  assert.equal(none.body.items.length, 0, 'no refused link was recorded');
});

test('an importer treated as the manufacturer declares why (Article 21), and a repeated link is a conflict', async () => {
  const body = { operatorId: ids.importer, role: 'manufacturer', validFrom: '2026-02-01', designationBasis: 'own_name_or_trademark', typeNumber: 'OWN-BRAND-1', manufacturerDetailsLocation: 'on_packaging' };
  const recorded = await call('/v2/packaging/PKG-REUSABLE/operators', { method: 'POST', body });
  assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
  assert.equal(recorded.body.marking.designationBasis, 'own_name_or_trademark');
  const repeated = await call('/v2/packaging/PKG-REUSABLE/operators', { method: 'POST', body });
  assert.equal(repeated.status, 409);
  assert.equal(repeated.body.error.code, 'PACKAGING_OPERATOR_EXISTS');
  const both = await call('/v2/packaging/PKG-REUSABLE/operators?role=manufacturer');
  assert.equal(both.body.items.length, 2, 'a contract manufacturer and the brand owner are both recorded; whether that is acceptable is a rule-package finding');
});

test('NEGATIVE: an authorised representative is linked only while a mandate from the packaging manufacturer covers the period', async () => {
  const link = (packagingId, overrides) => call(`/v2/packaging/${packagingId}/operators`, { method: 'POST', body: { operatorId: ids.representative, role: 'authorised_representative', validFrom: '2026-03-01', validTo: '2026-12-31', ...overrides } });
  // No manufacturer is linked to this packaging at all.
  const nobody = await link('PKG-UNSTATED', {});
  assert.equal(nobody.status, 422);
  assert.equal(nobody.body.error.code, 'PACKAGING_MANUFACTURER_REQUIRED');
  // The mandate ends on 2026-12-31; an open-ended link outlives it.
  const openEnded = await link('PKG-SINGLE', { validTo: undefined });
  assert.equal(openEnded.body.error?.code, 'PACKAGING_MANDATE_NOT_COVERING', JSON.stringify(openEnded.body));
  // Starts before the mandate does.
  const early = await link('PKG-SINGLE', { validFrom: '2025-06-01' });
  assert.equal(early.body.error?.code, 'PACKAGING_MANDATE_NOT_COVERING', JSON.stringify(early.body));
  // The mandate is from the first manufacturer; this packaging's manufacturer is the importer-as-manufacturer and the first one.
  const covered = await link('PKG-SINGLE', {});
  assert.equal(covered.status, 201, JSON.stringify(covered.body));
  assert.equal(covered.body.role, 'authorised_representative');

  // Around the application: the same rule is a trigger.
  await assert.rejects(
    database.admin.query(
      `INSERT INTO packaging_operators (tenant_id,id,packaging_id,operator_id,role,valid_from,created_by) VALUES ($1,$2,'PKG-SINGLE',$3,'authorised_representative','2027-06-01',$4)`,
      [tenantId, randomUUID(), ids.representative, randomUUID()]),
    (error) => error.code === '23514' && /no_mandate/u.test(error.message),
  );
});

test('the marking columns exist for the manufacturer only, in the database as well', async () => {
  await assert.rejects(
    database.admin.query(
      `INSERT INTO packaging_operators (tenant_id,id,packaging_id,operator_id,role,valid_from,type_number,created_by) VALUES ($1,$2,'PKG-SINGLE',$3,'distributor','2026-04-01','TYPE-X',$4)`,
      [tenantId, randomUUID(), ids.distributor, randomUUID()]),
    (error) => error.code === '23514' && /marking_is_the_manufacturers/u.test(error.message),
  );
});

// ---------------------------------------------------------------------------------------------------
// Article 22

test('the chain of custody answers "from whom" and "to whom" for an operator, and derives the retention period', async () => {
  const first = await call('/v2/packaging/PKG-REUSABLE/chain-of-custody', { method: 'POST', body: { fromOperatorId: ids.manufacturer, toOperatorId: ids.importer, transferredOn: '2026-03-01', documentReference: 'DN-0001' } });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.fromOperatorName, 'Fictional Packaging GmbH');
  assert.deepEqual(first.body.retention, { years: 10, basis: 'packaging_reusable' });
  const second = await call('/v2/packaging/PKG-REUSABLE/chain-of-custody', { method: 'POST', body: { fromOperatorId: ids.importer, toOperatorId: ids.distributor, transferredOn: '2026-03-15', documentReference: 'DN-0002' } });
  assert.equal(second.status, 201, JSON.stringify(second.body));

  const whole = await call('/v2/packaging/PKG-REUSABLE/chain-of-custody');
  assert.deepEqual(whole.body.items.map((item) => item.documentReference), ['DN-0001', 'DN-0002']);
  assert.equal(whole.body.acquiredFrom, undefined, 'the operator view appears only when an operator is asked about');

  const importerView = await call(`/v2/packaging/PKG-REUSABLE/chain-of-custody?operatorId=${ids.importer}`);
  assert.deepEqual(importerView.body.acquiredFrom.map((item) => item.fromOperatorName), ['Fictional Packaging GmbH']);
  assert.deepEqual(importerView.body.suppliedTo.map((item) => item.toOperatorName), ['Fictional Distribution Ltd']);
  const distributorView = await call(`/v2/packaging/PKG-REUSABLE/chain-of-custody?operatorId=${ids.distributor}`);
  assert.equal(distributorView.body.acquiredFrom.length, 1);
  assert.equal(distributorView.body.suppliedTo.length, 0);

  // Single-use packaging: five years. Reusable not stated: unknown, and the response says so rather than choosing.
  const single = await call('/v2/packaging/PKG-SINGLE/chain-of-custody');
  assert.deepEqual(single.body.retention, { years: 5, basis: 'packaging_not_reusable' });
  const unstated = await call('/v2/packaging/PKG-UNSTATED/chain-of-custody');
  assert.deepEqual(unstated.body.retention, { years: null, basis: 'packaging_reusable_not_stated' });
});

test('NEGATIVE: a transfer needs two different, existing operators that hold a role, and is recorded once', async () => {
  const transfer = (overrides) => call('/v2/packaging/PKG-SINGLE/chain-of-custody', { method: 'POST', body: { fromOperatorId: ids.manufacturer, toOperatorId: ids.importer, transferredOn: '2026-04-01', ...overrides } });
  const roleless = await createOperator({ legalName: 'Roleless Fictional Ltd' });
  const cases = [
    [{ toOperatorId: ids.manufacturer }, 'CUSTODY_PARTIES_IDENTICAL'],
    [{ toOperatorId: randomUUID() }, 'RESOURCE_NOT_FOUND'],
    [{ toOperatorId: roleless.id }, 'CUSTODY_OPERATOR_WITHOUT_ROLE'],
    [{ transferredOn: 'yesterday' }, 'OPERATOR_DATE_INVALID'],
    [{ transferredOn: '1999-12-31' }, 'OPERATOR_DATE_INVALID'],
    [{ transferredOn: undefined }, 'OPERATOR_FIELD_REQUIRED'],
    [{ fromOperatorId: 'x' }, 'OPERATOR_ID_INVALID'],
    [{ documentReference: 'x'.repeat(201) }, 'OPERATOR_FIELD_INVALID'],
  ];
  for (const [overrides, code] of cases) {
    const result = await transfer(overrides);
    assert.equal(result.body.error?.code, code, `${JSON.stringify(overrides)} -> ${JSON.stringify(result.body)}`);
  }
  assert.equal((await transfer({})).status, 201);
  const again = await transfer({});
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'CUSTODY_TRANSFER_EXISTS');
  // Two deliveries on one day under two delivery notes are two transfers.
  assert.equal((await transfer({ documentReference: 'DN-SECOND' })).status, 201);
  const unknown = await call('/v2/packaging/NO-SUCH-PACKAGING/chain-of-custody');
  assert.equal(unknown.status, 404);
  const badFilter = await call('/v2/packaging/PKG-SINGLE/chain-of-custody?operatorId=nope');
  assert.equal(badFilter.body.error.code, 'OPERATOR_ID_INVALID');
});

// ---------------------------------------------------------------------------------------------------
// Isolation, permissions, audit

test('NEGATIVE: an operator of another tenant is invisible, unreachable and cannot be referenced', async () => {
  const foreign = await call('/v2/economic-operators', { method: 'POST', token: other.token, body: { legalName: 'Foreign Fictional Inc.', address: address({ line: '1 Main St', city: 'Dublin', countryCode: 'IE', postalCode: 'D01' }) } });
  assert.equal(foreign.status, 201, JSON.stringify(foreign.body));
  const foreignId = foreign.body.id;
  assert.equal((await call(`/v2/economic-operators/${foreignId}/roles`, { method: 'POST', token: other.token, body: { role: 'importer' } })).status, 201);

  // Not in the list, whatever the filter.
  const listed = await call('/v2/economic-operators?limit=500');
  assert.equal(listed.body.items.some((item) => item.id === foreignId), false);
  assert.equal((await call('/v2/economic-operators?role=importer&limit=500')).body.items.some((item) => item.id === foreignId), false);
  // Its own tenant sees it, and sees none of ours.
  const mine = await call('/v2/economic-operators', { token: other.token });
  assert.deepEqual(mine.body.items.map((item) => item.legalName), ['Foreign Fictional Inc.']);

  // Not reachable by identifier, and refused exactly as an identifier that does not exist is.
  const absent = await assignRole(randomUUID(), { role: 'supplier' });
  const foreignRole = await assignRole(foreignId, { role: 'supplier' });
  assert.equal(foreignRole.status, 404);
  assert.deepEqual(foreignRole.body.error, absent.body.error, 'a foreign object and an absent one must be indistinguishable');
  assert.equal((await call(`/v2/economic-operators/${foreignId}/mandates`, { method: 'POST', body: { representedOperatorId: ids.manufacturer, scope: 'x', writtenMandateReference: 'x', validFrom: '2026-01-01' } })).status, 404);

  // Not referenceable from our packaging, in either direction of a transfer, as a mandate party or as a link.
  assert.equal((await call('/v2/packaging/PKG-SINGLE/operators', { method: 'POST', body: { operatorId: foreignId, role: 'importer', validFrom: '2026-01-01' } })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-SINGLE/chain-of-custody', { method: 'POST', body: { fromOperatorId: foreignId, toOperatorId: ids.importer, transferredOn: '2026-05-01' } })).status, 404);
  assert.equal((await call('/v2/packaging/PKG-SINGLE/chain-of-custody', { method: 'POST', body: { fromOperatorId: ids.importer, toOperatorId: foreignId, transferredOn: '2026-05-01' } })).status, 404);
  const asRepresentative = await assignRole(ids.secondManufacturer, { role: 'importer' });
  assert.equal(asRepresentative.status, 201);
  assert.equal((await call(`/v2/economic-operators/${ids.representative}/mandates`, { method: 'POST', body: { representedOperatorId: foreignId, scope: 'x', writtenMandateReference: 'x', validFrom: '2026-01-01' } })).status, 404);

  // The other tenant's packaging is ours to neither read nor write.
  assert.equal((await call('/v2/packaging/OTHER-PKG/operators')).status, 404);
  assert.equal((await call('/v2/packaging/OTHER-PKG/chain-of-custody')).status, 404);
  assert.equal((await call('/v2/packaging/PKG-SINGLE/operators', { token: other.token })).status, 404);

  // And the database says so on its own, to the runtime role, with the tenant setting of the first tenant.
  const asFirstTenant = { tenantId, actorId: identities.tenant_admin.id };
  const visible = await withTenantTransaction(pool, asFirstTenant, (client) => client.query('SELECT count(*)::int AS total FROM economic_operators WHERE id = $1', [foreignId]));
  assert.equal(visible.rows[0].total, 0);
  const everything = await withTenantTransaction(pool, asFirstTenant, (client) => client.query('SELECT count(DISTINCT tenant_id)::int AS tenants FROM economic_operators'));
  assert.equal(everything.rows[0].tenants, 1, 'one tenant is visible in the whole table');
  await assert.rejects(
    withTenantTransaction(pool, asFirstTenant, (client) => client.query(
      `INSERT INTO economic_operators (tenant_id,id,legal_name,created_by) VALUES ($1,$2,'Smuggled',$3)`, [other.tenantId, randomUUID(), identities.tenant_admin.id])),
    (error) => error.code === '42501',
    'writing a row for another tenant must violate the policy',
  );
  const confirmed = await database.admin.query(`SELECT 1 FROM economic_operators WHERE legal_name = 'Smuggled'`);
  assert.equal(confirmed.rowCount, 0);
});

test('NEGATIVE: a caller without the permission is refused, and authentication is required', async () => {
  const operatorBody = { legalName: 'Unauthorised Fictional Ltd' };
  const linkBody = { operatorId: ids.distributor, role: 'distributor', validFrom: '2026-06-01' };
  const transferBody = { fromOperatorId: ids.manufacturer, toOperatorId: ids.importer, transferredOn: '2026-06-01' };
  for (const as of ['read_only_auditor', 'evidence_contributor', 'evidence_reviewer', 'supplier_user', 'service_account']) {
    for (const [path, body] of [
      ['/v2/economic-operators', operatorBody],
      [`/v2/economic-operators/${ids.importer}/roles`, { role: 'supplier' }],
      [`/v2/economic-operators/${ids.representative}/mandates`, { representedOperatorId: ids.secondManufacturer, scope: 'x', writtenMandateReference: 'x', validFrom: '2026-09-01' }],
      ['/v2/packaging/PKG-UNSTATED/operators', linkBody],
      ['/v2/packaging/PKG-UNSTATED/chain-of-custody', transferBody],
    ]) {
      const refused = await call(path, { method: 'POST', as, body });
      assert.equal(refused.status, 404, `${as} POST ${path} answered ${refused.status}`);
      assert.equal(refused.body.error.code, 'RESOURCE_NOT_FOUND');
    }
  }
  // Nothing was written by any of them.
  assert.equal((await database.admin.query(`SELECT 1 FROM economic_operators WHERE legal_name = 'Unauthorised Fictional Ltd'`)).rowCount, 0);
  assert.equal((await call('/v2/packaging/PKG-UNSTATED/operators')).body.items.length, 0);

  // A supplier holds `read-own`, not `read`: who supplied whom is not its to see.
  for (const path of ['/v2/economic-operators', '/v2/packaging/PKG-SINGLE/operators', '/v2/packaging/PKG-SINGLE/chain-of-custody']) {
    assert.equal((await call(path, { as: 'supplier_user' })).status, 404, `supplier_user read ${path}`);
  }
  // Roles that can write can also read; an auditor can read and cannot write.
  for (const as of ['read_only_auditor', 'compliance_manager', 'tenant_admin', 'service_account']) {
    assert.equal((await call('/v2/economic-operators', { as })).status, 200, `${as} should read`);
  }
  for (const as of ['tenant_admin', 'compliance_manager', 'packaging_editor']) {
    const accepted = await call('/v2/economic-operators', { method: 'POST', as, body: { legalName: `Written by ${as}` } });
    assert.equal(accepted.status, 201, `${as} should write`);
  }

  const anonymous = await fetch(`${baseUrl}/v2/economic-operators`);
  assert.equal(anonymous.status, 401);
  const forged = await call('/v2/economic-operators', { token: 'not-a-token' });
  assert.equal(forged.status, 401);
});

test('malformed identifiers in the path refuse as an ordinary not-found, and pagination is bounded', async () => {
  for (const path of ['/v2/economic-operators/not-a-uuid/roles', '/v2/economic-operators/not-a-uuid/mandates']) {
    assert.equal((await call(path, { method: 'POST', body: { role: 'supplier' } })).status, 404, path);
  }
  assert.equal((await call(`/v2/packaging/${encodeURIComponent('bad\u0007id')}/operators`)).status, 404);
  assert.equal((await call(`/v2/packaging/${'x'.repeat(300)}/chain-of-custody`)).status, 404);
  assert.equal((await call('/v2/economic-operators?limit=0')).body.error.code, 'PAGINATION_INVALID');
  assert.equal((await call('/v2/economic-operators?role=regulator')).body.error.code, 'OPERATOR_ROLE_INVALID');
  // /v2 pages by cursor: `offset` is no parameter of the route (a strict query is a 400) and `hasMore` is a `nextCursor` that is not null.
  assert.equal((await call('/v2/economic-operators?limit=2&offset=0')).status, 400);
  const page = await call('/v2/economic-operators?limit=2');
  assert.equal(page.body.items.length, 2);
  assert.ok(page.body.nextCursor, 'a further page exists');
  const next = await call(`/v2/economic-operators?limit=2&cursor=${encodeURIComponent(page.body.nextCursor)}`);
  assert.equal(next.status, 200);
  assert.ok(next.body.items.every((item) => !page.body.items.some((seen) => seen.id === item.id)), 'the next page repeats nothing');
});

test('every act is in the audit chain, without personal data, and the chain still verifies', async () => {
  const actions = (await database.admin.query(
    `SELECT action, count(*)::int AS total FROM audit_events WHERE tenant_id = $1 AND (action LIKE 'economic_operator.%' OR action LIKE 'packaging.operator_linked' OR action LIKE 'packaging.custody_recorded') GROUP BY action`, [tenantId],
  )).rows;
  const byAction = Object.fromEntries(actions.map((row) => [row.action, row.total]));
  for (const action of ['economic_operator.created', 'economic_operator.role_assigned', 'economic_operator.mandate_recorded', 'packaging.operator_linked', 'packaging.custody_recorded']) {
    assert.ok(byAction[action] > 0, `${action} was never recorded`);
  }
  // The chain is immutable, so it must not hold what cannot be erased: no operator name, address or e-mail.
  const payloads = (await database.admin.query(
    `SELECT payload::text AS text FROM audit_events WHERE tenant_id = $1 AND (action LIKE 'economic_operator.%' OR action LIKE 'packaging.%')`, [tenantId],
  )).rows.map((row) => row.text).join('\n');
  for (const personal of ['Fictional Packaging GmbH', 'Musterstrasse', 'contact@fictpack.example', 'Fictional Import']) {
    assert.equal(payloads.includes(personal), false, `the audit chain holds "${personal}"`);
  }
  const verified = await call('/v2/audit/verify', { as: 'compliance_manager' });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.equal(verified.body.valid, true, JSON.stringify(verified.body));
});

test('deleting a packaging removes the links that describe it and nothing that does not', async () => {
  // This is what the demonstration reset does to packaging, so the new tables must not block it.
  const link = await call('/v2/packaging/PKG-DISPOSABLE/operators', { method: 'POST', body: { operatorId: ids.manufacturer, role: 'manufacturer', validFrom: '2026-01-01' } });
  assert.equal(link.status, 201, JSON.stringify(link.body));
  const transfer = await call('/v2/packaging/PKG-DISPOSABLE/chain-of-custody', { method: 'POST', body: { fromOperatorId: ids.manufacturer, toOperatorId: ids.importer, transferredOn: '2026-07-01' } });
  assert.equal(transfer.status, 201, JSON.stringify(transfer.body));
  const before = (await database.admin.query(`SELECT count(*)::int AS total FROM economic_operators WHERE tenant_id = $1`, [tenantId])).rows[0].total;
  // The reset's own order: what hangs off a packaging first (its bill of materials), then the packaging.
  await database.admin.query(`DELETE FROM bom_lines WHERE tenant_id = $1 AND bom_id IN (SELECT id FROM boms WHERE tenant_id = $1 AND packaging_id = 'PKG-DISPOSABLE')`, [tenantId]);
  await database.admin.query(`DELETE FROM boms WHERE tenant_id = $1 AND packaging_id = 'PKG-DISPOSABLE'`, [tenantId]);
  await database.admin.query(`DELETE FROM evidence_requirements WHERE tenant_id = $1 AND packaging_id = 'PKG-DISPOSABLE'`, [tenantId]);
  await database.admin.query(`DELETE FROM packaging WHERE tenant_id = $1 AND id = 'PKG-DISPOSABLE'`, [tenantId]);
  for (const table of ['packaging_operators', 'packaging_chain_of_custody']) {
    const left = await database.admin.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1 AND packaging_id = 'PKG-DISPOSABLE'`, [tenantId]);
    assert.equal(left.rowCount, 0, `${table} still describes a packaging that no longer exists`);
  }
  const after = (await database.admin.query(`SELECT count(*)::int AS total FROM economic_operators WHERE tenant_id = $1`, [tenantId])).rows[0].total;
  assert.equal(after, before, 'the operators themselves are not packaging data');
  const untouched = await database.admin.query(`SELECT 1 FROM packaging_operators WHERE tenant_id = $1 AND packaging_id = 'PKG-SINGLE'`, [tenantId]);
  assert.ok(untouched.rowCount > 0, 'links of other packaging are untouched');
});
