// SPDX-License-Identifier: Apache-2.0
//
// Migration 044 on a database that already runs 1.1.0.
//
// Bootstrap up to 1.1.0 installed OPENPPWR-DEMO-RC, a single 30 % recycled-content threshold with no basis
// in Regulation (EU) 2025/40 Article 7(1). Migration 044 withdraws it where it is still exactly what
// bootstrap wrote, records what it did (reversibly), and writes the audit event into the tenant's chain.
//
// This file builds the state of a real 1.1.0 deployment (migrations 001-043, tenants, a rule, audit events),
// applies 044, and then asks four things, each with a control that can fail:
//
//   1. the unchanged rule is withdrawn (control: it was `draft` and in force before);
//   2. a rule the operator changed, approved or withdrew is NOT touched (controls: one per kind of change);
//   3. the audit chain of every tenant still verifies, including the event 044 wrote;
//   4. the rollback script restores the previous state and the chain still verifies.

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { migrate } from '../src/migrate.mjs';
import { appendAudit, verifyAuditChain } from '../src/index.mjs';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { insertLegacyBootstrapRule } from '../../../apps/api/src/bootstrap-rule.mjs';

const { Client, Pool } = pg;
const migrationDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../migrations');
const rollbackScript = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/release/rollback/044_restore_bootstrap_rule.sql');

let database;
let runtime;
const tenants = {};

async function installUpTo(limit) {
  const files = (await readdir(migrationDirectory)).filter((name) => /^\d+.*\.sql$/u.test(name)).sort();
  const client = new Client({ connectionString: database.adminUrl });
  await client.connect();
  try {
    await client.query('CREATE TABLE IF NOT EXISTS openppwr_schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const name of files) {
      if (Number(name.slice(0, 3)) > limit) continue;
      await client.query(await readFile(resolve(migrationDirectory, name), 'utf8'));
      await client.query('INSERT INTO openppwr_schema_migrations (name) VALUES ($1)', [name]);
    }
  } finally { await client.end(); }
}

