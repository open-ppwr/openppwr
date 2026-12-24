// The recycled share of the plastic part, recomputed from records — and what the product refuses to claim.
//
// Article 7 states a mass share of the plastic part, differentiated by packaging category and polymer. The
// model could express none of the three: nothing separated plastic from non-plastic, `materials.family` is
// free text, and the polymer was absent. `materials.recycled_content_pct` had existed since migration 001
// and was read by nothing.
//
// The computation these tests exercise is **not** a compliance calculation and must never be described as
// one. The methodology for calculating and verifying the share is the subject of an implementing act that
// does not exist as of 2026-09-14. What the product does is recompute the declared figure from the
// components its supporting document is about, and report both — so a disagreement is a question about the
// data, never a verdict about compliance.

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
const storageRoot = resolve('.runtime-test', `recycled-${randomUUID()}`);

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

function auth(role) {
  return { authorization: `Bearer ${identities[role].token}`, 'content-type': 'application/json' };
}

const piece = (componentId, quantity = 1) => ({ componentId, quantity, unit: 'piece' });

const payload = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [
    { id: 'MAT-PET', name: 'Fictional PET', family: 'polymer', polymerCode: 'PET', isPlastic: true, recycledContentPct: 50 },
    { id: 'MAT-PAPER', name: 'Fictional board', family: 'paper', isPlastic: false, recycledContentPct: 90 },
    // Plastic status never stated: the state an upgraded deployment is in for every material it already had.
    { id: 'MAT-UNKNOWN', name: 'Fictional unknown', family: 'mixed', recycledContentPct: 10 },
  ],
  components: [
    { id: 'CMP-BOTTLE', name: 'Bottle body', materialId: 'MAT-PET', supplierId: 'SUP-1', massG: 100 },
    { id: 'CMP-LABEL', name: 'Paper label', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 900 },
    // A component-level share, which outranks its material's 50%.
    { id: 'CMP-CAP', name: 'Cap', materialId: 'MAT-PET', supplierId: 'SUP-1', massG: 100, recycledContentPct: 80 },
    { id: 'CMP-MYSTERY', name: 'Mystery part', materialId: 'MAT-UNKNOWN', supplierId: 'SUP-1', massG: 50 },
  ],
  packaging: [
    // 100 g of PET at 50% among 1000 g total: the share of the plastic part is 50%, not 5%.
    { id: 'PKG-BOTTLE', name: 'Bottle', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 50, recycledContentBasis: 'declared', contactSensitivity: 'non-sensitive', bom: { id: 'BOM-BOTTLE', version: 1, lines: [piece('CMP-BOTTLE'), piece('CMP-LABEL')] } },
    // Declared 50%, computed 65%: a disagreement between the declaration and the components.
    { id: 'PKG-DISAGREE', name: 'Disagreeing', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 50, bom: { id: 'BOM-DISAGREE', version: 1, lines: [piece('CMP-BOTTLE'), piece('CMP-CAP')] } },
    // Contains a material whose plastic status nobody stated.
    { id: 'PKG-UNSTATED', name: 'Unstated', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 30, bom: { id: 'BOM-UNSTATED', version: 1, lines: [piece('CMP-BOTTLE'), piece('CMP-MYSTERY')] } },
    // No plastic at all.
    { id: 'PKG-PAPER', name: 'Paper only', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 90, bom: { id: 'BOM-PAPER', version: 1, lines: [piece('CMP-LABEL')] } },
  ],
};

const consistencyRule = {
  schemaVersion: 'rule-package-1',
  packageId: 'recycled-consistency',
  packageVersion: '2026.09.1',
  issuer: 'OpenPPWR integration test',
  issuedAt: '2026-09-14T00:00:00.000Z',
  jurisdiction: 'EU',
  rules: [{
    ruleId: 'DATA-RECYCLED-CONSISTENCY',
    version: '1.0.0',
    sourceReference: 'Data-quality check defined by this deployment. Not a compliance threshold: the methodology for the Article 7 share is the subject of an implementing act that does not exist.',
    legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 7' },
    publicationDate: '2026-09-14',
    effectiveFrom: '2026-01-01',
    lifecycleStatus: 'approved',
    reviewerStatus: 'internal_data_quality_check',
    requiredInputs: ['derived.recycledShareDeviation'],
    requiredEvidence: [],
    applicability: { countries: [], packagingTypes: ['sales'] },
    checks: [{ id: 'declared-matches-components', input: 'derived.recycledShareDeviation', operator: 'lte', value: 1, explanationKey: 'assessment.recycled_content.declaration_matches_components' }],
  }],
};

