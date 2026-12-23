// Bulk CSV import of the operator registers (apps/api/src/bulk-import-service.mjs, bulk-routes.mjs) through HTTP against a
// real database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/bulk-import.integration.test.mjs
//
// Covered, each with its negative control: 1 000 rows in one file; the whole file refused when one row is bad (and every
// bad row named with row and column); the same key and file recorded once; the same key with another file refused; the dry
// run writes nothing; two tenants cannot reach each other's packaging or operators; the permission of the single-row route.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { IDENTIFICATION_KINDS, IDENTIFICATION_MEDIA } from '../src/substance-service.mjs';
import { splitCsv, startHarness } from './bulk-harness.mjs';

let h;
before(async () => { h = await startHarness('api-bulk-import'); });
after(async () => { await h?.stop(); });

const count = async (table) => Number((await h.admin(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`, [h.tenantId])).rows[0].n);
const auditCount = async (action) => Number((await h.admin('SELECT count(*) AS n FROM audit_events WHERE tenant_id = $1 AND action = $2', [h.tenantId, action])).rows[0].n);

function transfers(n, { badAt = [] } = {}) {
  const lines = ['packaging_id,from_operator_id,to_operator_id,transferred_on,document_reference'];
  for (let i = 0; i < n; i += 1) {
    const date = new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    const bad = badAt.includes(i + 1);
    lines.push(`PKG-A,${h.operators.producer},${h.operators.importer},${bad ? 'not-a-date' : date},DOC-${i}`);
  }
  return `${lines.join('\r\n')}\r\n`;
}

test('templates: one per register, header only, for a role that may record', async () => {
  const expectedKeys = [
    'packaging-operators', 'packaging-identification', 'operator-verifications', 'chain-of-custody', 'packaging-markets',
    'art91-formats', 'industrial-compostability', 'home-composting', 'home-composting-requirements', 'plant-production', 'transport-annual-units',
  ];
  const list = await h.json('/v1/bulk/registers');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items.map((item) => item.key).sort(), [...expectedKeys].sort(), 'the registers that can be imported are named, so a new one is a decision');
  for (const item of list.body.items) {
    const response = await h.raw(`/v1/bulk/registers/${item.key}/template.csv`);
    assert.equal(response.status, 200, item.key);
    assert.match(response.headers.get('content-type'), /^text\/csv/u);
    const rows = splitCsv(await response.text());
    assert.equal(rows.length, 1, item.key);
    assert.deepEqual(rows[0], item.columns.map((column) => column.name), `the header of ${item.key} is its columns`);
  }
  // The registers of a packaging start with the packaging; the first five were all of them before 1.4.0.
  for (const key of expectedKeys.slice(0, 5)) assert.equal(splitCsv(await (await h.raw(`/v1/bulk/registers/${key}/template.csv`)).text())[0][0], 'packaging_id', key);
  assert.equal((await h.raw('/v1/bulk/registers/identities/template.csv')).status, 404);
});

test('permission: a role without the single-row permission cannot import, and nothing is written', async () => {
  const before_ = await count('packaging_chain_of_custody');
  const denied = await h.importCsv('chain-of-custody', transfers(2), { key: 'k-denied', as: 'read_only_auditor' });
  assert.equal(denied.status, 404, 'a role without the permission is answered as the single-row route answers it');
  assert.equal((await h.importCsv('chain-of-custody', transfers(2), { key: 'k-denied-2', as: 'supplier_user' })).status, 404);
  assert.equal(await count('packaging_chain_of_custody'), before_);
  const noKey = await h.importCsv('chain-of-custody', transfers(2));
  assert.equal(noKey.status, 400);
  assert.equal(noKey.body.error.code, 'BULK_IDEMPOTENCY_KEY_REQUIRED');
});

test('1 000 rows import in one request; the same key and file replays without a duplicate', async () => {
  const text = transfers(1000);
  const first = await h.importCsv('chain-of-custody', text, { key: 'k-thousand' });
  assert.equal(first.status, 201, JSON.stringify(first.body).slice(0, 400));
  assert.equal(first.body.imported, 1000);
  assert.equal(first.body.replayed, false);
  assert.equal(await count('packaging_chain_of_custody'), 1000);
  // Same validation, same audit as the single-row form: one custody event per row, plus one event for the import itself.
  assert.equal(await auditCount('packaging.custody_recorded'), 1000);
  assert.equal(await auditCount('bulk_import.completed'), 1);

  const again = await h.importCsv('chain-of-custody', text, { key: 'k-thousand' });
  assert.equal(again.status, 200);
  assert.equal(again.body.replayed, true);
  assert.equal(again.body.imported, 1000);
  assert.equal(again.body.importId, first.body.importId);
  assert.equal(await count('packaging_chain_of_custody'), 1000, 'a repeat must not add rows');
  assert.equal(await auditCount('bulk_import.completed'), 1);

  // Negative control: the same key with a different file is refused, not replayed and not recorded.
  const other = await h.importCsv('chain-of-custody', transfers(999), { key: 'k-thousand' });
  assert.equal(other.status, 409);
  assert.equal(other.body.error.code, 'BULK_IDEMPOTENCY_CONFLICT');
  assert.equal(await count('packaging_chain_of_custody'), 1000);

  // The key is per register: the same key on another register is a different import.
  const market = await h.importCsv('packaging-markets', 'packaging_id,country_code\r\nPKG-A,DE\r\n', { key: 'k-thousand' });
  assert.equal(market.status, 201, JSON.stringify(market.body));
});

test('one bad row rejects the whole file, naming every bad row with its column; the key stays unspent', async () => {
  const before_ = await count('packaging_markets');
  const header = 'packaging_id,country_code,market_role\r\n';
  const rows = [];
  for (let i = 0; i < 50; i += 1) rows.push(`PKG-B,${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))},`);
  rows[10] = 'PKG-B,germany,'; // line 12: the country is not a two-letter code
  rows[30] = 'PKG-B,FR,not_a_role'; // line 32
  const bad = header + rows.join('\r\n') + '\r\n';
  const rejected = await h.importCsv('packaging-markets', bad, { key: 'k-bad' });
  assert.equal(rejected.status, 422);
  assert.equal(rejected.body.error.code, 'BULK_IMPORT_REJECTED');
  assert.equal(rejected.body.error.rowErrorsTotal, 2);
  assert.deepEqual(rejected.body.error.rowErrors.map((e) => [e.row, e.column]), [[12, 'country_code'], [32, 'market_role']]);
  assert.equal(rejected.body.error.rowsChecked, 50);
  assert.ok(rejected.body.error.rowErrors.every((e) => typeof e.code === 'string' && e.message.length > 0));
  assert.equal(await count('packaging_markets'), before_, '48 good rows must not survive 2 bad ones');

  // The rejected key is free: the corrected file goes in with the same key.
  rows[10] = 'PKG-B,DE,';
  rows[30] = 'PKG-B,FR,subsequent_market';
  const fixed = await h.importCsv('packaging-markets', header + rows.join('\r\n') + '\r\n', { key: 'k-bad' });
  assert.equal(fixed.status, 201, JSON.stringify(fixed.body).slice(0, 400));
  assert.equal(await count('packaging_markets'), before_ + 50);
});

test('the report is in the language of the request', async () => {
  const text = 'packaging_id,country_code\r\nNO-SUCH-PACKAGING,DE\r\n';
  const pl = await h.importCsv('packaging-markets', text, { key: 'k-pl', lang: 'pl' });
  assert.equal(pl.status, 422);
  assert.equal(pl.body.error.rowErrors[0].code, 'BULK_PACKAGING_NOT_FOUND');
  assert.equal(pl.body.error.rowErrors[0].column, 'packaging_id');
  assert.match(pl.body.error.rowErrors[0].message, /nie istnieje/u);
  const de = await h.importCsv('packaging-markets', text, { key: 'k-de', lang: 'de' });
  assert.match(de.body.error.rowErrors[0].message, /gibt es bei diesem Mandanten nicht/u);
  const en = await h.importCsv('packaging-markets', text, { key: 'k-en' });
  assert.match(en.body.error.rowErrors[0].message, /does not exist in this tenant/u);
});

test('dry run: the verdict of a real import, and nothing written, audited or recorded', async () => {
  const before_ = await count('packaging_markets');
  const runsBefore = await count('bulk_import_runs');
  const auditBefore = await auditCount('packaging.market_recorded');
  const good = await h.importCsv('packaging-markets', 'packaging_id,country_code\r\nPKG-C,DE\r\nPKG-C,FR\r\n', { dryRun: true });
  assert.equal(good.status, 200);
  assert.equal(good.body.valid, true);
  assert.equal(good.body.wouldImport, 2);
  assert.equal(good.body.imported, 0);
  const bad = await h.importCsv('packaging-markets', 'packaging_id,country_code\r\nPKG-C,DE\r\nPKG-C,xx\r\nPKG-C,ZZZ\r\n', { dryRun: true });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.valid, false);
  assert.deepEqual(bad.body.rowErrors.map((e) => e.row), [3, 4]);
  assert.equal(await count('packaging_markets'), before_);
  assert.equal(await count('bulk_import_runs'), runsBefore);
  assert.equal(await auditCount('packaging.market_recorded'), auditBefore);
  // The dry run did not use a key: the real import of the same file needs one and works.
  const real = await h.importCsv('packaging-markets', 'packaging_id,country_code\r\nPKG-C,DE\r\nPKG-C,FR\r\n', { key: 'k-after-dry' });
  assert.equal(real.status, 201);
});

test('malformed files: header, width, syntax, size and encoding are refused before anything is written', async () => {
  const before_ = await count('packaging_markets');
  const cases = [
    ['unknown column', 'packaging_id,country_code,colour\r\nPKG-A,PL,red\r\n', 'BULK_HEADER_INVALID', 400],
    ['missing required column', 'packaging_id\r\nPKG-A\r\n', 'BULK_HEADER_INVALID', 400],
    ['unterminated quote', 'packaging_id,country_code\r\n"PKG-A,PL\r\n', 'BULK_IMPORT_INVALID', 400],
    ['header only', 'packaging_id,country_code\r\n', 'BULK_IMPORT_INVALID', 400],
  ];
  for (const [index, [name, text, code, status]] of cases.entries()) {
    const result = await h.importCsv('packaging-markets', text, { key: `k-case-${index}` });
    assert.equal(result.status, status, name);
    assert.equal(result.body.error.code, code, name);
  }
  const wide = await h.importCsv('packaging-markets', 'packaging_id,country_code\r\nPKG-A,PL\r\nPKG-A\r\n', { key: 'k-wide' });
  assert.equal(wide.status, 422);
  assert.equal(wide.body.error.rowErrors[0].code, 'BULK_ROW_WIDTH_INVALID');
  const huge = await h.importCsv('packaging-markets', `packaging_id,country_code\r\n${'PKG-A,PL\r\n'.repeat(5001)}`, { key: 'k-huge' });
  assert.equal(huge.status, 413);
  assert.equal(huge.body.error.code, 'BULK_IMPORT_TOO_LARGE');
  const notUtf8 = await h.raw('/v1/bulk/registers/packaging-markets/import', { method: 'POST', body: Buffer.from([0x70, 0xff, 0xfe]), headers: { 'content-type': 'text/csv', 'idempotency-key': 'k-bytes' } });
  assert.equal(notUtf8.status, 400);
  const wrongType = await h.raw('/v1/bulk/registers/packaging-markets/import', { method: 'POST', body: 'packaging_id,country_code\r\nPKG-A,PL\r\n', headers: { 'content-type': 'application/json', 'idempotency-key': 'k-type' } });
  assert.equal(wrongType.status, 400);
  assert.equal(await count('packaging_markets'), before_);
});

test('two tenants: neither can name the other\'s packaging or operators, and keys do not collide', async () => {
  const beforeA = await count('packaging_chain_of_custody');
  // Tenant A's file names tenant B's operator and tenant B's packaging.
  const header = 'packaging_id,from_operator_id,to_operator_id,transferred_on\r\n';
  const attempt = await h.importCsv('chain-of-custody',
    `${header}PKG-A,${h.operators.producer},${h.other.operatorA},2024-01-01\r\nOTHER-PKG,${h.operators.producer},${h.operators.importer},2024-01-02\r\n`, { key: 'k-cross' });
  assert.equal(attempt.status, 422);
  assert.deepEqual(attempt.body.error.rowErrors.map((e) => [e.row, e.column, e.code]), [
    [2, 'to_operator_id', 'BULK_REFERENCE_NOT_FOUND'], [3, 'packaging_id', 'BULK_PACKAGING_NOT_FOUND'],
  ]);
  assert.equal(await count('packaging_chain_of_custody'), beforeA);

  // The other tenant imports in its own tenant, with the very key tenant A used for a different file.
  const own = await h.importCsv('chain-of-custody', `${header}OTHER-PKG,${h.other.operatorA},${h.other.operatorB},2024-01-02\r\n`, { key: 'k-thousand', token: h.other.token });
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.equal(own.body.replayed, false);
  assert.equal(Number((await h.admin('SELECT count(*) AS n FROM packaging_chain_of_custody WHERE tenant_id = $1', [h.other.tenantId])).rows[0].n), 1);
  assert.equal(await count('packaging_chain_of_custody'), beforeA, 'tenant B\'s import did not touch tenant A');
  // And the other tenant cannot reach tenant A's packaging.
  const reverse = await h.importCsv('packaging-markets', 'packaging_id,country_code\r\nPKG-A,IT\r\n', { key: 'k-rev', token: h.other.token });
  assert.equal(reverse.status, 422);
  assert.equal(reverse.body.error.rowErrors[0].code, 'BULK_PACKAGING_NOT_FOUND');
  // The runs table is isolated by row-level security: the runtime principal sees only its tenant's runs.
  const runs = await h.admin('SELECT tenant_id, count(*) AS n FROM bulk_import_runs GROUP BY tenant_id');
  assert.equal(runs.rows.length, 2);
});

test('registers: operators, identification, verifications import through the same rules as one row', async () => {
  const links = await h.importCsv('packaging-operators',
    `packaging_id,operator_id,role,valid_from\r\nPKG-A,${h.operators.producer},manufacturer,2024-01-01\r\nPKG-B,${h.operators.producer},manufacturer,2024-01-01\r\n`, { key: 'k-links' });
  assert.equal(links.status, 201, JSON.stringify(links.body));
  assert.equal(links.body.imported, 2);
  // Negative control: a role the operator does not hold is refused by the same rule as the single-row form.
  const wrongRole = await h.importCsv('packaging-operators',
    `packaging_id,operator_id,role,valid_from\r\nPKG-C,${h.operators.producer},importer,2024-01-01\r\n`, { key: 'k-links-bad' });
  assert.equal(wrongRole.status, 422);
  assert.equal(wrongRole.body.error.rowErrors[0].code, 'OPERATOR_ROLE_NOT_HELD');

  const identification = await h.importCsv('packaging-identification',
    `packaging_id,element,element_kind,medium\r\nPKG-A,=SUM(1+1),${IDENTIFICATION_KINDS[0]},${IDENTIFICATION_MEDIA[0]}\r\nPKG-A,B-2,${IDENTIFICATION_KINDS[1]},${IDENTIFICATION_MEDIA[0]}\r\n`, { key: 'k-ident' });
  assert.equal(identification.status, 201, JSON.stringify(identification.body));
  const stored = await h.admin('SELECT element FROM packaging_identification WHERE tenant_id = $1 ORDER BY element', [h.tenantId]);
  assert.deepEqual(stored.rows.map((r) => r.element), ['=SUM(1+1)', 'B-2'], 'stored verbatim; the guard applies on the way out');
  const badIdentification = await h.importCsv('packaging-identification', `packaging_id,element,element_kind,medium\r\nPKG-A,X,nonsense,${IDENTIFICATION_MEDIA[0]}\r\n`, { key: 'k-ident-bad' });
  assert.equal(badIdentification.status, 422);
  assert.equal(badIdentification.body.error.rowErrors[0].column, 'element_kind');

  const verification = await h.importCsv('operator-verifications',
    `packaging_id,operator_id,operator_role,verification_kind,verified_on,outcome\r\nPKG-A,${h.operators.importer},importer,not_a_kind,2024-02-01,confirmed\r\n`, { key: 'k-ver' });
  assert.equal(verification.status, 422, 'a bad enumeration value is refused through the single-row rule');
  assert.equal(verification.body.error.rowErrors[0].row, 2);
  // A supplier-less role that may record operators but not manage gaps cannot import verifications.
  const noGap = await h.importCsv('operator-verifications', 'packaging_id,operator_id,operator_role,verification_kind,verified_on,outcome\r\n', { key: 'k-ver-2', as: 'packaging_editor' });
  assert.equal(noGap.status, 404);
});
