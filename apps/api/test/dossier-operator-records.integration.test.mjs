// The registers of migrations 120 to 129 in a frozen review, its dossier and the working report (migrations 133 and 134).
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/dossier-operator-records.integration.test.mjs
//
// The rule is synthetic: the duty of Article 7(1) starts in 2030, so "the duty is not reached" passes for an ended year and a review can be frozen.

import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { withTenantTransaction } from '@openppwr/database';
import { verifyDossierArchive } from '@openppwr/dossier';
import { compareWithDatabase, sectionDigest } from '../../../packages/dossier/src/v2/database-compare.mjs';
import { dossierPdfLines2 } from '../../../packages/dossier/src/v2/build.mjs';
import { validateDossier2 } from '../../../packages/dossier/src/v2/validate.mjs';
import { registerAwaitingActRecordRoutes } from '../src/awaiting-act-records-service.mjs';
import { registerActIndependentRecordRoutes } from '../src/act-independent-records-service.mjs';
import { registerDeclaredRecordRoutes } from '../src/declared-records-service.mjs';
import { recordedSections } from '../src/dossier-service.mjs';
import { registerWorkingReportRoutes } from '../src/working-report-service.mjs';
import { drive, getRun, request, startRunHarness } from './assessment-runs-harness.mjs';

const RULE = {
  ruleId: 'TEST-RECORDS-PASS', version: '1.0.0', subjectKind: 'plant_year', sourceReference: 'Synthetic rule for a test; not a statement of law.',
  legalBasis: { act: 'Regulation (EU) 2025/40', article: 'Article 7', paragraph: '1', url: 'https://eur-lex.europa.eu/eli/reg/2025/40/oj' }, publicationDate: '2025-01-22',
  effectiveFrom: '2026-08-12', lifecycleStatus: 'draft', reviewerStatus: 'requires_human_regulatory_review', requiredEvidence: [], requiredInputs: ['subject.recycledContentDutyReached71'],
  applicability: { countries: [] }, checks: [{ id: 'check', input: 'subject.recycledContentDutyReached71', operator: 'eq', value: false, explanationKey: 'assessment.recycled_content.minimum' }],
  explanationKeys: ['assessment.recycled_content.minimum'],
};
const PERSONAL = ['Adaeze', 'Quillfeather', 'Lindenweg', 'contact.person@example.org', '+48 600 000 001'];

let h;
let operatorId;
let frozen;
let snapshot;
before(async () => {
  h = await startRunHarness('api-operator-records', { fixtureRule: false, extraRouteModules: [registerDeclaredRecordRoutes, registerAwaitingActRecordRoutes, registerActIndependentRecordRoutes, registerWorkingReportRoutes] });
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: { schemaVersion: 'rule-package-2', packageId: 'records-test', packageVersion: '1', issuer: 'test', issuedAt: '2026-12-23T00:00:00.000Z', jurisdiction: 'EU', rules: [RULE] } });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  operatorId = h.operators.producer;
  await h.admin(`UPDATE rule_versions SET lifecycle_status='withdrawn' WHERE tenant_id=$1 AND rule_id = 'OPENPPWR-DEMO-RC'`, [h.tenantId]);
  await h.admin(`INSERT INTO manufacturing_plants (tenant_id,id,operator_id,plant_code,country_code,recorded_by) VALUES ($1,gen_random_uuid(),$2,'P-1','DE',$3)`, [h.tenantId, operatorId, h.actorId]);
  await h.admin(`INSERT INTO packaging_plant_production (tenant_id,id,packaging_id,plant_code,calendar_year,units_produced,recorded_by) SELECT $1,gen_random_uuid(),id,'P-1',2025,1000,$2 FROM packaging WHERE tenant_id=$1`, [h.tenantId, h.actorId]);
});
after(async () => { await h?.stop(); });