before(async () => {
  database = await startTestDatabase('api-recycled-share');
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
  const imported = await jsonRequest('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers: { ...auth('packaging_editor'), 'idempotency-key': 'recycled-catalog' }, body: JSON.stringify(catalogueV2(payload)) });
  assert.equal(imported.response.status, 200, JSON.stringify(imported.body));
  // The rule applies to `packaging_type = sales` and the declared share is the legacy column `recycled_content_pct`; the /v2 import no longer writes
  // them, so they are set from the file the way a database upgraded from 1.4.0 carries them.
  for (const row of payload.packaging) await database.admin.query('UPDATE packaging SET packaging_type = $1, recycled_content_pct = $2, recycled_content_basis = COALESCE(recycled_content_basis, \'declared\') WHERE id = $3', [row.packagingType, row.recycledContentPct, row.id]);
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(consistencyRule) });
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

async function snapshots() {
  // The run is a job; the trace of a result is read from the list of assessments (`explanationJson`), where v1 put it in the answer of the run.
  const run = await runAssessment(client, assessor);
  assert.equal(run.status, 201, JSON.stringify(run.body));
  const listed = await client.send('/v2/assessments?current=true&limit=200', { as: 'compliance_manager' });
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  run.body.results = listed.body.items.map((item) => ({ ...item, trace: JSON.parse(item.explanationJson) }));
  const stored = await database.admin.query("SELECT packaging_id, input_snapshot FROM assessments WHERE rule_id='DATA-RECYCLED-CONSISTENCY'");
  return { run, byPackaging: new Map(stored.rows.map((row) => [row.packaging_id, row.input_snapshot])) };
}

test('the polymer and the plastic flag are stored as stated, never inferred from the family text', async () => {
  const stored = await database.admin.query('SELECT id, polymer_code, is_plastic FROM materials ORDER BY id');
  const byId = new Map(stored.rows.map((row) => [row.id, row]));
  assert.equal(byId.get('MAT-PET').polymer_code, 'PET');
  assert.equal(byId.get('MAT-PET').is_plastic, true);
  assert.equal(byId.get('MAT-PAPER').is_plastic, false);
  assert.equal(byId.get('MAT-UNKNOWN').is_plastic, null, 'not stated is null, never false');
});

test('a share stated with no basis is recorded as declared, because that is what it was', async () => {
  const stored = await database.admin.query('SELECT id, recycled_content_basis, contact_sensitivity FROM packaging ORDER BY id');
  const byId = new Map(stored.rows.map((row) => [row.id, row]));
  assert.equal(byId.get('PKG-BOTTLE').recycled_content_basis, 'declared');
  assert.equal(byId.get('PKG-BOTTLE').contact_sensitivity, 'non-sensitive');
  assert.equal(byId.get('PKG-DISAGREE').recycled_content_basis, 'declared');
});

test('the share is computed over the plastic part, not over the packaging mass', async () => {
  const { byPackaging } = await snapshots();
  const bottle = byPackaging.get('PKG-BOTTLE');
  // 100 g of PET at 50% recycled, inside a 1000 g packaging. The share of the plastic part is 50%.
  // Over the packaging mass it would be 5%, which is a different quantity and not the one Article 7 names.
  assert.equal(bottle['bom.plasticMassGrams'], 100);
  assert.equal(bottle['bom.recycledPlasticMassGrams'], 50);
  assert.equal(bottle['derived.recycledSharePlasticFromBom'], 50);
  assert.equal(bottle['derived.recycledShareDeclaredMinusComputed'], 0);
  assert.equal(bottle['derived.recycledShareDeviation'], 0);
});

test('a declaration that disagrees with the components is a finding about the data', async () => {
  const { run, byPackaging } = await snapshots();
  const disagree = byPackaging.get('PKG-DISAGREE');
  // 100 g at 50% plus 100 g at 80% is 65% of the plastic part; the declaration says 50.
  assert.equal(disagree['derived.recycledSharePlasticFromBom'], 65);
  assert.equal(disagree['derived.recycledShareDeclaredMinusComputed'], -15, 'the sign says the declaration understates');
  assert.equal(disagree['derived.recycledShareDeviation'], 15, 'a rule comparing the signed figure would pass this, because -15 is below any positive tolerance');

  const result = run.body.results.find((item) => item.packagingId === 'PKG-DISAGREE' && item.ruleId === 'DATA-RECYCLED-CONSISTENCY');
  assert.equal(result.outcome, 'FAIL');
});

test('a component-level share outranks the material it is made of', async () => {
  const stored = await database.admin.query("SELECT recycled_content_pct FROM components WHERE id='CMP-CAP'");
  assert.equal(Number(stored.rows[0].recycled_content_pct), 80, 'two components of one material can come from different suppliers');
});

test('a material whose plastic status nobody stated leaves the share unknown, not wrong', async () => {
  const { run, byPackaging } = await snapshots();
  const unstated = byPackaging.get('PKG-UNSTATED');
  assert.equal(unstated['derived.recycledSharePlasticFromBom'], null);
  assert.equal(unstated['bom.plasticMassGrams'], null, 'a partial denominator would overstate the share');
  assert.equal(unstated['derived.recycledShareDeclaredMinusComputed'], null);
  assert.equal(unstated['derived.recycledShareDeviation'], null);

  const result = run.body.results.find((item) => item.packagingId === 'PKG-UNSTATED' && item.ruleId === 'DATA-RECYCLED-CONSISTENCY');
  assert.equal(result.outcome, 'UNKNOWN');
  assert.deepEqual(result.trace, [{ code: 'required_input_missing', field: 'derived.recycledShareDeviation', passed: false }]);
});

test('a packaging with no plastic has no plastic share, which is not a share of zero', async () => {
  const { run, byPackaging } = await snapshots();
  const paper = byPackaging.get('PKG-PAPER');
  assert.equal(paper['bom.plasticMassGrams'], 0);
  assert.equal(paper['derived.recycledSharePlasticFromBom'], null);

  const result = run.body.results.find((item) => item.packagingId === 'PKG-PAPER' && item.ruleId === 'DATA-RECYCLED-CONSISTENCY');
  assert.equal(result.outcome, 'UNKNOWN', 'no plastic share is missing data for a rule about plastic, not a passing one');
});

test('the declared share stays exactly where it was, untouched by the computation', async () => {
  // The product does not overwrite a declaration with a figure computed under a methodology no act has
  // established. Both are reported; neither is called the right one.
  const stored = await database.admin.query("SELECT recycled_content_pct FROM packaging WHERE id='PKG-DISAGREE'");
  assert.equal(Number(stored.rows[0].recycled_content_pct), 50);
});

test('an out-of-range component share and a non-boolean plastic flag are refused on shape', async () => {
  const bad = {
    ...payload,
    components: [{ id: 'CMP-BAD', name: 'Bad', materialId: 'MAT-PET', supplierId: 'SUP-1', massG: 10, recycledContentPct: 140 }],
    materials: [{ id: 'MAT-BAD', name: 'Bad', family: 'polymer', isPlastic: 'yes' }],
    packaging: [{ id: 'PKG-BAD', name: 'Bad', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 10, bom: { id: 'BOM-BAD', version: 1, lines: [piece('CMP-BOTTLE')] } }],
  };
  const rejected = await importCatalog(client, bad, { key: `bad-${randomUUID()}` });
  assert.equal(rejected.body.status, 'rejected');
  const codes = rejected.body.errors.map((item) => item.code);
  assert.ok(codes.includes('COMPONENT_RECYCLED_CONTENT_INVALID'), JSON.stringify(codes));
  assert.ok(codes.includes('MATERIAL_IS_PLASTIC_INVALID'), JSON.stringify(codes));
});

test('an unknown recycled-content basis is refused', async () => {
  const bad = { ...payload, materials: [], components: [], packaging: [{ id: 'PKG-BASIS', name: 'Basis', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 10, recycledContentBasis: 'guessed', bom: { id: 'BOM-BASIS', version: 1, lines: [piece('CMP-BOTTLE')] } }] };
  // v2 takes no basis on the packaging at all (the basis goes with the figure on materials and components), so a file that states one is refused as a
  // whole with FIELD_REMOVED, whatever the value; the row-level code RECYCLED_CONTENT_BASIS_INVALID of 1.4.0 is not reachable through the import any more.
  const rejected = await importCatalog(client, bad, { key: `basis-${randomUUID()}`, convert: false });
  assert.equal(rejected.status, 422, JSON.stringify(rejected.body).slice(0, 300));
  assert.equal(rejected.body.error.code, 'FIELD_REMOVED');
});
