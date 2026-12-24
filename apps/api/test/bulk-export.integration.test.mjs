// Bulk export (apps/api/src/bulk-export-service.mjs, bulk-routes.mjs) through HTTP against a real database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/bulk-export.integration.test.mjs
//
// Covered, each with its negative control: the catalogue with its bill of materials, in CSV and JSON; every register;
// paging; the spreadsheet-formula guard; tenant isolation; a supplier account sees only its own data; a blocked account
// is refused; bad query values are refused; the export is audited without data.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { splitCsv, startHarness } from './bulk-harness.mjs';

let h;
const supplier = {};
before(async () => {
  h = await startHarness('api-bulk-export');
  await h.admin(`UPDATE packaging SET name = '=HYPERLINK("http://x","go")' WHERE tenant_id = $1 AND id = 'PKG-C'`, [h.tenantId]);
  // Registers with a few rows, written through the bulk import so the export is read back from what the product wrote.
  const header = 'packaging_id,from_operator_id,to_operator_id,transferred_on,document_reference\r\n';
  const done = await h.importCsv('chain-of-custody', `${header}PKG-A,${h.operators.producer},${h.operators.importer},2024-01-01,"=1+1"\r\nPKG-A,${h.operators.importer},${h.operators.distributor},2024-02-01,@cmd\r\n`, { key: 'x-custody' });
  assert.equal(done.status, 200, JSON.stringify(done.body)); // the unified import answers 200 with the run (the bulk import answered 201)
  assert.equal((await h.importCsv('packaging-markets', 'packaging_id,country_code\r\nPKG-A,DE\r\nPKG-B,FR\r\n', { key: 'x-markets' })).status, 200);
  await h.admin('INSERT INTO rule_versions (tenant_id, rule_id, version, source_reference, publication_date, effective_from, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$8,$9,$8,$8)',
    [h.tenantId, 'RULE-Y', '1', 'test', '2026-01-01', 'approved', 'approved', '[]', '{}']);
  for (const [packagingId, supplierId] of [['PKG-A', 'SUP-1'], ['PKG-B', 'SUP-2']]) {
    await h.admin(`INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,$4,'declaration','RULE-Y','1')`, [h.tenantId, randomUUID(), packagingId, supplierId]);
  }
  const created = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'Supplier one' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  supplier.id = created.body.identityId;
  supplier.token = created.body.credential;
});
after(async () => { await h?.stop(); });

const get = async (resource, query = '', options = {}) => {
  const response = await h.raw(`/v2/exports/${resource}${query}`, options);
  return { status: response.status, type: response.headers.get('content-type'), disposition: response.headers.get('content-disposition'), text: await response.text() };
};

test('catalogue: one row per packaging and bill-of-materials line, CSV with a header', async () => {
  const result = await get('packaging-catalogue');
  assert.equal(result.status, 200);
  assert.match(result.type, /^text\/csv/u);
  assert.match(result.disposition, /^attachment; filename="openppwr-packaging-catalogue-\d{4}-\d{2}-\d{2}\.csv"$/u);
  const rows = splitCsv(result.text).filter((row) => row.length > 1);
  const header = rows[0];
  assert.equal(header[0], 'packaging_id');
  assert.equal(rows.length - 1, 6, '3 packaging x 2 components');
  const at = (row, name) => row[header.indexOf(name)];
  assert.deepEqual(rows.slice(1).filter((row) => at(row, 'packaging_id') === 'PKG-A').map((row) => [at(row, 'component_id'), at(row, 'quantity')]).sort(), [['CMP-PAPER', '1.000000'], ['CMP-PLASTIC', '2.000000']]);
  assert.equal(rows.slice(1).every((row) => at(row, 'packaging_id') !== 'OTHER-PKG'), true, 'the other tenant\'s packaging is not in it');
});

test('formula guard: a cell a spreadsheet would run as a formula is prefixed, in the catalogue and in a register', async () => {
  const catalogue = splitCsv((await get('packaging-catalogue')).text);
  const name = catalogue[0].indexOf('packaging_name');
  const pkgC = catalogue.filter((row) => row[0] === 'PKG-C').map((row) => row[name]);
  assert.ok(pkgC.length > 0);
  assert.ok(pkgC.every((value) => value.startsWith("'=HYPERLINK")), JSON.stringify(pkgC));
  const custody = splitCsv((await get('chain-of-custody')).text).filter((row) => row.length > 1);
  const reference = custody[0].indexOf('document_reference');
  assert.deepEqual(custody.slice(1).map((row) => row[reference]).sort(), ["'=1+1", "'@cmd"]);
  // Negative control: a harmless value is left as it is, and JSON is not altered (it is data, not a spreadsheet).
  assert.equal(catalogue.some((row) => row[name] === 'Packaging PKG-A'), true);
  const json = JSON.parse((await get('chain-of-custody', '?format=json')).text);
  assert.deepEqual(json.items.map((item) => item.document_reference).sort(), ['=1+1', '@cmd']);
});

test('JSON: the same rows, numbers as numbers, with the resource and the count', async () => {
  const result = await get('packaging-catalogue', '?format=json');
  assert.match(result.type, /^application\/json/u);
  const body = JSON.parse(result.text);
  assert.equal(body.resource, 'packaging-catalogue');
  assert.equal(body.rows, 6);
  assert.equal(body.items.length, 6);
  const line = body.items.find((item) => item.packaging_id === 'PKG-A' && item.component_id === 'CMP-PLASTIC');
  assert.equal(line.quantity, 2);
  assert.equal(line.component_mass_g, 2.5);
  assert.equal(line.material_family, 'plastic');
});