const post = async (path, body, as = 'compliance_manager') => {
  const response = await h.json(path, { method: 'POST', as, body });
  assert.equal(response.status, 201, `${path} ${JSON.stringify(response.body)}`);
  return response.body;
};
const freeze = async () => {
  const assessed = await request(h, { kind: 'full' });
  assert.equal(assessed.status, 202, JSON.stringify(assessed.body));
  await drive(h.assessor());
  assert.equal((await getRun(h, assessed.body.id)).status, 'succeeded');
  const created = await h.json('/v2/review-freeze-runs', { method: 'POST', body: {} });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  const job = (await h.json(`/v2/review-freeze-runs/${created.body.id}`)).body;
  assert.equal(job.status, 'succeeded', JSON.stringify(job));
  return job;
};
const snapshotOf = async (id) => (await h.admin('SELECT snapshot, snapshot_sha256 FROM review_snapshots WHERE tenant_id=$1 AND id=$2', [h.tenantId, id])).rows[0];
const recordedOf = (id) => withTenantTransaction(h.pool, { tenantId: h.tenantId, actorId: h.actorId }, (client) => recordedSections(client, id, { locale: snapshot.locale, frozenAt: snapshot.frozenAt }));
const workingReport = async (body = {}) => {
  const response = await h.json('/v2/working-reports.json', { method: 'POST', body });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
};

test('1. without any register entry a review and a working report are what they were: no records', async () => {
  const done = await freeze();
  const row = await snapshotOf(done.snapshotId);
  assert.equal('operatorRecords' in row.snapshot, false);
  assert.equal(row.snapshot.schemaVersion, '2.4.0');
  assert.deepEqual((await workingReport()).operatorRecords, []);
});

test('2. the standing entries enter the review as statements; personal data does not; the record of the freeze holds the same', async () => {
  const mark = { markReference: 'M-1', markKind: 'label', description: 'first wording', concerns: 'other', present: true, statedOn: '2026-12-01' };
  const first = await post('/v2/packaging/PKG-A/marks', mark);
  await post('/v2/packaging/PKG-A/marks', { ...mark, description: 'corrected wording', supersedesId: first.id });
  await post(`/v2/economic-operators/${operatorId}/producer-draft-particulars`, {
    countryCode: 'DE', personType: 'natural_person', firstName: PERSONAL[0], lastName: PERSONAL[1], streetName: PERSONAL[2],
    contactPersonEmail: PERSONAL[3], contactPersonPhone: PERSONAL[4], wasteManagementSystem: 'System X', statedOn: '2026-12-01',
  });
  await post(`/v2/economic-operators/${operatorId}/distributor-pools`, { poolCode: 'POOL-1', countryCode: 'DE', calendarYear: 2025, beverageCategory: 'water', contactPoint: PERSONAL[3], statedOn: '2026-12-01' });
  frozen = await freeze();
  const row = await snapshotOf(frozen.snapshotId);
  snapshot = row.snapshot;
  assert.equal(snapshot.schemaVersion, '2.4.0');
  assert.deepEqual(snapshot.subjectNames, [{ id: operatorId, name: 'Fictional Producer GmbH' }], 'the operator of the plant result is named at the freeze');
  assert.deepEqual(snapshot.operatorRecords.map((item) => item.register), ['distributor_pools', 'packaging_marks', 'producer_draft_particulars']);
  const byRegister = Object.fromEntries(snapshot.operatorRecords.map((item) => [item.register, item]));
  assert.equal(byRegister.packaging_marks.record.description, 'corrected wording');
  assert.equal(byRegister.packaging_marks.record.packagingId, 'PKG-A');
  assert.ok(byRegister.packaging_marks.references['PKG-A'], 'the packaging is named at the freeze');
  assert.ok(byRegister.distributor_pools.references[operatorId], 'the operator is named at the freeze');
  assert.equal(byRegister.distributor_pools.record.operatorId, operatorId, 'the record keeps the identifier');
  assert.equal(byRegister.packaging_marks.record.supersedesId, first.id);
  assert.equal(byRegister.packaging_marks.title, 'Marks on the packaging');
  assert.equal(byRegister.producer_draft_particulars.record.wasteManagementSystem, 'System X');
  assert.deepEqual(byRegister.producer_draft_particulars.withheldFields, ['contactPersonEmail', 'contactPersonPhone', 'firstName', 'lastName', 'streetName']);
  assert.deepEqual(byRegister.distributor_pools.withheldFields, ['contactPoint']);
  const basis = (await h.admin(`SELECT facts FROM review_snapshot_basis WHERE snapshot_id=$1 AND kind='register_record'`, [frozen.snapshotId])).rows;
  assert.equal(basis.length, 3);
  for (const value of PERSONAL) {
    assert.ok(!JSON.stringify(snapshot).includes(value), `the review holds no "${value}"`);
    assert.ok(!JSON.stringify(basis).includes(value), `the record of the freeze holds no "${value}"`);
  }
  assert.equal((await recordedOf(frozen.snapshotId)).operatorRecords, sectionDigest(snapshot.operatorRecords));
  assert.deepEqual(validateDossier2(snapshot).problems, []);
});

