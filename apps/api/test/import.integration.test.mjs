import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createAcmeInvalidImportV2, createAcmeSupplementalCsv, createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { importCatalog, makeClient } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let client;

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  const body = await response.json();
  return { response, body };
}

before(async () => {
  database = await startTestDatabase('api-import');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const bootstrapSecret = randomUUID();
  const app = createApp({ pool, bootstrapToken: bootstrapSecret });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await request('/v2/bootstrap', { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: JSON.stringify({}) });
  assert.equal(created.response.status, 201);
  identities = created.body.identities;
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolve) => server?.close(resolve));
  await pool?.end();
  await database?.stop();
});

test('invalid import names every rejected row and writes no domain data', async () => {
  // The route answers 422 and names the run; importCatalog reads that run (its status and rows) into `body`.
  const result = await importCatalog(client, createAcmeInvalidImportV2(), { key: 'invalid-acme-v1', convert: false });
  assert.equal(result.response.status, 422);
  assert.equal(result.body.error.code, 'IMPORT_REJECTED');
  assert.equal(result.body.status, 'rejected');
  // Every rejected row is named with its code. Version 2 names the second of two rows with one id (the first is the original), so seven rows carry an error where version 1 counted eight.
  assert.deepEqual(result.body.errors.map((item) => [item.row, item.code]), [[1, 'PACKAGING_ID_REQUIRED'], [3, 'PACKAGING_ID_DUPLICATE'], [4, 'BOM_QUANTITY_INVALID'], [5, 'BOM_UNIT_INVALID'], [6, 'BOM_COMPONENT_UNKNOWN'], [7, 'PACKAGING_LEVEL_INVALID'], [8, 'BOM_INVALID']]);
  assert.equal(result.body.rowCounts.rejected, 7);
  const counts = await database.admin.query('SELECT (SELECT count(*)::int FROM packaging) packaging, (SELECT count(*)::int FROM materials) materials, (SELECT count(*)::int FROM components) components');
  assert.deepEqual(counts.rows[0], { packaging: 0, materials: 0, components: 0 });
});

