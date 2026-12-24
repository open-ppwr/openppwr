// The Annex VII technical documentation and the Annex VIII declaration through the API (migrations 049 and 051).
//
// What this file has to show, in the order a reviewer would ask:
//
//   * the routes exist, record what the dossier modules record, and read it back in EN, PL and DE;
//   * both documents are append-only through the API: a change is a new version and the earlier one stays readable;
//   * every refusal is a refusal of the right input: another tenant's packaging, operator or documentation, a role
//     without the permission, no token, a malformed identifier, a body field the endpoint does not know (a
//     `tenantId` included), a party without the role the annex names, a mandate between other parties, a
//     signature on a declaration that still lacks items of the annex;
//   * a refused request writes nothing: no row and no audit event;
//   * the audit chain records each act, carries no wording of a document and no name of a signatory, and verifies;
//   * every error code the adapter raises has three different texts that make no statement about conformity.
//
// Every refusal below has its positive twin in the same test: a rejected request means nothing unless the same
// request, correctly formed, is accepted.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { catalogueV2 } from './v2-client.mjs';
import { errorMessageCodes, errorMessageTemplate } from '../src/error-messages.mjs';

let database;
let pool;
let server;
let baseUrl;
let tenantId;
let identities;
let other;
const storageRoot = resolve('.runtime-test', `annex-documents-${randomUUID()}`);
const ids = {};

async function call(path, { method = 'GET', as = 'packaging_editor', token, body, raw, headers = {}, anonymous = false } = {}) {
  const authorization = anonymous ? {} : { authorization: `Bearer ${token ?? identities[as].token}` };
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...authorization, 'content-type': 'application/json', ...headers },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: response.status, body: parsed, headers: response.headers };
}

const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional glass', family: 'glass' }],
  components: [{ id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 }],
  packaging: ['PKG-A', 'PKG-B', 'PKG-C'].map((id) => ({
    id, name: `Fictional bottle ${id}`, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40,
    bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-A', quantity: 1, unit: 'piece' }] },
  })),
};

const fields = {
  applicableRequirementsStatement: 'Articles 5, 6, 7 and 9 apply to this fictional bottle.',
  riskAnalysisOfNonConformity: 'Risk of exceeding the lead limit in the closure; mitigated by supplier testing.',
  generalDescription: 'A 0.5 l fictional glass bottle with a metal closure.',
  intendedUse: 'Sale of still water to consumers.',
  conceptualDesignDescription: 'Cylindrical bottle, 28 mm neck finish.',
  materialsOfComponentsDescription: 'Body: soda-lime glass. Closure: steel with PE liner.',
  drawingsExplanations: 'Drawing BTL-001 shows the neck finish; scheme S-1 shows the closure seat.',
  assessmentsDescription: 'Recyclability assessed against the design-for-recycling guideline.',
  manufacturingControlDescription: 'Batch control plan CP-7 monitors wall thickness and closure torque.',
};

const documentationBody = (overrides = {}) => ({
  manufacturerOperatorId: ids.manufacturer,
  reusability: 'single_use',
  placedOnMarketOn: '2026-03-01',
  fields,
  drawings: [{ kind: 'conceptual_design', reference: 'BTL-000' }, { kind: 'manufacturing_drawing', reference: 'BTL-001' }, { kind: 'scheme', reference: 'S-1' }],
  standards: [{ kind: 'harmonised_standard', reference: 'EN 13427:2004', appliedScope: 'full' }, { kind: 'other_technical_specification', reference: 'ISO 6486-1' }],
  testReports: [{ reference: 'LAB-2026-0042' }],
  ...overrides,
});

const declarationBody = (documentationId, overrides = {}) => ({
  documentationId,
  manufacturerOperatorId: ids.manufacturer,
  fields: { declarationNumber: 'DoC-2026-0001', packagingUniqueIdentification: 'PKG-A / type FB-05', packagingDescription: '0.5 l fictional glass bottle with steel closure.' },
  otherUnionActsNoneApplicable: true,
  notifiedBodyApplicable: false,
  manufacturerConfirmsConformityDemonstrated: true,
  ...overrides,
});

const signatureBody = (version, overrides = {}) => ({
  version, signedOnBehalfOf: 'Fictional Manufacturer GmbH', placeOfIssue: 'Berlin', dateOfIssue: '2026-12-21',
  signatoryName: 'Erika Mustermann', signatoryFunction: 'Managing director', signatureMethod: 'handwritten_on_printout', signatureReference: 'Archive A-12',
  ...overrides,
});

const TECHNICAL = (packaging) => `/v2/packaging/${packaging}/technical-documentation`;
const DECLARATION = (packaging) => `/v2/packaging/${packaging}/declaration-of-conformity`;
const SIGNATURES = (packaging) => `${DECLARATION(packaging)}/signatures`;

