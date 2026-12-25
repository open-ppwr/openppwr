// The K1 rules of Articles 5(1), 7(1), 11, 15 to 22 and 25, proven end to end on a real database.
//
// Until migrations 057 to 061 the inputs of Articles 15 to 21 were computed by pure functions that had only ever been
// exercised with hand-built arguments. This file is the first place where the whole path runs: the shipped rule package
// (`docs/examples/ppwr-k1-rule-package.json`) is loaded through the API, the registers are filled with plain SQL, and
// `runAssessments` reads them back. Each rule must give PASS on a packaging whose records satisfy it and FAIL on one
// whose records do not; the assessment date is after 2030-01-01 so the 2030 rules are in force.
//
// A mapping defect (a DATE read as a local midnight, a NULL read as zero, a boolean read as text) shows up here as a
// wrong outcome, not as a failing unit test, which is why the expectations are stated per packaging.
//
// Run by `scripts/testing/run-integration-tests.mjs`; it is not part of the unit run.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash } from '@openppwr/database';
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
const storageRoot = resolve('.runtime-test', `k1-duties-${randomUUID()}`);
const RUN_ONE = '2030-06-01T12:00:00.000Z';
const RUN_TWO = '2030-06-01T12:05:00.000Z';
const RUN_THREE = '2030-06-01T12:10:00.000Z';
const recordedBy = randomUUID();

const R = {
  IDENT: 'PPWR-K1-A15-5-IDENTIFICATION',
  MANUF: 'PPWR-K1-A15-6-MANUFACTURER-DETAILS',
  CM_RECORDED: 'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED',
  CM_INFORMED: 'PPWR-ART15-8-AUTHORITIES-INFORMED',
  AUTH_REQ: 'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME',
  SUPPLIER: 'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED',
  MANDATE_CURRENT: 'PPWR-ART17-MANDATE-CURRENT',
  MANDATE_SCOPE: 'PPWR-ART17-MANDATE-SCOPE-LAWFUL',
  IMP_VERIFY: 'PPWR-ART18-IMPORTER-VERIFICATIONS',
  IMP_DETAILS: 'PPWR-ART18-IMPORTER-DETAILS',
  DIST_VERIFY: 'PPWR-ART19-DISTRIBUTOR-VERIFICATIONS',
  DEEMED: 'PPWR-ART21-DEEMED-PRODUCER',
  TECH_DOC: 'PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE',
  REASSESS: 'PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE',
  CUSTODY: 'PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED',
  CUSTODY_RETENTION: 'PPWR-ART22-CHAIN-OF-CUSTODY-RETENTION',
  AUTH_COMPLETE: 'PPWR-ART15-10-AUTHORITY-RESPONSES-COMPLETE',
  SUBSTANCES: 'PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT',
  REUSE: 'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED',
  FORMATS: 'PPWR-ART25-PROHIBITED-FORMATS',
  A7A: 'PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET',
  A7B: 'PPWR-ART7-1-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER',
  A7C: 'PPWR-ART7-1-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE',
  A7D: 'PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC',
};

// ---------------------------------------------------------------------------------------------------
// Catalogue

const row = (id, componentIds, over = {}) => ({
  id, name: id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-1', recycledContentPct: 40, reusable: false,
  bom: { id: `BOM-${id}`, version: 1, lines: componentIds.map((componentId) => ({ componentId, quantity: 1, unit: 'piece' })) },
  ...over,
});
const PAPER = ['CMP-PAPER'];
const SENSITIVE = 'contact-sensitive';
const PLAIN = 'non-sensitive';

const packagingRows = [
  // Article 15(5) and 15(6).
  row('I-OK', PAPER), row('I-BAD', PAPER), row('MF-OK', PAPER), row('MF-BAD', PAPER), row('MF-NOPOINT', PAPER),
  // Article 15(8): each packaging gets a failing Article 5(1) finding in the first run.
  row('CM-PASS', PAPER), row('CM-NONOTIF', PAPER), row('CM-NONE', PAPER), row('CM-EARLY', PAPER), row('CM-OLD', PAPER), row('CM-HALF', PAPER),
  // Article 15(10).
  row('AR-PASS', PAPER), row('AR-LATE', PAPER), row('AR-OPEN', PAPER), row('AR-PARTIAL', PAPER),
  // Article 15(4), 15(2) to 15(3).
  row('RA-PASS', PAPER), row('RA-FAIL', PAPER), row('RA-OPEN', PAPER), row('TD-PASS', PAPER), row('TD-FAIL', PAPER),
  // Article 16.
  row('SUP-PASS', PAPER), row('SUP-FAIL', ['CMP-PAPER-S2']), row('SUP-NONE', ['CMP-PAPER-S3']),
  // Articles 17 to 19.
  row('REP-PASS', PAPER), row('REP-SCOPE', PAPER), row('REP-EXPIRED', PAPER), row('REP-UNSTATED', PAPER),
  row('IMP-PASS', PAPER), row('IMP-NOMEDIUM', PAPER), row('IMP-BARE', PAPER), row('IMP-FAIL', PAPER),
  row('DIST-PASS', PAPER), row('DIST-FAIL', PAPER),
  // Article 21.
  row('A21-NA', PAPER), row('A21-UNK', PAPER), row('A21-PASS', PAPER), row('A21-FAIL', PAPER),
  // Article 22.
  row('C22-PASS', PAPER), row('C22-NORECV', PAPER), row('C22-RETAIN', PAPER, { reusable: true }),
  // Article 5(1).
  row('S51-PASS', PAPER), row('S51-FAIL', PAPER), row('S51-NONE', PAPER), row('S51-NOFILE', PAPER),
  // Article 11(1).
  row('R11-PASS', PAPER, { reusable: true }), row('R11-FAIL', PAPER, { reusable: true }), row('R11-NA', PAPER),
  // Article 25 and Annex V.
  row('F25-PASS', ['CMP-PE-50']), row('F25-FAIL', ['CMP-PE-50']), row('F25-EXEMPT', ['CMP-PE-50']),
  row('F25-PARTIAL', ['CMP-PE-50']), row('F25-UNK', ['CMP-PE-50']),
  // Article 7(1).
  row('R7A-OK', ['CMP-PET-40'], { contactSensitivity: SENSITIVE }), row('R7A-FAIL', ['CMP-PET-10'], { contactSensitivity: SENSITIVE }),
  row('R7B-OK', ['CMP-PE-20'], { contactSensitivity: SENSITIVE }), row('R7B-FAIL', ['CMP-PE-5'], { contactSensitivity: SENSITIVE }),
  row('R7C-OK', ['CMP-PE-50'], { contactSensitivity: PLAIN }), row('R7C-FAIL', ['CMP-PE-20'], { contactSensitivity: PLAIN }),
  row('R7D-OK', ['CMP-PE-50'], { contactSensitivity: PLAIN }), row('R7D-FAIL', ['CMP-PE-20'], { contactSensitivity: PLAIN }),
  row('R7-NONE', PAPER), row('R7-UNK', ['CMP-PE-50'], { contactSensitivity: PLAIN }),
];
const packagingIds = packagingRows.map((item) => item.id);

