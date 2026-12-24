// The registers of migrations 057 to 061 through the HTTP API, against a real database. Written to be run by
// `scripts/testing/run-integration-tests.mjs`; it is not part of the unit run.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/ppwr-registers-2-api.integration.test.mjs
//
// Each register is driven through the same sequence (record 201, correct 201, correct the same row again 409, a duplicate
// original 409 where the table keeps one, a refusal 422, an unknown parent 404, PUT and DELETE 405, the permission split),
// and then the rules that belong to one register only. The refusals the database also makes are exercised at the API; the
// schema itself is exercised in `ppwr-registers-2.integration.test.mjs`.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
let actorId;
const operators = {};
const context = {};
const storageRoot = resolve('.runtime-test', `ppwr-registers-2-api-${randomUUID()}`);
const SOC_TYPE = 'SUBSTANCES_OF_CONCERN_ASSESSMENT';

async function call(path, { method = 'GET', as = 'compliance_manager', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const codeOf = (response) => response.body.code ?? response.body.error?.code;
const admin = (sql, values = []) => database.admin.query(sql, values);

const line = (componentId) => ({ componentId, quantity: 1, unit: 'piece' });
const packagingRow = (id, extra = {}) => ({
  id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40,
  bom: { id: `BOM-${id}`, version: 1, lines: [line('CMP-A')] }, ...extra,
});
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }, { id: 'CMP-B', name: 'Lid', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 2 }],
  // PKG-A states reusable, PKG-B states not reusable, PKG-C and the rest state nothing.
  packaging: [packagingRow('PKG-A', { reusable: true }), packagingRow('PKG-B', { reusable: false }), packagingRow('PKG-C'), packagingRow('PKG-D'), packagingRow('PKG-E')],
};

async function seedOperator(tenant, name, roles) {
  const id = randomUUID();
  await admin(`INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin','DE',$4)`, [tenant, id, name, actorId]);
  for (const role of roles) await admin('INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,$3,$4)', [tenant, id, role, actorId]);
  return id;
}

