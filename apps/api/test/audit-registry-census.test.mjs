// The census of the audit action registry in `privilege-attack.integration.test.mjs` is compared with the migrations without a database.
//
// That integration test lists every (principal, action) pair the registry must hold and fails when the registry differs, but it runs only
// against PostgreSQL, near the end of a long suite. Thirty-one actions registered by migrations 090 to 097 were missing from the list and
// nothing said so until that suite ran. This reads the migrations in order (an unconditional DELETE clears what came before) and the lists
// in the test, and names every pair that is in one and not in the other, in seconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../../../', import.meta.url);

export function registryOfMigrations(directory = new URL('packages/database/migrations/', root)) {
  let registry = new Set();
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = readFileSync(new URL(file, directory), 'utf8');
    // Statements in file order: a bare DELETE empties the registry, an INSERT adds pairs.
    const statements = [...sql.matchAll(/DELETE FROM audit_action_registry\s*;|INSERT INTO audit_action_registry[^;]*?VALUES([\s\S]*?)(?:ON CONFLICT|;)/giu)];
    for (const statement of statements) {
      if (statement[1] === undefined) { registry = new Set(); continue; }
      for (const pair of statement[1].matchAll(/\(\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/gu)) registry.add(`${pair[2]}|${pair[1]}`);
    }
  }
  return registry;
}

export function censusOfTest(source) {
  const start = source.indexOf("test('AUDIT_ACTION_REGISTRY_EQUALS_EMITTER_CENSUS");
  assert.ok(start >= 0, 'the census test is still in the file');
  const end = source.indexOf("\ntest('", start + 10);
  const body = source.slice(start, end < 0 ? undefined : end);
  const listed = new Set();
  for (const pair of body.matchAll(/\[\s*'(openppwr_\w+)'\s*,\s*'([^']+)'\s*\]/gu)) listed.add(`${pair[1]}|${pair[2]}`);
  const from = body.indexOf('const registerActions');
  assert.ok(from >= 0, 'the list of register actions is still in the test');
  for (const action of body.slice(from, body.indexOf('const order', from)).matchAll(/^\s*'([a-z_.0-9]+)',/gmu)) listed.add(`openppwr_app|${action[1]}`);
  return listed;
}

const testSource = readFileSync(new URL('apps/api/test/privilege-attack.integration.test.mjs', root), 'utf8');

test('every action the migrations register is in the census of the privilege test, and the census lists nothing the migrations do not register', () => {
  const registered = registryOfMigrations();
  const listed = censusOfTest(testSource);
  assert.ok(registered.size > 150, `the migrations were read (${registered.size} pairs)`);
  assert.deepEqual([...registered].filter((pair) => !listed.has(pair)).sort(), [], 'registered by a migration, missing from the census');
  assert.deepEqual([...listed].filter((pair) => !registered.has(pair)).sort(), [], 'in the census, registered by no migration');
});

test('negative control: an action missing from the census, and an invented one, are both found', () => {
  const registered = registryOfMigrations();
  const listed = censusOfTest(testSource);
  const withoutOne = new Set(listed); withoutOne.delete('openppwr_app|working_report.generated');
  assert.deepEqual([...registered].filter((pair) => !withoutOne.has(pair)), ['openppwr_app|working_report.generated']);
  const withInvented = new Set(listed); withInvented.add('openppwr_app|invented.action');
  assert.deepEqual([...withInvented].filter((pair) => !registered.has(pair)), ['openppwr_app|invented.action']);
});

test('the reader of the migrations clears the registry at a bare DELETE (migration 027), so the retired worker actions are not expected', () => {
  const registered = registryOfMigrations();
  assert.equal(registered.has('openppwr_worker|evidence.scan.completed'), false);
  assert.equal(registered.has('openppwr_worker|evidence.scan.clean'), true);
});
