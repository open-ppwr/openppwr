// Packaging that contains packaging, and the empty space that follows from it.
//
// Empty space is a ratio of volumes, and for a grouped or transport packaging the occupied volume is a sum
// over what is inside: quantity times the child's volume. That is a relation between records, so no
// attribute of a single row can express it — which is the argument that put `packaging_composition` in the
// schema, and it comes from the obligation rather than from schema taste.
//
// Two properties matter beyond the arithmetic. A cycle must be impossible, because a cycle makes the
// occupied volume non-terminating and "detect it on read" means "hang the assessment". And a packaging
// whose volume nobody measured must come out UNKNOWN rather than perfectly filled.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { importCatalog, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let client;
let assessor;
const storageRoot = resolve('.runtime-test', `composition-${randomUUID()}`);

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

function auth(role) {
  return { authorization: `Bearer ${identities[role].token}`, 'content-type': 'application/json' };
}

const line = (componentId) => ({ componentId, quantity: 1, unit: 'piece' });
const base = { packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 40 };

function packagingRow(id, overrides) {
  return { id, name: id, ...base, bom: { id: `BOM-${id}`, version: 1, lines: [line('CMP-A')] }, ...overrides };
}

const payload = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
  packaging: [
    // A sales packaging: its content is a product, so the occupied volume is declared.
    packagingRow('PKG-UNIT', { packagingLevel: 'sales', volume: { value: 1000, unit: 'cm3' }, contentVolumeCm3: 750, lengthMm: 100, widthMm: 100, heightMm: 100 }),
    // A grouped packaging holding six of them. Declared last in the file on purpose: a composition is
    // written in a second pass, so the order of the rows must not matter.
    packagingRow('PKG-BOX', { packagingType: 'grouped', packagingLevel: 'grouped', volume: { value: 10, unit: 'l' }, composition: [{ packagingId: 'PKG-UNIT', quantity: 6 }] }),
    // A transport packaging holding eight boxes, reusable.
    packagingRow('PKG-PALLET', { packagingType: 'transport', packagingLevel: 'transport', reusable: true, volume: { value: 0.1, unit: 'm3' }, composition: [{ packagingId: 'PKG-BOX', quantity: 8 }] }),
    // Measured by nobody.
    packagingRow('PKG-UNMEASURED', { packagingLevel: 'sales' }),
  ],
};

const emptySpaceRule = {
  schemaVersion: 'rule-package-1',
  packageId: 'empty-space',
  packageVersion: '2026.09.1',
  issuer: 'OpenPPWR integration test',
  issuedAt: '2026-09-14T00:00:00.000Z',
  jurisdiction: 'EU',
  rules: [{
    ruleId: 'EMPTY-SPACE',
    version: '1.0.0',
    // The threshold is the test's own, not a legal one: the implementing act for Article 24 does not exist
    // as of 2026-09-14, so no number here is a regulatory claim. The model supplies numerator and
    // denominator; a rule package supplies the comparison.
    sourceReference: 'Fictional demonstration threshold; the implementing act does not exist',
    legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 24' },
    publicationDate: '2026-09-14',
    effectiveFrom: '2026-01-01',
    lifecycleStatus: 'approved',
    reviewerStatus: 'requires_human_regulatory_review',
    requiredInputs: ['derived.emptySpaceRatio'],
    requiredEvidence: [],
    applicability: { countries: [], packagingTypes: ['sales', 'grouped', 'transport'] },
    checks: [{ id: 'empty-space', input: 'derived.emptySpaceRatio', operator: 'lte', value: 0.3, explanationKey: 'assessment.empty_space.maximum' }],
  }],
};

before(async () => {
  database = await startTestDatabase('api-composition');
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
  const imported = await importCatalog(client, payload, { key: 'composition-catalog' });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  // The rule of this file is of format 1 and reads the legacy column packaging_type, which a /v2 file no longer writes: set it as an updated tenant holds it.
  for (const row of payload.packaging) await database.admin.query('UPDATE packaging SET packaging_type = $1 WHERE id = $2', [row.packagingType, row.id]);
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(emptySpaceRule) });
  assert.equal(loaded.response.status, 201, JSON.stringify(loaded.body));
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await assessor?.stop();
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

