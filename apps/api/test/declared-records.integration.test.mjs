// The records of migrations 120 to 123 end to end on a real database: entered through `/v2`, read by the rules of
// `docs/examples/fragments/ppwr-k1-declared-records.json` in an assessment run. Every rule is shown with the outcome for no record
// (UNKNOWN, never PASS), for a satisfied record and, where a record can say so, for a violation.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/declared-records.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import { generateTechnicalDocumentation } from '@openppwr/dossier/technical-documentation';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { runAssessments } from '../src/assessment-service.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
let identity;
let manufacturerId;
const storageRoot = resolve('.runtime-test', `declared-${randomUUID()}`);

const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }, { id: 'SUP-2', name: 'Fictional supplier two' }],
  materials: [{ id: 'MAT-PAPER', name: 'Fictional board', family: 'paper', isPlastic: false }],
  components: [
    { id: 'CMP-1', name: 'Board body', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 100 },
    { id: 'CMP-2', name: 'Board lid', materialId: 'MAT-PAPER', supplierId: 'SUP-2', massG: 10 },
  ],
  packaging: ['LINKS', 'LANG', 'REFUSAL', 'MARKS'].map((id) => ({
    id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 0, reusable: false,
    bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-1', quantity: 1, unit: 'piece' }, { componentId: 'CMP-2', quantity: 1, unit: 'piece' }] },
  })),
};