const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier one' }, { id: 'SUP-2', name: 'Fictional supplier two' }, { id: 'SUP-3', name: 'Fictional supplier three' }],
  materials: [
    { id: 'MAT-PE', name: 'Fictional polyethylene', family: 'plastic', isPlastic: true, polymerCode: 'PE' },
    { id: 'MAT-PET', name: 'Fictional PET', family: 'plastic', isPlastic: true, polymerCode: 'PET' },
    { id: 'MAT-PAPER', name: 'Fictional board', family: 'paper', isPlastic: false },
  ],
  components: [
    { id: 'CMP-PAPER', name: 'Board body', materialId: 'MAT-PAPER', supplierId: 'SUP-1', massG: 100 },
    { id: 'CMP-PAPER-S2', name: 'Board body, second supplier', materialId: 'MAT-PAPER', supplierId: 'SUP-2', massG: 100 },
    { id: 'CMP-PAPER-S3', name: 'Board body, third supplier', materialId: 'MAT-PAPER', supplierId: 'SUP-3', massG: 100 },
    { id: 'CMP-PE-50', name: 'PE body, 50 percent recycled', materialId: 'MAT-PE', supplierId: 'SUP-1', massG: 100, recycledContentPct: 50 },
    { id: 'CMP-PE-20', name: 'PE body, 20 percent recycled', materialId: 'MAT-PE', supplierId: 'SUP-1', massG: 100, recycledContentPct: 20 },
    { id: 'CMP-PE-5', name: 'PE body, 5 percent recycled', materialId: 'MAT-PE', supplierId: 'SUP-1', massG: 100, recycledContentPct: 5 },
    { id: 'CMP-PET-40', name: 'PET body, 40 percent recycled', materialId: 'MAT-PET', supplierId: 'SUP-1', massG: 100, recycledContentPct: 40 },
    { id: 'CMP-PET-10', name: 'PET body, 10 percent recycled', materialId: 'MAT-PET', supplierId: 'SUP-1', massG: 100, recycledContentPct: 10 },
  ],
  packaging: packagingRows,
};