const count = async (table) => (await database.admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [tenantId])).rows[0].n;
const auditCount = async (action) => (await database.admin.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = $2', [tenantId, action])).rows[0].n;
const allCounts = async () => ({
  documentation: await count('technical_documentation'), declarations: await count('eu_declarations_of_conformity'), signatures: await count('eu_declaration_signatures'),
  audit: (await database.admin.query(`SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1`, [tenantId])).rows[0].n,
});

// A refusal that must read exactly like an absent resource.
function assertIsPlainNotFound(response, label) {
  assert.equal(response.status, 404, `${label}: ${JSON.stringify(response.body)}`);
  assert.equal(response.body?.error?.code, 'RESOURCE_NOT_FOUND', label);
}

before(async () => {
  database = await startTestDatabase('api-annex-documents');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool,
    rules: { ...DEFAULT_RATE_LIMIT_RULES, gapWrite: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }], read: [{ dimension: 'subject', windowMs: 60_000, max: 100_000 }] },
  });
  const secret = `annex-bootstrap-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  tenantId = bootstrapped.tenantId;
  identities = bootstrapped.identities;
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'annex-documents-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));

  // Parties of the main tenant, created through the API the way an operator would.
  const operator = async (legalName, role, mandate) => {
    const created = await call('/v2/economic-operators', { method: 'POST', body: { legalName, address: { line: 'Musterstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE' } } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const assigned = await call(`/v2/economic-operators/${created.body.id}/roles`, { method: 'POST', body: mandate ? { role, mandate } : { role } });
    assert.equal(assigned.status, 201, JSON.stringify(assigned.body));
    return { id: created.body.id, mandates: assigned.body.mandates ?? [] };
  };
  ids.manufacturer = (await operator('Fictional Manufacturer GmbH', 'manufacturer')).id;
  ids.otherManufacturer = (await operator('Another Fictional Manufacturer AG', 'manufacturer')).id;
  ids.distributor = (await operator('Fictional Distributor BV', 'distributor')).id;
  const representative = await operator('Fictional Representative sp. z o.o.', 'authorised_representative', {
    representedOperatorId: ids.manufacturer, scope: 'Keeps the technical documentation.', writtenMandateReference: 'MANDATE-2026-001', validFrom: '2026-01-01',
  });
  ids.representative = representative.id;
  ids.mandate = representative.mandates[0].id;
  const strangerMandate = await call(`/v2/economic-operators/${ids.representative}/mandates`, {
    method: 'POST', body: { representedOperatorId: ids.otherManufacturer, scope: 'Same tasks for the other manufacturer.', writtenMandateReference: 'MANDATE-2026-002', validFrom: '2026-02-01' },
  });
  assert.equal(strangerMandate.status, 201, JSON.stringify(strangerMandate.body));
  ids.strangerMandate = strangerMandate.body.mandates.find((item) => item.representedOperatorId === ids.otherManufacturer).id;

  // A second tenant seeded directly, with its own packaging, manufacturer and a recorded documentation. One tenant
  // per deployment is the product's shape, so isolation is a database property to prove here.
  other = { tenantId: randomUUID(), actorId: randomUUID(), token: `other-annex-${randomUUID()}` };
  await database.admin.query('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [other.tenantId, `other-${randomUUID().slice(0, 8)}`, 'Other tenant (fictional)', 'Synthetic.']);
  await database.admin.query(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'other admin','tenant_admin',NULL,$3)`, [other.tenantId, other.actorId, tokenHash(other.token)]);
  await database.admin.query(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'OTHER-SUP','Other supplier')`, [other.tenantId]);
  await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'OTHER-PKG','Other packaging','sales','DE','OTHER-SUP')`, [other.tenantId]);
  other.operatorId = randomUUID();
  await database.admin.query(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,city,country_code,created_by) VALUES ($1,$2,'Other Maker','Street 1','Berlin','DE',$3)`, [other.tenantId, other.operatorId, other.actorId]);
  await database.admin.query(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,'manufacturer',$3)`, [other.tenantId, other.operatorId, other.actorId]);
  const otherRecorded = await call(TECHNICAL('OTHER-PKG'), { method: 'POST', token: other.token, body: { manufacturerOperatorId: other.operatorId, fields: { generalDescription: 'The other tenant secret bottle.' } } });
  assert.equal(otherRecorded.status, 201, JSON.stringify(otherRecorded.body));
  other.documentationId = otherRecorded.body.id;
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------
// The schema half

test('migration 051 registers the three acts for the application role and for no other principal', async () => {
  const rows = (await database.admin.query(
    `SELECT action_pattern, allowed_principal FROM audit_action_registry
      WHERE action_pattern IN ('packaging.technical_documentation_recorded', 'packaging.declaration_of_conformity_recorded', 'packaging.declaration_signature_recorded')
      ORDER BY action_pattern`)).rows;
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.allowed_principal === 'openppwr_app'));
});

// ---------------------------------------------------------------------------------------------------
// Technical documentation (Annex VII)

test('before anything is recorded the documentation does not exist, and after it is recorded it reads back in three languages', async () => {
  const before = await call(TECHNICAL('PKG-A'), { as: 'read_only_auditor' });
  assertIsPlainNotFound(before, 'no documentation yet');

  const recorded = await call(TECHNICAL('PKG-A'), { method: 'POST', body: documentationBody() });
  assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
  assert.equal(recorded.body.version, 1);
  assert.equal(recorded.body.packagingId, 'PKG-A');
  assert.match(recorded.body.id, /^[0-9a-f-]{36}$/u);
  ids.documentation = recorded.body.id;

  const english = await call(TECHNICAL('PKG-A'), { as: 'read_only_auditor' });
  assert.equal(english.status, 200, JSON.stringify(english.body));
  assert.equal(english.body.kind, 'technical-documentation');
  assert.equal(english.body.status, 'COMPLETE', JSON.stringify(english.body.gaps));
  assert.equal(english.body.version, 1);
  assert.equal(english.body.manufacturer.name, 'Fictional Manufacturer GmbH');
  assert.equal(english.body.regulatoryReview, null);
  assert.equal(english.body.retention.years, 5, 'single-use packaging: five years (Article 15(3))');

  const polish = await call(`${TECHNICAL('PKG-A')}?locale=pl`, { as: 'read_only_auditor' });
  const german = await call(`${TECHNICAL('PKG-A')}?locale=de`, { as: 'read_only_auditor' });
  assert.equal(polish.status, 200);
  assert.equal(german.status, 200);
  assert.equal(polish.body.locale, 'pl');
  assert.equal(german.body.locale, 'de');
  assert.equal(german.body.regulatoryReview, 'REQUIRES HUMAN DE REGULATORY REVIEW', 'the German document carries the review marker');
  assert.notEqual(polish.body.disclaimer, english.body.disclaimer);
  assert.notEqual(german.body.disclaimer, english.body.disclaimer);

  const text = await call(`${TECHNICAL('PKG-A')}.txt`, { as: 'read_only_auditor' });
  assert.equal(text.status, 200);
  assert.match(text.headers.get('content-type'), /^text\/plain/u);
  // The two requests were generated at different instants, so the line that states the instant is set aside.
  const withoutInstant = (value) => value.replace(/^Generated: .*$/mu, 'Generated: -');
  assert.equal(withoutInstant(text.body), withoutInstant(english.body.text));

  assert.equal(await auditCount('packaging.technical_documentation_recorded'), 1, 'one act, in the chain of this tenant');
  const foreign = await database.admin.query(`SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'packaging.technical_documentation_recorded'`, [other.tenantId]);
  assert.equal(foreign.rows[0].n, 1, 'the act of the other tenant is in its own chain and not in this one');
});