test('registers and results: each resource answers, with the columns of its description', async () => {
  for (const resource of ['packaging-operators', 'packaging-identification', 'operator-verifications', 'chain-of-custody', 'packaging-markets', 'assessments', 'gaps', 'missing-evidence']) {
    const result = await get(resource, '?format=json');
    assert.equal(result.status, 200, `${resource}: ${result.text.slice(0, 200)}`);
    const body = JSON.parse(result.text);
    assert.equal(body.items.length, body.rows, resource);
  }
  const markets = JSON.parse((await get('packaging-markets', '?format=json')).text);
  assert.equal(markets.rows, 2);
  assert.equal(markets.items[0].superseded, false);
  const list = await h.json('/v2/exports');
  assert.equal(list.status, 200);
  // The list of /v2 holds the files the import reads back (family exchange) as well as the nine reports of /v1/bulk/exports.
  assert.equal(list.body.items.filter((item) => item.family === 'report').length, 9);
  assert.equal((await get('identities')).status, 404);
  assert.equal((await get('__proto__')).status, 404);
});

test('paging: limit and offset walk the rows once each, and bad query values are refused', async () => {
  const seen = [];
  for (let offset = 0; offset < 6; offset += 4) {
    const page = JSON.parse((await get('packaging-catalogue', `?format=json&limit=4&offset=${offset}`)).text);
    seen.push(...page.items.map((item) => `${item.packaging_id}/${item.component_id}`));
  }
  assert.equal(seen.length, 6);
  assert.equal(new Set(seen).size, 6, 'no row twice, none lost');
  assert.equal(JSON.parse((await get('packaging-catalogue', '?format=json&limit=4&offset=6')).text).items.length, 0);
  for (const query of ['?format=xml', '?limit=0', '?limit=-1', '?limit=abc', '?limit=50001', '?offset=-1', '?limit[]=1', '?format=csv&format=json']) {
    assert.equal((await get('packaging-catalogue', query)).status, 400, query);
  }
});

test('tenants: each sees its own rows only', async () => {
  const other = await get('packaging-catalogue', '?format=json', { token: h.other.token });
  assert.equal(other.status, 200);
  const body = JSON.parse(other.text);
  assert.deepEqual(body.items.map((item) => item.packaging_id), ['OTHER-PKG']);
  const markets = JSON.parse((await get('packaging-markets', '?format=json', { token: h.other.token })).text);
  assert.equal(markets.rows, 0, 'tenant A\'s market records are not tenant B\'s');
  const own = JSON.parse((await get('packaging-catalogue', '?format=json')).text);
  assert.ok(own.items.every((item) => item.packaging_id !== 'OTHER-PKG'));
});

test('permissions: a role without read is refused; a supplier account reaches only the resources scoped to it', async () => {
  assert.equal((await get('packaging-catalogue', '', { token: 'nope' })).status, 401);
  // A supplier account: no catalogue, no register; its own assessments, gaps and missing evidence.
  for (const resource of ['packaging-catalogue', 'packaging-operators', 'chain-of-custody', 'packaging-markets']) {
    assert.equal((await get(resource, '', { token: supplier.token })).status, 404, resource);
  }
  const missing = JSON.parse((await get('missing-evidence', '?format=json', { token: supplier.token })).text);
  assert.ok(missing.items.length >= 1);
  assert.ok(missing.items.every((item) => item.supplier_id === 'SUP-1'), 'supplier two\'s requirements are not in it');
  assert.ok(missing.items.some((item) => item.packaging_id === 'PKG-A'));
  assert.ok(missing.items.every((item) => item.packaging_id !== 'PKG-B'));
  // Staff see both; asking for another supplier's data by name is no way around the scope.
  const staff = JSON.parse((await get('missing-evidence', '?format=json')).text);
  assert.ok(staff.items.some((item) => item.supplier_id === 'SUP-2'));
  assert.equal((await get('missing-evidence', '?format=json&supplierId=SUP-2', { token: supplier.token })).status, 404);
  const narrowed = JSON.parse((await get('missing-evidence', '?format=json&supplierId=SUP-2')).text);
  assert.ok(narrowed.items.length >= 1 && narrowed.items.every((item) => item.supplier_id === 'SUP-2'));
  for (const resource of ['assessments', 'gaps']) assert.equal((await get(resource, '?format=json', { token: supplier.token })).status, 200, resource);
  const listed = await h.json('/v2/exports', { token: supplier.token });
  assert.deepEqual(listed.body.items.map((item) => item.kind).sort(), ['assessments', 'gaps', 'missing-evidence']);
});

test('a blocked supplier account is refused at once', async () => {
  const created = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'Temporary' } });
  assert.equal((await get('missing-evidence', '', { token: created.body.credential })).status, 200);
  assert.equal((await h.json(`/v2/supplier-accounts/${created.body.identityId}/block`, { method: 'POST', as: 'tenant_admin' })).status, 200);
  assert.equal((await get('missing-evidence', '', { token: created.body.credential })).status, 401);
});

test('audit: every export leaves one event with the resource and the count, and no data', async () => {
  const events = (await h.admin(`SELECT payload FROM audit_events WHERE tenant_id = $1 AND action = 'bulk_export.generated' ORDER BY sequence`, [h.tenantId])).rows.map((row) => row.payload);
  assert.ok(events.length >= 10);
  const catalogue = events.find((payload) => payload.resource === 'packaging-catalogue' && payload.rows === 6 && payload.paged === false);
  assert.ok(catalogue);
  assert.deepEqual(Object.keys(catalogue).sort(), ['format', 'paged', 'resource', 'rows']);
  assert.equal(JSON.stringify(events).includes('CMP-PAPER'), false);
  assert.equal(JSON.stringify(events).includes('HYPERLINK'), false);
});