test('3. a review that leaves a record out, changes one or adds one differs from the freeze; a record dressed as a result is refused', async () => {
  const sections = await recordedOf(frozen.snapshotId);
  const differs = (records) => compareWithDatabase({ ...snapshot, operatorRecords: records }, { sections }).some((item) => item.id === 'operatorRecords');
  assert.equal(differs(snapshot.operatorRecords), false, 'control: the review as frozen');
  assert.equal(differs(snapshot.operatorRecords.slice(1)), true);
  assert.equal(differs(undefined), true);
  const [first, ...rest] = snapshot.operatorRecords;
  assert.equal(differs([{ ...first, record: { ...first.record, calendarYear: 2024 } }, ...rest]), true);
  assert.equal(differs([...snapshot.operatorRecords, first]), true);
  const dressed = { ...snapshot, operatorRecords: [{ ...first, record: { ...first.record, outcome: 'PASS' } }, ...rest] };
  assert.ok(validateDossier2(dressed).problems.some((item) => item.code === 'RECORD_NOT_A_RESULT'));
});

test('4. the dossier draws the records as statements and verifies without a server', async () => {
  const lines = dossierPdfLines2(snapshot).join('\n');
  assert.match(lines, /Operator records \(not assessed\)/u);
  assert.match(lines, /Description: corrected wording/u);
  assert.ok(lines.includes('plant in one year - Operator: Fictional Producer GmbH ('), 'the operator of the plant result is drawn by name');
  assert.doesNotMatch(lines.split('Operator records (not assessed)')[1], new RegExp(operatorId, 'u'), 'the operator is drawn by name');
  assert.match(lines, /Personal data not included \(fields filled in the register\): /u);
  const made = await h.json(`/v2/review-snapshots/${frozen.snapshotId}/dossier`, { method: 'POST', body: {} });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const stored = (await h.admin(`SELECT storage_key FROM dossier_artifacts WHERE snapshot_id=$1 AND artifact_type='zip'`, [frozen.snapshotId])).rows[0];
  const zip = await readFile(`${h.storageRoot}/${stored.storage_key}`);
  const row = await snapshotOf(frozen.snapshotId);
  const checked = await verifyDossierArchive(zip, { expectedSnapshotSha256: row.snapshot_sha256 });
  assert.equal(checked.valid, true, JSON.stringify(checked.errors));
  assert.equal(checked.pdfReproducible, true);
  assert.equal(checked.schemaVersion, '2.4.0');
  if (process.env.OPENPPWR_KEEP_ARCHIVE) await writeFile(process.env.OPENPPWR_KEEP_ARCHIVE, zip);
  for (const value of PERSONAL) assert.ok(!zip.includes(Buffer.from(value)), value);
});

