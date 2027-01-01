// SPDX-License-Identifier: Apache-2.0
//
// The check that runs before an installation at 1.4.0 is upgraded to 2.0.0.
//
// What it is. A read-only inspection of one installation. It runs in one `READ ONLY` transaction at `REPEATABLE READ`, so the
// numbers it reports belong to one moment and a write attempted by any statement of it is refused by PostgreSQL itself, not by
// the discipline of this file. It reports seven things that stop the upgrade (B1-B7) and seven that do not (I1-I7), and for each
// one it says what to do. A blocker cannot be waved through: there is no option that skips one, and `openppwr-installer upgrade`
// runs this before it takes the backup and before it touches the environment file or the first migration.
//
// What it reports. Identifiers and counts, never a name, a file name, a text field or a credential. A list is cut at LIST_LIMIT
// items and says how many it left out.
//
// What it cannot know, and says so. Scripts of the operator that call `/v1` leave no trace in 1.4.0 (the version does not count
// calls), so I7 is a standing statement and not a finding. Uploaded evidence files are not hashed here (only dossier artifacts
// are, B3); the evidence archive of the backup is what protects them.
//
// Exit codes of the command line: 0 no blocker, 2 at least one blocker, 3 the check could not run or could not evaluate one
// of the seven blockers (an unevaluated blocker is not a pass).
//
//   OPENPPWR_MIGRATION_DATABASE_URL   the migration identity (it must see every tenant: SUPERUSER or BYPASSRLS)
//   OPENPPWR_EVIDENCE_STORAGE_ROOT    where dossier artifacts live (read only is enough)
//   OPENPPWR_CHECK_FREE_BYTES         free space of the file systems the backup and the rewritten tables need (set by the installer)
//
// stdout: the report as one line of JSON. stderr: the same report for a person.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { verifyAuditChain } from './index.mjs';
import { migrationConnectTimeoutMs } from './migrate.mjs';

const { Client } = pg;

export const REPORT_SCHEMA = 'openppwr-upgrade-check-1';
// The last migration of 1.4.0. Everything numbered above it belongs to the release being installed.
export const BASELINE_MIGRATION_NUMBER = 97;
export const BASELINE_MIGRATION_NAME = '097_working_report_audit_action.sql';
// The last migration of 2.0.0, the second release this one is installed over. An installation at exactly this level has passed the change of
// the model and of the API, so the checks and notices about 1.4.0 data do not apply to it.
export const SECOND_BASELINE_MIGRATION_NUMBER = 119;
export const SECOND_BASELINE_MIGRATION_NAME = '119_verifier_write_limits.sql';
// The last migration of 2.1.0. A later build installs over it; it is treated as 2.0.0 is, because no check or notice about 1.4.0 data applies.
export const THIRD_BASELINE_MIGRATION_NUMBER = 129;
export const THIRD_BASELINE_MIGRATION_NAME = '129_epr_draft_format_fields.sql';
// Verified, not merely hoped: every gate of this repository runs PostgreSQL 18, and so does the Compose file of 1.4.0 and of 2.0.0.
// A data directory cannot change its major version under a container upgrade, so an installation that runs another major is
// not one this upgrade has ever been exercised on.
export const SUPPORTED_POSTGRES_MAJORS = Object.freeze([18]);
export const LIST_LIMIT = 50;
const HUMAN_STAFF_ROLES = Object.freeze(['tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor']);
const RELEASE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DEFAULT_MIGRATION_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const DEFAULT_RULE_PACKAGE = resolve(RELEASE_ROOT, 'docs', 'examples', 'ppwr-k1-rule-package.json');

export class UpgradeCheckError extends Error {
  constructor(message) { super(message); this.name = 'UpgradeCheckError'; }
}

const migrationNumber = (name) => Number(/^(\d+)/u.exec(name)?.[1] ?? NaN);
// Every published release an operator may be on. A release that is missing here cannot be upgraded from: `test/upgrade-check.test.mjs` compares
// this list with the previous release the documentation names.
export const RELEASE_BASELINES = Object.freeze([
  { version: '2.0.0', level: SECOND_BASELINE_MIGRATION_NUMBER, name: SECOND_BASELINE_MIGRATION_NAME },
  { version: '2.1.0', level: THIRD_BASELINE_MIGRATION_NUMBER, name: THIRD_BASELINE_MIGRATION_NAME },
  { version: '2.3.0', level: 134, name: '134_dossier_act_independent_records.sql' },
  { version: '2.6.1', level: 137, name: '137_dossier_schema_labels.sql' },
  { version: '2.6.0', level: 137, name: '137_dossier_schema_labels.sql' },
  { version: '2.5.2', level: 136, name: '136_dossier_subject_names.sql' },
  { version: '2.5.1', level: 136, name: '136_dossier_subject_names.sql' },
  { version: '2.5.0', level: 136, name: '136_dossier_subject_names.sql' },
  { version: '2.4.1', level: 135, name: '135_dossier_record_references.sql' },
  { version: '2.4.0', level: 135, name: '135_dossier_record_references.sql' },
]);
const cut = (items) => ({ items: items.slice(0, LIST_LIMIT), truncated: Math.max(0, items.length - LIST_LIMIT) });