before(async () => {
  database = await startTestDatabase('api-k1-duties');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const secret = `bootstrap-${randomUUID()}-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot });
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
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'k1-duties-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));
  // Version 2 does not take `country`. The rules of this file read the market of a packaging (the legacy country counts as one), so the data
  // is set the way a tenant updated from 1.4.0 holds it: the country the 1.4.0 file stated.
  await database.admin.query('UPDATE packaging SET country = $2 WHERE tenant_id = $1', [tenantId, 'DE']);

  const k1 = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  const loaded = await fetch(`${baseUrl}/v2/rule-packages`, { method: 'POST', headers: { authorization: `Bearer ${identities.tenant_admin.token}`, 'content-type': 'application/json' }, body: JSON.stringify(k1) });
  assert.equal(loaded.status, 201, JSON.stringify(await loaded.json()));
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------
// SQL helpers

const sql = (text, params = []) => database.admin.query(text, params);

async function operator(legalName, roles, { tradeName = null, trademark = null, address = true } = {}) {
  const id = randomUUID();
  await sql(
    `INSERT INTO economic_operators (tenant_id,id,legal_name,registered_trade_name,trademark,address_line,city,country_code,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [tenantId, id, legalName, tradeName, trademark, address ? 'Musterstrasse 1' : null, address ? 'Berlin' : null, address ? 'DE' : null, recordedBy],
  );
  for (const role of roles) await sql(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,$3,$4)`, [tenantId, id, role, recordedBy]);
  return id;
}

async function link(packagingId, operatorId, role, { validFrom = '2026-01-01', validTo = null, basis = null, location = null } = {}) {
  await sql(
    `INSERT INTO packaging_operators (tenant_id,id,packaging_id,operator_id,role,valid_from,valid_to,designation_basis,${role === 'importer' ? 'importer_details_location' : 'manufacturer_details_location'},created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [tenantId, randomUUID(), packagingId, operatorId, role, validFrom, validTo, basis, location, recordedBy],
  );
}

async function setPackaging(packagingId, columns) {
  const names = Object.keys(columns);
  await sql(`UPDATE packaging SET ${names.map((name, index) => `${name} = $${index + 3}`).join(', ')} WHERE tenant_id = $1 AND id = $2`, [tenantId, packagingId, ...names.map((name) => columns[name])]);
}

async function market(packagingId, countryCode) {
  const id = randomUUID();
  await sql(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,recorded_by) VALUES ($1,$2,$3,$4,$5)`, [tenantId, id, packagingId, countryCode, recordedBy]);
  return id;
}

async function evidenceFile(ruleId, ruleVersion, type, anchorPackaging, { supplier = 'SUP-1', review = 'accepted' } = {}) {
  const fileId = randomUUID();
  // Loading the rule package now raises the requirements itself (1.3.0, review finding U1); the file attaches to the one
  // that exists, and a requirement is inserted only for a pairing the reconciliation does not raise.
  const raised = await sql(
    `SELECT id FROM evidence_requirements WHERE tenant_id=$1 AND packaging_id=$2 AND supplier_id=$3 AND evidence_type=$4 AND rule_id=$5 AND rule_version=$6`,
    [tenantId, anchorPackaging, supplier, type, ruleId, ruleVersion],
  );
  const requirementId = raised.rows[0]?.id ?? randomUUID();
  if (!raised.rowCount) {
    await sql(
      `INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,$7,$4,$5,$6)`,
      [tenantId, requirementId, anchorPackaging, type, ruleId, ruleVersion, supplier],
    );
  }
  await sql(
    `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,uploaded_by)
     VALUES ($1,$2,$3,$8,$4,'file.pdf','file.pdf','application/pdf','application/pdf',100,$5,$6,'clean',$9,$7)`,
    [tenantId, fileId, requirementId, type, 'a'.repeat(64), `fixture/${fileId}`, recordedBy, supplier, review],
  );
  return fileId;
}

async function ruleVersionOf(ruleId) {
  const found = await sql(`SELECT version FROM rule_versions WHERE tenant_id = $1 AND rule_id = $2 ORDER BY effective_from DESC, version DESC LIMIT 1`, [tenantId, ruleId]);
  return found.rows[0].version;
}

let substanceEvidenceId;
let operators;

// Registers that every scenario shares: operators, evidence.
async function seedShared() {
  operators = {
    manufacturer: await operator('Fictional Manufacturer GmbH', ['manufacturer']),
    importer: await operator('Fictional Importer GmbH', ['importer'], { tradeName: 'Imports Fictional', trademark: 'IMPF' }),
    importerBare: await operator('Bare Importer GmbH', ['importer']),
    distributor: await operator('Fictional Distributor GmbH', ['distributor'], { address: false }),
    reseller: await operator('Fictional Reseller GmbH', ['importer', 'manufacturer']),
  };
  substanceEvidenceId = await evidenceFile(R.SUBSTANCES, await ruleVersionOf(R.SUBSTANCES), 'SUBSTANCES_OF_CONCERN_ASSESSMENT', 'S51-PASS');
  await evidenceFile(R.SUPPLIER, await ruleVersionOf(R.SUPPLIER), 'SUPPLIER_ART16_INFORMATION', 'SUP-PASS');
  await evidenceFile(R.SUPPLIER, await ruleVersionOf(R.SUPPLIER), 'SUPPLIER_ART16_INFORMATION', 'SUP-FAIL', { supplier: 'SUP-2', review: 'rejected' });
}

// ---------------------------------------------------------------------------------------------------
// Scenarios, one function per article

async function seedArticle15Identification() {
  for (const [id, medium] of [['I-OK', 'on_packaging'], ['I-BAD', 'data_carrier']]) {
    await sql(
      `INSERT INTO packaging_identification (tenant_id,id,packaging_id,element,element_kind,medium,recorded_by) VALUES ($1,$2,$3,'LOT-2030-001','batch_number',$4,$5)`,
      [tenantId, randomUUID(), id, medium, recordedBy],
    );
  }
  // MF-BAD: no place for the details stated (B3: UNKNOWN). MF-NOPOINT: the address is stated NOT to be the single point of contact (FAIL).
  for (const [id, location, point] of [['MF-OK', 'in_code', true], ['MF-BAD', null, true], ['MF-NOPOINT', 'on_packaging', false]]) {
    const operatorId = await operator(`Producer of ${id}`, ['manufacturer']);
    await link(id, operatorId, 'manufacturer', { location });
    await sql(`INSERT INTO economic_operator_contact_points (tenant_id,id,operator_id,single_point_of_contact,recorded_by) VALUES ($1,$2,$3,$4,$5)`, [tenantId, randomUUID(), operatorId, point, recordedBy]);
  }
}

// The Article 5(1) register row that makes the Article 15(8) rules see a failing finding: an outcome of "substances
// identified" with no substance named is an incomplete record, which the Article 5(1) rule reports as FAIL.
async function seedFailingFinding(packagingId) {
  // A file documents one packaging (review finding U3): the Article 5(1) rule only reaches its checks when the packaging
  // has an accepted file of its own, so every packaging that is to FAIL it gets one.
  const ownEvidenceId = await evidenceFile(R.SUBSTANCES, await ruleVersionOf(R.SUBSTANCES), 'SUBSTANCES_OF_CONCERN_ASSESSMENT', packagingId);
  await sql(
    `INSERT INTO substances_of_concern_assessments (tenant_id,id,packaging_id,assessed_on,outcome,measures_description,evidence_id,recorded_by)
     VALUES ($1,$2,$3,'2030-03-01','substances_identified','Reformulation under way.',$4,$5)`,
    [tenantId, randomUUID(), packagingId, ownEvidenceId, recordedBy],
  );
}

// CM-OLD: a passing substances assessment now, replaced by a failing one between the first and the second run.
let cmOldPassingId = null;
let cmOldEvidenceId = null;
async function seedCmOld() {
  cmOldEvidenceId = await evidenceFile(R.SUBSTANCES, await ruleVersionOf(R.SUBSTANCES), 'SUBSTANCES_OF_CONCERN_ASSESSMENT', 'CM-OLD');
  cmOldPassingId = randomUUID();
  await sql(
    `INSERT INTO substances_of_concern_assessments (tenant_id,id,packaging_id,assessed_on,outcome,evidence_id,recorded_by) VALUES ($1,$2,'CM-OLD','2030-02-01','none_identified',$3,$4)`,
    [tenantId, cmOldPassingId, cmOldEvidenceId, recordedBy],
  );
  await sql(
    `INSERT INTO corrective_measures (tenant_id,id,packaging_id,nonconformity_description,nonconformity_identified_on,measure_kind,measure_taken_on,recorded_by)
     VALUES ($1,$2,'CM-OLD','An earlier, unrelated non-conformity.','2030-01-15','bring_into_conformity','2030-01-15',$3)`,
    [tenantId, randomUUID(), recordedBy],
  );
}
async function failCmOldAfterFirstRun() {
  await sql(
    `INSERT INTO substances_of_concern_assessments (tenant_id,id,packaging_id,assessed_on,outcome,measures_description,evidence_id,supersedes_id,recorded_by)
     VALUES ($1,$2,'CM-OLD','2030-03-01','substances_identified','Reformulation under way.',$3,$4,$5)`,
    [tenantId, randomUUID(), cmOldEvidenceId, cmOldPassingId, recordedBy],
  );
}

async function seedCorrectiveMeasures() {
  await seedCmOld();
  for (const id of ['CM-PASS', 'CM-NONOTIF', 'CM-NONE', 'CM-EARLY', 'CM-HALF']) await seedFailingFinding(id);
  for (const id of ['CM-PASS', 'CM-NONOTIF', 'CM-EARLY', 'CM-HALF']) {
    const day = id === 'CM-EARLY' ? '2030-01-15' : '2030-06-01';
    const measureId = randomUUID();
    await sql(
      `INSERT INTO corrective_measures (tenant_id,id,packaging_id,nonconformity_description,nonconformity_identified_on,measure_kind,measure_taken_on,recorded_by)
       VALUES ($1,$2,$3,'The substances assessment is incomplete.',$5,'bring_into_conformity',$5,$4)`,
      [tenantId, measureId, id, recordedBy, day],
    );
    if (id === 'CM-PASS' || id === 'CM-HALF') {
      await sql(
        `INSERT INTO corrective_measure_notifications (tenant_id,id,measure_id,packaging_id,measure_identified_on,authority_member_state,notified_on,informed_of_non_compliance,informed_of_measures,recorded_by)
         VALUES ($1,$2,$3,$4,'2030-06-01','DE','2030-06-02',true,$6,$5)`,
        [tenantId, randomUUID(), measureId, id, recordedBy, id === 'CM-PASS'],
      );
    }
  }
}

async function seedAuthorityRequests() {
  const cases = [
    ['AR-PASS', '2030-05-01', { on: '2030-05-05', completeness: 'complete' }],
    ['AR-LATE', '2030-05-01', { on: '2030-05-20', completeness: 'complete' }],
    ['AR-OPEN', '2030-05-01', null],
    ['AR-PARTIAL', '2030-05-01', { on: '2030-05-05', completeness: 'partial' }],
  ];
  for (const [id, received, response] of cases) {
    const requestId = randomUUID();
    await sql(
      `INSERT INTO authority_requests (tenant_id,id,packaging_id,received_on,authority_name,authority_member_state,subject_description,recorded_by)
       VALUES ($1,$2,$3,$4,'Fictional market surveillance authority','DE','Request for the technical documentation.',$5)`,
      [tenantId, requestId, id, received, recordedBy],
    );
    if (response) {
      await sql(
        `INSERT INTO authority_request_responses (tenant_id,id,request_id,packaging_id,request_received_on,responded_on,completeness,delivery_form,description,recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'electronic','The documentation was sent.',$8)`,
        [tenantId, randomUUID(), requestId, id, received, response.on, response.completeness, recordedBy],
      );
    }
  }
}

async function seedTechnicalDocumentation() {
  for (const [id, complete] of [['TD-PASS', true], ['TD-FAIL', false]]) {
    const documentationId = randomUUID();
    const text = (value) => (complete ? value : null);
    await sql(
      `INSERT INTO technical_documentation (tenant_id,id,packaging_id,version,manufacturer_operator_id,reusability,placed_on_market_on,
         applicable_requirements_statement,risk_analysis_of_non_conformity,general_description,intended_use,conceptual_design_description,
         materials_of_components_description,drawings_explanations,assessments_description,manufacturing_control_description,recorded_by)
       VALUES ($1,$2,$3,1,$4,'single_use','2030-01-10',$5,$6,'A fictional board carton.',$7,$8,$9,$10,$11,$12,$13)`,
      [tenantId, documentationId, id, operators.manufacturer, text('Articles 5 to 12 apply.'), text('No non-conformity is expected.'), text('Dry goods.'),
        text('A folding carton.'), text('Board and adhesive.'), text('The drawings show the folds.'), text('Assessed by the manufacturer.'), text('Batch controls.'), recordedBy],
    );
    if (complete) {
      await sql(`INSERT INTO technical_documentation_drawings (tenant_id,id,documentation_id,drawing_kind,reference,recorded_by) VALUES ($1,$2,$3,'manufacturing_drawing','DWG-1',$4)`, [tenantId, randomUUID(), documentationId, recordedBy]);
      await sql(`INSERT INTO technical_documentation_standards (tenant_id,id,documentation_id,specification_kind,reference,applied_scope,recorded_by) VALUES ($1,$2,$3,'harmonised_standard','EN 13430','full',$4)`, [tenantId, randomUUID(), documentationId, recordedBy]);
      await sql(`INSERT INTO technical_documentation_test_reports (tenant_id,id,documentation_id,report_reference,recorded_by) VALUES ($1,$2,$3,'TR-1',$4)`, [tenantId, randomUUID(), documentationId, recordedBy]);
    }
    const declarationId = randomUUID();
    await sql(`INSERT INTO eu_declarations_of_conformity (tenant_id,id,packaging_id,version,documentation_id,manufacturer_operator_id,recorded_by) VALUES ($1,$2,$3,1,$4,$5,$6)`, [tenantId, declarationId, id, documentationId, operators.manufacturer, recordedBy]);
    await sql(
      `INSERT INTO eu_declaration_signatures (tenant_id,id,declaration_id,signed_on_behalf_of,place_of_issue,date_of_issue,signatory_name,signatory_function,signature_method,content_sha256,recorded_by)
       VALUES ($1,$2,$3,'Fictional Manufacturer GmbH','Berlin','2030-01-12','A. Signatory','Managing director','handwritten_on_printout',$4,$5)`,
      [tenantId, randomUUID(), declarationId, 'c'.repeat(64), recordedBy],
    );
  }
}

// Article 15(4) needs an assessment run to link to, so it is seeded after the first run.
async function seedReassessment() {
  const assessment = (await sql(`SELECT id FROM assessments WHERE tenant_id = $1 AND packaging_id = 'RA-PASS' ORDER BY evaluated_at LIMIT 1`, [tenantId])).rows[0];
  assert.ok(assessment, 'the first run must have produced an assessment for RA-PASS');
  // RA-FAIL links the run made BEFORE its change (a recorded failure); RA-OPEN has no link yet (E4: UNKNOWN, no period in the text).
  const early = (await sql(`SELECT id FROM assessments WHERE tenant_id = $1 AND packaging_id = 'RA-FAIL' ORDER BY evaluated_at LIMIT 1`, [tenantId])).rows[0];
  assert.ok(early, 'the first run must have produced an assessment for RA-FAIL');
  for (const [id, linkId, changedOn] of [['RA-PASS', assessment.id, '2030-05-20'], ['RA-FAIL', early.id, '2040-01-01'], ['RA-OPEN', null, '2030-05-20']]) {
    await sql(
      `INSERT INTO packaging_change_log (tenant_id,id,packaging_id,changed_at,change_kind,change_description,conformity_may_be_affected,reassessment_required,reassessment_assessment_id,recorded_by)
       VALUES ($1,$2,$3,$6,'design','The closure was redesigned.',true,true,$4,$5)`,
      [tenantId, randomUUID(), id, linkId, recordedBy, changedOn],
    );
  }
}

async function seedRepresentatives() {
  const cases = [
    ['REP-PASS', 'Keeps the declaration at the disposal of the market surveillance authorities and cooperates with them.', null, false],
    ['REP-UNSTATED', 'Keeps the declaration at the disposal of the market surveillance authorities.', null, false],
    ['REP-SCOPE', 'Zakres obejmuje obowiązki producenta z art. 15 ust. 1', null, false],
    ['REP-EXPIRED', 'Keeps the declaration at the disposal of the market surveillance authorities and cooperates with them.', '2028-12-31', true],
  ];
  for (const [id, scope, validTo, bypass] of cases) {
    const representative = randomUUID();
    await link(id, operators.manufacturer, 'manufacturer');
    // The role row and the mandate reference each other, and the database checks the pair at commit, so both go in one transaction.
    const client = await database.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,city,country_code,created_by) VALUES ($1,$2,$3,'Musterstrasse 2','Berlin','DE',$4)`,
        [tenantId, representative, `Representative of ${id}`, recordedBy],
      );
      await client.query(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,'authorised_representative',$3)`, [tenantId, representative, recordedBy]);
      await client.query(
        `INSERT INTO authorised_representative_mandates (tenant_id,id,represented_operator_id,representative_operator_id,scope,written_mandate_reference,valid_from,valid_to,created_by,excludes_reserved_tasks)
         VALUES ($1,$2,$3,$4,$5,'MANDATE-2026-001','2026-01-01',$6,$7,$8)`,
        [tenantId, randomUUID(), operators.manufacturer, representative, scope, validTo, recordedBy, id === 'REP-UNSTATED' ? null : id !== 'REP-SCOPE'],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    if (bypass) {
      // A mandate that has ended while the representative is still linked cannot be written through the trigger of
      // migration 045 (it refuses a link the mandate does not cover). It can still exist: a link recorded while the mandate
      // ran and never closed. The trigger is skipped for this one insert to reproduce that state.
      const skip = await database.admin.connect();
      try {
        await skip.query('SET session_replication_role = replica');
        await skip.query(
          `INSERT INTO packaging_operators (tenant_id,id,packaging_id,operator_id,role,valid_from,created_by) VALUES ($1,$2,$3,$4,'authorised_representative','2026-01-01',$5)`,
          [tenantId, randomUUID(), id, representative, recordedBy],
        );
        await skip.query('RESET session_replication_role');
      } finally {
        skip.release();
      }
    } else {
      await link(id, representative, 'authorised_representative');
    }
  }
}

async function verification(packagingId, operatorId, role, kind, outcome = 'confirmed') {
  await sql(
    `INSERT INTO operator_verifications (tenant_id,id,packaging_id,operator_id,operator_role,verification_kind,verified_on,outcome,recorded_by) VALUES ($1,$2,$3,$4,$5,$6,'2030-02-01',$7,$8)`,
    [tenantId, randomUUID(), packagingId, operatorId, role, kind, outcome, recordedBy],
  );
}

async function seedImportersAndDistributors() {
  const importerKinds = ['art_18_2_a_assessment_and_documentation', 'art_18_2_b_labelling', 'art_18_2_c_accompanying_documents', 'art_18_2_d_manufacturer_marking'];
  await link('IMP-PASS', operators.importer, 'importer', { location: 'accompanying_document' });
  await link('IMP-NOMEDIUM', operators.importer, 'importer');
  for (const kind of importerKinds) await verification('IMP-PASS', operators.importer, 'importer', kind);
  await link('IMP-BARE', operators.importerBare, 'importer');
  for (const kind of importerKinds) await verification('IMP-BARE', operators.importerBare, 'importer', kind);
  await link('IMP-FAIL', operators.importer, 'importer');
  for (const kind of importerKinds) await verification('IMP-FAIL', operators.importer, 'importer', kind, kind === 'art_18_2_b_labelling' ? 'not_confirmed' : 'confirmed');
  const distributorKinds = ['art_19_2_a_producer_registered', 'art_19_2_b_labelling', 'art_19_2_c_manufacturer_and_importer_marking'];
  await link('DIST-PASS', operators.distributor, 'distributor');
  for (const kind of distributorKinds) await verification('DIST-PASS', operators.distributor, 'distributor', kind);
  await link('DIST-FAIL', operators.distributor, 'distributor');
  for (const kind of distributorKinds) await verification('DIST-FAIL', operators.distributor, 'distributor', kind, kind === 'art_19_2_a_producer_registered' ? 'not_confirmed' : 'confirmed');
}

async function seedDeemedManufacturer() {
  await sql(
    `INSERT INTO operator_micro_enterprise_statements (tenant_id,id,operator_id,is_micro_enterprise,valid_from,valid_to,recorded_by) VALUES ($1,$2,$3,false,'2026-01-01','2031-12-31',$4)`,
    [tenantId, randomUUID(), operators.reseller, recordedBy],
  );
  // A21-NA: a manufacturer only. A21-UNK: a reseller linked, nobody has said whether it sells under its own name.
  await link('A21-NA', operators.manufacturer, 'manufacturer');
  await link('A21-UNK', operators.manufacturer, 'manufacturer');
  await link('A21-UNK', operators.reseller, 'importer');
  // A21-PASS: the reseller sells under its own name and is itself recorded as the manufacturer, so the obligations are assigned.
  await link('A21-PASS', operators.reseller, 'importer');
  await link('A21-PASS', operators.reseller, 'manufacturer');
  // A21-FAIL: the same trigger, but another operator is the recorded manufacturer.
  await link('A21-FAIL', operators.manufacturer, 'manufacturer');
  await link('A21-FAIL', operators.reseller, 'importer');
  for (const id of ['A21-PASS', 'A21-FAIL']) {
    await sql(
      `INSERT INTO deemed_manufacturer_facts (tenant_id,id,packaging_id,operator_id,operator_role,trigger_kind,occurred_on,recorded_by) VALUES ($1,$2,$3,$4,'importer','own_name_or_trademark','2030-02-01',$5)`,
      [tenantId, randomUUID(), id, operators.reseller, recordedBy],
    );
  }
}

async function transfer(packagingId, from, to, reusability) {
  await sql(
    `INSERT INTO packaging_chain_of_custody (tenant_id,id,packaging_id,from_operator_id,to_operator_id,transferred_on,reusability,created_by) VALUES ($1,$2,$3,$4,$5,'2030-03-01',$6,$7)`,
    [tenantId, randomUUID(), packagingId, from, to, reusability, recordedBy],
  );
}

async function seedChainOfCustody() {
  await link('C22-PASS', operators.importer, 'importer');
  await transfer('C22-PASS', operators.manufacturer, operators.importer, 'single_use');
  // C22-NORECV: a distributor is linked but no transfer names it as the receiver.
  await link('C22-NORECV', operators.importer, 'importer');
  await link('C22-NORECV', operators.distributor, 'distributor');
  await transfer('C22-NORECV', operators.manufacturer, operators.importer, 'single_use');
  // C22-RETAIN: stated reusable (10 years) while the transfer was recorded single-use (5 years).
  await link('C22-RETAIN', operators.importer, 'importer');
  await transfer('C22-RETAIN', operators.manufacturer, operators.importer, 'single_use');
}

async function seedSubstances() {
  await sql(
    `INSERT INTO substances_of_concern_assessments (tenant_id,id,packaging_id,assessed_on,outcome,evidence_id,recorded_by) VALUES ($1,$2,'S51-PASS','2030-02-01','none_identified',$3,$4)`,
    [tenantId, randomUUID(), substanceEvidenceId, recordedBy],
  );
  // S51-FAIL: a file is linked, but the assessment names substances without a named item or a measure.
  const failEvidenceId = await evidenceFile(R.SUBSTANCES, await ruleVersionOf(R.SUBSTANCES), 'SUBSTANCES_OF_CONCERN_ASSESSMENT', 'S51-FAIL');
  await sql(
    `INSERT INTO substances_of_concern_assessments (tenant_id,id,packaging_id,assessed_on,outcome,evidence_id,recorded_by) VALUES ($1,$2,'S51-FAIL','2030-02-01','substances_identified',$3,$4)`,
    [tenantId, randomUUID(), failEvidenceId, recordedBy],
  );
  // S51-NOFILE (E3): an assessment is recorded and no file is linked to it: missing evidence, unknown, not a failure.
  await sql(
    `INSERT INTO substances_of_concern_assessments (tenant_id,id,packaging_id,assessed_on,outcome,recorded_by) VALUES ($1,$2,'S51-NOFILE','2030-02-01','none_identified',$3)`,
    [tenantId, randomUUID(), recordedBy],
  );
}

async function seedReuseConditions() {
  const kinds = [
    'art_11_1_a_reuse_objective', 'art_11_1_b_rotations_designed', 'art_11_1_c_health_safety_hygiene', 'art_11_1_d_emptied_without_damage',
    'art_11_1_e_refill_keeps_quality_and_safety', 'art_11_1_f_reconditioning_annex_vi_part_b', 'art_11_1_g_labels_and_information',
    'art_11_1_h_handling_without_risk', 'art_11_1_i_recyclable_art_6',
  ];
  for (const id of ['R11-PASS', 'R11-FAIL', 'R11-NA']) {
    for (const kind of kinds) {
      await sql(
        `INSERT INTO packaging_reuse_conditions (tenant_id,id,packaging_id,condition_kind,condition_met,stated_on,recorded_by) VALUES ($1,$2,$3,$4,$5,'2030-02-01',$6)`,
        [tenantId, randomUUID(), id, kind, !(id === 'R11-FAIL' && kind === 'art_11_1_d_emptied_without_damage'), recordedBy],
      );
    }
  }
}

async function classification(packagingId, formatClass, fields = {}) {
  const names = Object.keys(fields);
  await sql(
    `INSERT INTO packaging_format_classifications (tenant_id,id,packaging_id,format_class,stated_on,recorded_by${names.map((name) => `,${name}`).join('')})
     VALUES ($1,$2,$3,$4,'2030-02-01',$5${names.map((name, index) => `,$${index + 6}`).join('')})`,
    [tenantId, randomUUID(), packagingId, formatClass, recordedBy, ...names.map((name) => fields[name])],
  );
}

async function exemption(packagingId, marketId, country) {
  await sql(
    `INSERT INTO packaging_format_derogations (tenant_id,id,packaging_id,market_id,country_code,derogation_kind,annex_v_row,in_force_from,in_force_to,exemption_reason,recorded_by)
     VALUES ($1,$2,$3,$4,$5,'annex_v_point_2_exemption',2,'2029-01-01','2031-12-31','avoid_water_loss',$6)`,
    [tenantId, randomUUID(), packagingId, marketId, country, recordedBy],
  );
}

async function seedFormats() {
  const grouped = { grouped_for_convenience_purchase: true, grouped_necessary_for_handling: false };
  const freshFruit = { unprocessed_fresh_fruit_vegetables: true, prepacked_content_mass_g: 1000 };
  await classification('F25-PASS', 'not_listed_in_annex_v');
  await classification('F25-FAIL', 'annex_v_1_single_use_plastic_grouped', grouped);
  await classification('F25-EXEMPT', 'annex_v_2_fresh_fruit_vegetables_unprocessed', freshFruit);
  await classification('F25-PARTIAL', 'annex_v_2_fresh_fruit_vegetables_unprocessed', freshFruit);
  // F25-UNK: no classification at all.
  const exemptDe = await market('F25-EXEMPT', 'DE');
  await exemption('F25-EXEMPT', exemptDe, 'DE');
  const partialDe = await market('F25-PARTIAL', 'DE');
  await market('F25-PARTIAL', 'FR');
  await exemption('F25-PARTIAL', partialDe, 'DE');
}

async function seedRecycledContentFacts() {
  for (const id of ['R7C-OK', 'R7C-FAIL']) await setPackaging(id, { single_use_beverage_bottle: true });
  for (const id of ['R7A-OK', 'R7A-FAIL', 'R7B-OK', 'R7B-FAIL', 'R7D-OK', 'R7D-FAIL', 'R7-NONE']) await setPackaging(id, { single_use_beverage_bottle: false });
  // R7-UNK keeps `single_use_beverage_bottle` NULL: the category is not established.
}

// ---------------------------------------------------------------------------------------------------
// Running and asserting

const proven = new Map();
let run;

async function assess(at, ids = packagingIds) {
  const result = await runAssessments(pool, identity, { packagingIds: ids, at: new Date(at) });
  const byKey = new Map();
  for (const item of result.results) byKey.set(`${item.packagingId}|${item.ruleId}`, item);
  return byKey;
}

let seeding = null;
let firstRun;
async function results() {
  seeding ??= build();
  await seeding;
  return run;
}

// Version 2.0.0 of the four Article 7(1) rules reads the act of Article 7(8) and the plant averages; until that act is on record it answers
// UNKNOWN by design. The PASS and FAIL of the categories are proven on the versions 1.x, so version 2.0.0 is withdrawn for the main runs
// (the lifecycle change the product itself offers) and put back by its own test below.
const A7_RULES = [R.A7A, R.A7B, R.A7C, R.A7D];
async function setVersion2Lifecycle(status) {
  await sql(`UPDATE rule_versions SET lifecycle_status = $1 WHERE tenant_id = $2 AND rule_id = ANY($3) AND version = '2.0.0'`, [status, tenantId, A7_RULES]);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM rule_versions WHERE tenant_id = $1 AND rule_id = ANY($2) AND version = '2.0.0' AND lifecycle_status = $3`, [tenantId, A7_RULES, status])).rows[0].n, 4, 'control: the four 2.0.0 rules exist and changed');
}

