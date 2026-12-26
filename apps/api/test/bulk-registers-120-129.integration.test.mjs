// The CSV import and exchange export of the registers of migrations 120-132 against a real database. Each property has a case
// that passes and a case that is refused.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after, before } from 'node:test';
import { tokenHash } from '@openppwr/database';
import { registerImportsV2Routes } from '../src/imports-v2-routes.mjs';
import { startHarness, splitCsv } from './bulk-harness.mjs';

let h;
before(async () => { h = await startHarness('api-bulk-registers-120', { extraRouteModules: [registerImportsV2Routes] }); });
after(async () => { await h?.stop(); });

const post = async (register, text, { mode = 'apply', key = randomUUID(), token, as } = {}) => {
  const response = await h.raw(`/v2/imports?kind=${encodeURIComponent(`register:${register}`)}&mode=${mode}`, { method: 'POST', token, as, body: text, headers: { 'content-type': 'text/csv', 'idempotency-key': key } });
  const parsed = await response.json();
  const location = response.headers.get('location');
  if (response.status === 422 && location) return { status: 422, body: await (await h.raw(location, { token, as })).json() };
  return { status: response.status, body: parsed };
};
const exportOf = async (register, { token } = {}) => {
  const response = await h.raw(`/v2/exports/${encodeURIComponent(`register:${register}`)}`, { token });
  return { status: response.status, text: await response.text() };
};
const csv = (...lines) => lines.join('\r\n');
const sortedRows = (text) => text.split('\r\n').filter((line) => line !== '').sort();

// Order matters: a pool is recorded before its members.
const FILES = {
  'component-separability': () => csv('packaging_id,component_id,separable_under_stress,separable_in_sorting,stated_on', 'PKG-A,CMP-PAPER,true,true,2025-02-01'),
  'label-statements': () => csv('packaging_id,label_kind,present,placement,language_codes,stated_on', 'PKG-A,material_composition,true,packaging,"pl,de",2025-02-01'),
  'data-carriers': () => csv('packaging_id,carrier_reference,carrier_type,present,trip_tracking,stated_on', 'PKG-A,QR-1,qr_code,true,no,2025-02-01'),
  'sales-area-exemptions': () => csv('operator_id,country_code,calendar_year,sales_area_reference,on_island,island_population,municipality_population_density,stated_on', `${h.operators.distributor},FR,2025,A-1,true,1500,53.50,2025-02-01`),
  'language-records': () => csv('packaging_id,record_kind,language_code,country_code,applies,stated_on', 'PKG-A,required_by_member_state,de,DE,true,2025-02-01', 'PKG-A,understood_by_manufacturer,en,,yes,2025-02-01'),
  'innovative-decisions': () => csv('packaging_id,country_code,decision,decided_on,stated_on', 'PKG-A,FR,no_decision_received,,2025-02-01'),
  'packaging-marks': () => csv('packaging_id,mark_reference,mark_kind,description,concerns,present,likely_to_mislead,stated_on', 'PKG-A,M-1,label,"=HYPERLINK(""x""), a description",other,true,false,2025-02-01'),
  'recycling-design-statements': () => csv('packaging_id,parameter,item_reference,present,component_id,coverage_percent,separable_by_end_user,stated_on', 'PKG-A,labels,L-1,true,CMP-PAPER,42.50,false,2025-02-01'),
  'recycling-process-statements': () => csv('packaging_id,component_id,post_consumer,installation_country,industrial_emissions_directive_applies,stated_on', 'PKG-A,CMP-PLASTIC,true,DE,false,2025-02-01'),
  'draft-report-categories': () => csv('packaging_id,component_id,category_code,stated_on', 'PKG-A,CMP-PAPER,4.1,2025-02-01'),
  'beverage-sales-parts': () => csv('operator_id,country_code,calendar_year,part,measure,reusable_in_system_quantity,other_quantity', `${h.operators.distributor},FR,2025,own_brand,sales_units,10.125,0`),
  'distributor-pools': () => csv('operator_id,pool_code,country_code,calendar_year,beverage_category,market_share_percent,same_brand_name,stated_on', `${h.operators.distributor},P-1,FR,2025,water,12.5,no,2025-02-01`),
  'distributor-pool-members': () => csv('operator_id,pool_code,country_code,calendar_year,member_operator_id,included,stated_on', `${h.operators.distributor},P-1,FR,2025,${h.operators.importer},true,2025-02-01`),
  'reuse-report-submissions': () => csv('operator_id,country_code,reporting_year,submission_state,submitted_on', `${h.operators.distributor},FR,2025,submitted,2026-03-01`),
  'producer-draft-particulars': () => csv('operator_id,country_code,person_type,first_name,contact_person_phone,stated_on', `${h.operators.producer},DE,natural_person,Alex,+49 30 1234,2025-02-01`),
};

