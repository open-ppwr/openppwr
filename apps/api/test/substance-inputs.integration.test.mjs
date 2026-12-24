// The data layer behind the K1 rule package: substances, food contact, environmental claims, identification.
//
// Before migration 047 nothing in the product computed the inputs of the K1 rules, so none of them could answer
// anything but UNKNOWN. This file proves the inputs are now calculated from stored data, and — the half that
// matters more — that a missing datum can never become a PASS:
//
//   * no data                      -> null input -> UNKNOWN and a gap, never PASS
//   * a reported zero              -> a real value, distinct from no data
//   * crystal glass in derogation  -> UNKNOWN, never FAIL, and the input is never `false`
//   * mixed units                  -> converted, not assumed
//   * another tenant's rows        -> invisible, even under the same packaging id
//
// Assessments are run through `runAssessments` with an explicit date, because two of the claims depend on the date
// (the K1 heavy-metals rule has two versions, and the derogation ends on 2029-12-31).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import {
  computeEnvironmentalClaims, computeHeavyMetals, computeHeavyMetalsLimitEnforceable, computeIdentification,
  computeManufacturerDetails, computePfas, convertConcentration,
} from '@openppwr/packaging-domain';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { runAssessments } from '../src/assessment-service.mjs';
import { registerDerogationFactsRoutes } from '../src/derogation-facts-service.mjs';
import { catalogueV2 } from './v2-client.mjs';

let database;
let pool;
let server;
let baseUrl;
let identities;
let tenantId;
let identity;
const storageRoot = resolve('.runtime-test', `substances-${randomUUID()}`);
const AT = '2026-12-21T12:00:00.000Z';
const recordedBy = randomUUID();

const HM = 'PPWR-K1-A5-4-HEAVY-METALS';
const PFAS_SINGLE = 'PPWR-K1-A5-5A-PFAS-SINGLE';
const PFAS_SUM = 'PPWR-K1-A5-5B-PFAS-SUM';
const PFAS_TOTAL = 'PPWR-K1-A5-5C-PFAS-TOTAL';
const CLAIM_MIN = 'PPWR-K1-A14-CLAIM-BEYOND-MINIMUM';
const CLAIM_SCOPE = 'PPWR-K1-A14-CLAIM-SCOPE-STATED';
const IDENT = 'PPWR-K1-A15-5-IDENTIFICATION';
const MANUF = 'PPWR-K1-A15-6-MANUFACTURER-DETAILS';

const packagingIds = [
  'M-OK', 'M-FAIL', 'M-EDGE', 'M-MISSING', 'M-ZERO', 'M-NONE', 'M-BDL-LOW', 'M-BDL-HIGH', 'M-UNITS', 'M-SUPERSEDED',
  'M-DG-NONE', 'M-DG-GLASS-OK', 'M-DG-GLASS-UNMET', 'M-DG-GLASS-PARTIAL', 'M-DG-CRATE-OK', 'M-DG-GLASS-LOW',
  'CRY-IN', 'CRY-UNKNOWN', 'CRY-NONE', 'CRY-NOCOND', 'CRY-LATE',
  'P-OK', 'P-FAIL', 'P-UNCLASSIFIED', 'P-NOFOOD', 'P-UNITS', 'P-TF-HIGH', 'P-BDL-LOW', 'P-BDL-HIGH', 'P-CONFLICT', 'P-EXPIRED', 'P-SUPERSEDED', 'P-NODATA',
  'C-OK', 'C-EMPTY', 'C-NOREVIEW', 'C-BAD', 'C-STALE',
  'I-OK', 'I-QR', 'I-DOC', 'I-DOC-NOREASON', 'I-NONE',
  'MF-OK', 'MF-NOLOC', 'MF-NONE',
];

const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-1', name: 'Fictional supplier' }],
  materials: [{ id: 'MAT-1', name: 'Fictional glass', family: 'glass' }],
  components: [
    { id: 'CMP-A', name: 'Body', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 10 },
    { id: 'CMP-B', name: 'Closure', materialId: 'MAT-1', supplierId: 'SUP-1', massG: 5 },
  ],
  packaging: packagingIds.map((id) => ({
    id, name: id, packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: 40,
    bom: { id: `BOM-${id}`, version: 1, lines: [{ componentId: 'CMP-A', quantity: 1, unit: 'piece' }, { componentId: 'CMP-B', quantity: 1, unit: 'piece' }] },
  })),
};

before(async () => {
  database = await startTestDatabase('api-substances');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const secret = `substances-test-bootstrap-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, routeModules: [registerDerogationFactsRoutes] });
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
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json', 'idempotency-key': 'substances-catalogue' },
    body: JSON.stringify(catalogueV2(catalogue)),
  });
  assert.equal(imported.status, 200, JSON.stringify(await imported.json()));

  const k1 = JSON.parse(await readFile(resolve(import.meta.dirname, '..', '..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  const loaded = await fetch(`${baseUrl}/v2/rule-packages`, { method: 'POST', headers: { authorization: `Bearer ${identities.tenant_admin.token}`, 'content-type': 'application/json' }, body: JSON.stringify(k1) });
  assert.equal(loaded.status, 201, JSON.stringify(await loaded.json()));

  await seedEvidence();
  await seedData();
  await seedDerogationFacts();
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------
// Fixtures

// One accepted, clean piece of evidence per rule and evidence type. The rules require evidence for the two
// substance obligations; without it every outcome would be UNKNOWN for a reason that has nothing to do with the
// inputs under test. The evidence is attached to a requirement of one packaging and found by supplier and rule.
const evidenceIds = new Map();
async function seedEvidence() {
  const wanted = [
    [HM, '1.0.0', 'HEAVY_METALS_DECLARATION'], [HM, '2.0.0', 'HEAVY_METALS_DECLARATION'], [HM, '3.0.0', 'HEAVY_METALS_DECLARATION'],
    [PFAS_SINGLE, '1.0.0', 'PFAS_FOOD_CONTACT_DECLARATION'], [PFAS_SUM, '1.0.0', 'PFAS_FOOD_CONTACT_DECLARATION'], [PFAS_TOTAL, '1.0.0', 'PFAS_FOOD_CONTACT_DECLARATION'],
    // Evidence is demanded per rule version, so a requirement raised for 1.0.0 does not satisfy 2.0.0 and the
    // fixture has to seed both. The heavy-metals rule needed this from the start, because the crystal-glass
    // derogation gave it two versions; the PFAS rules acquired a second version when they gained an
    // applicability condition, and without this line every PFAS outcome came back required_evidence_missing.
    [PFAS_SINGLE, '2.0.0', 'PFAS_FOOD_CONTACT_DECLARATION'], [PFAS_SUM, '2.0.0', 'PFAS_FOOD_CONTACT_DECLARATION'], [PFAS_TOTAL, '2.0.0', 'PFAS_FOOD_CONTACT_DECLARATION'],
    // The claim rules acquired a second version when they began requiring substantiation. Version 1.0.0 required
    // no evidence at all, which is the defect that version existed to carry - a claim entered with nothing behind
    // it passed. Seeding only 1.0.0 here would have left every claim outcome UNKNOWN on missing evidence and hidden
    // whatever these tests are actually about.
    [CLAIM_MIN, '2.0.0', 'ENVIRONMENTAL_CLAIM_SUBSTANTIATION'], [CLAIM_SCOPE, '2.0.0', 'ENVIRONMENTAL_CLAIM_SUBSTANTIATION'],
    [CLAIM_MIN, '2.1.0', 'ENVIRONMENTAL_CLAIM_SUBSTANTIATION'], [CLAIM_SCOPE, '2.1.0', 'ENVIRONMENTAL_CLAIM_SUBSTANTIATION'],
  ];
  // Evidence is attached to the packaging it documents (U3), so every packaging under test gets its own file.
  for (const packagingId of packagingIds) for (const [ruleId, version, type] of wanted) {
    const requirementId = randomUUID();
    const fileId = randomUUID();
    await database.admin.query(
      `INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$6,'SUP-1',$3,$4,$5) ON CONFLICT DO NOTHING`,
      [tenantId, requirementId, type, ruleId, version, packagingId],
    );
    const existing = await database.admin.query(`SELECT id FROM evidence_requirements WHERE tenant_id=$1 AND packaging_id=$5 AND supplier_id='SUP-1' AND evidence_type=$2 AND rule_id=$3 AND rule_version=$4`, [tenantId, type, ruleId, version, packagingId]);
    await database.admin.query(
      `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,uploaded_by)
       VALUES ($1,$2,$3,'SUP-1',$4,'report.pdf','report.pdf','application/pdf','application/pdf',100,$5,$6,'clean','accepted',$7)`,
      [tenantId, fileId, existing.rows[0].id, type, 'a'.repeat(64), `fixture/${fileId}`, recordedBy],
    );
    if (packagingId === 'M-OK') evidenceIds.set(`${ruleId}|${version}`, fileId);
  }
}

// A metal result. `spec` is a number (mg/kg), `{ v, unit }`, `{ bdl, unit }` for "below the detection limit".
async function metal(packagingId, componentId, name, spec, extra = {}) {
  const parsed = typeof spec === 'number' ? { v: spec, unit: 'mg/kg' } : spec;
  const below = parsed.bdl !== undefined;
  const id = extra.id ?? randomUUID();
  await database.admin.query(
    `INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,detection_limit,measured_on,expires_on,supersedes_id,recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [extra.tenantId ?? tenantId, id, packagingId, componentId, name, below ? null : parsed.v, parsed.unit ?? 'mg/kg', below ? 'below_detection_limit' : 'measured', below ? parsed.bdl : null,
      extra.measuredOn ?? null, extra.expiresOn ?? null, extra.supersedes ?? null, recordedBy],
  );
  return id;
}