async function build() {
  {
    await setVersion2Lifecycle('withdrawn');
    await seedShared();
    await seedArticle15Identification();
    await seedCorrectiveMeasures();
    await seedAuthorityRequests();
    await seedTechnicalDocumentation();
    await seedRepresentatives();
    await seedImportersAndDistributors();
    await seedDeemedManufacturer();
    await seedChainOfCustody();
    await seedSubstances();
    await seedReuseConditions();
    await seedFormats();
    await seedRecycledContentFacts();
    firstRun = await assess(RUN_ONE); // the history the Article 15(4) link is read from
    await seedReassessment();
    await failCmOldAfterFirstRun();
    run = await assess(RUN_TWO);
    // CM-OLD (B4): the rule passed in the first run and fails in the second; its measure is older than the pass, so it is not accepted,
    // and a third run that reads the recorded finding answers the same.
    const third = await assess(RUN_THREE, ['CM-OLD']);
    for (const [key, value] of third) run.set(key, value);
  }
}

async function expectOutcome(packagingId, ruleId, expected, input) {
  const byKey = await results();
  const found = byKey.get(`${packagingId}|${ruleId}`);
  assert.ok(found, `no result for ${packagingId} under ${ruleId}`);
  assert.equal(found.outcome, expected, `${packagingId} under ${ruleId}: ${JSON.stringify(found.trace)}`);
  const key = ruleId;
  if (!proven.has(key)) proven.set(key, new Set());
  proven.get(key).add(expected);
  if (input) {
    const snapshot = (await sql('SELECT input_snapshot FROM assessments WHERE id = $1', [found.assessmentId])).rows[0].input_snapshot;
    for (const [name, value] of Object.entries(input)) assert.deepEqual(snapshot[name], value, `${packagingId} input ${name}`);
  }
  return found;
}

