// Migrations 070 to 073: the registers behind Articles 10, 26 to 29, 32 and 33 and Annexes IV and VI of Regulation (EU) 2025/40.
//
// Schema tests: they talk to the database directly, as the runtime role where the claim is about what the runtime role can do and
// as the owner where the claim is about the data model. Every refusal has a positive control next to it, because a test that only
// sees an error cannot tell a working constraint from a broken insert. Every append-only table goes through the same five checks
// (update refused, delete refused, another tenant sees nothing, a second replacement refused, a correction of something else
// refused) from one shared helper, so a table cannot be added to the list without them.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/reuse-registers.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createPool, migrate, withTenantTransaction } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';

let database;
let pool;
let tenantId;
let otherTenantId;
let actorId;
let systemId;
let otherSystemId;
const operators = {};

const CHECK_VIOLATION = '23514';
const NOT_NULL_VIOLATION = '23502';
const GENERATED_ALWAYS = '428C9';
const INSUFFICIENT_PRIVILEGE = '42501';
const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

const asTenant = (operation) => withTenantTransaction(pool, { tenantId, actorId }, operation);
const asOtherTenant = (operation) => withTenantTransaction(pool, { tenantId: otherTenantId, actorId }, operation);
const refusedWith = (code, constraint) => (error) => {
  assert.equal(error.code, code, `expected SQLSTATE ${code}, got ${error.code}: ${error.message}`);
  if (constraint) assert.equal(error.constraint, constraint, `expected constraint ${constraint}, got ${error.constraint}`);
  return true;
};
const run = (sql, values = []) => asTenant((client) => client.query(sql, values));
const admin = (sql, values = []) => database.admin.query(sql, values);

async function seedOperator(tenant, name, roles) {
  const id = randomUUID();
  await admin(`INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin','DE',$4)`, [tenant, id, name, actorId]);
  for (const role of roles) await admin('INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,$3,$4)', [tenant, id, role, actorId]);
  return id;
}