const METALS = ['lead', 'cadmium', 'mercury', 'hexavalent_chromium'];
// Four results for one component. `values` is one spec per metal in the order above, or one spec for all four.
async function metals(packagingId, componentId, values) {
  const list = Array.isArray(values) ? values : [values, values, values, values];
  for (let index = 0; index < 4; index += 1) await metal(packagingId, componentId, METALS[index], list[index]);
}

async function pfas(packagingId, sampleId, analysisType, spec, extra = {}) {
  const parsed = typeof spec === 'number' ? { v: spec, unit: analysisType === 'total_fluorine' || analysisType === 'organic_fluorine' ? 'ppm' : 'ppb' } : spec;
  const below = parsed.bdl !== undefined;
  const id = extra.id ?? randomUUID();
  await database.admin.query(
    `INSERT INTO packaging_pfas_results (tenant_id,id,packaging_id,sample_id,analysis_type,substance_name,value,value_unit,value_qualifier,detection_limit,expanded_uncertainty,measured_on,expires_on,supersedes_id,evidence_id,recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [tenantId, id, packagingId, sampleId, analysisType, analysisType === 'single_pfas' ? (extra.substance ?? 'PFOA') : null, below ? null : parsed.v, parsed.unit, below ? 'below_detection_limit' : 'measured',
      below ? parsed.bdl : null, extra.uncertainty ?? null, extra.measuredOn ?? null, extra.expiresOn ?? null, extra.supersedes ?? null, extra.evidenceId ?? null, recordedBy],
  );
  return id;
}

async function claim(packagingId, fields = {}) {
  await database.admin.query(
    `INSERT INTO packaging_environmental_claims (tenant_id,id,packaging_id,claim_text,characteristic,scope,declared_beyond_minimum,minimum_requirement_reference,criterion_or_method_reference,recorded_by)
     VALUES ($1,$2,$3,'Fictional claim','recyclability',$4,$5,$6,$7,$8)`,
    [tenantId, randomUUID(), packagingId, fields.scope ?? null, fields.beyond ?? null, fields.minimum ?? null, fields.method ?? null, recordedBy],
  );
}

async function review(packagingId) {
  await database.admin.query(`INSERT INTO packaging_claims_reviews (tenant_id,id,packaging_id,reviewed_by) VALUES ($1,$2,$3,$4)`, [tenantId, randomUUID(), packagingId, recordedBy]);
}

async function identification(packagingId, medium, reason = null) {
  await database.admin.query(
    `INSERT INTO packaging_identification (tenant_id,id,packaging_id,element,element_kind,medium,accompanying_document_reason,recorded_by) VALUES ($1,$2,$3,'LOT-2026-001','batch_number',$4,$5,$6)`,
    [tenantId, randomUUID(), packagingId, medium, reason, recordedBy],
  );
}

async function manufacturer(packagingId, location, singlePointOfContact = null) {
  const operatorId = randomUUID();
  await database.admin.query(
    `INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,city,country_code,created_by) VALUES ($1,$2,'Fictional Producer GmbH','Musterstrasse 1','Berlin','DE',$3)`,
    [tenantId, operatorId, recordedBy],
  );
  await database.admin.query(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,'manufacturer',$3)`, [tenantId, operatorId, recordedBy]);
  await database.admin.query(
    `INSERT INTO packaging_operators (tenant_id,id,packaging_id,operator_id,role,valid_from,manufacturer_details_location,created_by) VALUES ($1,$2,$3,$4,'manufacturer','2026-01-01',$5,$6)`,
    [tenantId, randomUUID(), packagingId, operatorId, location, recordedBy],
  );
  // Article 15(6) asks whether the published address is a single point at which the manufacturer can in fact be
  // contacted. Left unrecorded by default, so the fixture's own silence reads as UNKNOWN rather than as an answer.
  if (singlePointOfContact !== null) {
    await database.admin.query(
      `INSERT INTO economic_operator_contact_points (tenant_id,id,operator_id,single_point_of_contact,recorded_by) VALUES ($1,$2,$3,$4,$5)`,
      [tenantId, randomUUID(), operatorId, singlePointOfContact, recordedBy],
    );
  }
}

async function setPackaging(packagingId, columns) {
  const names = Object.keys(columns);
  await database.admin.query(`UPDATE packaging SET ${names.map((name, index) => `${name} = $${index + 3}`).join(', ')} WHERE tenant_id = $1 AND id = $2`, [tenantId, packagingId, ...names.map((name) => columns[name])]);
}

