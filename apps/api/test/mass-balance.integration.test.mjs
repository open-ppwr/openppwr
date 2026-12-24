// The mass balance, end to end: import, rule, assessment, gap.
//
// The function this exercises used to return `variance: 0` written into the source and had no parameter for
// a declared mass. It shipped in 1.0.0 as a control that always answered "consistent", and was harmless only
// because nothing called it. These tests hold the three states it now has — and the third one is the point:
// a packaging whose mass is unknown must come out UNKNOWN with a gap, never PASS.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { catalogueV2, importCatalog, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let client;
let assessor;
const storageRoot = resolve('.runtime-test', `mass-balance-${randomUUID()}`);

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

function auth(role) {
  return { authorization: `Bearer ${identities[role].token}`, 'content-type': 'application/json' };
}

const bom = (id, lines) => ({ id, version: 1, lines });
const piece = (componentId, quantity = 1) => ({ componentId, quantity, unit: 'piece' });

// Three packaging records, one per state the balance can reach. Deliberately not the ACME demonstration
// set: that set states no mass, so it exercises exactly one of the three.
const payload = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: [
    { id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 },
    { id: 'CMP-B', name: 'Lid', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 6 },
  ],
  packaging: [
    // 2 x 10 g + 6 g = 26 g, declared 26 g.
    { id: 'PKG-BALANCED', name: 'Balanced', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 40, mass: { value: 26, unit: 'g' }, bom: bom('BOM-BALANCED', [piece('CMP-A', 2), piece('CMP-B')]) },
    // The same bill of materials, declared 20 g: a 6 g discrepancy, far beyond 0.5%.
    { id: 'PKG-OFF', name: 'Out of tolerance', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 40, mass: { value: 20, unit: 'g' }, bom: bom('BOM-OFF', [piece('CMP-A', 2), piece('CMP-B')]) },
    // No mass stated at all.
    { id: 'PKG-UNWEIGHED', name: 'Unweighed', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 40, bom: bom('BOM-UNWEIGHED', [piece('CMP-A', 2), piece('CMP-B')]) },
    // Declared in kilograms: 0.026 kg is the same packaging as the first one, stated in the unit the
    // operator's own document uses.
    { id: 'PKG-KG', name: 'Declared in kilograms', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 40, mass: { value: 0.026, unit: 'kg' }, bom: bom('BOM-KG', [piece('CMP-A', 2), piece('CMP-B')]) },
  ],
};

const massBalanceRule = {
  schemaVersion: 'rule-package-1',
  packageId: 'data-quality',
  packageVersion: '2026.09.1',
  issuer: 'OpenPPWR integration test',
  issuedAt: '2026-09-14T00:00:00.000Z',
  jurisdiction: 'EU',
  rules: [{
    ruleId: 'DATA-MASS-BALANCE',
    version: '1.0.0',
    sourceReference: 'Data quality check defined by this deployment; not a regulatory requirement',
    // A mass balance is not a PPWR obligation. The article named here is the one the check exists to serve —
    // a recycled-content share must not be computed from a bill of materials that does not describe the
    // packaging it is attached to — and the rule says so in its own source reference.
    legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 7' },
    publicationDate: '2026-09-14',
    effectiveFrom: '2026-01-01',
    lifecycleStatus: 'approved',
    reviewerStatus: 'internal_data_quality_check',
    requiredInputs: ['derived.massBalanceVarianceRatio'],
    requiredEvidence: [],
    applicability: { countries: [], packagingTypes: ['sales'] },
    checks: [{ id: 'mass-balance', input: 'derived.massBalanceVarianceRatio', operator: 'lte', value: 0.005, explanationKey: 'assessment.mass_balance.within_tolerance' }],
  }],
};

