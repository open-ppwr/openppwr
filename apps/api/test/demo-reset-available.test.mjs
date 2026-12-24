// The signal `resetAvailable` of GET /v1/demo/accounts tells the truth: true only when the maintenance credential is loaded AND the
// database says the deployment is a demonstration (openppwr_demo_reset_available(), migration 104). Unit level, no database.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { demoResetAvailable } from '../src/app.mjs';

const migration = readFileSync(new URL('../../../packages/database/migrations/104_demo_reset_available.sql', import.meta.url), 'utf8');
const answering = (rows) => ({ async query() { return { rows }; } });

test('true only when the database answers true', async () => {
  assert.equal(await demoResetAvailable(answering([{ available: true }])), true);
});

test('false when the database says the deployment is not a demonstration, when it answers nothing and when it answers something else', async () => {
  assert.equal(await demoResetAvailable(answering([{ available: false }])), false);
  assert.equal(await demoResetAvailable(answering([])), false);
  assert.equal(await demoResetAvailable(answering([{ available: 'true' }])), false, 'the string is not the boolean');
  assert.equal(await demoResetAvailable(answering([{ available: 1 }])), false);
});

test('false without the maintenance pool, and false when the question fails', async () => {
  assert.equal(await demoResetAvailable(null), false);
  assert.equal(await demoResetAvailable({ async query() { throw new Error('function does not exist'); } }), false, 'an older database without migration 104');
});

test('the migration asks the same question as the reset, returns a boolean only and gives EXECUTE to the maintenance principal alone', () => {
  assert.match(migration, /RETURNS boolean/u);
  for (const condition of ["d.singleton", "d.deployment_mode = 'demo'", "d.synthetic_tenant = true", "d.tenant_id IS NOT NULL"]) assert.ok(migration.includes(condition), condition);
  assert.match(migration, /SECURITY DEFINER SET search_path = public, pg_temp/u);
  assert.match(migration, /REVOKE ALL ON FUNCTION openppwr_demo_reset_available\(\) FROM PUBLIC/u);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION openppwr_demo_reset_available\(\) TO openppwr_maintenance;/u);
  assert.equal((migration.match(/GRANT EXECUTE/gu) ?? []).length, 1);
  assert.doesNotMatch(migration, /RETURNS (TABLE|SETOF|text|uuid)/u, 'it must not return metadata');
});

test('control: the condition of the migration is the condition of the reset function', () => {
  const reset = readFileSync(new URL('../../../packages/database/migrations/100_review_freeze_runs.sql', import.meta.url), 'utf8');
  const resetBody = reset.slice(reset.indexOf('CREATE OR REPLACE FUNCTION reset_openppwr_demo_tenant()'));
  for (const condition of ["d.singleton", "d.deployment_mode = 'demo'", "d.synthetic_tenant = true", "d.tenant_id IS NOT NULL"]) assert.ok(resetBody.includes(condition), condition);
});
