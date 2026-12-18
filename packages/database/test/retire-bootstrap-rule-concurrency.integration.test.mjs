// SPDX-License-Identifier: Apache-2.0
//
// Migration 044 and its rollback against a concurrent audit append.
//
// Both read the head of a tenant's audit chain and then insert an event after it. An append that commits
// between those two steps leaves two events with the same previous_hash and forks the chain. The append
// function serialises on the global advisory lock `openppwr-audit-chain` (migration 037); 044 and the rollback
// take the same lock. This test holds an uncommitted append open, starts the migration (or the rollback),
// proves it is waiting, commits the append, and then asks whether the chain still verifies.
//
// Control: the same sequence against a copy of the SQL with the lock statement removed forks the chain.

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "../src/migrate.mjs";
import { appendAudit, verifyAuditChain } from "../src/index.mjs";
import { startTestDatabase } from "../../../scripts/testing/embedded-postgres.mjs";
import { insertLegacyBootstrapRule } from "../../../apps/api/src/bootstrap-rule.mjs";

const { Client, Pool } = pg;
const here = dirname(fileURLToPath(import.meta.url));
const migrationDirectory = resolve(here, "../migrations");
const rollbackScript = resolve(
  here,
  "../../../docs/release/rollback/044_restore_bootstrap_rule.sql",
);
const LOCK_STATEMENT =
  "PERFORM pg_advisory_xact_lock(hashtext('openppwr-audit-chain'));";

let database;
let runtime;

async function installUpTo(limit) {
  const files = (await readdir(migrationDirectory))
    .filter((name) => /^\d+.*\.sql$/u.test(name))
    .sort();
  const client = new Client({ connectionString: database.adminUrl });
  await client.connect();
  try {
    await client.query(
      "CREATE TABLE IF NOT EXISTS openppwr_schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    for (const name of files) {
      if (Number(name.slice(0, 3)) > limit) continue;
      await client.query(
        await readFile(resolve(migrationDirectory, name), "utf8"),
      );
      await client.query(
        "INSERT INTO openppwr_schema_migrations (name) VALUES ($1)",
        [name],
      );
    }
  } finally {
    await client.end();
  }
}

async function seedTenant(slug) {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const token = createHash("sha256")
    .update(`${slug}-${tenantId}`)
    .digest("hex");
  await database.admin.query(
    "INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)",
    [tenantId, slug, `Tenant ${slug} (fictional)`, "Synthetic."],
  );
  await database.admin.query(
    `INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'test admin','tenant_admin',NULL,$3)`,
    [tenantId, actorId, token],
  );
  return { tenantId, actorId, token, slug };
}

async function open(tenant) {
  const client = await runtime.connect();
  await client.query("BEGIN");
  await client.query(
    `SELECT set_config('openppwr.tenant_id',$1,true), set_config('openppwr.actor_id',$2,true)`,
    [tenant.tenantId, tenant.actorId],
  );
  return client;
}

const append = (client, tenant, id) =>
  appendAudit(client, {
    action: "import.accepted",
    entityType: "import",
    entityId: id,
    payload: { id },
    actorCredential: tenant.token,
  });