function finding(code, kind, title, summary, action, { count = null, items = [], data = {} } = {}) {
  const listed = cut(items);
  return { code, kind, title, summary, action, count: count ?? items.length, items: listed.items, truncated: listed.truncated, data };
}

// ---------------------------------------------------------------------------------------------------------------------------
// B4 needs the names the migrations of the new release create. They are read from the migration files themselves, so a migration
// added later is covered without anyone remembering to extend a list.
// ---------------------------------------------------------------------------------------------------------------------------

const NAME = String.raw`(?:public\.)?"?([A-Za-z_][A-Za-z0-9_$]*)"?`;

function stripSql(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//gu, ' ')
    .replace(/--[^\n]*/gu, ' ')
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)?\$[\s\S]*?\$\1\$/gu, ' $$$$ ')
    .replace(/'(?:[^']|'')*'/gu, "''");
}

// The objects a migration creates without `IF NOT EXISTS` and without `OR REPLACE`, i.e. the ones whose name must be free, and
// the objects it drops (a name a migration drops itself is not a collision with the old one).
export function extractMigrationObjects(sql) {
  const created = [];
  const dropped = [];
  for (const raw of stripSql(sql).split(';')) {
    const statement = raw.replace(/\s+/gu, ' ').trim();
    if (!statement) continue;
    let match;
    if ((match = new RegExp(String.raw`^CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?(?!IF NOT EXISTS)${NAME} ON (?:ONLY )?${NAME}`, 'iu').exec(statement))) created.push({ kind: 'index', name: match[1].toLowerCase(), on: match[2].toLowerCase() });
    else if ((match = new RegExp(String.raw`^CREATE (?:UNLOGGED )?TABLE (?!IF NOT EXISTS)${NAME}`, 'iu').exec(statement))) created.push({ kind: 'table', name: match[1].toLowerCase() });
    else if ((match = new RegExp(String.raw`^CREATE FUNCTION ${NAME} ?\(`, 'iu').exec(statement))) created.push({ kind: 'function', name: match[1].toLowerCase() });
    else if ((match = new RegExp(String.raw`^CREATE (?:CONSTRAINT )?TRIGGER ${NAME} .*? ON ${NAME}`, 'iu').exec(statement))) created.push({ kind: 'trigger', name: match[1].toLowerCase(), on: match[2].toLowerCase() });
    else if ((match = new RegExp(String.raw`^CREATE POLICY ${NAME} ON ${NAME}`, 'iu').exec(statement))) created.push({ kind: 'policy', name: match[1].toLowerCase(), on: match[2].toLowerCase() });
    else if ((match = new RegExp(String.raw`^CREATE (?:MATERIALIZED )?VIEW (?!IF NOT EXISTS)${NAME}`, 'iu').exec(statement))) created.push({ kind: 'table', name: match[1].toLowerCase() });
    else if ((match = new RegExp(String.raw`^CREATE SEQUENCE (?!IF NOT EXISTS)${NAME}`, 'iu').exec(statement))) created.push({ kind: 'table', name: match[1].toLowerCase() });
    else if ((match = new RegExp(String.raw`^CREATE TYPE ${NAME}`, 'iu').exec(statement))) created.push({ kind: 'type', name: match[1].toLowerCase() });
    else if ((match = new RegExp(String.raw`^DROP (TABLE|INDEX|FUNCTION|TRIGGER|POLICY|VIEW|TYPE|SEQUENCE) (?:IF EXISTS )?${NAME}`, 'iu').exec(statement))) {
      const kind = { table: 'table', index: 'index', function: 'function', trigger: 'trigger', policy: 'policy', view: 'table', type: 'type', sequence: 'table' }[match[1].toLowerCase()];
      dropped.push({ kind, name: match[2].toLowerCase() });
    } else if ((match = new RegExp(String.raw`^ALTER TABLE (?:ONLY )?(?:IF EXISTS )?${NAME} (.*)$`, 'iu').exec(statement))) {
      const table = match[1].toLowerCase();
      const rest = match[2];
      for (const column of rest.matchAll(new RegExp(String.raw`(?:^|, )ADD (?:COLUMN (?!IF NOT EXISTS )|(?!COLUMN |IF |CONSTRAINT |CHECK |CHECK\(|UNIQUE|PRIMARY|FOREIGN|EXCLUDE))${NAME}`, 'giu'))) created.push({ kind: 'column', name: column[1].toLowerCase(), on: table });
      for (const constraint of rest.matchAll(new RegExp(String.raw`ADD CONSTRAINT ${NAME}`, 'giu'))) created.push({ kind: 'constraint', name: constraint[1].toLowerCase(), on: table });
      for (const constraint of rest.matchAll(new RegExp(String.raw`DROP CONSTRAINT (?:IF EXISTS )?${NAME}`, 'giu'))) dropped.push({ kind: 'constraint', name: constraint[1].toLowerCase(), on: table });
      for (const column of rest.matchAll(new RegExp(String.raw`DROP COLUMN (?:IF EXISTS )?${NAME}`, 'giu'))) dropped.push({ kind: 'column', name: column[1].toLowerCase(), on: table });
    }
  }
  return { created, dropped };
}

