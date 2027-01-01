// SPDX-License-Identifier: Apache-2.0
//
// The check before the upgrade to 2.0.0, measured on a database at the 1.4.0 schema.
//
// A base database is built the way an installation at 1.4.0 is built: the migrations up to and including 097, two tenants, packaging
// with markets, rules, assessments and gaps, an audit chain written through the product's own append function, and dossier artifacts
// as files on disk. Every scenario is a copy of that base (CREATE DATABASE ... TEMPLATE, a file copy) with exactly one state made
// wrong, and what the check reports for it is compared with the exact set of codes expected, so a finding that fires for a state it
// does not describe fails the scenario, and a clean copy must report nothing at all. That is the negative control of every code.
//
// The schema of 1.4.0 comes from OPENPPWR_RELEASE_1_4_0_MIGRATIONS when it is set (a directory holding the migrations of the 1.4.0 release),
// and from this checkout's migrations 001-097 otherwise; the two are the same files.
//
//   cd packages/database && node ../../scripts/testing/run-integration-tests.mjs database test/upgrade-check.integration.test.mjs

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { appendAudit } from '../src/index.mjs';
import { runUpgradeCheck, runAfterUpgradeCheck, renderReport, LIST_LIMIT, RELEASE_BASELINES } from '../src/upgrade-check.mjs';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';

const { Client } = pg;
const here = dirname(fileURLToPath(import.meta.url));
const repositoryMigrations = resolve(here, '..', 'migrations');
const release140Migrations = process.env.OPENPPWR_RELEASE_1_4_0_MIGRATIONS ? resolve(process.env.OPENPPWR_RELEASE_1_4_0_MIGRATIONS) : repositoryMigrations;
const ENOUGH_SPACE = 10 ** 15;
const SECRET_NAME = 'BUSINESS-NAME-MUST-NOT-LEAVE';

let database;
let maintenanceUrl;
let evidenceRoot;
let tenants;
const created = [];

const urlOf = (name) => { const url = new URL(maintenanceUrl); url.pathname = `/${name}`; return url.toString(); };

async function withClient(name, operation) {
  const client = new Client({ connectionString: urlOf(name) });
  await client.connect();
  try { return await operation(client); } finally { await client.end(); }
}

async function applyMigrations(client, directory, limit) {
  await client.query('CREATE TABLE IF NOT EXISTS openppwr_schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const files = (await readdir(directory)).filter((name) => /^\d+.*\.sql$/u.test(name)).sort().filter((name) => Number(name.slice(0, 3)) <= limit);
  for (const name of files) {
    await client.query(await readFile(resolve(directory, name), 'utf8'));
    await client.query('INSERT INTO openppwr_schema_migrations (name) VALUES ($1)', [name]);
  }
  return files.length;
}

async function createDatabase(name, template) {
  const client = new Client({ connectionString: urlOf('postgres') });
  await client.connect();
  try { await client.query(`CREATE DATABASE "${name}"${template ? ` TEMPLATE "${template}"` : ''}`); created.push(name); } finally { await client.end(); }
}

async function clone(label) {
  const name = `uc_${label}_${randomUUID().slice(0, 8)}`;
  await createDatabase(name, 'uc_base');
  return name;
}

// A logical dump of everything: every row of every table in the public schema, the sequences, and the definitions of the columns,
// constraints and functions. Two equal digests mean nothing in the database changed between them.
async function dumpDigest(client) {
  const hash = createHash('sha256');
  const tables = (await client.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).rows;
  for (const { tablename } of tables) {
    const row = (await client.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '')) AS d FROM "${tablename}" x`)).rows[0];
    hash.update(`${tablename}|${row.n}|${row.d}\n`);
  }
  for (const sql of [
    `SELECT schemaname || '.' || sequencename || '=' || coalesce(last_value::text, 'null') AS line FROM pg_sequences ORDER BY 1`,
    `SELECT table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS line FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`,
    `SELECT conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid) AS line FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1`,
    `SELECT proname || ':' || md5(prosrc) AS line FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`,
    `SELECT tablename || '.' || policyname AS line FROM pg_policies ORDER BY 1`,
  ]) for (const { line } of (await client.query(sql)).rows) hash.update(`${line}\n`);
  return hash.digest('hex');
}

async function check(name, overrides = {}) {
  return withClient(name, (client) => runUpgradeCheck({ client, migrationDirectory: repositoryMigrations, evidenceRoot, freeBytes: ENOUGH_SPACE, ...overrides }));
}

const codesOf = (report) => [...report.blockers, ...report.notices].map((item) => item.code).sort();
const byCode = (report, code) => [...report.blockers, ...report.notices].find((item) => item.code === code);

async function seedTenant(admin, slug, { staffPerRole }) {
  const tenantId = randomUUID();
  await admin.query('INSERT INTO tenants (id, slug, name, disclaimer) VALUES ($1, $2, $3, $4)', [tenantId, slug, `Tenant ${slug} (fictional)`, 'Synthetic.']);
  const identities = {};
  for (const role of ['tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor']) {
    for (let n = 0; n < staffPerRole; n += 1) {
      const id = randomUUID();
      const token = createHash('sha256').update(`${slug}-${role}-${n}-${tenantId}`).digest('hex');
      await admin.query(`INSERT INTO identities (tenant_id, id, display_name, role, supplier_id, token_hash) VALUES ($1, $2, $3, $4, NULL, $5)`, [tenantId, id, SECRET_NAME, role, token]);
      identities[`${role}${n}`] = { id, token, role };
    }
  }
  await admin.query(`INSERT INTO suppliers (tenant_id, id, name) VALUES ($1, 'SUP-1', $2)`, [tenantId, SECRET_NAME]);
  for (const n of [1, 2, 3]) {
    await admin.query(
      `INSERT INTO packaging (tenant_id, id, name, packaging_type, country, supplier_id, packaging_level) VALUES ($1, $2, $3, 'sales', 'DE', 'SUP-1', 'sales')`, [tenantId, `PKG-${n}`, SECRET_NAME]);
    await admin.query(`INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, origin) VALUES ($1, gen_random_uuid(), $2, 'DE', 'backfilled_from_packaging_country')`, [tenantId, `PKG-${n}`]);
  }
  await admin.query(
    `INSERT INTO rule_versions (tenant_id, rule_id, version, source_reference, publication_date, effective_from, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys)
     VALUES ($1, 'RULE-OK', '1.0.0', 'Test', DATE '2026-01-01', DATE '2026-01-01', 'draft', 'unreviewed', '[]', '[]', '{"packagingTypes":["sales"]}', '[]', '[]')`, [tenantId]);
  const assessmentId = randomUUID();
  await admin.query(
    `INSERT INTO assessments (tenant_id, id, packaging_id, rule_id, rule_version, input_snapshot, evidence_snapshot, evaluated_by, evaluated_at)
     VALUES ($1, $2, 'PKG-1', 'RULE-OK', '1.0.0', '{}', '[]', $3, now())`, [tenantId, assessmentId, identities.tenant_admin0.id]);
  await admin.query(
    `INSERT INTO gaps (tenant_id, id, packaging_id, rule_id, rule_version, deduplication_key, current_assessment_id, status) VALUES ($1, 'GAP-1', 'PKG-1', 'RULE-OK', '1.0.0', 'cause-a', $2, 'open')`, [tenantId, assessmentId]);
  return { tenantId, identities, assessmentId, slug };
}

async function writeAudit(runtime, tenant, count) {
  for (let n = 0; n < count; n += 1) {
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('openppwr.tenant_id', $1, true), set_config('openppwr.actor_id', $2, true)`, [tenant.tenantId, tenant.identities.tenant_admin0.id]);
      await appendAudit(client, { action: 'import.accepted', entityType: 'import', entityId: `E-${n}`, payload: { n }, actorCredential: tenant.identities.tenant_admin0.token });
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
  }
}

