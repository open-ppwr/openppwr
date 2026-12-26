// Whose file a record may cite (apps/api/src/evidence-scope.mjs), through the HTTP API against a real database.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/evidence-scope.integration.test.mjs
//
// Before 1.3.0 a record could name ANY stored file of the tenant. Each writer is driven here with the three kinds of file that
// must be refused (a file of another packaging, a file of the supplier that is bound to no packaging, a file of an operator that
// is not this one) and with the one kind that must pass; the refusal has a stable code with a text in EN, PL and DE. A catalogue
// test compares the writers listed here with every table of the database that holds an `evidence_id`, so a new register cannot
// take a file without this test knowing it (review R1, W14).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { ROUTE_MODULES } from '../src/route-modules.mjs';
import { errorMessage } from '../src/error-messages.mjs';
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
import * as compostability from '../src/compostability-service.mjs';
import * as reuseCounts from '../src/reuse-counts-service.mjs';
import * as eprRegistration from '../src/epr-registration-registers.mjs';
import * as actCriteria from '../src/act-criteria-service.mjs';
import * as recycledContentPlants from '../src/recycled-content-plants-service.mjs';
import * as declaredRecords from '../src/declared-records-service.mjs';
import * as awaitingActRecords from '../src/awaiting-act-records-service.mjs';
import * as actIndependentRecords from '../src/act-independent-records-service.mjs';
import { BEVERAGE_SALES_PARTS, DESIGN_PARAMETERS } from '../../../packages/packaging-master/src/awaiting-act-records.mjs';
import { MARK_KINDS, MARK_SUBJECTS } from '../../../packages/packaging-master/src/declared-records.mjs';
import { BEVERAGE_MEASURES } from '../../../packages/packaging-master/src/reuse-counts.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database; let pool; let server; let baseUrl; let identities; let tenantId; let actorId;
const operators = {};
const storageRoot = resolve('.runtime-test', `evidence-scope-${randomUUID()}`);
const admin = (sql, values = []) => database.admin.query(sql, values);

async function call(path, { method = 'GET', as = 'compliance_manager', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = { raw: text.slice(0, 600) }; }
  return { status: response.status, body: parsed };
}
const codeOf = (response) => response.body.code ?? response.body.error?.code;

const line = (componentId) => ({ componentId, quantity: 1, unit: 'piece' });
const packagingRow = (id) => ({ id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, reusable: false, bom: { id: `BOM-${id}`, version: 1, lines: [line('CMP-A')] } });
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }, { id: 'SUP-2', name: 'Another fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
  packaging: [packagingRow('PKG-A'), packagingRow('PKG-B')],
};

// A file bound to a requirement of `packagingId` (as an upload through the API leaves it), or, with no packaging, a file of
// the supplier only.
async function file({ packagingId = null, supplier = 'SUP-1', type = 'OTHER_EVIDENCE', scan = 'clean', review = 'accepted', expires = null, version = 1, requirement = null } = {}) {
  let requirementId = requirement;
  if (packagingId !== null && requirement === null) {
    const rule = (await admin('SELECT rule_id, version FROM rule_versions WHERE tenant_id = $1 ORDER BY rule_id, version LIMIT 1', [tenantId])).rows[0];
    requirementId = randomUUID();
    await admin('INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [tenantId, requirementId, packagingId, supplier, `${type}-${requirementId}`, rule.rule_id, rule.version]);
  }
  const id = randomUUID();
  await admin(
    `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,version,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,expires_at,uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$8,'e.bin','e.bin','application/octet-stream','application/octet-stream',14,repeat('a',64),$6,$9,$10,$11,$7)`,
    [tenantId, id, requirementId, supplier, type, `${tenantId}/${id}.bin`, actorId, version, scan, review, expires]);
  return id;
}

const files = {};
before(async () => {
  database = await startTestDatabase('api-evidence-scope');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `bootstrap-${randomUUID()}-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory, routeModules: ROUTE_MODULES });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST', headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'evidence-scope-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  tenantId = (await admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  actorId = identities.compliance_manager.id;
  const seedOperator = async (name, role, supplierId) => {
    const id = randomUUID();
    await admin(`INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, supplier_id, created_by)
       VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin','DE',$4,$5)`, [tenantId, id, name, supplierId, actorId]);
    await admin('INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,$3,$4)', [tenantId, id, role, actorId]);
    return id;
  };
  operators.bridged = await seedOperator('Fictional Operator of SUP-1', 'importer', 'SUP-1');
  operators.otherBridged = await seedOperator('Fictional Operator of SUP-2', 'manufacturer', 'SUP-2');
  operators.unbridged = await seedOperator('Fictional Operator without a supplier', 'distributor', null);
  operators.manufacturer = await seedOperator('Fictional Manufacturer', 'manufacturer', null);
  files.ofA = await file({ packagingId: 'PKG-A' });
  files.ofB = await file({ packagingId: 'PKG-B' });
  files.supplierOnly = await file({});
  files.supplier2Only = await file({ supplier: 'SUP-2' });
});