async function call(path, { as = 'packaging_editor', method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${identities[as].token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
const post = async (path, body, options = {}) => {
  const answer = await call(path, { ...options, method: 'POST', body });
  assert.equal(answer.status, 201, `${path}: ${JSON.stringify(answer.body)}`);
  return answer.body;
};

// The outcome of one rule for one packaging in a run made now (`at` for the rules of 2030).
async function outcome(packagingId, ruleId, at = '2026-12-01T12:00:00.000Z') {
  const run = await runAssessments(pool, identity, { packagingIds: [packagingId], at: new Date(at) });
  return run.results.find((item) => item.packagingId === packagingId && item.ruleId === ruleId)?.outcome ?? null;
}

before(async () => {
  database = await startTestDatabase('api-declared');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const secret = `declared-${randomUUID()}-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, routeModules: (await import('../src/route-modules.mjs')).ROUTE_MODULES });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  tenantId = bootstrapped.tenantId;
  identities = bootstrapped.identities;
  identity = { tenantId, actorId: identities.compliance_manager.id, credentialHash: tokenHash(identities.compliance_manager.token) };
  const imported = await fetch(`${baseUrl}/v2/imports?kind=master-data&mode=apply`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'declared-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  await database.admin.query('UPDATE packaging SET country = $2 WHERE tenant_id = $1', [tenantId, 'DE']);

  const fragment = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'fragments', 'ppwr-k1-declared-records.json'), 'utf8'));
  const pack = { schemaVersion: fragment.schemaVersion, packageId: 'declared-records-test', packageVersion: '1.0.0', issuer: 'test', issuedAt: '2026-12-01T00:00:00.000Z', jurisdiction: 'EU', rules: fragment.rules };
  await post('/v2/rule-packages', pack, { as: 'tenant_admin' });

  const operator = await post('/v2/economic-operators', { legalName: 'Fictional maker', address: { line: 'Musterstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE' } }, { as: 'compliance_manager' });
  manufacturerId = operator.id;
  await post(`/v2/economic-operators/${manufacturerId}/roles`, { role: 'manufacturer' }, { as: 'compliance_manager' });
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const RESULTS_LINKED = 'PPWR-ART5-6-RESULTS-LINKED-TO-TEST-REPORTS';
const documentation = (testReports) => ({ manufacturerOperatorId: manufacturerId, testReports });
const metal = (metalName) => ({ componentId: 'CMP-1', metal: metalName, value: 1, valueUnit: 'mg/kg', valueQualifier: 'measured' });
const technicalDocumentation = (packagingId, generatedAt) => withTenantTransaction(pool, identity,
  (client) => generateTechnicalDocumentation(client, { packagingId, ...(generatedAt ? { generatedAt } : {}) }));

const SUPPLIER_LANGUAGE = 'PPWR-ART16-1-SUPPLIER-INFORMATION-LANGUAGE';
const DECLARATION_LANGUAGES = 'PPWR-ART39-2-DECLARATION-LANGUAGES';

test('Articles 16(1) and 39(2): languages are compared as data; no record is UNKNOWN, a recorded mismatch is FAIL whatever else is missing', async () => {
  const route = '/v2/packaging/LANG/language-records';
  const body = (recordKind, languageCode, extra = {}) => ({ recordKind, languageCode, applies: true, statedOn: '2026-11-01', ...extra });
  const record = (recordKind, languageCode, extra) => post(route, body(recordKind, languageCode, extra));
  const refused = async (input) => (await call(route, { method: 'POST', body: input })).body.error.code;
  assert.equal(await outcome('LANG', SUPPLIER_LANGUAGE), 'UNKNOWN');
  assert.equal(await outcome('LANG', DECLARATION_LANGUAGES), 'UNKNOWN');
  await post('/v2/packaging/LANG/statements', { statementKind: 'art_39_2_declaration_languages_cover_markets_of_placing', statementValue: true, statedOn: '2026-11-01' });
  assert.equal(await outcome('LANG', DECLARATION_LANGUAGES), 'UNKNOWN', 'a statement recorded as true alone no longer gives PASS');

  assert.equal(await refused(body('required_by_member_state', 'de')), 'LANGUAGE_RECORD_FIELD_REQUIRED');
  assert.equal(await refused(body('technical_documentation', 'DE')), 'LANGUAGE_RECORD_FIELD_INVALID');
  assert.equal(await refused(body('supplier_information', 'de', { supplierId: 'SUP-404' })), 'LANGUAGE_RECORD_REFERENCE_NOT_FOUND');

  await record('understood_by_manufacturer', 'de');
  await record('supplier_information', 'de', { supplierId: 'SUP-1' });
  assert.equal(await outcome('LANG', SUPPLIER_LANGUAGE), 'UNKNOWN', 'the second supplier has no language');
  const french = await record('supplier_information', 'fr', { supplierId: 'SUP-2' });
  assert.equal(await outcome('LANG', SUPPLIER_LANGUAGE), 'FAIL');
  await record('supplier_information', 'fr', { supplierId: 'SUP-2', applies: false, supersedesId: french.id });
  assert.equal(await outcome('LANG', SUPPLIER_LANGUAGE), 'UNKNOWN', 'a withdrawn record is no longer a mismatch');
  await record('supplier_information', 'de', { supplierId: 'SUP-2' });
  assert.equal(await outcome('LANG', SUPPLIER_LANGUAGE), 'PASS');

  await post('/v2/packaging/LANG/markets', { countryCode: 'DE' }, { as: 'compliance_manager' });
  await record('declaration_of_conformity', 'en');
  assert.equal(await outcome('LANG', DECLARATION_LANGUAGES), 'UNKNOWN', 'the Member State has no recorded required language');
  await record('required_by_member_state', 'de', { countryCode: 'DE' });
  assert.equal(await outcome('LANG', DECLARATION_LANGUAGES), 'FAIL');
  await record('declaration_of_conformity', 'de');
  assert.equal(await outcome('LANG', DECLARATION_LANGUAGES), 'PASS');

  await record('technical_documentation', 'de');
  await post('/v2/packaging/LANG/technical-documentation', documentation([{ reference: 'LAB-1' }]));
  const shown = await technicalDocumentation('LANG');
  assert.ok(shown.items.some((entry) => entry.ref === 'Article 16(1)' && entry.value === 'de'));
  assert.ok(shown.items.some((entry) => entry.ref === 'Article 39(2)' && entry.value === 'de, en'));
});

const NOT_REFUSED = 'PPWR-ART6-10-INNOVATIVE-STATUS-NOT-REFUSED';

test('Article 6(10): a recorded refusal of the authority is FAIL; no record is never PASS', async () => {
  const route = '/v2/packaging/REFUSAL/innovative-decisions';
  await post('/v2/packaging/LINKS/innovative-notification', { notifiedOn: '2026-10-01', statedOn: '2026-11-01' });
  assert.equal(await outcome('LINKS', NOT_REFUSED, '2030-06-01T12:00:00.000Z'), 'UNKNOWN', 'a notification with no decision recorded is not silence');
  const at = '2030-06-01T12:00:00.000Z';
  assert.equal(await outcome('REFUSAL', NOT_REFUSED, at), 'NOT_APPLICABLE', 'nothing recorded: the rule does not apply, it does not pass');
  assert.equal((await call(route, { method: 'POST', body: { countryCode: 'DE', decision: 'considered_not_innovative', statedOn: '2026-11-01' } })).body.error.code, 'INNOVATIVE_DECISION_FIELD_REQUIRED');
  const none = await post(route, { countryCode: 'DE', decision: 'no_decision_received', statedOn: '2026-11-01' });
  assert.equal(await outcome('REFUSAL', NOT_REFUSED, at), 'PASS');
  await post(route, { countryCode: 'DE', decision: 'considered_not_innovative', decidedOn: '2026-11-02', statedOn: '2026-11-03', supersedesId: none.id });
  assert.equal(await outcome('REFUSAL', NOT_REFUSED, at), 'FAIL');
  await post(route, { countryCode: 'FR', decision: 'considered_innovative', decidedOn: '2026-11-02', statedOn: '2026-11-03' });
  assert.equal(await outcome('REFUSAL', NOT_REFUSED, at), 'FAIL', 'an acceptance elsewhere does not lift a refusal');
});

const MARKS = 'PPWR-ART12-8-MARKS-INVENTORY-NONE-MISLEADING';

test('Article 12(8): the inventory of marks; an empty or unjudged inventory is UNKNOWN, a misleading mark is FAIL', async () => {
  const route = '/v2/packaging/MARKS/marks';
  const mark = (markReference, extra = {}) => ({ markReference, markKind: 'symbol', description: 'Loop symbol', concerns: 'waste_management_options', present: true, statedOn: '2026-11-01', ...extra });
  assert.equal(await outcome('MARKS', MARKS), 'UNKNOWN', 'no inventory');
  await post(route, mark('M-1', { likelyToMislead: false }));
  assert.equal(await outcome('MARKS', MARKS), 'PASS');
  const unjudged = await post(route, mark('M-2'));
  assert.equal(await outcome('MARKS', MARKS), 'UNKNOWN', 'one entry is not judged');
  await post(route, mark('M-3', { likelyToMislead: true }));
  assert.equal(await outcome('MARKS', MARKS), 'FAIL', 'a recorded violation is not hidden by an entry without a judgement');
  assert.equal((await call(route, { method: 'POST', body: mark('M-1') })).body.error.code, 'PACKAGING_MARK_ALREADY_RECORDED');
  const third = (await call(route)).body.items.find((item) => item.markReference === 'M-3');
  await post(route, mark('M-3', { present: false, likelyToMislead: true, supersedesId: third.id }));
  await post(route, mark('M-2', { likelyToMislead: false, supersedesId: unjudged.id }));
  assert.equal(await outcome('MARKS', MARKS), 'PASS', 'a removed mark is not displayed any more');
});

test('Article 5(6): a result is linked only to a report the latest documentation lists; a missing link is UNKNOWN', async () => {
  const route = '/v2/packaging/LINKS/substance-report-links';
  assert.equal(await outcome('LINKS', RESULTS_LINKED), 'UNKNOWN', 'no result recorded');
  const first = await post('/v2/packaging/LINKS/heavy-metal-results', metal('lead'));
  const second = await post('/v2/packaging/LINKS/heavy-metal-results', metal('cadmium'));
  await post('/v2/packaging/LINKS/technical-documentation', documentation([{ reference: 'LAB-1' }]));
  const before = await technicalDocumentation('LINKS');
  const link = (resultId, reportReference, extra = {}) => ({ resultKind: 'heavy_metal', resultId, reportReference, statedOn: '2026-11-01', ...extra });

  // negative controls of the write: a report the documentation does not list, a result that is not of this packaging, the wrong role
  assert.equal((await call(route, { method: 'POST', body: link(first.id, 'LAB-9') })).body.error.code, 'SUBSTANCE_REPORT_LINK_REPORT_NOT_IN_DOCUMENTATION');
  assert.equal((await call(route, { method: 'POST', body: link(randomUUID(), 'LAB-1') })).body.error.code, 'SUBSTANCE_REPORT_LINK_REFERENCE_NOT_FOUND');
  assert.ok([403, 404].includes((await call(route, { as: 'read_only_auditor', method: 'POST', body: link(first.id, 'LAB-1') })).status), 'a read-only role cannot write');

  await post(route, link(first.id, 'LAB-1'));
  assert.equal(await outcome('LINKS', RESULTS_LINKED), 'UNKNOWN', 'one of two results has no link');
  await post(route, link(second.id, 'LAB-1'));
  assert.equal(await outcome('LINKS', RESULTS_LINKED), 'PASS');

  const shown = await technicalDocumentation('LINKS');
  assert.equal(shown.items.filter((entry) => entry.ref === 'Annex VII point 2(f), Article 5(6)' && entry.value === 'LAB-1').length, 2);
  assert.equal(shown.status, before.status, 'optional items do not change completeness');
  // a document built for an instant before the links were recorded does not contain them: a frozen review keeps its bytes
  const frozen = await technicalDocumentation('LINKS', before.generatedAt);
  assert.deepEqual(frozen.items, before.items);
  assert.equal(frozen.text, before.text);

  // a new version of the documentation that drops the report breaks the link
  await post('/v2/packaging/LINKS/technical-documentation', documentation([{ reference: 'LAB-2' }]));
  assert.equal(await outcome('LINKS', RESULTS_LINKED), 'UNKNOWN');
});