const CATALOG_QUERIES = {
  table: `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind IN ('r','p','v','m','S','f')`,
  index: `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind IN ('i','I')`,
  function: `SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = $1`,
  type: `SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typname = $1`,
  trigger: `SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgname = $1 AND c.relname = $2`,
  policy: `SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = $1 AND tablename = $2`,
  column: `SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT a.attisdropped AND a.attnum > 0 AND a.attname = $1 AND c.relname = $2`,
  constraint: `SELECT 1 FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND k.conname = $1 AND c.relname = $2`,
};

// ---------------------------------------------------------------------------------------------------------------------------
// The checks. Each one receives the context and returns a finding, null (nothing found) or throws (could not be evaluated).
// ---------------------------------------------------------------------------------------------------------------------------

async function checkB1(context) {
  const { applied, migrationFiles } = context;
  const known = new Set(migrationFiles);
  const baseline = migrationFiles.filter((name) => migrationNumber(name) <= BASELINE_MIGRATION_NUMBER);
  const missing = baseline.filter((name) => !applied.has(name));
  const unknown = [...applied].filter((name) => !known.has(name)).sort();
  const newer = migrationFiles.filter((name) => migrationNumber(name) > BASELINE_MIGRATION_NUMBER && applied.has(name));
  const level = Math.max(0, ...[...applied].map(migrationNumber).filter(Number.isFinite));
  context.schemaLevel = level;
  // Exactly the schema of one of the releases above: every migration up to its last one, none above it and none unknown.
  const later = RELEASE_BASELINES.find((release) => release.level === level);
  if (later && unknown.length === 0 && missing.length === 0
    && migrationFiles.every((name) => migrationNumber(name) > later.level || applied.has(name))) {
    context.from = later.version;
    return null;
  }
  if (applied.size === 0) {
    return finding('B1', 'blocker', 'No migration ledger', 'The database has no record of applied migrations, so it is not an OpenPPWR installation at 1.4.0.',
      'Upgrade to this release is supported from 1.4.0, 2.0.0, 2.1.0, 2.3.0, 2.4.0, 2.4.1, 2.5.0, 2.5.1, 2.5.2, 2.6.0 and 2.6.1 only. If this is a new installation, run configure and start instead of upgrade.', { count: 1, data: { reason: 'no_ledger', schemaLevel: 0, requiredLevel: BASELINE_MIGRATION_NUMBER } });
  }
  if (missing.length > 0) {
    return finding('B1', 'blocker', 'The installation is older than 1.4.0',
      `The database is at migration level ${String(level).padStart(3, '0')}; ${missing.length} migration(s) of 1.4.0 (up to ${BASELINE_MIGRATION_NAME}) have not been applied.`,
      'Upgrade to 1.4.0 first, with the installer of 1.4.0, and run this upgrade again. Upgrading to this release is supported from 1.4.0, 2.0.0, 2.1.0, 2.3.0, 2.4.0, 2.4.1, 2.5.0, 2.5.1, 2.5.2, 2.6.0 and 2.6.1 only; nothing has been changed.',
      { count: missing.length, items: missing, data: { reason: 'older', schemaLevel: level, requiredLevel: BASELINE_MIGRATION_NUMBER } });
  }
  if (unknown.length > 0) {
    return finding('B1', 'blocker', 'The database holds migrations that this release does not know',
      `${unknown.length} applied migration(s) are not part of this release, which means the database was changed outside the release it came from, or comes from a later release.`,
      'Do not upgrade. Restore a backup of the installation as it was released, or ask the maintainers about these migration names. Nothing has been changed.',
      { count: unknown.length, items: unknown, data: { reason: 'unknown', schemaLevel: level, requiredLevel: BASELINE_MIGRATION_NUMBER } });
  }
  if (newer.length > 0) {
    return finding('B1', 'blocker', 'The database already carries migrations of this release',
      `${newer.length} migration(s) numbered above ${String(BASELINE_MIGRATION_NUMBER).padStart(3, '0')} are already applied; a previous upgrade stopped part-way, or this installation is already upgraded.`,
      'If an upgrade failed, run `openppwr-installer rollback` to restore the backup that upgrade took, then start again from the release it took the backup of. An installation that holds every migration of this release has nothing to upgrade.',
      { count: newer.length, items: newer, data: { reason: 'already_applied', schemaLevel: level, requiredLevel: BASELINE_MIGRATION_NUMBER } });
  }
  return null;
}

