// G1 and G2 of the R1b review: a document delivered straight to a packaging that has no evidence requirement, or to an operator that
// is not linked to a supplier, by the same way as every file (type and size, scan, quarantine, review, versions, expiry, audit), and
// cited by the registers. Through the HTTP API against a real database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/direct-documents.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { VerdictStubScanner, processNextScanJob } from '@openppwr/worker';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../src/app.mjs';
import { ROUTE_MODULES } from '../src/route-modules.mjs';
import * as producerFacts from '../src/producer-facts-service.mjs';
import * as derogationFacts from '../src/derogation-facts-service.mjs';
import * as eprRegisters from '../src/epr-registers.mjs';
import * as minimisation from '../src/minimisation-service.mjs';
import * as reuseSystems from '../src/reuse-systems-service.mjs';
import * as reuseTargets from '../src/reuse-targets-service.mjs';
import * as restrictedFormats from '../src/restricted-formats-service.mjs';
import * as siteDuties from '../src/site-duties-service.mjs';
import * as substancesOfConcern from '../src/substances-of-concern-service.mjs';
import * as obligationRecords from '../src/obligation-records-service.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database; let pool; let workerPool; let server; let baseUrl; let identities; let tenantId; let actorId;
const operators = {};
const supplierToken = `sup1-${randomUUID()}`;
const storageRoot = resolve('.runtime-test', `direct-documents-${randomUUID()}`);
const admin = (sql, values = []) => database.admin.query(sql, values);

async function call(path, { method = 'GET', as = 'compliance_manager', token, body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers: { authorization: `Bearer ${token ?? identities[as].token}`, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = { raw: text.slice(0, 600) }; }
  return { status: response.status, body: parsed };
}
const codeOf = (response) => response.body.code ?? response.body.error?.code;
const post = (path, body, as = 'compliance_manager') => call(path, { method: 'POST', as, body });

const line = (componentId) => ({ componentId, quantity: 1, unit: 'piece' });
const packagingRow = (id) => ({ id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, reusable: false, bom: { id: `BOM-${id}`, version: 1, lines: [line('CMP-A')] } });
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
  packaging: [packagingRow('PKG-A'), packagingRow('PKG-B')],
};

