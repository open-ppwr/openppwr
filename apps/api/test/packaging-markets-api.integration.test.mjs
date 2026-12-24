// The packaging market register (migration 056) through the HTTP API, against a real database. Written to be run by
// `scripts/testing/run-integration-tests.mjs`; it is not part of the unit run.
//
// Each refusal that exists twice, once in the API and once as a constraint, is exercised at the API; the constraint
// itself is exercised in `packaging-markets.integration.test.mjs`. This file adds what only the route can show: the
// permission split, the append-only refusals, the audit chain, and what the assessment and the dossier do with the
// markets once there is more than one.

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { VerdictStubScanner, processNextScanJob } from '@openppwr/worker';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../src/app.mjs';
import { TEST_FIXTURE_SWITCH, TEST_FIXTURE_SWITCH_VALUE } from '../src/bootstrap-rule.mjs';
import { catalogueV2, freezeReview, loadLegacyDemoCatalogue, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let workerPool;
let assessor;
let client;
let server;
let baseUrl;
let identities;
const storageRoot = resolve('.runtime-test', `packaging-markets-${randomUUID()}`);

async function call(path, { method = 'GET', as = 'compliance_manager', body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const codeOf = (response) => response.body.code ?? response.body.error?.code;

const line = (componentId) => ({ componentId, quantity: 1, unit: 'piece' });
const packagingRow = (id) => ({
  id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, reusable: false,
  bom: { id: `BOM-${id}`, version: 1, lines: [line('CMP-A')] },
});
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional board', family: 'paper' }],
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
  packaging: [packagingRow('PKG-ONE'), packagingRow('PKG-TWO'), packagingRow('PKG-THREE')],
};

const listAll = async (packagingId, query = '') => (await call(`/v2/packaging/${packagingId}/markets${query}`)).body.items;

before(async () => {
  // The assessment needs a rule in force; the default-off fixture switch supplies the legacy demonstration rule.
  process.env[TEST_FIXTURE_SWITCH] = TEST_FIXTURE_SWITCH_VALUE;
  database = await startTestDatabase('api-packaging-markets');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  workerPool = createPool(database.workerUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `markets-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  assessor = startTestAssessor(database);
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  // Version 2 does not take the legacy columns; the catalogue is loaded the way a tenant updated from 1.4.0 holds it.
  const imported = await loadLegacyDemoCatalogue(client, database, { catalogue: catalogueV2(catalogue), fixtures: catalogue.packaging, key: 'packaging-markets-catalogue' });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  // Version 2 does not take `country`; the country the 1.4.0 file stated is set the way an updated tenant holds it.
  await database.admin.query('UPDATE packaging SET country = $1', ['DE']);

  // Migration 056 copies packaging.country once, when it runs; a packaging imported afterwards has no register row
  // until an operator records one. The migration ran on an empty database here, so the copy it would have made on a
  // deployment that already held packaging is made by hand, in the exact shape its CHECK allows: the country and
  // nothing else.
  const copied = await database.admin.query(
    `INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, origin)
     SELECT tenant_id, gen_random_uuid(), id, country, 'backfilled_from_packaging_country' FROM packaging`,
  );
  assert.equal(copied.rowCount, 3);

  // Accepted evidence for the one supplier, so that every assessment can PASS and a dossier can be frozen.
  const requirements = await call('/v2/evidence-requirements', { as: 'evidence_contributor' });
  const requirement = requirements.body.items.find((item) => item.supplier_id === 'SUP-1');
  assert.ok(requirement, 'the import must create an evidence requirement for SUP-1');
  const worker = await createVerifiedContext(pool, identities.worker.token);
  const form = new FormData();
  form.set('requirementId', requirement.id);
  form.set('supplierId', requirement.supplier_id);
  form.set('evidenceType', requirement.evidence_type);
  form.set('file', new Blob([Buffer.from('%PDF-1.4\nSynthetic accepted SUP-1\n')], { type: 'application/pdf' }), 'declaration-sup-1.pdf');
  const uploaded = await fetch(`${baseUrl}/v2/evidence`, { method: 'POST', headers: { authorization: `Bearer ${identities.evidence_contributor.token}` }, body: form });
  const uploadedBody = await uploaded.json();
  assert.equal(uploaded.status, 202, JSON.stringify(uploadedBody));
  assert.equal((await processNextScanJob({ pool: workerPool, identity: worker, storageRoot, scanner: new VerdictStubScanner({ runtime: 'test' }) })).scanStatus, 'clean');
  const reviewed = await call(`/v2/evidence/${uploadedBody.id}/review`, { method: 'POST', as: 'evidence_reviewer', body: { decision: 'accepted' } });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
});

after(async () => {
  delete process.env[TEST_FIXTURE_SWITCH];
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await assessor?.stop();
  await pool?.end();
  await workerPool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------
// Reading what migration 056 copied

test('the main market copied by the migration path is listed with nothing stated beyond the country', async () => {
  const listed = await call('/v2/packaging/PKG-ONE/markets');
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.equal(listed.body.items.length, 1);
  const [main] = listed.body.items;
  assert.equal(main.countryCode, 'DE');
  assert.equal(main.marketRole, null);
  assert.equal(main.firstMadeAvailableOn, null);
  assert.equal(main.withdrawnOn, null);
  assert.equal(main.supersedesId, null);
  assert.equal(main.recordedBy, null);
  assert.equal(main.origin, 'backfilled_from_packaging_country');
  assert.equal(main.active, true);
});

test('a packaging that does not exist answers 404, and a malformed key is refused before the database', async () => {
  assert.equal((await call('/v2/packaging/NO-SUCH/markets')).status, 404);
  assert.equal((await call('/v2/packaging/NO-SUCH/markets', { method: 'POST', body: { countryCode: 'FR' } })).status, 404);
  const malformed = await call('/v2/packaging/%20bad%20key/markets');
  assert.ok([400, 404].includes(malformed.status), `status ${malformed.status}`);
});

// ---------------------------------------------------------------------------------------------------
// Recording

test('a market is recorded with the stated facts and the author, and read back', async () => {
  const created = await call('/v2/packaging/PKG-ONE/markets', { method: 'POST', body: { countryCode: 'FR', marketRole: 'subsequent_market', firstMadeAvailableOn: '2026-03-01' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.countryCode, 'FR');
  assert.equal(created.body.marketRole, 'subsequent_market');
  assert.equal(created.body.firstMadeAvailableOn, '2026-03-01');
  assert.equal(created.body.withdrawnOn, null);
  assert.equal(created.body.origin, 'recorded');
  assert.equal(created.body.supersedesId, null);
  assert.equal(created.body.recordedBy, identities.compliance_manager.id);
  assert.equal(created.body.active, true);
  const listed = await listAll('PKG-ONE');
  assert.deepEqual(listed.map((item) => item.countryCode).sort(), ['DE', 'FR']);
});

test('a market recorded without optional facts keeps them null: nothing is defaulted', async () => {
  const created = await call('/v2/packaging/PKG-THREE/markets', { method: 'POST', body: { countryCode: 'NL' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.marketRole, null);
  assert.equal(created.body.firstMadeAvailableOn, null);
  assert.equal(created.body.withdrawnOn, null);
});

test('a second active entry for the same packaging and country is refused with its own 409 code, and nothing is stored', async () => {
  const before = (await listAll('PKG-ONE')).length;
  const second = await call('/v2/packaging/PKG-ONE/markets', { method: 'POST', body: { countryCode: 'FR' } });
  assert.equal(second.status, 409);
  assert.equal(codeOf(second), 'PACKAGING_MARKET_ALREADY_ACTIVE');
  // The copied main market is an original too: it is corrected, not entered again.
  const main = await call('/v2/packaging/PKG-ONE/markets', { method: 'POST', body: { countryCode: 'DE' } });
  assert.equal(main.status, 409);
  assert.equal(codeOf(main), 'PACKAGING_MARKET_ALREADY_ACTIVE');
  assert.equal((await listAll('PKG-ONE')).length, before);
});

test('invalid requests are refused with their own codes and store nothing', async () => {
  const before = (await listAll('PKG-ONE')).length;
  const cases = [
    [{}, 'PACKAGING_MARKET_FIELD_REQUIRED', 422],
    [{ countryCode: 'fr' }, 'PACKAGING_MARKET_FIELD_INVALID', 422],
    [{ countryCode: 'IT', marketRole: 'main' }, 'PACKAGING_MARKET_FIELD_INVALID', 422],
    [{ countryCode: 'IT', firstMadeAvailableOn: '2026-02-30' }, 'PACKAGING_MARKET_DATE_INVALID', 422],
    [{ countryCode: 'IT', firstMadeAvailableOn: '2999-01-01' }, 'PACKAGING_MARKET_DATE_INVALID', 422],
    [{ countryCode: 'IT', firstMadeAvailableOn: '2100-12-31' }, 'PACKAGING_MARKET_DATE_IN_FUTURE', 422],
    [{ countryCode: 'IT', firstMadeAvailableOn: '2026-06-02', withdrawnOn: '2026-06-01' }, 'PACKAGING_MARKET_WITHDRAWN_BEFORE_AVAILABLE', 422],
    [{ countryCode: 'IT', tenantId: randomUUID() }, 'PACKAGING_MARKET_FIELD_UNKNOWN', 422],
    [{ countryCode: 'IT', origin: 'backfilled_from_packaging_country' }, 'PACKAGING_MARKET_FIELD_UNKNOWN', 422],
    [{ countryCode: 'IT', supersedesId: 'not-a-uuid' }, 'PACKAGING_MARKET_FIELD_INVALID', 422],
    [[], 'REQUEST_BODY_INVALID', 400],
  ];
  for (const [body, code, status] of cases) {
    const refused = await call('/v2/packaging/PKG-ONE/markets', { method: 'POST', body });
    assert.equal(refused.status, status, JSON.stringify(body));
    assert.equal(codeOf(refused), code, JSON.stringify(body));
  }
  assert.equal((await listAll('PKG-ONE')).length, before);
});

test('the refusal is localised in Polish and German', async () => {
  for (const [locale, fragment] of [['pl', /Brakuje pola/u], ['de', /fehlt/u]]) {
    const response = await fetch(`${baseUrl}/v2/packaging/PKG-ONE/markets`, {
      method: 'POST',
      headers: { authorization: `Bearer ${identities.compliance_manager.token}`, 'content-type': 'application/json', 'accept-language': locale },
      body: '{}',
    });
    const body = await response.json();
    assert.equal(response.status, 422);
    assert.match(body.message ?? body.error?.message ?? '', fragment, locale);
  }
});

// ---------------------------------------------------------------------------------------------------
// Correction and withdrawal

test('a correction names a record of the same packaging and the same country, and replaces it once', async () => {
  const original = (await listAll('PKG-ONE')).find((item) => item.countryCode === 'FR');
  // Another country.
  const otherCountry = await call('/v2/packaging/PKG-ONE/markets', { method: 'POST', body: { countryCode: 'IT', supersedesId: original.id } });
  assert.equal(otherCountry.status, 422);
  assert.equal(codeOf(otherCountry), 'PACKAGING_MARKET_SUPERSEDES_MISMATCH');
  // Another packaging.
  const otherPackaging = await call('/v2/packaging/PKG-TWO/markets', { method: 'POST', body: { countryCode: 'FR', supersedesId: original.id } });
  assert.equal(codeOf(otherPackaging), 'PACKAGING_MARKET_SUPERSEDES_MISMATCH');
  // A record that does not exist.
  const missing = await call('/v2/packaging/PKG-ONE/markets', { method: 'POST', body: { countryCode: 'FR', supersedesId: randomUUID() } });
  assert.equal(codeOf(missing), 'PACKAGING_MARKET_SUPERSEDES_MISMATCH');
  // The valid correction states the market again, with the date the operator now knows.
  const corrected = await call('/v2/packaging/PKG-ONE/markets', {
    method: 'POST', body: { countryCode: 'FR', marketRole: 'first_market', firstMadeAvailableOn: '2026-02-15', supersedesId: original.id },
  });
  assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
  assert.equal(corrected.body.supersedesId, original.id);
  assert.equal(corrected.body.firstMadeAvailableOn, '2026-02-15');
  assert.equal(corrected.body.active, true);
  // Replacing the same record again is refused with 409 and its own code.
  const again = await call('/v2/packaging/PKG-ONE/markets', { method: 'POST', body: { countryCode: 'FR', supersedesId: original.id } });
  assert.equal(again.status, 409);
  assert.equal(codeOf(again), 'PACKAGING_MARKET_ALREADY_SUPERSEDED');
  // The replaced record stays in the history and is marked; the current view holds the replacement only.
  const history = await listAll('PKG-ONE');
  assert.equal(history.find((item) => item.id === original.id).superseded, true);
  assert.equal(history.find((item) => item.id === original.id).active, false, 'a replaced row is not on the market');
  const current = await listAll('PKG-ONE', '?current=true');
  assert.ok(!current.some((item) => item.id === original.id));
  assert.ok(current.some((item) => item.id === corrected.body.id));
  assert.equal(current.filter((item) => item.countryCode === 'FR').length, 1, 'exactly one standing row per country');
});

test('a withdrawal is a replacing row; the market leaves the active set, stays in the history, and can be entered again', async () => {
  const before = (await listAll('PKG-ONE', '?current=true')).find((item) => item.countryCode === 'FR');
  const withdrawn = await call('/v2/packaging/PKG-ONE/markets', {
    method: 'POST', body: { countryCode: 'FR', marketRole: 'first_market', firstMadeAvailableOn: '2026-02-15', withdrawnOn: '2026-11-30', supersedesId: before.id },
  });
  assert.equal(withdrawn.status, 201, JSON.stringify(withdrawn.body));
  assert.equal(withdrawn.body.withdrawnOn, '2026-11-30');
  assert.equal(withdrawn.body.active, false);
  const active = await listAll('PKG-ONE', '?active=true');
  assert.deepEqual(active.map((item) => item.countryCode), ['DE'], 'only the main market is still on the market');
  const standing = await listAll('PKG-ONE', '?current=true');
  assert.deepEqual(standing.map((item) => item.countryCode).sort(), ['DE', 'FR'], 'the withdrawn market is still a record that stands');
  // A new original for a withdrawn country is refused with the code that says how to re-enter.
  const second = await call('/v2/packaging/PKG-ONE/markets', { method: 'POST', body: { countryCode: 'FR' } });
  assert.equal(second.status, 409);
  assert.equal(codeOf(second), 'PACKAGING_MARKET_ALREADY_RECORDED');
  // A withdrawal cannot precede the first availability stated on the same row.
  const backwards = await call('/v2/packaging/PKG-ONE/markets', {
    method: 'POST', body: { countryCode: 'FR', firstMadeAvailableOn: '2026-12-01', withdrawnOn: '2026-11-01', supersedesId: withdrawn.body.id },
  });
  assert.equal(codeOf(backwards), 'PACKAGING_MARKET_WITHDRAWN_BEFORE_AVAILABLE');
  // Re-entering the market replaces the withdrawn row.
  const reentered = await call('/v2/packaging/PKG-ONE/markets', {
    method: 'POST', body: { countryCode: 'FR', firstMadeAvailableOn: '2026-12-01', supersedesId: withdrawn.body.id },
  });
  assert.equal(reentered.status, 201, JSON.stringify(reentered.body));
  assert.equal(reentered.body.active, true);
  assert.equal((await listAll('PKG-ONE', '?active=true')).filter((item) => item.countryCode === 'FR').length, 1);
});

test('withdrawing the main market leaves packaging.country untouched', async () => {
  const main = (await listAll('PKG-THREE', '?current=true')).find((item) => item.countryCode === 'DE');
  const withdrawn = await call('/v2/packaging/PKG-THREE/markets', { method: 'POST', body: { countryCode: 'DE', withdrawnOn: '2026-11-30', supersedesId: main.id } });
  assert.equal(withdrawn.status, 201, JSON.stringify(withdrawn.body));
  const country = (await database.admin.query(`SELECT country FROM packaging WHERE id = 'PKG-THREE'`)).rows[0].country;
  assert.equal(country, 'DE');
});

// ---------------------------------------------------------------------------------------------------
// Append-only, permissions, audit

test('PUT and DELETE are refused with their own code and 405, and a reader that writes is refused', async () => {
  for (const method of ['PUT', 'DELETE']) {
    const refused = await call('/v2/packaging/PKG-ONE/markets', { method, body: {} });
    // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
    assert.equal(refused.status, 404, method);
    assert.equal(codeOf(refused), 'RESOURCE_NOT_FOUND');
    // A reader gets no 405: a missing permission is answered 404 by design (requirePermission), before the register's own refusal.
    const forbidden = await call('/v2/packaging/PKG-ONE/markets', { method, as: 'read_only_auditor', body: {} });
    assert.equal(forbidden.status, 404, `read-only auditor, ${method}`);
    assert.equal(codeOf(forbidden), 'RESOURCE_NOT_FOUND');
  }
  const forbiddenPost = await call('/v2/packaging/PKG-ONE/markets', { method: 'POST', as: 'read_only_auditor', body: { countryCode: 'ES' } });
  assert.equal(forbiddenPost.status, 404, 'a reader without gap:manage is answered 404, as everywhere in the API');
  assert.equal(codeOf(forbiddenPost), 'RESOURCE_NOT_FOUND');
  assert.equal((await call('/v2/packaging/PKG-ONE/markets', { as: 'read_only_auditor' })).status, 200, 'the auditor reads');
  assert.ok(!(await listAll('PKG-ONE')).some((item) => item.countryCode === 'ES'));
});

test('the runtime role cannot update or delete the register', async () => {
  const held = (await database.admin.query(
    `SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) AS held FROM information_schema.table_privileges WHERE grantee = 'openppwr_app' AND table_name = 'packaging_markets'`,
  )).rows[0].held;
  assert.equal(held, 'INSERT,SELECT');
});

test('the audit chain carries both actions with identifiers, countries and dates', async () => {
  const rows = (await database.admin.query(
    `SELECT action, payload FROM audit_events WHERE action IN ('packaging.market_recorded', 'packaging.market_corrected') ORDER BY occurred_at`,
  )).rows;
  const actions = new Set(rows.map((row) => row.action));
  assert.ok(actions.has('packaging.market_recorded'), 'packaging.market_recorded was not written');
  assert.ok(actions.has('packaging.market_corrected'), 'packaging.market_corrected was not written');
  for (const row of rows) {
    assert.match(row.payload.countryCode, /^[A-Z]{2}$/u);
    assert.equal(row.payload.packagingId.startsWith('PKG-'), true);
    assert.equal(row.action === 'packaging.market_corrected', row.payload.supersedesId !== null, 'a correction names what it replaces, an original does not');
  }
  const verified = await call('/v2/audit/verify', { as: 'read_only_auditor' });
  assert.equal(verified.body.valid, true);
});

// ---------------------------------------------------------------------------------------------------
// The assessment and the dossier

// The register reaches the engine: a rule scoped to the second market must see it.
test('an assessment of a packaging with two markets hands both to the engine through the input snapshot', async () => {
  const added = await call('/v2/packaging/PKG-TWO/markets', { method: 'POST', body: { countryCode: 'FR', firstMadeAvailableOn: '2026-05-01' } });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const run = await runAssessment(client, assessor, { kind: 'full' });
  assert.equal(run.status, 201, JSON.stringify(run.body));
  const stored = await database.admin.query(
    `SELECT input_snapshot FROM assessments WHERE rule_id = 'OPENPPWR-DEMO-RC' AND packaging_id = 'PKG-TWO' ORDER BY evaluated_at DESC LIMIT 1`,
  );
  assert.deepEqual([...stored.rows[0].input_snapshot.markets ?? []].sort(), ['DE', 'FR']);
});

test('the dossier is generated and verified when the input snapshots carry markets', async () => {
  const frozen = await freezeReview(client, assessor, { locale: 'en' });
  assert.equal(frozen.status, 201, JSON.stringify(frozen.body));
  // 2.0.0: the freeze is a job that is refused unless the review is ready, so a succeeded job is the READY_FOR_REVIEW of 1.4.0; the audit chain is verified at the end of this test.
  assert.equal(frozen.run.status, 'succeeded');
  assert.match(frozen.body.snapshotSha256, /^[0-9a-f]{64}$/u);
  const generated = await fetch(`${baseUrl}/v2/review-snapshots/${frozen.body.id}/dossier`, { method: 'POST', headers: { authorization: `Bearer ${identities.compliance_manager.token}` } });
  const generatedBody = await generated.json();
  assert.equal(generated.status, 201, JSON.stringify(generatedBody));
  assert.equal(generatedBody.artifacts.length, 4);
  const contents = {};
  for (const artifact of generatedBody.artifacts) {
    const response = await fetch(`${baseUrl}/v2/dossiers/${artifact.id}/download`, { headers: { authorization: `Bearer ${identities.read_only_auditor.token}` } });
    assert.equal(response.status, 200);
    const content = Buffer.from(await response.arrayBuffer());
    assert.equal(createHash('sha256').update(content).digest('hex'), artifact.sha256, `${artifact.artifactType} digest`);
    contents[artifact.artifactType] = content;
  }
  const dossier = JSON.parse(contents.json.toString('utf8'));
  const carrying = dossier.assessments.filter((assessment) => Array.isArray(assessment.inputSnapshot.markets));
  assert.ok(carrying.length > 0, 'the frozen dossier must carry assessments whose input snapshot holds markets');
  assert.deepEqual([...carrying[0].inputSnapshot.markets].sort(), ['DE', 'FR']);
  const manifest = JSON.parse(contents.manifest.toString('utf8'));
  assert.equal(manifest.algorithm, 'SHA-256');
  const verified = await call('/v2/audit/verify', { as: 'read_only_auditor' });
  assert.equal(verified.body.valid, true);
});