async function outcomes() {
  const run = await runAssessment(client, assessor);
  assert.equal(run.status, 201, JSON.stringify(run.body));
  // The /v2 result names the outcome; the trace of the check (the figure compared) is a stored fact of the result, read from the database.
  const mine = run.body.results.filter((result) => result.ruleId === 'EMPTY-SPACE');
  const entries = [];
  for (const result of mine) {
    const stored = await database.admin.query('SELECT explanation AS explanation FROM assessment_results WHERE assessment_id = $1', [result.id]);
    entries.push([result.packagingId, { ...result, trace: stored.rows[0]?.explanation?.trace ?? stored.rows[0]?.explanation }]);
  }
  return new Map(entries);
}

test('volumes normalise to cubic centimetres and keep the unit the operator used', async () => {
  const stored = await database.admin.query('SELECT id, volume_cm3, volume_source_unit, content_volume_cm3, content_volume_basis, packaging_level, reusable FROM packaging ORDER BY id');
  const byId = new Map(stored.rows.map((row) => [row.id, row]));
  assert.equal(Number(byId.get('PKG-BOX').volume_cm3), 10000, '10 l is 10000 cm3');
  assert.equal(byId.get('PKG-BOX').volume_source_unit, 'l');
  assert.equal(Number(byId.get('PKG-PALLET').volume_cm3), 100000, '0.1 m3 is 100000 cm3');
  assert.equal(byId.get('PKG-PALLET').reusable, true, 'reusable is orthogonal to the level, not a value of it');
  assert.equal(byId.get('PKG-PALLET').packaging_level, 'transport');
  assert.equal(byId.get('PKG-UNIT').content_volume_basis, 'declared');
  assert.equal(byId.get('PKG-UNMEASURED').volume_cm3, null, 'unmeasured is null, not zero');
});

test('the composition is written whatever order the rows arrive in', async () => {
  const stored = await database.admin.query('SELECT parent_packaging_id, child_packaging_id, quantity FROM packaging_composition ORDER BY parent_packaging_id');
  assert.deepEqual(stored.rows.map((row) => [row.parent_packaging_id, row.child_packaging_id, row.quantity]), [
    ['PKG-BOX', 'PKG-UNIT', 6],
    ['PKG-PALLET', 'PKG-BOX', 8],
  ]);
});

test('a sales packaging measures empty space against its declared content', async () => {
  const result = (await outcomes()).get('PKG-UNIT');
  assert.equal(result.outcome, 'PASS');
  assert.equal(result.trace[0].actual, 0.25, '(1000 - 750) / 1000');
});

test('a grouped packaging measures it against what it contains', async () => {
  const result = (await outcomes()).get('PKG-BOX');
  // 6 x 1000 cm3 in a 10000 cm3 box: 40% empty, beyond the 30% this package's rule allows.
  assert.equal(result.outcome, 'FAIL');
  assert.equal(result.trace[0].actual, 0.4);
});

test('a transport packaging measures it against the level below, not against the sales unit', async () => {
  const result = (await outcomes()).get('PKG-PALLET');
  // 8 x 10000 cm3 of boxes in a 100000 cm3 pallet: 20% empty. The sales units inside the boxes do not enter
  // this figure — each level is measured against the one it directly contains.
  assert.equal(result.outcome, 'PASS');
  assert.equal(result.trace[0].actual, 0.2);
});

test('a packaging nobody measured is UNKNOWN, not perfectly filled', async () => {
  const result = (await outcomes()).get('PKG-UNMEASURED');
  assert.equal(result.outcome, 'UNKNOWN');
  assert.deepEqual(result.trace, [{ code: 'required_input_missing', field: 'derived.emptySpaceRatio', passed: false }]);
});

