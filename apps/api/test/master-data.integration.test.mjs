// Master data update on the embedded PostgreSQL: a changed mass, material, supplier or bill of materials, a repeat with no
// change, a failure halfway through a file, two tenants, and the CSV files. See `src/master-data-service.mjs`.

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../src/app.mjs';
import { executeImport } from '../src/import-service.mjs';
import { registerMasterDataRoutes } from '../src/master-data-routes.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
const other = { tenantId: randomUUID(), actorId: randomUUID(), token: `other-${randomUUID()}` };
const supplierTokens = { 'SUP-1': `sup1-${randomUUID()}`, 'SUP-2': `sup2-${randomUUID()}` };
let keyCounter = 0;
const sha = (text) => createHash('sha256').update(text).digest('hex');
const nextKey = () => `md-${(keyCounter += 1)}`;
const q = (text, params = []) => database.admin.query(text, params);

const BASE = {
  schemaVersion: '1.2',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }, { id: 'SUP-2', name: 'Fictional supplier two' }, { id: 'SUP-3', name: 'Fictional supplier three' }],
  materials: [{ id: 'MAT-PAPER', name: 'Board', family: 'paper', isPlastic: false }, { id: 'MAT-PLASTIC', name: 'Film', family: 'plastic', isPlastic: true }],
  components: [
    { id: 'CMP-PAPER', name: 'Box', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 10 },
    { id: 'CMP-PLASTIC', name: 'Wrap', materialId: 'MAT-PLASTIC', supplierId: 'SUP-1', massG: 2.5 },
    { id: 'CMP-LID', name: 'Lid', materialId: 'MAT-PLASTIC', supplierId: 'SUP-2', massG: 1 },
  ],
  packaging: [
    { id: 'PKG-A', name: 'Packaging A', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, mass: { value: 50, unit: 'g' }, packagingLevel: 'sales', reusable: false,
      bom: { id: 'BOM-A-1', version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }, { componentId: 'CMP-PLASTIC', quantity: 2, unit: 'piece' }] } },
    { id: 'PKG-B', name: 'Packaging B', packagingType: 'sales', country: 'DE', supplierId: 'SUP-2', recycledContentPct: 30, mass: { value: 20, unit: 'g' },
      bom: { id: 'BOM-B-1', version: 1, lines: [{ componentId: 'CMP-LID', quantity: 1, unit: 'piece' }] } },
    { id: 'PKG-C', name: 'Packaging C', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 10, mass: { value: 30, unit: 'g' },
      bom: { id: 'BOM-C-1', version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }] } },
  ],
};

