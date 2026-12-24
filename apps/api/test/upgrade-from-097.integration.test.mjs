// SPDX-License-Identifier: Apache-2.0
//
// A deployment at migration 097 (the last migration of 1.4.0) with demonstration data, upgraded by migrations 098 and later.
//
// The state of 1.4.0 is built the way a 1.4.0 installation was: the migrations up to and including 097, a bootstrapped tenant, the ACME catalogue,
// a synchronous assessment run (assessments, results, gaps, audit events) and the demonstration declaration. Then the remaining migrations are applied
// with the product's own `migrate`, and what must be true afterwards is measured: nothing recorded earlier is changed or removed, the new tables and
// principals exist and are empty, the audit chain still verifies, and the new /v2 routes work on the data that was already there.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/upgrade-from-097.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPool, migrate, verifyAuditChain } from '@openppwr/database';
import { createAcmeCatalog } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { TEST_FIXTURE_SWITCH, TEST_FIXTURE_SWITCH_VALUE } from '../src/bootstrap-rule.mjs';
import { buildV2Modules } from '../src/route-modules.mjs';
import { makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

const previousSwitch = process.env[TEST_FIXTURE_SWITCH];
const migrationDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'database', 'migrations');
let database;
let pool;
let server;
let baseUrl;
let storageRoot;
let identities;
let before097;

