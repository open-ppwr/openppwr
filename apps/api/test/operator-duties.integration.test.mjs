// Operator verifications (migration 054) and the packaging change log (migration 055) through the HTTP API, against a
// real database. Written to be run by `scripts/testing/run-integration-tests.mjs`; it is not part of the unit run.
//
// Each refusal that exists twice, once in the API and once as a constraint, is exercised at both places, because a
// rule only the application enforces is a rule the next writer can bypass.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { TEST_FIXTURE_SWITCH, TEST_FIXTURE_SWITCH_VALUE } from '../src/bootstrap-rule.mjs';
import { catalogueV2, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let importerId;
let distributorId;
let assessor;
let assessmentId;
let otherAssessmentId;
const storageRoot = resolve('.runtime-test', `operator-duties-${randomUUID()}`);

async function call(path, { method = 'GET', as = 'compliance_manager', body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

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
  packaging: [packagingRow('PKG-ONE'), packagingRow('PKG-TWO')],
};
const address = { line: 'Musterstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE' };

const verification = (overrides = {}) => ({
  operatorId: importerId, operatorRole: 'importer', verificationKind: 'art_18_2_b_labelling', verifiedOn: '2026-01-15', outcome: 'confirmed', ...overrides,
});
const change = (overrides = {}) => ({
  changedAt: '2026-01-15', changeKind: 'design', changeDescription: 'The closure was redesigned.', conformityMayBeAffected: false, reassessmentRequired: false, ...overrides,
});

before(async () => {
  // The assessment link needs a real assessment, which needs a rule in force; the default-off fixture switch supplies one.
  process.env[TEST_FIXTURE_SWITCH] = TEST_FIXTURE_SWITCH_VALUE;
  database = await startTestDatabase('api-operator-duties');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `bootstrap-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'operator-duties-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));

  for (const [legalName, role, set] of [['Importer Fictional GmbH', 'importer', (id) => { importerId = id; }], ['Distributor Fictional GmbH', 'distributor', (id) => { distributorId = id; }]]) {
    const operator = await call('/v2/economic-operators', { method: 'POST', as: 'packaging_editor', body: { legalName, address } });
    assert.equal(operator.status, 201, JSON.stringify(operator.body));
    const assigned = await call(`/v2/economic-operators/${operator.body.id}/roles`, { method: 'POST', as: 'packaging_editor', body: { role } });
    assert.equal(assigned.status, 201, JSON.stringify(assigned.body));
    set(operator.body.id);
  }

  assessor = startTestAssessor(database);
  const client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  const ran = await runAssessment(client, assessor, { kind: 'full' });
  assert.equal(ran.status, 201, JSON.stringify(ran.body));
  const byPackaging = Object.fromEntries(ran.body.results.map((result) => [result.packagingId, result.id]));
  assessmentId = byPackaging['PKG-ONE'];
  otherAssessmentId = byPackaging['PKG-TWO'];
  assert.ok(assessmentId && otherAssessmentId, 'the run must produce an assessment for each packaging');
});

after(async () => {
  delete process.env[TEST_FIXTURE_SWITCH];
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await assessor?.stop();
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------
// Operator verifications

test('a verification is recorded and read back with the provision it belongs to', async () => {
  const created = await call('/v2/packaging/PKG-ONE/operator-verifications', { method: 'POST', body: verification() });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.provision, 'Article 18(2)(b)');
  assert.equal(created.body.outcome, 'confirmed');
  assert.equal(created.body.evidenceId, null);
  assert.equal(created.body.supersedesId, null);
  const listed = await call('/v2/packaging/PKG-ONE/operator-verifications');
  assert.equal(listed.status, 200);
  assert.ok(listed.body.items.some((item) => item.id === created.body.id));
});

test('a kind of the other role is refused by the API with its own code, and nothing is stored', async () => {
  const before = (await call('/v2/packaging/PKG-ONE/operator-verifications')).body.items.length;
  const refused = await call('/v2/packaging/PKG-ONE/operator-verifications', { method: 'POST', body: verification({ verificationKind: 'art_19_2_a_producer_registered' }) });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.code ?? refused.body.error?.code, 'OPERATOR_DUTY_KIND_ROLE_MISMATCH');
  assert.equal((await call('/v2/packaging/PKG-ONE/operator-verifications')).body.items.length, before);
});

test('the database refuses the same mismatch when the API is bypassed', async () => {
  await assert.rejects(
    database.admin.query(
      `INSERT INTO operator_verifications (tenant_id, id, packaging_id, operator_id, operator_role, verification_kind, verified_on, outcome, recorded_by)
       SELECT tenant_id, gen_random_uuid(), packaging_id, operator_id, operator_role, 'art_19_2_a_producer_registered', verified_on, outcome, recorded_by
         FROM operator_verifications LIMIT 1`,
    ),
    (error) => error.constraint === 'operator_verifications_kind_matches_role',
  );
});

test('a party that does not hold the role is refused: the importer is not a distributor', async () => {
  const refused = await call('/v2/packaging/PKG-ONE/operator-verifications', {
    method: 'POST', body: verification({ operatorRole: 'distributor', verificationKind: 'art_19_2_b_labelling' }),
  });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.code ?? refused.body.error?.code, 'OPERATOR_DUTY_ROLE_NOT_HELD');
  const accepted = await call('/v2/packaging/PKG-ONE/operator-verifications', {
    method: 'POST', body: verification({ operatorId: distributorId, operatorRole: 'distributor', verificationKind: 'art_19_2_b_labelling' }),
  });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
});

test('a correction must concern the same packaging, operator and kind, and replaces a record once', async () => {
  const original = (await call('/v2/packaging/PKG-ONE/operator-verifications', { method: 'POST', body: verification({ verificationKind: 'art_18_2_c_accompanying_documents' }) })).body;
  const codeOf = (response) => response.body.code ?? response.body.error?.code;
  // Another kind.
  assert.equal(codeOf(await call('/v2/packaging/PKG-ONE/operator-verifications', { method: 'POST', body: verification({ verificationKind: 'art_18_2_d_manufacturer_marking', supersedesId: original.id }) })), 'OPERATOR_DUTY_SUPERSEDES_MISMATCH');
  // Another packaging.
  assert.equal(codeOf(await call('/v2/packaging/PKG-TWO/operator-verifications', { method: 'POST', body: verification({ verificationKind: 'art_18_2_c_accompanying_documents', supersedesId: original.id }) })), 'OPERATOR_DUTY_SUPERSEDES_MISMATCH');
  // Another operator, which also holds the importer role.
  const second = await call('/v2/economic-operators', { method: 'POST', as: 'packaging_editor', body: { legalName: 'Second Importer Fictional GmbH', address } });
  await call(`/v2/economic-operators/${second.body.id}/roles`, { method: 'POST', as: 'packaging_editor', body: { role: 'importer' } });
  assert.equal(codeOf(await call('/v2/packaging/PKG-ONE/operator-verifications', { method: 'POST', body: verification({ operatorId: second.body.id, verificationKind: 'art_18_2_c_accompanying_documents', supersedesId: original.id }) })), 'OPERATOR_DUTY_SUPERSEDES_MISMATCH');
  // The valid correction, then a second correction of the same record.
  const corrected = await call('/v2/packaging/PKG-ONE/operator-verifications', { method: 'POST', body: verification({ verificationKind: 'art_18_2_c_accompanying_documents', outcome: 'not_confirmed', supersedesId: original.id }) });
  assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
  const again = await call('/v2/packaging/PKG-ONE/operator-verifications', { method: 'POST', body: verification({ verificationKind: 'art_18_2_c_accompanying_documents', supersedesId: original.id }) });
  assert.equal(again.status, 409);
  assert.equal(codeOf(again), 'OPERATOR_DUTY_ALREADY_SUPERSEDED');
  const current = await call('/v2/packaging/PKG-ONE/operator-verifications?current=true');
  assert.ok(!current.body.items.some((item) => item.id === original.id), 'the replaced record is not current');
  assert.ok(current.body.items.some((item) => item.id === corrected.body.id));
});

test('PUT and DELETE on the collections are refused with their own code, and so is a reader that writes', async () => {
  for (const path of ['/v2/packaging/PKG-ONE/operator-verifications', '/v2/packaging/PKG-ONE/change-log']) {
    for (const method of ['PUT', 'DELETE']) {
      const refused = await call(path, { method, body: {} });
      // 2.0.0: a collection has no PUT or DELETE route, so the request is an unknown route (404 RESOURCE_NOT_FOUND) where 1.4.0 answered 405 with the register's own code; the entry is still not rewritten.
      assert.equal(refused.status, 404, `${method} ${path}`);
      assert.equal(refused.body.code ?? refused.body.error?.code, 'RESOURCE_NOT_FOUND');
    }
    const forbidden = await call(path, { method: 'POST', as: 'read_only_auditor', body: {} });
    assert.equal(forbidden.status, 404, `read-only auditor must not write ${path}`);
  }
});

test('the runtime role cannot update or delete either register', async () => {
  for (const table of ['operator_verifications', 'packaging_change_log']) {
    const held = (await database.admin.query(
      `SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) AS held FROM information_schema.table_privileges WHERE grantee = 'openppwr_app' AND table_name = $1`, [table],
    )).rows[0].held;
    assert.equal(held, 'INSERT,SELECT', `${table}: the runtime role holds ${held}`);
  }
});

// ---------------------------------------------------------------------------------------------------
// Change log

test('a change is recorded; absent findings are refused, never stored as false', async () => {
  const created = await call('/v2/packaging/PKG-ONE/change-log', { method: 'POST', body: change() });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.reassessmentAssessmentId, null);
  assert.equal(created.body.conformityMayBeAffected, false);
  const body = change();
  delete body.conformityMayBeAffected;
  const refused = await call('/v2/packaging/PKG-ONE/change-log', { method: 'POST', body });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.code ?? refused.body.error?.code, 'OPERATOR_DUTY_FIELD_REQUIRED');
});

test('a finding that conformity may be affected with no re-assessment is refused by the API, and by the database when bypassed', async () => {
  const refused = await call('/v2/packaging/PKG-ONE/change-log', { method: 'POST', body: change({ conformityMayBeAffected: true, reassessmentRequired: false }) });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.code ?? refused.body.error?.code, 'OPERATOR_DUTY_REASSESSMENT_REQUIRED');
  await assert.rejects(
    database.admin.query(
      `INSERT INTO packaging_change_log (tenant_id, id, packaging_id, changed_at, change_kind, change_description, conformity_may_be_affected, reassessment_required, recorded_by)
       SELECT tenant_id, gen_random_uuid(), packaging_id, changed_at, change_kind, change_description, true, false, recorded_by FROM packaging_change_log LIMIT 1`,
    ),
    (error) => error.constraint === 'packaging_change_log_reassessment_follows_finding',
  );
});

test('the re-assessment is linked by a correction, to an assessment of the same packaging only', async () => {
  const codeOf = (response) => response.body.code ?? response.body.error?.code;
  const original = (await call('/v2/packaging/PKG-ONE/change-log', { method: 'POST', body: change({ changeKind: 'harmonised_standard', conformityMayBeAffected: true, reassessmentRequired: true }) })).body;
  assert.equal(original.reassessmentAssessmentId, null);
  const wrongPackaging = await call('/v2/packaging/PKG-ONE/change-log', {
    method: 'POST', body: change({ changeKind: 'harmonised_standard', conformityMayBeAffected: true, reassessmentRequired: true, reassessmentAssessmentId: otherAssessmentId, supersedesId: original.id }),
  });
  assert.equal(codeOf(wrongPackaging), 'OPERATOR_DUTY_ASSESSMENT_MISMATCH');
  const linked = await call('/v2/packaging/PKG-ONE/change-log', {
    method: 'POST', body: change({ changeKind: 'harmonised_standard', conformityMayBeAffected: true, reassessmentRequired: true, reassessmentAssessmentId: assessmentId, supersedesId: original.id }),
  });
  assert.equal(linked.status, 201, JSON.stringify(linked.body));
  assert.equal(linked.body.reassessmentAssessmentId, assessmentId);
  const elsewhere = await call('/v2/packaging/PKG-TWO/change-log', { method: 'POST', body: change({ supersedesId: original.id }) });
  assert.equal(codeOf(elsewhere), 'OPERATOR_DUTY_SUPERSEDES_MISMATCH');
  const twice = await call('/v2/packaging/PKG-ONE/change-log', { method: 'POST', body: change({ supersedesId: original.id }) });
  assert.equal(twice.status, 409);
  assert.equal(codeOf(twice), 'OPERATOR_DUTY_ALREADY_SUPERSEDED');
});

test('a packaging that does not exist answers 404 on both collections', async () => {
  for (const path of ['/v2/packaging/NO-SUCH/operator-verifications', '/v2/packaging/NO-SUCH/change-log']) {
    assert.equal((await call(path)).status, 404, path);
  }
});

test('the audit chain carries the four actions without the free text of a change', async () => {
  const rows = (await database.admin.query(
    `SELECT action, payload::text AS payload FROM audit_events WHERE action IN
       ('packaging.operator_verification_recorded', 'packaging.operator_verification_corrected', 'packaging.change_log_entry_recorded', 'packaging.change_log_entry_corrected')`,
  )).rows;
  const actions = new Set(rows.map((row) => row.action));
  for (const action of ['packaging.operator_verification_recorded', 'packaging.operator_verification_corrected', 'packaging.change_log_entry_recorded', 'packaging.change_log_entry_corrected']) {
    assert.ok(actions.has(action), `${action} was not recorded`);
  }
  assert.ok(rows.every((row) => !row.payload.includes('The closure was redesigned')), 'a change description must not enter the audit chain');
});