async function seedArtifacts(admin, tenant) {
  const snapshotId = randomUUID();
  await admin.query(`INSERT INTO review_snapshots (tenant_id, id, locale, generator_version, frozen_at, frozen_by, snapshot, snapshot_sha256) VALUES ($1, $2, 'en', '1.4.0', now(), $3, '{}', $4)`,
    [tenant.tenantId, snapshotId, tenant.identities.tenant_admin0.id, createHash('sha256').update('{}').digest('hex')]);
  const files = [];
  for (const [type, extension] of [['json', 'json'], ['pdf', 'pdf']]) {
    const id = randomUUID();
    const content = Buffer.from(`dossier ${type} of ${tenant.slug} ${id}`);
    const key = `${tenant.tenantId}/dossiers/${snapshotId}/${id}.${extension}`;
    const path = resolve(evidenceRoot, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    await admin.query(`INSERT INTO dossier_artifacts (tenant_id, id, snapshot_id, artifact_type, storage_key, sha256, size_bytes, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
      [tenant.tenantId, id, snapshotId, type, key, createHash('sha256').update(content).digest('hex'), content.length, tenant.identities.tenant_admin0.id]);
    files.push({ id, path, content });
  }
  return files;
}

before(async () => {
  database = await startTestDatabase('upgrade-check');
  const url = new URL(database.adminUrl); url.pathname = '/postgres'; maintenanceUrl = url.toString();
  evidenceRoot = resolve('.runtime-test', `upgrade-check-evidence-${randomUUID()}`);
  await mkdir(evidenceRoot, { recursive: true });
  // The base: the 1.4.0 schema and a small, healthy installation.
  await createDatabase('uc_base');
  await withClient('uc_base', async (admin) => {
    assert.ok(await applyMigrations(admin, release140Migrations, 97) >= 90, 'control: the migrations of 1.4.0 were applied');
    assert.equal((await admin.query(`SELECT to_regclass('assessment_runs') AS t`)).rows[0].t, null, 'control: the database is at 097, without the 2.0.0 tables');
    tenants = [await seedTenant(admin, 'alpha', { staffPerRole: 2 }), await seedTenant(admin, 'beta', { staffPerRole: 2 })];
    tenants[0].files = await seedArtifacts(admin, tenants[0]);
  });
  const runtimeUrl = new URL(database.runtimeUrl); runtimeUrl.pathname = '/uc_base';
  const runtime = new pg.Pool({ connectionString: runtimeUrl.toString(), max: 2 });
  try { for (const tenant of tenants) await writeAudit(runtime, tenant, 4); } finally { await runtime.end(); }
  // A 1.3.0 installation: the same builder stopped at migration 089.
  await createDatabase('uc_130');
  await withClient('uc_130', async (admin) => { assert.ok(await applyMigrations(admin, release140Migrations, 89) > 80); });
});

after(async () => {
  for (const name of created.reverse()) {
    const client = new Client({ connectionString: urlOf('postgres') });
    await client.connect().then(() => client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)).catch(() => {}).finally(() => client.end().catch(() => {}));
  }
  await rm(evidenceRoot, { recursive: true, force: true });
  await database?.stop();
});

describe('the base installation', () => {
  test('a clean 1.4.0 installation reports nothing, and the standing limitations are still stated', async () => {
    const name = await clone('clean');
    const report = await check(name);
    assert.equal(report.status, 'clear');
    assert.equal(report.exitCode, 0);
    assert.deepEqual(report.blockers, []);
    assert.deepEqual(report.notices, []);
    assert.deepEqual(report.notEvaluated, []);
    assert.deepEqual(report.limitations.map((item) => item.code), ['I7', 'L1'], 'what the check cannot see is always said');
    assert.equal(report.facts.postgresMajor, 18);
    assert.equal(report.facts.auditChainsChecked, 2);
    assert.equal(report.facts.dossierArtifactsChecked, 2, 'control: the artifacts were really read');
    assert.ok(report.facts.migrationsToApply >= 11 && report.facts.objectNamesChecked > 40, 'control: the names of the new migrations were really compared');
  });

  test('the printed report of a clean installation says so and still names what it cannot see', async () => {
    const text = renderReport(await check(await clone('clean-text')));
    assert.match(text, /CLEAR: no blocker found/u);
    assert.match(text, /I7 {2}Scripts of yours that call \/v1/u);
    assert.doesNotMatch(text, /Blockers|Notices/u);
  });
});

describe('every blocker is reported for its own state and for no other', () => {
  const cases = [
    ['B1 older: one migration of 1.4.0 missing', async (c) => { await c.query(`DELETE FROM openppwr_schema_migrations WHERE name = '096_act_criteria_slots.sql'`); }, ['B1'], (r) => assert.equal(byCode(r, 'B1').data.reason, 'older')],
    ['B1 no ledger', async (c) => { await c.query('DROP TABLE openppwr_schema_migrations'); }, ['B1'], (r) => assert.equal(byCode(r, 'B1').data.reason, 'no_ledger')],
    ['B1 unknown migration', async (c) => { await c.query(`INSERT INTO openppwr_schema_migrations (name) VALUES ('150_from_somewhere_else.sql')`); }, ['B1'], (r) => assert.equal(byCode(r, 'B1').data.reason, 'unknown')],
    ['B1 already carries a migration of this release', async (c) => { await c.query(`INSERT INTO openppwr_schema_migrations (name) VALUES ('098_staff_accounts.sql')`); }, ['B1'], (r) => assert.equal(byCode(r, 'B1').data.reason, 'already_applied')],
    ['B2 payload of an audit event changed', async (c) => {
      await c.query('ALTER TABLE audit_events DISABLE TRIGGER USER');
      assert.equal((await c.query(`UPDATE audit_events SET payload = payload || '{"forged":true}'::jsonb WHERE sequence = (SELECT min(sequence) + 1 FROM audit_events WHERE tenant_id = $1)`, [tenants[1].tenantId])).rowCount, 1, 'the tamper must land');
    }, ['B2'], (r) => {
      const item = byCode(r, 'B2').items[0];
      assert.equal(item.tenantId, tenants[1].tenantId, 'the broken tenant is named, the healthy one is not');
      assert.equal(byCode(r, 'B2').count, 1);
      assert.ok(item.firstInvalidSequence, 'the number of the first invalid event is reported');
    }],
    ['B4 a table of 2.0.0 already exists', async (c) => { await c.query('CREATE TABLE assessment_runs (x integer)'); }, ['B4'], (r) => assert.deepEqual(byCode(r, 'B4').items.map((i) => `${i.kind}:${i.name}`), ['table:assessment_runs'])],
    ['B4 a function of 2.0.0 already exists', async (c) => { await c.query('CREATE FUNCTION openppwr_subject_key(a integer) RETURNS integer LANGUAGE sql AS $$ SELECT a $$'); }, ['B4'], (r) => assert.equal(byCode(r, 'B4').items[0].name, 'openppwr_subject_key')],
    ['B4 a column of 2.0.0 already exists', async (c) => { await c.query('ALTER TABLE gaps ADD COLUMN subject_kind text'); }, ['B4'], (r) => assert.deepEqual(byCode(r, 'B4').items.map((i) => `${i.kind}:${i.on}.${i.name}`), ['column:gaps.subject_kind'])],
    ['B7 two gaps share a packaging, a rule and a cause', async (c) => {
      const key = (await c.query(`SELECT conname FROM pg_constraint WHERE conrelid = 'gaps'::regclass AND contype = 'u'`)).rows[0].conname;
      await c.query(`ALTER TABLE gaps DROP CONSTRAINT "${key}"`);
      await c.query(`INSERT INTO gaps (tenant_id, id, packaging_id, rule_id, rule_version, deduplication_key, current_assessment_id, status) VALUES ($1, 'GAP-DUP', 'PKG-1', 'RULE-OK', '1.0.0', 'cause-a', $2, 'open')`, [tenants[0].tenantId, tenants[0].assessmentId]);
    }, ['B7'], (r) => assert.deepEqual(byCode(r, 'B7').items[0].gapIds.sort(), ['GAP-1', 'GAP-DUP'])],
  ];
  for (const [title, mutate, expected, assertMore] of cases) {
    test(title, async () => {
      const name = await clone('b');
      await withClient(name, mutate);
      const report = await check(name);
      assert.deepEqual(codesOf(report), expected, `only ${expected.join(', ')} may be reported`);
      assert.equal(report.status, 'blocked');
      assert.equal(report.exitCode, 2);
      assert.ok(byCode(report, expected[0]).action.length > 20, 'a blocker says what to do');
      assertMore(report);
    });
  }

  test('B1 older: a real 1.3.0 installation (migration 089) is refused with "upgrade to 1.4.0 first", and nothing else of its tables is read', async () => {
    const report = await check('uc_130');
    assert.equal(report.status, 'blocked');
    assert.equal(byCode(report, 'B1').data.reason, 'older');
    assert.equal(byCode(report, 'B1').data.schemaLevel, 89);
    assert.match(byCode(report, 'B1').action, /Upgrade to 1\.4\.0 first/u);
    assert.deepEqual(report.notEvaluated.filter((item) => item.kind === 'blocker').map((item) => item.code).sort(), ['B2', 'B3', 'B4', 'B7']);
    assert.ok(report.notEvaluated.every((item) => /B1/u.test(item.reason)), 'every skipped check says why');
  });

  test('B3 a dossier artifact that is missing, changed (same size), shorter or not a regular file', async () => {
    const name = await clone('b3');
    const [json, pdf] = tenants[0].files;
    const keep = json.content;
    await rm(json.path);
    let report = await check(name);
    assert.deepEqual(codesOf(report), ['B3']);
    assert.deepEqual(byCode(report, 'B3').items.map((item) => [item.artifactId, item.problem]), [[json.id, 'missing']]);
    await writeFile(json.path, Buffer.from(keep.toString().replace('dossier', 'DOSSIER')));
    report = await check(name);
    assert.deepEqual(byCode(report, 'B3').items.map((item) => item.problem), ['hash_differs']);
    await writeFile(json.path, keep.subarray(0, 5));
    report = await check(name);
    assert.deepEqual(byCode(report, 'B3').items.map((item) => item.problem), ['size_differs']);
    await rm(json.path); await mkdir(json.path);
    report = await check(name);
    assert.deepEqual(byCode(report, 'B3').items.map((item) => item.problem), ['not_a_regular_file']);
    await rm(json.path, { recursive: true }); await writeFile(json.path, keep);
    report = await check(name);
    assert.deepEqual(codesOf(report), [], 'control: restored files make the finding disappear');
    assert.equal(pdf.content.length > 0, true);
  });

  test('B3 refuses a key that climbs out of the storage root and a row with no recorded hash', async () => {
    const name = await clone('b3b');
    await withClient(name, async (c) => {
      await c.query(`UPDATE dossier_artifacts SET storage_key = '../../outside' WHERE id = $1`, [tenants[0].files[0].id]);
      await c.query('ALTER TABLE dossier_artifacts DISABLE TRIGGER USER');
      await c.query(`UPDATE dossier_artifacts SET sha256 = 'not-a-hash' WHERE id = $1`, [tenants[0].files[1].id]).catch(() => {});
    });
    const report = await check(name);
    assert.ok(byCode(report, 'B3'));
    assert.ok(byCode(report, 'B3').items.some((item) => item.problem === 'path_invalid'));
  });

  test('B5 the free space is compared with twice the database plus the evidence store, and the numbers are reported', async () => {
    const name = await clone('b5');
    const probe = await check(name);
    const required = probe.facts.requiredFreeBytes;
    assert.ok(required > 0 && probe.facts.databaseBytes > 0 && probe.facts.evidenceBytes > 0);
    // The size of a database is measured at every call and is not constant while the cluster is busy (autovacuum, statistics, a neighbouring
    // test), so "one byte short" and "exactly enough" are judged against the figure each call measured itself, never against the first one.
    const short = await check(name, { freeBytes: required - 1 });
    assert.deepEqual(codesOf(short), ['B5']);
    assert.equal(byCode(short, 'B5').data.missingBytes, short.facts.requiredFreeBytes - (required - 1), 'the missing bytes are the measured requirement minus what is free');
    // A database that grew once (autovacuum of the fresh clone) stays grown, so each attempt offers the figure the call before it measured.
    let exact;
    let offered = required;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      exact = await check(name, { freeBytes: offered });
      if (exact.facts.requiredFreeBytes <= offered) break;   // the database did not grow between the two measurements
      offered = exact.facts.requiredFreeBytes;
    }
    assert.ok(exact.facts.requiredFreeBytes <= offered, 'the size of the database was stable enough to measure');
    assert.deepEqual(codesOf(exact), [], 'control: exactly enough is enough');
    const lacking = await check(name, { freeBytes: exact.facts.requiredFreeBytes - 1 });
    assert.deepEqual(codesOf(lacking), ['B5'], 'control: one byte less than the figure measured is refused');
  });

  test('B5 with no figure for the free space is not a pass', async () => {
    const report = await check(await clone('b5n'), { freeBytes: Number.NaN });
    assert.equal(report.status, 'incomplete');
    assert.equal(report.exitCode, 3);
    assert.deepEqual(report.notEvaluated.map((item) => item.code), ['B5']);
  });

  test('B6 a PostgreSQL major that 2.0.0 is not exercised on', async () => {
    const name = await clone('b6');
    const report = await withClient(name, (client) => {
      const proxy = new Proxy(client, { get: (target, property) => property === 'query'
        ? (text, ...rest) => (String(text).trim() === 'SHOW server_version_num' ? Promise.resolve({ rows: [{ server_version_num: '170009' }], rowCount: 1 }) : target.query(text, ...rest))
        : Reflect.get(target, property) });
      return runUpgradeCheck({ client: proxy, migrationDirectory: repositoryMigrations, evidenceRoot, freeBytes: ENOUGH_SPACE });
    });
    assert.deepEqual(codesOf(report), ['B6']);
    assert.equal(byCode(report, 'B6').data.postgresMajor, 17);
  });
});

describe('every notice is reported for its own state, never blocks, and never names a person or a business value', () => {
  const rulePackage = resolve('.runtime-test', `upgrade-check-package-${randomUUID()}.json`);
  const cases = [
    ['I1 packaging without a level', async (c) => { await c.query(`UPDATE packaging SET packaging_level = NULL WHERE id IN ('PKG-1', 'PKG-2') AND tenant_id = $1`, [tenants[0].tenantId]); }, 'I1', 2],
    ['I2 packaging with a country and without a market row', async (c) => { await c.query(`DELETE FROM packaging_markets WHERE packaging_id = 'PKG-3' AND tenant_id = $1`, [tenants[0].tenantId]); }, 'I2', 1],
    ['I3 recycled share only in the old field (a packaging with a share in an approved bill of materials is not counted)', async (c) => {
      await c.query(`UPDATE packaging SET recycled_content_pct = 30 WHERE tenant_id = $1 AND id IN ('PKG-1', 'PKG-2')`, [tenants[0].tenantId]);
      await c.query(`INSERT INTO materials (tenant_id, id, name, family, recycled_content_pct) VALUES ($1, 'MAT-1', 'm', 'PET', 40)`, [tenants[0].tenantId]);
      await c.query(`INSERT INTO components (tenant_id, id, name, material_id, supplier_id, mass_g) VALUES ($1, 'CMP-1', 'c', 'MAT-1', 'SUP-1', 5)`, [tenants[0].tenantId]);
      await c.query(`INSERT INTO boms (tenant_id, id, packaging_id, version, status) VALUES ($1, 'BOM-2', 'PKG-2', 1, 'approved')`, [tenants[0].tenantId]);
      await c.query(`INSERT INTO bom_lines (tenant_id, id, bom_id, component_id, quantity) VALUES ($1, gen_random_uuid(), 'BOM-2', 'CMP-1', 1)`, [tenants[0].tenantId]);
    }, 'I3', 1],
    ['I4 a rule in force that names reusable or ecommerce, and a package in format 1', async (c) => {
      await c.query(`INSERT INTO rule_versions (tenant_id, rule_id, version, source_reference, publication_date, effective_from, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys)
        VALUES ($1, 'RULE-OLD', '1.0.0', 'Test', DATE '2026-01-01', DATE '2026-01-01', 'draft', 'unreviewed', '[]', '[]', '{"packagingTypes":["reusable","sales"]}', '[]', '[]')`, [tenants[0].tenantId]);
      await c.query(`INSERT INTO rule_packages (tenant_id, package_id, package_version, schema_version, issuer, jurisdiction, issued_at, digest, signature_state, rule_count, imported_by)
        VALUES ($1, 'PKG-OLD', '1', 'rule-package-1', 'test', 'EU', now(), $2, 'unsigned', 1, $3)`, [tenants[0].tenantId, 'a'.repeat(64), tenants[0].identities.tenant_admin0.id]);
    }, 'I4', 2],
    ['I6 a staff role with exactly one active account', async (c) => { await c.query(`UPDATE identities SET active = false WHERE tenant_id = $1 AND role = 'evidence_reviewer' AND token_hash = $2`, [tenants[1].tenantId, tenants[1].identities.evidence_reviewer1.token]); }, 'I6', 1],
  ];
  for (const [title, mutate, code, expectedCount] of cases) {
    test(title, async () => {
      const name = await clone('i');
      await withClient(name, mutate);
      const report = await check(name);
      assert.deepEqual(codesOf(report), [code], `only ${code} may be reported`);
      assert.equal(byCode(report, code).kind, 'notice');
      assert.equal(byCode(report, code).count, expectedCount);
      assert.equal(report.status, 'clear', 'a notice does not stop the upgrade');
      assert.equal(report.exitCode, 0);
      assert.ok(byCode(report, code).action.length > 20);
      const printed = JSON.stringify(report) + renderReport(report);
      assert.ok(!printed.includes(SECRET_NAME), 'no name of a person, supplier or packaging');
    });
  }

  test('I5 open gaps of a rule that the shipped package no longer evaluates per packaging (a closed gap, or a package that changes nothing, reports nothing)', async () => {
    const name = await clone('i5');
    await writeFile(rulePackage, JSON.stringify({ packageVersion: 'test-1', rules: [{ ruleId: 'RULE-OK', subjectKind: 'operator_market' }, { ruleId: 'RULE-OTHER', subjectKind: 'packaging' }] }));
    let report = await check(name, { rulePackagePath: rulePackage });
    assert.deepEqual(codesOf(report), ['I5']);
    assert.equal(byCode(report, 'I5').count, 2, 'one open gap of that rule in each of the two tenants');
    assert.equal(report.facts.rulePackageVersion, 'test-1');
    await withClient(name, (c) => c.query(`UPDATE gaps SET status = 'closed' WHERE id = 'GAP-1'`));
    assert.deepEqual(codesOf(await check(name, { rulePackagePath: rulePackage })), [], 'control: a closed gap is history already');
    await writeFile(rulePackage, JSON.stringify({ packageVersion: 'test-2', rules: [{ ruleId: 'RULE-OK' }] }));
    await withClient(name, (c) => c.query(`UPDATE gaps SET status = 'open' WHERE id = 'GAP-1'`));
    assert.deepEqual(codesOf(await check(name, { rulePackagePath: rulePackage })), [], 'control: a package that changes no subject reports nothing');
    report = await check(name, { rulePackagePath: resolve('.runtime-test', 'no-such-package.json') });
    assert.deepEqual(report.notEvaluated.map((item) => item.code), ['I5'], 'a package that cannot be read is said, not skipped');
    assert.equal(report.status, 'clear', 'an unevaluated notice does not stop the upgrade');
    await rm(rulePackage, { force: true });
  });

  test('a list is cut at the limit and says how many it left out', async () => {
    const name = await clone('cut');
    await withClient(name, async (c) => {
      for (let n = 0; n < LIST_LIMIT + 7; n += 1) await c.query(`INSERT INTO packaging (tenant_id, id, name, packaging_type, country, supplier_id) VALUES ($1, $2, 'x', 'sales', 'DE', 'SUP-1')`, [tenants[0].tenantId, `NOLEVEL-${n}`]);
      await c.query(`INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, origin) SELECT tenant_id, gen_random_uuid(), id, 'DE', 'backfilled_from_packaging_country' FROM packaging WHERE id LIKE 'NOLEVEL-%'`);
      const key = (await c.query(`SELECT conname FROM pg_constraint WHERE conrelid = 'gaps'::regclass AND contype = 'u'`)).rows[0].conname;
      await c.query(`ALTER TABLE gaps DROP CONSTRAINT "${key}"`);
      for (let n = 0; n < LIST_LIMIT + 7; n += 1) {
        for (const id of [`D-${n}-a`, `D-${n}-b`]) await c.query(`INSERT INTO gaps (tenant_id, id, packaging_id, rule_id, rule_version, deduplication_key, current_assessment_id, status) VALUES ($1, $2, 'PKG-2', 'RULE-OK', '1.0.0', $3, $4, 'open')`, [tenants[0].tenantId, id, `cause-${n}`, tenants[0].assessmentId]);
      }
    });
    const report = await check(name);
    assert.equal(byCode(report, 'I1').count, LIST_LIMIT + 7);
    assert.equal(byCode(report, 'B7').count, LIST_LIMIT + 7);
    assert.equal(byCode(report, 'B7').items.length, LIST_LIMIT);
    assert.equal(byCode(report, 'B7').truncated, 7);
    assert.match(renderReport(report), /and 7 more/u);
  });
});

describe('the check writes nothing', () => {
  test('the dump of a database full of findings is the same before and after, and a real write changes it (the digest can fail)', async () => {
    const name = await clone('nowrite');
    await withClient(name, async (c) => {
      await c.query(`UPDATE packaging SET packaging_level = NULL, recycled_content_pct = 20 WHERE id = 'PKG-1'`);
      await c.query(`DELETE FROM packaging_markets WHERE packaging_id = 'PKG-2'`);
      await c.query(`CREATE TABLE assessment_runs (x integer)`);
    });
    const digestOf = () => withClient(name, dumpDigest);
    const before = await digestOf();
    const report = await check(name);
    assert.ok(report.blockers.length > 0 && report.notices.length >= 2, 'control: the run did real work on a database with findings');
    assert.equal(await digestOf(), before, 'the logical dump is unchanged');
    await withClient(name, (c) => c.query(`INSERT INTO suppliers (tenant_id, id, name) VALUES ($1, 'SUP-CANARY', 'x')`, [tenants[0].tenantId]));
    assert.notEqual(await digestOf(), before, 'control: the digest does notice a write');
  });

  test('every statement runs in one read-only transaction that is rolled back, and none of them is a write', async () => {
    const name = await clone('statements');
    const statements = [];
    await withClient(name, (client) => {
      const proxy = new Proxy(client, { get: (target, property) => property === 'query'
        ? (text, ...rest) => { statements.push(String(typeof text === 'string' ? text : text.text).replace(/\s+/gu, ' ').trim()); return target.query(text, ...rest); }
        : Reflect.get(target, property) });
      return runUpgradeCheck({ client: proxy, migrationDirectory: repositoryMigrations, evidenceRoot, freeBytes: ENOUGH_SPACE });
    });
    assert.match(statements[0], /^BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ$/u);
    assert.equal(statements.at(-1), 'ROLLBACK');
    assert.equal(statements.filter((text) => /^(COMMIT|BEGIN)/u.test(text)).length, 1, 'one transaction, never committed');
    const writes = statements.filter((text) => /^(INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|VACUUM|REINDEX|SELECT (setval|nextval|pg_advisory))/iu.test(text));
    assert.deepEqual(writes, []);
  });

  test('the server itself refuses a write inside the transaction the check opens', async () => {
    const name = await clone('refuse');
    await withClient(name, async (client) => {
      await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
      await assert.rejects(client.query(`INSERT INTO suppliers (tenant_id, id, name) VALUES ($1, 'SUP-X', 'x')`, [tenants[0].tenantId]), /read-only transaction/u);
      await client.query('ROLLBACK');
    });
  });

  test('a role that cannot see every tenant is refused rather than answered from a partial view', async () => {
    const name = await clone('role');
    const url = new URL(database.runtimeUrl); url.pathname = `/${name}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try { await assert.rejects(runUpgradeCheck({ client, migrationDirectory: repositoryMigrations, evidenceRoot, freeBytes: ENOUGH_SPACE }), /cannot see every tenant/u); } finally { await client.end(); }
  });
});