// A stored file. With `packagingId` it is bound to an evidence requirement of that packaging, as a file uploaded through the
// API is; without, it is a file of the supplier only (it cannot be cited by a record about a packaging).
async function evidenceFile(type, tenant = tenantId, packagingId = null) {
  const id = randomUUID();
  let requirementId = null;
  if (packagingId !== null) {
    const rule = (await admin('SELECT rule_id, version FROM rule_versions WHERE tenant_id = $1 ORDER BY rule_id, version LIMIT 1', [tenant])).rows[0];
    requirementId = randomUUID();
    await admin('INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [tenant, requirementId, packagingId, 'SUP-1', `${type}-${requirementId}`, rule.rule_id, rule.version]);
  }
  await admin(
    `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,uploaded_by)
     VALUES ($1,$2,$6,'SUP-1',$3,'e.bin','e.bin','application/octet-stream','application/octet-stream',14,repeat('a',64),$4,'clean','accepted',$5)`,
    [tenant, id, type, `${tenant}/${id}.bin`, actorId, requirementId]);
  return id;
}

before(async () => {
  database = await startTestDatabase('api-ppwr-registers-2');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `registers2-${randomUUID()}-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'registers-2-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  tenantId = (await admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  actorId = identities.compliance_manager.id;
  // Version 2 does not take `country`; the country the 1.4.0 file stated is set the way a tenant updated from 1.4.0 holds it.
  await admin(`UPDATE packaging SET country = 'DE'`);
  // The shared /v2 test document turns an absent `reusable` into false; the packaging that states nothing holds no statement (NULL), as in 1.4.0.
  await admin(`UPDATE packaging SET reusable = NULL WHERE id NOT IN ('PKG-A', 'PKG-B')`);
  // Migration 056 copies packaging.country only when it runs; the copy it would have made on a deployment that already
  // held packaging is made here, in the exact shape its CHECK allows.
  await admin(`INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, origin)
               SELECT tenant_id, gen_random_uuid(), id, country, 'backfilled_from_packaging_country' FROM packaging`);
  operators.manufacturer = await seedOperator(tenantId, 'Fictional Manufacturer GmbH', ['manufacturer']);
  operators.importer = await seedOperator(tenantId, 'Fictional Importer BV', ['importer']);
  operators.distributor = await seedOperator(tenantId, 'Fictional Distributor SA', ['distributor']);
  operators.norole = randomUUID();
  context.evidence = await evidenceFile('OTHER_EVIDENCE', tenantId, 'PKG-A');
  context.socEvidence = await evidenceFile(SOC_TYPE, tenantId, 'PKG-A');
  context.wrongTypeD = await evidenceFile('OTHER_EVIDENCE', tenantId, 'PKG-D');
  // The standing system and assessment the dependent registers refer to are created first, by the same routes.
  const system = await call('/v2/reuse-systems', { method: 'POST', as: 'packaging_editor', body: { systemName: 'Fictional pooling system', loopType: 'open_loop' } });
  assert.equal(system.status, 201, JSON.stringify(system.body));
  context.reuseSystemId = system.body.id;
  const assessment = await call('/v2/packaging/PKG-A/substances-assessments', { method: 'POST', as: 'packaging_editor', body: { assessedOn: '2026-11-01', outcome: 'substances_identified' } });
  assert.equal(assessment.status, 201, JSON.stringify(assessment.body));
  context.assessmentId = assessment.body.id;
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------
// The sequence every register goes through

// `parent` is the path of the collection for a packaging that exists; `missing` the same path for a parent that does not.
const families = [
  {
    name: 'deemed manufacturer facts', parent: () => '/v2/packaging/PKG-A/deemed-manufacturer-facts', missing: () => '/v2/packaging/NO-SUCH/deemed-manufacturer-facts',
    writer: 'compliance_manager', denied: 'packaging_editor', prefix: 'DEEMED_MANUFACTURER_FACT',
    valid: () => ({ operatorId: operators.importer, operatorRole: 'importer', triggerKind: 'own_name_or_trademark', occurredOn: '2026-03-01', evidenceId: context.evidence }),
    invalid: () => ({ operatorId: operators.importer, operatorRole: 'manufacturer', triggerKind: 'own_name_or_trademark' }), invalidCode: 'FIELD_INVALID',
  },
  {
    name: 'micro-enterprise statements', parent: () => `/v2/economic-operators/${operators.importer}/micro-enterprise-statements`, missing: () => `/v2/economic-operators/${randomUUID()}/micro-enterprise-statements`,
    writer: 'compliance_manager', denied: 'packaging_editor', prefix: 'MICRO_ENTERPRISE_STATEMENT', oneOriginal: true,
    valid: () => ({ isMicroEnterprise: true, validFrom: '2025-02-11', basisReference: 'Register extract (fictional)' }),
    invalid: () => ({ isMicroEnterprise: true, validFrom: '2025-02-11', validTo: '2025-01-01' }), invalidCode: 'PERIOD_INVALID',
  },
  {
    name: 'reuse systems', parent: () => '/v2/reuse-systems', missing: null,
    writer: 'packaging_editor', denied: 'read_only_auditor', prefix: 'REUSE_SYSTEM',
    valid: () => ({ systemName: 'Fictional deposit scheme', loopType: 'closed_loop', systemOperatorId: operators.manufacturer, description: 'Crates return to the filler.' }),
    invalid: () => ({ loopType: 'closed_loop' }), invalidCode: 'FIELD_REQUIRED',
  },
  {
    name: 'reuse declarations', parent: () => '/v2/packaging/PKG-A/reuse-declarations', missing: () => '/v2/packaging/NO-SUCH/reuse-declarations',
    writer: 'packaging_editor', denied: 'read_only_auditor', prefix: 'REUSE_DECLARATION', oneOriginal: true,
    valid: () => ({ reuseSystemId: context.reuseSystemId, rotationsDeclared: 25 }),
    invalid: () => ({}), invalidCode: 'NOTHING_STATED',
  },
  {
    name: 'reuse conditions', parent: () => '/v2/packaging/PKG-A/reuse-conditions', missing: () => '/v2/packaging/NO-SUCH/reuse-conditions',
    writer: 'packaging_editor', denied: 'read_only_auditor', prefix: 'REUSE_CONDITION', oneOriginal: true,
    valid: () => ({ conditionKind: 'art_11_1_a_reuse_objective', conditionMet: true, statedOn: '2026-05-01', evidenceId: context.evidence }),
    invalid: () => ({ conditionKind: 'art_11_1_a_reuse_objective', statedOn: '2026-05-01' }), invalidCode: 'FIELD_REQUIRED',
  },
  {
    name: 'EPR references', parent: () => '/v2/packaging/PKG-A/epr-references', missing: () => '/v2/packaging/NO-SUCH/epr-references',
    writer: 'packaging_editor', denied: 'read_only_auditor', prefix: 'EPR_REFERENCE', oneOriginal: true,
    valid: () => ({ countryCode: 'DE', registrationReference: 'EPR-DE-0001', identifiedByDataCarrier: true, producerOperatorId: operators.manufacturer }),
    invalid: () => ({ countryCode: 'DE' }), invalidCode: 'NOTHING_STATED',
  },
  {
    name: 'substances assessments', parent: () => '/v2/packaging/PKG-A/substances-assessments', missing: () => '/v2/packaging/NO-SUCH/substances-assessments',
    writer: 'packaging_editor', denied: 'read_only_auditor', prefix: 'SUBSTANCES_ASSESSMENT',
    valid: () => ({ assessedOn: '2026-12-01', assessorOperatorId: operators.manufacturer, outcome: 'substances_identified', measuresDescription: 'Supplier asked for a substitute.', evidenceId: context.socEvidence }),
    invalid: () => ({ assessedOn: '2026-12-01', outcome: 'minimised' }), invalidCode: 'FIELD_INVALID',
  },
  {
    name: 'substance entries', parent: () => `/v2/packaging/PKG-A/substances-assessments/${context.assessmentId}/items`, missing: () => `/v2/packaging/PKG-A/substances-assessments/${randomUUID()}/items`,
    writer: 'packaging_editor', denied: 'read_only_auditor', prefix: 'SUBSTANCE_OF_CONCERN',
    valid: () => ({ substanceName: 'Formaldehyde', casNumber: '50-00-0', ecNumber: '200-001-8', componentId: 'CMP-A', concentrationValue: 12.5, concentrationUnit: 'mg/kg' }),
    invalid: () => ({ substanceName: 'Formaldehyde', concentrationValue: 12.5 }), invalidCode: 'AMOUNT_INCOMPLETE',
  },
  {
    name: 'format classifications', parent: () => '/v2/packaging/PKG-A/format-classifications', missing: () => '/v2/packaging/NO-SUCH/format-classifications',
    writer: 'packaging_editor', denied: 'read_only_auditor', prefix: 'FORMAT_CLASSIFICATION',
    valid: () => ({ formatClass: 'annex_v_6_very_lightweight_carrier_bag', statedOn: '2026-12-01', wallThicknessMicrons: 12, requiredForHygiene: false }),
    invalid: () => ({ formatClass: 'annex_v_6_very_lightweight_carrier_bag', statedOn: '2026-12-01', prepackedContentMassG: 100 }), invalidCode: 'FIELD_NOT_APPLICABLE',
  },
  {
    name: 'format derogations', parent: () => '/v2/packaging/PKG-A/format-derogations', missing: () => '/v2/packaging/NO-SUCH/format-derogations',
    writer: 'compliance_manager', denied: 'packaging_editor', prefix: 'FORMAT_DEROGATION', oneOriginal: true,
    valid: () => ({ countryCode: 'DE', derogationKind: 'art_25_2_maintained_restriction', annexVRow: 1, instrumentAdoptedOn: '2024-06-01', memberStateInstrumentReference: 'Decree (fictional)', restrictedMaterialDescription: 'paper' }),
    invalid: () => ({ countryCode: 'DE', derogationKind: 'art_25_4_micro_enterprise_allowance', annexVRow: 2, microEnterpriseOperatorId: operators.importer }), invalidCode: 'ROW_KIND_MISMATCH',
  },
];

for (const family of families) {
  test(`${family.name}: record 201, correct 201, a second correction of the same row 409, a refusal 422, 405 on PUT and DELETE`, async () => {
    const path = family.parent();
    const created = await call(path, { method: 'POST', as: family.writer, body: family.valid() });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.supersedesId, null);
    assert.equal(created.body.superseded, false);
    assert.equal(created.body.recordedBy, identities[family.writer].id);
    for (const [name, value] of Object.entries(family.valid())) {
      assert.deepEqual(created.body[name], value, `${name} is read back as written`);
    }

    // The read: the row is listed, in the history and in the current view.
    const listed = await call(path, { as: 'read_only_auditor' });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.ok(listed.body.items.some((item) => item.id === created.body.id));
    // /v2 pages by cursor: `hasMore` of 1.4.0 is a `nextCursor` key that is present (null on the last page).
    assert.ok('nextCursor' in listed.body && (listed.body.nextCursor === null || typeof listed.body.nextCursor === 'string'));

    // A duplicate original is refused where the table keeps one original per subject.
    if (family.oneOriginal) {
      const duplicate = await call(path, { method: 'POST', as: family.writer, body: family.valid() });
      assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
      assert.equal(codeOf(duplicate), `${family.prefix}_ALREADY_RECORDED`);
    }

    // The correction is a complete statement that names the row it replaces.
    const corrected = await call(path, { method: 'POST', as: family.writer, body: { ...family.valid(), supersedesId: created.body.id } });
    assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
    assert.equal(corrected.body.supersedesId, created.body.id);
    const again = await call(path, { method: 'POST', as: family.writer, body: { ...family.valid(), supersedesId: created.body.id } });
    assert.equal(again.status, 409, JSON.stringify(again.body));
    assert.equal(codeOf(again), `${family.prefix}_ALREADY_SUPERSEDED`);
    const mismatch = await call(path, { method: 'POST', as: family.writer, body: { ...family.valid(), supersedesId: randomUUID() } });
    assert.equal(mismatch.status, 422);
    assert.equal(codeOf(mismatch), `${family.prefix}_SUPERSEDES_MISMATCH`);

    const history = (await call(path)).body.items;
    assert.equal(history.find((item) => item.id === created.body.id).superseded, true);
    const current = (await call(`${path}?current=true`)).body.items;
    assert.ok(!current.some((item) => item.id === created.body.id), 'the replaced row is not current');
    assert.ok(current.some((item) => item.id === corrected.body.id));

    // 422: the refusal names its own code and stores nothing.
    const before = (await call(path)).body.items.length;
    const refused = await call(path, { method: 'POST', as: family.writer, body: family.invalid() });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(codeOf(refused), `${family.prefix}_${family.invalidCode}`);
    const unknown = await call(path, { method: 'POST', as: family.writer, body: { ...family.valid(), tenantId: randomUUID() } });
    assert.equal(codeOf(unknown), `${family.prefix}_FIELD_UNKNOWN`);
    const notObject = await call(path, { method: 'POST', as: family.writer, body: [] });
    assert.equal(notObject.status, 400);
    assert.equal(codeOf(notObject), 'REQUEST_BODY_INVALID');
    assert.equal((await call(path)).body.items.length, before, 'a refusal stores nothing');

    // 405: nothing is rewritten, and the refusal is the register's own.
    for (const method of ['PUT', 'DELETE']) {
      const refusedRewrite = await call(path, { method, as: family.writer, body: {} });
      // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
      assert.equal(refusedRewrite.status, 404, method);
      assert.equal(codeOf(refusedRewrite), 'RESOURCE_NOT_FOUND');
    }

    // The permission split: a role without the permission is answered 404, as everywhere in the API; the auditor reads.
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const forbidden = await call(path, { method, as: family.denied, body: family.valid() });
      assert.equal(forbidden.status, 404, `${family.denied} ${method}`);
      assert.equal(codeOf(forbidden), 'RESOURCE_NOT_FOUND');
    }
    assert.equal((await call(path, { as: family.denied })).status, 200, 'every role that reads, reads');
  });

  test(`${family.name}: a parent that does not exist is 404, a malformed one too`, async () => {
    if (family.missing === null) {
      // A tenant-level register has no parent; the unauthenticated request is the nearest 404/401 control.
      const anonymous = await fetch(`${baseUrl}${family.parent()}`);
      assert.equal(anonymous.status, 401);
      return;
    }
    const path = family.missing();
    assert.equal((await call(path)).status, 404);
    const post = await call(path, { method: 'POST', as: family.writer, body: family.valid() });
    assert.equal(post.status, 404, JSON.stringify(post.body));
    assert.equal(codeOf(post), 'RESOURCE_NOT_FOUND');
    const malformed = path.includes('economic-operators') ? path.replace(/[0-9a-f-]{36}/u, 'not-a-uuid') : path.replace('NO-SUCH', '%20bad%00key');
    assert.ok([400, 404].includes((await call(malformed)).status), 'a malformed key is refused before the database');
  });
}

// ---------------------------------------------------------------------------------------------------
// Rules of one register

test('Article 21: the operator must hold the role it is recorded under, and every reference is looked up in this tenant', async () => {
  const path = '/v2/packaging/PKG-B/deemed-manufacturer-facts';
  const base = { operatorId: operators.importer, operatorRole: 'importer', triggerKind: 'own_name_or_trademark' };
  const wrongRole = await call(path, { method: 'POST', body: { ...base, operatorRole: 'distributor' } });
  assert.equal(wrongRole.status, 422);
  assert.equal(codeOf(wrongRole), 'DEEMED_MANUFACTURER_FACT_ROLE_NOT_HELD');
  const unknownOperator = await call(path, { method: 'POST', body: { ...base, operatorId: randomUUID() } });
  assert.equal(codeOf(unknownOperator), 'DEEMED_MANUFACTURER_FACT_REFERENCE_NOT_FOUND');
  // A record of another tenant reads exactly like one that does not exist.
  const otherTenant = randomUUID();
  await admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [otherTenant, `other-${otherTenant.slice(0, 8)}`, 'Other (fictional)', 'Synthetic.']);
  await admin(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'SUP-1','Supplier')`, [otherTenant]);
  const foreignOperator = await seedOperator(otherTenant, 'Other Tenant Importer', ['importer']);
  const foreignEvidence = await evidenceFile('OTHER_EVIDENCE', otherTenant);
  assert.equal(codeOf(await call(path, { method: 'POST', body: { ...base, operatorId: foreignOperator } })), 'DEEMED_MANUFACTURER_FACT_REFERENCE_NOT_FOUND');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { ...base, evidenceId: foreignEvidence } })), 'DEEMED_MANUFACTURER_FACT_REFERENCE_NOT_FOUND');
  const foreignRead = await call(`/v2/economic-operators/${foreignOperator}/micro-enterprise-statements`);
  assert.equal(foreignRead.status, 404, 'an operator of another tenant is not visible');
  // The modification trigger carries a description and a judgement; the own-name trigger does not.
  const modification = await call(path, {
    method: 'POST', body: { ...base, operatorRole: 'importer', triggerKind: 'modification_of_placed_packaging', modificationDescription: 'Re-sealed (fictional).', modificationCouldAffectCompliance: false },
  });
  assert.equal(modification.status, 201, JSON.stringify(modification.body));
  assert.equal(modification.body.modificationCouldAffectCompliance, false);
  const notApplicable = await call(path, { method: 'POST', body: { ...base, modificationDescription: 'Not for this trigger.' } });
  assert.equal(codeOf(notApplicable), 'DEEMED_MANUFACTURER_FACT_FIELD_NOT_APPLICABLE');
  // The nothing-stated case is null, and the filter finds the row.
  const plain = await call(path, { method: 'POST', body: { ...base, operatorId: operators.importer } });
  assert.equal(plain.body.occurredOn, null);
  assert.equal(plain.body.modificationCouldAffectCompliance, null);
  const filtered = await call(`${path}?triggerKind=modification_of_placed_packaging`);
  assert.deepEqual(filtered.body.items.map((item) => item.triggerKind), ['modification_of_placed_packaging']);
  assert.equal(codeOf(await call(`${path}?triggerKind=nonsense`)), 'DEEMED_MANUFACTURER_FACT_FIELD_INVALID');
  // A correction cannot turn one trigger into another.
  const swap = await call(path, { method: 'POST', body: { ...base, triggerKind: 'modification_of_placed_packaging', supersedesId: plain.body.id } });
  assert.equal(codeOf(swap), 'DEEMED_MANUFACTURER_FACT_SUPERSEDES_MISMATCH');
});