async function checkB2(context) {
  const { client } = context;
  const tenants = (await client.query('SELECT id FROM tenants ORDER BY id')).rows.map((row) => row.id);
  const broken = [];
  // The same verifier the product uses, under the same role and row-level security the product runs it with, one tenant at a time.
  // The migration identity sees every tenant at once, which is not the chain of any one of them.
  await client.query('SET LOCAL ROLE openppwr_app');
  try {
    for (const tenantId of tenants) {
      await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [tenantId]);
      const result = await verifyAuditChain(client);
      if (!result.valid) {
        const position = result.failedEventId
          ? (await client.query('SELECT sequence::text AS sequence FROM audit_events WHERE event_id = $1', [result.failedEventId])).rows[0]?.sequence ?? null
          : null;
        broken.push({ tenantId, firstInvalidEventId: result.failedEventId ?? null, firstInvalidSequence: position, events: result.count });
      }
    }
  } finally {
    await client.query('RESET ROLE');
    await client.query(`SELECT set_config('openppwr.tenant_id', '', true)`);
  }
  if (broken.length === 0) { context.facts.auditChainsChecked = tenants.length; return null; }
  return finding('B2', 'blocker', 'The audit chain of a tenant is broken',
    `${broken.length} of ${tenants.length} tenant(s) have an audit chain that does not verify; the first invalid event of each is listed. An upgrade does not repair a chain and would carry the break into 2.0.0.`,
    'Do not upgrade. Find out how the audit table changed (restore the last backup whose chain verifies if you cannot), then run the check again. Nothing has been changed.',
    { count: broken.length, items: broken, data: { tenantsChecked: tenants.length } });
}

async function checkB3(context) {
  const { client, evidenceRoot } = context;
  const artifacts = (await client.query('SELECT tenant_id, id, storage_key, sha256, size_bytes::text AS size_bytes FROM dossier_artifacts ORDER BY tenant_id, id')).rows;
  if (artifacts.length === 0) { context.facts.dossierArtifactsChecked = 0; return null; }
  if (!evidenceRoot) throw new UpgradeCheckError('the evidence storage root is not set, so dossier artifacts cannot be read');
  const root = resolve(evidenceRoot);
  try { await readdir(root); } catch { throw new UpgradeCheckError('the evidence storage root cannot be read, so dossier artifacts cannot be checked'); }
  const problems = [];
  for (const artifact of artifacts) {
    const report = (problem) => problems.push({ tenantId: artifact.tenant_id, artifactId: artifact.id, problem });
    if (!/^[0-9a-f]{64}$/u.test(artifact.sha256 ?? '')) { report('no_recorded_hash'); continue; }
    const target = resolve(root, artifact.storage_key ?? '');
    if (!artifact.storage_key || !target.startsWith(`${root}${sep}`) || !artifact.storage_key.startsWith(`${artifact.tenant_id}/`)) { report('path_invalid'); continue; }
    let stat;
    try { stat = await lstat(target); } catch { report('missing'); continue; }
    if (!stat.isFile()) { report('not_a_regular_file'); continue; }
    if (String(stat.size) !== artifact.size_bytes) { report('size_differs'); continue; }
    const hash = createHash('sha256');
    try { for await (const chunk of createReadStream(target)) hash.update(chunk); } catch { report('unreadable'); continue; }
    if (hash.digest('hex') !== artifact.sha256) report('hash_differs');
  }
  context.facts.dossierArtifactsChecked = artifacts.length;
  if (problems.length === 0) return null;
  return finding('B3', 'blocker', 'A dossier artifact is missing or changed',
    `${problems.length} of ${artifacts.length} stored dossier artifact(s) are missing, unreadable or do not match the size and SHA-256 recorded when they were made. 2.0.0 promises that every dossier of 1.x stays verifiable, which needs these bytes.`,
    'Restore the listed files from a backup (the evidence archive of a backup holds them) and run the check again. Do not upgrade first. Nothing has been changed.',
    { count: problems.length, items: problems, data: { artifactsChecked: artifacts.length } });
}

async function checkB4(context) {
  const { client, migrationDirectory, migrationFiles, applied } = context;
  const pending = migrationFiles.filter((name) => migrationNumber(name) > BASELINE_MIGRATION_NUMBER && !applied.has(name));
  const created = [];
  const dropped = [];
  for (const name of pending) {
    const objects = extractMigrationObjects(await readFile(resolve(migrationDirectory, name), 'utf8'));
    for (const object of objects.created) created.push({ migration: name, ...object });
    dropped.push(...objects.dropped);
  }
  const exempt = (object) => dropped.some((drop) => drop.kind === object.kind && drop.name === object.name && (drop.on ?? null) === (object.on ?? null));
  const collisions = [];
  for (const object of created) {
    if (exempt(object)) continue;
    const parameters = ['trigger', 'policy', 'column', 'constraint'].includes(object.kind) ? [object.name, object.on] : [object.name];
    if ((await client.query(CATALOG_QUERIES[object.kind], parameters)).rowCount > 0) collisions.push({ migration: object.migration, kind: object.kind, name: object.name, ...(object.on ? { on: object.on } : {}) });
  }
  context.facts.migrationsToApply = pending.length;
  context.facts.objectNamesChecked = created.length;
  if (collisions.length === 0) return null;
  return finding('B4', 'blocker', 'Database objects already use names that this release creates',
    `${collisions.length} object(s) in the database have the name of an object that a migration of this release creates; the migration would stop on the first of them.`,
    'Do not upgrade. Rename or remove the listed objects only if you created them yourself (they are not part of the installed release), then run the check again. Nothing has been changed.',
    { count: collisions.length, items: collisions, data: { namesChecked: created.length, migrationsToApply: pending.length } });
}