// A document through the API, as a person does it.
async function upload(path, { as = 'evidence_contributor', token, kind = 'TEST_DOCUMENT', description = 'A fictional document', name = 'document.pdf', content, expiresAt } = {}) {
  const form = new FormData();
  form.set('documentKind', kind);
  if (description !== null) form.set('description', description);
  if (expiresAt) form.set('expiresAt', expiresAt);
  form.set('file', new Blob([Buffer.from(content ?? `%PDF-1.4\nSynthetic ${randomUUID()}\n`)], { type: 'application/pdf' }), name);
  const response = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token ?? identities[as].token}` }, body: form });
  const text = await response.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = { raw: text.slice(0, 300) }; }
  return { status: response.status, body: parsed };
}
async function scan() {
  const worker = await createVerifiedContext(pool, identities.worker.token);
  return processNextScanJob({ pool: workerPool, identity: worker, storageRoot, scanner: new VerdictStubScanner({ runtime: 'test' }) });
}
// Upload, scan and accept: the whole way a document takes.
async function deliver(path, options = {}) {
  const uploaded = await upload(path, options);
  assert.equal(uploaded.status, 202, JSON.stringify(uploaded.body));
  assert.equal((await scan()).scanStatus, 'clean');
  assert.equal((await post(`/v2/evidence/${uploaded.body.id}/review`, { decision: 'accepted' }, 'evidence_reviewer')).status, 200);
  return uploaded.body;
}

before(async () => {
  database = await startTestDatabase('api-direct-documents');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  workerPool = createPool(database.workerUrl);
  const big = [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }];
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: big, read: big, evidenceUpload: big, evidenceReview: big } });
  const secret = `direct-${randomUUID()}-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory, routeModules: ROUTE_MODULES });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, { method: 'POST', headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'direct-documents' }, body: JSON.stringify(catalogueV2(catalogue)) });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  tenantId = (await admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  actorId = identities.compliance_manager.id;
  await admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'supplier one','supplier_user','SUP-1',$3)`, [tenantId, randomUUID(), tokenHash(supplierToken)]);
  const seedOperator = async (name, role, supplierId) => {
    const id = randomUUID();
    await admin(`INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, supplier_id, created_by)
       VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin','DE',$4,$5)`, [tenantId, id, name, supplierId, actorId]);
    await admin('INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,$3,$4)', [tenantId, id, role, actorId]);
    return id;
  };
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'PKG-NOREQ','Packaging without a requirement','sales','DE','SUP-1')`, [tenantId]);
  operators.unbridged = await seedOperator('Fictional Operator without a supplier', 'distributor', null);
  operators.other = await seedOperator('Another fictional operator without a supplier', 'importer', null);
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end(); await workerPool?.end(); await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

let conditionDay = 0;
const conditionBody = (evidenceId) => ({ conditionKind: 'art_11_1_d_emptied_without_damage', conditionMet: true, statedOn: `2026-05-${String(1 + (conditionDay++ % 28)).padStart(2, '0')}`, evidenceId });

test('a packaging with no evidence requirement: upload, scan, review, then a register entry cites the document', async () => {
  assert.equal((await admin('SELECT count(*)::int AS n FROM evidence_requirements WHERE packaging_id = $1', ['PKG-NOREQ'])).rows[0].n, 0, 'premise: PKG-NOREQ has no requirement');
  const uploaded = await upload('/v2/packaging/PKG-NOREQ/documents', { kind: 'REUSE_CONDITION_PROOF' });
  assert.equal(uploaded.status, 202, JSON.stringify(uploaded.body));
  assert.equal(uploaded.body.scanStatus, 'pending');
  // Not usable before the scan and the review, with the codes of every other file.
  assert.equal(codeOf(await post('/v2/packaging/PKG-NOREQ/reuse-conditions', conditionBody(uploaded.body.id), 'packaging_editor')), 'EVIDENCE_NOT_CLEAN');
  assert.equal((await scan()).scanStatus, 'clean');
  assert.equal(codeOf(await post('/v2/packaging/PKG-NOREQ/reuse-conditions', conditionBody(uploaded.body.id), 'packaging_editor')), 'EVIDENCE_NOT_ACCEPTED');
  assert.equal((await post(`/v2/evidence/${uploaded.body.id}/review`, { decision: 'accepted' }, 'evidence_reviewer')).status, 200);
  const cited = await post('/v2/packaging/PKG-NOREQ/reuse-conditions', conditionBody(uploaded.body.id), 'packaging_editor');
  assert.equal(cited.status, 201, JSON.stringify(cited.body));
  // The row: no requirement, no supplier, the kind, the subject.
  const row = (await admin('SELECT requirement_id, supplier_id, packaging_id, operator_id, document_kind, evidence_type, document_description, version FROM evidence_files WHERE id = $1', [uploaded.body.id])).rows[0];
  assert.deepEqual(row, { requirement_id: null, supplier_id: null, packaging_id: 'PKG-NOREQ', operator_id: null, document_kind: 'REUSE_CONDITION_PROOF', evidence_type: 'REUSE_CONDITION_PROOF', document_description: 'A fictional document', version: 1 });
  // Audit and download.
  assert.equal((await admin(`SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action IN ('evidence.quarantined','evidence.accepted')`, [tenantId, uploaded.body.id])).rows[0].n, 2);
  const download = await fetch(`${baseUrl}/v2/evidence/${uploaded.body.id}/download`, { headers: { authorization: `Bearer ${identities.read_only_auditor.token}` } });
  assert.equal(download.status, 200);
  // Of its own packaging only: the document of PKG-NOREQ is refused for PKG-B (negative control).
  assert.equal(codeOf(await post('/v2/packaging/PKG-B/reuse-conditions', conditionBody(uploaded.body.id), 'packaging_editor')), 'EVIDENCE_OTHER_PACKAGING');
});

test('an operator linked to no supplier: the document is its own and its register entry cites it; another operator may not', async () => {
  const path = (id) => `/v2/economic-operators/${id}/micro-enterprise-statements`;
  const body = (evidenceId) => ({ isMicroEnterprise: true, validFrom: '2025-02-11', evidenceId });
  const before = await upload(`/v2/economic-operators/${operators.unbridged}/documents`, { kind: 'MICRO_ENTERPRISE_PROOF' });
  assert.equal(before.status, 202, JSON.stringify(before.body));
  assert.equal(codeOf(await post(path(operators.unbridged), body(before.body.id))), 'EVIDENCE_NOT_CLEAN');
  assert.equal((await scan()).scanStatus, 'clean');
  assert.equal((await post(`/v2/evidence/${before.body.id}/review`, { decision: 'accepted' }, 'evidence_reviewer')).status, 200);
  const cited = await post(path(operators.unbridged), body(before.body.id));
  assert.equal(cited.status, 201, JSON.stringify(cited.body));
  assert.equal(codeOf(await post(path(operators.other), { ...body(before.body.id), validFrom: '2025-03-11' })), 'EVIDENCE_OTHER_OPERATOR');
});

test('a re-use system run by an operator with no supplier cites that operator\'s document', async () => {
  const delivered = await deliver(`/v2/economic-operators/${operators.unbridged}/documents`, { kind: 'REUSE_SYSTEM_PROOF' });
  const system = await post('/v2/reuse-systems', { systemName: `System ${randomUUID()}`, loopType: 'open_loop', systemOperatorId: operators.unbridged, evidenceId: delivered.id }, 'packaging_editor');
  assert.equal(system.status, 201, JSON.stringify(system.body));
});

test('a new version of a document replaces the earlier one: citing the earlier one is refused, citing the new one passes', async () => {
  const first = await deliver('/v2/packaging/PKG-B/documents', { kind: 'VERSIONED_PROOF' });
  assert.equal(first.version, 1);
  const second = await deliver('/v2/packaging/PKG-B/documents', { kind: 'VERSIONED_PROOF' });
  assert.equal(second.version, 2);
  assert.equal(codeOf(await post('/v2/packaging/PKG-B/reuse-conditions', conditionBody(first.id), 'packaging_editor')), 'EVIDENCE_REPLACED');
  assert.equal((await post('/v2/packaging/PKG-B/reuse-conditions', conditionBody(second.id), 'packaging_editor')).status, 201);
  // A document of another kind is not a version of it.
  const other = await deliver('/v2/packaging/PKG-B/documents', { kind: 'ANOTHER_KIND' });
  assert.equal(other.version, 1);
});

test('expiry: a document that has expired is refused for citing', async () => {
  const expired = await deliver('/v2/packaging/PKG-B/documents', { kind: 'SHORT_LIVED', expiresAt: new Date(Date.now() + 1500).toISOString() });
  await new Promise((done) => setTimeout(done, 1800));
  assert.equal(codeOf(await post('/v2/packaging/PKG-B/reuse-conditions', conditionBody(expired.id), 'packaging_editor')) ?? 'x', 'EVIDENCE_EXPIRED');
});

test('who may deliver: a supplier account does not, an unknown subject and a bad kind are refused, a file of the wrong type is refused', async () => {
  assert.equal((await upload('/v2/packaging/PKG-A/documents', { token: supplierToken })).status, 404, 'a supplier account has no such route');
  assert.equal((await upload(`/v2/economic-operators/${operators.unbridged}/documents`, { token: supplierToken })).status, 404);
  assert.equal((await upload('/v2/packaging/PKG-NONE/documents')).status, 404);
  assert.equal((await upload(`/v2/economic-operators/${randomUUID()}/documents`)).status, 404);
  assert.equal(codeOf(await upload('/v2/packaging/PKG-A/documents', { kind: 'lower case' })), 'DOCUMENT_KIND_INVALID');
  assert.equal(codeOf(await upload('/v2/packaging/PKG-A/documents', { kind: 'AB' })), 'DOCUMENT_KIND_INVALID');
  assert.equal(codeOf(await upload('/v2/packaging/PKG-A/documents', { content: 'MZ not a pdf', name: 'document.pdf' })), 'EVIDENCE_MIME_MISMATCH');
  assert.equal((await upload('/v2/packaging/PKG-A/documents', { as: 'read_only_auditor' })).status, 404, 'a role without evidence:upload');
});

test('a supplier account does not see a direct document; staff do', async () => {
  const delivered = await deliver('/v2/packaging/PKG-A/documents', { kind: 'STAFF_ONLY_PROOF' });
  const asSupplier = (await call('/v2/evidence?limit=200', { token: supplierToken })).body.items;
  assert.ok(!asSupplier.some((item) => item.id === delivered.id));
  assert.equal((await fetch(`${baseUrl}/v2/evidence/${delivered.id}/download`, { headers: { authorization: `Bearer ${supplierToken}` } })).status, 404);
  const asStaff = (await call('/v2/evidence?limit=200')).body.items.find((item) => item.id === delivered.id);
  assert.ok(asStaff && asStaff.packaging_id === 'PKG-A' && asStaff.document_kind === 'STAFF_ONLY_PROOF' && asStaff.supplier_id === null);
});

test('a direct document does not answer the required evidence of a rule: only a file bound to a requirement does', async () => {
  const requirement = (await admin(`SELECT id, packaging_id, supplier_id, evidence_type FROM evidence_requirements WHERE status <> 'superseded' ORDER BY id LIMIT 1`)).rows[0];
  if (!requirement) {
    // No rule with required evidence is loaded in this tenant: bind one by hand, the question is only which files a requirement counts.
    const rule = (await admin('SELECT rule_id, version FROM rule_versions WHERE tenant_id = $1 LIMIT 1', [tenantId])).rows[0];
    assert.ok(rule, 'a rule exists');
    await admin('INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,$4,$5,$6,$7)', [tenantId, randomUUID(), 'PKG-A', 'SUP-1', 'REQUIRED_TYPE', rule.rule_id, rule.version]);
  }
  const wanted = (await admin(`SELECT id, packaging_id, supplier_id, evidence_type FROM evidence_requirements WHERE status <> 'superseded' ORDER BY id LIMIT 1`)).rows[0];
  await deliver(`/v2/packaging/${wanted.packaging_id}/documents`, { kind: wanted.evidence_type.replace(/[^A-Z0-9_]/gu, '_').toUpperCase().padEnd(3, 'X') });
  const bound = (await admin('SELECT count(*)::int AS n FROM evidence_files WHERE requirement_id = $1', [wanted.id])).rows[0].n;
  assert.equal(bound, 0, 'the requirement has no file of its own: the direct document is bound to no requirement');
  // The reader the assessment uses for a requirement sees nothing under it.
  const countedByRequirement = (await admin(`SELECT count(*)::int AS n FROM evidence_files e JOIN evidence_requirements r ON r.tenant_id = e.tenant_id AND r.id = e.requirement_id WHERE r.id = $1 AND e.scan_status = 'clean' AND e.review_status = 'accepted'`, [wanted.id])).rows[0].n;
  assert.equal(countedByRequirement, 0);
});

test('every register with an evidenceId has a subject for which a document can be delivered: a packaging, an operator, or a re-use system (its operator)', async () => {
  const modules = [producerFacts, derogationFacts, eprRegisters, minimisation, reuseSystems, reuseTargets, restrictedFormats, siteDuties, substancesOfConcern, obligationRecords];
  const subjects = new Map();
  for (const module of modules) {
    for (const value of Object.values(module)) {
      const registers = Array.isArray(value) ? value : (value && typeof value === 'object' ? Object.values(value) : []);
      for (const register of [value, ...registers]) {
        if (!register || typeof register !== 'object' || !register.table || !Array.isArray(register.fields) || !register.fields.some((field) => field.ref === 'evidence_files')) continue;
        const scope = (register.scope ?? []).map((column) => column.column ?? column.name ?? column).join(',') || String(register.scopeColumn ?? '');
        subjects.set(register.table, scope);
      }
    }
  }
  assert.ok(subjects.size >= 30, `the census found ${subjects.size} registers`);
  for (const [table, scope] of subjects) assert.match(scope, /packaging_id|operator_id|reuse_system_id|^$/u, `${table}: scope ${scope}`);
});

test('R2b-05: an expiry that is not a date is refused with 400 naming the field, not a 500; a good date and a date-time pass', async () => {
  for (const bad of ['2026-02-30', '0000-01-01', '2026-13-01', 'not-a-date', '2027-13-45', '31/12/2027', '2027-02-30T25:00:00Z']) {
    const refused = await upload('/v2/packaging/PKG-A/documents', { kind: 'EXPIRY_PROBE', expiresAt: bad });
    assert.equal(refused.status, 400, `${bad}: ${JSON.stringify(refused.body)}`);
    assert.equal(codeOf(refused), 'EVIDENCE_EXPIRES_AT_INVALID');
    assert.match(JSON.stringify(refused.body), /expiresAt/u);
  }
  assert.equal((await upload('/v2/packaging/PKG-A/documents', { kind: 'EXPIRY_PROBE', expiresAt: '2099-06-30' })).status, 202);
  assert.equal((await upload('/v2/packaging/PKG-A/documents', { kind: 'EXPIRY_PROBE', expiresAt: '2099-06-30T12:00:00Z' })).status, 202);
});

test('R2b-06: uploads at the same moment get distinct, consecutive versions', async () => {
  const results = await Promise.all(Array.from({ length: 6 }, () => upload('/v2/packaging/PKG-B/documents', { kind: 'PARALLEL_KIND' })));
  assert.deepEqual(results.map((r) => r.status), Array(6).fill(202), JSON.stringify(results.map((r) => r.body)));
  assert.deepEqual(results.map((r) => r.body.version).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
});