test('Article 15(5) and 15(6): identification and manufacturer details', async () => {
  await expectOutcome('I-OK', R.IDENT, 'PASS');
  await expectOutcome('I-BAD', R.IDENT, 'FAIL');
  await expectOutcome('MF-OK', R.MANUF, 'PASS');
  await expectOutcome('MF-BAD', R.MANUF, 'UNKNOWN');
  await expectOutcome('MF-NOPOINT', R.MANUF, 'FAIL');
});

test('Article 15(8): a finding needs a recorded measure, and the authority has to be informed', async () => {
  // The incomplete substances record fails two rules of Article 5(1) since the content is read: the one that asks for an assessment on record
  // and the one that names the defect. Two rules failing are two findings, each answered by the same measure.
  await expectOutcome('CM-PASS', R.CM_RECORDED, 'PASS', { 'derived.failingFindingCount': 2 });
  // B4: identified and acted on before the product first saw the failure, and no earlier PASS: accepted.
  await expectOutcome('CM-EARLY', R.CM_RECORDED, 'PASS');
  // B4: a measure older than the last PASS of the rule does not close a later finding.
  await expectOutcome('CM-OLD', R.CM_RECORDED, 'FAIL');
  await expectOutcome('CM-NONE', R.CM_RECORDED, 'UNKNOWN');
  await expectOutcome('CM-PASS', R.CM_INFORMED, 'PASS');
  await expectOutcome('CM-HALF', R.CM_INFORMED, 'FAIL');
  await expectOutcome('CM-NONOTIF', R.CM_INFORMED, 'UNKNOWN');
});