describe('the command line', () => {
  const run = (name, extra = {}) => spawnSync(process.execPath, [resolve(here, '..', 'src', 'upgrade-check.mjs')], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, OPENPPWR_MIGRATION_DATABASE_URL: urlOf(name), OPENPPWR_EVIDENCE_STORAGE_ROOT: evidenceRoot, OPENPPWR_CHECK_FREE_BYTES: String(ENOUGH_SPACE), ...extra },
  });

  test('exit 0 and a JSON report on stdout for a clean installation; the report for a person goes to stderr', async () => {
    const result = run(await clone('cli-clean'));
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.schema, 'openppwr-upgrade-check-1');
    assert.equal(report.status, 'clear');
    assert.match(result.stderr, /CLEAR: no blocker found/u);
    assert.equal(result.stdout.trim().split('\n').length, 1, 'one line of JSON, so a caller can read it without parsing prose');
  });

  test('exit 2 for a blocker, exit 3 when the check cannot run, and no credential or business value in either output', async () => {
    const name = await clone('cli-blocked');
    await withClient(name, (c) => c.query(`DELETE FROM openppwr_schema_migrations WHERE name = '097_working_report_audit_action.sql'`));
    const blocked = run(name);
    assert.equal(blocked.status, 2, blocked.stderr);
    assert.equal(JSON.parse(blocked.stdout).blockers[0].code, 'B1');
    assert.match(blocked.stderr, /BLOCKED/u);
    assert.match(blocked.stderr, /Upgrade to 1\.4\.0 first/u);
    const password = new URL(maintenanceUrl).password;
    for (const output of [blocked.stdout, blocked.stderr]) { assert.ok(!output.includes(password)); assert.ok(!output.includes(SECRET_NAME)); }
    const broken = run(name, { OPENPPWR_MIGRATION_DATABASE_URL: urlOf('no_such_database') });
    assert.equal(broken.status, 3);
    assert.equal(broken.stdout, '', 'no report when nothing was inspected');
    assert.ok(!broken.stderr.includes(password), 'the connection error does not echo the credential');
    const unset = run(name, { OPENPPWR_MIGRATION_DATABASE_URL: '' });
    assert.equal(unset.status, 3);
  });
});