async function directoryBytes(root) {
  let total = 0;
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) total += (await lstat(path)).size;
    }
  }
  return total;
}

async function checkB5(context) {
  const { client, evidenceRoot, freeBytes } = context;
  if (!Number.isFinite(freeBytes) || freeBytes < 0) throw new UpgradeCheckError('the free space of the host was not supplied (OPENPPWR_CHECK_FREE_BYTES), so it cannot be compared');
  const databaseBytes = Number((await client.query('SELECT pg_database_size(current_database())::text AS bytes')).rows[0].bytes);
  let evidenceBytes = 0;
  let evidenceKnown = false;
  if (evidenceRoot) { try { evidenceBytes = await directoryBytes(resolve(evidenceRoot)); evidenceKnown = true; } catch { /* reported in the data below */ } }
  const required = databaseBytes * 2 + evidenceBytes;
  context.facts.databaseBytes = databaseBytes;
  context.facts.evidenceBytes = evidenceKnown ? evidenceBytes : null;
  context.facts.requiredFreeBytes = required;
  context.facts.availableFreeBytes = freeBytes;
  if (freeBytes >= required) return null;
  return finding('B5', 'blocker', 'Not enough free disk space',
    `The backup and the rewriting of tables need about ${required} bytes (twice the database, ${databaseBytes} bytes, plus the evidence store, ${evidenceKnown ? evidenceBytes : 'size unknown'} bytes); ${freeBytes} bytes are free. ${required - freeBytes} bytes are missing.`,
    'Free that space on the file system of the backup directory and of the Docker data directory (the smaller of the two was measured), then run the check again. Nothing has been changed.',
    { count: 1, data: { databaseBytes, evidenceBytes: evidenceKnown ? evidenceBytes : null, requiredBytes: required, freeBytes, missingBytes: required - freeBytes } });
}

async function checkB6(context) {
  const number = Number((await context.client.query('SHOW server_version_num')).rows[0].server_version_num);
  const major = Math.floor(number / 10000);
  context.facts.postgresMajor = major;
  if (SUPPORTED_POSTGRES_MAJORS.includes(major)) return null;
  return finding('B6', 'blocker', 'PostgreSQL version is not supported by 2.0.0',
    `The database runs PostgreSQL ${major}; 2.0.0 is exercised on PostgreSQL ${SUPPORTED_POSTGRES_MAJORS.join(', ')} only.`,
    `Move the database to PostgreSQL ${SUPPORTED_POSTGRES_MAJORS.join(' or ')} (a dump and restore into a server of that major), then run the check again. Nothing has been changed.`,
    { count: 1, data: { postgresMajor: major, supportedMajors: [...SUPPORTED_POSTGRES_MAJORS] } });
}

async function checkB7(context) {
  // The key of a gap in 2.0.0 is (tenant, subject kind, subject key, rule, cause). Every gap of 1.4.0 is about a packaging and its
  // subject key is the packaging identifier, so two gaps collide exactly when they share a packaging, a rule and a cause.
  const rows = (await context.client.query(
    `SELECT tenant_id, packaging_id, rule_id, deduplication_key, count(*)::int AS gaps, array_agg(id ORDER BY id) AS gap_ids
       FROM gaps GROUP BY tenant_id, packaging_id, rule_id, deduplication_key HAVING count(*) > 1 ORDER BY tenant_id, packaging_id, rule_id, deduplication_key`)).rows;
  if (rows.length === 0) return null;
  return finding('B7', 'blocker', 'Two gaps share one cause of one packaging',
    `${rows.length} group(s) of gaps are about the same packaging, rule and cause, which the 2.0.0 key of a gap does not allow.`,
    'Close or merge the duplicate gaps (keep the one with the history you need) and run the check again. Nothing has been changed.',
    { count: rows.length, items: rows.map((row) => ({ tenantId: row.tenant_id, packagingId: row.packaging_id, ruleId: row.rule_id, gaps: row.gaps, gapIds: row.gap_ids.slice(0, 10) })) });
}

const count = async (client, sql, parameters = []) => Number((await client.query(sql, parameters)).rows[0].n);

async function checkI1(context) {
  const n = await count(context.client, 'SELECT count(*)::int AS n FROM packaging WHERE packaging_level IS NULL');
  return n === 0 ? null : finding('I1', 'notice', 'Packaging without a packaging level', `${n} packaging record(s) have no packaging level.`,
    'Set the level (sales, grouped, transport, ecommerce) of these records after the upgrade. Until then a rule that needs the level answers UNKNOWN for them; nothing is guessed from the old type.', { count: n });
}

async function checkI2(context) {
  const n = await count(context.client,
    `SELECT count(*)::int AS n FROM packaging p WHERE p.country IS NOT NULL AND p.country ~ '^[A-Z]{2}$'
        AND NOT EXISTS (SELECT 1 FROM packaging_markets m WHERE m.tenant_id = p.tenant_id AND m.packaging_id = p.id AND m.country_code = p.country)`);
  return n === 0 ? null : finding('I2', 'notice', 'Packaging with a country and no market row', `${n} packaging record(s) name a country that the market table does not know.`,
    'The upgrade adds one market row for each, stating only that country (marked as backfilled from the packaging country). Review the markets of these records after the upgrade.', { count: n });
}