async function seedTenant(slug) {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const token = createHash('sha256').update(`${slug}-${tenantId}`).digest('hex');
  await database.admin.query('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [tenantId, slug, `Tenant ${slug} (fictional)`, 'Synthetic.']);
  await database.admin.query(
    `INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'test admin','tenant_admin',NULL,$3)`,
    [tenantId, actorId, token]);
  return { tenantId, actorId, token, slug };
}

async function inTenant(tenant, operation) {
  const client = await runtime.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('openppwr.tenant_id',$1,true), set_config('openppwr.actor_id',$2,true)`, [tenant.tenantId, tenant.actorId]);
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

const writeEvent = (tenant, id) => inTenant(tenant, (client) => appendAudit(client, { action: 'import.accepted', entityType: 'import', entityId: id, payload: { id }, actorCredential: tenant.token }));
const verify = (tenant) => inTenant(tenant, (client) => verifyAuditChain(client));
const ruleState = async (tenant) => (await database.admin.query(
  `SELECT lifecycle_status, checks FROM rule_versions WHERE tenant_id=$1 AND rule_id='OPENPPWR-DEMO-RC'`, [tenant.tenantId])).rows[0] ?? null;

before(async () => {
  database = await startTestDatabase('database-retire-bootstrap-rule');
  await installUpTo(43);
  runtime = new Pool({ connectionString: database.runtimeUrl, max: 4 });

  // The state of a 1.1.0 deployment. Four tenants, because the rule is retired per tenant and the
  // interesting cases are the ones where it must not be.
  for (const name of ['unchanged', 'edited', 'approved', 'withdrawn-by-operator', 'no-rule']) tenants[name] = await seedTenant(`t-${name}-${randomUUID().slice(0, 6)}`);
  for (const name of ['unchanged', 'edited', 'approved', 'withdrawn-by-operator']) await insertLegacyBootstrapRule(database.admin, tenants[name].tenantId);
  // The operator changed what the rule says (threshold 35). Done as the owner: the runtime role cannot
  // rewrite rule content, which is what makes this a stand-in for "a deployment edited by hand".
  await database.admin.query(`UPDATE rule_versions SET checks = jsonb_set(checks, '{0,value}', '35') WHERE tenant_id=$1`, [tenants.edited.tenantId]);
  await database.admin.query(`UPDATE rule_versions SET lifecycle_status='approved' WHERE tenant_id=$1`, [tenants.approved.tenantId]);
  await database.admin.query(`UPDATE rule_versions SET lifecycle_status='withdrawn' WHERE tenant_id=$1`, [tenants['withdrawn-by-operator'].tenantId]);
  for (const tenant of Object.values(tenants)) for (const id of ['one', 'two']) await writeEvent(tenant, `${tenant.slug}-${id}`);

  // Controls on the starting state, so the assertions below cannot pass vacuously.
  assert.equal((await ruleState(tenants.unchanged)).lifecycle_status, 'draft');
  assert.equal((await ruleState(tenants.edited)).checks[0].value, 35);
  assert.equal((await ruleState(tenants.approved)).lifecycle_status, 'approved');
  assert.equal(await ruleState(tenants['no-rule']), null);
  for (const tenant of Object.values(tenants)) assert.equal((await verify(tenant)).valid, true, `starting chain of ${tenant.slug} must be valid`);

  await migrate(database.adminUrl);
});

after(async () => {
  await runtime?.end();
  await database?.stop();
});

test('the rule bootstrap wrote, left unchanged, is withdrawn', async () => {
  assert.equal((await ruleState(tenants.unchanged)).lifecycle_status, 'withdrawn');
  const [retirement] = (await database.admin.query(`SELECT * FROM rule_bootstrap_retirements WHERE tenant_id=$1`, [tenants.unchanged.tenantId])).rows;
  assert.equal(retirement.previous_lifecycle_status, 'draft');
  assert.equal(retirement.migration, '044');
  assert.equal(retirement.restored_at, null);
});

test('a rule the operator changed, approved or withdrew is left exactly as it was', async () => {
  assert.equal((await ruleState(tenants.edited)).lifecycle_status, 'draft', 'edited rule must stay in force');
  assert.equal((await ruleState(tenants.edited)).checks[0].value, 35);
  assert.equal((await ruleState(tenants.approved)).lifecycle_status, 'approved');
  assert.equal((await ruleState(tenants['withdrawn-by-operator'])).lifecycle_status, 'withdrawn');
  assert.equal(await ruleState(tenants['no-rule']), null, 'a tenant with no rule must not gain one');
  const retired = (await database.admin.query(`SELECT tenant_id FROM rule_bootstrap_retirements`)).rows.map((row) => row.tenant_id);
  assert.deepEqual(retired, [tenants.unchanged.tenantId], 'only the unchanged rule may be recorded as retired');
});

test('the audit chain of every tenant still verifies, and the retirement is in the chain of the tenant it concerns', async () => {
  for (const tenant of Object.values(tenants)) {
    const verified = await verify(tenant);
    assert.equal(verified.valid, true, `${tenant.slug}: ${JSON.stringify(verified)}`);
  }
  const unchanged = await verify(tenants.unchanged);
  assert.equal(unchanged.count, 3, 'two events written before the migration plus the retirement');
  const events = (await database.admin.query(`SELECT action, payload, hash_algorithm FROM audit_events WHERE tenant_id=$1 AND action='rule.retired_by_migration'`, [tenants.unchanged.tenantId])).rows;
  assert.equal(events.length, 1);
  assert.equal(events[0].hash_algorithm, 'sql-canonical-v2');
  assert.equal(events[0].payload.previousLifecycleStatus, 'draft');
  assert.equal(events[0].payload.servicePrincipal, 'openppwr_migration');
  for (const other of ['edited', 'approved', 'withdrawn-by-operator', 'no-rule']) {
    assert.equal((await verify(tenants[other])).count, 2, `${other} must not have received an event`);
  }
});

test('control: a tampered retirement event is reported by the verifier', async () => {
  // Proves the verification above can fail. Everything happens inside a transaction that is rolled back.
  const client = await database.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE audit_events DISABLE TRIGGER USER');
    await client.query(`UPDATE audit_events SET payload = payload || '{"tampered":true}'::jsonb WHERE tenant_id=$1 AND action='rule.retired_by_migration'`, [tenants.unchanged.tenantId]);
    await client.query('ALTER TABLE audit_events ENABLE TRIGGER USER');
    await client.query('SET LOCAL ROLE openppwr_app');
    await client.query(`SELECT set_config('openppwr.tenant_id',$1,true), set_config('openppwr.actor_id',$2,true)`, [tenants.unchanged.tenantId, tenants.unchanged.actorId]);
    assert.equal((await verifyAuditChain(client)).valid, false);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
  assert.equal((await verify(tenants.unchanged)).valid, true, 'the rollback must leave the chain intact');
});

test('the runtime role cannot rewrite what was retired, and can read it', async () => {
  const client = await runtime.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('openppwr.tenant_id',$1,true)`, [tenants.unchanged.tenantId]);
    assert.equal((await client.query('SELECT count(*)::int AS n FROM rule_bootstrap_retirements')).rows[0].n, 1);
    await client.query('SAVEPOINT s');
    await assert.rejects(client.query(`UPDATE rule_bootstrap_retirements SET previous_lifecycle_status='approved'`), /permission denied/u);
    await client.query('ROLLBACK TO SAVEPOINT s');
    await assert.rejects(client.query(`DELETE FROM rule_bootstrap_retirements`), /permission denied/u);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
});

test('the rollback script restores the rule, records it in the chain, and a second run changes nothing', async () => {
  const script = await readFile(rollbackScript, 'utf8');
  await database.admin.query(script);
  assert.equal((await ruleState(tenants.unchanged)).lifecycle_status, 'draft');
  assert.notEqual((await database.admin.query(`SELECT restored_at FROM rule_bootstrap_retirements WHERE tenant_id=$1`, [tenants.unchanged.tenantId])).rows[0].restored_at, null);
  const verified = await verify(tenants.unchanged);
  assert.equal(verified.valid, true, JSON.stringify(verified));
  assert.equal(verified.count, 4);
  await database.admin.query(script);
  assert.equal((await verify(tenants.unchanged)).count, 4, 'a second run must not write another event');
  assert.equal((await ruleState(tenants.edited)).lifecycle_status, 'draft');
});