// B1 (Article 70(3)): the same 110 mg/kg lead-equivalent sum on every M-DG packaging; only the recorded statements differ.
async function postFact(packagingId, path, body) {
  const response = await fetch(`${baseUrl}/v2/packaging/${packagingId}/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${identities.packaging_editor.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ statedOn: '2026-12-01', ...body }),
  });
  assert.equal(response.status, 201, JSON.stringify(await response.json()));
}
const GLASS = [['glass_2001_171_reliance', true], ['glass_art4_no_intentional_introduction', true], ['glass_art4_excess_only_from_recycled_material', true], ['glass_art5_average_exceeds_200_ppm', false]];
async function seedDerogationFacts() {
  for (const id of ['M-DG-NONE', 'M-DG-GLASS-OK', 'M-DG-GLASS-UNMET', 'M-DG-GLASS-PARTIAL', 'M-DG-CRATE-OK']) {
    await metals(id, 'CMP-A', [10, 5, 1, 4]); await metals(id, 'CMP-B', [90, 10, 5, 5]);
  }
  await metals('M-DG-GLASS-LOW', 'CMP-A', [10, 5, 1, 4]); await metals('M-DG-GLASS-LOW', 'CMP-B', [20, 5, 5, 5]);
  for (const [kind, value] of GLASS) await postFact('M-DG-GLASS-OK', 'heavy-metal-derogation-facts', { factKind: kind, factValue: value });
  for (const [kind, value] of GLASS) await postFact('M-DG-GLASS-UNMET', 'heavy-metal-derogation-facts', { factKind: kind, factValue: kind === 'glass_art4_excess_only_from_recycled_material' ? false : value });
  for (const [kind, value] of GLASS.slice(0, 2)) await postFact('M-DG-GLASS-PARTIAL', 'heavy-metal-derogation-facts', { factKind: kind, factValue: value });
  for (const [kind, value] of GLASS.slice(0, 2)) await postFact('M-DG-GLASS-LOW', 'heavy-metal-derogation-facts', { factKind: kind, factValue: value });
  for (const kind of ['crates_2009_292_reliance', 'crates_art2_closed_controlled_loop', 'crates_art3_controlled_recycling_process', 'crates_art3_input_only_from_crates_pallets_max_20_percent',
    'crates_art3_no_intentional_introduction', 'crates_art3_excess_only_from_recycling', 'crates_art4_permanent_visible_identification', 'crates_art4_at_least_90_percent_returned',
    'crates_art4_unsuitable_returns_disposed_or_recycled', 'crates_art5_inventory_and_record_keeping', 'crates_art5_annual_declaration_and_report', 'crates_art5_documentation_kept_4_years']) {
    await postFact('M-DG-CRATE-OK', 'heavy-metal-derogation-facts', { factKind: kind, factValue: true });
  }
}

async function seedData() {
  // Version 2.0.0 of the heavy-metals rule needs to know whether the packaging is crystal glass; an ordinary
  // packaging says so. Left unrecorded it would be UNKNOWN for that reason alone (CRY-UNKNOWN covers that case).
  for (const id of packagingIds.filter((name) => name.startsWith('M-'))) await setPackaging(id, { crystal_glass: 'none' });
  // Heavy metals. Two components per packaging, both must carry all four metals.
  await metals('M-OK', 'CMP-A', [10, 5, 1, 4]); await metals('M-OK', 'CMP-B', [20, 5, 5, 5]); // sums 20 and 35
  await metals('M-FAIL', 'CMP-A', [10, 5, 1, 4]); await metals('M-FAIL', 'CMP-B', [90, 10, 5, 5]); // 110 on the second component
  await metals('M-EDGE', 'CMP-A', [100, 0, 0, 0]); await metals('M-EDGE', 'CMP-B', [50, 25, 20, 5]); // exactly 100: passes
  await metals('M-MISSING', 'CMP-A', [1, 1, 1, 1]);
  for (const name of ['lead', 'cadmium', 'mercury']) await metal('M-MISSING', 'CMP-B', name, 1); // hexavalent chromium absent on CMP-B
  await metals('M-ZERO', 'CMP-A', 0); await metals('M-ZERO', 'CMP-B', 0);
  // M-NONE: nothing at all.
  await metals('M-BDL-LOW', 'CMP-A', { bdl: 2, unit: 'mg/kg' }); await metals('M-BDL-LOW', 'CMP-B', { bdl: 2, unit: 'mg/kg' }); // upper bound 8 each
  await metals('M-BDL-HIGH', 'CMP-A', { bdl: 60, unit: 'mg/kg' }); await metals('M-BDL-HIGH', 'CMP-B', 1); // upper 240, lower 0: proves nothing
  // Mixed units: lead 0.05 g/kg = 50 mg/kg, cadmium 20000 ppb = 20 mg/kg, mercury 0.001 percent = 10 mg/kg, chromium 5 ppm. Sum 85.
  await metals('M-UNITS', 'CMP-A', [{ v: 0.05, unit: 'g/kg' }, { v: 20000, unit: 'ppb' }, { v: 0.001, unit: 'percent_mass' }, { v: 5, unit: 'ppm' }]);
  await metals('M-UNITS', 'CMP-B', [{ v: 1, unit: 'ug/kg' }, 0, 0, 0]);
  // A first, failing result replaced by a corrected one.
  const wrong = await metal('M-SUPERSEDED', 'CMP-A', 'lead', 500);
  await metal('M-SUPERSEDED', 'CMP-A', 'lead', 5, { supersedes: wrong });
  for (const name of ['cadmium', 'mercury', 'hexavalent_chromium']) await metal('M-SUPERSEDED', 'CMP-A', name, 1);
  await metals('M-SUPERSEDED', 'CMP-B', 1);

  // Crystal glass. Lead of 5000 mg/kg on one component.
  for (const id of ['CRY-IN', 'CRY-UNKNOWN', 'CRY-NONE', 'CRY-NOCOND', 'CRY-LATE']) {
    await metals(id, 'CMP-A', [5000, 1, 1, 1]); await metals(id, 'CMP-B', 1);
  }
  await setPackaging('CRY-IN', { crystal_glass: 'entire', crystal_glass_conditions_met: true });
  // CRY-UNKNOWN: crystal_glass stays NULL, which is not 'none'.
  await setPackaging('CRY-NONE', { crystal_glass: 'none' });
  await setPackaging('CRY-NOCOND', { crystal_glass: 'partial', crystal_glass_conditions_met: false });
  await setPackaging('CRY-LATE', { crystal_glass: 'entire', crystal_glass_conditions_met: true });

  // PFAS. Single in ppb, sum in ppb, organic or total fluorine in ppm.
  for (const id of ['P-OK', 'P-FAIL', 'P-UNITS', 'P-TF-HIGH', 'P-BDL-LOW', 'P-BDL-HIGH', 'P-CONFLICT', 'P-EXPIRED', 'P-SUPERSEDED', 'P-NODATA']) await setPackaging(id, { food_contact: true, food_contact_basis: 'intended_use_record' });
  await setPackaging('P-NOFOOD', { food_contact: false });
  // P-UNCLASSIFIED: food_contact stays NULL while its results are alarming.
  await pfas('P-OK', 'S1', 'single_pfas', 10, { evidenceId: evidenceIds.get(`${PFAS_SINGLE}|2.0.0`) });
  await pfas('P-OK', 'S1', 'targeted_sum', 100, { uncertainty: 20 }); await pfas('P-OK', 'S1', 'organic_fluorine', 20);
  await pfas('P-FAIL', 'S1', 'single_pfas', 25); await pfas('P-FAIL', 'S1', 'targeted_sum', 250); await pfas('P-FAIL', 'S1', 'organic_fluorine', 50);
  for (const kind of [['single_pfas', 900], ['targeted_sum', 9000], ['organic_fluorine', 900]]) await pfas('P-UNCLASSIFIED', 'S1', kind[0], kind[1]);
  for (const kind of [['single_pfas', 900], ['targeted_sum', 9000], ['organic_fluorine', 900]]) await pfas('P-NOFOOD', 'S1', kind[0], kind[1]);
  // 0.01 ppm = 10 ppb; 0.1 ppm = 100 ppb; total fluorine 30000 ug/kg = 30 mg/kg.
  await pfas('P-UNITS', 'S1', 'single_pfas', { v: 0.01, unit: 'ppm' }); await pfas('P-UNITS', 'S1', 'targeted_sum', { v: 0.1, unit: 'ppm' }); await pfas('P-UNITS', 'S1', 'total_fluorine', { v: 30000, unit: 'ug/kg' });
  // Total fluorine above 50 mg/kg is not PFAS and proves nothing about limit (c).
  await pfas('P-TF-HIGH', 'S1', 'single_pfas', 5); await pfas('P-TF-HIGH', 'S1', 'targeted_sum', 50); await pfas('P-TF-HIGH', 'S1', 'total_fluorine', 80);
  await pfas('P-BDL-LOW', 'S1', 'single_pfas', { bdl: 10, unit: 'ppb' });
  await pfas('P-BDL-HIGH', 'S1', 'single_pfas', { bdl: 30, unit: 'ppb' });
  await pfas('P-CONFLICT', 'S1', 'single_pfas', 10); await pfas('P-CONFLICT', 'S1', 'single_pfas', 30);
  await pfas('P-EXPIRED', 'S1', 'single_pfas', 10, { measuredOn: '2024-01-01', expiresOn: '2025-01-01' });
  const old = await pfas('P-SUPERSEDED', 'S1', 'single_pfas', 40);
  await pfas('P-SUPERSEDED', 'S1', 'single_pfas', 10, { supersedes: old });
  // P-NODATA: food contact, no result.

  // Claims.
  await claim('C-OK', { scope: 'packaging_unit', beyond: true, minimum: 'Regulation (EU) 2025/40, Article 6', method: 'EN 13430' });
  await review('C-OK');
  await review('C-EMPTY');
  await claim('C-NOREVIEW', { scope: 'packaging_unit', beyond: true, minimum: 'Article 6', method: 'EN 13430' });
  await claim('C-BAD', { scope: null, beyond: false });
  await review('C-BAD');
  await review('C-STALE');
  await claim('C-STALE', { scope: 'packaging_unit', beyond: true, minimum: 'Article 6', method: 'EN 13430' }); // recorded after the review

  // Identification and manufacturer.
  await identification('I-OK', 'on_packaging');
  await identification('I-QR', 'data_carrier');
  await identification('I-DOC', 'accompanying_document', 'The packaging is too small to bear a batch number.');
  await identification('I-DOC-NOREASON', 'accompanying_document');
  await manufacturer('MF-OK', 'in_code', true);
  await manufacturer('MF-NOLOC', null, true);
}

// ---------------------------------------------------------------------------------------------------
// Helpers

async function assess(at = AT, ids = packagingIds) {
  const run = await runAssessments(pool, identity, { packagingIds: ids, at: new Date(at) });
  const byKey = new Map();
  for (const result of run.results) byKey.set(`${result.packagingId}|${result.ruleId}`, result);
  return { run, byKey };
}

async function snapshot(result) {
  return (await database.admin.query('SELECT input_snapshot FROM assessments WHERE id = $1', [result.assessmentId])).rows[0].input_snapshot;
}

let current;
async function outcomes() {
  current ??= await assess();
  return current;
}

async function expectOutcome(packagingId, ruleId, expected, { input, value } = {}) {
  const { byKey } = await outcomes();
  const result = byKey.get(`${packagingId}|${ruleId}`);
  assert.ok(result, `no result for ${packagingId} under ${ruleId}`);
  assert.equal(result.outcome, expected, `${packagingId} under ${ruleId}: ${JSON.stringify(result.trace)}`);
  if (input !== undefined) assert.deepEqual((await snapshot(result))[input], value, `${packagingId} ${input}`);
  return result;
}

// ---------------------------------------------------------------------------------------------------
// The schema

test('every new table forces row-level security and the runtime role can only read and insert', async () => {
  for (const table of ['packaging_heavy_metal_results', 'packaging_pfas_results', 'packaging_environmental_claims', 'packaging_claims_reviews', 'packaging_identification']) {
    const flags = (await database.admin.query('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1', [table])).rows[0];
    assert.deepEqual(flags, { relrowsecurity: true, relforcerowsecurity: true }, table);
    assert.equal((await database.admin.query(`SELECT 1 FROM pg_policies WHERE tablename = $1 AND policyname = 'tenant_isolation'`, [table])).rowCount, 1, table);
    const grants = (await database.admin.query(
      `SELECT has_table_privilege('openppwr_app', $1, 'SELECT') AS s, has_table_privilege('openppwr_app', $1, 'INSERT') AS i,
              has_table_privilege('openppwr_app', $1, 'UPDATE') AS u, has_table_privilege('openppwr_app', $1, 'DELETE') AS d,
              has_table_privilege('public', $1, 'SELECT') AS pub, has_table_privilege('openppwr_worker', $1, 'SELECT') AS worker`, [table])).rows[0];
    assert.deepEqual(grants, { s: true, i: true, u: false, d: false, pub: false, worker: false }, table);
    const tenantColumn = await database.admin.query(
      `SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
        WHERE i.indrelid = $1::regclass AND i.indisprimary AND a.attname = 'tenant_id'`, [table]);
    assert.equal(tenantColumn.rowCount, 1, `${table}: tenant_id is part of the primary key`);
  }
});

test('food contact has no default: an unclassified packaging is NULL, not false', async () => {
  const column = (await database.admin.query(`SELECT column_default, is_nullable FROM information_schema.columns WHERE table_name = 'packaging' AND column_name = 'food_contact'`)).rows[0];
  assert.equal(column.column_default, null);
  assert.equal(column.is_nullable, 'YES');
  const rows = (await database.admin.query(`SELECT id, food_contact FROM packaging WHERE tenant_id = $1 AND id = ANY($2::text[])`, [tenantId, ['P-UNCLASSIFIED', 'M-OK', 'P-NOFOOD']])).rows;
  const byId = new Map(rows.map((row) => [row.id, row.food_contact]));
  assert.equal(byId.get('P-UNCLASSIFIED'), null);
  assert.equal(byId.get('M-OK'), null);
  assert.equal(byId.get('P-NOFOOD'), false, 'false is a statement somebody made, distinct from NULL');
});

test('the database refuses malformed results and refuses to rewrite a recorded one', async () => {
  const insert = (sql, values) => withTenantTransaction(pool, identity, (client) => client.query(sql, values));
  // A value below the detection limit has no value; a measured one must have one.
  await assert.rejects(insert(`INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,detection_limit,recorded_by) VALUES ($1,$2,'M-OK','CMP-A','lead',5,'mg/kg','below_detection_limit',2,$3)`, [tenantId, randomUUID(), recordedBy]), /packaging_heavy_metal_results_shape/);
  await assert.rejects(insert(`INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,recorded_by) VALUES ($1,$2,'M-OK','CMP-A','lead',NULL,'mg/kg','measured',$3)`, [tenantId, randomUUID(), recordedBy]), /packaging_heavy_metal_results_shape/);
  await assert.rejects(insert(`INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,recorded_by) VALUES ($1,$2,'M-OK','CMP-A','zinc',5,'mg/kg','measured',$3)`, [tenantId, randomUUID(), recordedBy]), /violates check constraint/);
  await assert.rejects(insert(`INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,recorded_by) VALUES ($1,$2,'M-OK','CMP-A','lead',5,'stone','measured',$3)`, [tenantId, randomUUID(), recordedBy]), /violates check constraint/);
  // A negative concentration is not a measurement.
  await assert.rejects(insert(`INSERT INTO packaging_pfas_results (tenant_id,id,packaging_id,sample_id,analysis_type,substance_name,value,value_unit,value_qualifier,recorded_by) VALUES ($1,$2,'P-OK','S9','single_pfas','PFOA',-1,'ppb','measured',$3)`, [tenantId, randomUUID(), recordedBy]), /violates check constraint/);
  // A single-PFAS result must name its substance.
  await assert.rejects(insert(`INSERT INTO packaging_pfas_results (tenant_id,id,packaging_id,sample_id,analysis_type,value,value_unit,value_qualifier,recorded_by) VALUES ($1,$2,'P-OK','S9','single_pfas',1,'ppb','measured',$3)`, [tenantId, randomUUID(), recordedBy]), /packaging_pfas_results_substance_named/);
  // A correction must describe the same packaging, component and metal as the result it replaces.
  const target = (await database.admin.query(`SELECT id FROM packaging_heavy_metal_results WHERE tenant_id = $1 AND packaging_id = 'M-OK' AND component_id = 'CMP-A' AND metal = 'lead'`, [tenantId])).rows[0].id;
  await assert.rejects(insert(`INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,supersedes_id,recorded_by) VALUES ($1,$2,'M-OK','CMP-A','cadmium',1,'mg/kg','measured',$3,$4)`, [tenantId, randomUUID(), target, recordedBy]), /foreign key/);
  // Append-only: the runtime principal cannot update or delete.
  await assert.rejects(insert(`UPDATE packaging_heavy_metal_results SET value = 0 WHERE id = $1`, [target]), /permission denied/);
  await assert.rejects(insert(`DELETE FROM packaging_heavy_metal_results WHERE id = $1`, [target]), /permission denied/);
  // An accompanying-document reason on a packaging medium is meaningless and refused.
  await assert.rejects(insert(`INSERT INTO packaging_identification (tenant_id,id,packaging_id,element,element_kind,medium,accompanying_document_reason,recorded_by) VALUES ($1,$2,'I-OK','X','batch_number','on_packaging','reason',$3)`, [tenantId, randomUUID(), recordedBy]), /packaging_identification_reason_needs_document/);
});

test('deleting packaging removes its substance rows, which is what the demonstration reset does', async () => {
  const id = `RESET-${randomUUID().slice(0, 8)}`;
  await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,'Reset probe','sales','PL','SUP-1')`, [tenantId, id]);
  await database.admin.query(`INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,recorded_by) VALUES ($1,$2,$3,'CMP-A','lead',1,'mg/kg','measured',$4)`, [tenantId, randomUUID(), id, recordedBy]);
  const first = await pfas(id, 'S1', 'single_pfas', 40);
  await pfas(id, 'S1', 'single_pfas', 10, { supersedes: first });
  await claim(id, {}); await review(id); await identification(id, 'on_packaging');
  await database.admin.query(`DELETE FROM packaging WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
  for (const table of ['packaging_heavy_metal_results', 'packaging_pfas_results', 'packaging_environmental_claims', 'packaging_claims_reviews', 'packaging_identification']) {
    assert.equal((await database.admin.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1 AND packaging_id = $2`, [tenantId, id])).rowCount, 0, table);
  }
});