async function checkI3(context) {
  const n = await count(context.client,
    `SELECT count(*)::int AS n FROM packaging p WHERE p.recycled_content_pct IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM boms b
          JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
          JOIN components c ON c.tenant_id = l.tenant_id AND c.id = l.component_id
          LEFT JOIN materials m ON m.tenant_id = c.tenant_id AND m.id = c.material_id
         WHERE b.tenant_id = p.tenant_id AND b.packaging_id = p.id AND b.status = 'approved'
           AND (c.recycled_content_pct IS NOT NULL OR m.recycled_content_pct IS NOT NULL))`);
  return n === 0 ? null : finding('I3', 'notice', 'Recycled share held only in the old packaging field', `${n} packaging record(s) have a recycled share in the old field and no approved bill of materials that states one.`,
    'Writing the old field is removed in 2.0.0 and it is shown read-only. State the share through the bill of materials (components and materials) for these records.', { count: n });
}

async function checkI4(context) {
  const { client } = context;
  const today = new Date().toISOString().slice(0, 10);
  const rules = (await client.query(
    `SELECT tenant_id, rule_id, version, ARRAY(SELECT t FROM jsonb_array_elements_text(applicability->'packagingTypes') t WHERE t IN ('reusable','ecommerce') ORDER BY t) AS types
       FROM rule_versions WHERE lifecycle_status IN ('draft','approved') AND effective_from <= $1 AND (effective_to IS NULL OR effective_to >= $1)
        AND jsonb_typeof(applicability->'packagingTypes') = 'array' AND applicability->'packagingTypes' ?| ARRAY['reusable','ecommerce'] ORDER BY tenant_id, rule_id, version`, [today])).rows;
  const packages = (await client.query(`SELECT tenant_id, package_id, package_version, schema_version FROM rule_packages WHERE schema_version = 'rule-package-1' ORDER BY tenant_id, package_id, package_version`)).rows;
  if (rules.length === 0 && packages.length === 0) return null;
  const items = [
    ...rules.map((row) => ({ tenantId: row.tenant_id, kind: 'rule', ruleId: row.rule_id, version: row.version, packagingTypes: row.types })),
    ...packages.map((row) => ({ tenantId: row.tenant_id, kind: 'package', packageId: row.package_id, packageVersion: row.package_version, format: row.schema_version })),
  ];
  return finding('I4', 'notice', 'Rules and packages in the old format', `${rules.length} rule version(s) in force name the packaging types reusable or ecommerce, and ${packages.length} loaded package(s) are in format 1.`,
    'They stay loadable and keep producing the same results. After the upgrade, load the rule package in format 2, which states packaging levels and reusability instead of the type.', { count: items.length, items, data: { rulesInForce: rules.length, packagesInFormat1: packages.length } });
}

async function checkI5(context) {
  const path = context.rulePackagePath;
  let rulePackage;
  try { rulePackage = JSON.parse(await readFile(path, 'utf8')); } catch { throw new UpgradeCheckError('the rule package shipped with this release could not be read'); }
  const changed = [...new Set((rulePackage.rules ?? []).filter((rule) => rule.subjectKind && rule.subjectKind !== 'packaging').map((rule) => rule.ruleId))].sort();
  context.facts.rulePackageVersion = rulePackage.packageVersion ?? null;
  if (changed.length === 0) return null;
  const n = await count(context.client, `SELECT count(*)::int AS n FROM gaps WHERE status <> 'closed' AND rule_id = ANY($1)`, [changed]);
  return n === 0 ? null : finding('I5', 'notice', 'Open gaps of rules that change their subject', `${n} open gap(s) belong to ${changed.length} rule(s) that the package shipped with this release no longer evaluates per packaging.`,
    'They stay as history once the new package is loaded; new gaps are raised on the new subjects. Close or assign the open ones first if you want them settled before the change.', { count: n, data: { rulesChangingSubject: changed.length, rulePackageVersion: rulePackage.packageVersion ?? null } });
}

async function checkI6(context) {
  const rows = (await context.client.query(
    `SELECT tenant_id, role, count(*)::int AS accounts FROM identities WHERE active AND role = ANY($1) GROUP BY tenant_id, role HAVING count(*) = 1 ORDER BY tenant_id, role`, [HUMAN_STAFF_ROLES])).rows;
  return rows.length === 0 ? null : finding('I6', 'notice', 'A staff role served by one shared account', `${rows.length} role(s) of a tenant have exactly one active account, which is therefore shared by everyone who holds the role.`,
    'After the upgrade, create a named account for each person in the role (2.0.0 has named staff accounts) and block the shared one.', { count: rows.length, items: rows.map((row) => ({ tenantId: row.tenant_id, role: row.role })) });
}

