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

// `clause` is what follows the table name in a DELETE: empty (everything goes) or WHERE allowed_principal = '<p>' [AND action_pattern IN ('a', 'b') | = 'a'].
// A clause of any other shape is refused rather than guessed at, so that a migration written differently makes this test fail instead of drift.
export function deleteFromRegistry(registry, clause, file = '') {
  const where = clause.trim();
  if (where === '') return new Set();
  const match = /^WHERE\s+allowed_principal\s*=\s*'([^']+)'(?:\s+AND\s+action_pattern\s*(?:=\s*'([^']+)'|IN\s*\(([^)]*)\)))?$/iu.exec(where.replace(/\s+/gu, ' '));
  assert.ok(match, `the reader does not understand this DELETE in ${file}: ${where}`);
  const patterns = match[2] !== undefined ? [match[2]] : match[3] !== undefined ? [...match[3].matchAll(/'([^']+)'/gu)].map((item) => item[1]) : null;
  const kept = new Set();
  for (const pair of registry) {
    const [principal, action] = pair.split('|');
    if (principal === match[1] && (patterns === null || patterns.includes(action))) continue;
    kept.add(pair);
  }
  return kept;
}

export function registryOfMigrations(directory = new URL('packages/database/migrations/', root)) {
  let registry = new Set();
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = readFileSync(new URL(file, directory), 'utf8');
    // Statements in file order: a bare DELETE empties the registry, a DELETE with a WHERE removes the pairs it names (migration 115 moves the
    // assessor's closing actions to the verifier), an INSERT adds pairs. The state is the one after all migrations, as the database holds it.
    const statements = [...sql.matchAll(/DELETE FROM audit_action_registry([^;]*);|INSERT INTO audit_action_registry[^;]*?VALUES([\s\S]*?)(?:ON CONFLICT|;)/giu)];
    for (const statement of statements) {
      if (statement[2] === undefined) { registry = deleteFromRegistry(registry, statement[1], file); continue; }
      for (const pair of statement[2].matchAll(/\(\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/gu)) registry.add(`${pair[2]}|${pair[1]}`);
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

test('the reader understands a DELETE with a WHERE (migration 115), and refuses one it does not understand', () => {
  const before = new Set(['openppwr_assessor|a.done', 'openppwr_assessor|b.done', 'openppwr_verifier|a.done', 'openppwr_app|c.done']);
  assert.deepEqual([...deleteFromRegistry(before, " WHERE allowed_principal = 'openppwr_assessor'\n AND action_pattern IN ('a.done')")].sort(), ['openppwr_app|c.done', 'openppwr_assessor|b.done', 'openppwr_verifier|a.done']);
  assert.deepEqual([...deleteFromRegistry(before, " WHERE allowed_principal = 'openppwr_assessor'")].sort(), ['openppwr_app|c.done', 'openppwr_verifier|a.done']);
  assert.equal(deleteFromRegistry(before, '').size, 0);
  assert.throws(() => deleteFromRegistry(before, " WHERE action_pattern LIKE 'a%'"), /does not understand/u);
  // The real state: the assessor no longer holds the closing actions, the verifier does.
  const registered = registryOfMigrations();
  assert.ok(!registered.has('openppwr_assessor|assessment_run.completed') && registered.has('openppwr_verifier|assessment_run.completed'));
});

test('the reader of the migrations clears the registry at a bare DELETE (migration 027), so the retired worker actions are not expected', () => {
  const registered = registryOfMigrations();
  assert.equal(registered.has('openppwr_worker|evidence.scan.completed'), false);
  assert.equal(registered.has('openppwr_worker|evidence.scan.clean'), true);
});
