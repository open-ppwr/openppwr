// Export, then import into an empty tenant, recreates the data (`GET /v2/exports/:kind`, `POST /v2/imports?kind=master-data&mode=apply`) against a real
// database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/exports-roundtrip.integration.test.mjs
//
// STATUS: written, NOT RUN (the database was occupied by other work); run it before the change is accepted.
//
// The proof is a hash of the content: the export of the target tenant, taken after the import, is the same set of rows as the export
// of the source (rows are compared as a sorted set, because the identifier of a recorded row is not part of the file). The mutation
// test changes one cell of the file before the import and expects the hashes to differ, so that an equal hash is not the result of
// comparing nothing. Catalogue: the document without its read-only `legacy` block.
//
// What a file does not carry, and the test does not claim to restore: the identifiers of rows that were recorded (new ones are
// issued), the history of replaced rows (only the current row of each is written), operators and evidence files (they are named
// by identifier, so the test gives the target tenant the same ones, as a restore of the operator register would).

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { tokenHash } from '@openppwr/database';
import { registerImportsV2Routes } from '../src/imports-v2-routes.mjs';
import { IMPORT_LIMITS } from '../src/import-limits.mjs';
import { startHarness } from './bulk-harness.mjs';

let h;
before(async () => { h = await startHarness('api-exports-roundtrip', { extraRouteModules: [registerImportsV2Routes] }); await seedSource(); });
after(async () => { await h?.stop(); });

const post = async (kind, body, { key, token, type = 'text/csv', mode = 'apply' } = {}) => {
  const response = await h.raw(`/v2/imports?kind=${encodeURIComponent(kind)}&mode=${mode}`, { method: 'POST', token, body, headers: { 'content-type': type, ...(key ? { 'idempotency-key': key } : {}) } });
  const parsed = await response.json();
  // A refused import is 422 with the run in `Location`; its rows are read from there so that a failure names them.
  const location = response.headers.get('location');
  if (response.status === 422 && location) {
    const run = await h.raw(location, { token });
    return { status: response.status, headers: response.headers, body: { ...(await run.json()), error: parsed.error } };
  }
  return { status: response.status, headers: response.headers, body: parsed };
};
const exportOf = async (kind, { token, as, query = '' } = {}) => {
  const response = await h.raw(`/v2/exports/${encodeURIComponent(kind)}${query}`, { token, as });
  return { status: response.status, headers: response.headers, text: await response.text() };
};

// The rows of a CSV export as a sorted list (the order of rows is the order of identifiers, which differ between tenants).
const rowsOf = (text) => {
  const lines = text.split('\r\n').filter((line) => line !== '');
  return { header: lines[0], rows: lines.slice(1).sort() };
};
const digestOfRows = (text) => { const { header, rows } = rowsOf(text); return createHash('sha256').update(`${header}\n${rows.join('\n')}`).digest('hex'); };
const withoutLegacy = (document) => ({ ...document, packaging: document.packaging.map(({ legacy, ...rest }) => rest) });
const digestOfDocument = (text) => createHash('sha256').update(JSON.stringify(withoutLegacy(JSON.parse(text)))).digest('hex');

const CSV_KINDS = {
  'register:packaging-identification': () => [
    'packaging_id,element,element_kind,medium,accompanying_document_reason',
    'PKG-A,=SUM(1+1),type_number,on_packaging,',
    "PKG-A,''=kept apostrophe,batch_number,data_carrier,",
    "PKG-C,'-5 minus,other_identifier,on_packaging,",
    "PKG-C,'\tleading tab,other_identifier,on_packaging,",
    'PKG-C,"\'\rleading cr",other_identifier,on_packaging,',
    "PKG-C,'@at sign,other_identifier,on_packaging,",
    'PKG-B,+49 30 1234,serial_number,accompanying_document,"Reason, with comma"',
    'PKG-C,plain,other_identifier,on_packaging,',
  ].join('\r\n'),
  'register:chain-of-custody': () => [
    'packaging_id,from_operator_id,to_operator_id,transferred_on,document_reference,reusability',
    `PKG-A,${h.operators.producer},${h.operators.importer},2025-03-01,DOC-1,single_use`,
    `PKG-A,${h.operators.importer},${h.operators.distributor},2025-04-01,"DOC, 2",single_use`, // was `reusable` in 1.4.0: the catalogue now states PKG-A as not reusable (reusable: false) and a transfer that says otherwise is refused (CUSTODY_REUSABILITY_CONFLICT)
  ].join('\r\n'),
  'register:packaging-operators': () => [
    'packaging_id,operator_id,role,valid_from,valid_to,designation_basis,type_number,batch_number,serial_number,manufacturer_details_location,importer_details_location',
    `PKG-A,${h.operators.producer},manufacturer,2025-01-01,,,TN-1,,,,`,
  ].join('\r\n'),
  'register:packaging-markets': () => [
    'packaging_id,country_code,market_role,first_made_available_on,withdrawn_on,supersedes_id',
    'PKG-A,DE,first_market,2025-01-15,,',
    'PKG-A,FR,subsequent_market,2025-02-01,,',
    'PKG-B,NL,first_market,2025-03-01,,',
  ].join('\r\n'),
  'market-quantities': () => [
    'packaging_id,country_code,period_start,period_end,quantity,quantity_unit,source,source_reference,evidence_id,supersedes_id',
    'PKG-A,DE,2025-01-01,2025-12-31,1200.5,piece,erp_extract,REF-1,,',
    'PKG-A,FR,2025-01-01,2025-12-31,0,kg,estimate,,,',
  ].join('\r\n'),
};