test('valid JSON and CSV imports persist once with exact ACME totals', async () => {
  const headers = { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'valid-acme-v1' };
  const payload = JSON.stringify(createAcmeValidJsonImportV2());
  const accepted = await request('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers, body: payload });
  assert.equal(accepted.response.status, 200);
  assert.equal(accepted.body.rowCounts.accepted, 90, 'four suppliers, 18 materials, 40 components and 28 packaging records');
  const replay = await request('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers, body: payload });
  assert.equal(replay.response.status, 200);
  assert.equal(replay.body.replayed, true);
  const conflict = await request('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers, body: `${payload} ` });
  assert.equal(conflict.response.status, 409);
  const supplemental = await request('/v2/imports?kind=master-data&mode=apply', {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'text/csv', 'idempotency-key': 'supplemental-acme-v1' },
    body: createAcmeSupplementalCsv(),
  });
  assert.equal(supplemental.response.status, 200);
  assert.equal(supplemental.body.rowCounts.accepted, 4);
  const counts = await database.admin.query('SELECT (SELECT count(*)::int FROM packaging) packaging, (SELECT count(*)::int FROM materials) materials, (SELECT count(*)::int FROM components) components, (SELECT count(*)::int FROM suppliers) suppliers, (SELECT count(*)::int FROM boms) boms');
  assert.deepEqual(counts.rows[0], { packaging: 32, materials: 18, components: 40, suppliers: 4, boms: 32 });
  const catalog = await request('/v2/catalog/summary', { headers: { authorization: `Bearer ${identities.read_only_auditor.token}` } });
  assert.equal(catalog.response.status, 200);
  assert.deepEqual(catalog.body, { packaging: 32, materials: 18, components: 40, boms: 32, suppliers: 4 });
  const packaging = await request('/v2/catalog/packaging', { headers: { authorization: `Bearer ${identities.read_only_auditor.token}` } });
  assert.equal(packaging.response.status, 200);
  assert.equal(packaging.body.items.length, 32);
  // The shape the catalogue returns, asserted in full so that a column added to the query is a deliberate
  // change rather than a silent one. Migrations 041-043 added the mass, the volume, the level and the
  // provenance of a declared recycled share; a catalogue that did not show them would leave an operator
  // unable to see the data their assessments are now decided by.
  assert.deepEqual(Object.keys(packaging.body.items[0]), ['id', 'name', 'packaging_type', 'packaging_level', 'country', 'supplier_id', 'mass_g', 'volume_cm3', 'recycled_content_pct', 'recycled_content_basis', 'status', 'legacy', 'markets', 'marketsTotal']);
  // Since generator 1.1.0 the ACME set states the mass of every record but ACME-PKG-007, and the volume of the grouped, transport
  // and e-commerce records but ACME-PKG-021; a figure it does not state reads as absent rather than as zero.
  const byId = Object.fromEntries(packaging.body.items.map((item) => [item.id, item]));
  assert.equal(Number(byId['ACME-PKG-001'].mass_g), 41);
  assert.equal(byId['ACME-PKG-001'].volume_cm3, null, 'a sales packaging states no volume');
  assert.equal(byId['ACME-PKG-007'].mass_g, null, 'the record that states no mass');
  assert.equal(Number(byId['ACME-PKG-013'].volume_cm3), 1600);
  assert.equal(byId['ACME-PKG-021'].volume_cm3, null, 'the record that states no volume');
  const unknown = await request('/v2/catalog/not-a-resource', { headers: { authorization: `Bearer ${identities.read_only_auditor.token}` } });
  assert.equal(unknown.response.status, 404);
});

// The same packaging under a *different* idempotency key is not a replay — it is a second, genuine import
// of a record that already exists, which is what an operator does after correcting a typo. It reported
// `500 INTERNAL_ERROR` with the message "The service could not complete the request. Retry shortly",
// because the driver's own 23505 is not a deliberate error and `app.mjs` correctly refuses to leak
// PostgreSQL's vocabulary. The advice was unfollowable: every retry fails identically.
//
// This asserts the deliberate 409 and, just as importantly, that the failed import left nothing behind —
// the whole import runs in one transaction, and a partial catalogue would be worse than a refusal.
test('re-importing an existing packaging record is not a server error and makes no second copy', async () => {
  const payload = JSON.stringify(createAcmeValidJsonImportV2());
  const before = await database.admin.query('SELECT count(*)::int AS packaging FROM packaging');
  const conflict = await request('/v2/imports?kind=master-data&mode=apply', {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': `reimport-${randomUUID()}` },
    body: payload,
  });
  // Version 2 changed what a second import of the same record means: the master data import updates it (SPEC 2.0.0), so it is no longer refused by name.
  // What stays is the point of the test: no server error and no second copy.
  assert.equal(conflict.response.status, 200);
  assert.notEqual(conflict.body?.error?.code, 'INTERNAL_ERROR');
  const after = await database.admin.query('SELECT count(*)::int AS packaging FROM packaging');
  assert.equal(after.rows[0].packaging, before.rows[0].packaging, 'a second import of the same records must not make a second copy');
});

test('catalog summary rejects an unverified identity', async () => {
  const denied = await request('/v2/catalog/summary');
  assert.equal(denied.response.status, 401);
  assert.equal(denied.body.error.code, 'AUTHENTICATION_REQUIRED');
});

test('read-only auditor cannot mutate packaging', async () => {
  const denied = await request('/v2/imports?kind=master-data&mode=apply', {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.read_only_auditor.token}`, 'content-type': 'application/json', 'idempotency-key': 'denied-import' },
    body: JSON.stringify(createAcmeValidJsonImportV2()),
  });
  assert.equal(denied.response.status, 404);
  assert.equal(denied.body.error.code, 'RESOURCE_NOT_FOUND');
});

// ---------------------------------------------------------------------------------------------------------
// CSV quantities and units.
//
// The CSV parser used to write `quantity: 1, unit: 'piece'` for every component, so the bill of materials a
// CSV produced could not state how much of anything there was. The columns `componentQuantities` and
// `componentUnits` carry that, with the vocabulary and the validation of the JSON 1.1 contract. These tests
// run against the database because what matters is what is stored, not what the parser returns: the stored
// lines of a CSV import are compared with the stored lines of the equivalent JSON import.
// ---------------------------------------------------------------------------------------------------------
const csvUnitsLine = (componentId, quantity, unit) => ({ componentId, quantity, unit });

function csvImport(body, key) {
  return importCatalog(client, null, { csv: body, key });
}

async function storedBomLines(bomId) {
  const result = await database.admin.query(
    'SELECT component_id, quantity::float8 AS quantity, quantity_unit, quantity_base::float8 AS quantity_base, quantity_kind FROM bom_lines WHERE bom_id = $1 ORDER BY component_id',
    [bomId],
  );
  return result.rows;
}

async function storedMass(packagingId) {
  const result = await database.admin.query('SELECT mass_g::float8 AS mass_g, mass_source_unit FROM packaging WHERE id = $1', [packagingId]);
  return result.rows[0];
}

test('CSV quantities and units are stored as the equivalent JSON 1.1 import stores them, and a CSV without them still writes one piece per component', async () => {
  const seed = {
    schemaVersion: '1.1',
    suppliers: [{ id: 'CSVU-SUP', name: 'Fictional supplier for the CSV units test' }],
    materials: [{ id: 'CSVU-MAT', name: 'Fictional board', family: 'paper' }],
    components: [
      { id: 'CSVU-CMP-A', name: 'Body', materialId: 'CSVU-MAT', supplierId: 'CSVU-SUP', massG: 10 },
      { id: 'CSVU-CMP-B', name: 'Adhesive', materialId: 'CSVU-MAT', supplierId: 'CSVU-SUP', massG: 6 },
    ],
    packaging: [
      { id: 'CSVU-PKG-JSON-G', name: 'JSON grams', packagingType: 'sales', country: 'PL', supplierId: 'CSVU-SUP', recycledContentPct: 40, mass: { value: 26, unit: 'g' }, bom: { id: 'CSVU-BOM-JSON-G', version: 1, lines: [csvUnitsLine('CSVU-CMP-A', 2, 'piece'), csvUnitsLine('CSVU-CMP-B', 6, 'g')] } },
      { id: 'CSVU-PKG-JSON-KG', name: 'JSON kilograms', packagingType: 'sales', country: 'PL', supplierId: 'CSVU-SUP', recycledContentPct: 40, mass: { value: 0.026, unit: 'kg' }, bom: { id: 'CSVU-BOM-JSON-KG', version: 1, lines: [csvUnitsLine('CSVU-CMP-A', 2, 'piece'), csvUnitsLine('CSVU-CMP-B', 0.006, 'kg')] } },
    ],
  };
  const seeded = await importCatalog(client, seed, { key: `csv-units-seed-${randomUUID()}` });
  assert.equal(seeded.response.status, 200, JSON.stringify(seeded.body));

  const header = 'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds,massValue,massUnit,componentQuantities,componentUnits';
  const imported = await csvImport([
    header,
    'CSVU-PKG-CSV-G,CSV grams,sales,PL,CSVU-SUP,40,CSVU-BOM-CSV-G,1,CSVU-CMP-A|CSVU-CMP-B,26,g,2|6,piece|g',
    'CSVU-PKG-CSV-KG,CSV kilograms,sales,PL,CSVU-SUP,40,CSVU-BOM-CSV-KG,1,CSVU-CMP-A|CSVU-CMP-B,0.026,kg,2|0.006,piece|kg',
  ].join('\n'), `csv-units-new-${randomUUID()}`);
  assert.equal(imported.response.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.acceptedRows, 2);

  for (const variant of ['G', 'KG']) {
    const fromJson = await storedBomLines(`CSVU-BOM-JSON-${variant}`);
    const fromCsv = await storedBomLines(`CSVU-BOM-CSV-${variant}`);
    assert.equal(fromCsv.length, 2);
    assert.deepEqual(fromCsv, fromJson, `the CSV bill of materials must be stored exactly as the JSON one (${variant})`);
    assert.deepEqual(await storedMass(`CSVU-PKG-CSV-${variant}`), await storedMass(`CSVU-PKG-JSON-${variant}`));
  }
  // The figures themselves, so that "the same as JSON" cannot hide both being wrong.
  assert.deepEqual(await storedBomLines('CSVU-BOM-CSV-KG'), [
    { component_id: 'CSVU-CMP-A', quantity: 2, quantity_unit: 'piece', quantity_base: 2, quantity_kind: 'count' },
    { component_id: 'CSVU-CMP-B', quantity: 0.006, quantity_unit: 'kg', quantity_base: 6, quantity_kind: 'mass' },
  ]);

  // A file without the new columns: exactly one piece per component, as before.
  const legacy = await csvImport([
    'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds',
    'CSVU-PKG-LEGACY,Legacy,sales,PL,CSVU-SUP,40,CSVU-BOM-LEGACY,1,CSVU-CMP-A|CSVU-CMP-B',
  ].join('\n'), `csv-units-legacy-${randomUUID()}`);
  assert.equal(legacy.response.status, 200, JSON.stringify(legacy.body));
  assert.deepEqual(await storedBomLines('CSVU-BOM-LEGACY'), [
    { component_id: 'CSVU-CMP-A', quantity: 1, quantity_unit: 'piece', quantity_base: 1, quantity_kind: 'count' },
    { component_id: 'CSVU-CMP-B', quantity: 1, quantity_unit: 'piece', quantity_base: 1, quantity_kind: 'count' },
  ]);
});

test('CSV rows with a negative or non-numeric quantity, an unknown unit or a quantity without a unit are rejected row by row, and nothing is written', async () => {
  const counts = async () => (await database.admin.query('SELECT (SELECT count(*)::int FROM packaging) AS packaging, (SELECT count(*)::int FROM boms) AS boms, (SELECT count(*)::int FROM bom_lines) AS bom_lines')).rows[0];
  const before = await counts();
  const rows = [
    { what: 'negative quantity', quantity: '-2', unit: 'piece', code: 'BOM_QUANTITY_INVALID' },
    { what: 'non-numeric quantity', quantity: 'abc', unit: 'piece', code: 'BOM_QUANTITY_INVALID' },
    { what: 'unit outside the set', quantity: '2', unit: 'dozen', code: 'BOM_UNIT_INVALID' },
    { what: 'quantity without a unit', quantity: '2', unit: '', code: 'BOM_UNIT_INVALID' },
  ];
  const body = [
    'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds,componentQuantities,componentUnits',
    ...rows.map((row, index) => `CSVU-NEG-${index + 1},${row.what},sales,PL,CSVU-SUP,40,CSVU-BOM-NEG-${index + 1},1,CSVU-CMP-A,${row.quantity},${row.unit}`),
  ].join('\n');
  const rejected = await csvImport(body, `csv-units-negative-${randomUUID()}`);
  assert.equal(rejected.response.status, 422, JSON.stringify(rejected.body));
  assert.equal(rejected.body.status, 'rejected');
  assert.equal(rejected.body.totalRows, 4);
  assert.equal(rejected.body.rejectedRows, 4);
  rows.forEach((row, index) => {
    const entries = rejected.body.errors.filter((item) => item.row === index + 1);
    assert.ok(entries.length > 0, `row ${index + 1} (${row.what}) must be in the rejected rows`);
    assert.deepEqual(entries.map((item) => item.code), [row.code], row.what);
  });
  assert.deepEqual(await counts(), before, 'a rejected file must leave no partial catalogue');
});