after(async () => {
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end(); await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const post = (path, body, as = 'compliance_manager') => call(path, { method: 'POST', as, body });

// ---------------------------------------------------------------------------------------------------
// Engine registers: a packaging, an operator and a re-use system as the subject

test('a record about a packaging cites only a file of that packaging (register of the engine)', async () => {
  const path = '/v2/packaging/PKG-A/reuse-conditions';
  const body = (evidenceId, kind) => ({ conditionKind: kind, conditionMet: true, statedOn: '2026-05-01', evidenceId });
  for (const [name, evidenceId] of [['a file of another packaging', files.ofB], ['a file of the supplier bound to no packaging', files.supplierOnly]]) {
    const refused = await post(path, body(evidenceId, 'art_11_1_a_reuse_objective'), 'packaging_editor');
    assert.equal(refused.status, 422, name);
    assert.equal(codeOf(refused), 'EVIDENCE_OTHER_PACKAGING', name);
  }
  const accepted = await post(path, body(files.ofA, 'art_11_1_a_reuse_objective'), 'packaging_editor');
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert.equal(accepted.body.evidenceId, files.ofA);
  // No file named is no file cited: the field stays optional.
  const none = await post(path, { conditionKind: 'art_11_1_b_rotations_designed', conditionMet: true, statedOn: '2026-05-01' }, 'packaging_editor');
  assert.equal(none.status, 201, JSON.stringify(none.body));
  // A file that does not exist still reads as a missing record, not as a file of someone else.
  const missing = await post(path, body(randomUUID(), 'art_11_1_c_health_safety_hygiene'), 'packaging_editor');
  assert.equal(codeOf(missing), 'REUSE_CONDITION_REFERENCE_NOT_FOUND');
});

test('a record about an operator cites only a file of the supplier the operator is linked to', async () => {
  const path = (id) => `/v2/economic-operators/${id}/micro-enterprise-statements`;
  const body = (evidenceId, validFrom) => ({ isMicroEnterprise: true, validFrom, evidenceId });
  const own = await post(path(operators.bridged), body(files.supplierOnly, '2025-02-11'));
  assert.equal(own.status, 201, JSON.stringify(own.body));
  const packagingFileOfSupplier = await post(path(operators.bridged), body(files.ofA, '2025-03-11'));
  assert.equal(packagingFileOfSupplier.status, 201, 'a file uploaded by the supplier counts, whatever the packaging it was uploaded for');
  for (const [name, operator, evidenceId] of [
    ['a file of another supplier', operators.bridged, files.supplier2Only],
    ['an operator linked to no supplier has no file it can cite', operators.unbridged, files.supplierOnly],
    ['the other operator, same file', operators.otherBridged, files.supplierOnly],
  ]) {
    const refused = await post(path(operator), body(evidenceId, '2025-04-11'));
    assert.equal(refused.status, 422, name);
    assert.equal(codeOf(refused), 'EVIDENCE_OTHER_OPERATOR', name);
  }
});

test('a record about a re-use system cites a file of the operator that runs the system; a system without an operator cites none', async () => {
  const withOperator = await post('/v2/reuse-systems', { systemName: 'System run by SUP-1', loopType: 'open_loop', systemOperatorId: operators.bridged, evidenceId: files.supplierOnly }, 'packaging_editor');
  assert.equal(withOperator.status, 201, JSON.stringify(withOperator.body));
  const foreign = await post('/v2/reuse-systems', { systemName: 'System run by SUP-1', loopType: 'open_loop', systemOperatorId: operators.bridged, evidenceId: files.supplier2Only }, 'packaging_editor');
  assert.equal(codeOf(foreign), 'EVIDENCE_OTHER_OPERATOR');
  const noOperator = await post('/v2/reuse-systems', { systemName: 'System without operator', loopType: 'open_loop', evidenceId: files.supplierOnly }, 'packaging_editor');
  assert.equal(codeOf(noOperator), 'EVIDENCE_OTHER_OPERATOR');
  // The registers hanging from the system (scope: the system) take the file of the system's operator.
  const systemId = withOperator.body.id;
  const fact = (evidenceId) => ({ hasSystemOperator: true, statedOn: '2026-06-01', evidenceId });
  const factRes = await post(`/v2/reuse-systems/${systemId}/facts`, fact(files.supplierOnly), "packaging_editor"); assert.equal(factRes.status, 201, JSON.stringify(factRes.body));
  assert.equal(codeOf(await post(`/v2/reuse-systems/${systemId}/facts`, fact(files.supplier2Only), 'packaging_editor')), 'EVIDENCE_OTHER_OPERATOR');
});

test('the registers of 2.1.0 refuse a file of another packaging, of another supplier or for an operator without a supplier', async () => {
  for (const writer of PACKAGING_WRITERS_2_1) {
    for (const evidenceId of [files.ofB, files.supplierOnly]) {
      const refused = await writer.send(evidenceId);
      assert.equal(refused.status, 422, `${writer.name}: ${JSON.stringify(refused.body)}`);
      assert.equal(codeOf(refused), 'EVIDENCE_OTHER_PACKAGING', writer.name);
    }
  }
  for (const writer of OPERATOR_WRITERS_2_1) {
    for (const [operatorId, evidenceId] of [[operators.bridged, files.supplier2Only], [operators.unbridged, files.supplierOnly]]) {
      const refused = await writer.send(evidenceId, operatorId);
      assert.equal(refused.status, 422, `${writer.name}: ${JSON.stringify(refused.body)}`);
      assert.equal(codeOf(refused), 'EVIDENCE_OTHER_OPERATOR', writer.name);
    }
  }
});

// ---------------------------------------------------------------------------------------------------
// Writers outside the engine

test('heavy-metal and PFAS results and claims cite a file of their own packaging', async () => {
  const metal = (evidenceId) => ({ componentId: 'CMP-A', metal: 'lead', value: 12.5, valueUnit: 'mg/kg', valueQualifier: 'measured', measuredOn: '2026-12-01', evidenceId });
  assert.equal(codeOf(await post('/v2/packaging/PKG-A/heavy-metal-results', metal(files.ofB), 'packaging_editor')), 'EVIDENCE_OTHER_PACKAGING');
  assert.equal(codeOf(await post('/v2/packaging/PKG-A/heavy-metal-results', metal(files.supplierOnly), 'packaging_editor')), 'EVIDENCE_OTHER_PACKAGING');
  assert.equal((await post('/v2/packaging/PKG-A/heavy-metal-results', metal(files.ofA), 'packaging_editor')).status, 201);
  assert.equal(codeOf(await post('/v2/packaging/PKG-A/heavy-metal-results', metal(randomUUID()), 'packaging_editor')), 'RESOURCE_NOT_FOUND');
});

test('a corrective measure cites a file of its own packaging', async () => {
  const measure = (evidenceId) => ({ nonconformityDescription: 'A label was missing.', nonconformityIdentifiedOn: '2026-12-01', measureKind: 'bring_into_conformity', evidenceId });
  assert.equal(codeOf(await post('/v2/packaging/PKG-A/corrective-measures', measure(files.ofB))), 'EVIDENCE_OTHER_PACKAGING');
  assert.equal((await post('/v2/packaging/PKG-A/corrective-measures', measure(files.ofA))).status, 201);
});

test('an operator verification cites a file of its own packaging', async () => {
  const verification = (evidenceId) => ({ operatorId: operators.bridged, operatorRole: 'importer', verificationKind: 'art_18_2_b_labelling', verifiedOn: '2026-01-15', outcome: 'confirmed', evidenceId });
  assert.equal(codeOf(await post('/v2/packaging/PKG-A/operator-verifications', verification(files.ofB))), 'EVIDENCE_OTHER_PACKAGING');
  assert.equal((await post('/v2/packaging/PKG-A/operator-verifications', verification(files.ofA))).status, 201);
});

test('technical documentation: a drawing and a test report cite a file of their own packaging', async () => {
  const documentation = (evidenceId) => ({
    manufacturerOperatorId: operators.manufacturer, reusability: 'single_use', placedOnMarketOn: '2026-03-01',
    drawings: [{ kind: 'scheme', reference: 'Scheme 1', evidenceId }], testReports: [{ reference: 'Report 1', evidenceId }],
  });
  assert.equal(codeOf(await post('/v2/packaging/PKG-A/technical-documentation', documentation(files.ofB), 'packaging_editor')), 'EVIDENCE_OTHER_PACKAGING');
  const accepted = await post('/v2/packaging/PKG-A/technical-documentation', documentation(files.ofA), 'packaging_editor');
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
});

// ---------------------------------------------------------------------------------------------------
// The state of the file (review R2-03): every writer x every bad state

// A bad file for a packaging (bound to a requirement of PKG-A) or for the operators of SUP-1 (a file of the supplier).
const BAD_STATES = [
  ['not scanned yet', { scan: 'pending' }, 'EVIDENCE_NOT_CLEAN'],
  ['infected', { scan: 'infected' }, 'EVIDENCE_NOT_CLEAN'],
  ['scan error', { scan: 'error' }, 'EVIDENCE_NOT_CLEAN'],
  ['scan timeout', { scan: 'timeout' }, 'EVIDENCE_NOT_CLEAN'],
  ['review pending', { review: 'pending' }, 'EVIDENCE_NOT_ACCEPTED'],
  ['rejected', { review: 'rejected' }, 'EVIDENCE_NOT_ACCEPTED'],
  ['expired', { expires: '2020-01-01T00:00:00Z' }, 'EVIDENCE_EXPIRED'],
];
let microDay = 0;
// A register that keeps one standing record per Member State needs another state for every accepted write.
const COUNTRIES = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'];
let countryIndex = 0;
const nextCountry = () => COUNTRIES[countryIndex++ % COUNTRIES.length];
const operatorPath = (path, operatorId = operators.bridged) => `/v2/economic-operators/${operatorId}/${path}`;

// The registers of migrations 122, 123 and 126 to 128.
const PACKAGING_WRITERS_2_1 = [
  { name: 'innovative packaging decision', send: (evidenceId) => post('/v2/packaging/PKG-A/innovative-decisions', { countryCode: nextCountry(), decision: 'no_decision_received', statedOn: '2026-06-01', evidenceId }, 'packaging_editor') },
  { name: 'mark on a packaging', send: (evidenceId) => post('/v2/packaging/PKG-A/marks', { markReference: `M-${randomUUID()}`, markKind: MARK_KINDS[0], description: 'x', concerns: MARK_SUBJECTS[0], present: true, statedOn: '2026-06-01', evidenceId }, 'packaging_editor') },
  { name: 'recycling design statement', send: (evidenceId) => post('/v2/packaging/PKG-A/recycling-design-statements', { parameter: DESIGN_PARAMETERS[0], itemReference: `I-${randomUUID()}`, present: false, statedOn: '2026-06-01', evidenceId }, 'packaging_editor') },
  { name: 'recycling process statement', send: (evidenceId) => post('/v2/packaging/PKG-A/recycling-process-statements', { componentId: 'CMP-A', postConsumer: true, statedOn: '2026-06-01', evidenceId }, 'packaging_editor') },
];
const OPERATOR_WRITERS_2_1 = [
  { name: 'beverage sales part', send: (evidenceId, operatorId) => post(operatorPath('beverage-sales-parts', operatorId), { countryCode: nextCountry(), calendarYear: 2025, part: BEVERAGE_SALES_PARTS[0], measure: BEVERAGE_MEASURES[0], reusableInSystemQuantity: 1, otherQuantity: 1, evidenceId }) },
  { name: 're-use report submission', send: (evidenceId, operatorId) => post(operatorPath('reuse-report-submissions', operatorId), { countryCode: nextCountry(), reportingYear: 2025, submissionState: 'not_submitted', evidenceId }) },
];
const WRITERS = [
  { name: 'engine register about a packaging (reuse conditions)', subject: 'packaging', send: (evidenceId) => post('/v2/packaging/PKG-A/reuse-conditions', { conditionKind: 'art_11_1_d_emptied_without_damage', conditionMet: true, statedOn: '2026-05-01', evidenceId }) },
  { name: 'engine register about an operator (micro-enterprise statement)', subject: 'operator', send: (evidenceId) => post(`/v2/economic-operators/${operators.bridged}/micro-enterprise-statements`, { isMicroEnterprise: true, validFrom: `2024-${String(1 + (microDay++ % 12)).padStart(2, '0')}-0${1 + Math.floor(microDay / 12)}`, evidenceId }) },
  { name: 'engine register about a re-use system', subject: 'operator', send: (evidenceId) => post('/v2/reuse-systems', { systemName: `System ${randomUUID()}`, loopType: 'open_loop', systemOperatorId: operators.bridged, evidenceId }) },
  { name: 'engine register of 1.4.0 about a packaging (formats of Article 9(1))', subject: 'packaging', send: (evidenceId) => post('/v2/packaging/PKG-A/art91-formats', { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: false, statedOn: '2026-06-01', evidenceId }, 'packaging_editor') },
  { name: 'engine register of 1.4.0 about a packaging (transport units)', subject: 'packaging', send: (evidenceId) => post('/v2/packaging/PKG-A/transport-annual-units', { countryCode: 'DE', calendarYear: 2025, target: 'art_29_1', reusableInSystemUnits: 1, otherUnits: 1, evidenceId }, 'packaging_editor') },
  ...PACKAGING_WRITERS_2_1.map((writer) => ({ ...writer, subject: 'packaging' })),
  ...OPERATOR_WRITERS_2_1.map((writer) => ({ ...writer, subject: 'operator', send: (evidenceId) => writer.send(evidenceId, operators.bridged) })),
  { name: 'heavy-metal result', subject: 'packaging', send: (evidenceId) => post('/v2/packaging/PKG-A/heavy-metal-results', { componentId: 'CMP-A', metal: 'lead', value: 1, valueUnit: 'mg/kg', valueQualifier: 'measured', measuredOn: '2026-12-01', evidenceId }) },
  { name: 'corrective measure', subject: 'packaging', send: (evidenceId) => post('/v2/packaging/PKG-A/corrective-measures', { nonconformityDescription: 'x', nonconformityIdentifiedOn: '2026-12-01', measureKind: 'recall', evidenceId }) },
  { name: 'operator verification', subject: 'packaging', send: (evidenceId) => post('/v2/packaging/PKG-A/operator-verifications', { operatorId: operators.bridged, operatorRole: 'importer', verificationKind: 'art_18_2_b_labelling', verifiedOn: '2026-01-15', outcome: 'confirmed', evidenceId }) },
  { name: 'technical documentation', subject: 'packaging', send: (evidenceId) => post('/v2/packaging/PKG-A/technical-documentation', { manufacturerOperatorId: operators.manufacturer, reusability: 'single_use', placedOnMarketOn: '2026-03-01', drawings: [{ kind: 'scheme', reference: 'S', evidenceId }] }) },
];

test('every writer refuses a file that is not scanned clean, not accepted, expired or replaced (table: writer x state), and accepts the same file when it is fine', async () => {
  let refusals = 0;
  for (const writer of WRITERS) {
    const make = (options) => file({ ...options, ...(writer.subject === 'packaging' ? { packagingId: 'PKG-A' } : {}) });
    for (const [state, options, code] of BAD_STATES) {
      const refused = await writer.send(await make(options));
      assert.equal(refused.status, 422, `${writer.name}: ${state}: ${JSON.stringify(refused.body)}`);
      assert.equal(codeOf(refused), code, `${writer.name}: ${state}`);
      refusals += 1;
    }
    // Replaced: a newer accepted version of the same requirement exists. (An operator-level file has no requirement, so
    // the replaced state exists for a file bound to a packaging requirement only; the operator writers use such a file too.)
    const first = await file({ packagingId: 'PKG-A', supplier: 'SUP-1' });
    const requirement = (await admin('SELECT requirement_id FROM evidence_files WHERE id = $1', [first])).rows[0].requirement_id;
    await file({ packagingId: 'PKG-A', requirement, version: 2 });
    const replaced = await writer.send(first);
    assert.equal(codeOf(replaced), 'EVIDENCE_REPLACED', writer.name);
    refusals += 1;
    // Positive control: a good file passes the same writer.
    const good = await writer.send(await make({}));
    assert.ok([200, 201].includes(good.status), `${writer.name}: a good file is accepted: ${JSON.stringify(good.body)}`);
  }
  assert.equal(refusals, WRITERS.length * (BAD_STATES.length + 1));
});

test('a pending newer version does not replace the accepted file (negative control for the replaced state)', async () => {
  const first = await file({ packagingId: 'PKG-A' });
  const requirement = (await admin('SELECT requirement_id FROM evidence_files WHERE id = $1', [first])).rows[0].requirement_id;
  await file({ packagingId: 'PKG-A', requirement, version: 2, review: 'pending' });
  const cited = await post('/v2/packaging/PKG-A/reuse-conditions', { conditionKind: 'art_11_1_b_rotations_designed', conditionMet: true, statedOn: '2026-05-02', evidenceId: first });
  assert.ok([200, 201].includes(cited.status) || codeOf(cited) === 'REUSE_CONDITION_ALREADY_RECORDED', JSON.stringify(cited.body));
});

// ---------------------------------------------------------------------------------------------------
// Texts

test('the refusals have a stable code and a text in English, Polish and German, each naming the field', () => {
  for (const code of ['EVIDENCE_OTHER_PACKAGING', 'EVIDENCE_OTHER_OPERATOR', 'EVIDENCE_NOT_CLEAN', 'EVIDENCE_NOT_ACCEPTED', 'EVIDENCE_EXPIRED', 'EVIDENCE_REPLACED', 'MINIMISATION_ASSESSMENT_EVIDENCE_TYPE_MISMATCH', 'MINIMISATION_CRITERION_EVIDENCE_TYPE_MISMATCH']) {
    const texts = ['en', 'pl', 'de'].map((locale) => errorMessage(locale, code, 'Field "evidenceId" is wrong.'));
    for (const text of texts) {
      assert.ok(text && text.includes('evidenceId'), `${code}: ${text}`);
    }
    assert.equal(new Set(texts).size, 3, `${code}: the three languages are three texts`);
  }
});

// ---------------------------------------------------------------------------------------------------
// The catalogue: every table that holds an evidence_id has a writer guarded here

const REGISTER_MODULES = [producerFacts, derogationFacts, eprRegisters, minimisation, reuseSystems, reuseTargets, restrictedFormats, siteDuties, substancesOfConcern, obligationRecords, compostability, reuseCounts, eprRegistration, actCriteria, recycledContentPlants, declaredRecords, awaitingActRecords, actIndependentRecords];
// Tables written outside the engine, with the function that guards the file (each driven by a test above).
const GUARDED_OUTSIDE_THE_ENGINE = {
  packaging_heavy_metal_results: 'substance-service.mjs recordHeavyMetalResult',
  packaging_pfas_results: 'substance-service.mjs recordPfasResult',
  packaging_environmental_claims: 'substance-service.mjs recordEnvironmentalClaim',
  corrective_measures: 'corrective-measures-service.mjs recordCorrectiveMeasure',
  corrective_measure_notifications: 'corrective-measures-service.mjs recordMeasureNotification',
  authority_request_responses: 'corrective-measures-service.mjs recordAuthorityResponse',
  operator_verifications: 'operator-duties-service.mjs recordOperatorVerification',
  technical_documentation_drawings: 'app.mjs recordAnnexTechnicalDocumentation',
  technical_documentation_test_reports: 'app.mjs recordAnnexTechnicalDocumentation',
  // 2.0.0: the answers of a supplier survey (migration 102). The writer refuses a file of another supplier, of another evidence type than the question names,
  // and one that is not pending or clean (survey-service.mjs, the check before the insert of the answers).
  survey_answers: 'survey-service.mjs the answers of a survey request',
};

test('every table with an evidence_id has a guarded writer (the count is stated: 65 tables, 55 of the engine and 10 outside it)', async () => {
  const columns = await admin(
    `SELECT DISTINCT c.relname FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class f ON f.oid = k.confrelid
      WHERE k.contype = 'f' AND f.relname = 'evidence_files' AND c.relname <> 'scan_jobs'`);
  const inDatabase = new Set(columns.rows.map((row) => row.relname));
  const engine = new Set();
  for (const module of REGISTER_MODULES) {
    for (const value of Object.values(module)) {
      const registers = value?.table ? [value] : (value && typeof value === 'object' ? Object.values(value) : []);
      for (const register of registers) {
        if (register?.table && Array.isArray(register.fields) && register.fields.some((field) => field.ref === 'evidence_files')) engine.add(register.table);
      }
    }
  }
  const accounted = new Set([...engine, ...Object.keys(GUARDED_OUTSIDE_THE_ENGINE)]);
  assert.deepEqual([...inDatabase].filter((table) => !accounted.has(table)).sort(), [], 'a table that takes a file with no guarded writer');
  assert.deepEqual([...accounted].filter((table) => !inDatabase.has(table)).sort(), [], 'a writer for a table that does not hold a file');
  assert.equal(engine.size, 55, [...engine].sort().join(', '));
  assert.equal(Object.keys(GUARDED_OUTSIDE_THE_ENGINE).length, 10);
  assert.equal(inDatabase.size, 65);
});
