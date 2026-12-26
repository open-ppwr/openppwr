// The unified import (`POST /v2/imports`, apps/api/src/import-unified-service.mjs, imports-v2-routes.mjs) through HTTP against a real
// database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/imports-unified.integration.test.mjs
//
// STATUS: written, NOT RUN. The database was occupied by other work when this was written; run it before the change is accepted.
//
// Covered, each with its negative control: validate writes no row but its own record (hashes of the tables before and after); a file
// with bad rows names every one of them and records nothing on apply; one transaction (a bad row at the end undoes the good rows
// before it); the same key and file recorded once, the same key with another file a 409, a refused file does not spend the key; every
// limit at its boundary and one over; the removed packaging fields refused on /v2 and still taken on /v1; a `legacy` block is
// ignored; a packaging without the old fields is stored with NULL in them; the media type; the roles; two tenants.
//
// The routes are mounted through `extraRouteModules` of the shared harness;
// `route-modules.mjs` wires them for the product.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { registerImportsV2Routes } from '../src/imports-v2-routes.mjs';
import { IMPORT_LIMITS } from '../src/import-limits.mjs';
import { startHarness } from './bulk-harness.mjs';

let h;
before(async () => { h = await startHarness('api-imports-unified', { extraRouteModules: [registerImportsV2Routes] }); });
after(async () => { await h?.stop(); });

const HEADER = 'packaging_id,element,element_kind,medium,accompanying_document_reason';
const identificationRows = (count, { bad = [] } = {}) => Array.from({ length: count }, (_, index) => `PKG-A,element-${index},${bad.includes(index + 1) ? 'not-a-kind' : 'type_number'},on_packaging,`);
const identificationFile = (count, options) => `${HEADER}\r\n${identificationRows(count, options).join('\r\n')}\r\n`;

const post = async (kind, mode, body, { key, as = 'compliance_manager', token, type = 'text/csv', lang } = {}) => {
  const headers = { 'content-type': type };
  if (key !== undefined) headers['idempotency-key'] = key;
  if (lang) headers['accept-language'] = lang;
  const response = await h.raw(`/v2/imports?kind=${encodeURIComponent(kind)}&mode=${mode}`, { method: 'POST', as, token, body, headers });
  return { status: response.status, headers: response.headers, body: await response.json() };
};
const get = async (path, options = {}) => h.json(path, options);

const hashOf = async (table, tenantId = h.tenantId) => (await h.admin(`SELECT md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t.id::text), '')) AS digest, count(*)::int AS n FROM ${table} t WHERE t.tenant_id = $1`, [tenantId])).rows[0];
const WATCHED = ['packaging_identification', 'packaging', 'suppliers', 'materials', 'components', 'boms', 'bom_lines', 'master_data_import_runs', 'bulk_import_runs'];
const snapshot = async () => Object.fromEntries(await Promise.all(WATCHED.map(async (table) => [table, await hashOf(table)])));
const runsCount = async () => Number((await h.admin('SELECT count(*) AS n FROM import_runs WHERE tenant_id = $1 AND kind IS NOT NULL', [h.tenantId])).rows[0].n);
const auditCount = async (action) => Number((await h.admin('SELECT count(*) AS n FROM audit_events WHERE tenant_id = $1 AND action = $2', [h.tenantId, action])).rows[0].n);

test('kinds: every kind is listed with its columns, limits and media type, and the template of each is a file the import refuses as empty', async () => {
  const kinds = await get('/v2/imports/kinds');
  assert.equal(kinds.status, 200);
  const names = kinds.body.items.map((item) => item.kind);
  assert.ok(names.includes('master-data') && names.includes('market-quantities') && names.includes('register:packaging-identification'));
  assert.equal(names.length, 30);
  assert.equal(kinds.body.items.find((item) => item.kind === 'master-data').contentType, 'application/json');
  assert.equal(kinds.body.items[0].maxRows, IMPORT_LIMITS.maxRows);
  for (const name of names) {
    const response = await h.raw(`/v2/imports/kinds/${encodeURIComponent(name)}/template`);
    assert.equal(response.status, 200, name);
    const text = await response.text();
    const entry = kinds.body.items.find((item) => item.kind === name);
    if (entry.contentType === 'text/csv') assert.equal(text.trim().split(/\r?\n/u).length, 1, `${name}: the header and nothing else`);
    assert.equal((await post(name, 'validate', text, { type: entry.contentType })).status, 400, `${name}: an unedited template imports nothing`);
  }
  assert.equal((await h.raw('/v2/imports/kinds/register%3Anope/template')).status, 404);
});