async function seedSource() {
  for (const [kind, build] of Object.entries(CSV_KINDS)) {
    const result = await post(kind, build(), { key: `seed-${kind}` });
    assert.equal(result.status, 200, `${kind}: ${JSON.stringify(result.body)}`);
  }
}

// A tenant with an administrator and the same operators as the source, and nothing else.
async function emptyTenant() {
  const tenantId = randomUUID(); const actorId = randomUUID(); const token = `empty-${randomUUID()}`;
  await h.admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [tenantId, `empty-${randomUUID().slice(0, 8)}`, 'Empty tenant (fictional)', 'Synthetic.']);
  await h.admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'empty admin','tenant_admin',NULL,$3)`, [tenantId, actorId, tokenHash(token)]);
  await h.admin(
    `INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     SELECT $1, id, legal_name, address_line, postal_code, city, country_code, $2 FROM economic_operators WHERE tenant_id = $3`, [tenantId, actorId, h.tenantId]);
  await h.admin(
    `INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by)
     SELECT $1, operator_id, role, $2 FROM economic_operator_roles WHERE tenant_id = $3`, [tenantId, actorId, h.tenantId]);
  return { tenantId, token };
}

// Takes the source export of every kind, optionally changes one file, imports all of them into an empty tenant and returns both digests.
async function roundTrip({ mutate = null } = {}) {
  const target = await emptyTenant();
  const catalogue = await exportOf('master-data');
  assert.equal(catalogue.status, 200);
  const sourceDigests = { 'master-data': digestOfDocument(catalogue.text) };
  const files = { 'master-data': catalogue.text };
  for (const kind of Object.keys(CSV_KINDS)) {
    const exported = await exportOf(kind);
    assert.equal(exported.status, 200, kind);
    sourceDigests[kind] = digestOfRows(exported.text);
    files[kind] = exported.text;
  }
  if (mutate) files[mutate.kind] = mutate.change(files[mutate.kind]);
  const order = ['master-data', ...Object.keys(CSV_KINDS)];
  const statuses = {};
  for (const kind of order) {
    const imported = await post(kind, files[kind], { token: target.token, key: `round-${kind}-${randomUUID()}`, type: kind === 'master-data' ? 'application/json' : 'text/csv' });
    statuses[kind] = imported.status;
    assert.equal(imported.status, 200, `${kind}: ${JSON.stringify(imported.body)}`);
  }
  const targetDigests = {};
  const targetCatalogue = await exportOf('master-data', { token: target.token });
  targetDigests['master-data'] = digestOfDocument(targetCatalogue.text);
  for (const kind of Object.keys(CSV_KINDS)) targetDigests[kind] = digestOfRows((await exportOf(kind, { token: target.token })).text);
  return { sourceDigests, targetDigests, target, files };
}

test('the catalogue export carries the read-only legacy block with what version 1 stored', async () => {
  // The harness catalogue is written in the form of 2.0.0 (no old fields), so the values that version 1 stored are written as an upgraded installation holds them.
  await h.admin("UPDATE packaging SET packaging_type = 'sales', country = 'DE', recycled_content_pct = 40 WHERE tenant_id = $1 AND id = 'PKG-A'", [h.tenantId]);
  const catalogue = await exportOf('master-data');
  assert.equal(catalogue.status, 200);
  assert.match(catalogue.headers.get('content-type'), /^application\/json/u);
  const document = JSON.parse(catalogue.text);
  assert.equal(document.schemaVersion, '1.2');
  assert.equal(document.packaging.length, 3);
  const pkgA = document.packaging.find((row) => row.id === 'PKG-A');
  assert.deepEqual(pkgA.legacy, { packagingType: 'sales', country: 'DE', recycledContentPct: 40, recycledContentBasis: pkgA.legacy.recycledContentBasis });
  assert.equal(pkgA.bom.lines.length, 2);
  assert.ok(!('packagingType' in pkgA) && !('country' in pkgA), 'the old fields are only in the block');
  await h.admin("UPDATE packaging SET packaging_type = NULL, country = NULL, recycled_content_pct = NULL WHERE tenant_id = $1 AND id = 'PKG-A'", [h.tenantId]);
});

test('round trip: every kind exported from one tenant and imported into an empty tenant is the same content', async () => {
  const { sourceDigests, targetDigests } = await roundTrip();
  assert.deepEqual(targetDigests, sourceDigests);
  assert.equal(Object.keys(sourceDigests).length, 1 + Object.keys(CSV_KINDS).length);
});

test('round trip, mutation: one changed cell in the file makes the hashes differ, so equality is a comparison of content', async () => {
  const quantities = await roundTrip({ mutate: { kind: 'market-quantities', change: (text) => text.replace('1200.5', '1200.6') } });
  assert.notEqual(quantities.targetDigests['market-quantities'], quantities.sourceDigests['market-quantities']);
  assert.equal(quantities.targetDigests['register:packaging-markets'], quantities.sourceDigests['register:packaging-markets']);
  const catalogue = await roundTrip({ mutate: { kind: 'master-data', change: (text) => text.replace('"name": "Packaging PKG-B"', '"name": "Packaging PKG-B changed"') } });
  assert.notEqual(catalogue.targetDigests['master-data'], catalogue.sourceDigests['master-data']);
  const identification = await roundTrip({ mutate: { kind: 'register:packaging-identification', change: (text) => text.replace('plain', 'plain2') } });
  assert.notEqual(identification.targetDigests['register:packaging-identification'], identification.sourceDigests['register:packaging-identification']);
});

test('cells a spreadsheet reads as formulas are guarded in the file and come back as the text that was stored', async () => {
  const exported = await exportOf('register:packaging-identification');
  assert.match(exported.text, /^PKG-A,'=SUM\(1\+1\),/mu, 'the formula is guarded in the file');
  assert.match(exported.text, /^PKG-A,''=kept apostrophe,/mu, 'a value that already starts with an apostrophe is guarded once more, so it can be told apart');
  assert.match(exported.text, /^PKG-B,'\+49 30 1234,/mu);
  const { target } = await roundTrip();
  const elements = (await h.admin('SELECT element FROM packaging_identification WHERE tenant_id = $1 ORDER BY element', [target.tenantId])).rows.map((row) => row.element);
  assert.deepEqual(elements.sort(), ["'=kept apostrophe", '+49 30 1234', '-5 minus', '=SUM(1+1)', '@at sign', 'plain', 'leading cr', 'leading tab'].sort());
  // The service trims a text on every route, so a stored value never starts with a tab or a carriage return; the guard of those two is proven for every text in the unit test.
  for (const guarded of ["'-5 minus", "'@at sign"]) assert.ok(exported.text.includes(guarded), `guarded in the file: ${JSON.stringify(guarded)}`);
  // Negative control: no cell of any exported file starts with a character a spreadsheet executes.
  for (const kind of Object.keys(CSV_KINDS)) {
    const { rows } = rowsOf((await exportOf(kind)).text);
    for (const row of rows) for (const cell of row.split(',')) assert.doesNotMatch(cell, /^[=+\-@\t\r]/u, `${kind}: ${cell}`);
  }
});

test('only the current row of a replaced record is exported, and its link is blank', async () => {
  const first = await h.admin(`SELECT id FROM packaging_markets WHERE tenant_id = $1 AND packaging_id = 'PKG-B' AND country_code = 'NL'`, [h.tenantId]);
  const replaced = await post('register:packaging-markets', ['packaging_id,country_code,market_role,first_made_available_on,withdrawn_on,supersedes_id', `PKG-B,NL,first_market,2025-03-01,2025-09-30,${first.rows[0].id}`].join('\r\n'), { key: 'replace-nl' });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  const exported = rowsOf((await exportOf('register:packaging-markets')).text);
  const nl = exported.rows.filter((row) => row.startsWith('PKG-B,NL,'));
  assert.equal(nl.length, 1, 'one row for the market: the one nothing replaces');
  assert.match(nl[0], /2025-09-30/u);
  assert.ok(nl[0].endsWith(','), 'the link to the replaced row is blank');
  assert.equal((await h.admin(`SELECT count(*)::int AS n FROM packaging_markets WHERE tenant_id = $1 AND packaging_id = 'PKG-B' AND country_code = 'NL'`, [h.tenantId])).rows[0].n, 2, 'the history is still in the database');
});

test('paging: limit and offset take a part of a file, a file over the import limit is refused unless it is paged', async () => {
  const whole = rowsOf((await exportOf('register:packaging-identification')).text);
  const one = await exportOf('register:packaging-identification', { query: '?limit=1' });
  assert.equal(one.status, 200);
  assert.equal(rowsOf(one.text).rows.length, 1);
  assert.equal(rowsOf(one.text).header, whole.header);
  assert.equal((await exportOf('register:packaging-identification', { query: '?limit=0' })).status, 400);
  assert.equal((await exportOf('register:packaging-identification', { query: '?offset=-1' })).status, 400);
  // Past the import limit: the file could not be imported back, so it is not offered in one piece.
  await h.admin(
    `INSERT INTO packaging_identification (tenant_id, id, packaging_id, element, element_kind, medium, recorded_by)
     SELECT $1, gen_random_uuid(), 'PKG-C', 'bulk-' || n, 'other_identifier', 'on_packaging', $3 FROM generate_series(1, $2) n`,
    [h.tenantId, IMPORT_LIMITS.maxRows + 1, h.actorId]);
  const refused = await exportOf('register:packaging-identification');
  assert.equal(refused.status, 413);
  assert.equal((await exportOf('register:packaging-identification', { query: '?limit=100' })).status, 200);
  await h.admin(`DELETE FROM packaging_identification WHERE tenant_id = $1 AND element LIKE 'bulk-%'`, [h.tenantId]);
  assert.equal((await exportOf('register:packaging-identification')).status, 200);
});

test('audit and roles: an export is audited without data; the supplier role does not see the routes; a reader may export', async () => {
  const count = async () => Number((await h.admin(`SELECT count(*) AS n FROM audit_events WHERE tenant_id = $1 AND action = 'bulk_export.generated'`, [h.tenantId])).rows[0].n);
  const before_ = await count();
  assert.equal((await exportOf('market-quantities')).status, 200);
  assert.equal((await exportOf('master-data', { as: 'read_only_auditor' })).status, 200);
  assert.equal(await count(), before_ + 2);
  const payloads = (await h.admin(`SELECT payload::text AS p FROM audit_events WHERE tenant_id = $1 AND action = 'bulk_export.generated' ORDER BY occurred_at DESC LIMIT 2`, [h.tenantId])).rows.map((row) => row.p).join('');
  assert.doesNotMatch(payloads, /PKG-A|1200/u, 'no data in the audit event');
  assert.equal((await exportOf('market-quantities', { as: 'supplier_user' })).status, 404);
  assert.equal((await exportOf('master-data', { as: 'supplier_user' })).status, 404);
  assert.equal((await exportOf('register:nope')).status, 404);
  const listed = await h.json('/v2/exports');
  const exchange = listed.body.items.filter((item) => item.family === 'exchange');
  assert.equal(exchange.length, 30, 'the 30 files the import reads back');
  assert.ok(listed.body.items.some((item) => item.family === 'report'), 'and the reports');
  // A supplier account sees no file of the import and no report that is not scoped to a supplier, whoever it asks for.
  const supplierList = await h.json('/v2/exports', { as: 'supplier_user' });
  assert.ok(supplierList.body.items.every((item) => item.family === 'report' && item.scopedToSupplier === true));
  const unscoped = listed.body.items.filter((item) => item.family === 'report' && item.scopedToSupplier === false).map((item) => item.kind);
  assert.ok(unscoped.length > 0);
  for (const kind of unscoped) assert.equal((await exportOf(kind, { as: 'supplier_user' })).status, 404, `${kind} is not a supplier's`);
  const scoped = supplierList.body.items.map((item) => item.kind);
  for (const kind of scoped) {
    const own = await exportOf(kind, { as: 'supplier_user', query: '?supplierId=SUP-2' });
    assert.ok([404, 403].includes(own.status) || !/PKG-|SUP-1/u.test(own.text), `${kind}: no data of another supplier`);
    assert.ok(!own.text.includes('Fictional supplier one'), `${kind}: the other supplier is not named`);
  }
  // Every export leaves an event, and no event holds a value of the file.
  const events = (await h.admin(`SELECT payload::text AS p FROM audit_events WHERE tenant_id = $1 AND action = 'bulk_export.generated'`, [h.tenantId])).rows.map((row) => row.p).join('');
  assert.doesNotMatch(events, /PKG-|SUP-|Fictional|1200/u, 'no data in any audit event');
});

test('tenants: an export holds the rows of the caller only', async () => {
  const other = await exportOf('master-data', { token: h.other.token });
  assert.equal(other.status, 200);
  const document = JSON.parse(other.text);
  assert.deepEqual(document.packaging.map((row) => row.id), ['OTHER-PKG']);
  assert.ok(!other.text.includes('PKG-A'));
  const quantities = rowsOf((await exportOf('market-quantities', { token: h.other.token })).text);
  assert.equal(quantities.rows.length, 0);
});
