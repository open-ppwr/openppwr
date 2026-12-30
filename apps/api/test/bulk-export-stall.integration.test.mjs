// R2-01: an export to a client that does not read must hold neither a transaction nor the audit chain lock, must end by itself,
// and the number of exports in flight is bounded. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/bulk-export-stall.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createVerifiedContext } from '../src/app.mjs';
import { streamBulkExport } from '../src/bulk-export-service.mjs';
import { startHarness } from './bulk-harness.mjs';

let h;
before(async () => { h = await startHarness('api-bulk-export-stall'); });
after(async () => { await h?.stop(); });

const never = () => new Promise(() => {});
// A client that never reads, and the moment the export first waits for it. What the test claims holds from that moment, not after a fixed
// time: on a busy machine an export is still reading the database when a few hundred milliseconds have passed.
const stalledClient = () => {
  let waiting;
  const reached = new Promise((resolve) => { waiting = resolve; });
  return { reached, write: () => { waiting(); return never(); } };
};
const raceWithin = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('TIMEOUT'), ms))]);
const openTransactions = async () => Number((await h.database.admin.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state <> 'idle' AND pid <> pg_backend_pid() AND xact_start IS NOT NULL AND query NOT LIKE 'COMMIT%'`)).rows[0].n);

test('a client that never reads: the export ends by itself, holds no transaction, and other writes finish in normal time', async () => {
  const identity = await createVerifiedContext(h.pool, h.identities.read_only_auditor.token);
  const client = stalledClient();
  const stalled = streamBulkExport(h.pool, identity, 'assessments', { format: 'csv', write: client.write, writeTimeoutMs: 5000 }).catch((error) => error);

  // While the client is stuck: no transaction of the export is open, and the audit chain is free for another writer, of this
  // tenant and of another one.
  await client.reached;
  assert.equal(await openTransactions(), 0, 'the export holds no transaction while it waits for the client');
  const audited = await raceWithin(h.json('/v2/bulk/exports/assessments?format=csv&limit=1').catch(() => 'ok'), 3000);
  assert.notEqual(audited, 'TIMEOUT', 'another export (which appends an audit event) finishes while the first one is stuck');
  const ready = await raceWithin(fetch(`${h.baseUrl}/health/ready`), 3000);
  assert.notEqual(ready, 'TIMEOUT', '/health/ready answers while the export is stuck');
  assert.equal(ready.status, 200);

  const outcome = await stalled;
  assert.equal(outcome.code, 'BULK_EXPORT_CLIENT_TOO_SLOW', 'the stalled export is ended by its own time limit');
  assert.equal(await openTransactions(), 0);
});

test('the number of exports in flight is bounded, and a slot is released when an export ends', async () => {
  const identity = await createVerifiedContext(h.pool, h.identities.read_only_auditor.token);
  const client = stalledClient();
  const options = { format: 'csv', write: client.write, writeTimeoutMs: 1500, maxConcurrent: 1 };
  const first = streamBulkExport(h.pool, identity, 'assessments', options).catch((error) => error);
  await client.reached;
  const second = await streamBulkExport(h.pool, identity, 'assessments', options).catch((error) => error);
  assert.equal(second.code, 'BULK_EXPORT_BUSY');
  assert.equal(second.status, 429);
  assert.equal((await first).code, 'BULK_EXPORT_CLIENT_TOO_SLOW');
  // Positive twin: the slot is free again and an export that is read to the end succeeds.
  const chunks = [];
  const done = await streamBulkExport(h.pool, identity, 'assessments', { format: 'csv', write: async (text) => { chunks.push(text); }, maxConcurrent: 1 });
  assert.equal(done.rows, 0);
  assert.match(chunks.join(''), /packaging_id/u);
});

test('R2b-01: one supplier account that does not read cannot take the pool; staff, another account and another tenant still export', async () => {
  const { randomUUID } = await import('node:crypto');
  const { tokenHash } = await import('@openppwr/database');
  const supplierToken = `sup-${randomUUID()}`;
  await h.admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'slow supplier','supplier_user','SUP-1',$3)`, [h.tenantId, randomUUID(), tokenHash(supplierToken)]);
  const supplier = await createVerifiedContext(h.pool, supplierToken);
  const staff = await createVerifiedContext(h.pool, h.identities.read_only_auditor.token);
  const foreign = await createVerifiedContext(h.pool, h.other.token);
  const slow = { format: 'csv', write: never, writeTimeoutMs: 1500 };
  // Four slow requests from one supplier account: the first holds its single place, the other three are refused at once.
  const attempts = await Promise.all([1, 2, 3, 4].map(async (n) => {
    const outcome = streamBulkExport(h.pool, supplier, 'assessments', slow).catch((error) => error);
    await new Promise((resolve) => setTimeout(resolve, 20 * n));
    return outcome;
  }));
  const refused = attempts.filter((outcome) => outcome.code === 'BULK_EXPORT_BUSY');
  assert.equal(refused.length, 3, 'one account holds at most one place');
  assert.equal(refused[0].retryAfterSeconds, 10);
  // While the first is stuck (re-run to keep it stuck), the others get through.
  const stuck = streamBulkExport(h.pool, supplier, 'assessments', slow).catch((error) => error);
  await new Promise((resolve) => setTimeout(resolve, 150));
  for (const [name, who] of [['staff of the same tenant', staff], ['another tenant', foreign]]) {
    const chunks = [];
    const done = await streamBulkExport(h.pool, who, 'assessments', { format: 'csv', write: async (text) => { chunks.push(text); } }).catch((error) => error);
    assert.equal(done.rows, 0, `${name} exports while the supplier account is stuck: ${done.code ?? ''}`);
  }
  assert.equal((await stuck).code, 'BULK_EXPORT_CLIENT_TOO_SLOW');
  // The tenant limit: a tenant cannot take more than three places, whoever holds them.
  const tenantHolders = [staff, staff, supplier].map((who) => streamBulkExport(h.pool, who, 'assessments', slow).catch((error) => error));
  await new Promise((resolve) => setTimeout(resolve, 150));
  const fourth = await streamBulkExport(h.pool, await createVerifiedContext(h.pool, h.identities.compliance_manager.token), 'assessments', slow).catch((error) => error);
  assert.equal(fourth.code, 'BULK_EXPORT_BUSY', 'the fourth place of one tenant is refused');
  const otherTenant = await streamBulkExport(h.pool, foreign, 'assessments', { format: 'csv', write: async () => {} }).catch((error) => error);
  assert.equal(otherTenant.rows, 0, 'the other tenant is not affected');
  await Promise.all(tenantHolders);
});