const BLOCKER_CHECKS = [['B2', checkB2], ['B3', checkB3], ['B4', checkB4], ['B7', checkB7]];
// From 2.0.0 the key of a gap already is the one B7 asks about, and the notices describe changes that happened with 2.0.0.
const BLOCKER_CHECKS_FROM_2_0 = BLOCKER_CHECKS.filter(([code]) => code !== 'B7');
const NOTICE_CHECKS = [['I1', checkI1], ['I2', checkI2], ['I3', checkI3], ['I4', checkI4], ['I5', checkI5], ['I6', checkI6]];

export const LIMITATIONS = Object.freeze([{
  code: 'I7', kind: 'information', title: 'Scripts of yours that call /v1',
  summary: 'This check cannot see them: 1.4.0 does not count calls, so a script, a connector or a scheduled job of yours that calls the /v1 API leaves no trace to read.',
  action: 'List your own callers and change them to /v2 before you upgrade; the table of replacements (docs/api/V1_TO_V2.md) names the /v2 route for every /v1 route. In 2.0.0 a /v1 request is answered 410 with the replacement.',
}, {
  code: 'L1', kind: 'information', title: 'Uploaded evidence files',
  summary: 'Only dossier artifacts are hashed (B3). Uploaded evidence files are not read by this check.',
  action: 'The evidence archive of the backup that `upgrade` takes holds them; keep that backup until the upgraded installation has been accepted.',
}]);

// ---------------------------------------------------------------------------------------------------------------------------