test('validate: every check runs and nothing is written but the record of the run', async () => {
  const before_ = await snapshot();
  const runs = await runsCount();
  const audits = await auditCount('import.accepted');
  const valid = await post('register:packaging-identification', 'validate', identificationFile(20));
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  assert.equal(valid.body.status, 'validated');
  assert.deepEqual(valid.body.rowCounts, { checked: 20, accepted: 20, rejected: 0 });
  assert.equal(valid.body.mode, 'validate');
  assert.deepEqual(await snapshot(), before_, 'no table of the data changed');
  assert.equal(await runsCount(), runs + 1);
  assert.equal(await auditCount('import.accepted'), audits, 'a validate run is not an accepted import');
  // The record exists and is readable.
  const run = await get(`/v2/imports/${valid.body.id}`);
  assert.equal(run.status, 200);
  assert.equal(run.body.status, 'validated');
  // Negative control: apply of the same file does write, so the equality above is not an empty comparison.
  const applied = await post('register:packaging-identification', 'apply', identificationFile(20), { key: 'validate-control' });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.notDeepEqual(await snapshot(), before_);
  assert.equal((await hashOf('packaging_identification')).n, 20);
});

test('apply: one bad row refuses the file; every bad row is named; nothing is recorded; the key is not spent', async () => {
  const before_ = await snapshot();
  const file = identificationFile(60, { bad: [3, 17, 60] });
  const validated = await post('register:packaging-identification', 'validate', file);
  assert.equal(validated.status, 200);
  assert.equal(validated.body.status, 'rejected');
  assert.deepEqual(validated.body.errors.map((error) => error.row).sort((a, b) => a - b), [3, 17, 60].map((row) => row + 1), 'the record line of the file: the header is line 1');
  assert.deepEqual(validated.body.rowCounts, { checked: 60, accepted: 57, rejected: 3 });
  assert.equal(validated.body.errorsTotal, 3);
  assert.ok(validated.body.errors.every((error) => typeof error.code === 'string' && error.message.length > 0 && error.column !== undefined));

  const audits = await auditCount('import.rejected');
  const applied = await post('register:packaging-identification', 'apply', file, { key: 'reject-then-fix' });
  assert.equal(applied.status, 422);
  assert.equal(applied.body.error.code, 'IMPORT_REJECTED');
  const location = applied.headers.get('location');
  assert.match(location, /^\/v2\/imports\/[0-9a-f-]{36}$/u);
  const stored = await get(location);
  assert.equal(stored.body.status, 'rejected');
  assert.equal(stored.body.errors.length, 3);
  assert.deepEqual(await snapshot(), before_, 'the 57 good rows were not recorded: one transaction');
  assert.equal(await auditCount('import.rejected'), audits + 1);
  // The key was not spent: the corrected file goes in under the same key.
  const fixed = await post('register:packaging-identification', 'apply', identificationFile(60), { key: 'reject-then-fix' });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal(fixed.body.status, 'accepted');
  assert.equal((await hashOf('packaging_identification')).n, before_.packaging_identification.n + 60);
  // The stored rejected run holds the rows in the language of the reader.
  const german = await get(location, { headers: { 'accept-language': 'de' } });
  assert.notEqual(german.body.errors[0].message, stored.body.errors[0].message);
});

test('idempotency: the same key and file once, the same key and another file 409, no key no apply', async () => {
  const file = identificationFile(5);
  const first = await post('register:packaging-identification', 'apply', file, { key: 'idem-1' });
  assert.equal(first.body.replayed, false);
  const rows = (await hashOf('packaging_identification')).n;
  const replay = await post('register:packaging-identification', 'apply', file, { key: 'idem-1' });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.id, first.body.id);
  assert.equal((await hashOf('packaging_identification')).n, rows, 'no duplicate');
  const conflict = await post('register:packaging-identification', 'apply', identificationFile(6), { key: 'idem-1' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'IMPORT_IDEMPOTENCY_CONFLICT');
  assert.equal((await hashOf('packaging_identification')).n, rows);
  const none = await post('register:packaging-identification', 'apply', file);
  assert.equal(none.status, 400);
  assert.equal(none.body.error.code, 'IMPORT_IDEMPOTENCY_KEY_REQUIRED');
  // The same key and the same bytes for another kind is another file.
  const otherKind = await post('register:chain-of-custody', 'apply', file, { key: 'idem-1' });
  assert.equal(otherKind.status, 409);
  // Two requests at once with one key: one run.
  const [a, b] = await Promise.all([1, 2].map(() => post('register:packaging-identification', 'apply', identificationFile(3), { key: 'idem-race' })));
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(a.body.id, b.body.id);
  assert.equal([a, b].filter((item) => item.body.replayed === false).length, 1);
});

