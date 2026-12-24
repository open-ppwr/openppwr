// What the run of a master data import states after the file was saved: how many records were created and how many changed.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/imports-counts.integration.test.mjs
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { registerImportsV2Routes } from '../src/imports-v2-routes.mjs';
import { startHarness } from './bulk-harness.mjs';

let h;
before(async () => { h = await startHarness('api-imports-counts', { extraRouteModules: [registerImportsV2Routes] }); });
after(async () => { await h?.stop(); });

const post = async (mode, body, key) => {
  const response = await h.raw(`/v2/imports?kind=master-data&mode=${mode}`, { method: 'POST', as: 'compliance_manager', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) } });
  return { status: response.status, body: await response.json() };
};
const document = (name) => ({ schemaVersion: '1.2', suppliers: [{ id: 'SUP-COUNT', name }] });

test('after a master data file is saved the run states what was created; a second file counts the change as an update, not as a creation', async () => {
  const first = await post('apply', document('Counted supplier'), 'counts-1');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const total = (group) => Object.values(group).reduce((sum, value) => sum + value, 0);
  assert.equal(first.body.preview.counts.created.suppliers, 1, JSON.stringify(first.body.preview.counts));
  assert.equal(total(first.body.preview.counts.created), 1);
  assert.equal(total(first.body.preview.counts.updated), 0, 'nothing was changed by the first file');
  const second = await post('apply', document('Counted supplier, renamed'), 'counts-2');
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.preview.counts.updated.suppliers, 1, JSON.stringify(second.body.preview.counts));
  assert.equal(total(second.body.preview.counts.created), 0, 'control: the second file created nothing');
  const again = await h.json(`/v2/imports/${second.body.id}`);
  assert.deepEqual(again.body.preview.counts, second.body.preview.counts, 'the run read again shows the same counts');
});