test('deleting evidence keeps the result and clears only the reference, the order the reset deletes in', async () => {
  const evidenceId = randomUUID();
  const requirement = (await database.admin.query(`SELECT id FROM evidence_requirements WHERE tenant_id = $1 LIMIT 1`, [tenantId])).rows[0].id;
  await database.admin.query(
    `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,uploaded_by)
     VALUES ($1,$2,$3,'SUP-1','PFAS_FOOD_CONTACT_DECLARATION','r.pdf','r.pdf','application/pdf','application/pdf',10,$4,$5,'clean','accepted',$6)`,
    [tenantId, evidenceId, requirement, 'b'.repeat(64), `fixture/${evidenceId}`, recordedBy],
  );
  const probe = `EVIDENCE-${randomUUID().slice(0, 8)}`;
  await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,'Evidence probe','sales','PL','SUP-1')`, [tenantId, probe]);
  const id = await pfas(probe, 'S-EVIDENCE', 'single_pfas', 1, { evidenceId });
  await database.admin.query(`DELETE FROM evidence_files WHERE tenant_id = $1 AND id = $2`, [tenantId, evidenceId]);
  const row = (await database.admin.query(`SELECT evidence_id, value FROM packaging_pfas_results WHERE id = $1`, [id])).rows[0];
  assert.equal(row.evidence_id, null);
  assert.equal(Number(row.value), 1);
});

// ---------------------------------------------------------------------------------------------------
// Heavy metals, Article 5(4)

test('heavy metals: the highest sum over the components decides, and exactly 100 mg/kg passes', async () => {
  await expectOutcome('M-OK', HM, 'PASS', { input: 'derived.heavyMetalsSumMgPerKg', value: 35 });
  await expectOutcome('M-FAIL', HM, 'FAIL', { input: 'derived.heavyMetalsSumMgPerKg', value: 110 });
  await expectOutcome('M-EDGE', HM, 'PASS', { input: 'derived.heavyMetalsSumMgPerKg', value: 100 });
});

test('NEGATIVE 1: no data, or any missing metal on any component, is UNKNOWN with a gap and never PASS', async () => {
  for (const id of ['M-NONE', 'M-MISSING']) {
    const result = await expectOutcome(id, HM, 'UNKNOWN', { input: 'derived.heavyMetalsSumMgPerKg', value: null });
    assert.deepEqual(result.trace.filter((entry) => entry.passed === false).map((entry) => entry.field), ['derived.heavyMetalsLimitSatisfied'], id);
  }
  const gap = await database.admin.query(`SELECT status FROM gaps WHERE tenant_id = $1 AND packaging_id = 'M-NONE' AND rule_id = $2 AND deduplication_key = 'derived.heavyMetalsLimitSatisfied'`, [tenantId, HM]);
  assert.equal(gap.rowCount, 1, 'a gap names the missing input');
  assert.equal(gap.rows[0].status, 'open');
  // Whatever the other evidence says, no packaging without complete data may pass the heavy-metals rule.
  const { byKey } = await outcomes();
  for (const id of ['M-NONE', 'M-MISSING', 'M-BDL-HIGH']) assert.notEqual(byKey.get(`${id}|${HM}`).outcome, 'PASS', id);
});

test('NEGATIVE 2: a reported zero is a value and passes, no data is not a value and does not', async () => {
  await expectOutcome('M-ZERO', HM, 'PASS', { input: 'derived.heavyMetalsSumMgPerKg', value: 0 });
  await expectOutcome('M-NONE', HM, 'UNKNOWN', { input: 'derived.heavyMetalsSumMgPerKg', value: null });
  // The same distinction in the calculation itself, without a database in between.
  assert.equal(computeHeavyMetals({ componentIds: ['A'], results: [] }).sumMgPerKg, null);
  assert.notEqual(computeHeavyMetals({ componentIds: ['A'], results: [] }).sumMgPerKg, 0);
  const zeros = METALS.map((metalName) => ({ id: metalName, componentId: 'A', metal: metalName, value: 0, valueUnit: 'mg/kg', valueQualifier: 'measured' }));
  assert.equal(computeHeavyMetals({ componentIds: ['A'], results: zeros }).sumMgPerKg, 0);
  // No packaging components known: indeterminate, not zero.
  assert.equal(computeHeavyMetals({ componentIds: [], results: zeros }).sumMgPerKg, null);
});

test('heavy metals: results below the detection limit use it as an upper bound, and prove nothing when it is too high', async () => {
  await expectOutcome('M-BDL-LOW', HM, 'PASS', { input: 'derived.heavyMetalsSumMgPerKg', value: 8 });
  // "less than 60" for four metals on a component could total 240 and could total 0. That is not a pass.
  await expectOutcome('M-BDL-HIGH', HM, 'UNKNOWN', { input: 'derived.heavyMetalsSumMgPerKg', value: null });
});

test('NEGATIVE 4: units are converted before they are summed', async () => {
  // 0.05 g/kg + 20000 ppb + 0.001 percent + 5 ppm = 50 + 20 + 10 + 5 = 85 mg/kg, plus 0.001 mg/kg on the second component.
  await expectOutcome('M-UNITS', HM, 'PASS', { input: 'derived.heavyMetalsSumMgPerKg', value: 85 });
  assert.equal(convertConcentration(0.05, 'g/kg', 'mg/kg'), 50);
  assert.equal(convertConcentration(20000, 'ppb', 'mg/kg'), 20);
  assert.equal(convertConcentration(0.001, 'percent_mass', 'mg/kg'), 10);
  assert.equal(convertConcentration(1, 'ppm', 'mg/kg'), 1);
  assert.equal(convertConcentration(25, 'ppb', 'ug/kg'), 25);
  assert.equal(convertConcentration(0.01, 'ppm', 'ppb'), 10);
  assert.equal(convertConcentration(30000, 'ug/kg', 'ppm'), 30);
  assert.throws(() => convertConcentration(1, 'stone', 'mg/kg'), { code: 'CONCENTRATION_UNIT_UNSUPPORTED' });
  assert.throws(() => convertConcentration(-1, 'ppm', 'mg/kg'), { code: 'CONCENTRATION_INVALID' });
  assert.throws(() => convertConcentration(null, 'ppm', 'mg/kg'), { code: 'CONCENTRATION_INVALID' });
  // The control: the same numbers read as if every unit were mg/kg give a different sum, and a failing one.
  const naive = 0.05 + 20000 + 0.001 + 5;
  assert.ok(naive > 100, 'unconverted, the sum would have failed');
});

test('a corrected result replaces the one it supersedes, and only that one', async () => {
  await expectOutcome('M-SUPERSEDED', HM, 'PASS', { input: 'derived.heavyMetalsSumMgPerKg', value: 8 });
});

// ---------------------------------------------------------------------------------------------------
// Crystal glass derogation

test('NEGATIVE 3: crystal glass inside the derogation is UNKNOWN, never FAIL, and the enforceable input is never false', async () => {
  // The same 5000 mg/kg of lead.
  await expectOutcome('CRY-IN', HM, 'UNKNOWN', { input: 'derived.heavyMetalsLimitEnforceable', value: null });
  await expectOutcome('CRY-UNKNOWN', HM, 'UNKNOWN', { input: 'derived.heavyMetalsLimitEnforceable', value: null });
  // Recorded as not crystal glass, or crystal glass whose conditions are not met: the limit applies and fails.
  await expectOutcome('CRY-NONE', HM, 'FAIL', { input: 'derived.heavyMetalsLimitEnforceable', value: true });
  await expectOutcome('CRY-NOCOND', HM, 'FAIL', { input: 'derived.heavyMetalsLimitEnforceable', value: true });
  // The derogation ends on 2029-12-31.
  const during = await assess('2029-12-31T12:00:00.000Z', ['CRY-LATE']);
  assert.equal(during.byKey.get(`CRY-LATE|${HM}`).outcome, 'UNKNOWN');
  const after = await assess('2030-01-01T12:00:00.000Z', ['CRY-LATE']);
  assert.equal(after.byKey.get(`CRY-LATE|${HM}`).outcome, 'FAIL');
  assert.equal((await snapshot(after.byKey.get(`CRY-LATE|${HM}`)))['derived.heavyMetalsLimitEnforceable'], true);
  // Before the decision entered into force, version 1.0.0 has no derogation and the same packaging fails.
  const before = await assess('2026-09-01T12:00:00.000Z', ['CRY-IN']);
  const old = before.byKey.get(`CRY-IN|${HM}`);
  assert.equal(old.ruleVersion, '1.0.0');
  assert.equal(old.outcome, 'FAIL', 'the control can fail: version 1.0.0 reads the same data and fails it');
  current = undefined;
  // The input is true or null in every snapshot ever written, never false.
  const values = await database.admin.query(`SELECT DISTINCT input_snapshot -> 'derived.heavyMetalsLimitEnforceable' AS v FROM assessments WHERE tenant_id = $1 AND input_snapshot ? 'derived.heavyMetalsLimitEnforceable'`, [tenantId]);
  for (const row of values.rows) assert.ok(row.v === true || row.v === null, `heavyMetalsLimitEnforceable was ${JSON.stringify(row.v)}`);
});

test('crystal glass derogation: the calculation never returns false, whatever the facts', () => {
  const crystalGlassValues = [undefined, null, 'none', 'partial', 'entire', 'garbage'];
  const conditions = [undefined, null, true, false];
  const manufactured = [null, '2028-12-31', '2029-01-01', new Date(2029, 5, 1)];
  const dates = ['2026-10-29T00:00:00Z', '2028-12-31T00:00:00Z', '2029-12-31T23:59:59Z', '2030-01-01T00:00:00Z'];
  let seen = 0;
  for (const crystalGlass of crystalGlassValues) for (const conditionsMet of conditions) for (const manufacturedOn of manufactured) for (const at of dates) {
    const value = computeHeavyMetalsLimitEnforceable({ crystalGlass, conditionsMet, manufacturedOn, at: new Date(at) });
    assert.ok(value === true || value === null, `${crystalGlass}/${conditionsMet}/${manufacturedOn}/${at} gave ${value}`);
    seen += 1;
  }
  assert.equal(seen, 6 * 4 * 4 * 4);
  // Manufactured after the last day lead may be introduced: not covered, so the limit applies.
  assert.equal(computeHeavyMetalsLimitEnforceable({ crystalGlass: 'entire', conditionsMet: true, manufacturedOn: '2029-01-01', at: new Date('2027-01-01') }), true);
  assert.equal(computeHeavyMetalsLimitEnforceable({ crystalGlass: 'entire', conditionsMet: true, manufacturedOn: '2028-12-31', at: new Date('2027-01-01') }), null);
  // Conditions not established: the derogation cannot be relied on, and it is not "the limit applies" either.
  assert.equal(computeHeavyMetalsLimitEnforceable({ crystalGlass: 'entire', conditionsMet: null, at: new Date('2027-01-01') }), null);
});

// ---------------------------------------------------------------------------------------------------
// PFAS, Article 5(5)

test('PFAS: results below every limit pass, at the limit they fail, and the three limits are independent', async () => {
  for (const [rule, key, value] of [[PFAS_SINGLE, 'derived.pfasSingleMaxPpb', 10], [PFAS_SUM, 'derived.pfasTargetedSumPpb', 100], [PFAS_TOTAL, 'derived.pfasTotalPpm', 20]]) {
    await expectOutcome('P-OK', rule, 'PASS', { input: key, value });
  }
  for (const [rule, key, value] of [[PFAS_SINGLE, 'derived.pfasSingleMaxPpb', 25], [PFAS_SUM, 'derived.pfasTargetedSumPpb', 250], [PFAS_TOTAL, 'derived.pfasTotalPpm', 50]]) {
    await expectOutcome('P-FAIL', rule, 'FAIL', { input: key, value });
  }
  const stored = await database.admin.query(`SELECT expanded_uncertainty FROM packaging_pfas_results WHERE tenant_id = $1 AND packaging_id = 'P-OK' AND analysis_type = 'targeted_sum'`, [tenantId]);
  assert.equal(Number(stored.rows[0].expanded_uncertainty), 20, 'uncertainty is stored');
  assert.equal((await snapshot((await outcomes()).byKey.get(`P-OK|${PFAS_SUM}`)))['derived.pfasTargetedSumPpb'], 100, 'and not applied');
});

test('NEGATIVE 1 (PFAS): not established is UNKNOWN, positively not food contact is NOT_APPLICABLE', async () => {
  // Three states, not two. Until the engine gained applicability conditions on inputs, packaging recorded as
  // not food contact answered UNKNOWN exactly like packaging nobody had classified, and an operator could not
  // tell "we do not know whether this limit applies" from "this limit does not apply here". The rules now
  // scope themselves, so the two cases separate - and the one that stays UNKNOWN is the one where the duty
  // itself is undetermined, which is the conservative direction.
  for (const rule of [PFAS_SINGLE, PFAS_SUM, PFAS_TOTAL]) {
    // The results are alarming, and still the figure is withheld: PASS would be wrong, FAIL would assert food contact nobody stated.
    await expectOutcome('P-UNCLASSIFIED', rule, 'UNKNOWN');
    await expectOutcome('P-NOFOOD', rule, 'NOT_APPLICABLE');
    await expectOutcome('P-NODATA', rule, 'UNKNOWN');
  }
  await expectOutcome('P-UNCLASSIFIED', PFAS_SINGLE, 'UNKNOWN', { input: 'substances.foodContact', value: null });
  await expectOutcome('P-NODATA', PFAS_SINGLE, 'UNKNOWN', { input: 'derived.pfasSingleMaxPpb', value: null });
  const { byKey } = await outcomes();
  for (const id of ['P-UNCLASSIFIED', 'P-NOFOOD', 'P-NODATA']) for (const rule of [PFAS_SINGLE, PFAS_SUM, PFAS_TOTAL]) assert.notEqual(byKey.get(`${id}|${rule}`).outcome, 'PASS');
  // NOT_APPLICABLE must not raise a gap: a duty that does not apply is not remediation work. Scoped to the
  // three PFAS rules on purpose - the fixture applies the whole K1 package, so this packaging is also assessed
  // for heavy metals, claims and identification, and those rules raise gaps for their own absent data, which is
  // correct. An unscoped count would have asserted that nothing about this packaging is ever missing.
  const notApplicableGaps = await database.admin.query(
    `SELECT count(*)::int AS n FROM gaps WHERE tenant_id = $1 AND packaging_id = 'P-NOFOOD' AND rule_id = ANY($2::text[])`,
    [tenantId, [PFAS_SINGLE, PFAS_SUM, PFAS_TOTAL]],
  );
  assert.equal(notApplicableGaps.rows[0].n, 0, 'a PFAS rule outside its scope raises no gap');
  assert.equal(computePfas({ foodContact: null, results: [{ id: 'x', analysisType: 'single_pfas', sampleId: 'S', substanceName: 'A', value: 1, valueUnit: 'ppb', valueQualifier: 'measured' }] }).singleMaxPpb, null);
});

test('PFAS: units are converted, and total fluorine is an upper bound that is never read as PFAS', async () => {
  await expectOutcome('P-UNITS', PFAS_SINGLE, 'PASS', { input: 'derived.pfasSingleMaxPpb', value: 10 });
  await expectOutcome('P-UNITS', PFAS_SUM, 'PASS', { input: 'derived.pfasTargetedSumPpb', value: 100 });
  await expectOutcome('P-UNITS', PFAS_TOTAL, 'PASS', { input: 'derived.pfasTotalPpm', value: 30 });
  // Total fluorine of 80 mg/kg exceeds the documentary trigger, not the PFAS limit: UNKNOWN, not FAIL, not a number.
  await expectOutcome('P-TF-HIGH', PFAS_TOTAL, 'UNKNOWN', { input: 'derived.pfasTotalPpm', value: null });
  await expectOutcome('P-TF-HIGH', PFAS_SINGLE, 'PASS', { input: 'derived.pfasSingleMaxPpb', value: 5 });
  // An organic-fluorine result replaces total fluorine for the same sample.
  const figures = computePfas({ foodContact: true, results: [
    { id: '1', analysisType: 'total_fluorine', sampleId: 'S', value: 80, valueUnit: 'ppm', valueQualifier: 'measured' },
    { id: '2', analysisType: 'organic_fluorine', sampleId: 'S', value: 12, valueUnit: 'ppm', valueQualifier: 'measured' },
  ] });
  assert.equal(figures.totalPpm, 12);
});

test('PFAS: below the quantification limit passes only when the limit is itself below the legal limit', async () => {
  await expectOutcome('P-BDL-LOW', PFAS_SINGLE, 'PASS', { input: 'derived.pfasSingleMaxPpb', value: 10 });
  await expectOutcome('P-BDL-HIGH', PFAS_SINGLE, 'UNKNOWN', { input: 'derived.pfasSingleMaxPpb', value: null });
});

test('PFAS: disagreeing results for one substance in one sample are referred to a person, an expired result is ignored, a correction supersedes', async () => {
  await expectOutcome('P-CONFLICT', PFAS_SINGLE, 'UNKNOWN', { input: 'derived.pfasSingleMaxPpb', value: null });
  await expectOutcome('P-EXPIRED', PFAS_SINGLE, 'UNKNOWN', { input: 'derived.pfasSingleMaxPpb', value: null });
  await expectOutcome('P-SUPERSEDED', PFAS_SINGLE, 'PASS', { input: 'derived.pfasSingleMaxPpb', value: 10 });
});

// ---------------------------------------------------------------------------------------------------
// Environmental claims, Article 14

test('claims: a reviewed register is counted, an unreviewed or stale one is UNKNOWN', async () => {
  await expectOutcome('C-OK', CLAIM_MIN, 'PASS', { input: 'derived.environmentalClaimsNotBeyondMinimumCount', value: 0 });
  await expectOutcome('C-OK', CLAIM_SCOPE, 'PASS', { input: 'derived.environmentalClaimsMissingScopeCount', value: 0 });
  // A reviewed register with no claims is a real zero, and Article 14 has nothing to substantiate (2.1.0: NOT_APPLICABLE).
  await expectOutcome('C-EMPTY', CLAIM_MIN, 'NOT_APPLICABLE', { input: 'claims.environmental.reviewed', value: true });
  await expectOutcome('C-BAD', CLAIM_MIN, 'FAIL', { input: 'derived.environmentalClaimsNotBeyondMinimumCount', value: 1 });
  await expectOutcome('C-BAD', CLAIM_SCOPE, 'FAIL', { input: 'derived.environmentalClaimsMissingScopeCount', value: 1 });
  // NEGATIVE: the register of this packaging was never reviewed. Zero claims on record is not "no claims".
  await expectOutcome('C-NOREVIEW', CLAIM_MIN, 'UNKNOWN', { input: 'derived.environmentalClaimsNotBeyondMinimumCount', value: null });
  await expectOutcome('I-NONE', CLAIM_MIN, 'UNKNOWN', { input: 'claims.environmental.reviewed', value: null });
  await expectOutcome('I-NONE', CLAIM_SCOPE, 'UNKNOWN', { input: 'derived.environmentalClaimsMissingScopeCount', value: null });
  // A claim recorded after the review makes the review stale.
  await expectOutcome('C-STALE', CLAIM_MIN, 'UNKNOWN', { input: 'claims.environmental.reviewed', value: null });
  assert.equal(computeEnvironmentalClaims({ claims: [], reviews: [] }).notBeyondMinimumCount, null);
  assert.equal(computeEnvironmentalClaims({ claims: [], reviews: [{ reviewedAt: new Date() }] }).notBeyondMinimumCount, 0);
});

// ---------------------------------------------------------------------------------------------------
// Identification (Article 15(5)) and manufacturer (Article 15(6))

test('identification: on the packaging, or in a document with a reason, satisfies Article 15(5); a QR code does not', async () => {
  await expectOutcome('I-OK', IDENT, 'PASS', { input: 'derived.identificationElementDeclared', value: true });
  await expectOutcome('I-DOC', IDENT, 'PASS', { input: 'derived.identificationElementDeclared', value: true });
  await expectOutcome('I-QR', IDENT, 'FAIL', { input: 'derived.identificationElementDeclared', value: false });
  await expectOutcome('I-DOC-NOREASON', IDENT, 'FAIL', { input: 'derived.identificationElementDeclared', value: false });
  await expectOutcome('I-NONE', IDENT, 'UNKNOWN', { input: 'derived.identificationElementDeclared', value: null });
  assert.equal(computeIdentification({ elements: [{ element: 'X', medium: 'data_carrier' }] }).declared, false);
  assert.equal(computeIdentification({ elements: [] }).declared, null);
});

test('manufacturer details: complete, incomplete (no statement of where they appear) and not linked', async () => {
  await expectOutcome('MF-OK', MANUF, 'PASS', { input: 'derived.manufacturerDetailsComplete', value: true });
  await expectOutcome('MF-NOLOC', MANUF, 'UNKNOWN', { input: 'derived.manufacturerDetailsComplete', value: null });
  await expectOutcome('MF-NONE', MANUF, 'UNKNOWN', { input: 'derived.manufacturerDetailsComplete', value: null });
  assert.equal(computeManufacturerDetails({ links: [] }).complete, null);
});

// ---------------------------------------------------------------------------------------------------
// Isolation

test('NEGATIVE 5: another tenant\'s rows are invisible, even for the same packaging id', async () => {
  const other = { tenantId: randomUUID(), actorId: randomUUID() };
  await database.admin.query('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [other.tenantId, `other-${randomUUID().slice(0, 8)}`, 'Other tenant (fictional)', 'Synthetic.']);
  await database.admin.query(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'SUP-1','Other supplier')`, [other.tenantId]);
  await database.admin.query(`INSERT INTO materials (tenant_id,id,name,family) VALUES ($1,'MAT-1','Other material','glass')`, [other.tenantId]).catch(() => {});
  await database.admin.query(`INSERT INTO components (tenant_id,id,name,material_id,supplier_id,mass_g) VALUES ($1,'CMP-A','Other body','MAT-1','SUP-1',10)`, [other.tenantId]);
  // The same packaging identifier as a passing packaging of the first tenant, with a failing result.
  await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,food_contact) VALUES ($1,'M-OK','Other M-OK','sales','PL','SUP-1',true)`, [other.tenantId]);
  await database.admin.query(
    `INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,recorded_by) VALUES ($1,$2,'M-OK','CMP-A','lead',99999,'mg/kg','measured',$3)`,
    [other.tenantId, randomUUID(), recordedBy],
  );
  await database.admin.query(
    `INSERT INTO packaging_pfas_results (tenant_id,id,packaging_id,sample_id,analysis_type,substance_name,value,value_unit,value_qualifier,recorded_by) VALUES ($1,$2,'M-OK','S1','single_pfas','PFOA',99999,'ppb','measured',$3)`,
    [other.tenantId, randomUUID(), recordedBy],
  );
  // Through the runtime principal, scoped to the first tenant, nothing of the other is readable.
  const visible = await withTenantTransaction(pool, identity, async (client) => {
    const counts = {};
    for (const table of ['packaging_heavy_metal_results', 'packaging_pfas_results']) {
      counts[table] = (await client.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE tenant_id <> $1)::int AS foreign_rows FROM ${table}`, [tenantId])).rows[0];
    }
    return counts;
  });
  for (const [table, row] of Object.entries(visible)) { assert.ok(row.n > 0, table); assert.equal(row.foreign_rows, 0, table); }
  // The first tenant's M-OK is unaffected: its own lead still sums to 35 and the packaging still passes.
  current = undefined;
  await expectOutcome('M-OK', HM, 'PASS', { input: 'derived.heavyMetalsSumMgPerKg', value: 35 });
  // Writing into the other tenant from this one is refused by the policy.
  await assert.rejects(
    withTenantTransaction(pool, identity, (client) => client.query(
      `INSERT INTO packaging_heavy_metal_results (tenant_id,id,packaging_id,component_id,metal,value,value_unit,value_qualifier,recorded_by) VALUES ($1,$2,'M-OK','CMP-A','lead',1,'mg/kg','measured',$3)`,
      [other.tenantId, randomUUID(), recordedBy])),
    /row-level security|violates/,
  );
});