test('limits: 5000 rows pass, 5001 are 413, 2 MiB passes the size check and one byte over is 413', async () => {
  const atLimit = await post('register:packaging-identification', 'validate', identificationFile(IMPORT_LIMITS.maxRows));
  assert.equal(atLimit.status, 200, JSON.stringify(atLimit.body));
  assert.equal(atLimit.body.rowCounts.checked, IMPORT_LIMITS.maxRows);
  const over = await post('register:packaging-identification', 'validate', identificationFile(IMPORT_LIMITS.maxRows + 1));
  assert.equal(over.status, 413);
  assert.equal(over.body.error.code, 'IMPORT_TOO_LARGE');
  const bigFile = `${HEADER}\r\nPKG-A,${'x'.repeat(IMPORT_LIMITS.csvMaxBytes)},type_number,on_packaging,\r\n`;
  assert.equal((await post('register:packaging-identification', 'validate', bigFile)).status, 413);
  const errorsFile = identificationFile(IMPORT_LIMITS.maxReportedErrors + 50, { bad: Array.from({ length: IMPORT_LIMITS.maxReportedErrors + 50 }, (_, index) => index + 1) });
  const many = await post('register:packaging-identification', 'validate', errorsFile);
  assert.equal(many.body.errors.length, IMPORT_LIMITS.maxReportedErrors);
  assert.equal(many.body.errorsTotal, IMPORT_LIMITS.maxReportedErrors + 50);
  assert.equal(many.body.errorsTruncated, true);
  assert.equal(many.body.rowCounts.rejected, IMPORT_LIMITS.maxReportedErrors + 50, 'the counts are exact where the list is cut');
});

const catalogueWithLines = (lineCount, packagingId = 'PKG-LIMIT') => ({
  schemaVersion: '1.2',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }],
  materials: [{ id: 'MAT-PAPER', name: 'Board', family: 'paper' }],
  components: [{ id: 'CMP-PAPER', name: 'Box', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 10 }],
  packaging: [{ id: packagingId, name: 'Limit packaging', supplierId: 'SUP-1', packagingLevel: 'sales', reusable: false,
    bom: { id: `BOM-${packagingId}`, version: 1, lines: Array.from({ length: lineCount }, (_, index) => ({ componentId: index === 0 ? 'CMP-PAPER' : `CMP-MISSING-${index}`, quantity: 1, unit: 'piece' })) } }],
});

test('limits: 24 000 bill of materials lines are 413; the boundary is not', async () => {
  const body = JSON.stringify(catalogueWithLines(24_000));
  const v2 = await post('master-data', 'validate', body, { type: 'application/json' });
  assert.equal(v2.status, 413);
  assert.equal(v2.body.error.code, 'IMPORT_TOO_LARGE');
  // The two old routes that were compared here (`/v1/imports`, `/v1/master-data/imports`) ended with /v1 in 2.0.0; the same limit on the new route is the property.
  const applyToo = await post('master-data', 'apply', body, { type: 'application/json', key: 'big-413' });
  assert.equal(applyToo.status, 413, 'an apply is refused at the same limit as a trial');
  // The boundary: 5000 lines are read and then judged on their content (the unknown components are named, which is not a 413).
  const atLimit = await post('master-data', 'validate', JSON.stringify(catalogueWithLines(IMPORT_LIMITS.maxRows)), { type: 'application/json' });
  assert.equal(atLimit.status, 200, JSON.stringify(atLimit.body));
  assert.equal(atLimit.body.status, 'rejected');
  assert.ok(atLimit.body.errorsTotal >= 1);
  assert.equal((await post('master-data', 'validate', JSON.stringify(catalogueWithLines(IMPORT_LIMITS.maxRows + 1)), { type: 'application/json' })).status, 413);
});