test('a second record is a new version and the first stays readable; the missing points of a sparse record are listed, not refused', async () => {
  const second = await call(TECHNICAL('PKG-A'), { method: 'POST', body: documentationBody({ fields: { ...fields, intendedUse: 'Sale of sparkling water.' } }) });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(second.body.version, 2);
  const latest = await call(TECHNICAL('PKG-A'));
  assert.equal(latest.body.version, 2);
  const first = await call(`${TECHNICAL('PKG-A')}?version=1`);
  assert.equal(first.status, 200);
  assert.equal(first.body.version, 1);
  assert.notEqual(JSON.stringify(first.body.items), JSON.stringify(latest.body.items), 'the two versions say different things');
  // NEGATIVE: a version that was never recorded is an absent resource.
  assertIsPlainNotFound(await call(`${TECHNICAL('PKG-A')}?version=3`), 'version 3');

  // A record with almost nothing is accepted and says what is missing, with the point of the annex.
  const sparse = await call(TECHNICAL('PKG-B'), { method: 'POST', body: { manufacturerOperatorId: ids.manufacturer, fields: { generalDescription: 'Only this item is entered.' } } });
  assert.equal(sparse.status, 201, JSON.stringify(sparse.body));
  const document = await call(TECHNICAL('PKG-B'));
  assert.equal(document.body.status, 'INCOMPLETE');
  assert.ok(document.body.gaps.length >= 5, `${document.body.gaps.length} gaps`);
  assert.ok(document.body.gaps.some((gap) => gap.ref === 'Annex VII point 2(b)'), JSON.stringify(document.body.gaps));
  assert.ok(document.body.gaps.every((gap) => typeof gap.ref === 'string' && gap.ref.startsWith('Annex VII')));
  assert.ok(!document.body.gaps.some((gap) => gap.ref === 'Annex VII point 2(a)' && /general description/iu.test(gap.label)), 'the one item that was entered is not listed as missing');
});

test('an authorised representative is recorded with its mandate, and only with the mandate between exactly these two parties', async () => {
  const good = await call(TECHNICAL('PKG-C'), { method: 'POST', body: documentationBody({ authorisedRepresentative: { operatorId: ids.representative, mandateId: ids.mandate } }) });
  assert.equal(good.status, 201, JSON.stringify(good.body));
  const document = await call(TECHNICAL('PKG-C'));
  assert.equal(document.body.authorisedRepresentative.name, 'Fictional Representative sp. z o.o.');

  const rowsBefore = await allCounts();
  // The mandate exists and belongs to the same representative, but for another manufacturer.
  const mismatch = await call(TECHNICAL('PKG-C'), { method: 'POST', body: documentationBody({ authorisedRepresentative: { operatorId: ids.representative, mandateId: ids.strangerMandate } }) });
  assert.equal(mismatch.status, 422);
  assert.equal(mismatch.body.error.code, 'ANNEX_MANDATE_MISMATCH');
  assert.match(mismatch.body.error.message, /authorisedRepresentative\.mandateId/u);
  // The representative is not a manufacturer and a manufacturer is not a representative.
  const swapped = await call(TECHNICAL('PKG-C'), { method: 'POST', body: documentationBody({ authorisedRepresentative: { operatorId: ids.otherManufacturer, mandateId: ids.mandate } }) });
  assert.equal(swapped.body.error.code, 'ANNEX_PARTY_ROLE_MISSING');
  // A mandate that does not exist reads as an absent resource.
  assertIsPlainNotFound(await call(TECHNICAL('PKG-C'), { method: 'POST', body: documentationBody({ authorisedRepresentative: { operatorId: ids.representative, mandateId: randomUUID() } }) }), 'unknown mandate');
  // The representative without a mandate is a missing field.
  const unmandated = await call(TECHNICAL('PKG-C'), { method: 'POST', body: documentationBody({ authorisedRepresentative: { operatorId: ids.representative } }) });
  assert.equal(unmandated.body.error.code, 'ANNEX_FIELD_REQUIRED');
  assert.deepEqual(await allCounts(), rowsBefore, 'no refused request left a row or an audit event behind');
});

test('NEGATIVE: the manufacturer must hold the manufacturer role, must exist in this tenant, and must be named', async () => {
  const rowsBefore = await allCounts();
  const notManufacturer = await call(TECHNICAL('PKG-A'), { method: 'POST', body: documentationBody({ manufacturerOperatorId: ids.distributor }) });
  assert.equal(notManufacturer.status, 422);
  assert.equal(notManufacturer.body.error.code, 'ANNEX_PARTY_ROLE_MISSING');
  assertIsPlainNotFound(await call(TECHNICAL('PKG-A'), { method: 'POST', body: documentationBody({ manufacturerOperatorId: randomUUID() }) }), 'unknown operator');
  assertIsPlainNotFound(await call(TECHNICAL('PKG-A'), { method: 'POST', body: documentationBody({ manufacturerOperatorId: other.operatorId }) }), 'the other tenant operator');
  const unnamed = await call(TECHNICAL('PKG-A'), { method: 'POST', body: documentationBody({ manufacturerOperatorId: undefined }) });
  assert.equal(unnamed.body.error.code, 'ANNEX_FIELD_REQUIRED');
  assert.match(unnamed.body.error.message, /manufacturerOperatorId/u);
  const malformed = await call(TECHNICAL('PKG-A'), { method: 'POST', body: documentationBody({ manufacturerOperatorId: 'not-a-uuid' }) });
  assert.equal(malformed.body.error.code, 'ANNEX_FIELD_INVALID');
  assert.deepEqual(await allCounts(), rowsBefore);
  // POSITIVE twin: the same request with a manufacturer of this tenant is accepted.
  const accepted = await call(TECHNICAL('PKG-A'), { method: 'POST', body: documentationBody({ manufacturerOperatorId: ids.otherManufacturer }) });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert.equal(accepted.body.version, 3);
});

