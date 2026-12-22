import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

// `append_openppwr_audit_event` refuses an action that `audit_action_registry` does not hold for the calling
// principal, and the refusal rolls the whole write back: the route answers 500 on every request. Nothing short of a
// database shows it, so this reads both sides as text and fails when a service names an action no migration registers.

const SOURCES = [new URL('../src/', import.meta.url), new URL('../../../packages/database/src/', import.meta.url)];
const MIGRATIONS = new URL('../../../packages/database/migrations/', import.meta.url);
const ACTION = /'([a-z][a-z_]*(?:\.[a-z][a-z_]*)+)'/gu;

async function texts(directory, suffix) {
  const names = (await readdir(directory)).filter((name) => name.endsWith(suffix)).sort();
  return Promise.all(names.map((name) => readFile(new URL(name, directory), 'utf8')));
}

// Two shapes: a direct appendAudit call, and the `audit` pair a register hands to append-only-register.mjs.
const usedActions = (source) => [...source.matchAll(/appendAudit\([\s\S]{0,400}?action:([\s\S]*?)entityType/gu), ...source.matchAll(/audit: \{([^}]*)\}/gu)]
  .flatMap((call) => [...call[1].matchAll(ACTION)].map((match) => match[1]));

const registeredActions = (sql) => [...sql.replace(/--[^\n]*/gu, '').matchAll(/INSERT INTO audit_action_registry\b([^;]*);/gu)]
  .flatMap((statement) => [...statement[1].matchAll(ACTION)].map((match) => match[1]));

test('every audit action the services write is registered by a migration', async () => {
  const used = new Set((await Promise.all(SOURCES.map((directory) => texts(directory, '.mjs')))).flat().flatMap(usedActions));
  const registered = new Set((await texts(MIGRATIONS, '.sql')).flatMap(registeredActions));
  assert.ok(used.size >= 60, `expected the audit calls to be found, got ${used.size}`);
  assert.deepEqual([...used].filter((action) => !registered.has(action)).sort(), []);
});

test('negative control: an unregistered action, also in a conditional, is found', () => {
  assert.deepEqual(usedActions("await appendAudit(client, {\n action: x === null ? 'a.recorded' : 'a.corrected',\n entityType: 't' })"), ['a.recorded', 'a.corrected']);
  assert.deepEqual(usedActions("  audit: { recorded: 'c.recorded', corrected: 'c.corrected' },"), ['c.recorded', 'c.corrected']);
  assert.deepEqual(registeredActions("-- 'a.corrected' only in a comment\nINSERT INTO audit_action_registry (action_pattern, allowed_principal) VALUES ('a.recorded','openppwr_app');"), ['a.recorded']);
});