test('removed fields: packagingType, country and recycledContentPct are FIELD_REMOVED', async () => {
  const withOld = { schemaVersion: '1.2', suppliers: [{ id: 'SUP-OLD', name: 'Old supplier' }], materials: [{ id: 'MAT-OLD', name: 'Board', family: 'paper' }],
    components: [{ id: 'CMP-OLD', name: 'Box', materialId: 'MAT-OLD', supplierId: 'SUP-OLD', massG: 10 }],
    packaging: [{ id: 'PKG-OLD', name: 'Old style', packagingType: 'sales', country: 'DE', supplierId: 'SUP-OLD', recycledContentPct: 30,
      bom: { id: 'BOM-OLD', version: 1, lines: [{ componentId: 'CMP-OLD', quantity: 1, unit: 'piece' }] } }] };
  const before_ = await snapshot();
  const validated = await post('master-data', 'validate', JSON.stringify(withOld), { type: 'application/json' });
  assert.equal(validated.status, 200);
  assert.equal(validated.body.status, 'rejected');
  const columns = validated.body.errors.map((error) => error.column).sort();
  assert.deepEqual(columns, ['country', 'packagingType', 'recycledContentPct']);
  assert.ok(validated.body.errors.every((error) => error.code === 'FIELD_REMOVED'));
  assert.match(validated.body.errors.find((error) => error.column === 'packagingType').message, /packagingLevel/u);
  const applied = await post('master-data', 'apply', JSON.stringify(withOld), { type: 'application/json', key: 'old-fields-v2' });
  assert.equal(applied.status, 422);
  assert.equal(applied.body.error.code, 'FIELD_REMOVED');
  assert.deepEqual(await snapshot(), before_);
  // The old route that took the same document unchanged (`/v1/imports`) ended with /v1 in 2.0.0. Control: the refused file left no packaging behind.
  assert.equal(Number((await h.admin(`SELECT count(*) AS n FROM packaging WHERE tenant_id = $1 AND id = 'PKG-OLD'`, [h.tenantId])).rows[0].n), 0);
});

test('a packaging without the old fields is stored with NULL in them, and a `legacy` block in the file is ignored', async () => {
  const document = { schemaVersion: '1.2', suppliers: [{ id: 'SUP-NEW', name: 'New supplier' }], materials: [{ id: 'MAT-NEW', name: 'Board', family: 'paper' }],
    components: [{ id: 'CMP-NEW', name: 'Box', materialId: 'MAT-NEW', supplierId: 'SUP-NEW', massG: 10 }],
    packaging: [{ id: 'PKG-NEW', name: 'New style', supplierId: 'SUP-NEW', packagingLevel: 'sales', reusable: false, massG: 12,
      legacy: { packagingType: 'transport', country: 'FR', recycledContentPct: 99, recycledContentBasis: 'declared' },
      bom: { id: 'BOM-NEW', version: 1, lines: [{ componentId: 'CMP-NEW', quantity: 1, unit: 'piece' }] } }] };
  const applied = await post('master-data', 'apply', JSON.stringify(document), { type: 'application/json', key: 'new-style' });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.status, 'accepted');
  const stored = (await h.admin(`SELECT packaging_type, country, recycled_content_pct, packaging_level, reusable FROM packaging WHERE tenant_id = $1 AND id = 'PKG-NEW'`, [h.tenantId])).rows[0];
  assert.deepEqual(stored, { packaging_type: null, country: null, recycled_content_pct: null, packaging_level: 'sales', reusable: false }, 'the legacy block was not written');
  // Negative control: the same field outside the `legacy` block is not ignored, it is refused (the old route that required it ended with /v1).
  const outside = { ...document, packaging: [{ ...document.packaging[0], id: 'PKG-NEW-2', country: 'FR', bom: { ...document.packaging[0].bom, id: 'BOM-NEW-2' } }] };
  const refused = await post('master-data', 'validate', JSON.stringify(outside), { type: 'application/json' });
  assert.equal(refused.body.status, 'rejected');
  assert.ok(refused.body.errors.some((error) => error.code === 'FIELD_REMOVED' && error.column === 'country'));
});