test('NEGATIVE: the body is read strictly - a tenant, an unknown field, a wrong type, a wrong enumeration, a text that is too long, a body that is too large', async () => {
  const rowsBefore = await allCounts();
  const refusals = [
    [{ ...documentationBody(), tenantId: randomUUID() }, 'ANNEX_FIELD_UNKNOWN', /tenantId/u],
    [{ ...documentationBody(), tenant_id: randomUUID() }, 'ANNEX_FIELD_UNKNOWN', /tenant_id/u],
    [documentationBody({ fields: { ...fields, notAnAnnexItem: 'x' } }), 'ANNEX_FIELD_UNKNOWN', /notAnAnnexItem/u],
    [documentationBody({ drawings: [{ kind: 'scheme', reference: 'S-1', secret: 'x' }] }), 'ANNEX_FIELD_UNKNOWN', /secret/u],
    [documentationBody({ fields: 'a string' }), 'ANNEX_FIELD_INVALID', /fields/u],
    [documentationBody({ drawings: 'a string' }), 'ANNEX_FIELD_INVALID', /drawings/u],
    [documentationBody({ drawings: [null] }), 'ANNEX_FIELD_INVALID', /drawings/u],
    [documentationBody({ standards: Array.from({ length: 201 }, () => ({})) }), 'ANNEX_FIELD_INVALID', /standards/u],
    [documentationBody({ fields: { ...fields, generalDescription: 42 } }), 'ANNEX_FIELD_INVALID', /generalDescription/u],
    [documentationBody({ fields: { ...fields, generalDescription: 'x'.repeat(20_001) } }), 'REQUEST_TOO_LARGE', null],
    [documentationBody({ reusability: 'sometimes' }), 'ANNEX_FIELD_INVALID', /reusability/u],
    [documentationBody({ placedOnMarketOn: '2026-02-30' }), 'ANNEX_FIELD_INVALID', /placedOnMarketOn/u],
    [documentationBody({ drawings: [{ kind: 'photograph', reference: 'P-1' }] }), 'ANNEX_FIELD_INVALID', /kind/u],
    [documentationBody({ drawings: [{ kind: 'scheme' }] }), 'ANNEX_FIELD_REQUIRED', /reference/u],
    [documentationBody({ standards: [{ kind: 'common_specification', reference: 'CS-1', appliedScope: 'partial' }] }), 'ANNEX_FIELD_COMBINATION_INVALID', /appliedParts/u],
    [documentationBody({ standards: [{ kind: 'other_technical_specification', reference: 'ISO 1', appliedScope: 'full' }] }), 'ANNEX_FIELD_COMBINATION_INVALID', /appliedScope/u],
  ];
  for (const [body, code, field] of refusals) {
    const response = await call(TECHNICAL('PKG-A'), { method: 'POST', body });
    assert.equal(response.body?.error?.code, code, `${code} expected, got ${JSON.stringify(response.body)}`);
    assert.ok([400, 413, 422].includes(response.status), `${code}: status ${response.status}`);
    if (field) assert.match(response.body.error.message, field, code);
  }
  assert.equal((await call(TECHNICAL('PKG-A'), { method: 'POST', raw: '[1,2]' })).body.error.code, 'REQUEST_BODY_INVALID');
  assert.equal((await call(TECHNICAL('PKG-A'), { method: 'POST', raw: 'not json' })).status, 400);
  assert.deepEqual(await allCounts(), rowsBefore, 'nothing was written by any refused request');
  // POSITIVE twin: the same request with the fields the endpoint knows.
  assert.equal((await call(TECHNICAL('PKG-A'), { method: 'POST', body: documentationBody({ reusability: 'reusable' }) })).status, 201);
});

// ---------------------------------------------------------------------------------------------------
// Declaration (Annex VIII) and its signature

test('a declaration is unsigned until a signature is recorded, and the signature binds exactly one version', async () => {
  const absent = await call(DECLARATION('PKG-A'), { as: 'read_only_auditor' });
  assertIsPlainNotFound(absent, 'no declaration yet');

  const recorded = await call(DECLARATION('PKG-A'), { method: 'POST', as: 'compliance_manager', body: declarationBody(ids.documentation) });
  assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
  assert.equal(recorded.body.version, 1);
  ids.declaration = recorded.body.id;

  const unsigned = await call(DECLARATION('PKG-A'), { as: 'read_only_auditor' });
  assert.equal(unsigned.status, 200, JSON.stringify(unsigned.body));
  assert.equal(unsigned.body.status, 'COMPLETE_UNSIGNED', JSON.stringify(unsigned.body.gaps));
  assert.deepEqual(unsigned.body.gaps, []);
  assert.equal(unsigned.body.signature.state, 'NONE');

  const signed = await call(SIGNATURES('PKG-A'), { method: 'POST', as: 'compliance_manager', body: signatureBody(1) });
  assert.equal(signed.status, 201, JSON.stringify(signed.body));
  assert.match(signed.body.contentSha256, /^[0-9a-f]{64}$/u);
  assert.equal(signed.body.version, 1);

  const afterSigning = await call(DECLARATION('PKG-A'), { as: 'read_only_auditor' });
  assert.equal(afterSigning.body.status, 'COMPLETE_SIGNATURE_RECORDED');
  assert.equal(afterSigning.body.signature.state, 'RECORDED');
  for (const locale of ['pl', 'de']) {
    const localised = await call(`${DECLARATION('PKG-A')}?locale=${locale}`, { as: 'read_only_auditor' });
    assert.equal(localised.status, 200);
    assert.equal(localised.body.locale, locale);
    assert.equal(localised.body.status, 'COMPLETE_SIGNATURE_RECORDED');
    if (locale === 'de') assert.equal(localised.body.regulatoryReview, 'REQUIRES HUMAN DE REGULATORY REVIEW');
  }
  assert.match((await call(`${DECLARATION('PKG-A')}.txt`)).body, /DoC-2026-0001/u);
});