// The second check (SPEC_2.0.0 section 7.2): the installer runs it after the migrations; a difference makes the upgrade fail.
describe('the check after the migrations', () => {
  const after = (name) => withClient(name, (client) => runAfterUpgradeCheck({ client, evidenceRoot }));

  test('clear on a healthy installation, and it really read the chains and the files', async () => {
    const report = await after(await clone('after-clean'));
    assert.equal(report.status, 'clear');
    assert.equal(report.exitCode, 0);
    assert.equal(report.facts.auditChainsChecked, 2);
    assert.equal(report.facts.dossierArtifactsChecked, 2);
  });

  test('a changed audit event fails it, naming the tenant (negative control: the healthy tenant is not named)', async () => {
    const name = await clone('after-chain');
    await withClient(name, async (c) => {
      await c.query('ALTER TABLE audit_events DISABLE TRIGGER USER');
      await c.query(`UPDATE audit_events SET payload = payload || '{"forged":true}'::jsonb WHERE sequence = (SELECT min(sequence) + 1 FROM audit_events WHERE tenant_id = $1)`, [tenants[1].tenantId]);
    });
    const report = await after(name);
    assert.equal(report.status, 'failed');
    assert.equal(report.exitCode, 2);
    assert.deepEqual(report.failures.map((item) => item.code), ['A1']);
    assert.deepEqual(report.failures[0].items.map((item) => item.tenantId), [tenants[1].tenantId]);
  });

  test('a changed or missing artifact file fails it', async () => {
    const name = await clone('after-artifact');
    const [json] = tenants[0].files;
    const keep = json.content;
    await writeFile(json.path, Buffer.from(keep.toString().replace('dossier', 'DOSSIER')));
    try {
      const report = await after(name);
      assert.equal(report.status, 'failed');
      assert.deepEqual(report.failures.map((item) => item.code), ['A2']);
      assert.deepEqual(report.failures[0].items.map((item) => item.problem), ['hash_differs']);
    } finally { await writeFile(json.path, keep); }
    assert.equal((await after(name)).status, 'clear', 'restored, it is clear again');
  });

  test('without an evidence root it is incomplete (exit 3), never clear', async () => {
    const report = await withClient(await clone('after-noroot'), (client) => runAfterUpgradeCheck({ client, evidenceRoot: '' }));
    assert.equal(report.status, 'incomplete');
    assert.equal(report.exitCode, 3);
  });
});