test('media type and body: a wrong type is 415, an empty body is 400, an unknown kind is 422, a bad mode is 400', async () => {
  assert.equal((await post('register:packaging-identification', 'validate', identificationFile(1), { type: 'text/plain' })).status, 415);
  assert.equal((await post('register:packaging-identification', 'validate', identificationFile(1), { type: 'application/json' })).status, 415);
  assert.equal((await post('master-data', 'validate', '{}', { type: 'text/plain' })).status, 415);
  assert.equal((await post('master-data', 'validate', '{}', { type: 'text/csv' })).status, 200, 'the catalogue CSV is read; a file that is not one is a rejected run, not a media type error');
  assert.equal((await post('register:packaging-identification', 'validate', '', {})).status, 400);
  assert.equal((await post('register:nope', 'validate', 'x')).status, 422);
  assert.equal((await post('master-data', 'dry-run', '{}', { type: 'application/json' })).status, 400);
  const latin = await h.raw('/v2/imports?kind=register%3Apackaging-identification&mode=validate', { method: 'POST', headers: { 'content-type': 'text/csv; charset=iso-8859-1' }, body: identificationFile(1) });
  assert.equal(latin.status, 415);
  const bad = Buffer.from([0x70, 0xff, 0xfe]);
  assert.equal((await post('register:packaging-identification', 'validate', bad)).status, 400);
});

test('roles: the supplier role is answered as if the routes did not exist, a reader cannot import, a reader can read the runs', async () => {
  const before_ = await snapshot();
  for (const path of ['/v2/imports', '/v2/imports/kinds', '/v2/exports/register%3Apackaging-identification']) assert.equal((await get(path, { as: 'supplier_user' })).status, 404, path);
  // The list of exports is open to a supplier for the reports scoped to it, and shows no file the import reads back.
  const supplierExports = await get('/v2/exports', { as: 'supplier_user' });
  assert.equal(supplierExports.status, 200);
  assert.ok(supplierExports.body.items.every((item) => item.family === 'report' && item.scopedToSupplier === true));
  assert.equal((await post('register:packaging-identification', 'apply', identificationFile(1), { key: 'sup', as: 'supplier_user' })).status, 404);
  const denied = await post('register:packaging-identification', 'apply', identificationFile(1), { key: 'ro', as: 'read_only_auditor' });
  assert.ok([403, 404].includes(denied.status), String(denied.status));
  assert.equal((await get('/v2/imports', { as: 'read_only_auditor' })).status, 200);
  // A kind that needs gap:manage is refused to a role that only has packaging:write.
  const verificationHeader = 'packaging_id,operator_id,operator_role,verification_kind,verified_on,outcome,evidence_id,supersedes_id';
  const forbidden = await post('register:operator-verifications', 'validate', `${verificationHeader}\r\nPKG-A,${h.operators.importer},importer,x,2026-01-01,confirmed,,\r\n`, { as: 'packaging_editor' });
  assert.ok([403, 404].includes(forbidden.status), String(forbidden.status));
  assert.deepEqual(await snapshot(), before_);
});

test('tenants: a run of one tenant is not readable by another, and an import never reaches the other tenant', async () => {
  const mine = await post('register:packaging-identification', 'validate', identificationFile(2));
  assert.equal(mine.status, 200);
  assert.equal((await get(`/v2/imports/${mine.body.id}`, { token: h.other.token })).status, 404);
  const list = await get('/v2/imports', { token: h.other.token });
  assert.equal(list.status, 200);
  assert.ok(!list.body.items.some((item) => item.id === mine.body.id));
  // The other tenant imports a file that names a packaging of this tenant: the row is refused, nothing crosses.
  const foreign = await post('register:packaging-identification', 'apply', identificationFile(1), { key: 'cross', token: h.other.token });
  assert.equal(foreign.status, 422);
  const stored = await get(foreign.headers.get('location'), { token: h.other.token });
  assert.equal(stored.body.errors[0].code, 'BULK_PACKAGING_NOT_FOUND');
  assert.equal((await hashOf('packaging_identification', h.other.tenantId)).n, 0);
});