export async function runUpgradeCheck({
  client,
  migrationDirectory = DEFAULT_MIGRATION_DIRECTORY,
  evidenceRoot = process.env.OPENPPWR_EVIDENCE_STORAGE_ROOT,
  freeBytes = process.env.OPENPPWR_CHECK_FREE_BYTES === undefined ? Number.NaN : Number(process.env.OPENPPWR_CHECK_FREE_BYTES),
  rulePackagePath = process.env.OPENPPWR_RULE_PACKAGE_PATH || DEFAULT_RULE_PACKAGE,
} = {}) {
  const migrationFiles = (await readdir(migrationDirectory)).filter((name) => /^\d+.*\.sql$/u.test(name)).sort();
  const facts = {};
  const context = { client, migrationDirectory, migrationFiles, evidenceRoot, freeBytes, rulePackagePath, facts, applied: new Set(), schemaLevel: 0 };
  const blockers = [];
  const notices = [];
  const notEvaluated = [];
  // One transaction, read only, one snapshot. Anything in this file that tried to write would be refused by the server.
  await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
  try {
    const role = (await client.query('SELECT rolsuper OR rolbypassrls AS exempt FROM pg_roles WHERE rolname = current_user')).rows[0];
    if (!role?.exempt) throw new UpgradeCheckError('the connecting role neither is a superuser nor bypasses row-level security, so it cannot see every tenant; use the migration identity');
    const run = async (code, kind, check) => {
      await client.query('SAVEPOINT upgrade_check_step');
      try {
        const result = await check(context);
        await client.query('RELEASE SAVEPOINT upgrade_check_step');
        if (result) (kind === 'blocker' ? blockers : notices).push(result);
        return true;
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT upgrade_check_step');
        await client.query('RESET ROLE');
        notEvaluated.push({ code, kind, reason: error instanceof UpgradeCheckError ? error.message : `the check failed: ${String(error.message).slice(0, 200)}` });
        return false;
      }
    };
    // The ledger first: every other check reads tables that only the 1.4.0 schema has.
    const ledger = (await client.query(`SELECT to_regclass('public.openppwr_schema_migrations') AS ledger`)).rows[0].ledger;
    if (ledger) context.applied = new Set((await client.query('SELECT name FROM openppwr_schema_migrations')).rows.map((row) => row.name));
    await run('B1', 'blocker', checkB1);
    const schemaIsBaseline = blockers.every((item) => item.code !== 'B1');
    // B5 and B6 do not depend on the schema, so they are answered even when B1 stops the upgrade.
    await run('B5', 'blocker', checkB5);
    await run('B6', 'blocker', checkB6);
    if (schemaIsBaseline) {
      const secondBaseline = Boolean(context.from);
      for (const [code, check] of secondBaseline ? BLOCKER_CHECKS_FROM_2_0 : BLOCKER_CHECKS) await run(code, 'blocker', check);
      for (const [code, check] of secondBaseline ? [] : NOTICE_CHECKS) await run(code, 'notice', check);
    } else {
      for (const [code] of [...BLOCKER_CHECKS, ...NOTICE_CHECKS]) notEvaluated.push({ code, kind: code.startsWith('B') ? 'blocker' : 'notice', reason: 'skipped: the installation is not at the 1.4.0 schema (B1), so its tables are not the ones this check reads' });
    }
  } finally {
    await client.query('ROLLBACK');
  }
  const order = (items) => items.sort((a, b) => a.code.localeCompare(b.code));
  // An unevaluated blocker is not a pass: only a blocker found makes the answer 'blocked', and only all seven answered makes it 'clear'.
  const status = blockers.length > 0 ? 'blocked' : notEvaluated.some((item) => item.kind === 'blocker') ? 'incomplete' : 'clear';
  return {
    schema: REPORT_SCHEMA,
    status,
    exitCode: status === 'clear' ? 0 : status === 'blocked' ? 2 : 3,
    target: { migrationLevel: Math.max(...migrationFiles.map(migrationNumber)), baselineMigration: RELEASE_BASELINES.find((release) => release.version === context.from)?.name ?? BASELINE_MIGRATION_NAME },
    facts: { schemaLevel: context.schemaLevel, ...facts },
    blockers: order(blockers),
    notices: order(notices),
    notEvaluated: order(notEvaluated),
    // I7 is about /v1, which 2.0.0 already removed.
    limitations: context.from ? LIMITATIONS.filter((item) => item.code !== 'I7') : LIMITATIONS,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------
// The report for a person.
// ---------------------------------------------------------------------------------------------------------------------------

function renderItem(item) {
  const parts = Object.entries(item).map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(',') : value}`);
  return `      - ${parts.join(' ')}`;
}

function renderFinding(entry) {
  const lines = [`  ${entry.code}  ${entry.title}`, `      ${entry.summary}`];
  for (const item of entry.items) lines.push(typeof item === 'string' ? `      - ${item}` : renderItem(item));
  if (entry.truncated > 0) lines.push(`      ... and ${entry.truncated} more (the JSON report lists the first ${LIST_LIMIT} only)`);
  lines.push(`      What to do: ${entry.action}`);
  return lines.join('\n');
}

export function renderReport(report) {
  const lines = [`OpenPPWR upgrade check (read-only; nothing was changed)`, ''];
  const label = { clear: 'CLEAR: no blocker found.', blocked: `BLOCKED: ${report.blockers.length} blocker(s). The upgrade will not start.`, incomplete: 'INCOMPLETE: a blocker could not be evaluated. The upgrade will not start.' }[report.status];
  lines.push(label, '');
  if (report.blockers.length > 0) { lines.push('Blockers', ...report.blockers.map(renderFinding), ''); }
  if (report.notices.length > 0) { lines.push('Notices (they do not stop the upgrade)', ...report.notices.map(renderFinding), ''); }
  if (report.notEvaluated.length > 0) { lines.push('Not evaluated', ...report.notEvaluated.map((item) => `  ${item.code}  ${item.reason}`), ''); }
  lines.push('This check cannot see', ...report.limitations.map((item) => `  ${item.code}  ${item.title}: ${item.summary}\n      What to do: ${item.action}`));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------------

// The second check of SPEC_2.0.0 section 7.2, run by the installer after the migrations of the upgrade: the audit chain of every tenant still verifies and
// every stored dossier artifact still has the size and the SHA-256 recorded when it was made. The same two checks as B2 and B3, on the upgraded database.
// Read only. Exit 0: clear. 2: something differs (the upgrade has failed and the installer says how to go back). 3: the check could not finish.
export async function runAfterUpgradeCheck({ client, evidenceRoot = process.env.OPENPPWR_EVIDENCE_STORAGE_ROOT } = {}) {
  const facts = {}; const failures = []; const notEvaluated = [];
  await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
  try {
    const role = (await client.query('SELECT rolsuper OR rolbypassrls AS exempt FROM pg_roles WHERE rolname = current_user')).rows[0];
    if (!role?.exempt) throw new UpgradeCheckError('the connecting role neither is a superuser nor bypasses row-level security, so it cannot see every tenant; use the migration identity');
    for (const [code, check] of [['A1', checkB2], ['A2', checkB3]]) {
      await client.query('SAVEPOINT after_check_step');
      try {
        const result = await check({ client, evidenceRoot, facts });
        await client.query('RELEASE SAVEPOINT after_check_step');
        if (result) failures.push({ code, title: result.title, count: result.count, items: result.items, truncated: result.truncated });
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT after_check_step'); await client.query('RESET ROLE');
        notEvaluated.push({ code, reason: error instanceof UpgradeCheckError ? error.message : `the check failed: ${String(error.message).slice(0, 200)}` });
      }
    }
  } finally { await client.query('ROLLBACK').catch(() => {}); }
  const status = failures.length ? 'failed' : notEvaluated.length ? 'incomplete' : 'clear';
  return { schema: 'openppwr-upgrade-after-check-1', status, exitCode: failures.length ? 2 : notEvaluated.length ? 3 : 0, failures, notEvaluated, facts };
}

export async function main(environment = process.env) {
  const connectionString = environment.OPENPPWR_MIGRATION_DATABASE_URL;
  if (!connectionString) throw new UpgradeCheckError('OPENPPWR_MIGRATION_DATABASE_URL is required.');
  const client = new Client({ connectionString, connectionTimeoutMillis: migrationConnectTimeoutMs(environment), application_name: 'openppwr-upgrade-check' });
  await client.connect();
  try {
    const report = process.argv.includes('--after') ? await runAfterUpgradeCheck({ client }) : await runUpgradeCheck({ client });
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (report.schema === REPORT_SCHEMA) process.stderr.write(`${renderReport(report)}\n`);
    return report.exitCode;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    process.stderr.write(`openppwr upgrade check could not run: ${error.message}\n`);
    process.exitCode = 3;
  });
}