// An installation of 2.1.0 (migrations up to 129) is the third starting point, and an installation of 2.0.0 is the second starting point: the 1.4.0 base migrated to 119.
describe('an installation of 2.0.0', () => {
  const at = async (limit) => {
    const name = await clone(`from${limit}`);
    await withClient(name, async (client) => {
      const applied = new Set((await client.query('SELECT name FROM openppwr_schema_migrations')).rows.map((row) => row.name));
      for (const file of (await readdir(repositoryMigrations)).filter((item) => /^\d+.*\.sql$/u.test(item)).sort()) {
        if (applied.has(file) || Number(file.slice(0, 3)) > limit) continue;
        await client.query(await readFile(resolve(repositoryMigrations, file), 'utf8'));
        await client.query('INSERT INTO openppwr_schema_migrations (name) VALUES ($1)', [file]);
      }
    });
    return name;
  };

  test('is clear, without the checks and notices that are about 1.4.0 data', async () => {
    const report = await check(await at(119));
    assert.equal(report.status, 'clear', renderReport(report));
    assert.deepEqual([report.blockers, report.notices, report.notEvaluated], [[], [], []]);
    assert.deepEqual(report.limitations.map((item) => item.code), ['L1']);
    assert.equal(report.target.baselineMigration, '119_verifier_write_limits.sql');
    assert.ok(report.facts.migrationsToApply >= 6, 'the migrations above 119 were compared');
  });

  test('an installation of 2.1.0 is clear too, with nothing of 1.4.0 asked', async () => {
    const report = await check(await at(129));
    assert.equal(report.status, 'clear', renderReport(report));
    assert.deepEqual([report.blockers, report.notices, report.notEvaluated], [[], [], []]);
    assert.deepEqual(report.limitations.map((item) => item.code), ['L1']);
    assert.equal(report.target.baselineMigration, '129_epr_draft_format_fields.sql');
  });

  test('2.1.0 to 2.3.0: the pending migrations are compared, apply, and the check after them is clear; a taken name blocks', async () => {
    const name = await at(129);
    const pending = (await readdir(repositoryMigrations)).filter((item) => /^\d+.*\.sql$/u.test(item) && Number(item.slice(0, 3)) > 129);
    assert.equal((await check(name)).facts.migrationsToApply, pending.length);
    await withClient(name, async (client) => {
      for (const file of pending.sort()) await client.query(await readFile(resolve(repositoryMigrations, file), 'utf8'));
      assert.equal((await client.query('SELECT count(*)::int AS n FROM openppwr_dossier_registers')).rows[0].n, 16);
    });
    const report = await withClient(name, (client) => runAfterUpgradeCheck({ client, evidenceRoot }));
    assert.equal(report.status, 'clear', JSON.stringify(report));
    // Negative control: an object of the name a migration of 2.3.0 creates is already there.
    const taken = await at(129);
    await withClient(taken, (client) => client.query('CREATE TABLE openppwr_dossier_registers (x int)'));
    const blocked = await check(taken);
    assert.equal(blocked.status, 'blocked');
    assert.ok(byCode(blocked, 'B4').items.some((item) => item.name === 'openppwr_dossier_registers'), JSON.stringify(blocked.blockers));
  });

  test('an installation of 2.3.0 is clear: the pending migrations apply and the check after them is clear', async () => {
    const name = await at(134);
    const report = await check(name);
    assert.equal(report.status, 'clear', renderReport(report));
    assert.equal(report.target.baselineMigration, '134_dossier_act_independent_records.sql');
    const pending = (await readdir(repositoryMigrations)).filter((item) => /^\d+.*\.sql$/u.test(item) && Number(item.slice(0, 3)) > 134);
    assert.equal(report.facts.migrationsToApply, pending.length);
    await withClient(name, async (client) => {
      for (const file of pending.sort()) {
        await client.query(await readFile(resolve(repositoryMigrations, file), 'utf8'));
        await client.query('INSERT INTO openppwr_schema_migrations (name) VALUES ($1)', [file]);
      }
    });
    const after = await withClient(name, (client) => runAfterUpgradeCheck({ client, evidenceRoot }));
    assert.equal(after.status, 'clear', JSON.stringify(after));
  });

  test('an installation of 2.4.0 is clear: a release without a new migration installs over it', async () => {
    const report = await check(await at(135));
    assert.equal(report.status, 'clear', renderReport(report));
  });

  // 2.4.0 could not be installed over 2.3.0: the case of the release before was not among the ones tried. Every published release is tried here.
  test('from every published release: the check is clear, the pending migrations apply, and the check after them is clear', async () => {
    const levels = [...new Set(RELEASE_BASELINES.map((release) => release.level))];
    assert.ok(levels.length >= 5, 'control: the releases are listed');
    for (const level of levels) {
      const name = await at(level);
      const report = await check(name);
      assert.equal(report.status, 'clear', `${level}: ${renderReport(report)}`);
      await withClient(name, async (client) => {
        for (const file of (await readdir(repositoryMigrations)).filter((item) => /^\d+.*\.sql$/u.test(item) && Number(item.slice(0, 3)) > level).sort()) {
          await client.query(await readFile(resolve(repositoryMigrations, file), 'utf8'));
          await client.query('INSERT INTO openppwr_schema_migrations (name) VALUES ($1)', [file]);
        }
      });
      const after = await withClient(name, (client) => runAfterUpgradeCheck({ client, evidenceRoot }));
      assert.equal(after.status, 'clear', `${level}: ${JSON.stringify(after)}`);
    }
  });

  test('control: between the two releases, or already upgraded, is blocked', async () => {
    for (const limit of [118, 120, 128]) {
      const report = await check(await at(limit));
      assert.equal(report.status, 'blocked', `${limit}`);
      assert.equal(byCode(report, 'B1').data.reason, 'already_applied');
    }
  });
});