test('the snapshot records the composition aggregates the ratio was computed from', async () => {
  await outcomes();
  const stored = await database.admin.query("SELECT input_snapshot FROM assessments WHERE packaging_id='PKG-PALLET' AND rule_id='EMPTY-SPACE' ORDER BY evaluated_at DESC LIMIT 1");
  const snapshot = stored.rows[0].input_snapshot;
  assert.equal(snapshot['composition.childCount'], 8);
  assert.equal(snapshot['composition.childVolumeCm3'], 80000);
  assert.equal(snapshot['derived.occupiedVolumeCm3'], 80000);
  assert.equal(snapshot['derived.containmentRatio'], 0.8);
  assert.equal(snapshot.volumeCm3, 100000);
});

test('a packaging cannot contain itself', async () => {
  const self = { ...payload, packaging: [packagingRow('PKG-SELF', { composition: [{ packagingId: 'PKG-SELF', quantity: 1 }] })] };
  const rejected = await importCatalog(client, self, { key: `self-${randomUUID()}` });
  assert.equal(rejected.body.status, 'rejected');
  assert.equal(rejected.body.errors.some((item) => item.code === 'COMPOSITION_SELF_REFERENCE'), true);
});

test('a longer cycle is refused by the database, and the operator is told which edge cannot exist', async () => {
  // Two packaging records that contain each other. Each row passes the shape check on its own — neither
  // names itself — so nothing short of walking the graph can refuse this, and that walk belongs in the
  // database: a check the application makes and the database does not is not made, and a cycle here would
  // make the occupied volume non-terminating.
  const cycle = {
    ...payload,
    packaging: [
      packagingRow('PKG-C1', { composition: [{ packagingId: 'PKG-C2', quantity: 1 }] }),
      packagingRow('PKG-C2', { composition: [{ packagingId: 'PKG-C1', quantity: 1 }] }),
    ],
  };
  const rejected = await importCatalog(client, cycle, { key: `cycle-${randomUUID()}` });
  assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error.code, 'IMPORT_REJECTED');
  assert.equal(rejected.body.errors.some((item) => item.code === 'COMPOSITION_CYCLE'), true, JSON.stringify(rejected.body.errors));

  // The whole import is one transaction, so a refused edge takes the packaging rows with it.
  const stored = await database.admin.query("SELECT 1 FROM packaging WHERE id IN ('PKG-C1','PKG-C2')");
  assert.equal(stored.rowCount, 0, 'the refused import must leave nothing behind');
});

test('nesting deeper than eight levels is refused', async () => {
  // Pallet to carton to shrink-wrap to sales unit is four. Deeper than eight is a data error, and a bound
  // also stops a pathological chain from making every assessment walk it.
  const chain = Array.from({ length: 10 }, (_, index) => packagingRow(`PKG-D${index}`, {
    composition: index < 9 ? [{ packagingId: `PKG-D${index + 1}`, quantity: 1 }] : undefined,
  }));
  const rejected = await importCatalog(client, { ...payload, packaging: chain }, { key: `depth-${randomUUID()}` });
  assert.equal(rejected.status, 422);
  assert.equal(rejected.body.error.code, 'IMPORT_REJECTED');
  assert.equal(rejected.body.errors.some((item) => item.code === 'COMPOSITION_CYCLE'), true, JSON.stringify(rejected.body.errors));
});

test('a composition child that does not exist is refused on shape', async () => {
  const orphan = { ...payload, packaging: [packagingRow('PKG-ORPHAN', { composition: [{ packagingId: 'PKG-NOWHERE', quantity: 2 }] })] };
  const rejected = await importCatalog(client, orphan, { key: `orphan-${randomUUID()}` });
  assert.equal(rejected.body.status, 'rejected');
  assert.equal(rejected.body.errors.some((item) => item.code === 'COMPOSITION_CHILD_UNKNOWN'), true);
});

test('a fractional quantity is refused: half a box is not a packaging relation', async () => {
  const fractional = { ...payload, packaging: [packagingRow('PKG-FRACTION', { composition: [{ packagingId: 'PKG-UNIT', quantity: 2.5 }] })] };
  const rejected = await importCatalog(client, fractional, { key: `fraction-${randomUUID()}` });
  assert.equal(rejected.body.status, 'rejected');
  assert.equal(rejected.body.errors.some((item) => item.code === 'COMPOSITION_QUANTITY_INVALID'), true);
});