test('Article 21 second subparagraph: one original per operator and start date, and a different start date is a different statement', async () => {
  const path = `/v2/economic-operators/${operators.distributor}/micro-enterprise-statements`;
  const first = await call(path, { method: 'POST', body: { isMicroEnterprise: false, validFrom: '2025-02-11' } });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.isMicroEnterprise, false, 'false is a statement');
  assert.equal(first.body.validTo, null);
  const later = await call(path, { method: 'POST', body: { isMicroEnterprise: true, validFrom: '2026-07-01', validTo: '2026-12-31' } });
  assert.equal(later.status, 201, JSON.stringify(later.body));
  const duplicate = await call(path, { method: 'POST', body: { isMicroEnterprise: true, validFrom: '2025-02-11' } });
  assert.equal(duplicate.status, 409);
  assert.equal(codeOf(duplicate), 'MICRO_ENTERPRISE_STATEMENT_ALREADY_RECORDED');
  // A statement of one operator cannot be replaced from the path of another.
  const otherOperator = await call(`/v2/economic-operators/${operators.importer}/micro-enterprise-statements`, { method: 'POST', body: { isMicroEnterprise: true, validFrom: '2025-02-11', supersedesId: first.body.id } });
  assert.equal(codeOf(otherOperator), 'MICRO_ENTERPRISE_STATEMENT_SUPERSEDES_MISMATCH');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { isMicroEnterprise: true } })), 'MICRO_ENTERPRISE_STATEMENT_FIELD_REQUIRED');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { isMicroEnterprise: 'yes', validFrom: '2025-02-11' } })), 'MICRO_ENTERPRISE_STATEMENT_FIELD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'POST', body: { isMicroEnterprise: true, validFrom: '2025-02-30' } })), 'MICRO_ENTERPRISE_STATEMENT_DATE_INVALID');
});