test('5. the working report holds them; a report about one packaging holds only its own; the CSV has one row per record', async () => {
  assert.equal((await workingReport()).operatorRecords.length, 3);
  assert.deepEqual((await workingReport({ packagingIds: ['PKG-A'] })).operatorRecords.map((item) => item.register), ['packaging_marks']);
  assert.deepEqual((await workingReport({ packagingIds: ['PKG-B'] })).operatorRecords, []);
  const csv = await h.raw('/v2/working-reports.csv', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
  assert.equal(csv.status, 200);
  const text = await csv.text();
  assert.equal(text.split('\r\n').filter((line) => line.startsWith('operator_record,') || line.startsWith('"operator_record"')).length, 3);
});

test('6. tenancy and roles: another tenant reads nothing, the verifier reads nothing outside its job, no role names a tenant', async () => {
  const read = (pool, tenantId) => withTenantTransaction(pool, { tenantId, actorId: h.actorId }, async (client) => (await client.query(`SELECT item FROM openppwr_current_register_records('en')`)).rows);
  assert.equal((await read(h.pool, h.tenantId)).length, 3, 'control');
  assert.equal((await read(h.pool, '00000000-0000-4000-8000-000000000000')).length, 0);
  await assert.rejects(read(h.verifierPool, h.tenantId), { code: '42501' });
  await assert.rejects(read(h.assessorPool, h.tenantId), { code: '42501' });
  await assert.rejects(withTenantTransaction(h.pool, { tenantId: h.tenantId, actorId: h.actorId }, (client) => client.query('SELECT * FROM openppwr_register_items($1, $2)', [h.tenantId, 'en'])), { code: '42501' });
  await assert.rejects(withTenantTransaction(h.pool, { tenantId: h.tenantId, actorId: h.actorId }, (client) => client.query('SELECT * FROM openppwr_dossier_register_rows')), { code: '42501' });
});

test('7. an entry recorded after the freeze leaves the frozen review and its record as they were', async () => {
  await post('/v2/packaging/PKG-B/language-records', { recordKind: 'technical_documentation', languageCode: 'de', applies: true, statedOn: '2026-12-01' });
  assert.equal((await recordedOf(frozen.snapshotId)).operatorRecords, sectionDigest(snapshot.operatorRecords));
});

test('8. the registers of migrations 130 to 132 are attached: the standing entry enters, a replaced one and a register never attached do not', async () => {
  const component = (await h.admin(`SELECT l.component_id FROM boms b JOIN bom_lines l ON l.tenant_id=b.tenant_id AND l.bom_id=b.id WHERE b.tenant_id=$1 AND b.packaging_id='PKG-A' ORDER BY 1 LIMIT 1`, [h.tenantId])).rows[0].component_id;
  const label = { labelKind: 'material_composition', present: false, statedOn: '2026-12-01' };
  const replaced = await post('/v2/packaging/PKG-A/label-statements', label);
  await post('/v2/packaging/PKG-A/label-statements', { ...label, present: true, placement: 'packaging', supersedesId: replaced.id });
  await post('/v2/packaging/PKG-A/component-separability-statements', { componentId: component, separableUnderStress: false, statedOn: '2026-12-01' });
  await post('/v2/packaging/PKG-A/data-carriers', { carrierReference: 'QR-1', carrierType: 'qr_code', present: true, statedOn: '2026-12-01' });
  await post(`/v2/economic-operators/${operatorId}/sales-area-exemption-statements`, { countryCode: 'DE', calendarYear: 2025, salesAreaReference: 'A-1', exemptedByMemberState: false, statedOn: '2026-12-01' });
  const done = await freeze();
  const review = (await snapshotOf(done.snapshotId)).snapshot;
  const of = (register) => review.operatorRecords.filter((item) => item.register === register);
  for (const register of ['component_separability', 'data_carriers', 'packaging_labels', 'sales_area_exemptions']) assert.equal(of(register).length, 1, register);
  assert.equal(of('packaging_labels')[0].record.supersedesId, replaced.id);
  assert.equal(review.operatorRecords.some((item) => item.record.id === replaced.id), false);
  // Negative control: the deposit statements of migration 121 are no attached register, and the catalogue holds exactly the sixteen.
  const attached = (await h.admin('SELECT table_name FROM openppwr_dossier_registers')).rows.map((row) => row.table_name);
  assert.equal(attached.length, 16);
  assert.equal(attached.includes('packaging_statements'), false);
  assert.deepEqual(validateDossier2(review).problems, []);
});