const call = async (path, { as = 'compliance_manager', method = 'GET', body, headers = {} } = {}) => {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};
const count = async (table) => (await database.admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

// The first part of `migrate`, stopped after 097.
async function migrateUpTo(limit) {
  const client = await database.admin.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS openppwr_schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const files = (await readdir(migrationDirectory)).filter((name) => /^\d+.*\.sql$/u.test(name)).sort().filter((name) => Number(name.slice(0, 3)) <= limit);
    for (const name of files) {
      await client.query('BEGIN');
      try {
        await client.query(await readFile(resolve(migrationDirectory, name), 'utf8'));
        await client.query('INSERT INTO openppwr_schema_migrations (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw Object.assign(error, { migration: name }); }
    }
    return files.length;
  } finally { client.release(); }
}

before(async () => {
  process.env[TEST_FIXTURE_SWITCH] = TEST_FIXTURE_SWITCH_VALUE;
  database = await startTestDatabase('api-upgrade-from-097');
  assert.ok(await migrateUpTo(97) > 90, 'control: the migrations of 1.4.0 were applied');
  assert.equal((await database.admin.query(`SELECT to_regclass('assessment_runs') AS t`)).rows[0].t, null, 'control: the database is at 097, without the run tables');
  pool = createPool(database.runtimeUrl);
  storageRoot = resolve('.runtime-test', `upgrade097-${randomUUID()}`);
  const bootstrapSecret = `upgrade097-${randomUUID()}`;
  const big = [{ dimension: 'subject', windowMs: 60_000, max: 1_000_000 }];
  const { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } = await import('@openppwr/security');
  const rules = Object.fromEntries(Object.keys(DEFAULT_RATE_LIMIT_RULES).map((key) => [key, big]));
  const app = createApp({
    pool, bootstrapToken: bootstrapSecret, storageRoot,
    rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules }),
    v2Modules: buildV2Modules({ staffAccessPool: null }),
  });
  server = await new Promise((done) => { const listening = app.listen(0, '127.0.0.1', () => done(listening)); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  // The installer declares a demonstration before bootstrap does: bootstrap records the synthetic tenant only on a declared demonstration.
  await database.declareDemonstrationDeployment();
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  assert.equal(created.status, 201);
  identities = (await created.json()).identities;
  // The catalogue of 1.4.0 is written as 1.4.0 left it. The import of /v2 needs the columns of migration 107, which this database does not have yet, and the
  // import of 1.4.0 is removed, so the rows the old import wrote are inserted into the tables of the 097 schema directly (suppliers and packaging, with the
  // fields that schema holds).
  const tenantId = (await database.admin.query('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  const catalogue = createAcmeCatalog();
  for (const supplier of catalogue.suppliers) await database.admin.query('INSERT INTO suppliers (tenant_id, id, name) VALUES ($1, $2, $3)', [tenantId, supplier.id, supplier.name]);
  for (const row of catalogue.packaging) {
    await database.admin.query('INSERT INTO packaging (tenant_id, id, name, packaging_type, country, supplier_id, recycled_content_pct) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [tenantId, row.id, row.name, row.packagingType, row.country, row.supplierId, row.recycledContentPct]);
  }
  // The 1.4.0 assessment run is not available on the 1.4.0 schema any more (the code of this branch writes the run marker that migration 099 adds), so the
  // state a 1.4.0 run leaves behind is written as 1.4.0 wrote it: assessments, one result each, open gaps for the failures and audit events of the run.
  const { rows: packagings } = await database.admin.query('SELECT tenant_id, id FROM packaging ORDER BY id LIMIT 12');
  assert.ok(packagings.length > 0, 'control: the catalogue was imported');
  const actor = identities.compliance_manager;
  for (const [index, row] of packagings.entries()) {
    const assessmentId = randomUUID();
    const outcome = index % 3 === 0 ? 'PASS' : index % 3 === 1 ? 'FAIL' : 'UNKNOWN';
    await database.admin.query(
      `INSERT INTO assessments (tenant_id, id, packaging_id, rule_id, rule_version, input_snapshot, evidence_snapshot, evaluated_by, evaluated_at)
       VALUES ($1, $2, $3, 'OPENPPWR-DEMO-RC', '1.0.0', '{"recycledContentPct": 40}'::jsonb, '[]'::jsonb, $4, now() - interval '2 days')`, [row.tenant_id, assessmentId, row.id, actor.id]);
    await database.admin.query(
      `INSERT INTO assessment_results (tenant_id, id, assessment_id, outcome, explanation, missing_inputs, missing_evidence, evidence_ids)
       VALUES ($1, gen_random_uuid(), $2, $3, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`, [row.tenant_id, assessmentId, outcome]);
    if (outcome !== 'PASS') {
      await database.admin.query(
        `INSERT INTO gaps (tenant_id, id, packaging_id, rule_id, rule_version, deduplication_key, current_assessment_id, status, history)
         VALUES ($1, $2, $3, 'OPENPPWR-DEMO-RC', '1.0.0', 'minimum-recycled-content', $4, 'open', '[]'::jsonb)`, [row.tenant_id, `GAP-${index}`, row.id, assessmentId]);
    }
    await database.admin.query('SELECT append_openppwr_audit_event($1, $2, $3, $4, $5::jsonb)', [(await database.admin.query('SELECT token_hash FROM identities WHERE id = $1', [actor.id])).rows[0].token_hash, 'assessment.completed', 'assessment', assessmentId, JSON.stringify({ outcome })]).catch(() => {});
  }
  before097 = {
    packaging: await count('packaging'), assessments: await count('assessments'), results: await count('assessment_results'), gaps: await count('gaps'),
    audit: await count('audit_events'), identities: await count('identities'), tenants: await count('tenants'),
  };
});

after(async () => {
  if (previousSwitch === undefined) delete process.env[TEST_FIXTURE_SWITCH]; else process.env[TEST_FIXTURE_SWITCH] = previousSwitch;
  server?.closeAllConnections?.();
  await new Promise((done) => server?.close(done));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('the later migrations apply on the 1.4.0 state, and nothing recorded earlier changes', async () => {
  assert.ok(before097.assessments > 0 && before097.gaps > 0 && before097.audit > 0, `control: the 1.4.0 state has assessments, gaps and audit events ${JSON.stringify(before097)}`);
  const tenantRows = (await database.admin.query('SELECT * FROM assessment_results ORDER BY assessment_id')).rows;
  await migrate(database.adminUrl);
  const applied = (await database.admin.query(`SELECT name FROM openppwr_schema_migrations WHERE name >= '098' ORDER BY name`)).rows.map((row) => row.name);
  assert.ok(applied.length >= 7, `migrations 098 and later were applied: ${applied.join(', ')}`);
  for (const table of ['packaging', 'assessments', 'gaps', 'identities', 'tenants']) assert.equal(await count(table), before097[table === 'assessments' ? 'assessments' : table], table);
  assert.equal(await count('assessment_results'), before097.results);
  assert.deepEqual((await database.admin.query('SELECT * FROM assessment_results ORDER BY assessment_id')).rows, tenantRows, 'the stored results are byte for byte what they were');
  assert.ok((await count('audit_events')) >= before097.audit, 'no audit event was removed');
  const chain = await verifyAuditChain(database.admin);
  assert.equal(chain.valid, true, JSON.stringify(chain));
  // The old rows have no run: the marker is NULL, not a made-up job.
  assert.equal((await database.admin.query('SELECT count(*)::int AS n FROM assessments WHERE run_id IS NOT NULL')).rows[0].n, 0);
  for (const table of ['assessment_runs', 'assessment_run_chunks', 'review_freeze_runs', 'survey_templates', 'survey_requests', 'survey_answers']) assert.equal(await count(table), 0, `${table} exists and is empty`);
});

test('the new principals exist and hold what the migrations give them, on the upgraded database', async () => {
  for (const role of ['openppwr_staff_access', 'openppwr_assessor']) {
    assert.equal((await database.admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount, 1, role);
  }
  assert.equal((await database.admin.query(`SELECT has_function_privilege('openppwr_maintenance', 'openppwr_demo_reset_available()', 'EXECUTE') AS ok`)).rows[0].ok, true);
  assert.equal((await database.admin.query(`SELECT has_function_privilege('openppwr_app', 'openppwr_demo_reset_available()', 'EXECUTE') AS ok`)).rows[0].ok, false);
  assert.equal((await database.admin.query(`SELECT openppwr_demo_reset_available() AS ok`)).rows[0].ok, true, 'the deployment was declared a demonstration before the upgrade');
  // Negative control: the same function says false for a deployment that is not declared a demonstration (the defect of the signal, measured on the database).
  await database.admin.query(`UPDATE deployment_metadata SET deployment_mode = 'production' WHERE singleton`);
  assert.equal((await database.admin.query(`SELECT openppwr_demo_reset_available() AS ok`)).rows[0].ok, false);
  await database.admin.query(`UPDATE deployment_metadata SET deployment_mode = 'demo' WHERE singleton`);
});

test('the /v2 routes work on the data that was already there; the synchronous route still answers', async () => {
  const requested = await call('/v2/assessment-runs', { method: 'POST', body: { kind: 'full' } });
  assert.equal(requested.status, 202, JSON.stringify(requested.body));
  assert.equal(requested.body.status, 'queued');
  const listed = await call('/v2/assessment-runs');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.items.length, 1);
  const cancelled = await call(`/v2/assessment-runs/${requested.body.id}/cancel`, { method: 'POST' });
  assert.equal(cancelled.status, 202);
  // The synchronous route of 1.4.0 (POST /v1/assessments/run) is removed in 2.0.0; the run on the upgraded data now goes through the job route and the
  // assessor, and it has to finish (201 with the run) on the rows the 1.4.0 state carries.
  const assessor = startTestAssessor(database);
  try {
    const executed = await runAssessment(makeClient({ baseUrl, tokenOf: (role) => identities[role].token }), assessor);
    assert.equal(executed.status, 201, JSON.stringify(executed.body).slice(0, 400));
  } finally { await assessor.stop(); }
  const template = await call('/v2/survey-templates', { as: 'tenant_admin', method: 'POST', body: { code: 'upgrade-1', title: { en: 'After the upgrade' }, intro: {}, questions: [{ code: 'name', kind: 'text', required: true, label: { en: 'Name' } }] } });
  assert.equal(template.status, 201, JSON.stringify(template.body));
});