test('Article 22(2): a transfer carries the reusability its retention period depends on, and the database computes the date', async () => {
  const transfer = (date, extra = {}) => ({ fromOperatorId: operators.manufacturer, toOperatorId: operators.importer, transferredOn: date, ...extra });
  const post = (packagingId, body) => call(`/v2/packaging/${packagingId}/chain-of-custody`, { method: 'POST', as: 'packaging_editor', body });

  // Taken from the packaging's own statement when the request states nothing.
  const reusable = await post('PKG-A', transfer('2026-01-15'));
  assert.equal(reusable.status, 201, JSON.stringify(reusable.body));
  assert.equal(reusable.body.reusability, 'reusable');
  assert.equal(reusable.body.retainUntil, '2036-01-15', 'ten years for reusable packaging');
  const single = await post('PKG-B', transfer('2024-02-29'));
  assert.equal(single.body.reusability, 'single_use');
  assert.equal(single.body.retainUntil, '2029-02-28', 'five years from 29 February lands on 28 February');
  // A packaging that states nothing has no period unless the request states reusability.
  const unstated = await post('PKG-C', transfer('2026-01-15'));
  assert.equal(unstated.status, 201, JSON.stringify(unstated.body));
  assert.equal(unstated.body.reusability, null);
  assert.equal(unstated.body.retainUntil, null, 'no statement, no date: nothing is defaulted');
  const stated = await post('PKG-D', transfer('2026-01-15', { reusability: 'reusable' }));
  assert.equal(stated.body.reusability, 'reusable');
  assert.equal(stated.body.retainUntil, '2036-01-15');

  // Refusals.
  const conflict = await post('PKG-A', transfer('2026-02-15', { reusability: 'single_use' }));
  assert.equal(conflict.status, 422);
  assert.equal(codeOf(conflict), 'CUSTODY_REUSABILITY_CONFLICT');
  assert.equal(codeOf(await post('PKG-C', transfer('2026-02-15', { reusability: 'sometimes' }))), 'OPERATOR_FIELD_INVALID');
  assert.equal(codeOf(await post('PKG-C', transfer('2026-01-15'))), 'CUSTODY_TRANSFER_EXISTS');
  assert.equal((await post('PKG-C', transfer('2026-01-15'))).status, 409);
  assert.equal((await post('NO-SUCH', transfer('2026-01-15'))).status, 404);
  for (const method of ['PUT', 'DELETE']) {
    const refused = await call('/v2/packaging/PKG-A/chain-of-custody', { method, as: 'packaging_editor', body: {} });
    // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
    assert.equal(refused.status, 404);
    assert.equal(codeOf(refused), 'RESOURCE_NOT_FOUND');
    assert.equal((await call('/v2/packaging/PKG-A/chain-of-custody', { method, as: 'read_only_auditor', body: {} })).status, 404);
  }

  const listed = await call('/v2/packaging/PKG-A/chain-of-custody', { as: 'read_only_auditor' });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.items[0].reusability, 'reusable');
  assert.equal(listed.body.items[0].retainUntil, '2036-01-15');
  assert.deepEqual(listed.body.retention, { years: 10, basis: 'packaging_reusable' }, 'the derived statement of the packaging stays');
});