test('R2b-01: a reader that takes a byte at a time, always in time, is ended by the time limit of the whole export', async () => {
  const identity = await createVerifiedContext(h.pool, h.identities.read_only_auditor.token);
  const trickle = async () => { await new Promise((resolve) => setTimeout(resolve, 200)); };
  const started = Date.now();
  const outcome = await streamBulkExport(h.pool, identity, 'assessments', { format: 'json', write: trickle, writeTimeoutMs: 5000, totalTimeoutMs: 300 }).catch((error) => error);
  assert.equal(outcome.code, 'BULK_EXPORT_CLIENT_TOO_SLOW', JSON.stringify(outcome).slice(0, 200));
  assert.ok(Date.now() - started < 3000, 'ended by the total limit, not by the per-write limit');
});

test('R2c-03: three accounts of one supplier leave a place to the staff of the tenant; the refusal carries Retry-After', async () => {
  const { randomUUID } = await import('node:crypto');
  const { tokenHash } = await import('@openppwr/database');
  const suppliers = [];
  for (let n = 0; n < 3; n += 1) {
    const token = `test-${randomUUID()}-${randomUUID()}`;
    await h.admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'slow supplier','supplier_user','SUP-1',$3)`, [h.tenantId, randomUUID(), tokenHash(token)]);
    suppliers.push(await createVerifiedContext(h.pool, token));
  }
  const slow = { format: 'csv', write: never, writeTimeoutMs: 1500 };
  const held = suppliers.map((who) => streamBulkExport(h.pool, who, 'assessments', slow).catch((error) => error));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const staff = await createVerifiedContext(h.pool, h.identities.compliance_manager.token);
  const done = await streamBulkExport(h.pool, staff, 'assessments', { format: 'csv', write: async () => {} }).catch((error) => error);
  assert.equal(done.rows, 0, `staff export: ${done.code ?? ''}`);
  const outcomes = await Promise.all(held);
  assert.equal(outcomes.filter((outcome) => outcome.code === 'BULK_EXPORT_BUSY').length, 1, 'the third supplier account is refused');
  // Afterwards the places are free again.
  assert.equal((await streamBulkExport(h.pool, suppliers[0], 'assessments', { format: 'csv', write: async () => {} })).rows, 0);
});
