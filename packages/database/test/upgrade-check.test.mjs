// SPDX-License-Identifier: Apache-2.0
//
// The parts of the check before the upgrade that need no database: reading the names that the migrations of the next release create
// (B4), the report for a person, and the promise that every code of the specification has a place in the report.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BASELINE_MIGRATION_NAME, LIMITATIONS, RELEASE_BASELINES, SUPPORTED_POSTGRES_MAJORS, extractMigrationObjects, renderReport } from '../src/upgrade-check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const migrations = resolve(here, '..', 'migrations');
const names = (objects) => objects.map((item) => `${item.kind}:${item.on ? `${item.on}.` : ''}${item.name}`);

test('names are read from creating statements, and only from those that fail when the name is taken', () => {
  const { created } = extractMigrationObjects(`
    CREATE TABLE widgets (id integer);
    CREATE TABLE IF NOT EXISTS gadgets (id integer);
    CREATE TEMPORARY TABLE scratch (id integer);
    CREATE UNIQUE INDEX widgets_one ON widgets (id);
    CREATE INDEX IF NOT EXISTS widgets_two ON widgets (id);
    CREATE FUNCTION make_widget(a integer) RETURNS integer LANGUAGE sql AS $f$ CREATE TABLE inside_a_body (x integer); SELECT a $f$;
    CREATE OR REPLACE FUNCTION replaced() RETURNS integer LANGUAGE sql AS 'SELECT 1';
    CREATE TRIGGER widgets_guard BEFORE INSERT ON widgets FOR EACH ROW EXECUTE FUNCTION make_widget();
    CREATE POLICY tenant_isolation ON widgets USING (true);
    ALTER TABLE packaging ADD COLUMN level text, ADD COLUMN IF NOT EXISTS kept text, ADD CONSTRAINT level_ok CHECK (level IS NOT NULL);
    -- CREATE TABLE in_a_comment (x integer);
    /* CREATE TABLE in_a_block_comment (x integer); */
    SELECT 'CREATE TABLE in_a_string (x integer)';
  `);
  assert.deepEqual(names(created).sort(), [
    'column:packaging.level', 'constraint:packaging.level_ok', 'function:make_widget', 'index:widgets.widgets_one',
    'policy:widgets.tenant_isolation', 'table:widgets', 'trigger:widgets.widgets_guard',
  ].sort());
});

test('a name the same migration drops first is not a collision with an old object', () => {
  const { created, dropped } = extractMigrationObjects('DROP TABLE IF EXISTS widgets; CREATE TABLE widgets (id integer); ALTER TABLE t DROP CONSTRAINT c; ALTER TABLE t ADD CONSTRAINT c CHECK (true);');
  assert.deepEqual(names(created).sort(), ['constraint:t.c', 'table:widgets']);
  assert.deepEqual(names(dropped).sort(), ['constraint:t.c', 'table:widgets']);
});

test('the migrations of the next release yield names, among them the ones the specification calls out (control for B4)', () => {
  const files = readdirSync(migrations).filter((name) => Number(name.slice(0, 3)) > 97).sort();
  assert.ok(files.length >= 10, 'there are migrations above 097 in this tree');
  const all = files.flatMap((name) => extractMigrationObjects(readFileSync(resolve(migrations, name), 'utf8')).created);
  const found = new Set(names(all));
  for (const expected of ['table:assessment_runs', 'table:review_freeze_runs', 'table:survey_requests', 'function:openppwr_subject_key', 'column:gaps.subject_kind', 'column:assessments.run_id']) assert.ok(found.has(expected), `${expected} is read from the migrations`);
  assert.ok(all.length > 50, `only ${all.length} names were read`);
});

test('the baseline is the last migration of 1.4.0 and exists in this tree; only PostgreSQL 18 is stated as supported', () => {
  assert.ok(readdirSync(migrations).includes(BASELINE_MIGRATION_NAME));
  assert.ok(!readdirSync(migrations).some((name) => name > BASELINE_MIGRATION_NAME && name < '098'), 'nothing sits between 097 and 098');
  assert.deepEqual([...SUPPORTED_POSTGRES_MAJORS], [18]);
});

test('what the check cannot see is stated in every report, I7 first', () => {
  assert.equal(LIMITATIONS[0].code, 'I7');
  assert.match(LIMITATIONS[0].summary, /\/v1/u);
  assert.match(LIMITATIONS[0].summary, /cannot see/u);
  assert.match(LIMITATIONS[0].action, /V1_TO_V2/u);
});

test('every code of the specification has a place in the module: B1-B7, I1-I6 and the standing I7', () => {
  const text = readFileSync(resolve(here, '..', 'src', 'upgrade-check.mjs'), 'utf8');
  for (const code of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'I1', 'I2', 'I3', 'I4', 'I5', 'I6']) assert.match(text, new RegExp(`finding\\('${code}'`, 'u'), `${code} has a finding`);
  assert.match(text, /code: 'I7'/u);
});

test('the printed report names each finding with what to do, cuts nothing silently, and ends with what it cannot see', () => {
  const report = {
    status: 'blocked', exitCode: 2,
    blockers: [{ code: 'B7', title: 'Two gaps share one cause', summary: '2 group(s).', action: 'Merge them.', count: 2, items: [{ tenantId: 't1', gaps: 2 }], truncated: 1, data: {} }],
    notices: [{ code: 'I1', title: 'Packaging without a level', summary: '3 record(s).', action: 'Set the level.', count: 3, items: [], truncated: 0, data: {} }],
    notEvaluated: [{ code: 'I5', kind: 'notice', reason: 'the rule package could not be read' }],
    limitations: LIMITATIONS,
  };
  const text = renderReport(report);
  assert.match(text, /BLOCKED: 1 blocker\(s\)\. The upgrade will not start\./u);
  assert.match(text, /B7 {2}Two gaps share one cause/u);
  assert.match(text, /- tenantId=t1 gaps=2/u);
  assert.match(text, /and 1 more/u);
  assert.match(text, /What to do: Merge them\./u);
  assert.match(text, /Notices \(they do not stop the upgrade\)/u);
  assert.match(text, /Not evaluated\n {2}I5 {2}the rule package could not be read/u);
  assert.match(text, /This check cannot see\n {2}I7/u);
});

// 2.4.0 was published without 2.3.0 here, so its installer refused every installation of the release before it.
test('the previous release the documentation names is one the check upgrades from, and each baseline is a migration file', () => {
  const info = readFileSync(resolve(here, '..', '..', '..', 'apps', 'web', 'src', 'release-info.js'), 'utf8');
  const previous = /^\s*previous: '([^']+)'/mu.exec(info)[1];
  const level = Number(/^\s*previousMigration: '(\d+)'/mu.exec(info)[1]);
  assert.equal(RELEASE_BASELINES.find((release) => release.version === previous)?.level, level, `no baseline for ${previous} at migration ${level}`);
  const files = new Set(readdirSync(migrations));
  for (const release of RELEASE_BASELINES) {
    assert.ok(files.has(release.name), release.name);
    assert.equal(Number(release.name.slice(0, 3)), release.level, release.name);
  }
});