async function call(path, { method = 'GET', token, body, headers = {}, raw } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${token ?? identities.compliance_manager.token}`, ...headers },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const type = response.headers.get('content-type') ?? '';
  return { status: response.status, body: type.includes('json') ? await response.json() : await response.text() };
}

const update = (request, { key, token, lang } = {}) => call('/v1/master-data/imports', {
  method: 'POST', token, body: request, headers: { 'content-type': 'application/json', ...(key === undefined ? {} : { 'idempotency-key': key }), ...(lang ? { 'accept-language': lang } : {}) },
});
const apply = (request, key = nextKey()) => update(request, { key });
const state = async () => ({
  packaging: (await q('SELECT id, name, supplier_id, mass_g::float8 AS mass_g, mass_source_unit, recycled_content_pct::float8 AS pct, reusable FROM packaging WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows,
  boms: (await q('SELECT id, packaging_id, version, status FROM boms WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows,
  lines: (await q('SELECT count(*)::int AS n FROM bom_lines WHERE tenant_id = $1', [tenantId])).rows[0].n,
  components: (await q('SELECT id, material_id, supplier_id, mass_g::float8 AS mass_g FROM components WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows,
  materials: (await q('SELECT id, family, is_plastic FROM materials WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows,
  changeLog: (await q('SELECT count(*)::int AS n FROM packaging_change_log WHERE tenant_id = $1', [tenantId])).rows[0].n,
  audit: (await q('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1', [tenantId])).rows[0].n,
  runs: (await q('SELECT count(*)::int AS n FROM master_data_import_runs WHERE tenant_id = $1', [tenantId])).rows[0].n,
  requirements: (await q('SELECT count(*)::int AS n FROM evidence_requirements WHERE tenant_id = $1', [tenantId])).rows[0].n,
});

before(async () => {
  database = await startTestDatabase('api-master-data');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const big = [{ dimension: 'subject', windowMs: 60_000, max: 1_000_000 }];
  const bootstrapSecret = `boot-${randomUUID()}`;
  const app = createApp({
    pool, bootstrapToken: bootstrapSecret, routeModules: [registerMasterDataRoutes],
    rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules: { ...DEFAULT_RATE_LIMIT_RULES, read: big, import: big, ruleManage: big, assessmentRun: big } }),
  });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v1/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  tenantId = (await q('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;

  // The baseline catalogue goes in through the existing create-only import: the update mode must work on what it left.
  const imported = await call('/v1/imports', { method: 'POST', token: identities.packaging_editor.token, body: BASE, headers: { 'content-type': 'application/json', 'idempotency-key': 'md-baseline' } });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));

  // The K1 rule package: requirements of suppliers exist from here on.
  const k1 = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  const loaded = await call('/v1/rule-packages', { method: 'POST', token: identities.tenant_admin.token, body: k1, headers: { 'content-type': 'application/json' } });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));

  for (const [supplierId, token] of Object.entries(supplierTokens)) {
    await q(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,$3,'supplier_user',$4,$5)`, [tenantId, randomUUID(), `account of ${supplierId}`, supplierId, tokenHash(token)]);
  }
  await q('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [other.tenantId, `other-${randomUUID().slice(0, 8)}`, 'Other tenant (fictional)', 'Synthetic.']);
  await q(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'other admin','tenant_admin',NULL,$3)`, [other.tenantId, other.actorId, tokenHash(other.token)]);
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
});

test('baseline: the create-only import left one approved bill per packaging and requirements for the suppliers', async () => {
  const s = await state();
  assert.deepEqual(s.boms.map((bom) => [bom.id, bom.status]), [['BOM-A-1', 'approved'], ['BOM-B-1', 'approved'], ['BOM-C-1', 'approved']]);
  assert.ok(s.requirements > 0, 'the K1 rules raised evidence requirements');
  const run = await call('/v1/assessments/run', { method: 'POST', body: {}, headers: { 'content-type': 'application/json' } });
  assert.equal(run.status, 201, JSON.stringify(run.body));
});

test('dry run reports every difference field by field and writes nothing, not even a run record', async () => {
  const before = await state();
  const request = { dryRun: true, payload: { packaging: [{ id: 'PKG-A', mass: { value: 0.055, unit: 'kg' }, name: 'Packaging A (renamed)' }], materials: [{ id: 'MAT-PLASTIC', family: 'plastic-film' }] } };
  const result = await update(request);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.dryRun, true);
  assert.equal(result.body.status, 'dry_run');
  const packaging = result.body.differences.find((item) => item.entity === 'packaging' && item.id === 'PKG-A');
  assert.deepEqual(packaging.fields.map((item) => item.field).sort(), ['massG', 'massSourceUnit', 'name']);
  assert.deepEqual(packaging.fields.find((item) => item.field === 'massG'), { field: 'massG', before: 50, after: 55 });
  assert.deepEqual(result.body.differences.find((item) => item.entity === 'material').fields, [{ field: 'family', before: 'plastic', after: 'plastic-film' }]);
  // A changed material reaches every packaging made of it; the dry run lists them and what is still missing.
  assert.deepEqual(result.body.decisionsRequired, ['PKG-A', 'PKG-B']);
  assert.deepEqual(await state(), before, 'a dry run writes nothing');
  // The same request without dryRun, no key: the key is required for a real write.
  const real = await update({ payload: request.payload });
  assert.equal(real.status, 400);
  assert.equal(real.body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
});

test('a changed packaging needs the decision of a person; without it nothing is written and the missing ones are listed', async () => {
  const before = await state();
  const result = await update({ payload: { packaging: [{ id: 'PKG-A', mass: { value: 55, unit: 'g' } }] } }, { key: nextKey() });
  assert.equal(result.status, 422);
  assert.equal(result.body.error.code, 'MASTER_DATA_DECISION_REQUIRED');
  assert.deepEqual(result.body.error.missingDecisions, ['PKG-A']);
  assert.deepEqual(await state(), before);
  // An inconsistent decision is refused: Article 15(4) binds the finding to the re-assessment.
  const inconsistent = await update({ payload: { packaging: [{ id: 'PKG-A', mass: { value: 55, unit: 'g' } }] }, decisions: { 'PKG-A': { conformityMayBeAffected: true, reassessmentRequired: false } } }, { key: nextKey() });
  assert.equal(inconsistent.status, 422);
  assert.equal(inconsistent.body.error.code, 'MASTER_DATA_DECISION_INVALID');
  const absent = await update({ payload: { packaging: [{ id: 'PKG-A', mass: { value: 55, unit: 'g' } }] }, decisions: { 'PKG-A': { conformityMayBeAffected: false } } }, { key: nextKey() });
  assert.equal(absent.body.error.code, 'MASTER_DATA_DECISION_INVALID', 'the product does not answer "could conformity be affected" itself');
  assert.deepEqual(await state(), before);
});

test('a changed mass is applied, the other fields stay, the change log carries the decision, the audit carries before and after', async () => {
  const assessmentsBefore = (await q('SELECT id, status, packaging_id FROM assessments WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows;
  assert.ok(assessmentsBefore.length > 0);
  const result = await apply({ payload: { packaging: [{ id: 'PKG-A', mass: { value: 55, unit: 'g' } }] }, decisions: { 'PKG-A': { conformityMayBeAffected: true, reassessmentRequired: true, note: 'Wall thickness raised.' } } });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.counts.updated.packaging, 1);
  assert.equal(result.body.counts.unchanged.packaging, 0);
  assert.equal(result.body.changeLogEntries, 1);
  const stored = (await q('SELECT name, mass_g::float8 AS mass, mass_source_unit, recycled_content_pct::float8 AS pct, reusable, packaging_level FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, 'PKG-A'])).rows[0];
  assert.deepEqual(stored, { name: 'Packaging A', mass: 55, mass_source_unit: 'g', pct: 40, reusable: false, packaging_level: 'sales' });
  const log = (await q('SELECT change_kind, change_description, conformity_may_be_affected, reassessment_required, reassessment_assessment_id, recorded_by FROM packaging_change_log WHERE tenant_id = $1 AND packaging_id = $2', [tenantId, 'PKG-A'])).rows;
  assert.equal(log.length, 1);
  assert.equal(log[0].change_kind, 'characteristics');
  assert.equal(log[0].conformity_may_be_affected, true);
  assert.equal(log[0].reassessment_required, true);
  assert.equal(log[0].reassessment_assessment_id, null, 'the re-assessment is not linked until a new assessment is');
  assert.equal(log[0].recorded_by, identities.compliance_manager.id);
  assert.match(log[0].change_description, /massG 50 -> 55/u);
  assert.match(log[0].change_description, /Wall thickness raised\./u);
  const audit = (await q(`SELECT payload FROM audit_events WHERE tenant_id = $1 AND action = 'master_data.record_changed' AND entity_id = 'PKG-A'`, [tenantId])).rows;
  assert.equal(audit.length, 1);
  assert.deepEqual(audit[0].payload.changes, [{ field: 'massG', beforeSha256: sha('50'), afterSha256: sha('55') }], 'the audit chain holds the field and fingerprints, not the values (R2-10)');
  assert.equal(audit[0].payload.importId, result.body.id);
  // History is untouched: no assessment was rewritten or removed.
  assert.deepEqual((await q('SELECT id, status, packaging_id FROM assessments WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows, assessmentsBefore);
  const chain = await call('/v1/audit/verify', { token: identities.read_only_auditor.token });
  assert.equal(chain.status, 200);
  assert.equal(chain.body.valid, true, 'the audit chain stays verifiable after the import');
});

test('a changed material and component reach the packagings made of them; one blanket decision answers for all of them', async () => {
  const request = {
    payload: { materials: [{ id: 'MAT-PLASTIC', family: 'plastic-film' }], components: [{ id: 'CMP-PAPER', massG: 12 }] },
    decisions: { '*': { conformityMayBeAffected: false, reassessmentRequired: false, changeKind: 'characteristics' } },
  };
  const result = await apply(request);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.changeLogEntries, 3, 'PKG-A, PKG-B (through CMP-LID) and PKG-C (through CMP-PAPER)');
  const s = await state();
  assert.equal(s.materials.find((item) => item.id === 'MAT-PLASTIC').family, 'plastic-film');
  assert.equal(s.components.find((item) => item.id === 'CMP-PAPER').mass_g, 12);
  const audit = (await q(`SELECT payload FROM audit_events WHERE tenant_id = $1 AND action = 'master_data.record_changed' AND entity_id IN ('MAT-PLASTIC', 'CMP-PAPER') ORDER BY entity_id`, [tenantId])).rows;
  assert.deepEqual(audit.map((row) => row.payload.changes), [[{ field: 'massG', beforeSha256: sha('10'), afterSha256: sha('12') }], [{ field: 'family', beforeSha256: sha('"plastic"'), afterSha256: sha('"plastic-film"') }]]);
  // A name change of a supplier is not a change to any packaging: no decision, no change-log entry.
  const before = await state();
  const renamed = await apply({ payload: { suppliers: [{ id: 'SUP-3', name: 'Fictional supplier three (renamed)' }] } });
  assert.equal(renamed.status, 201, JSON.stringify(renamed.body));
  assert.equal((await state()).changeLog, before.changeLog);
});

test('a changed bill of materials becomes a new version and the old one is superseded; identical lines are skipped', async () => {
  const changed = { id: 'PKG-A', bom: { id: 'BOM-A-2', version: 2, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }, { componentId: 'CMP-PLASTIC', quantity: 3, unit: 'piece' }, { componentId: 'CMP-LID', quantity: 100, unit: 'g' }] } };
  const dry = await update({ dryRun: true, payload: { packaging: [changed] } });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  const bill = dry.body.differences.find((item) => item.entity === 'bill_of_materials');
  assert.equal(bill.action, 'new_version');
  assert.equal(bill.previousVersion, 1);
  assert.deepEqual(bill.lineChanges.map((item) => [item.componentId, item.change]).sort(), [['CMP-LID', 'added'], ['CMP-PLASTIC', 'changed']]);
  const oldLines = (await q(`SELECT component_id, quantity::float8 AS q FROM bom_lines WHERE tenant_id = $1 AND bom_id = 'BOM-A-1' ORDER BY component_id`, [tenantId])).rows;
  const result = await apply({ payload: { packaging: [changed] }, decisions: { 'PKG-A': { conformityMayBeAffected: true, reassessmentRequired: true, changeKind: 'design' } } });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.counts.bomVersionsCreated, 1);
  const s = await state();
  assert.deepEqual(s.boms.filter((bom) => bom.packaging_id === 'PKG-A').map((bom) => [bom.id, bom.version, bom.status]), [['BOM-A-1', 1, 'superseded'], ['BOM-A-2', 2, 'approved']]);
  assert.deepEqual((await q(`SELECT component_id, quantity::float8 AS q FROM bom_lines WHERE tenant_id = $1 AND bom_id = 'BOM-A-1' ORDER BY component_id`, [tenantId])).rows, oldLines, 'the old version keeps its lines');
  assert.equal((await q(`SELECT count(*)::int AS n FROM bom_lines WHERE tenant_id = $1 AND bom_id = 'BOM-A-2'`, [tenantId])).rows[0].n, 3);
  assert.equal((await q(`SELECT change_kind FROM packaging_change_log WHERE tenant_id = $1 AND packaging_id = 'PKG-A' ORDER BY seq DESC LIMIT 1`, [tenantId])).rows[0].change_kind, 'design');

  // The same lines again, under a new version number: nothing changed, nothing new.
  const same = await apply({ payload: { packaging: [{ id: 'PKG-A', bom: { ...changed.bom, id: 'BOM-A-3', version: 3 } }] } });
  assert.equal(same.status, 201, JSON.stringify(same.body));
  assert.equal(same.body.counts.unchanged.boms, 1);
  assert.equal(same.body.counts.bomVersionsCreated, 0);
  assert.equal((await state()).boms.filter((bom) => bom.packaging_id === 'PKG-A').length, 2);

  // Other lines under an existing version, or under a lower one, are refused: history is not rewritten.
  const edited = { id: 'PKG-A', bom: { id: 'BOM-A-2', version: 2, lines: [{ componentId: 'CMP-PAPER', quantity: 9, unit: 'piece' }] } };
  const sameVersion = await update({ payload: { packaging: [edited] }, decisions: { '*': { conformityMayBeAffected: false, reassessmentRequired: false } } }, { key: nextKey() });
  assert.equal(sameVersion.status, 422);
  assert.equal(sameVersion.body.error.rowErrors[0].code, 'MASTER_DATA_BOM_VERSION_EXISTS');
  const lower = await update({ payload: { packaging: [{ id: 'PKG-A', bom: { id: 'BOM-A-0', version: 0, lines: edited.bom.lines } }] } }, { key: nextKey() });
  assert.equal(lower.status, 422, 'version 0 is not a version');
  const older = await update({ payload: { packaging: [{ id: 'PKG-C', bom: { id: 'BOM-C-2', version: 2, lines: [{ componentId: 'CMP-LID', quantity: 1, unit: 'piece' }] } }, { id: 'PKG-A', bom: { id: 'BOM-A-OLD', version: 1, lines: edited.bom.lines } }] }, decisions: { '*': { conformityMayBeAffected: false, reassessmentRequired: false } } }, { key: nextKey() });
  assert.equal(older.status, 422);
  assert.ok(older.body.error.rowErrors.some((item) => item.code === 'MASTER_DATA_BOM_VERSION_EXISTS' || item.code === 'MASTER_DATA_BOM_VERSION_NOT_NEWER'));
  assert.equal((await state()).boms.find((bom) => bom.id === 'BOM-C-2'), undefined, 'the valid packaging of the same file was not written either');
});

test('a changed supplier: new requirements for the new supplier, the old supplier\'s files stay with it and nobody is shown the other\'s', async () => {
  const requirementOf = async (packagingId, supplierId) => (await q('SELECT id, status, evidence_type, rule_id FROM evidence_requirements WHERE tenant_id = $1 AND packaging_id = $2 AND supplier_id = $3 ORDER BY id', [tenantId, packagingId, supplierId])).rows;
  const oldRequirements = await requirementOf('PKG-C', 'SUP-1');
  assert.ok(oldRequirements.length > 0);
  assert.equal((await requirementOf('PKG-C', 'SUP-2')).length, 0);
  // A file the old supplier delivered for PKG-C.
  const fileId = randomUUID();
  await q(
    `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,uploaded_by)
     VALUES ($1,$2,$3,'SUP-1',$4,'old.pdf','old.pdf','application/pdf','application/pdf',100,$5,$6,'clean','accepted',$7)`,
    [tenantId, fileId, oldRequirements[0].id, oldRequirements[0].evidence_type, 'a'.repeat(64), `key-${fileId}`, identities.compliance_manager.id],
  );
  const filesBefore = (await q('SELECT id, supplier_id, requirement_id, review_status FROM evidence_files WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows;

  const result = await apply({ payload: { packaging: [{ id: 'PKG-C', supplierId: 'SUP-2' }] }, decisions: { 'PKG-C': { conformityMayBeAffected: false, reassessmentRequired: false } } });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.ok(result.body.evidenceRequirements.created > 0, 'the new supplier gets requirements of its own');
  assert.ok(result.body.evidenceRequirements.superseded > 0);

  // The old supplier's requirements for PKG-C are history; the component supplier of PKG-C (CMP-PAPER, SUP-1) still owes Article 16 information.
  const oldNow = await requirementOf('PKG-C', 'SUP-1');
  assert.ok(oldNow.some((row) => row.status === 'required' && row.rule_id.includes('ART16')), 'SUP-1 still supplies a component of PKG-C');
  assert.ok(oldNow.some((row) => row.status === 'superseded'), 'its packaging-level requirements are superseded, not deleted');
  assert.ok(oldNow.length >= oldRequirements.length);
  const newNow = await requirementOf('PKG-C', 'SUP-2');
  assert.ok(newNow.length > 0 && newNow.every((row) => row.status === 'required'));

  // Files: not moved, not rewritten.
  assert.deepEqual((await q('SELECT id, supplier_id, requirement_id, review_status FROM evidence_files WHERE tenant_id = $1 ORDER BY id', [tenantId])).rows, filesBefore);

  // What each supplier account is shown by the existing routes.
  const filesOfNew = await call('/v1/evidence', { token: supplierTokens['SUP-2'] });
  assert.equal(filesOfNew.status, 200);
  assert.ok(!filesOfNew.body.items.some((item) => item.id === fileId), 'the new supplier does not read the old supplier\'s files');
  const filesOfOld = await call('/v1/evidence', { token: supplierTokens['SUP-1'] });
  assert.ok(filesOfOld.body.items.some((item) => item.id === fileId), 'the old supplier keeps its own files');
  const requirementsOfNew = await call('/v1/evidence-requirements', { token: supplierTokens['SUP-2'] });
  assert.ok(requirementsOfNew.body.items.some((item) => item.packaging_id === 'PKG-C' && item.status === 'required'));
  const requirementsOfOld = await call('/v1/evidence-requirements', { token: supplierTokens['SUP-1'] });
  // A superseded requirement is history the old supplier is no longer shown (`supplier-change-access.integration.test.mjs`).
  assert.equal(requirementsOfOld.body.items.filter((item) => item.status === 'superseded').length, 0);

  // The scope clause of the existing routes with the one-line condition that the wiring adds: the old supplier no longer owns PKG-C
  // through packaging-level requirements, the new one does.
  const owns = async (supplierId) => (await q(
    `SELECT DISTINCT packaging_id FROM evidence_requirements WHERE tenant_id = $1 AND supplier_id = $2 AND status <> 'superseded' AND evidence_type <> 'SUPPLIER_ART16_INFORMATION'`, [tenantId, supplierId])).rows.map((row) => row.packaging_id);
  assert.ok(!(await owns('SUP-1')).includes('PKG-C'));
  assert.ok((await owns('SUP-2')).includes('PKG-C'));

  // Changing it back restores the old supplier's requirements instead of duplicating them.
  const back = await apply({ payload: { packaging: [{ id: 'PKG-C', supplierId: 'SUP-1' }] }, decisions: { 'PKG-C': { conformityMayBeAffected: false, reassessmentRequired: false } } });
  assert.equal(back.status, 201, JSON.stringify(back.body));
  assert.ok(back.body.evidenceRequirements.restored > 0);
  assert.equal((await requirementOf('PKG-C', 'SUP-1')).length, oldNow.length, 'no duplicate requirement');
  assert.ok((await requirementOf('PKG-C', 'SUP-1')).every((row) => row.status === 'required'));
});

test('a repeat with no change writes nothing; the same key replays; the same key with another file is a conflict', async () => {
  const request = { payload: { suppliers: [BASE.suppliers[0], BASE.suppliers[1], { id: 'SUP-3', name: 'Fictional supplier three (renamed)' }], materials: [{ id: 'MAT-PAPER', name: 'Board', family: 'paper', isPlastic: false }], packaging: [{ id: 'PKG-B', name: 'Packaging B', supplierId: 'SUP-2', mass: { value: 20, unit: 'g' }, recycledContentPct: 30 }] } };
  const before = await state();
  const key = nextKey();
  const first = await update(request, { key });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.deepEqual(first.body.counts.created, { suppliers: 0, materials: 0, components: 0, packaging: 0, boms: 0 });
  assert.deepEqual(first.body.counts.updated, { suppliers: 0, materials: 0, components: 0, packaging: 0 });
  assert.equal(first.body.counts.unchanged.packaging, 1);
  assert.equal(first.body.counts.unchanged.suppliers, 3);
  assert.equal(first.body.changeLogEntries, 0);
  const after = await state();
  assert.equal(after.changeLog, before.changeLog);
  assert.equal(after.requirements, before.requirements);
  assert.deepEqual(after.packaging, before.packaging);
  const replay = await update(request, { key });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.id, first.body.id);
  assert.equal((await state()).runs, after.runs, 'a replay records nothing');
  const conflict = await update({ payload: { suppliers: [{ id: 'SUP-1', name: 'Other name' }] } }, { key });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'IDEMPOTENCY_CONFLICT');
  // A clear of one field is explicit: `null`; a missing key leaves it.
  const cleared = await apply({ payload: { packaging: [{ id: 'PKG-B', recycledContentPct: null }] }, decisions: { '*': { conformityMayBeAffected: false, reassessmentRequired: false } } });
  assert.equal(cleared.status, 201, JSON.stringify(cleared.body));
  assert.equal((await q(`SELECT recycled_content_pct, recycled_content_basis FROM packaging WHERE tenant_id = $1 AND id = 'PKG-B'`, [tenantId])).rows[0].recycled_content_pct, null);
});

test('an error in the middle of a file rolls the whole file back, whether the validator or the database finds it', async () => {
  const before = await state();
  // Found by the validator: the third packaging names a supplier that does not exist.
  const invalid = await update({
    payload: { packaging: [{ id: 'PKG-A', name: 'Changed A' }, { id: 'PKG-B', name: 'Changed B' }, { id: 'PKG-C', supplierId: 'SUP-NOPE' }] },
    decisions: { '*': { conformityMayBeAffected: false, reassessmentRequired: false } },
  }, { key: nextKey() });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.error.code, 'MASTER_DATA_VALIDATION_FAILED');
  assert.deepEqual(invalid.body.error.rowErrors.map((item) => [item.path, item.field, item.code]), [['packaging[2].supplierId', 'supplierId', 'SUPPLIER_UNKNOWN']]);
  assert.deepEqual(await state(), before);

  // Found by the database after earlier rows were written: two packagings that contain each other. The first edge is accepted by
  // PostgreSQL, the second closes the cycle and is refused; the changes made before it in the same request must not survive.
  const cycle = await update({
    payload: { suppliers: [{ id: 'SUP-9', name: 'Written first' }], packaging: [{ id: 'PKG-C', name: 'Changed C' }, { id: 'PKG-A', composition: [{ packagingId: 'PKG-B', quantity: 1 }] }, { id: 'PKG-B', composition: [{ packagingId: 'PKG-A', quantity: 1 }] }] },
    decisions: { '*': { conformityMayBeAffected: false, reassessmentRequired: false } },
  }, { key: nextKey() });
  assert.equal(cycle.status, 422, JSON.stringify(cycle.body));
  assert.equal(cycle.body.error.code, 'COMPOSITION_CYCLE');
  assert.deepEqual(await state(), before, 'supplier, packaging name, composition, change log and audit are all as before');
  assert.equal((await q('SELECT count(*)::int AS n FROM packaging_composition WHERE tenant_id = $1', [tenantId])).rows[0].n, 0);
  assert.equal((await q(`SELECT count(*)::int AS n FROM suppliers WHERE tenant_id = $1 AND id = 'SUP-9'`, [tenantId])).rows[0].n, 0);
});

test('two tenants: the same identifiers are two records; one tenant never reads or changes the other\'s', async () => {
  const before = await state();
  const created = await call('/v1/master-data/imports', {
    method: 'POST', token: other.token, headers: { 'content-type': 'application/json', 'idempotency-key': 'md-other-1' },
    body: { payload: { suppliers: [{ id: 'SUP-1', name: 'Other tenant supplier' }], materials: [{ id: 'MAT-PAPER', name: 'Other board', family: 'paper' }], components: [{ id: 'CMP-PAPER', name: 'Other box', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 99 }],
      packaging: [{ id: 'PKG-A', name: 'Other tenant A', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', mass: { value: 1, unit: 'kg' }, bom: { id: 'BOM-A-1', version: 1, lines: [{ componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' }] } }] } },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.counts.created.packaging, 1, 'PKG-A of the other tenant is a new record there');
  // The first tenant's data is exactly as before.
  assert.deepEqual(await state(), before);
  // The other tenant changes its own PKG-A; the first tenant's PKG-A is not in its reach.
  const changed = await call('/v1/master-data/imports', {
    method: 'POST', token: other.token, headers: { 'content-type': 'application/json', 'idempotency-key': 'md-other-2' },
    body: { payload: { packaging: [{ id: 'PKG-A', mass: { value: 2, unit: 'kg' } }] }, decisions: { 'PKG-A': { conformityMayBeAffected: false, reassessmentRequired: false } } },
  });
  assert.equal(changed.status, 201, JSON.stringify(changed.body));
  assert.deepEqual(await state(), before);
  assert.equal((await q(`SELECT mass_g::float8 AS m FROM packaging WHERE tenant_id = $1 AND id = 'PKG-A'`, [other.tenantId])).rows[0].m, 2000);
  assert.equal((await q(`SELECT count(*)::int AS n FROM packaging_change_log WHERE tenant_id = $1`, [other.tenantId])).rows[0].n, 1);
  // The other tenant cannot touch an identifier it does not hold: a bill-only row for a packaging of the first tenant only is a
  // new packaging there and fails validation (no name, no supplier), it does not reach across.
  const reach = await call('/v1/master-data/imports', {
    method: 'POST', token: other.token, headers: { 'content-type': 'application/json', 'idempotency-key': 'md-other-3' },
    body: { payload: { packaging: [{ id: 'PKG-B', name: 'Hijack' }] } },
  });
  assert.equal(reach.status, 422);
  assert.deepEqual(await state(), before);
  // The same key in two tenants is two keys.
  const sameKey = await call('/v1/master-data/imports', { method: 'POST', token: other.token, headers: { 'content-type': 'application/json', 'idempotency-key': 'md-1' }, body: { dryRun: true, payload: { suppliers: [{ id: 'SUP-1', name: 'x' }] } } });
  assert.equal(sameKey.status, 200);
});

test('permissions: only a role that may record a packaging may change one; the supplier and the auditor may not', async () => {
  const body = { dryRun: true, payload: { suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }] } };
  for (const token of [identities.read_only_auditor.token, supplierTokens['SUP-1']]) {
    const refused = await update(body, { token });
    assert.equal(refused.status, 404, 'a role without the permission is told the resource does not exist, as everywhere in this API');
  }
  assert.equal((await update(body, { token: identities.packaging_editor.token })).status, 200);
  assert.equal((await call('/v1/master-data/files', { token: supplierTokens['SUP-1'] })).status, 404);
});

const CSV_SUPPLIERS = 'id,name\nSUP-CSV,"Supplier, with ""quotes"" and a comma"\n';
const CSV_MATERIALS = 'id,name,family,recycledContentPct,polymerCode,isPlastic\nMAT-CSV,Film,plastic,20,PE,true\n';
const CSV_COMPONENTS = 'id,name,materialId,supplierId,massG,recycledContentPct\nCMP-CSV,"Wrap\nin two lines",MAT-CSV,SUP-CSV,4.5,\n';
const CSV_PACKAGING = 'id,name,packagingType,country,supplierId,recycledContentPct,recycledContentBasis,massValue,massUnit,volumeValue,volumeUnit,contentVolumeCm3,lengthMm,widthMm,heightMm,packagingLevel,reusable,foodContact,contactSensitivity,composition\n'
  + 'PKG-CSV,"Bottle, 0.5 l",sales,DE,SUP-CSV,35,,0.05,kg,500,ml,480,60,60,200,sales,false,true,contact-sensitive,\n';
const CSV_LINES = 'packagingId,bomId,bomVersion,componentId,quantity,unit\nPKG-CSV,BOM-CSV-1,1,CMP-CSV,1,piece\nPKG-CSV,BOM-CSV-1,1,CMP-PAPER,25,g\n';

test('CSV files carry the whole range of data the rules depend on, with commas, quotes and line breaks inside cells', async () => {
  const result = await apply({ files: { suppliers: CSV_SUPPLIERS, materials: CSV_MATERIALS, components: CSV_COMPONENTS, packaging: CSV_PACKAGING, 'bom-lines': CSV_LINES } });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.deepEqual(result.body.counts.created, { suppliers: 1, materials: 1, components: 1, packaging: 1, boms: 1 });
  const supplier = (await q(`SELECT name FROM suppliers WHERE tenant_id = $1 AND id = 'SUP-CSV'`, [tenantId])).rows[0];
  assert.equal(supplier.name, 'Supplier, with "quotes" and a comma');
  assert.equal((await q(`SELECT name FROM components WHERE tenant_id = $1 AND id = 'CMP-CSV'`, [tenantId])).rows[0].name, 'Wrap\nin two lines');
  const pkg = (await q(`SELECT name, mass_g::float8 AS mass, volume_cm3::float8 AS volume, content_volume_cm3::float8 AS content, length_mm::float8 AS len, packaging_level, reusable, food_contact, contact_sensitivity, recycled_content_basis FROM packaging WHERE tenant_id = $1 AND id = 'PKG-CSV'`, [tenantId])).rows[0];
  assert.deepEqual(pkg, { name: 'Bottle, 0.5 l', mass: 50, volume: 500, content: 480, len: 60, packaging_level: 'sales', reusable: false, food_contact: true, contact_sensitivity: 'contact-sensitive', recycled_content_basis: 'declared' });
  const lines = (await q(`SELECT component_id, quantity_base::float8 AS base, quantity_kind FROM bom_lines WHERE tenant_id = $1 AND bom_id = 'BOM-CSV-1' ORDER BY component_id`, [tenantId])).rows;
  assert.deepEqual(lines, [{ component_id: 'CMP-CSV', base: 1, quantity_kind: 'count' }, { component_id: 'CMP-PAPER', base: 25, quantity_kind: 'mass' }]);

  // Again with the same files: nothing changes. Then one cell changed: one field differs, the empty cells leave the rest alone.
  const again = await apply({ files: { suppliers: CSV_SUPPLIERS, materials: CSV_MATERIALS, components: CSV_COMPONENTS, packaging: CSV_PACKAGING, 'bom-lines': CSV_LINES } });
  assert.equal(again.body.counts.unchanged.packaging, 1);
  assert.equal(again.body.counts.unchanged.boms, 1);
  assert.equal(again.body.counts.updated.packaging, 0);
  const changed = await apply({ files: { packaging: 'id,reusable\nPKG-CSV,true\n' }, decisions: { 'PKG-CSV': { conformityMayBeAffected: false, reassessmentRequired: false } } });
  assert.equal(changed.status, 201, JSON.stringify(changed.body));
  assert.deepEqual(changed.body.differences[0].fields, [{ field: 'reusable', before: false, after: true }]);
});

test('a CSV error names the file, the row and the column; one bad row refuses the whole request', async () => {
  const before = await state();
  const request = {
    files: {
      packaging: 'id,name,recycledContentPct,massValue,massUnit\nPKG-A,Fine,40,55,g\nPKG-B,Bad,4o,20,g\nPKG-C,Half,10,30,\n',
      'bom-lines': 'packagingId,bomId,bomVersion,componentId,quantity,unit\nPKG-A,BOM-X,2,CMP-NOPE,1,piece\nPKG-A,BOM-X,2,CMP-PAPER,1.5e1,piece\n',
    },
  };
  const result = await update(request, { key: nextKey() });
  assert.equal(result.status, 422, JSON.stringify(result.body));
  assert.equal(result.body.error.code, 'MASTER_DATA_VALIDATION_FAILED');
  const where = result.body.error.rowErrors.map((item) => [item.file, item.row, item.column, item.code]);
  assert.deepEqual(where, [['packaging', 3, 'recycledContentPct', 'MASTER_DATA_CSV_NUMBER_INVALID'], ['packaging', 4, 'massUnit', 'MASTER_DATA_CSV_PAIR_INCOMPLETE'], ['bom-lines', 3, 'quantity', 'MASTER_DATA_CSV_NUMBER_INVALID']]);
  assert.deepEqual(await state(), before);
  // A second stage: the syntactically clean file with an unknown component is located in its file and row as well.
  const unknown = await update({ files: { 'bom-lines': 'packagingId,bomId,bomVersion,componentId,quantity,unit\nPKG-A,BOM-X,9,CMP-NOPE,1,piece\n' } }, { key: nextKey(), lang: 'pl' });
  assert.equal(unknown.status, 422);
  assert.deepEqual(unknown.body.error.rowErrors.map((item) => [item.file, item.row, item.column, item.code]), [['bom-lines', 2, 'componentId', 'BOM_COMPONENT_UNKNOWN']]);
  assert.match(unknown.body.error.message, /nic nie zapisano/u);
  // A header problem and a width problem.
  const header = await update({ files: { suppliers: 'id,nope\nS,x\n' } }, { key: nextKey() });
  assert.equal(header.status, 422);
  assert.equal(header.body.error.rowErrors[0].file, 'suppliers');
  assert.equal(header.body.error.rowErrors[0].code, 'BULK_HEADER_INVALID');
  const width = await update({ files: { suppliers: 'id,name\nS1,a,extra\n' } }, { key: nextKey() });
  assert.equal(width.body.error.rowErrors[0].code, 'BULK_ROW_WIDTH_INVALID');
  assert.equal(width.body.error.rowErrors[0].row, 2);
  assert.deepEqual(await state(), before);
});

test('templates are downloadable and an unedited template imports nothing', async () => {
  const index = await call('/v1/master-data/files');
  assert.equal(index.status, 200);
  assert.deepEqual(index.body.items.map((item) => item.file), ['suppliers', 'materials', 'components', 'packaging', 'bom-lines']);
  for (const item of index.body.items) {
    const template = await call(`/v1/master-data/files/${item.file}/template.csv`);
    assert.equal(template.status, 200);
    assert.equal(template.body.trim(), item.columns.map((column) => column.name).join(','));
    const empty = await update({ files: { [item.file]: template.body } }, { key: nextKey() });
    assert.equal(empty.status, 422);
    assert.equal(empty.body.error.code, 'MASTER_DATA_PAYLOAD_EMPTY', 'no record, no write');
  }
  assert.equal((await call('/v1/master-data/files/nope/template.csv')).status, 404);
});

test('the create mode keeps its behaviour (409 on an existing record); the explicit update mode of the old route changes it', async () => {
  const create = await call('/v1/imports', { method: 'POST', token: identities.packaging_editor.token, body: BASE, headers: { 'content-type': 'application/json', 'idempotency-key': 'md-create-again' } });
  assert.equal(create.status, 409, JSON.stringify(create.body));
  assert.equal(create.body.error.code, 'IMPORT_RECORD_EXISTS');
  // The same function with `mode: 'update'` (what `?mode=update` on POST /v1/imports calls, see the report).
  const identity = await createVerifiedContext(pool, identities.compliance_manager.token);
  const raw = Buffer.from(JSON.stringify({ schemaVersion: '1.2', packaging: [{ id: 'PKG-B', name: 'Packaging B (via the import service)' }] }));
  const changed = await executeImport(pool, identity, { raw, contentType: 'application/json', idempotencyKey: nextKey(), mode: 'update', decisions: { 'PKG-B': { conformityMayBeAffected: false, reassessmentRequired: false } } });
  assert.equal(changed.status, 'applied');
  assert.equal((await q(`SELECT name FROM packaging WHERE tenant_id = $1 AND id = 'PKG-B'`, [tenantId])).rows[0].name, 'Packaging B (via the import service)');
  await assert.rejects(() => executeImport(pool, identity, { raw, contentType: 'application/json', idempotencyKey: nextKey(), mode: 'create', dryRun: true }), { code: 'IMPORT_MODE_INVALID' });
  await assert.rejects(() => executeImport(pool, identity, { raw, contentType: 'application/json', idempotencyKey: nextKey(), mode: 'upsert' }), { code: 'IMPORT_MODE_INVALID' });
  // The older CSV format now reads quoted cells; a file with no quotes reads as before.
  const legacy = 'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds\nPKG-LEG,"Box, large",sales,DE,SUP-1,10,BOM-LEG,1,CMP-PAPER\n';
  const imported = await call('/v1/imports', { method: 'POST', token: identities.packaging_editor.token, body: undefined, raw: legacy, headers: { 'content-type': 'text/csv', 'idempotency-key': nextKey() } });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal((await q(`SELECT name, country FROM packaging WHERE tenant_id = $1 AND id = 'PKG-LEG'`, [tenantId])).rows[0].name, 'Box, large');
  const legacyUpdate = 'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds\nPKG-LEG,"Box, large (new)",sales,DE,SUP-1,,BOM-LEG,1,CMP-PAPER\n';
  const viaCsv = await executeImport(pool, identity, { raw: Buffer.from(legacyUpdate), contentType: 'text/csv', idempotencyKey: nextKey(), mode: 'update', decisions: { '*': { conformityMayBeAffected: false, reassessmentRequired: false } } });
  assert.equal(viaCsv.counts.updated.packaging, 1);
  const stored = (await q(`SELECT name, recycled_content_pct::float8 AS pct FROM packaging WHERE tenant_id = $1 AND id = 'PKG-LEG'`, [tenantId])).rows[0];
  assert.deepEqual(stored, { name: 'Box, large (new)', pct: 10 }, 'an empty CSV cell leaves the stored value as it is');
});

test('the database keeps history: a bill of materials never goes back to approved, its lines and keys cannot be changed, a run record is append-only', async () => {
  const identity = await createVerifiedContext(pool, identities.compliance_manager.token);
  const attempt = (sql, params = []) => withTenantTransaction(pool, identity, (client) => client.query(sql, params));
  await assert.rejects(() => attempt(`UPDATE boms SET status = 'approved' WHERE id = 'BOM-A-1'`), { code: '23514' });
  await assert.rejects(() => attempt(`UPDATE boms SET version = 9 WHERE id = 'BOM-A-2'`), { code: '42501' });
  await assert.rejects(() => attempt(`UPDATE bom_lines SET quantity = 7`), { code: '42501' });
  await assert.rejects(() => attempt(`UPDATE master_data_import_runs SET mode = 'update'`), { code: '42501' });
  await assert.rejects(() => attempt(`DELETE FROM master_data_import_runs`), { code: '42501' });
  await assert.rejects(() => attempt(`UPDATE components SET id = 'X' WHERE id = 'CMP-LID'`), { code: '42501' });
});

test('R2-04: the Article 15(4) decision carried by an import needs the permission of the change log form (gap:manage)', async () => {
  const editor = identities.packaging_editor.token;
  const logRows = async () => Number((await q('SELECT count(*) AS n FROM packaging_change_log WHERE tenant_id = $1', [tenantId])).rows[0].n);
  const before = await logRows();
  const change = { packaging: [{ id: 'PKG-C', name: 'Packaging C (R2-04)' }] };
  const decision = { 'PKG-C': { conformityMayBeAffected: true, reassessmentRequired: true, note: 'r2-04' } };
  // The form itself is closed to the editor (positive control for the premise).
  const form = await call('/v1/packaging/PKG-C/change-log', { method: 'POST', token: editor, body: { changeKind: 'characteristics', changeDescription: 'x', conformityMayBeAffected: true, reassessmentRequired: true }, headers: { 'content-type': 'application/json' } });
  assert.ok([403, 404].includes(form.status), `the form refuses the editor (${form.status})`);
  const refused = await update({ payload: change, decisions: decision }, { token: editor, key: nextKey() });
  assert.equal(refused.status, 404, JSON.stringify(refused.body).slice(0, 300));
  assert.equal(await logRows(), before, 'no change log row was written');
  assert.equal((await q(`SELECT name FROM packaging WHERE tenant_id = $1 AND id = 'PKG-C'`, [tenantId])).rows[0].name, 'Packaging C', 'and nothing was changed');
  // Without a decision the editor still edits master data; the decision is then asked for and nobody wrote it.
  const withoutDecision = await update({ payload: change }, { token: editor, key: nextKey() });
  assert.equal(withoutDecision.status, 422, JSON.stringify(withoutDecision.body).slice(0, 300));
  assert.equal(await logRows(), before);
  // Negative control: the compliance manager makes the same decision.
  const allowed = await update({ payload: change, decisions: decision }, { key: nextKey() });
  assert.equal(allowed.status, 201, JSON.stringify(allowed.body).slice(0, 300));
  assert.equal(await logRows(), before + 1);
});

test('R2-08: the row limit also counts bill of materials lines, and the refusal comes before the costly work', async () => {
  const line = { componentId: 'CMP-PAPER', quantity: 1, unit: 'piece' };
  const spread = (count) => Array.from({ length: count }, (_, index) => ({ ...line, componentId: `CMP-NONE-${index}` }));
  // 50 000 lines in one bill: before the fix this took about 50 s.
  const started = Date.now();
  const tooMany = await apply({ payload: { packaging: [{ id: 'PKG-A', bom: { id: 'BOM-A-9', version: 9, lines: spread(50_000) } }] } });
  assert.equal(tooMany.status, 413, JSON.stringify(tooMany.body).slice(0, 300));
  assert.equal(tooMany.body.error.code, 'MASTER_DATA_TOO_MANY_ROWS');
  assert.ok(Date.now() - started < 8000, `refused quickly (${Date.now() - started} ms)`);
  // The total over several packaging counts too.
  const several = await apply({ payload: { packaging: Array.from({ length: 6 }, (_, index) => ({ id: `PKG-${index}`, bom: { id: `BOM-X-${index}`, version: 9, lines: spread(1000) } })) } });
  assert.equal(several.status, 413, JSON.stringify(several.body).slice(0, 300));
  // Negative control: a normal bill is not refused for its size (it is refused for its unknown component, which is a validation answer).
  const normal = await apply({ payload: { packaging: [{ id: 'PKG-A', bom: { id: 'BOM-A-9', version: 9, lines: spread(3) } }] } });
  assert.equal(normal.status, 422, JSON.stringify(normal.body).slice(0, 300));
});

test('R2b-03: POST /v1/imports counts bill of materials lines and nested lists before the costly work, with the same limit', async () => {
  const lines = (count) => Array.from({ length: count }, (_, index) => ({ componentId: `CMP-NONE-${index}`, quantity: 1, unit: 'piece' }));
  const send = (packaging, key) => call('/v1/imports', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: { schemaVersion: '1.1', packaging } });
  const started = Date.now();
  const one = await send([{ id: 'PKG-BIG', name: 'x', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', bom: { id: 'B', version: 1, lines: lines(24_000) } }], 'r2b03-one');
  assert.equal(one.status, 413, JSON.stringify(one.body).slice(0, 300));
  assert.equal(one.body.error?.code ?? one.body.code, 'MASTER_DATA_TOO_MANY_ROWS');
  assert.ok(Date.now() - started < 8000, `refused quickly (${Date.now() - started} ms)`);
  const several = await send(Array.from({ length: 6 }, (_, index) => ({ id: `PKG-S${index}`, name: 'x', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', bom: { id: `B${index}`, version: 1, lines: lines(1000) } })), 'r2b03-several');
  assert.equal(several.status, 413, 'the total over several packaging counts');
  // Negative control: a small import is judged by its content (unknown component -> a rejected import, 422), not by its size.
  const small = await send([{ id: 'PKG-SMALL', name: 'x', packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', bom: { id: 'B', version: 1, lines: lines(3) } }], 'r2b03-small');
  assert.equal(small.status, 422, JSON.stringify(small.body).slice(0, 300));
});

test('R2-10: the audit chain receives field names and fingerprints, no free text; the values stay in the change log', async () => {
  const secret = 'Max Mustermann, Hauptstrasse 1, 10115 Berlin (free text, R2-10)';
  const result = await apply({
    payload: { packaging: [{ id: 'PKG-B', name: secret }] },
    decisions: { 'PKG-B': { conformityMayBeAffected: false, reassessmentRequired: false, note: 'note with a personal name: Erika Musterfrau' } },
  });
  assert.equal(result.status, 201, JSON.stringify(result.body).slice(0, 300));
  const events = (await q(`SELECT action, payload::text AS text FROM audit_events WHERE tenant_id = $1 AND payload->>'importId' = $2`, [tenantId, result.body.id])).rows;
  assert.ok(events.length >= 2, 'the import left audit events');
  for (const event of events) {
    assert.ok(!event.text.includes('Mustermann') && !event.text.includes('Musterfrau') && !event.text.includes('Hauptstrasse'), `${event.action} holds free text`);
  }
  const changed = events.find((event) => event.action === 'master_data.record_changed');
  assert.ok(changed.text.includes('"field": "name"') || changed.text.includes('"field":"name"'));
  assert.ok(changed.text.includes(sha(JSON.stringify(secret))), 'the fingerprint of the new value is there');
  // Negative control: the change log (not the chain) still holds the values, so nothing is lost.
  const stored = (await q('SELECT name FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, 'PKG-B'])).rows[0].name;
  assert.equal(stored, secret);
});