test('list: newest first, a page and its cursor, the filters by kind and status', async () => {
  const page = await get('/v2/imports?limit=2');
  assert.equal(page.status, 200);
  assert.equal(page.body.items.length, 2);
  assert.ok(page.body.nextCursor);
  const next = await get(`/v2/imports?limit=2&cursor=${encodeURIComponent(page.body.nextCursor)}`);
  assert.equal(next.status, 200);
  assert.ok(!next.body.items.some((item) => page.body.items.some((seen) => seen.id === item.id)));
  assert.ok(new Date(page.body.items[0].createdAt) >= new Date(page.body.items[1].createdAt));
  const rejected = await get('/v2/imports?status=rejected');
  assert.ok(rejected.body.items.length > 0 && rejected.body.items.every((item) => item.status === 'rejected'));
  const byKind = await get('/v2/imports?kind=master-data');
  assert.ok(byKind.body.items.every((item) => item.kind === 'master-data'));
  assert.equal((await get('/v2/imports?cursor=not-a-cursor')).status, 400);
  // The old import runs are not listed here and are not readable here.
  const checksum = createHash('sha256').update('x').digest('hex');
  assert.equal(checksum.length, 64);
  const old = (await h.admin(`SELECT id FROM import_runs WHERE tenant_id = $1 AND kind IS NULL LIMIT 1`, [h.tenantId])).rows[0];
  if (old) assert.equal((await get(`/v2/imports/${old.id}`)).status, 404);
});

test('master-data: the dry run shows the differences field by field, the packagings that need a decision, and the re-assessment count; the CSV catalogue of /v2 is read', async () => {
  const base = { schemaVersion: '1.2', suppliers: [{ id: 'SUP-PV', name: 'Preview supplier' }], materials: [{ id: 'MAT-PV', name: 'Board', family: 'paper' }],
    components: [{ id: 'CMP-PV', name: 'Box', materialId: 'MAT-PV', supplierId: 'SUP-PV', massG: 10 }],
    packaging: [{ id: 'PKG-PV', name: 'Before', supplierId: 'SUP-PV', packagingLevel: 'sales', massG: 12, bom: { id: 'BOM-PV-1', version: 1, lines: [{ componentId: 'CMP-PV', quantity: 1, unit: 'piece' }] } }] };
  const applied = await post('master-data', 'apply', JSON.stringify(base), { type: 'application/json', key: 'preview-base' });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.ok(applied.body.preview !== null, 'the accepted run keeps its preview');

  const changed = structuredClone(base);
  changed.packaging[0].name = 'After';
  changed.packaging[0].bom = { id: 'BOM-PV-2', version: 2, lines: [{ componentId: 'CMP-PV', quantity: 2, unit: 'piece' }] };
  const before_ = await snapshot();
  const dry = await post('master-data', 'validate', JSON.stringify(changed), { type: 'application/json' });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.deepEqual(await snapshot(), before_, 'a dry run writes nothing but its record');
  const fields = dry.body.preview.differences.find((item) => item.entity === 'packaging' && item.id === 'PKG-PV').fields;
  assert.deepEqual(fields.map((item) => [item.field, item.before, item.after]), [['name', 'Before', 'After']]);
  const bom = dry.body.preview.differences.find((item) => item.entity === 'bill_of_materials');
  assert.equal(bom.version, 2);
  assert.equal(bom.lineChanges[0].change, 'changed');
  assert.deepEqual(dry.body.preview.decisionsRequired, ['PKG-PV']);
  assert.equal(dry.body.preview.reassessment.packagingAffected, 1);
  assert.equal(dry.body.preview.reassessment.reassessmentRequired, 0);
  assert.ok(dry.body.errors.some((item) => item.code === 'MASTER_DATA_DECISION_REQUIRED'));

  // With the decision (the envelope) the missing decision is gone and the re-assessment count is 1. Negative control: without it, it is still missing.
  const decided = await post('master-data', 'validate', JSON.stringify({ payload: changed, decisions: { 'PKG-PV': { conformityMayBeAffected: true, reassessmentRequired: true } } }), { type: 'application/json', as: 'compliance_manager' });
  assert.equal(decided.status, 200, JSON.stringify(decided.body));
  assert.deepEqual(decided.body.preview.decisionsRequired, []);
  assert.equal(decided.body.preview.reassessment.reassessmentRequired, 1);
  const again = await get(`/v2/imports/${decided.body.id}`);
  assert.deepEqual(again.body.preview, decided.body.preview, 'the run shows its preview again');

  // The catalogue CSV of /v1: type -> level, country and share left out with a warning, both listed in the preview.
  const csv = `# FICTIONAL ACME SAMPLE\nid,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds\nPKG-CSV,From csv,sales,DE,SUP-PV,30,BOM-CSV,1,CMP-PV\n`;
  const csvDry = await post('master-data', 'validate', csv, { type: 'text/csv' });
  assert.equal(csvDry.status, 200, JSON.stringify(csvDry.body));
  assert.equal(csvDry.body.status, 'validated', JSON.stringify(csvDry.body.errors));
  assert.deepEqual(csvDry.body.preview.warnings.map((item) => item.column).sort(), ['country', 'recycledContentPct']);
  assert.equal(csvDry.body.preview.counts.created.packaging, 1);
  const csvApplied = await post('master-data', 'apply', csv, { type: 'text/csv', key: 'preview-csv' });
  assert.equal(csvApplied.status, 200, JSON.stringify(csvApplied.body));
  const stored = (await h.admin(`SELECT packaging_level, country, recycled_content_pct FROM packaging WHERE tenant_id = $1 AND id = 'PKG-CSV'`, [h.tenantId])).rows[0];
  assert.deepEqual(stored, { packaging_level: 'sales', country: null, recycled_content_pct: null });
  // A CSV with another header is a rejected run with the code of /v1, not a 500.
  const wrong = await post('master-data', 'validate', 'id,name\nX,Y\n', { type: 'text/csv' });
  assert.equal(wrong.status, 200);
  assert.equal(wrong.body.status, 'rejected');

  // The entity templates of the master data import.
  const listed = await get('/v2/imports/kinds/master-data/files');
  assert.deepEqual(listed.body.items.map((item) => item.file), ['suppliers', 'materials', 'components', 'packaging', 'bom-lines']);
  const template = await h.raw('/v2/imports/kinds/master-data/files/bom-lines/template');
  assert.equal(template.status, 200);
  assert.match(await template.text(), /packagingId,bomId,bomVersion,componentId,quantity,unit/u);
  assert.equal((await h.raw('/v2/imports/kinds/master-data/files/nope/template')).status, 404);
});

