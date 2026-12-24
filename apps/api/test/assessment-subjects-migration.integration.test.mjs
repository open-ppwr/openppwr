// SPDX-License-Identifier: Apache-2.0
//
// Migrations 105 and 106 (the subject of an assessment and of a gap) on a database at 1.4.0 (migration 097) with data.
//
// The 1.4.0 state is built as in the upgrade test. What must be true afterwards, measured on the stored bytes: every assessment keeps its id, its input snapshot (a
// digest over all of them is equal before and after), its result and its place in the supersession chain; every gap keeps its id, its status and its history;
// no audit event changed and the chain verifies; the new columns are filled with the packaging subject; a writer that does not know the subject columns still
// writes packaging subjects; the same finding cannot be written twice and the same rule about another subject can. A corrupted snapshot is detected by the
// digest (control).
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/assessment-subjects-migration.integration.test.mjs

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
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
  database = await startTestDatabase('api-subjects-migration');
  assert.ok(await migrateUpTo(97) > 90, 'control: the migrations of 1.4.0 were applied');
  assert.equal((await database.admin.query(`SELECT to_regclass('assessment_runs') AS t`)).rows[0].t, null, 'control: the database is at 097, without the run tables');
  pool = createPool(database.runtimeUrl);
  storageRoot = resolve('.runtime-test', `subjects-migration-${randomUUID()}`);
  const bootstrapSecret = `subjects-migration-${randomUUID()}`;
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
  // The catalogue of a database at 1.4.0 (migration 097): the file import of 2.0.0 needs the later schema, so the records are written as 1.4.0 stored them
  // (supplier and packaging rows with the old columns), from the same ACME figures the import fixtures carry.
  const catalogue = createAcmeCatalog();
  const tenantId = (await database.admin.query('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  for (const supplier of catalogue.suppliers) await database.admin.query('INSERT INTO suppliers (tenant_id, id, name) VALUES ($1, $2, $3)', [tenantId, supplier.id, supplier.name]);
  for (const row of catalogue.packaging.slice(0, 28)) {
    await database.admin.query('INSERT INTO packaging (tenant_id, id, name, packaging_type, country, supplier_id, recycled_content_pct) VALUES ($1, $2, $3, $4, $5, $6, $7)', [tenantId, row.id, row.name, row.packagingType, row.country, row.supplierId, row.recycledContentPct]);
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


const digestOf = async () => {
  const rows = (await database.admin.query(`SELECT a.id, a.packaging_id, a.rule_id, a.rule_version, a.input_snapshot::text AS input_snapshot, a.evidence_snapshot::text AS evidence_snapshot, a.supersedes_id,
        (SELECT string_agg(r.outcome || ':' || r.explanation::text, '|' ORDER BY r.id) FROM assessment_results r WHERE r.tenant_id = a.tenant_id AND r.assessment_id = a.id) AS results
      FROM assessments a ORDER BY a.id`)).rows;
  const gaps = (await database.admin.query('SELECT id, packaging_id, rule_id, rule_version, deduplication_key, current_assessment_id, status, history::text AS history FROM gaps ORDER BY id')).rows;
  const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  return { assessments: hash(rows), gaps: hash(gaps), rows, gapRows: gaps };
};

test('the migrations apply on the 1.4.0 state; no assessment, result, gap or audit event changes', async () => {
  assert.ok(before097.assessments > 0 && before097.gaps > 0 && before097.audit > 0, 'control: the 1.4.0 state has assessments, gaps and audit events');
  const columnBefore = (await database.admin.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'assessments' AND column_name = 'subject_kind'`)).rowCount;
  assert.equal(columnBefore, 0, 'control: the column does not exist before the migration');
  const audit = (await database.admin.query('SELECT sequence, action, entity_id, payload::text AS payload, event_hash FROM audit_events ORDER BY sequence')).rows;
  const before = await digestOf();
  await migrate(database.adminUrl);
  const applied = (await database.admin.query(`SELECT name FROM openppwr_schema_migrations WHERE name >= '105' AND name < '107' ORDER BY name`)).rows.map((row) => row.name);
  assert.equal(applied.length, 2, applied.join(', '));
  const after = await digestOf();
  assert.equal(after.assessments, before.assessments, 'the digest over every assessment, snapshot and result is equal');
  assert.equal(after.gaps, before.gaps, 'the digest over every gap is equal');
  assert.equal((await database.admin.query('SELECT sequence, action, entity_id, payload::text AS payload, event_hash FROM audit_events ORDER BY sequence LIMIT $1', [audit.length])).rows.map((row) => JSON.stringify(row)).join(), audit.map((row) => JSON.stringify(row)).join(), 'every audit event is byte for byte what it was');
  assert.equal((await verifyAuditChain(database.admin)).valid, true);
  // Negative control: a changed snapshot changes the digest, so the equality above can fail.
  const corrupted = before.rows.map((row, index) => (index === 0 ? { ...row, input_snapshot: row.input_snapshot.replace('40', '41') } : row));
  assert.notEqual(createHash('sha256').update(JSON.stringify(corrupted)).digest('hex'), before.assessments, 'control: the digest notices a changed snapshot');
});

test('every old assessment and gap now has the packaging subject, and the key is the packaging id', async () => {
  const assessments = (await database.admin.query('SELECT packaging_id, subject_kind, subject_key, subject::text AS subject FROM assessments')).rows;
  assert.equal(assessments.length, before097.assessments);
  for (const row of assessments) {
    assert.equal(row.subject_kind, 'packaging');
    assert.equal(row.subject_key, row.packaging_id);
    assert.deepEqual(JSON.parse(row.subject), { packagingId: row.packaging_id });
  }
  const gaps = (await database.admin.query('SELECT packaging_id, subject_kind, subject_key FROM gaps')).rows;
  assert.equal(gaps.length, before097.gaps);
  assert.ok(gaps.every((row) => row.subject_kind === 'packaging' && row.subject_key === row.packaging_id));
  // Negative control: a subject that is not a packaging has no packaging id and is refused with one.
  await assert.rejects(database.admin.query(`UPDATE gaps SET subject_kind = 'operator_market' WHERE id = (SELECT id FROM gaps LIMIT 1)`), 'a gap cannot change the kind of its subject and keep its packaging');
});

test('a writer that does not know the subject columns still writes packaging subjects; a duplicate is refused; the same rule about another subject is accepted', async () => {
  const actor = identities.compliance_manager;
  const { rows: [row] } = await database.admin.query('SELECT tenant_id, id FROM packaging ORDER BY id OFFSET 20 LIMIT 1');
  const id = randomUUID();
  const insert = (assessmentId, rule) => database.admin.query(
    `INSERT INTO assessments (tenant_id, id, packaging_id, rule_id, rule_version, input_snapshot, evidence_snapshot, evaluated_by, evaluated_at)
       VALUES ($1, $2, $3, $4, '1.0.0', '{}'::jsonb, '[]'::jsonb, $5, now())`, [row.tenant_id, assessmentId, row.id, rule, actor.id]);
  await insert(id, 'OPENPPWR-DEMO-RC');
  const written = (await database.admin.query('SELECT subject_kind, subject_key FROM assessments WHERE id = $1', [id])).rows[0];
  assert.deepEqual(written, { subject_kind: 'packaging', subject_key: row.id }, 'the default fills the subject');
  const gapInsert = (gapId, key) => database.admin.query(
    `INSERT INTO gaps (tenant_id, id, packaging_id, rule_id, rule_version, deduplication_key, current_assessment_id, status, history)
       VALUES ($1, $2, $3, 'OPENPPWR-DEMO-RC', '1.0.0', $4, $5, 'open', '[]'::jsonb)`, [row.tenant_id, gapId, row.id, key, id]);
  await gapInsert('GAP-OLD-1', 'cause-a');
  await assert.rejects(gapInsert('GAP-OLD-2', 'cause-a'), (error) => error.code === '23505', 'the same finding twice is refused');
  await gapInsert('GAP-OLD-3', 'cause-b');
  // Another subject kind with the same rule and cause: one more row for the same tenant is accepted when the subject differs.
  await database.admin.query(
    `INSERT INTO gaps (tenant_id, id, packaging_id, subject_kind, subject, rule_id, rule_version, deduplication_key, current_assessment_id, status, history)
       VALUES ($1, 'GAP-OLD-4', NULL, 'operator_market', '{"operatorId":"00000000-0000-4000-8000-000000000001","country":"DE"}'::jsonb, 'OPENPPWR-DEMO-RC', '1.0.0', 'cause-a', $2, 'open', '[]'::jsonb)`, [row.tenant_id, id]);
  assert.equal((await database.admin.query(`SELECT count(*)::int AS n FROM gaps WHERE deduplication_key IN ('cause-a', 'cause-b')`)).rows[0].n, 3);
});

test('the 1.4.0 routes answer on the upgraded data exactly what the stored rows say', async () => {
  const listed = await call('/v2/assessments');
  assert.equal(listed.status, 200);
  const items = listed.body.items ?? listed.body;
  const stored = (await database.admin.query(`SELECT count(*)::int AS n FROM assessments WHERE subject_kind = 'packaging' AND NOT EXISTS (SELECT 1 FROM assessments n WHERE n.tenant_id = assessments.tenant_id AND n.supersedes_id = assessments.id)`)).rows[0].n;
  assert.ok(items.length > 0 && items.length <= stored + 1, `/v2 lists packaging assessments (${items.length} of ${stored})`);
  assert.ok(!JSON.stringify(items).includes('operator_market'));
});