async function emptyTenant() {
  const tenantId = randomUUID(); const actorId = randomUUID(); const token = `t-${randomUUID()}${randomUUID()}`.replaceAll('-', '');
  await h.admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [tenantId, `empty-${randomUUID().slice(0, 8)}`, 'Empty tenant (fictional)', 'Synthetic.']);
  await h.admin(`INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'empty admin','tenant_admin',NULL,$3)`, [tenantId, actorId, tokenHash(token)]);
  const response = await h.raw('/v2/exports/master-data', {});
  const catalogue = await response.text();
  const imported = await h.raw('/v2/imports?kind=master-data&mode=apply', { method: 'POST', token, body: catalogue, headers: { 'content-type': 'application/json', 'idempotency-key': 'catalogue' } });
  assert.equal(imported.status, 200, await imported.text());
  await h.admin(
    `INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     SELECT $1, id, legal_name, address_line, postal_code, city, country_code, $2 FROM economic_operators WHERE tenant_id = $3`, [tenantId, actorId, h.tenantId]);
  await h.admin(`INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) SELECT $1, operator_id, role, $2 FROM economic_operator_roles WHERE tenant_id = $3`, [tenantId, actorId, h.tenantId]);
  return { tenantId, token };
}

const count = async (table, tenantId = h.tenantId) => (await h.admin(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [tenantId])).rows[0].n;

test('a dry run writes nothing; the same file applied writes the rows and one audit event of the import', async () => {
  const dry = await post('packaging-marks', FILES['packaging-marks'](), { mode: 'validate' });
  assert.equal(dry.body.status, 'validated', JSON.stringify(dry.body));
  assert.equal(await count('packaging_marks'), 0);
  for (const [register, build] of Object.entries(FILES)) {
    const applied = await post(register, build());
    assert.equal(applied.body.status, 'accepted', `${register}: ${JSON.stringify(applied.body)}`);
  }
  assert.equal(await count('packaging_marks'), 1);
  const audit = await h.admin("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'import.accepted'", [h.tenantId]);
  assert.ok(audit.rows[0].n >= Object.keys(FILES).length);
});

test('round trip: every file written by the export is taken by an empty tenant and written out the same', async () => {
  const target = await emptyTenant();
  for (const register of Object.keys(FILES)) {
    const exported = await exportOf(register);
    assert.equal(exported.status, 200, `${register}: ${exported.text}`);
    assert.equal(sortedRows(exported.text).length, FILES[register]().split('\r\n').length, register);
    const imported = await post(register, exported.text, { token: target.token });
    assert.equal(imported.body.status, 'accepted', `${register}: ${JSON.stringify(imported.body)}`);
    assert.deepEqual(sortedRows((await exportOf(register, { token: target.token })).text), sortedRows(exported.text), register);
  }
  // A formula is guarded in the file and stored without the guard.
  const marks = splitCsv((await exportOf('packaging-marks')).text);
  assert.equal(marks[1][marks[0].indexOf('description')], '\'=HYPERLINK("x"), a description');
  const stored = await h.admin('SELECT description FROM packaging_marks WHERE tenant_id = $1', [target.tenantId]);
  assert.equal(stored.rows[0].description, '=HYPERLINK("x"), a description');
});

