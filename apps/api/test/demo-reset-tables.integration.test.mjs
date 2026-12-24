// The demonstration reset must leave no row of the demonstration tenant behind in any table that holds tenant data, and
// must not touch the other tenant or the tables that stay on purpose. A table added by a later migration and forgotten by
// the reset fails here, not on the next demonstration. Migration 079 holds the function; this runs the same computation
// over the final schema. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/demo-reset-tables.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createPool } from '@openppwr/database';
import { startHarness } from './bulk-harness.mjs';

let h;
let maintenancePool;

// What the reset keeps on purpose: the audit chain, the installation (who may sign in, what this deployment is) and the
// regulatory content in force, and the survey templates with their questions: a published template is immutable by design (migration 101) and the reset
// does not bypass that guard; the requests, rounds and answers that use them go with the suppliers. Everything else that has a tenant_id column is cleared.
const STAYS = ['audit_events', 'auth_sessions', 'demo_users', 'deployment_metadata', 'identities', 'rule_bootstrap_retirements', 'rule_packages', 'rule_versions', 'survey_questions', 'survey_templates'];

before(async () => {
  h = await startHarness('api-demo-reset-tables');
  maintenancePool = createPool(h.database.maintenanceUrl);
  await h.database.declareDemonstrationDeployment();
  // The harness bootstraps through /v1/bootstrap; the installer's declaration that the tenant is the synthetic demonstration one is made here.
  await h.admin('UPDATE deployment_metadata SET tenant_id = $1, synthetic_tenant = true WHERE singleton', [h.tenantId]);
});
after(async () => { await maintenancePool?.end(); await h?.stop(); });

// Tables that have a tenant_id column, and what the reset leaves behind: not named in the function body and not reached
// from a named table through a cascading reference.
async function tablesLeftBehind() {
  const { rows } = await h.admin(
    `WITH RECURSIVE tenant_tables AS (
       SELECT c.oid, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
     ), body AS (SELECT prosrc FROM pg_proc WHERE proname = 'reset_openppwr_demo_tenant'),
     cleared AS (
       SELECT t.oid FROM tenant_tables t, body WHERE body.prosrc ~ ('DELETE FROM ' || t.relname || '[^a-z_]')
       UNION
       SELECT con.conrelid FROM cleared JOIN pg_constraint con ON con.confrelid = cleared.oid AND con.contype = 'f' AND con.confdeltype = 'c'
     )
     SELECT t.relname FROM tenant_tables t WHERE t.oid NOT IN (SELECT oid FROM cleared) ORDER BY 1`);
  return rows.map((row) => row.relname);
}

test('the reset clears every table that holds tenant data except the ones named as staying', async () => {
  assert.deepEqual(await tablesLeftBehind(), STAYS);
});

test('negative control: a table nobody taught the reset about is reported', async () => {
  await h.admin('CREATE TABLE zz_forgotten_register (tenant_id uuid NOT NULL REFERENCES tenants(id), note text)');
  try {
    assert.deepEqual(await tablesLeftBehind(), [...STAYS, 'zz_forgotten_register'].sort());
  } finally {
    await h.admin('DROP TABLE zz_forgotten_register');
  }
  assert.deepEqual(await tablesLeftBehind(), STAYS);
});

test('every table the reset names can be deleted from by the function owner', async () => {
  const body = (await h.admin(`SELECT prosrc FROM pg_proc WHERE proname = 'reset_openppwr_demo_tenant'`)).rows[0].prosrc;
  const named = [...body.matchAll(/DELETE FROM ([a-z_]+)/gu)].map((match) => match[1]);
  assert.ok(named.length > 30, 'the body names the tables it deletes from');
  for (const table of named) {
    const { rows } = await h.admin(`SELECT has_table_privilege('openppwr_security_owner', $1, 'DELETE') AS ok`, [table]);
    assert.equal(rows[0].ok, true, `${table}: the function owner cannot delete from it`);
  }
});