test('NEGATIVE: a signature on a declaration that still lacks items of Annex VIII is refused with the list of what is missing, and nothing is written', async () => {
  // A second version with almost nothing entered. The statement of the manufacturer is recorded, the items are not.
  const sparse = await call(DECLARATION('PKG-A'), { method: 'POST', as: 'compliance_manager', body: { documentationId: ids.documentation, manufacturerOperatorId: ids.manufacturer, manufacturerConfirmsConformityDemonstrated: true } });
  assert.equal(sparse.status, 201, JSON.stringify(sparse.body));
  assert.equal(sparse.body.version, 2);
  const signaturesBefore = await count('eu_declaration_signatures');
  const auditBefore = await auditCount('packaging.declaration_signature_recorded');

  const refused = await call(SIGNATURES('PKG-A'), { method: 'POST', as: 'compliance_manager', body: signatureBody(2) });
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.equal(refused.body.error.code, 'ANNEX_DECLARATION_INCOMPLETE');
  assert.ok(Array.isArray(refused.body.error.missingItems) && refused.body.error.missingItems.length >= 3, JSON.stringify(refused.body));
  assert.ok(refused.body.error.missingItems.every((item) => /^Annex VIII/u.test(item.ref) && typeof item.label === 'string' && item.label.length > 0));
  assert.equal(await count('eu_declaration_signatures'), signaturesBefore);
  assert.equal(await auditCount('packaging.declaration_signature_recorded'), auditBefore);

  // The text follows the language of the request and is three different texts.
  const texts = {};
  for (const locale of ['en', 'pl', 'de']) {
    const localised = await call(SIGNATURES('PKG-A'), { method: 'POST', as: 'compliance_manager', body: signatureBody(2), headers: { 'accept-language': locale } });
    assert.equal(localised.body.error.code, 'ANNEX_DECLARATION_INCOMPLETE');
    texts[locale] = localised.body.error.message;
  }
  assert.equal(new Set(Object.values(texts)).size, 3, JSON.stringify(texts));
  assert.match(texts.pl, /podpis/u);
  assert.match(texts.de, /Unterschrift/u);

  // POSITIVE twin: version 1 of the same packaging, complete, is signed by the same role with the same body shape.
  const twin = await call(SIGNATURES('PKG-A'), { method: 'POST', as: 'compliance_manager', body: signatureBody(1, { signatureReference: 'Archive A-13' }) });
  assert.equal(twin.status, 201, JSON.stringify(twin.body));

  // The missing list is carried by this one code only: another 422 has no such field.
  const other422 = await call(SIGNATURES('PKG-A'), { method: 'POST', as: 'compliance_manager', body: signatureBody(1, { signatureMethod: 'by_shouting' }) });
  assert.equal(other422.body.error.code, 'ANNEX_FIELD_INVALID');
  assert.equal(other422.body.error.missingItems, undefined);
});

test('NEGATIVE: the signature block is read strictly, the version must exist, and the signatory fields are required', async () => {
  const rowsBefore = await allCounts();
  const refusals = [
    [signatureBody(1, { tenantId: randomUUID() }), 'ANNEX_FIELD_UNKNOWN', /tenantId/u],
    [signatureBody(undefined), 'ANNEX_FIELD_REQUIRED', /version/u],
    [signatureBody('1'), 'ANNEX_FIELD_INVALID', /version/u],
    [signatureBody(0), 'ANNEX_FIELD_INVALID', /version/u],
    [signatureBody(1.5), 'ANNEX_FIELD_INVALID', /version/u],
    [signatureBody(1, { signatoryName: '' }), 'ANNEX_FIELD_REQUIRED', /signatoryName/u],
    [signatureBody(1, { dateOfIssue: undefined }), 'ANNEX_FIELD_REQUIRED', /dateOfIssue/u],
    [signatureBody(1, { dateOfIssue: '21.12.2026' }), 'ANNEX_FIELD_INVALID', /dateOfIssue/u],
    [signatureBody(1, { signatureMethod: undefined }), 'ANNEX_FIELD_INVALID', /signatureMethod/u],
  ];
  for (const [body, code, field] of refusals) {
    const response = await call(SIGNATURES('PKG-A'), { method: 'POST', as: 'compliance_manager', body });
    assert.equal(response.body?.error?.code, code, `${code} expected, got ${JSON.stringify(response.body)}`);
    assert.match(response.body.error.message, field);
  }
  assertIsPlainNotFound(await call(SIGNATURES('PKG-A'), { method: 'POST', as: 'compliance_manager', body: signatureBody(99) }), 'version 99');
  assertIsPlainNotFound(await call(SIGNATURES('PKG-C'), { method: 'POST', as: 'compliance_manager', body: signatureBody(1) }), 'a packaging with no declaration');
  assert.deepEqual(await allCounts(), rowsBefore);
});