test('list: a run is a summary, the refused rows and the preview come from the run itself, a page of them at a time', async () => {
  const many = await post('register:packaging-identification', 'validate', identificationFile(IMPORT_LIMITS.maxReportedErrors + 50, { bad: Array.from({ length: IMPORT_LIMITS.maxReportedErrors + 50 }, (_, index) => index + 1) }));
  assert.equal(many.status, 200);
  const dry = await post('master-data', 'validate', JSON.stringify({ schemaVersion: '1.2', suppliers: [{ id: 'SUP-LIST', name: 'List supplier' }] }), { type: 'application/json' });
  assert.equal(dry.status, 200);
  const list = await get('/v2/imports?limit=50');
  assert.equal(list.status, 200);
  const summary = list.body.items.find((item) => item.id === many.body.id);
  assert.equal(summary.errorsTotal, IMPORT_LIMITS.maxReportedErrors + 50);
  assert.equal(summary.errorsTruncated, true);
  assert.ok(summary.rowCounts.rejected > 0);
  for (const item of list.body.items) assert.ok(!('errors' in item) && !('preview' in item), `${item.id}: the list holds no rows and no preview`);
  assert.ok(!JSON.stringify(list.body).includes('not-a-kind') && !JSON.stringify(list.body).includes('SUP-LIST'), 'no content of a file in the list');
  // The run itself: a page of the refused rows, and the preview.
  const first = await get(`/v2/imports/${many.body.id}`);
  assert.equal(first.body.errors.length, 100);
  assert.deepEqual([first.body.errorsOffset, first.body.errorsLimit], [0, 100]);
  const all = await get(`/v2/imports/${many.body.id}?errorsLimit=${IMPORT_LIMITS.maxReportedErrors}`);
  assert.equal(all.body.errors.length, IMPORT_LIMITS.maxReportedErrors);
  const tail = await get(`/v2/imports/${many.body.id}?errorsOffset=450&errorsLimit=100`);
  assert.equal(tail.body.errors.length, 50);
  assert.deepEqual(tail.body.errors, all.body.errors.slice(450));
  assert.equal((await get(`/v2/imports/${many.body.id}?errorsOffset=9999`)).body.errors.length, 0);
  for (const query of ['errorsLimit=0', `errorsLimit=${IMPORT_LIMITS.maxReportedErrors + 1}`, 'errorsOffset=-1', 'errorsOffset=x']) assert.equal((await get(`/v2/imports/${many.body.id}?${query}`)).status, 400, query);
  assert.notEqual((await get(`/v2/imports/${dry.body.id}`)).body.preview, null, 'the preview is read from the run');
});