test('Article 15(8): the first assessment gives the final answer, without any earlier result', async () => {
  await results();
  const expected = { 'CM-PASS': 'PASS', 'CM-EARLY': 'PASS', 'CM-NONE': 'UNKNOWN', 'CM-OLD': 'NOT_APPLICABLE' };
  for (const [id, outcome] of Object.entries(expected)) assert.equal(firstRun.get(`${id}|${R.CM_RECORDED}`).outcome, outcome, id);
  for (const [key, value] of firstRun) {
    const [packagingId, ruleId] = key.split('|');
    if (![R.CM_RECORDED, R.CM_INFORMED].includes(ruleId) || packagingId === 'CM-OLD') continue; // CM-OLD: its data changes between the runs
    assert.equal(value.outcome, run.get(key).outcome, `${key} changed between the first and the second run on the same data`);
  }
});

test('Article 15(10): an authority request is answered in time and completely', async () => {
  await expectOutcome('AR-PASS', R.AUTH_REQ, 'PASS', { 'derived.authorityRequestCount': 1 });
  await expectOutcome('AR-LATE', R.AUTH_REQ, 'FAIL', { 'derived.authorityRequestsAnsweredInTime': false });
  // No response at all and the due date has passed: that date is the fact that makes it a finding.
  await expectOutcome('AR-OPEN', R.AUTH_REQ, 'FAIL', { 'derived.authorityRequestsAnsweredInTime': false, 'derived.authorityResponsesComplete': false });
  await expectOutcome('AR-OPEN', R.AUTH_COMPLETE, 'FAIL');
  await expectOutcome('AR-PARTIAL', R.AUTH_REQ, 'PASS', { 'derived.authorityResponsesComplete': false });
  // Review R1b: the completeness is a rule of its own, so the in-time answer and the partial content are told apart.
  await expectOutcome('AR-PARTIAL', R.AUTH_COMPLETE, 'FAIL', { 'derived.authorityResponsesComplete': false });
  await expectOutcome('AR-PASS', R.AUTH_COMPLETE, 'PASS');
});