test('one bad row refuses the whole file and names the row and the column', async () => {
  const before_ = await count('beverage_sales_part_annual');
  const result = await post('beverage-sales-parts', csv('operator_id,country_code,calendar_year,part,measure,reusable_in_system_quantity,other_quantity',
    `${h.operators.distributor},DE,2025,own_brand,sales_units,1,1`,
    'not-an-identifier,DE,2025,own_brand,sales_units,1,1',
    `${h.other.operatorA},DE,2025,own_brand,sales_units,1,1`,
    `${h.operators.distributor},DE,2025,own_brand,sales_units,-1,1`));
  assert.equal(result.status, 422, JSON.stringify(result.body));
  assert.deepEqual(result.body.errors.map((item) => [item.row, item.column, item.code]), [
    [3, 'operator_id', 'BEVERAGE_SALES_PART_FIELD_INVALID'],
    [4, 'operator_id', 'BULK_REFERENCE_NOT_FOUND'],
    [5, 'reusable_in_system_quantity', 'BEVERAGE_SALES_PART_FIELD_INVALID'],
  ]);
  assert.equal(await count('beverage_sales_part_annual'), before_);
});

test('references with a text identifier and packaging of another tenant are row errors, not server errors', async () => {
  const header = 'packaging_id,record_kind,language_code,supplier_id,applies,stated_on';
  const unknown = await post('language-records', csv(header, 'PKG-A,supplier_information,fr,11111111-1111-4111-8111-111111111111,true,2025-02-01'));
  assert.deepEqual(unknown.body.errors?.map((item) => item.code), ['BULK_REFERENCE_NOT_FOUND'], JSON.stringify(unknown.body));
  const foreign = await post('language-records', csv(header, 'OTHER-PKG,understood_by_manufacturer,fr,,true,2025-02-01'));
  assert.deepEqual(foreign.body.errors?.map((item) => item.code), ['BULK_PACKAGING_NOT_FOUND'], JSON.stringify(foreign.body));
  const link = await post('substance-report-links', csv('packaging_id,result_kind,result_id,report_reference,stated_on', `PKG-A,pfas,${randomUUID()},R-1,2025-02-01`));
  assert.deepEqual(link.body.errors?.map((item) => item.code), ['SUBSTANCE_REPORT_LINK_REFERENCE_NOT_FOUND'], JSON.stringify(link.body));
  assert.equal((await exportOf('substance-report-links')).status, 200);
});

test('a stated infringement is admitted only as for one entry, and its export reads the subject', async () => {
  const refused = await post('recorded-infringements', csv('operator_id,plant_code,year,rule_id,note,actions', `${h.operators.producer},PLANT-1,2025,no-such-rule,note,actions`));
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.match(refused.body.errors[0].code, /^RECORDED_INFRINGEMENT_/u);
  const exported = await exportOf('recorded-infringements');
  assert.equal(exported.status, 200, exported.text);
  assert.equal(exported.text.trim(), 'operator_id,plant_code,year,rule_id,note,actions');
});

test('permission: a role that may not record one row may not import a file of them', async () => {
  const operatorFile = FILES['reuse-report-submissions']().replace(',FR,', ',NL,');
  const refused = await post('reuse-report-submissions', operatorFile, { as: 'packaging_editor' });
  // The product answers a missing permission as it answers an unknown resource.
  assert.equal(refused.status, 404, JSON.stringify(refused.body));
  assert.equal((await h.admin("SELECT count(*)::int AS n FROM reuse_report_submissions WHERE country_code = 'NL'")).rows[0].n, 0);
  const allowed = await post('reuse-report-submissions', operatorFile, { as: 'compliance_manager' });
  assert.equal(allowed.body.status, 'accepted', JSON.stringify(allowed.body));
});
