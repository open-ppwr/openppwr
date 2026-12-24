// `GET /v2/exports` and `GET /v2/exports/:kind` for the reports of 1.4.0 (catalogue, results, gaps, missing evidence, registers) against a
// real database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/exports-v2-reports.integration.test.mjs
//
// Covered, each with its negative control: the list names every report with its formats and whether a supplier may read it; a report in csv
// and in json; the supplier scope (own rows only, another supplier by name is 404, a report that is not scoped is refused, a file the
// import reads back is 404); a page limit and its bad values; another tenant's data is not in the file; no credential is 401.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { registerImportsV2Routes } from '../src/imports-v2-routes.mjs';
import { EXPORT_RESOURCES } from '../src/bulk-export-service.mjs';
import { splitCsv, startHarness } from './bulk-harness.mjs';

let h;
const supplier = {};
before(async () => {
  h = await startHarness('api-exports-v2-reports', { extraRouteModules: [registerImportsV2Routes] });
  await h.admin('INSERT INTO rule_versions (tenant_id, rule_id, version, source_reference, publication_date, effective_from, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$8,$9,$8,$8)',
    [h.tenantId, 'RULE-Y', '1', 'test', '2026-01-01', 'approved', 'approved', '[]', '{}']);
  for (const [packagingId, supplierId] of [['PKG-A', 'SUP-1'], ['PKG-B', 'SUP-2'], ['PKG-C', 'SUP-1']]) {
    await h.admin(`INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,$4,'declaration','RULE-Y','1')`, [h.tenantId, randomUUID(), packagingId, supplierId]);
  }
  const created = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'Supplier one' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  supplier.token = created.body.credential;
});
after(async () => { await h?.stop(); });

const get = async (kind, query = '', options = {}) => {
  const response = await h.raw(`/v2/exports/${kind}${query}`, options);
  return { status: response.status, type: response.headers.get('content-type'), text: await response.text() };
};
const items = (result) => JSON.parse(result.text).items;

test('the list names the reports with formats and scope; a supplier is offered only the scoped ones; no credential is 401', async () => {
  const staff = await h.json('/v2/exports');
  assert.equal(staff.status, 200);
  const reports = staff.body.items.filter((entry) => entry.family === 'report');
  assert.deepEqual(reports.map((entry) => entry.kind).sort(), Object.keys(EXPORT_RESOURCES).sort());
  assert.ok(reports.every((entry) => entry.formats.join() === 'csv,json'));
  assert.ok(staff.body.items.some((entry) => entry.family === 'exchange'), 'the files the import reads back are still listed');
  const scoped = Object.entries(EXPORT_RESOURCES).filter(([, resource]) => resource.scoped).map(([key]) => key).sort();
  assert.ok(scoped.length >= 1);
  const own = await h.json('/v2/exports', { token: supplier.token });
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.items.map((entry) => entry.kind).sort(), scoped);
  assert.ok(own.body.items.every((entry) => entry.family === 'report' && entry.scopedToSupplier === true));
  // Negative control: the staff list is longer than the supplier's, so the filter removes something.
  assert.ok(staff.body.items.length > own.body.items.length);
  assert.equal((await h.raw('/v2/exports', { token: 'nope' })).status, 401);
});

test('the catalogue report: csv and json carry the same rows; the other tenant is not in it', async () => {
  const csv = await get('packaging-catalogue');
  assert.equal(csv.status, 200);
  assert.match(csv.type, /^text\/csv/u);
  const rows = splitCsv(csv.text).filter((row) => row.length > 1);
  assert.equal(rows.length - 1, 6, '3 packaging x 2 components');
  const json = await get('packaging-catalogue', '?format=json');
  assert.equal(json.status, 200);
  assert.match(json.type, /^application\/json/u);
  assert.equal(items(json).length, 6);
  assert.ok(items(json).every((item) => item.packaging_id !== 'OTHER-PKG'));
  assert.equal(csv.text.includes('OTHER-PKG'), false);
  // The other tenant reads its own and only its own.
  const other = items(await get('packaging-catalogue', '?format=json', { token: h.other.token }));
  assert.ok(other.every((item) => item.packaging_id === 'OTHER-PKG'));
  assert.equal(other.some((item) => String(item.packaging_id).startsWith('PKG-')), false);
});

test('a page limit: limit and offset cut the rows; bad values are 400; an unknown format is 400', async () => {
  const whole = items(await get('missing-evidence', '?format=json'));
  assert.ok(whole.length >= 3);
  const first = items(await get('missing-evidence', '?format=json&limit=1'));
  assert.equal(first.length, 1);
  const second = items(await get('missing-evidence', '?format=json&limit=1&offset=1'));
  assert.equal(second.length, 1);
  assert.notDeepEqual(first[0], second[0], 'the offset moves the page');
  for (const query of ['?limit=0', '?limit=abc', '?offset=-1', '?format=xml', '?supplierId=%00']) {
    const result = await get('missing-evidence', query);
    assert.equal(result.status, 400, `${query}: ${result.text}`);
  }
});

test('supplier scope: a supplier reads its own rows, another supplier by name is 404, a report not scoped to it answers as an unknown one', async () => {
  const own = items(await get('missing-evidence', '?format=json', { token: supplier.token }));
  assert.ok(own.length >= 2 && own.every((item) => item.supplier_id === 'SUP-1'));
  assert.equal((await get('missing-evidence', '?format=json&supplierId=SUP-2', { token: supplier.token })).status, 404);
  assert.equal(items(await get('missing-evidence', '?format=json&supplierId=SUP-1', { token: supplier.token })).length, own.length);
  // Staff narrow to one supplier by name; negative control: without the name both suppliers are there.
  const narrowed = items(await get('missing-evidence', '?format=json&supplierId=SUP-2'));
  assert.ok(narrowed.length >= 1 && narrowed.every((item) => item.supplier_id === 'SUP-2'));
  assert.ok(new Set(items(await get('missing-evidence', '?format=json')).map((item) => item.supplier_id)).size >= 2);
  // A report that is not scoped to a supplier is not there for a supplier (404, as in /v1); a file the import reads back is not there for a supplier at all.
  const unscoped = Object.entries(EXPORT_RESOURCES).find(([, resource]) => !resource.scoped)[0];
  assert.equal((await get(unscoped, '', { token: supplier.token })).status, 404);
  assert.equal((await get('packaging-catalogue', '', { token: supplier.token })).status, 404);
  assert.equal((await get('market-quantities', '', { token: supplier.token })).status, 404);
  assert.equal((await get('no-such-report')).status, 404);
});

test('the files the import reads back keep their format: csv only, json is refused', async () => {
  assert.equal((await get('market-quantities')).status, 200);
  assert.equal((await get('market-quantities', '?format=json')).status, 400);
  assert.equal((await get('market-quantities', '?format=csv')).status, 200);
});