test('Article 11(1): a re-use system is read back, a declaration needs something and a known system, and each requirement is its own row', async () => {
  const declaration = '/v2/packaging/PKG-B/reuse-declarations';
  const empty = await call(declaration, { method: 'POST', as: 'packaging_editor', body: {} });
  assert.equal(empty.status, 422);
  assert.equal(codeOf(empty), 'REUSE_DECLARATION_NOTHING_STATED');
  const unknownSystem = await call(declaration, { method: 'POST', as: 'packaging_editor', body: { reuseSystemId: randomUUID() } });
  assert.equal(codeOf(unknownSystem), 'REUSE_DECLARATION_REFERENCE_NOT_FOUND');
  const rotationsOnly = await call(declaration, { method: 'POST', as: 'packaging_editor', body: { rotationsDeclared: 30 } });
  assert.equal(rotationsOnly.status, 201, JSON.stringify(rotationsOnly.body));
  assert.equal(rotationsOnly.body.reuseSystemId, null, 'a system that was not stated stays null');
  assert.equal(codeOf(await call(declaration, { method: 'POST', as: 'packaging_editor', body: { rotationsDeclared: 0 } })), 'REUSE_DECLARATION_FIELD_INVALID');
  const systems = await call('/v2/reuse-systems?loopType=open_loop');
  assert.ok(systems.body.items.some((item) => item.id === context.reuseSystemId && item.loopType === 'open_loop'));
  assert.equal(codeOf(await call('/v2/reuse-systems?loopType=sideways')), 'REUSE_SYSTEM_FIELD_INVALID');

  const kinds = ['a_reuse_objective', 'b_rotations_designed', 'c_health_safety_hygiene', 'd_emptied_without_damage', 'e_refill_keeps_quality_and_safety',
    'f_reconditioning_annex_vi_part_b', 'g_labels_and_information', 'h_handling_without_risk', 'i_recyclable_art_6'].map((suffix) => `art_11_1_${suffix}`);
  for (const [index, conditionKind] of kinds.entries()) {
    const stated = await call('/v2/packaging/PKG-B/reuse-conditions', { method: 'POST', as: 'packaging_editor', body: { conditionKind, conditionMet: index % 2 === 0, statedOn: '2026-05-01' } });
    assert.equal(stated.status, 201, `${conditionKind} ${JSON.stringify(stated.body)}`);
    assert.equal(stated.body.conditionMet, index % 2 === 0, 'false is stored as false');
  }
  const all = await call('/v2/packaging/PKG-B/reuse-conditions?current=true');
  assert.equal(all.body.items.length, 9);
  const one = await call('/v2/packaging/PKG-B/reuse-conditions?conditionKind=art_11_1_i_recyclable_art_6');
  assert.deepEqual(one.body.items.map((item) => item.conditionKind), ['art_11_1_i_recyclable_art_6']);
  // A correction cannot move a statement to another requirement.
  const wrong = await call('/v2/packaging/PKG-B/reuse-conditions', { method: 'POST', as: 'packaging_editor', body: { conditionKind: kinds[1], conditionMet: true, statedOn: '2026-05-02', supersedesId: all.body.items[0].id } });
  assert.equal(codeOf(wrong), 'REUSE_CONDITION_SUPERSEDES_MISMATCH');
  assert.equal(codeOf(await call('/v2/packaging/PKG-B/reuse-conditions', { method: 'POST', as: 'packaging_editor', body: { conditionKind: kinds[0], conditionMet: true, statedOn: '2999-01-01' } })), 'REUSE_CONDITION_DATE_INVALID');
  assert.equal(codeOf(await call('/v2/packaging/PKG-B/reuse-conditions', { method: 'POST', as: 'packaging_editor', body: { conditionKind: kinds[0], conditionMet: true, statedOn: '2100-12-31' } })), 'REUSE_CONDITION_DATE_IN_FUTURE');
});

test('Article 12(9): the reference hangs from a market of the packaging in the country it names', async () => {
  const path = '/v2/packaging/PKG-C/epr-references';
  const noMarket = await call(path, { method: 'POST', as: 'packaging_editor', body: { countryCode: 'FR', registrationReference: 'EPR-FR-1' } });
  assert.equal(noMarket.status, 422, JSON.stringify(noMarket.body));
  assert.equal(codeOf(noMarket), 'EPR_REFERENCE_MARKET_MISMATCH');
  const market = await call('/v2/packaging/PKG-C/markets', { method: 'POST', body: { countryCode: 'FR', firstMadeAvailableOn: '2026-02-01' } });
  assert.equal(market.status, 201, JSON.stringify(market.body));
  const resolved = await call(path, { method: 'POST', as: 'packaging_editor', body: { countryCode: 'FR', registrationReference: 'EPR-FR-1' } });
  assert.equal(resolved.status, 201, JSON.stringify(resolved.body));
  assert.equal(resolved.body.marketId, market.body.id, 'the standing market of the country is used when none is named');
  assert.equal(resolved.body.identifiedByDataCarrier, null, 'not stated is null');
  // A named market of another country is refused.
  const german = (await call('/v2/packaging/PKG-C/markets?current=true')).body.items.find((item) => item.countryCode === 'DE');
  const crossed = await call(path, { method: 'POST', as: 'packaging_editor', body: { countryCode: 'DE', marketId: market.body.id, registrationReference: 'X' } });
  assert.equal(codeOf(crossed), 'EPR_REFERENCE_MARKET_MISMATCH');
  const named = await call(path, { method: 'POST', as: 'packaging_editor', body: { countryCode: 'DE', marketId: german.id, identifiedByDataCarrier: false } });
  assert.equal(named.status, 201, JSON.stringify(named.body));
  assert.equal(named.body.identifiedByDataCarrier, false);
  const filtered = await call(`${path}?countryCode=DE`);
  assert.deepEqual(filtered.body.items.map((item) => item.countryCode), ['DE']);
  // A correction cannot move a reference to another country.
  const moved = await call(path, { method: 'POST', as: 'packaging_editor', body: { countryCode: 'FR', registrationReference: 'EPR-FR-2', supersedesId: named.body.id } });
  assert.equal(codeOf(moved), 'EPR_REFERENCE_SUPERSEDES_MISMATCH');
});