test('a reset removes the registers of 059-077, keeps the other tenant, the audit chain, identities and rules', async () => {
  const tenant = h.tenantId;
  const { other } = h;
  const actor = h.actorId;
  const id = () => randomUUID();

  // Rows in tables that do not cascade from packaging, for the demonstration tenant and, as the control, for the other one.
  const seed = async (tenantId, actorId, operatorId) => {
    const system = id();
    await h.admin(`INSERT INTO reuse_systems (tenant_id, id, system_name, system_operator_id, recorded_by) VALUES ($1,$2,'Deposit scheme',$3,$4)`, [tenantId, system, operatorId, actorId]);
    await h.admin(`INSERT INTO distribution_sites (tenant_id, id, operator_id, site_reference, country_code, stated_on, recorded_by) VALUES ($1,$2,$3,'SITE-1','DE','2026-01-01',$4)`, [tenantId, id(), operatorId, actorId]);
    await h.admin(`INSERT INTO bulk_import_runs (tenant_id, id, register, idempotency_key, checksum, total_rows, imported_rows, records, created_by) VALUES ($1,$2,'packaging-markets',$3,$4,1,1,'[]'::jsonb,$5)`, [tenantId, id(), `k-${id()}`, 'a'.repeat(64), actorId]);
    await h.admin(`INSERT INTO master_data_import_runs (tenant_id, id, idempotency_key, checksum, mode, summary, created_by) VALUES ($1,$2,$3,$4,'update','{}'::jsonb,$5)`, [tenantId, id(), `m-${id()}`, 'b'.repeat(64), actorId]);
  };
  await seed(tenant, actor, h.operators.producer);
  await seed(other.tenantId, other.actorId, other.operatorA);

  const count = async (table, tenantId) => (await h.admin(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [tenantId])).rows[0].n;
  const tables = ['economic_operators', 'economic_operator_roles', 'reuse_systems', 'distribution_sites', 'bulk_import_runs', 'master_data_import_runs', 'packaging', 'suppliers'];
  for (const table of tables) assert.ok(await count(table, tenant) > 0, `control: ${table} holds rows of the demonstration tenant before the reset`);
  const before = {
    other: Object.fromEntries(await Promise.all(tables.map(async (table) => [table, await count(table, other.tenantId)]))),
    identities: await count('identities', tenant),
    rules: await count('rule_versions', tenant),
    audit: await count('audit_events', tenant),
  };

  const client = await maintenancePool.connect();
  let result;
  try { result = (await client.query('SELECT * FROM reset_openppwr_demo_tenant()')).rows[0]; } finally { client.release(); }
  assert.equal(result.packaging_remaining, 0);
  assert.equal(result.demo_tenant_id, tenant);

  for (const table of tables) assert.equal(await count(table, tenant), 0, `${table} still holds rows of the demonstration tenant`);
  // Nothing of the other tenant moved, in any of these tables (each of which held rows of it).
  for (const table of tables.filter((name) => before.other[name] > 0)) assert.equal(await count(table, other.tenantId), before.other[table], `${table} of the other tenant`);
  assert.ok(before.other.reuse_systems > 0 && before.other.economic_operators > 0, 'control: the other tenant had rows to lose');
  assert.equal(await count('identities', tenant), before.identities, 'identities stay');
  assert.equal(await count('rule_versions', tenant), before.rules, 'the rules in force stay');
  assert.ok(await count('audit_events', tenant) >= before.audit, 'the audit chain is never shortened');
});

// The signal of GET /v1/demo/accounts, on the real database and the real principal: the maintenance role asks whether the reset can run, and gets exactly a boolean.
test('openppwr_demo_reset_available() agrees with the reset: true on a declared demonstration, false otherwise, and the request role cannot ask', async () => {
  const ask = async () => (await maintenancePool.query('SELECT openppwr_demo_reset_available() AS available')).rows[0];
  assert.deepEqual(await ask(), { available: true });
  const { demoResetAvailable } = await import('../src/app.mjs');
  assert.equal(await demoResetAvailable(maintenancePool), true);
  await h.admin(`UPDATE deployment_metadata SET deployment_mode = 'production' WHERE singleton`);
  try {
    assert.deepEqual(await ask(), { available: false });
    assert.equal(await demoResetAvailable(maintenancePool), false, 'the route says what the reset would do');
    await assert.rejects(maintenancePool.query('SELECT * FROM reset_openppwr_demo_tenant()'), (error) => error.code === 'P0002', 'control: the reset itself refuses');
  } finally {
    await h.admin(`UPDATE deployment_metadata SET deployment_mode = 'demo' WHERE singleton`);
  }
  await assert.rejects(h.pool.query('SELECT openppwr_demo_reset_available()'), (error) => error.code === '42501');
  assert.equal(await demoResetAvailable(h.pool), false, 'a pool without the privilege answers false and discloses nothing');
});