test('B1: derogations kept by Article 70(3) - exceedance is FAIL without a recorded reliance or with a condition recorded unmet, PASS with every condition met, UNKNOWN with one unrecorded', async () => {
  await expectOutcome('M-DG-NONE', HM, 'FAIL', { input: 'derived.heavyMetalsLimitSatisfied', value: false });
  await expectOutcome('M-DG-GLASS-UNMET', HM, 'FAIL', { input: 'derived.heavyMetalsLimitSatisfied', value: false });
  await expectOutcome('M-DG-GLASS-OK', HM, 'PASS', { input: 'derived.heavyMetalsLimitSatisfied', value: true });
  await expectOutcome('M-DG-CRATE-OK', HM, 'PASS', { input: 'derived.heavyMetalsLimitSatisfied', value: true });
  await expectOutcome('M-DG-GLASS-PARTIAL', HM, 'UNKNOWN', { input: 'derived.heavyMetalsLimitSatisfied', value: null });
  // The sum of the partially recorded packaging is within the limit: the missing condition does not matter.
  await expectOutcome('M-DG-GLASS-LOW', HM, 'PASS', { input: 'derived.heavyMetalsLimitSatisfied', value: true });
  assert.equal((await snapshot((await outcomes()).byKey.get('M-DG-GLASS-OK|' + HM)))['derived.heavyMetalsSumMgPerKg'], 110, 'the sum is still reported');
});