test('Article 7(1): the beverage bottle fact is read, set, cleared and refused like the other facts of the packaging', async () => {
  const path = '/v2/packaging/PKG-E/beverage-bottle-fact';
  const before = await call(path, { as: 'read_only_auditor' });
  assert.equal(before.status, 200);
  assert.equal(before.body.singleUseBeverageBottle, null, 'nothing stated');
  const set = await call(path, { method: 'PATCH', as: 'packaging_editor', body: { singleUseBeverageBottle: true } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.singleUseBeverageBottle, true);
  assert.equal((await call(path)).body.singleUseBeverageBottle, true);
  const stored = (await admin(`SELECT single_use_beverage_bottle AS v FROM packaging WHERE id = 'PKG-E'`)).rows[0].v;
  assert.equal(stored, true);
  const cleared = await call(path, { method: 'PATCH', as: 'packaging_editor', body: { singleUseBeverageBottle: null } });
  assert.equal(cleared.body.singleUseBeverageBottle, null, 'null puts the fact back to not stated');
  assert.equal((await call(path, { method: 'PATCH', as: 'packaging_editor', body: { singleUseBeverageBottle: false } })).body.singleUseBeverageBottle, false);
  assert.equal(codeOf(await call(path, { method: 'PATCH', as: 'packaging_editor', body: {} })), 'BEVERAGE_BOTTLE_FACT_FIELD_REQUIRED');
  assert.equal(codeOf(await call(path, { method: 'PATCH', as: 'packaging_editor', body: { singleUseBeverageBottle: 'yes' } })), 'BEVERAGE_BOTTLE_FACT_FIELD_INVALID');
  assert.equal(codeOf(await call(path, { method: 'PATCH', as: 'packaging_editor', body: { singleUseBeverageBottle: true, food_contact: true } })), 'BEVERAGE_BOTTLE_FACT_FIELD_UNKNOWN');
  assert.equal((await call('/v2/packaging/NO-SUCH/beverage-bottle-fact', { method: 'PATCH', as: 'packaging_editor', body: { singleUseBeverageBottle: true } })).status, 404);
  assert.equal((await call('/v2/packaging/NO-SUCH/beverage-bottle-fact')).status, 404);
  assert.equal((await call(path, { method: 'PATCH', as: 'read_only_auditor', body: { singleUseBeverageBottle: true } })).status, 404);
  for (const method of ['PUT', 'DELETE']) {
    const refused = await call(path, { method, as: 'packaging_editor', body: {} });
    // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
    assert.equal(refused.status, 404);
    assert.equal(codeOf(refused), 'RESOURCE_NOT_FOUND');
  }
});

test('Article 5(1): an entry goes on a standing assessment that names substances, with a component of the packaging', async () => {
  const items = (assessmentId, packaging = 'PKG-A') => `/v2/packaging/${packaging}/substances-assessments/${assessmentId}/items`;
  const post = (assessmentId, body, packaging) => call(items(assessmentId, packaging), { method: 'POST', as: 'packaging_editor', body });
  const none = await call('/v2/packaging/PKG-D/substances-assessments', { method: 'POST', as: 'packaging_editor', body: { assessedOn: '2026-11-02', outcome: 'none_identified' } });
  assert.equal(none.status, 201, JSON.stringify(none.body));
  const named = await post(none.body.id, { substanceName: 'Lead compound' }, 'PKG-D');
  assert.equal(named.status, 422);
  assert.equal(codeOf(named), 'SUBSTANCE_OF_CONCERN_ASSESSMENT_STATES_NONE');

  // A replaced assessment takes no further entries: 409, and the entry goes on the replacement.
  const old = await call('/v2/packaging/PKG-E/substances-assessments', { method: 'POST', as: 'packaging_editor', body: { assessedOn: '2026-11-03', outcome: 'substances_identified' } });
  const replacement = await call('/v2/packaging/PKG-E/substances-assessments', { method: 'POST', as: 'packaging_editor', body: { assessedOn: '2026-11-04', outcome: 'substances_identified', supersedesId: old.body.id } });
  assert.equal(replacement.status, 201, JSON.stringify(replacement.body));
  const stale = await post(old.body.id, { substanceName: 'Lead compound' }, 'PKG-E');
  assert.equal(stale.status, 409);
  assert.equal(codeOf(stale), 'SUBSTANCE_OF_CONCERN_ASSESSMENT_REPLACED');
  const onReplacement = await post(replacement.body.id, { substanceName: 'Lead compound', concentrationValue: 0.5, concentrationUnit: 'percent_mass' }, 'PKG-E');
  assert.equal(onReplacement.status, 201, JSON.stringify(onReplacement.body));
  assert.equal(onReplacement.body.concentrationValue, 0.5);
  assert.equal(onReplacement.body.assessmentId, replacement.body.id);
  assert.equal(onReplacement.body.packagingId, 'PKG-E');

  // The component must be one of the packaging's own; the assessment must belong to the packaging in the path.
  assert.equal(codeOf(await post(context.assessmentId, { substanceName: 'X', componentId: 'CMP-NOPE' })), 'SUBSTANCE_OF_CONCERN_COMPONENT_NOT_IN_PACKAGING');
  assert.equal((await post(context.assessmentId, { substanceName: 'X' }, 'PKG-B')).status, 404, 'the assessment of another packaging');
  assert.equal((await call(`/v2/packaging/PKG-A/substances-assessments/not-a-uuid/items`)).status, 404);
  assert.equal((await post(context.assessmentId, { substanceName: 'X', casNumber: '5000' })).status, 422);

  // A correction of an entry names an entry of the same assessment.
  const first = await post(context.assessmentId, { substanceName: 'Cadmium compound', casNumber: '7440-43-9' });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const fixed = await post(context.assessmentId, { substanceName: 'Cadmium compound', casNumber: '7440-43-9', concentrationValue: 3, concentrationUnit: 'ppm', supersedesId: first.body.id });
  assert.equal(fixed.status, 201, JSON.stringify(fixed.body));
  assert.equal(codeOf(await post(context.assessmentId, { substanceName: 'Cadmium compound', supersedesId: first.body.id })), 'SUBSTANCE_OF_CONCERN_ALREADY_SUPERSEDED');
  assert.equal(codeOf(await post(replacement.body.id, { substanceName: 'Cadmium compound', supersedesId: first.body.id }, 'PKG-E')), 'SUBSTANCE_OF_CONCERN_SUPERSEDES_MISMATCH');

  // The assessment answers with its standing entries; the evidence of an assessment must be of its own type.
  const listed = await call('/v2/packaging/PKG-A/substances-assessments?current=true');
  const mine = listed.body.items.find((item) => item.id === context.assessmentId);
  assert.ok(mine.substances.some((entry) => entry.id === fixed.body.id));
  assert.ok(!mine.substances.some((entry) => entry.id === first.body.id), 'a replaced entry is not listed under the assessment');
  const wrongType = await call('/v2/packaging/PKG-D/substances-assessments', { method: 'POST', as: 'packaging_editor', body: { assessedOn: '2026-11-05', outcome: 'none_identified', evidenceId: context.wrongTypeD } });
  assert.equal(wrongType.status, 422);
  assert.equal(codeOf(wrongType), 'SUBSTANCES_ASSESSMENT_EVIDENCE_TYPE_MISMATCH');
});

test('Annex V: a feature stays with its row; a derogation needs a market, a kind-matching row and, for the allowance, the operator', async () => {
  const classify = (body) => call('/v2/packaging/PKG-B/format-classifications', { method: 'POST', as: 'packaging_editor', body });
  const bag = await classify({ formatClass: 'annex_v_6_very_lightweight_carrier_bag', statedOn: '2026-12-01', wallThicknessMicrons: 20, looseFoodWastagePrevention: true });
  assert.equal(bag.status, 201, JSON.stringify(bag.body));
  assert.equal(bag.body.wallThicknessMicrons, 20, 'the raw number is stored; the limit is a rule');
  assert.equal(bag.body.requiredForHygiene, null);
  const fruit = await classify({ formatClass: 'annex_v_2_fresh_fruit_vegetables_unprocessed', statedOn: '2026-12-01', prepackedContentMassG: 1250.5 });
  assert.equal(fruit.body.prepackedContentMassG, 1250.5);
  assert.equal(codeOf(await classify({ formatClass: 'annex_v_3_horeca_filled_and_consumed_on_premises', statedOn: '2026-12-01', requiredForHygiene: true })), 'FORMAT_CLASSIFICATION_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(await classify({ formatClass: 'not_listed_in_annex_v', statedOn: '2026-12-01', prepackedContentMassG: 5 })), 'FORMAT_CLASSIFICATION_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(await classify({ formatClass: 'annex_v_7', statedOn: '2026-12-01' })), 'FORMAT_CLASSIFICATION_FIELD_INVALID');
  const kinds = await call('/v2/packaging/PKG-B/format-classifications?formatClass=annex_v_2_fresh_fruit_vegetables_unprocessed');
  assert.equal(kinds.body.items.length, 1);

  const derogate = (body, as = 'compliance_manager') => call('/v2/packaging/PKG-B/format-derogations', { method: 'POST', as, body });
  const noMarket = await derogate({ countryCode: 'ES', derogationKind: 'art_25_2_maintained_restriction', annexVRow: 1 });
  assert.equal(noMarket.status, 422);
  assert.equal(codeOf(noMarket), 'FORMAT_DEROGATION_MARKET_MISMATCH');
  const maintained = await derogate({ countryCode: 'DE', derogationKind: 'art_25_2_maintained_restriction', annexVRow: 1, instrumentAdoptedOn: '2024-12-31' });
  assert.equal(maintained.status, 201, JSON.stringify(maintained.body));
  assert.equal(maintained.body.derogationEffect, 'national_restriction', 'computed by the database');
  assert.equal(codeOf(await derogate({ countryCode: 'DE', derogationKind: 'art_25_2_maintained_restriction', annexVRow: 2, instrumentAdoptedOn: '2025-01-01' })), 'FORMAT_DEROGATION_ADOPTED_AFTER_CUTOFF');
  assert.equal(codeOf(await derogate({ countryCode: 'DE', derogationKind: 'art_25_4_micro_enterprise_allowance', annexVRow: 2, microEnterpriseOperatorId: operators.importer })), 'FORMAT_DEROGATION_ROW_KIND_MISMATCH');
  assert.equal(codeOf(await derogate({ countryCode: 'DE', derogationKind: 'art_25_4_micro_enterprise_allowance', annexVRow: 3 })), 'FORMAT_DEROGATION_FIELD_REQUIRED');
  const allowance = await derogate({ countryCode: 'DE', derogationKind: 'art_25_4_micro_enterprise_allowance', annexVRow: 3, microEnterpriseOperatorId: operators.importer, technicallyInfeasibleToAvoid: true });
  assert.equal(allowance.status, 201, JSON.stringify(allowance.body));
  assert.equal(allowance.body.derogationEffect, 'placing_on_market_permitted');
  assert.equal(allowance.body.technicallyInfeasibleToAccessReuseInfrastructure, null);
  const exemptions = ['avoid_water_loss', 'avoid_oxidation'];
  for (const exemptionReason of exemptions) {
    const stated = await derogate({ countryCode: 'DE', derogationKind: 'annex_v_point_2_exemption', annexVRow: 2, exemptionReason });
    assert.equal(stated.status, 201, JSON.stringify(stated.body));
  }
  const duplicateExemption = await derogate({ countryCode: 'DE', derogationKind: 'annex_v_point_2_exemption', annexVRow: 2, exemptionReason: 'avoid_oxidation' });
  assert.equal(duplicateExemption.status, 409);
  assert.equal(codeOf(duplicateExemption), 'FORMAT_DEROGATION_ALREADY_RECORDED');
  assert.equal(codeOf(await derogate({ countryCode: 'DE', derogationKind: 'annex_v_point_2_exemption', annexVRow: 2 })), 'FORMAT_DEROGATION_FIELD_REQUIRED');
  assert.equal(codeOf(await derogate({ countryCode: 'DE', derogationKind: 'art_25_2_maintained_restriction', annexVRow: 1, derogationEffect: 'placing_on_market_permitted' })), 'FORMAT_DEROGATION_FIELD_UNKNOWN');
  assert.equal(codeOf(await derogate({ countryCode: 'DE', derogationKind: 'art_25_2_maintained_restriction', annexVRow: 4, inForceFrom: '2026-02-01', inForceTo: '2026-01-01' })), 'FORMAT_DEROGATION_PERIOD_INVALID');
  // A correction keeps the country and the kind.
  assert.equal(codeOf(await derogate({ countryCode: 'DE', derogationKind: 'art_25_2_maintained_restriction', annexVRow: 1, supersedesId: allowance.body.id })), 'FORMAT_DEROGATION_SUPERSEDES_MISMATCH');
  const filtered = await call('/v2/packaging/PKG-B/format-derogations?derogationKind=annex_v_point_2_exemption');
  assert.equal(filtered.body.items.length, 2);
  assert.equal((await derogate({ countryCode: 'DE', derogationKind: 'art_25_2_maintained_restriction', annexVRow: 5 }, 'packaging_editor')).status, 404, 'a packaging editor does not state a Member State derogation');
});

// ---------------------------------------------------------------------------------------------------
// Texts, audit, privileges

test('the refusal is localised in Polish and German, and the field name is carried unchanged', async () => {
  for (const [locale, fragment] of [['pl', /Brakuje pola „substanceName”/u], ['de', /Das Feld „substanceName” fehlt/u], ['en', /Field "substanceName" is missing/u]]) {
    const response = await fetch(`${baseUrl}/v2/packaging/PKG-A/substances-assessments/${context.assessmentId}/items`, {
      method: 'POST',
      headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'accept-language': locale },
      body: '{}',
    });
    const body = await response.json();
    assert.equal(response.status, 422);
    assert.match(body.message ?? body.error?.message ?? '', fragment, locale);
  }
});