test('Article 15(2) to 15(4): technical documentation, retention and the re-assessment after a change', async () => {
  await expectOutcome('TD-PASS', R.TECH_DOC, 'PASS', { 'derived.technicalDocumentationComplete': true, 'derived.euDeclarationSigned': true, 'derived.documentationRetentionObserved': true });
  // Review R1 W9: Annex VII asks for its elements "wherever applicable", so an element not recorded is a gap and never a failure.
  await expectOutcome('TD-FAIL', R.TECH_DOC, 'UNKNOWN', { 'derived.technicalDocumentationComplete': false });
  await expectOutcome('RA-PASS', R.REASSESS, 'PASS', { 'derived.reassessmentLinkedAfterChange': true });
  await expectOutcome('RA-FAIL', R.REASSESS, 'FAIL', { 'derived.reassessmentLinkedAfterChange': false });
  await expectOutcome('RA-OPEN', R.REASSESS, 'UNKNOWN', { 'derived.reassessmentLinkedAfterChange': null });
});

test('Article 16: supplier information', async () => {
  await expectOutcome('SUP-PASS', R.SUPPLIER, 'PASS', { 'derived.supplierInformationProvided': true });
  await expectOutcome('SUP-NONE', R.SUPPLIER, 'UNKNOWN', { 'derived.supplierInformationProvided': null });
  await expectOutcome('SUP-FAIL', R.SUPPLIER, 'FAIL', { 'derived.supplierInformationProvided': false });
});

test('Article 17: the mandate is current and its scope does not claim the manufacturer\'s own duties', async () => {
  await expectOutcome('REP-PASS', R.MANDATE_CURRENT, 'PASS', { 'derived.authorisedRepresentativeMandateCurrent': true });
  await expectOutcome('REP-EXPIRED', R.MANDATE_CURRENT, 'FAIL', { 'derived.authorisedRepresentativeMandateCurrent': false });
  await expectOutcome('REP-PASS', R.MANDATE_SCOPE, 'PASS', { 'derived.authorisedRepresentativeMandateScopeLawful': true });
  await expectOutcome('REP-UNSTATED', R.MANDATE_SCOPE, 'UNKNOWN', { 'derived.authorisedRepresentativeMandateScopeLawful': null });
  await expectOutcome('REP-SCOPE', R.MANDATE_SCOPE, 'FAIL', { 'derived.authorisedRepresentativeMandateScopeLawful': false });
});

test('Article 18 and 19: importer and distributor verifications', async () => {
  await expectOutcome('IMP-PASS', R.IMP_VERIFY, 'PASS', { 'derived.importerVerificationsRecorded': true });
  await expectOutcome('IMP-FAIL', R.IMP_VERIFY, 'FAIL', { 'derived.importerVerificationsRecorded': false });
  await expectOutcome('DIST-PASS', R.DIST_VERIFY, 'PASS', { 'derived.distributorVerificationsRecorded': true });
  await expectOutcome('DIST-FAIL', R.DIST_VERIFY, 'FAIL', { 'derived.distributorVerificationsRecorded': false });
  // The importer's details: a missing trade name is a FAIL, a complete set with its medium is a PASS, and a complete set
  // whose medium nobody stated is UNKNOWN.
  await expectOutcome('IMP-BARE', R.IMP_DETAILS, 'UNKNOWN', { 'derived.importerDetailsComplete': null });
  await expectOutcome('IMP-PASS', R.IMP_DETAILS, 'PASS', { 'derived.importerDetailsComplete': true });
  await expectOutcome('IMP-NOMEDIUM', R.IMP_DETAILS, 'UNKNOWN', { 'derived.importerDetailsComplete': null });
});

test('Article 21: PASS, FAIL, UNKNOWN and NOT_APPLICABLE on database data', async () => {
  await expectOutcome('A21-PASS', R.DEEMED, 'PASS', { 'derived.deemedManufacturerTrigger': true, 'derived.deemedManufacturerObligationsAssigned': true, 'derived.deemedManufacturerFactCount': 1 });
  await expectOutcome('A21-FAIL', R.DEEMED, 'FAIL', { 'derived.deemedManufacturerTrigger': true, 'derived.deemedManufacturerObligationsAssigned': false });
  await expectOutcome('A21-UNK', R.DEEMED, 'UNKNOWN', { 'derived.deemedManufacturerTrigger': null, 'derived.deemedManufacturerFactCount': 0 });
  await expectOutcome('A21-NA', R.DEEMED, 'NOT_APPLICABLE', { 'derived.deemedManufacturerTrigger': false });
});