test('NEGATIVE: a declaration needs its documentation, a manufacturer, and details that fit each other', async () => {
  const rowsBefore = await allCounts();
  const post = (body) => call(DECLARATION('PKG-B'), { method: 'POST', as: 'compliance_manager', body });
  assert.equal((await post({ ...declarationBody(ids.documentation), documentationId: undefined })).body.error.code, 'ANNEX_FIELD_REQUIRED');
  assert.equal((await post({ ...declarationBody(ids.documentation), documentationId: 'nope' })).body.error.code, 'ANNEX_FIELD_INVALID');
  assert.equal((await post({ ...declarationBody(ids.documentation), manufacturerOperatorId: ids.distributor })).body.error.code, 'ANNEX_PARTY_ROLE_MISSING');
  assert.equal((await post({ ...declarationBody(ids.documentation), authorisedRepresentativeOperatorId: ids.otherManufacturer })).body.error.code, 'ANNEX_PARTY_ROLE_MISSING');
  assert.equal((await post({ ...declarationBody(ids.documentation), tenantId: randomUUID() })).body.error.code, 'ANNEX_FIELD_UNKNOWN');
  assert.equal((await post({ ...declarationBody(ids.documentation), fields: { declarationNumber: 'x', mystery: 'y' } })).body.error.code, 'ANNEX_FIELD_UNKNOWN');
  // Item 5: a reference and the statement that none applies exclude each other, and `false` is not a statement.
  const both = await post(declarationBody(ids.documentation, { fields: { otherUnionActsReference: 'Directive 2000/0/EC' } }));
  assert.equal(both.body.error.code, 'ANNEX_FIELD_COMBINATION_INVALID');
  assert.equal((await post(declarationBody(ids.documentation, { otherUnionActsNoneApplicable: false }))).body.error.code, 'ANNEX_FIELD_COMBINATION_INVALID');
  // Item 7: notified body details only when a notified body is applicable.
  const notified = await post(declarationBody(ids.documentation, { notifiedBodyApplicable: false, fields: { notifiedBodyName: 'Notified Body 1234' } }));
  assert.equal(notified.body.error.code, 'ANNEX_FIELD_COMBINATION_INVALID');
  assert.equal((await post(declarationBody(ids.documentation, { notifiedBodyApplicable: 'yes' }))).body.error.code, 'ANNEX_FIELD_INVALID');
  // A documentation of another packaging and a documentation of another tenant read as absent.
  assertIsPlainNotFound(await post(declarationBody(ids.documentation)), 'documentation of PKG-A on PKG-B');
  assertIsPlainNotFound(await post(declarationBody(other.documentationId)), 'documentation of the other tenant');
  assertIsPlainNotFound(await post(declarationBody(randomUUID())), 'unknown documentation');
  assert.deepEqual(await allCounts(), rowsBefore);

  // POSITIVE twins: the declaration of PKG-B against the documentation of PKG-B, with a notified body that is applicable.
  const documentation = (await call(TECHNICAL('PKG-B'))).body;
  const documentationId = (await database.admin.query('SELECT id FROM technical_documentation WHERE tenant_id = $1 AND packaging_id = $2 ORDER BY version DESC LIMIT 1', [tenantId, 'PKG-B'])).rows[0].id;
  assert.equal(documentation.packaging.id, 'PKG-B');
  const withBody = await post(declarationBody(documentationId, {
    notifiedBodyApplicable: true, otherUnionActsNoneApplicable: undefined,
    fields: { notifiedBodyName: 'Notified Body 1234', notifiedBodyAddress: 'Rue 1, Brussels', notifiedBodyNumber: '1234', notifiedBodyIntervention: 'Module B', notifiedBodyCertificateDetails: 'EU-2026-1', otherUnionActsReference: 'Directive 2000/0/EC' },
  }));
  assert.equal(withBody.status, 201, JSON.stringify(withBody.body));
  const statementOnly = await post(declarationBody(documentationId, { manufacturerConfirmsConformityDemonstrated: false }));
  assert.equal(statementOnly.status, 201, 'a recorded "not demonstrated" is a statement of the manufacturer, not an error');
  const read = await call(DECLARATION('PKG-B'));
  assert.notEqual(read.body.status, 'COMPLETE_UNSIGNED', 'a declaration whose manufacturer states "not demonstrated" is never presented as ready to sign');
  const refused = await call(SIGNATURES('PKG-B'), { method: 'POST', as: 'compliance_manager', body: signatureBody(2) });
  assert.equal(refused.status, 422);
  assert.ok(['ANNEX_DECLARATION_INCOMPLETE', 'ANNEX_MANUFACTURER_STATEMENT_MISSING'].includes(refused.body.error.code), refused.body.error.code);
});

// ---------------------------------------------------------------------------------------------------
// Permissions, authentication, identifiers and tenants

test('NEGATIVE: without the permission every route answers the same 404 as for an absent resource, and nothing is written', async () => {
  const rowsBefore = await allCounts();
  const absent = await call(TECHNICAL('PKG-NEVER-IMPORTED'), { as: 'read_only_auditor' });
  assertIsPlainNotFound(absent, 'an absent packaging');

  const matrix = [
    // route, method, body, roles that are allowed, roles that are not
    [TECHNICAL('PKG-A'), 'GET', undefined, ['tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor'], ['supplier_user']],
    [DECLARATION('PKG-A'), 'GET', undefined, ['tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor'], ['supplier_user']],
  ];
  for (const [path, method, body, allowed, denied] of matrix) {
    for (const role of allowed) assert.equal((await call(path, { method, as: role, body })).status, 200, `${method} ${path} as ${role}`);
    for (const role of denied) {
      const refused = await call(path, { method, as: role, body });
      assert.deepEqual(refused.body, absent.body, `${method} ${path} as ${role} must read as absent`);
      assert.equal(refused.status, 404);
    }
  }

  // Writes. The refusal must be the 404 of an absent resource even when the body would have been accepted.
  const writes = [
    [TECHNICAL('PKG-C'), documentationBody(), ['packaging_editor', 'compliance_manager', 'tenant_admin'], ['read_only_auditor', 'evidence_contributor', 'evidence_reviewer', 'supplier_user']],
    [DECLARATION('PKG-C'), (documentationId) => declarationBody(documentationId), ['compliance_manager', 'tenant_admin'], ['packaging_editor', 'read_only_auditor', 'evidence_contributor', 'evidence_reviewer', 'supplier_user']],
    [SIGNATURES('PKG-A'), signatureBody(1), ['compliance_manager', 'tenant_admin'], ['packaging_editor', 'read_only_auditor', 'evidence_contributor', 'evidence_reviewer', 'supplier_user']],
  ];
  const documentationOfC = (await database.admin.query('SELECT id FROM technical_documentation WHERE tenant_id = $1 AND packaging_id = $2 ORDER BY version DESC LIMIT 1', [tenantId, 'PKG-C'])).rows[0].id;
  for (const [path, body, allowed, denied] of writes) {
    const build = typeof body === 'function' ? body(documentationOfC) : body;
    const beforeDenied = await allCounts();
    for (const role of denied) {
      const refused = await call(path, { method: 'POST', as: role, body: build });
      assert.deepEqual(refused.body, absent.body, `POST ${path} as ${role} must read as absent`);
      assert.equal(refused.status, 404);
    }
    assert.deepEqual(await allCounts(), beforeDenied, `POST ${path}: the denied roles wrote nothing`);
    // The allowed roles are accepted with the same body.
    for (const role of allowed) {
      const accepted = await call(path, { method: 'POST', as: role, body: build });
      assert.equal(accepted.status, 201, `POST ${path} as ${role}: ${JSON.stringify(accepted.body)}`);
    }
  }
  assert.ok((await allCounts()).documentation > rowsBefore.documentation);
});