test('the audit chain carries the recording and the correction of every register, without the free text the operator typed', async () => {
  const actions = [
    'packaging.deemed_manufacturer_fact_recorded', 'economic_operator.micro_enterprise_statement_recorded', 'economic_operator.micro_enterprise_statement_corrected',
    'reuse_system.recorded', 'reuse_system.corrected', 'packaging.reuse_declaration_recorded', 'packaging.reuse_declaration_corrected',
    'packaging.reuse_condition_recorded', 'packaging.reuse_condition_corrected', 'packaging.epr_reference_recorded', 'packaging.epr_reference_corrected',
    'packaging.substances_assessment_recorded', 'packaging.substances_assessment_corrected', 'packaging.substance_of_concern_recorded', 'packaging.substance_of_concern_corrected',
    'packaging.format_classification_recorded', 'packaging.format_classification_corrected', 'packaging.format_derogation_recorded', 'packaging.format_derogation_corrected',
    'packaging.deemed_manufacturer_fact_corrected', 'packaging.substance_facts_recorded', 'packaging.custody_recorded',
  ];
  const rows = (await admin('SELECT action, payload FROM audit_events WHERE action = ANY($1::text[])', [actions])).rows;
  const seen = new Set(rows.map((row) => row.action));
  for (const action of actions) assert.ok(seen.has(action), `${action} was not written`);
  const text = JSON.stringify(rows.map((row) => row.payload));
  for (const typed of ['Re-sealed', 'Supplier asked for a substitute', 'Crates return', 'Register extract', 'Formaldehyde', 'Lead compound', 'Decree (fictional)', 'EPR-DE-0001', 'Fictional deposit scheme', 'paper']) {
    assert.ok(!text.includes(typed), `the audit payload must not carry the free text "${typed}"`);
  }
  for (const row of rows.filter((entry) => entry.action.endsWith('_corrected') && entry.action !== 'packaging.substance_facts_recorded')) {
    assert.match(row.payload.supersedesId, /^[0-9a-f-]{36}$/u, `${row.action} names what it replaces`);
  }
  for (const row of rows.filter((entry) => entry.action.endsWith('_recorded') && entry.action.includes('.') && entry.action !== 'packaging.substance_facts_recorded' && entry.action !== 'packaging.custody_recorded')) {
    assert.equal(row.payload.supersedesId, null, `${row.action} is an original`);
  }
  const verified = await call('/v2/audit/verify', { as: 'read_only_auditor' });
  assert.equal(verified.body.valid, true);
});

test('the runtime role cannot update or delete any of the ten registers', async () => {
  const tables = ['deemed_manufacturer_facts', 'operator_micro_enterprise_statements', 'reuse_systems', 'packaging_reuse_declarations', 'packaging_reuse_conditions',
    'packaging_epr_references', 'substances_of_concern_assessments', 'substances_of_concern_assessment_items', 'packaging_format_classifications', 'packaging_format_derogations'];
  for (const table of tables) {
    const held = (await admin(
      `SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) AS held FROM information_schema.table_privileges WHERE grantee = 'openppwr_app' AND table_name = $1`, [table],
    )).rows[0].held;
    assert.equal(held, 'INSERT,SELECT', table);
    assert.ok((await admin(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n > 0, `${table} holds rows written through the API`);
  }
});