async function verify(tenant) {
  const client = await open(tenant);
  try {
    return await verifyAuditChain(client);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

const settledWithin = (promise, milliseconds) =>
  Promise.race([
    promise.then(
      () => "settled",
      () => "settled",
    ),
    new Promise((done) => setTimeout(() => done("pending"), milliseconds)),
  ]);

// Runs `apply` while an uncommitted append is open on the tenant, commits the append, waits for `apply`.
async function concurrentlyWithAppend(tenant, apply) {
  const writer = await open(tenant);
  await append(writer, tenant, `concurrent-${randomUUID().slice(0, 6)}`);
  const running = apply();
  const state = await settledWithin(running, 1500);
  await writer.query("COMMIT");
  writer.release();
  await running;
  return state;
}

before(async () => {
  database = await startTestDatabase("database-retire-bootstrap-concurrency");
  await installUpTo(43);
  runtime = new Pool({ connectionString: database.runtimeUrl, max: 4 });
});

after(async () => {
  await runtime?.end();
  await database?.stop();
});

test("migration 044 waits for an in-flight audit append and leaves the chain valid", async () => {
  const tenant = await seedTenant(`t-concurrent-${randomUUID().slice(0, 6)}`);
  await insertLegacyBootstrapRule(database.admin, tenant.tenantId);
  for (const id of ["one", "two"]) {
    const c = await open(tenant);
    await append(c, tenant, id);
    await c.query("COMMIT");
    c.release();
  }

  const state = await concurrentlyWithAppend(tenant, () =>
    migrate(database.adminUrl),
  );
  assert.equal(
    state,
    "pending",
    "the migration must be waiting on the lock while the append is uncommitted",
  );

  const verified = await verify(tenant);
  assert.equal(verified.valid, true, JSON.stringify(verified));
  assert.equal(
    verified.count,
    4,
    "two events, the concurrent append, and the retirement",
  );
  const [{ withdrawn }] = (
    await database.admin.query(
      `SELECT count(*)::int AS withdrawn FROM rule_versions WHERE tenant_id=$1 AND lifecycle_status='withdrawn'`,
      [tenant.tenantId],
    )
  ).rows;
  assert.equal(withdrawn, 1);
});

test("the rollback script waits for an in-flight audit append and leaves the chain valid", async () => {
  const [row] = (
    await database.admin.query(
      `SELECT tenant_id FROM rule_bootstrap_retirements`,
    )
  ).rows;
  const tenant = (
    await database.admin.query(
      `SELECT t.id AS "tenantId", i.id AS "actorId", t.slug FROM tenants t JOIN identities i ON i.tenant_id=t.id WHERE t.id=$1`,
      [row.tenant_id],
    )
  ).rows[0];
  tenant.token = createHash("sha256")
    .update(`${tenant.slug}-${tenant.tenantId}`)
    .digest("hex");
  const script = await readFile(rollbackScript, "utf8");
  const before = (await verify(tenant)).count;

  const state = await concurrentlyWithAppend(tenant, () =>
    database.admin.query(script),
  );
  assert.equal(state, "pending");
  const verified = await verify(tenant);
  assert.equal(verified.valid, true, JSON.stringify(verified));
  assert.equal(
    verified.count,
    before + 2,
    "the concurrent append and the restoration event",
  );
});

test("control: without the lock the same sequence forks the chain", async () => {
  const tenant = await seedTenant(`t-nolock-${randomUUID().slice(0, 6)}`);
  await insertLegacyBootstrapRule(database.admin, tenant.tenantId);
  for (const id of ["one", "two"]) {
    const c = await open(tenant);
    await append(c, tenant, id);
    await c.query("COMMIT");
    c.release();
  }
  // Bring the rule back into the state 044 acts on, then run the rollback-shaped block without its lock.
  await database.admin.query(
    `UPDATE rule_versions SET lifecycle_status='draft' WHERE tenant_id=$1`,
    [tenant.tenantId],
  );
  await database.admin.query("DELETE FROM rule_bootstrap_retirements");
  const migrationSql = await readFile(
    resolve(
      migrationDirectory,
      (await readdir(migrationDirectory)).find((n) => n.startsWith("044")),
    ),
    "utf8",
  );
  assert.ok(
    migrationSql.includes(LOCK_STATEMENT),
    "the shipped migration must contain the lock",
  );
  const stripped = migrationSql
    .replace(
      /CREATE TABLE rule_bootstrap_retirements[\s\S]*?PRIMARY KEY \(tenant_id, rule_id, version\)\n\);/u,
      "",
    )
    .replace(
      /ALTER TABLE rule_bootstrap_retirements[\s\S]*?GRANT SELECT ON rule_bootstrap_retirements TO openppwr_app;/u,
      "",
    )
    .replace(LOCK_STATEMENT, "");
  assert.ok(!stripped.includes(LOCK_STATEMENT));

  const writer = await open(tenant);
  await append(writer, tenant, "racing");
  // Without the lock the block reads the committed head (before 'racing') and does not wait.
  const running = database.admin.query(stripped);
  const state = await settledWithin(running, 1500);
  await writer.query("COMMIT");
  writer.release();
  assert.equal(
    await running.then(
      () => "ok",
      (error) => error.message,
    ),
    "ok",
    "the lock-free block must itself run cleanly, otherwise the control proves nothing",
  );
  assert.equal(
    state,
    "settled",
    "without the lock nothing makes the block wait",
  );
  assert.equal((await verify(tenant)).valid, false, "and the chain forks");
});