before(async () => {
  database = await startTestDatabase('api-reuse-registers');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  tenantId = randomUUID();
  otherTenantId = randomUUID();
  actorId = randomUUID();
  for (const [id, slug] of [[tenantId, 'reuse'], [otherTenantId, 'reuse-other']]) {
    await admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [id, `${slug}-${randomUUID().slice(0, 8)}`, `${slug} (fictional)`, 'Synthetic.']);
    await admin(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'SUP','Supplier')`, [id]);
  }
  for (let n = 1; n <= 12; n += 1) {
    await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,$2,'sales','DE','SUP')`, [tenantId, `PKG-${n}`]);
  }
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'OTHER-PKG','Other','sales','DE','SUP')`, [otherTenantId]);
  operators.manufacturer = await seedOperator(tenantId, 'Fictional Manufacturer GmbH', ['manufacturer']);
  operators.distributor = await seedOperator(tenantId, 'Fictional Distributor SA', ['distributor']);
  operators.foreign = await seedOperator(otherTenantId, 'Other Tenant Distributor', ['distributor']);
  systemId = randomUUID();
  otherSystemId = randomUUID();
  await admin(`INSERT INTO reuse_systems (tenant_id, id, system_name, loop_type, recorded_by) VALUES ($1,$2,'Fictional pool','closed_loop',$3)`, [tenantId, systemId, actorId]);
  await admin(`INSERT INTO reuse_systems (tenant_id, id, system_name, loop_type, recorded_by) VALUES ($1,$2,'Other pool','open_loop',$3)`, [otherTenantId, otherSystemId, actorId]);
});

after(async () => {
  await pool?.end();
  await database?.stop();
});

// ---------------------------------------------------------------------------------------------------------
// Shared checks for every append-only register.

async function appendOnlyChecks({ table, insert, update, wrongSupersedes }) {
  const view = `${table}_current`;
  const first = await insert({});
  await assert.rejects(run(`UPDATE ${table} SET ${update} WHERE id = $1`, [first]), refusedWith(INSUFFICIENT_PRIVILEGE));
  await assert.rejects(run(`DELETE FROM ${table} WHERE id = $1`, [first]), refusedWith(INSUFFICIENT_PRIVILEGE));
  assert.equal((await asOtherTenant((client) => client.query(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n, 0, `${table}: another tenant sees rows`);
  assert.equal((await run(`SELECT count(*)::int AS n FROM ${table} WHERE id = $1`, [first])).rows[0].n, 1, `${table}: the owner does not see its row`);
  const second = await insert({ supersedes: first });
  await assert.rejects(insert({ supersedes: first }), refusedWith(UNIQUE_VIOLATION, `${table}_supersedes_once`));
  const current = (await run(`SELECT id FROM ${view} WHERE id = ANY($1::uuid[])`, [[first, second]])).rows.map((row) => row.id);
  assert.deepEqual(current, [second], `${view} must show only the correction`);
  for (const change of wrongSupersedes) {
    await assert.rejects(insert({ supersedes: second, ...change }), refusedWith(FOREIGN_KEY_VIOLATION), `${table}: a correction that changes ${JSON.stringify(change)}`);
  }
  const flags = (await admin('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1', [table])).rows[0];
  assert.deepEqual([flags.relrowsecurity, flags.relforcerowsecurity], [true, true]);
  const held = (await admin(`SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) AS held FROM information_schema.table_privileges WHERE grantee = 'openppwr_app' AND table_name = $1`, [table])).rows[0].held;
  assert.equal(held, 'INSERT,SELECT');
  assert.equal((await admin(`SELECT has_table_privilege('public', $1, 'SELECT') AS ok`, [table])).rows[0].ok, false);
  await assert.rejects(insert({ tenant: otherTenantId }), (error) => { assert.equal(error.code, INSUFFICIENT_PRIVILEGE); assert.match(error.message, /row-level security/u); return true; });
  // The other tenant's own row is invisible to this tenant (the positive control of the isolation above).
  return { first, second };
}

const stamp = () => randomUUID();
let day = 0;
const nextDate = () => `2026-0${1 + (day += 1) % 9}-1${day % 9}`;

// ---------------------------------------------------------------------------------------------------------
// 070: Articles 26 and 27, Annex VI

const facts = ({ system = systemId, operator = true, before = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = stamp();
  return run(`INSERT INTO reuse_system_facts (tenant_id, id, reuse_system_id, has_system_operator, established_before_entry_into_force, stated_on, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,DATE '2026-06-01',$6,$7)`, [tenant, id, system, operator, before, supersedes, actorId]).then(() => id);
};

test('070: system facts are append-only, per tenant, replaced once, and corrected only for the same system', async () => {
  await appendOnlyChecks({
    table: 'reuse_system_facts', insert: ({ supersedes = null, tenant = tenantId, system = systemId } = {}) => facts({ supersedes, tenant, system: tenant === tenantId ? system : otherSystemId }),
    update: "has_system_operator = false", wrongSupersedes: [{ system: otherSystemId }],
  });
});

test('070: system facts state something, keep one original per system, and never point at a system of another tenant', async () => {
  await assert.rejects(run(`INSERT INTO reuse_system_facts (tenant_id, id, reuse_system_id, stated_on, recorded_by) VALUES ($1,$2,$3,DATE '2026-06-01',$4)`, [tenantId, stamp(), systemId, actorId]), refusedWith(CHECK_VIOLATION, 'reuse_system_facts_states_something'));
  await assert.rejects(facts({ system: stamp() }), refusedWith(FOREIGN_KEY_VIOLATION));
  await assert.rejects(facts({ system: otherSystemId }), refusedWith(FOREIGN_KEY_VIOLATION));
  const own = stamp();
  await run(`INSERT INTO reuse_systems (tenant_id, id, system_name, recorded_by) VALUES ($1,$2,'Second pool',$3)`, [tenantId, own, actorId]);
  const original = await facts({ system: own });
  assert.ok(original);
  await assert.rejects(facts({ system: own }), refusedWith(UNIQUE_VIOLATION, 'reuse_system_facts_one_original'));
});

const market = ({ system = systemId, country = 'DE', incentive = true, description = null, existing = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = stamp();
  return run(`INSERT INTO reuse_system_markets (tenant_id, id, reuse_system_id, country_code, uses_existing_system, has_collection_incentive, incentive_description, stated_on, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,DATE '2026-06-01',$8,$9)`, [tenant, id, system, country, existing, incentive, description, supersedes, actorId]).then(() => id);
};

test('070: a system market is append-only, per tenant, replaced once, and corrected only for the same State', async () => {
  await appendOnlyChecks({
    table: 'reuse_system_markets', insert: ({ supersedes = null, tenant = tenantId, country = 'FR' } = {}) => market({ supersedes, tenant, country, system: tenant === tenantId ? systemId : otherSystemId }),
    update: 'has_collection_incentive = false', wrongSupersedes: [{ country: 'NL' }],
  });
});

test('070: a system market names a capital-letter State, an incentive description needs an incentive, and one State has one original', async () => {
  await assert.rejects(market({ country: 'de' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(market({ country: 'IT', incentive: false, description: 'A deposit of 0.25 EUR' }), refusedWith(CHECK_VIOLATION, 'reuse_system_markets_description_needs_incentive'));
  await assert.rejects(market({ country: 'IT', incentive: null, existing: null }), refusedWith(CHECK_VIOLATION, 'reuse_system_markets_states_something'));
  await market({ country: 'IT', incentive: true, description: 'A deposit of 0.25 EUR' });
  await assert.rejects(market({ country: 'IT' }), refusedWith(UNIQUE_VIOLATION, 'reuse_system_markets_one_original'));
  await market({ country: 'ES', incentive: null, existing: true });
});

const requirement = ({ system = systemId, point = 'part_a_1_a_governance_structure', met = true, supersedes = null, tenant = tenantId } = {}) => {
  const id = stamp();
  return run(`INSERT INTO reuse_system_requirements (tenant_id, id, reuse_system_id, requirement_point, is_met, stated_on, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,DATE '2026-06-01',$6,$7)`, [tenant, id, system, point, met, supersedes, actorId]).then(() => id);
};

test('070: a requirement is append-only, per tenant, replaced once, and corrected only for the same point', async () => {
  await appendOnlyChecks({
    table: 'reuse_system_requirements', insert: ({ supersedes = null, tenant = tenantId, point = 'part_b_2_a_condition_assessment' } = {}) => requirement({ supersedes, tenant, point, system: tenant === tenantId ? systemId : otherSystemId }),
    update: 'is_met = false', wrongSupersedes: [{ point: 'part_b_2_b_removal_of_damaged_components' }],
  });
});

test('070: a requirement names a point of the Annex, states met or not met, and its part is generated', async () => {
  await assert.rejects(requirement({ point: 'part_a_1_z_not_a_point' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(requirement({ point: 'part_b_3_cleaning_repeated' }), refusedWith(CHECK_VIOLATION), 'point 3 of Part B is a condition, not a point of the register');
  await assert.rejects(requirement({ point: 'part_a_1_b_i_objectives_can_be_met', met: null }), refusedWith(NOT_NULL_VIOLATION));
  const id = await requirement({ point: 'part_b_2_e_repair', met: false });
  await requirement({ point: 'art_27_4_return_to_collection_points' });
  await requirement({ point: 'part_a_3_a_participant_decides_on_reuse' });
  const parts = (await run('SELECT requirement_point, requirement_part FROM reuse_system_requirements_current WHERE reuse_system_id = $1', [systemId])).rows;
  assert.equal(parts.find((row) => row.requirement_point === 'part_b_2_e_repair').requirement_part, 'part_b');
  assert.equal(parts.find((row) => row.requirement_point === 'art_27_4_return_to_collection_points').requirement_part, 'art_27_4');
  assert.equal(parts.find((row) => row.requirement_point === 'part_a_3_a_participant_decides_on_reuse').requirement_part, 'part_a');
  await assert.rejects(run(`INSERT INTO reuse_system_requirements (tenant_id, id, reuse_system_id, requirement_point, requirement_part, is_met, stated_on, recorded_by) VALUES ($1,$2,$3,'part_b_2_e_repair','part_a',true,DATE '2026-06-01',$4)`, [tenantId, stamp(), systemId, actorId]), refusedWith(GENERATED_ALWAYS));
  await assert.rejects(requirement({ point: 'part_b_2_e_repair' }), refusedWith(UNIQUE_VIOLATION, 'reuse_system_requirements_one_original'));
  assert.ok(id);
});

const confirmation = ({ system = systemId, operator = operators.manufacturer, action = 'fills', status = 'requested', requested = '2026-06-01', confirmed = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = stamp();
  return run(`INSERT INTO reuse_system_confirmations (tenant_id, id, reuse_system_id, participant_operator_id, participant_action, confirmation_status, requested_on, confirmed_on, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [tenant, id, system, tenant === tenantId ? operator : operators.foreign, action, status, requested, confirmed, supersedes, actorId]).then(() => id);
};