test('NEGATIVE: without a token every route is refused before any work, and with one the same request is served', async () => {
  const requests = [
    [TECHNICAL('PKG-A'), 'GET'], [TECHNICAL('PKG-A'), 'POST', documentationBody()],
    [DECLARATION('PKG-A'), 'GET'], [DECLARATION('PKG-A'), 'POST', declarationBody(ids.documentation)],
    [SIGNATURES('PKG-A'), 'POST', signatureBody(1)],
  ];
  const rowsBefore = await allCounts();
  for (const [path, method, body] of requests) {
    const refused = await call(path, { method, body, anonymous: true });
    assert.equal(refused.status, 401, `${method} ${path}`);
    assert.equal(refused.body.error.code, 'AUTHENTICATION_REQUIRED');
    const wrong = await call(path, { method, body, token: 'not-a-token' });
    assert.equal(wrong.status, 401, `${method} ${path} with a wrong token`);
  }
  assert.deepEqual(await allCounts(), rowsBefore);
  assert.equal((await call(TECHNICAL('PKG-A'), { as: 'read_only_auditor' })).status, 200);
});

test('NEGATIVE: another tenant never sees, writes to or refers to this tenant, and the answer is the plain 404', async () => {
  const rowsBefore = await allCounts();
  // Reading the other tenant's packaging as this tenant.
  assertIsPlainNotFound(await call(TECHNICAL('OTHER-PKG'), { as: 'tenant_admin' }), 'read of OTHER-PKG documentation');
  assertIsPlainNotFound(await call(DECLARATION('OTHER-PKG'), { as: 'tenant_admin' }), 'read of OTHER-PKG declaration');
  assertIsPlainNotFound(await call(TECHNICAL('OTHER-PKG'), { method: 'POST', as: 'tenant_admin', body: documentationBody() }), 'write to OTHER-PKG');
  assertIsPlainNotFound(await call(DECLARATION('OTHER-PKG'), { method: 'POST', as: 'tenant_admin', body: declarationBody(other.documentationId, { manufacturerOperatorId: other.operatorId }) }), 'declaration for OTHER-PKG');
  assertIsPlainNotFound(await call(SIGNATURES('OTHER-PKG'), { method: 'POST', as: 'tenant_admin', body: signatureBody(1) }), 'signature for OTHER-PKG');
  // The other tenant reading this tenant's packaging is refused in the same way.
  assertIsPlainNotFound(await call(TECHNICAL('PKG-A'), { token: other.token }), 'the other tenant reads PKG-A');
  assertIsPlainNotFound(await call(DECLARATION('PKG-A'), { token: other.token }), 'the other tenant reads the declaration of PKG-A');
  assert.deepEqual(await allCounts(), rowsBefore);
  // POSITIVE twin: the other tenant reads its own document, and it says what the other tenant wrote.
  const own = await call(TECHNICAL('OTHER-PKG'), { token: other.token });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  assert.equal(own.body.manufacturer.name, 'Other Maker');
  assert.ok(!JSON.stringify(own.body).includes('Fictional Manufacturer GmbH'), 'nothing of this tenant is in the other tenant document');
  // The other tenant's own declaration against its own documentation is accepted.
  const ownDeclaration = await call(DECLARATION('OTHER-PKG'), { method: 'POST', token: other.token, body: { documentationId: other.documentationId, manufacturerOperatorId: other.operatorId } });
  assert.equal(ownDeclaration.status, 201, JSON.stringify(ownDeclaration.body));
});

test('NEGATIVE: a malformed identifier or query value is refused before it reaches a query, and the well-formed twin is served', async () => {
  const absent = await call(TECHNICAL('PKG-NEVER-IMPORTED'));
  for (const bad of ['%01', 'x'.repeat(300), '%00']) {
    for (const path of [TECHNICAL(bad), DECLARATION(bad), SIGNATURES(bad)]) {
      const response = await call(path, { method: path.endsWith('signatures') ? 'POST' : 'GET', as: 'compliance_manager', body: path.endsWith('signatures') ? signatureBody(1) : undefined });
      assert.deepEqual(response.body, absent.body, path.slice(0, 80));
      assert.equal(response.status, 404);
    }
  }
  // Query values.
  for (const query of ['version=0', 'version=abc', 'version=1.5', 'version=-1', 'version=1&version=2', 'version=1000000000']) {
    const response = await call(`${TECHNICAL('PKG-A')}?${query}`);
    assert.equal(response.status, 422, query);
    assert.equal(response.body.error.code, 'ANNEX_FIELD_INVALID', query);
  }
  // `format` is no query parameter of /v2 (the formats are the .txt and .pdf routes): the strict query reader refuses it before the handler runs.
  for (const query of ['format=xml', 'format[]=text', 'format=text']) assert.equal((await call(`${TECHNICAL('PKG-A')}?${query}`)).status, 400, query);
  for (const query of ['locale=fr', 'locale=', 'locale[]=pl', 'locale=PL']) {
    const response = await call(`${TECHNICAL('PKG-A')}?${query}`);
    assert.equal(response.status, 409, query);
    assert.equal(response.body.error.code, 'LOCALE_NOT_AVAILABLE', query);
  }
  assert.equal((await call(`${TECHNICAL('PKG-A')}?version=1&locale=pl`)).status, 200);
  assert.equal((await call(`${DECLARATION('PKG-A')}.txt?version=1&locale=de`)).status, 200);
});