test('Article 22: the chain of custody is recorded and kept long enough', async () => {
  await expectOutcome('C22-PASS', R.CUSTODY, 'PASS', { 'derived.chainOfCustodyRecorded': true, 'derived.chainOfCustodyRetentionObserved': true });
  await expectOutcome('C22-PASS', R.CUSTODY_RETENTION, 'PASS');
  await expectOutcome('C22-NORECV', R.CUSTODY, 'UNKNOWN', { 'derived.chainOfCustodyRecorded': null }); // review R1c C1
  await expectOutcome('C22-RETAIN', R.CUSTODY, 'PASS', { 'derived.chainOfCustodyRetentionObserved': false });
  await expectOutcome('C22-RETAIN', R.CUSTODY_RETENTION, 'FAIL', { 'derived.chainOfCustodyRetentionObserved': false });
});

test('Article 5(1): an assessment of substances of concern is on record', async () => {
  await expectOutcome('S51-PASS', R.SUBSTANCES, 'PASS', { 'derived.substancesAssessmentRecorded': true });
  await expectOutcome('S51-FAIL', R.SUBSTANCES, 'FAIL', { 'derived.substancesAssessmentRecorded': false });
  await expectOutcome('S51-NONE', R.SUBSTANCES, 'UNKNOWN', { 'derived.substancesAssessmentRecorded': null });
  await expectOutcome('S51-NOFILE', R.SUBSTANCES, 'UNKNOWN', { 'derived.substancesAssessmentRecorded': null });
});

test('Article 11(1): the conditions of reusable packaging are recorded', async () => {
  await expectOutcome('R11-PASS', R.REUSE, 'PASS', { 'derived.reusableConditionsComplete': true });
  await expectOutcome('R11-FAIL', R.REUSE, 'FAIL', { 'derived.reusableConditionsComplete': false });
  await expectOutcome('R11-NA', R.REUSE, 'NOT_APPLICABLE');
});

test('Article 25 and Annex V: one verdict per packaging, States named when a derogation covers only some', async () => {
  await expectOutcome('F25-PASS', R.FORMATS, 'PASS', { 'derived.prohibitedFormatUnexemptedMarketCount': 0 });
  await expectOutcome('F25-FAIL', R.FORMATS, 'FAIL', { 'derived.prohibitedFormatUnexemptedMarkets': ['DE'] });
  await expectOutcome('F25-EXEMPT', R.FORMATS, 'PASS', { 'derived.prohibitedFormatUnexemptedMarketCount': 0 });
  await expectOutcome('F25-PARTIAL', R.FORMATS, 'FAIL', { 'derived.prohibitedFormatUnexemptedMarkets': ['FR'], 'derived.prohibitedFormatUnexemptedMarketCount': 1 });
  await expectOutcome('F25-UNK', R.FORMATS, 'UNKNOWN', { 'derived.prohibitedFormatUnexemptedMarketCount': null });
});

test('Article 7(1): four categories, each with its own minimum', async () => {
  await expectOutcome('R7A-OK', R.A7A, 'PASS', { 'derived.recycledContentCategory': 'contact_sensitive_pet' });
  await expectOutcome('R7A-FAIL', R.A7A, 'FAIL');
  await expectOutcome('R7B-OK', R.A7B, 'PASS', { 'derived.recycledContentCategory': 'contact_sensitive_other_plastic' });
  await expectOutcome('R7B-FAIL', R.A7B, 'FAIL');
  await expectOutcome('R7C-OK', R.A7C, 'PASS', { 'derived.recycledContentCategory': 'single_use_plastic_beverage_bottle' });
  await expectOutcome('R7C-FAIL', R.A7C, 'FAIL');
  await expectOutcome('R7D-OK', R.A7D, 'PASS', { 'derived.recycledContentCategory': 'other_plastic' });
  await expectOutcome('R7D-FAIL', R.A7D, 'FAIL');
  // A packaging of another category is not in the scope of a rule, whatever its share.
  await expectOutcome('R7A-OK', R.A7D, 'NOT_APPLICABLE');
  await expectOutcome('R7D-OK', R.A7A, 'NOT_APPLICABLE');
  // No plastic part: excluded. The beverage-bottle fact not stated: the category is not established.
  for (const rule of [R.A7A, R.A7B, R.A7C, R.A7D]) await expectOutcome('R7-NONE', rule, 'NOT_APPLICABLE', { 'derived.recycledContentCategory': 'excluded_no_plastic_part' });
  for (const rule of [R.A7A, R.A7B, R.A7C, R.A7D]) await expectOutcome('R7-UNK', rule, 'UNKNOWN', { 'derived.recycledContentCategory': null });
});

test('Article 7(1), version 2.0.0: UNKNOWN, with the act of Article 7(8) named as the missing input, while no act is on record', async () => {
  await results();
  await setVersion2Lifecycle('draft');
  try {
    const ids = ['R7A-OK', 'R7A-FAIL', 'R7B-OK', 'R7B-FAIL', 'R7C-OK', 'R7C-FAIL', 'R7D-OK', 'R7D-FAIL'];
    const later = await assess('2030-06-01T12:20:00.000Z', ids);
    for (const [id, rule] of [['R7A-OK', R.A7A], ['R7A-FAIL', R.A7A], ['R7B-OK', R.A7B], ['R7B-FAIL', R.A7B], ['R7C-OK', R.A7C], ['R7C-FAIL', R.A7C], ['R7D-OK', R.A7D], ['R7D-FAIL', R.A7D]]) {
      const found = later.get(`${id}|${rule}`);
      assert.ok(found, `no result for ${id} under ${rule}`);
      assert.equal(found.ruleVersion, '2.0.0', `${id}: the newest version is the one in force`);
      assert.equal(found.outcome, 'UNKNOWN', `${id} under ${rule}: ${JSON.stringify(found.trace)}`);
      assert.ok(found.trace.some((entry) => entry.field === 'derived.recycledContentActDateReached71'), `${id}: the act of Article 7(8) is named`);
    }
  } finally {
    await setVersion2Lifecycle('withdrawn');
  }
});

test('every rule of Articles 5(1), 7(1), 11, 15 to 22 and 25 gave both PASS and FAIL on database data', async () => {
  await results();
  const missing = [];
  for (const rule of Object.values(R)) {
    const seen = proven.get(rule) ?? new Set();
    for (const outcome of ['PASS', 'FAIL']) {
      // B5: nothing the register holds states that an importer's details were NOT placed, so this rule has no FAIL on data.
      if (rule === R.IMP_DETAILS && outcome === 'FAIL') continue;
      // W9: a missing Annex VII element is never a failure on data.
      if (rule === R.TECH_DOC && outcome === 'FAIL') continue;
      // R1c C1: a linked importer or distributor with no transfer recorded is a gap in the record, so this rule has no FAIL on data.
      if (rule === R.CUSTODY && outcome === 'FAIL') continue;
      if (!seen.has(outcome)) missing.push(`${rule}: ${outcome}`);
    }
  }
  assert.deepEqual(missing, []);
  for (const [rule, outcomes] of [...proven.entries()].sort()) process.stdout.write(`PROVEN ${rule}: ${[...outcomes].sort().join(',')}\n`);
});