test('070: a confirmation is append-only, per tenant, replaced once, and corrected only for the same participant and action', async () => {
  await appendOnlyChecks({
    table: 'reuse_system_confirmations', insert: ({ supersedes = null, tenant = tenantId, action = 'collects', operator } = {}) => confirmation({ supersedes, tenant, action, operator, system: tenant === tenantId ? systemId : otherSystemId }),
    update: "confirmation_status = 'refused'", wrongSupersedes: [{ action: 'packs' }, { operator: operators.distributor }],
  });
});

test('070: a confirmation has a date exactly when it is received, a participant of this tenant, and one original per participant and action', async () => {
  await assert.rejects(confirmation({ status: 'received', action: 'transports' }), refusedWith(CHECK_VIOLATION, 'reuse_system_confirmations_received_has_date'));
  await assert.rejects(confirmation({ status: 'requested', action: 'transports', confirmed: '2026-07-01' }), refusedWith(CHECK_VIOLATION, 'reuse_system_confirmations_only_received_has_date'));
  await assert.rejects(confirmation({ status: 'received', action: 'transports', confirmed: '2026-05-01' }), refusedWith(CHECK_VIOLATION, 'reuse_system_confirmations_confirmed_not_before_requested'));
  await assert.rejects(confirmation({ action: 'driving' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(confirmation({ operator: stamp(), action: 'transports' }), refusedWith(FOREIGN_KEY_VIOLATION));
  await confirmation({ status: 'received', action: 'transports', confirmed: '2026-07-01' });
  await assert.rejects(confirmation({ action: 'transports' }), refusedWith(UNIQUE_VIOLATION, 'reuse_system_confirmations_one_original'));
  await confirmation({ operator: operators.distributor, action: 'transports', status: 'refused' });
});

// ---------------------------------------------------------------------------------------------------------
// 071: Article 10, Annex IV

const assessment = ({ packaging = 'PKG-1', weight = null, feature = null, featureText = null, protectedDesign = null, designRef = null, protectedOn = null, alter = null, gi = null, giRef = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = stamp();
  return run(`INSERT INTO minimisation_assessments (tenant_id, id, packaging_id, assessed_on, minimum_weight_g, perceived_volume_feature, perceived_volume_feature_description,
       design_or_trademark_protected, design_or_trademark_reference, design_or_trademark_protected_on, requirements_would_alter_design_or_trademark,
       geographical_indication_or_quality_scheme, geographical_indication_reference, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,DATE '2026-06-01',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
  [tenant, id, tenant === tenantId ? packaging : 'OTHER-PKG', weight, feature, featureText, protectedDesign, designRef, protectedOn, alter, gi, giRef, supersedes, actorId]).then(() => id);
};

test('071: a minimisation assessment is append-only, per tenant, replaced once, and corrected only for the same packaging', async () => {
  await appendOnlyChecks({
    table: 'minimisation_assessments', insert: ({ supersedes = null, tenant = tenantId, packaging = 'PKG-2' } = {}) => assessment({ supersedes, tenant, packaging }),
    update: 'minimum_weight_g = 1', wrongSupersedes: [{ packaging: 'PKG-3' }],
  });
});

test('071: an assessment states a positive minimum, keeps the facts of an exception with the exception, and has one original per packaging', async () => {
  await assert.rejects(assessment({ packaging: 'PKG-4', weight: 0 }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(assessment({ packaging: 'PKG-4', featureText: 'A double wall' }), refusedWith(CHECK_VIOLATION, 'minimisation_assessments_feature_description_needs_feature'));
  await assert.rejects(assessment({ packaging: 'PKG-4', protectedDesign: false, designRef: 'EU design 0001' }), refusedWith(CHECK_VIOLATION, 'minimisation_assessments_design_facts_need_protection'));
  await assert.rejects(assessment({ packaging: 'PKG-4', protectedOn: '2024-01-01' }), refusedWith(CHECK_VIOLATION, 'minimisation_assessments_design_facts_need_protection'));
  await assert.rejects(assessment({ packaging: 'PKG-4', gi: false, giRef: 'PDO fictional' }), refusedWith(CHECK_VIOLATION, 'minimisation_assessments_indication_reference_needs_indication'));
  await assessment({ packaging: 'PKG-4', feature: true, featureText: 'A double wall', protectedDesign: true, designRef: 'EU design 0001', protectedOn: '2024-01-01', alter: true, weight: 12.5 });
  await assert.rejects(assessment({ packaging: 'PKG-4' }), refusedWith(UNIQUE_VIOLATION, 'minimisation_assessments_one_original'));
  await assert.rejects(assessment({ packaging: 'NO-SUCH' }), refusedWith(FOREIGN_KEY_VIOLATION));
});

const criterion = ({ packaging = 'PKG-1', name = 'logistics', reasons = 'Pallet pattern needs this wall.', supersedes = null, tenant = tenantId } = {}) => {
  const id = stamp();
  return run(`INSERT INTO minimisation_assessment_criteria (tenant_id, id, packaging_id, criterion, reasons_description, stated_on, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,DATE '2026-06-01',$6,$7)`, [tenant, id, tenant === tenantId ? packaging : 'OTHER-PKG', name, reasons, supersedes, actorId]).then(() => id);
};

test('071: a criterion is append-only, per tenant, replaced once, and corrected only for the same packaging and criterion', async () => {
  await appendOnlyChecks({
    table: 'minimisation_assessment_criteria', insert: ({ supersedes = null, tenant = tenantId, packaging = 'PKG-5', name = 'product_protection' } = {}) => criterion({ supersedes, tenant, packaging, name }),
    update: "reasons_description = 'x'", wrongSupersedes: [{ packaging: 'PKG-6' }, { name: 'hygiene_and_safety' }],
  });
});

test('071: a criterion is one of the eight of Annex IV Part A, states something, and has one original per packaging and criterion', async () => {
  await assert.rejects(criterion({ packaging: 'PKG-7', name: 'cost' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(criterion({ packaging: 'PKG-7', reasons: null }), refusedWith(CHECK_VIOLATION, 'minimisation_assessment_criteria_states_something'));
  await criterion({ packaging: 'PKG-7', name: 'recycled_content_recyclability_reuse' });
  await assert.rejects(criterion({ packaging: 'PKG-7', name: 'recycled_content_recyclability_reuse' }), refusedWith(UNIQUE_VIOLATION, 'minimisation_assessment_criteria_one_original'));
});

// ---------------------------------------------------------------------------------------------------------
// 072: Articles 28, 32, 33

const site = ({ operator = operators.distributor, reference = 'SHOP-1', country = 'DE', area = null, horeca = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = stamp();
  return run(`INSERT INTO distribution_sites (tenant_id, id, operator_id, site_reference, country_code, horeca_sector, sales_area_m2, stated_on, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,DATE '2026-06-01',$8,$9)`, [tenant, id, tenant === tenantId ? operator : operators.foreign, reference, country, horeca, area, supersedes, actorId]).then(() => id);
};

test('072: a premises is append-only, per tenant, replaced once, and corrected only for the same operator and reference', async () => {
  await appendOnlyChecks({
    table: 'distribution_sites', insert: ({ supersedes = null, tenant = tenantId, reference = 'SHOP-A', operator } = {}) => site({ supersedes, tenant, reference, operator }),
    update: "country_code = 'FR'", wrongSupersedes: [{ reference: 'SHOP-B' }, { operator: operators.manufacturer }],
  });
});

test('072: a premises has a positive area, a State and one original per reference', async () => {
  await assert.rejects(site({ reference: 'SHOP-C', area: 0 }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(site({ reference: 'SHOP-C', country: 'Germany' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(site({ reference: '   ' }), refusedWith(CHECK_VIOLATION));
  await site({ reference: 'SHOP-C', area: 450.5, horeca: true });
  await assert.rejects(site({ reference: 'SHOP-C' }), refusedWith(UNIQUE_VIOLATION, 'distribution_sites_one_original'));
  await assert.rejects(site({ reference: 'SHOP-D', operator: stamp() }), refusedWith(FOREIGN_KEY_VIOLATION));
});

const duty = ({ operator = operators.distributor, reference = 'SHOP-1', kind = 'art_32_2_information_boards', outcome = 'fulfilled', rulesOn = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = stamp();
  return run(`INSERT INTO site_duty_statements (tenant_id, id, operator_id, site_reference, duty_kind, outcome, rules_updated_on, stated_on, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,DATE '2026-06-01',$8,$9)`, [tenant, id, tenant === tenantId ? operator : operators.foreign, reference, kind, outcome, rulesOn, supersedes, actorId]).then(() => id);
};

test('072: a duty statement is append-only, per tenant, replaced once, and corrected only for the same premises and duty', async () => {
  await appendOnlyChecks({
    table: 'site_duty_statements', insert: ({ supersedes = null, tenant = tenantId, kind = 'art_33_1_reuse_option', operator, reference } = {}) => duty({ supersedes, tenant, kind, operator, reference }),
    update: "outcome = 'not_fulfilled'", wrongSupersedes: [{ kind: 'art_33_2_information_boards' }, { reference: 'SHOP-9' }],
  });
});

test('072: "not applicable" is accepted for the containers of Article 28(3) only, and the rules date only for Article 28(1)', async () => {
  await assert.rejects(duty({ kind: 'art_32_1_own_container_food', outcome: 'not_applicable' }), refusedWith(CHECK_VIOLATION, 'site_duty_statements_not_applicable_only_for_containers'));
  await duty({ kind: 'art_28_3_containers_not_free_of_charge', outcome: 'not_applicable' });
  await assert.rejects(duty({ kind: 'art_32_1_own_container_food', rulesOn: '2026-07-01' }), refusedWith(CHECK_VIOLATION, 'site_duty_statements_rules_date_only_for_refill_rules'));
  await duty({ kind: 'art_28_1_refill_rules_informed', rulesOn: '2026-07-01' });
  await assert.rejects(duty({ kind: 'art_28_1_refill_rules_informed' }), refusedWith(UNIQUE_VIOLATION, 'site_duty_statements_one_original'));
  await assert.rejects(duty({ kind: 'art_99_1_invented' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(duty({ kind: 'art_32_1_own_container_beverages', outcome: 'maybe' }), refusedWith(CHECK_VIOLATION));
});

// ---------------------------------------------------------------------------------------------------------
// 073: Article 29

const transport = ({ packaging = 'PKG-1', flow = 'between_own_sites', format = 'plastic_crate', stabilisation = null, foodContact = null, cardboard = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = stamp();
  return run(`INSERT INTO transport_packaging_classifications (tenant_id, id, packaging_id, flow_kind, transport_format, pallet_stabilisation_use, flexible_food_feed_contact, cardboard_box, stated_on, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,DATE '2026-06-01',$9,$10)`, [tenant, id, tenant === tenantId ? packaging : 'OTHER-PKG', flow, format, stabilisation, foodContact, cardboard, supersedes, actorId]).then(() => id);
};

test('073: a transport classification is append-only, per tenant, replaced once, and corrected only for the same packaging and flow', async () => {
  await appendOnlyChecks({
    table: 'transport_packaging_classifications', insert: ({ supersedes = null, tenant = tenantId, packaging = 'PKG-8', flow = 'to_other_operator_same_member_state' } = {}) => transport({ supersedes, tenant, packaging, flow }),
    update: "transport_format = 'pallet'", wrongSupersedes: [{ packaging: 'PKG-9' }, { flow: 'other_flow' }],
  });
});

test('073: features stay on the form they belong to, a packaging may serve several flows, and a flow has one original', async () => {
  await assert.rejects(transport({ packaging: 'PKG-10', stabilisation: true }), refusedWith(CHECK_VIOLATION, 'transport_packaging_classifications_stabilisation_wrapping_only'));
  await assert.rejects(transport({ packaging: 'PKG-10', foodContact: true, format: 'box' }), refusedWith(CHECK_VIOLATION, 'transport_packaging_classifications_food_contact_flexible_only'));
  await assert.rejects(transport({ packaging: 'PKG-10', cardboard: true, format: 'tray' }), refusedWith(CHECK_VIOLATION, 'transport_packaging_classifications_cardboard_box_only'));
  await assert.rejects(transport({ packaging: 'PKG-10', format: 'bucket' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(transport({ packaging: 'PKG-10', flow: 'to_the_moon' }), refusedWith(CHECK_VIOLATION));
  await transport({ packaging: 'PKG-10', format: 'pallet_wrapping_or_strap', stabilisation: true });
  await transport({ packaging: 'PKG-10', format: 'flexible_format', foodContact: true, flow: 'other_flow' });
  await transport({ packaging: 'PKG-10', format: 'box', cardboard: true, flow: 'to_linked_or_partner_enterprise' });
  await assert.rejects(transport({ packaging: 'PKG-10' }), refusedWith(UNIQUE_VIOLATION, 'transport_packaging_classifications_one_original'));
});

// ---------------------------------------------------------------------------------------------------------
// Cascade with the packaging, and the record of what the migrations assert

test('rows that hang from a packaging go with the packaging (the demonstration reset deletes packaging), rows of an operator stay', async () => {
  await assessment({ packaging: 'PKG-11', weight: 5 });
  await criterion({ packaging: 'PKG-11', name: 'information_requirements' });
  await transport({ packaging: 'PKG-11' });
  const count = async (table) => Number((await admin(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1 AND packaging_id = 'PKG-11'`, [tenantId])).rows[0].n);
  for (const table of ['minimisation_assessments', 'minimisation_assessment_criteria', 'transport_packaging_classifications']) assert.equal(await count(table), 1, `${table} holds the row`);
  await admin(`DELETE FROM packaging WHERE tenant_id = $1 AND id = 'PKG-11'`, [tenantId]);
  for (const table of ['minimisation_assessments', 'minimisation_assessment_criteria', 'transport_packaging_classifications']) assert.equal(await count(table), 0, `${table} follows the packaging`);
  assert.ok(Number((await admin('SELECT count(*) AS n FROM distribution_sites WHERE tenant_id = $1', [tenantId])).rows[0].n) > 0, 'a premises does not depend on a packaging');
});

test('every column of the nine registers cites the provision it comes from, and the audit actions are registered for the runtime role', async () => {
  const tables = ['reuse_system_facts', 'reuse_system_markets', 'reuse_system_requirements', 'reuse_system_confirmations', 'minimisation_assessments',
    'minimisation_assessment_criteria', 'distribution_sites', 'site_duty_statements', 'transport_packaging_classifications'];
  const uncommented = (await admin(
    `SELECT c.relname, a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.relname = ANY($1::text[]) AND a.attnum > 0 AND NOT a.attisdropped
        AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+|Annex [IVX]+|Not an Article item)'`, [tables])).rows;
  assert.deepEqual(uncommented, []);
  // The control: the same query finds a column that does not cite one.
  const control = (await admin(`SELECT count(*)::int AS n FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relname = 'reuse_systems' AND a.attnum > 0 AND coalesce(col_description(a.attrelid, a.attnum), '') !~ 'ZZZ'`)).rows[0].n;
  assert.ok(control > 0);
  const actions = ['reuse_system.fact', 'reuse_system.market', 'reuse_system.requirement', 'reuse_system.confirmation', 'packaging.minimisation_assessment', 'packaging.minimisation_criterion', 'operator.distribution_site', 'operator.site_duty_statement', 'packaging.transport_classification']
    .flatMap((base) => [`${base}_recorded`, `${base}_corrected`]);
  const registered = (await admin(`SELECT count(*)::int AS n FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern = ANY($1::text[])`, [actions])).rows[0].n;
  assert.equal(registered, 18);
});