// ---------------------------------------------------------------------------------------------------
// Audit

test('the audit chain records each act without the wording of a document or the name of a signatory, and still verifies', async () => {
  for (const action of ['packaging.technical_documentation_recorded', 'packaging.declaration_of_conformity_recorded', 'packaging.declaration_signature_recorded']) {
    assert.ok(await auditCount(action) >= 1, `${action} recorded`);
  }
  const payloads = (await database.admin.query(
    `SELECT string_agg(payload::text, E'\n') AS text FROM audit_events WHERE tenant_id = $1 AND action IN
       ('packaging.technical_documentation_recorded', 'packaging.declaration_of_conformity_recorded', 'packaging.declaration_signature_recorded')`, [tenantId])).rows[0].text;
  for (const secret of ['Erika Mustermann', 'Managing director', 'Berlin', 'Archive A-12', 'fictional glass bottle', 'DoC-2026-0001', 'Sale of still water', 'Closure: steel']) {
    assert.ok(!payloads.includes(secret), `the audit payloads must not carry "${secret}"`);
  }
  assert.match(payloads, /"signatureMethod":\s*"handwritten_on_printout"/u);
  assert.match(payloads, /"contentSha256":\s*"[0-9a-f]{64}"/u);
  const verified = await call('/v2/audit/verify', { as: 'read_only_auditor' });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.equal(verified.body.valid, true, JSON.stringify(verified.body));
});

test('the records are append-only for the runtime role, so the API has no way to alter or remove one', async () => {
  const privileges = (await database.admin.query(
    `SELECT t AS table_name, has_table_privilege('openppwr_app', t, 'UPDATE') AS u, has_table_privilege('openppwr_app', t, 'DELETE') AS d
       FROM unnest(ARRAY['technical_documentation','technical_documentation_drawings','technical_documentation_standards','technical_documentation_test_reports','eu_declarations_of_conformity','eu_declaration_signatures']) AS t`)).rows;
  assert.equal(privileges.length, 6);
  assert.ok(privileges.every((row) => row.u === false && row.d === false), JSON.stringify(privileges));
  // No route changes or removes one either: the verbs that would are not routed.
  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    for (const path of [TECHNICAL('PKG-A'), DECLARATION('PKG-A'), SIGNATURES('PKG-A')]) {
      const response = await call(path, { method, as: 'tenant_admin', body: {} });
      assert.equal(response.status, 404, `${method} ${path}`);
    }
  }
  // POSITIVE twin: the verbs that are routed work on the same paths.
  assert.equal((await call(TECHNICAL('PKG-A'), { as: 'tenant_admin' })).status, 200);
});

// ---------------------------------------------------------------------------------------------------
// Error texts

test('every annex error code has three different texts that state what is missing and nothing about conformity', async () => {
  const codes = errorMessageCodes().filter((code) => code.startsWith('ANNEX_'));
  assert.deepEqual(codes.sort(), [
    'ANNEX_DECLARATION_INCOMPLETE', 'ANNEX_FIELD_COMBINATION_INVALID', 'ANNEX_FIELD_INVALID', 'ANNEX_FIELD_REQUIRED', 'ANNEX_FIELD_UNKNOWN',
    'ANNEX_MANDATE_MISMATCH', 'ANNEX_MANUFACTURER_STATEMENT_MISSING', 'ANNEX_PARTY_ROLE_MISSING', 'ANNEX_VERSION_CONFLICT',
    // Annex VII exclusion statements (migration 077): same rule for their texts.
    'ANNEX_VII_EXCLUSION_ALREADY_RECORDED', 'ANNEX_VII_EXCLUSION_ALREADY_SUPERSEDED', 'ANNEX_VII_EXCLUSION_DATE_INVALID', 'ANNEX_VII_EXCLUSION_DATE_IN_FUTURE',
    'ANNEX_VII_EXCLUSION_FIELD_INVALID', 'ANNEX_VII_EXCLUSION_FIELD_NOT_APPLICABLE', 'ANNEX_VII_EXCLUSION_FIELD_REQUIRED', 'ANNEX_VII_EXCLUSION_FIELD_UNKNOWN',
    'ANNEX_VII_EXCLUSION_PERIOD_INVALID', 'ANNEX_VII_EXCLUSION_RECORD_IMMUTABLE', 'ANNEX_VII_EXCLUSION_RECORD_SHAPE_INVALID', 'ANNEX_VII_EXCLUSION_REFERENCE_NOT_FOUND', 'ANNEX_VII_EXCLUSION_SUPERSEDES_MISMATCH',
  ]);
  const forbidden = /conform|complian|zgodn|konform|legal advice|unlawful|illegal|rechtswidrig|bezprawn/iu;
  for (const code of codes) {
    const texts = ['en', 'pl', 'de'].map((locale) => errorMessageTemplate(locale, code));
    assert.ok(texts.every((text) => typeof text === 'string' && text.trim().length > 20), `${code} has a text in every language`);
    assert.equal(new Set(texts).size, 3, `${code}: three different texts`);
    for (const text of texts) assert.doesNotMatch(text, forbidden, `${code}: ${text}`);
  }
  // The messages that actually reach a caller, in each language, for a refusal the API raises.
  const messages = {};
  for (const locale of ['en', 'pl', 'de']) {
    const response = await call(TECHNICAL('PKG-A'), { method: 'POST', body: { ...documentationBody(), tenantId: randomUUID() }, headers: { 'accept-language': locale } });
    assert.equal(response.body.error.code, 'ANNEX_FIELD_UNKNOWN');
    assert.match(response.body.error.message, /tenantId/u, 'the field name is carried and never translated');
    messages[locale] = response.body.error.message;
    assert.doesNotMatch(response.body.error.message, forbidden);
  }
  assert.equal(new Set(Object.values(messages)).size, 3, JSON.stringify(messages));
});