before(async () => {
  database = await startTestDatabase('api-mass-balance');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const bootstrapSecret = randomUUID();
  const app = createApp({ pool, bootstrapToken: bootstrapSecret, storageRoot });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await jsonRequest('/v2/bootstrap', { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  identities = created.body.identities;
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  const imported = await jsonRequest('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers: { ...auth('packaging_editor'), 'idempotency-key': 'mass-balance-catalog' }, body: JSON.stringify(catalogueV2(payload)) });
  assert.equal(imported.response.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.status, 'accepted');
  // The rule of this file applies to `packaging_type = sales`, a legacy column the /v2 import no longer writes; it is set the way a database upgraded from 1.4.0 carries it.
  await database.admin.query("UPDATE packaging SET packaging_type = 'sales', recycled_content_pct = 40");
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(massBalanceRule) });
  assert.equal(loaded.response.status, 201, JSON.stringify(loaded.body));
});

after(async () => {
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

async function outcomes() {
  // The run is a job of the assessor; the trace of a result is read from the list of assessments (`explanationJson`), where v1 put it in the answer of the run.
  const run = await runAssessment(client, assessor);
  assert.equal(run.status, 201, JSON.stringify(run.body));
  const listed = await client.send('/v2/assessments?current=true&limit=200', { as: 'compliance_manager' });
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  return new Map(listed.body.items.filter((result) => result.ruleId === 'DATA-MASS-BALANCE').map((result) => [result.packagingId, { ...result, trace: JSON.parse(result.explanationJson) }]));
}

test('a mass stated in kilograms is stored in grams, with the operator unit kept beside it', async () => {
  const stored = await database.admin.query("SELECT id, mass_g, mass_source_unit FROM packaging WHERE id IN ('PKG-KG','PKG-BALANCED','PKG-UNWEIGHED') ORDER BY id");
  const byId = new Map(stored.rows.map((row) => [row.id, row]));
  assert.equal(Number(byId.get('PKG-KG').mass_g), 26);
  assert.equal(byId.get('PKG-KG').mass_source_unit, 'kg', 'the figure must stay checkable against the document it came from');
  assert.equal(Number(byId.get('PKG-BALANCED').mass_g), 26);
  assert.equal(byId.get('PKG-UNWEIGHED').mass_g, null, 'a mass that was not stated must be null, never zero');
});

test('the unit of a bill-of-materials line is stored rather than validated and discarded', async () => {
  const stored = await database.admin.query("SELECT quantity, quantity_unit, quantity_base, quantity_kind FROM bom_lines WHERE bom_id='BOM-BALANCED' ORDER BY component_id");
  assert.equal(stored.rows.length, 2);
  for (const row of stored.rows) {
    assert.equal(row.quantity_unit, 'piece');
    assert.equal(row.quantity_kind, 'count');
    assert.equal(Number(row.quantity_base), Number(row.quantity), 'pieces normalise to themselves');
  }
});

test('a bill of materials matching the declared mass passes', async () => {
  const result = (await outcomes()).get('PKG-BALANCED');
  assert.equal(result.outcome, 'PASS');
  assert.equal(result.trace[0].checkId, 'mass-balance');
  assert.equal(result.trace[0].actual, 0);
});

test('a mass stated in another unit is the same packaging, and passes identically', async () => {
  const result = (await outcomes()).get('PKG-KG');
  assert.equal(result.outcome, 'PASS');
});

test('a discrepancy beyond tolerance fails, and the trace carries the measured ratio', async () => {
  const result = (await outcomes()).get('PKG-OFF');
  assert.equal(result.outcome, 'FAIL');
  assert.equal(result.trace[0].passed, false);
  assert.equal(result.trace[0].actual, 0.3, '6 g against a declared 20 g');
});

test('an unweighed packaging is UNKNOWN, not PASS — the control this whole change exists for', async () => {
  // Zero would satisfy `0 <= 0.005` and report an unweighed packaging as balanced. Null reaches the
  // engine's missing-input branch before any comparison runs, so there is no path from absent data to a
  // passing verdict.
  const result = (await outcomes()).get('PKG-UNWEIGHED');
  assert.equal(result.outcome, 'UNKNOWN');
  assert.deepEqual(result.trace, [{ code: 'required_input_missing', field: 'derived.massBalanceVarianceRatio', passed: false }]);
});

test('the unknown and the failing packaging each raise their own gap under the balance rule', async () => {
  await outcomes();
  const gaps = await jsonRequest('/v2/gaps', { headers: auth('compliance_manager') });
  const balanceGaps = gaps.body.items.filter((gap) => gap.ruleId === 'DATA-MASS-BALANCE');
  const byPackaging = new Map(balanceGaps.map((gap) => [gap.packagingId, gap]));
  assert.equal(byPackaging.get('PKG-OFF')?.deduplicationKey, 'mass-balance');
  assert.equal(byPackaging.get('PKG-UNWEIGHED')?.deduplicationKey, 'derived.massBalanceVarianceRatio', 'missing data and a failed check are different findings and must not share a gap');
  assert.equal(byPackaging.has('PKG-BALANCED'), false);
  assert.equal(byPackaging.has('PKG-KG'), false);
});

test('the snapshot stored with the assessment records both sides of the balance', async () => {
  // `evaluateAssessment` compares and never calculates, so the snapshot has to carry the finished figures
  // for a dossier to be checkable years later without re-running the arithmetic.
  const stored = await database.admin.query("SELECT input_snapshot FROM assessments WHERE packaging_id='PKG-OFF' AND rule_id='DATA-MASS-BALANCE' ORDER BY evaluated_at DESC LIMIT 1");
  const snapshot = stored.rows[0].input_snapshot;
  assert.equal(snapshot.massGrams, 20);
  assert.equal(snapshot['bom.totalMassGrams'], 26);
  assert.equal(snapshot['derived.massBalanceVarianceGrams'], 6, 'the sign says whether a component is missing or surplus');
  assert.equal(snapshot['derived.massBalanceVarianceRatio'], 0.3);
});

test('an import stating a mass that cannot be read is rejected on shape, and nothing is written', async () => {
  const bad = { ...payload, packaging: [{ ...payload.packaging[0], id: 'PKG-BAD', bom: bom('BOM-BAD', [piece('CMP-A')]), mass: { value: -3, unit: 'g' } }] };
  const rejected = await importCatalog(client, bad, { key: `mass-invalid-${randomUUID()}` });
  // The rows of the run are flat in v2: `errors[]` of `{row, column, code}` (v1 nested them one level deeper).
  assert.equal(rejected.status, 422, 'a file with a rejected row is refused as a whole');
  assert.equal(rejected.body.status, 'rejected');
  assert.equal(rejected.body.errors.some((item) => item.code === 'PACKAGING_MASS_INVALID'), true);
  const written = await database.admin.query("SELECT id FROM packaging WHERE id='PKG-BAD'");
  assert.equal(written.rowCount, 0);
});

test('an unsupported quantity unit is rejected, and a supported one that is not a piece is accepted', async () => {
  const unsupported = { ...payload, packaging: [{ ...payload.packaging[0], id: 'PKG-UNIT-BAD', bom: bom('BOM-UNIT-BAD', [{ componentId: 'CMP-A', quantity: 1, unit: 'dozen' }]) }] };
  const rejected = await importCatalog(client, unsupported, { key: `unit-invalid-${randomUUID()}` });
  assert.equal(rejected.body.status, 'rejected');
  assert.equal(rejected.body.errors.some((item) => item.code === 'BOM_UNIT_INVALID'), true);

  // Adhesive supplied by mass: the quantity is the mass, and the component's per-piece figure must not be
  // multiplied into it. 2 x 10 g of body plus 6 g of adhesive against a declared 26 g.
  const byMass = {
    ...payload,
    packaging: [{ ...payload.packaging[0], id: 'PKG-BY-MASS', mass: { value: 26, unit: 'g' }, bom: bom('BOM-BY-MASS', [piece('CMP-A', 2), { componentId: 'CMP-B', quantity: 6, unit: 'g' }]) }],
  };
  const accepted = await importCatalog(client, byMass, { key: `unit-mass-${randomUUID()}` });
  assert.equal(accepted.body.status, 'accepted', JSON.stringify(accepted.body));
  // The packaging added by this file gets the legacy columns the rule reads, as the ones of `before` did.
  await database.admin.query("UPDATE packaging SET packaging_type = 'sales', recycled_content_pct = 40 WHERE id = 'PKG-BY-MASS'");
  assert.equal((await outcomes()).get('PKG-BY-MASS').outcome, 'PASS');
});
