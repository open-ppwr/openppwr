// Migrations 057 to 061: the registers behind Articles 21, 22, 11(1), 12(9), 5(1) and 25 and Annex V of Regulation
// (EU) 2025/40.
//
// These are schema tests: they talk to the database directly, as the runtime role where the claim is about what the
// runtime role can do, and as the owner where the claim is about the data model itself. Every refusal has a positive
// control next to it, because a test that only sees an error cannot tell a working constraint from a broken insert.
// Every append-only table gets the same five checks (update refused, delete refused, another tenant sees nothing, a
// second replacement refused, a correction of something else refused) from one shared helper, so a table cannot be
// added to the list without them.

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
const operators = {};

const CHECK_VIOLATION = '23514';
const NOT_NULL_VIOLATION = '23502';
const GENERATED_ALWAYS = '428C9';
const INSUFFICIENT_PRIVILEGE = '42501';
const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

const asTenant = (operation) => withTenantTransaction(pool, { tenantId, actorId }, operation);
const asOtherTenant = (operation) => withTenantTransaction(pool, { tenantId: otherTenantId, actorId }, operation);

// Rejects with a PostgreSQL error carrying the given SQLSTATE and, when given, naming the given constraint.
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
  for (const role of roles) {
    await admin('INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,$3,$4)', [tenant, id, role, actorId]);
  }
  return id;
}

async function seedMarket(packagingId, country, tenant = tenantId) {
  const id = randomUUID();
  await admin(`INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, origin, recorded_by) VALUES ($1,$2,$3,$4,'recorded',$5)`,
    [tenant, id, packagingId, country, actorId]);
  return id;
}

before(async () => {
  database = await startTestDatabase('api-ppwr-registers-2');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  tenantId = randomUUID();
  otherTenantId = randomUUID();
  actorId = randomUUID();
  for (const [id, slug] of [[tenantId, 'registers2'], [otherTenantId, 'registers2-other']]) {
    await admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [id, `${slug}-${randomUUID().slice(0, 8)}`, `${slug} (fictional)`, 'Synthetic.']);
    await admin(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'SUP','Supplier')`, [id]);
  }
  for (let n = 1; n <= 8; n += 1) {
    await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,$2,'sales','DE','SUP')`, [tenantId, `PKG-${n}`]);
  }
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'OTHER-PKG','Other','sales','DE','SUP')`, [otherTenantId]);
  operators.manufacturer = await seedOperator(tenantId, 'Fictional Manufacturer GmbH', ['manufacturer']);
  operators.importer = await seedOperator(tenantId, 'Fictional Importer BV', ['importer']);
  operators.distributor = await seedOperator(tenantId, 'Fictional Distributor SA', ['distributor']);
  operators.foreign = await seedOperator(otherTenantId, 'Other Tenant Importer', ['importer']);
});

after(async () => {
  await pool?.end();
  await database?.stop();
});

// ---------------------------------------------------------------------------------------------------------
// Shared checks for every append-only register.

// `insert(overrides)` records one row through the runtime role and returns its id; `supersedes` names the row it replaces.
async function appendOnlyChecks({ table, view, insert, update, wrongSupersedes, onceIndex }) {
  const first = await insert({});
  // The runtime role cannot rewrite or remove a row.
  await assert.rejects(run(`UPDATE ${table} SET ${update} WHERE id = $1`, [first]), refusedWith(INSUFFICIENT_PRIVILEGE));
  await assert.rejects(run(`DELETE FROM ${table} WHERE id = $1`, [first]), refusedWith(INSUFFICIENT_PRIVILEGE));
  // Another tenant sees nothing; the owner sees the row.
  assert.equal((await asOtherTenant((client) => client.query(`SELECT count(*)::int AS n FROM ${table}`))).rows[0].n, 0, `${table}: another tenant sees rows`);
  assert.equal((await run(`SELECT count(*)::int AS n FROM ${table} WHERE id = $1`, [first])).rows[0].n, 1, `${table}: the owner does not see its row`);
  // A correction replaces the row once; the view shows the correction and not the original.
  const second = await insert({ supersedes: first });
  await assert.rejects(insert({ supersedes: first }), refusedWith(UNIQUE_VIOLATION, onceIndex));
  const current = (await run(`SELECT id FROM ${view} WHERE id = ANY($1::uuid[])`, [[first, second]])).rows.map((row) => row.id);
  assert.deepEqual(current, [second], `${view} must show only the correction`);
  // A correction that changes what the row is about is refused.
  for (const change of wrongSupersedes) {
    await assert.rejects(insert({ supersedes: second, ...change }), refusedWith(FOREIGN_KEY_VIOLATION));
  }
  // The runtime role holds SELECT and INSERT only, nothing for PUBLIC, row-level security is forced.
  const flags = (await admin('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1', [table])).rows[0];
  assert.deepEqual([flags.relrowsecurity, flags.relforcerowsecurity], [true, true]);
  const held = (await admin(`SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) AS held FROM information_schema.table_privileges WHERE grantee = 'openppwr_app' AND table_name = $1`, [table])).rows[0].held;
  assert.equal(held, 'INSERT,SELECT');
  assert.equal((await admin(`SELECT has_table_privilege('public', $1, 'SELECT') AS ok`, [table])).rows[0].ok, false);
  // A row written for another tenant under this tenant's context is refused by the policy.
  await assert.rejects(insert({ tenant: otherTenantId }), (error) => { assert.equal(error.code, INSUFFICIENT_PRIVILEGE); assert.match(error.message, /row-level security/u); return true; });
}

// ---------------------------------------------------------------------------------------------------------
// 057: Article 21

const deemed = ({ operator = operators.importer, role = 'importer', kind = 'own_name_or_trademark', packaging = 'PKG-1', description = null, affect = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = randomUUID();
  return run(
    `INSERT INTO deemed_manufacturer_facts (tenant_id, id, packaging_id, operator_id, operator_role, trigger_kind, occurred_on, modification_description, modification_could_affect_compliance, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,DATE '2026-06-01',$7,$8,$9,$10)`,
    [tenant, id, packaging, operator, role, kind, description, affect, supersedes, actorId]).then(() => id);
};

test('057: a fact of Article 21 is append-only, per tenant, replaced once, and corrected only as the same fact', async () => {
  await appendOnlyChecks({
    table: 'deemed_manufacturer_facts', view: 'deemed_manufacturer_facts_current', update: `trigger_kind = 'own_name_or_trademark'`,
    insert: ({ supersedes = null, tenant = tenantId, ...rest }) => deemed({ supersedes, tenant, packaging: 'PKG-2', ...rest }),
    wrongSupersedes: [{ kind: 'modification_of_placed_packaging' }, { packaging: 'PKG-3' }, { operator: operators.distributor, role: 'distributor' }],
    onceIndex: 'deemed_manufacturer_facts_supersedes_once',
  });
});

test('057: both triggers of Article 21 are accepted, a third is not, and the modification fields stay with the modification', async () => {
  await deemed({ kind: 'own_name_or_trademark', packaging: 'PKG-3' });
  await deemed({ kind: 'modification_of_placed_packaging', packaging: 'PKG-3', description: 'Relabelled and re-sealed (fictional).', affect: true });
  // The judgement is stated, not derived: NULL is accepted and stays NULL.
  const unstated = await deemed({ kind: 'modification_of_placed_packaging', packaging: 'PKG-4', description: 'Resized.' });
  assert.equal((await run('SELECT modification_could_affect_compliance AS v FROM deemed_manufacturer_facts WHERE id = $1', [unstated])).rows[0].v, null);
  await assert.rejects(deemed({ kind: 'repackaging', packaging: 'PKG-3' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(deemed({ kind: 'own_name_or_trademark', packaging: 'PKG-3', description: 'x' }), refusedWith(CHECK_VIOLATION, 'deemed_manufacturer_facts_modification_fields'));
  await assert.rejects(deemed({ kind: 'own_name_or_trademark', packaging: 'PKG-3', affect: false }), refusedWith(CHECK_VIOLATION, 'deemed_manufacturer_facts_modification_fields'));
});

test('057: only an importer or a distributor, holding that role in this tenant, can be recorded', async () => {
  await assert.rejects(deemed({ operator: operators.manufacturer, role: 'manufacturer', packaging: 'PKG-3' }), refusedWith(CHECK_VIOLATION));
  // The distributor holds no importer role; an operator of another tenant is invisible to the key.
  await assert.rejects(deemed({ operator: operators.distributor, role: 'importer', packaging: 'PKG-3' }), refusedWith(FOREIGN_KEY_VIOLATION));
  await assert.rejects(deemed({ operator: operators.foreign, role: 'importer', packaging: 'PKG-3' }), refusedWith(FOREIGN_KEY_VIOLATION));
  await deemed({ operator: operators.distributor, role: 'distributor', packaging: 'PKG-3' });
});

const micro = ({ operator = operators.importer, isMicro = true, from = '2026-01-01', to = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = randomUUID();
  return run(
    `INSERT INTO operator_micro_enterprise_statements (tenant_id, id, operator_id, is_micro_enterprise, valid_from, valid_to, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [tenant, id, operator, isMicro, from, to, supersedes, actorId]).then(() => id);
};

test('057: a micro-enterprise statement is append-only, per tenant, replaced once, and corrected only for the same operator', async () => {
  await appendOnlyChecks({
    table: 'operator_micro_enterprise_statements', view: 'operator_micro_enterprise_statements_current', update: 'is_micro_enterprise = false',
    insert: ({ supersedes = null, tenant = tenantId, ...rest }) => micro({ operator: operators.distributor, from: '2025-02-11', supersedes, tenant, ...rest }),
    wrongSupersedes: [{ operator: operators.importer }],
    onceIndex: 'operator_micro_enterprise_statements_supersedes_once',
  });
});

test('057: a statement says yes or no, has an ordered period, and one original per operator and start date', async () => {
  await micro({ operator: operators.importer, isMicro: false, from: '2026-02-01', to: '2026-12-31' });
  await assert.rejects(run(
    `INSERT INTO operator_micro_enterprise_statements (tenant_id, id, operator_id, is_micro_enterprise, valid_from, recorded_by) VALUES ($1,$2,$3,NULL,DATE '2026-01-01',$4)`,
    [tenantId, randomUUID(), operators.importer, actorId]), refusedWith(NOT_NULL_VIOLATION));
  await assert.rejects(micro({ from: '2026-06-01', to: '2026-05-31' }), refusedWith(CHECK_VIOLATION, 'operator_micro_enterprise_statements_period_ordered'));
  await assert.rejects(micro({ operator: operators.importer, isMicro: true, from: '2026-02-01' }), refusedWith(UNIQUE_VIOLATION, 'operator_micro_enterprise_statements_one_original'));
  await micro({ operator: operators.importer, isMicro: true, from: '2027-02-01' });
  await assert.rejects(micro({ operator: operators.foreign }), refusedWith(FOREIGN_KEY_VIOLATION));
});

test('057: the audit registry holds every act named for 054 to 061', async () => {
  const names = (await admin(`SELECT action_pattern FROM audit_action_registry WHERE allowed_principal = 'openppwr_app'`)).rows.map((row) => row.action_pattern);
  for (const name of [
    'packaging.operator_verification_recorded', 'packaging.operator_verification_corrected', 'packaging.change_log_entry_recorded', 'packaging.change_log_entry_corrected',
    'packaging.market_recorded', 'packaging.market_corrected', 'packaging.deemed_manufacturer_fact_recorded', 'packaging.deemed_manufacturer_fact_corrected',
    'economic_operator.micro_enterprise_statement_recorded', 'economic_operator.micro_enterprise_statement_corrected',
    'reuse_system.recorded', 'reuse_system.corrected', 'packaging.reuse_declaration_recorded', 'packaging.reuse_declaration_corrected',
    'packaging.reuse_condition_recorded', 'packaging.reuse_condition_corrected', 'packaging.epr_reference_recorded', 'packaging.epr_reference_corrected',
    'packaging.substances_assessment_recorded', 'packaging.substances_assessment_corrected', 'packaging.substance_of_concern_recorded', 'packaging.substance_of_concern_corrected',
    'packaging.format_classification_recorded', 'packaging.format_classification_corrected', 'packaging.format_derogation_recorded', 'packaging.format_derogation_corrected',
  ]) assert.ok(names.includes(name), `audit registry lacks ${name}`);
  // Negative control: a name nobody registered is not there.
  assert.ok(!names.includes('packaging.format_derogation_deleted'));
});

// ---------------------------------------------------------------------------------------------------------
// 058: Article 22

async function custody({ packaging = 'PKG-5', on = '2026-03-15', reusability = null, from = operators.manufacturer, to = operators.importer, reference = randomUUID() }) {
  const id = randomUUID();
  await run(
    `INSERT INTO packaging_chain_of_custody (tenant_id, id, packaging_id, from_operator_id, to_operator_id, transferred_on, document_reference, reusability, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [tenantId, id, packaging, from, to, on, reference, reusability, actorId]);
  return (await run(`SELECT to_char(retain_until, 'YYYY-MM-DD') AS d FROM packaging_chain_of_custody WHERE id = $1`, [id])).rows[0].d;
}

test('058: the custody record is kept 5 years for single-use and 10 years for reusable packaging, from the transfer', async () => {
  assert.equal(await custody({ reusability: 'single_use' }), '2031-03-15');
  assert.equal(await custody({ reusability: 'reusable' }), '2036-03-15');
  // 29 February plus whole years lands on 28 February of a non-leap year.
  assert.equal(await custody({ reusability: 'single_use', on: '2028-02-29' }), '2033-02-28');
  assert.equal(await custody({ reusability: 'reusable', on: '2028-02-29' }), '2038-02-28');
});

test('058: a missing reusability statement gives NULL and never a default period', async () => {
  assert.equal(await custody({ reusability: null }), null);
});

test('058: negative control: the period cannot be written, reusability has two values, and the row stays append-only', async () => {
  const insert = `INSERT INTO packaging_chain_of_custody (tenant_id, id, packaging_id, from_operator_id, to_operator_id, transferred_on, reusability, retain_until, created_by)
                  VALUES ($1,$2,'PKG-5',$3,$4,DATE '2026-03-15','single_use',DATE '2099-01-01',$5)`;
  const values = () => [tenantId, randomUUID(), operators.manufacturer, operators.importer, actorId];
  await assert.rejects(run(insert, values()), refusedWith(GENERATED_ALWAYS));
  await assert.rejects(admin(insert, values()), refusedWith(GENERATED_ALWAYS));
  await assert.rejects(custody({ reusability: 'sometimes' }), refusedWith(CHECK_VIOLATION));
  const id = randomUUID();
  await run(`INSERT INTO packaging_chain_of_custody (tenant_id, id, packaging_id, from_operator_id, to_operator_id, transferred_on, reusability, created_by) VALUES ($1,$2,'PKG-5',$3,$4,DATE '2026-03-15','single_use',$5)`,
    [tenantId, id, operators.manufacturer, operators.distributor, actorId]);
  await assert.rejects(run(`UPDATE packaging_chain_of_custody SET reusability = 'reusable' WHERE id = $1`, [id]), refusedWith(INSUFFICIENT_PRIVILEGE));
  await assert.rejects(run(`UPDATE packaging_chain_of_custody SET retain_until = DATE '2099-01-01' WHERE id = $1`, [id]), (error) => { assert.ok([GENERATED_ALWAYS, INSUFFICIENT_PRIVILEGE].includes(error.code), error.message); return true; });
  await assert.rejects(run('DELETE FROM packaging_chain_of_custody WHERE id = $1', [id]), refusedWith(INSUFFICIENT_PRIVILEGE));
  assert.equal((await asOtherTenant((client) => client.query('SELECT count(*)::int AS n FROM packaging_chain_of_custody WHERE id = $1', [id]))).rows[0].n, 0);
});

// ---------------------------------------------------------------------------------------------------------
// 059: Articles 11(1), 12(9), 7(1)

const reuseSystem = ({ name = 'Fictional pool system', supersedes = null, tenant = tenantId, loop = 'closed_loop' } = {}) => {
  const id = randomUUID();
  return run(`INSERT INTO reuse_systems (tenant_id, id, system_name, loop_type, supersedes_id, recorded_by) VALUES ($1,$2,$3,$4,$5,$6)`,
    [tenant, id, name, loop, supersedes, actorId]).then(() => id);
};

test('059: a re-use system is append-only, per tenant and replaced once', async () => {
  await appendOnlyChecks({
    table: 'reuse_systems', view: 'reuse_systems_current', update: `system_name = 'x'`,
    insert: ({ supersedes = null, tenant = tenantId }) => reuseSystem({ supersedes, tenant }),
    wrongSupersedes: [], onceIndex: 'reuse_systems_supersedes_once',
  });
  await assert.rejects(reuseSystem({ loop: 'both_loops' }), refusedWith(CHECK_VIOLATION));
});

const declaration = ({ packaging = 'PKG-5', system = null, rotations = 25, supersedes = null, tenant = tenantId } = {}) => {
  const id = randomUUID();
  return run(`INSERT INTO packaging_reuse_declarations (tenant_id, id, packaging_id, reuse_system_id, rotations_declared, supersedes_id, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [tenant, id, packaging, system, rotations, supersedes, actorId]).then(() => id);
};

test('059: a rotation declaration is append-only, one current per packaging, and corrected only for the same packaging', async () => {
  await appendOnlyChecks({
    table: 'packaging_reuse_declarations', view: 'packaging_reuse_declarations_current', update: 'rotations_declared = 1',
    insert: ({ supersedes = null, tenant = tenantId, packaging = 'PKG-6' }) => declaration({ supersedes, tenant, packaging }),
    wrongSupersedes: [{ packaging: 'PKG-7' }], onceIndex: 'packaging_reuse_declarations_supersedes_once',
  });
  // A second original for the same packaging is refused; a different packaging is fine.
  await assert.rejects(declaration({ packaging: 'PKG-6' }), refusedWith(UNIQUE_VIOLATION, 'packaging_reuse_declarations_one_original'));
  await declaration({ packaging: 'PKG-8', system: await reuseSystem({}) });
});

test('059: a declaration states a system or a number, and a number is positive and never 0', async () => {
  await assert.rejects(declaration({ packaging: 'PKG-4', rotations: null }), refusedWith(CHECK_VIOLATION, 'packaging_reuse_declarations_states_something'));
  await assert.rejects(declaration({ packaging: 'PKG-4', rotations: 0 }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(declaration({ packaging: 'PKG-4', system: randomUUID() }), refusedWith(FOREIGN_KEY_VIOLATION));
  await declaration({ packaging: 'PKG-4', rotations: null, system: await reuseSystem({}) });
});

const KINDS_11_1 = ['art_11_1_a_reuse_objective', 'art_11_1_b_rotations_designed', 'art_11_1_c_health_safety_hygiene', 'art_11_1_d_emptied_without_damage',
  'art_11_1_e_refill_keeps_quality_and_safety', 'art_11_1_f_reconditioning_annex_vi_part_b', 'art_11_1_g_labels_and_information', 'art_11_1_h_handling_without_risk', 'art_11_1_i_recyclable_art_6'];

const condition = ({ packaging = 'PKG-5', kind = KINDS_11_1[0], met = true, supersedes = null, tenant = tenantId } = {}) => {
  const id = randomUUID();
  return run(`INSERT INTO packaging_reuse_conditions (tenant_id, id, packaging_id, condition_kind, condition_met, stated_on, supersedes_id, recorded_by) VALUES ($1,$2,$3,$4,$5,DATE '2026-07-01',$6,$7)`,
    [tenant, id, packaging, kind, met, supersedes, actorId]).then(() => id);
};

test('059: a requirement of Article 11(1) is append-only, one current per packaging and requirement, corrected only as itself', async () => {
  await appendOnlyChecks({
    table: 'packaging_reuse_conditions', view: 'packaging_reuse_conditions_current', update: 'condition_met = false',
    insert: ({ supersedes = null, tenant = tenantId, kind = KINDS_11_1[2], packaging = 'PKG-6' }) => condition({ supersedes, tenant, kind, packaging }),
    wrongSupersedes: [{ kind: KINDS_11_1[3] }, { packaging: 'PKG-7' }], onceIndex: 'packaging_reuse_conditions_supersedes_once',
  });
});

test('059: all nine requirements are accepted, a tenth is not, and an unstated one is a missing row, not a value', async () => {
  for (const kind of KINDS_11_1) await condition({ packaging: 'PKG-7', kind, met: kind !== KINDS_11_1[8] });
  await assert.rejects(condition({ packaging: 'PKG-7', kind: 'art_11_1_j_something' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(condition({ packaging: 'PKG-7', kind: KINDS_11_1[0] }), refusedWith(UNIQUE_VIOLATION, 'packaging_reuse_conditions_one_original'));
  await assert.rejects(run(
    `INSERT INTO packaging_reuse_conditions (tenant_id, id, packaging_id, condition_kind, condition_met, stated_on, recorded_by) VALUES ($1,$2,'PKG-8',$3,NULL,DATE '2026-07-01',$4)`,
    [tenantId, randomUUID(), KINDS_11_1[0], actorId]), refusedWith(NOT_NULL_VIOLATION));
  const stored = (await run(`SELECT count(*)::int AS n FROM packaging_reuse_conditions WHERE packaging_id = 'PKG-7'`)).rows[0].n;
  assert.equal(stored, 9);
});

const epr = ({ packaging = 'PKG-5', market, country = 'DE', reference = 'REG-1', carrier = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = randomUUID();
  return run(`INSERT INTO packaging_epr_references (tenant_id, id, packaging_id, market_id, country_code, registration_reference, identified_by_data_carrier, supersedes_id, recorded_by)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [tenant, id, packaging, market, country, reference, carrier, supersedes, actorId]).then(() => id);
};

test('059: an EPR reference hangs from a market of the same packaging and country, is append-only and replaced once', async () => {
  const market = await seedMarket('PKG-6', 'DE');
  await appendOnlyChecks({
    table: 'packaging_epr_references', view: 'packaging_epr_references_current', update: `registration_reference = 'x'`,
    insert: ({ supersedes = null, tenant = tenantId, packaging = 'PKG-6' }) => epr({ market, packaging, supersedes, tenant }),
    wrongSupersedes: [{ packaging: 'PKG-7' }], onceIndex: 'packaging_epr_references_supersedes_once',
  });
  // The market of another country, another packaging or another tenant is not this packaging's market.
  await assert.rejects(epr({ market, packaging: 'PKG-6', country: 'FR' }), refusedWith(FOREIGN_KEY_VIOLATION));
  await assert.rejects(epr({ market, packaging: 'PKG-7' }), refusedWith(FOREIGN_KEY_VIOLATION));
  // A row that says nothing is refused, and so is a second original for the same packaging and country.
  await assert.rejects(epr({ market, packaging: 'PKG-6', reference: null, carrier: null }), refusedWith(CHECK_VIOLATION, 'packaging_epr_references_states_something'));
  await assert.rejects(epr({ market, packaging: 'PKG-6' }), refusedWith(UNIQUE_VIOLATION, 'packaging_epr_references_one_original'));
  // Positive control: an identification without a number is a statement.
  const frMarket = await seedMarket('PKG-6', 'FR');
  await epr({ market: frMarket, packaging: 'PKG-6', country: 'FR', reference: null, carrier: false });
});

test('059: the single-use beverage bottle fact is NULL until stated, then true or false', async () => {
  const unset = (await run(`SELECT single_use_beverage_bottle AS v FROM packaging WHERE id = 'PKG-1'`)).rows[0].v;
  assert.equal(unset, null);
  await run(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,single_use_beverage_bottle) VALUES ($1,'BOTTLE-1','Bottle','sales','DE','SUP',true)`, [tenantId]);
  assert.equal((await run(`SELECT single_use_beverage_bottle AS v FROM packaging WHERE id = 'BOTTLE-1'`)).rows[0].v, true);
  const column = (await admin(`SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'packaging' AND column_name = 'single_use_beverage_bottle'`)).rows[0];
  assert.deepEqual([column.is_nullable, column.column_default], ['YES', null]);
});

// ---------------------------------------------------------------------------------------------------------
// 060: Article 5(1)

const SOC = 'SUBSTANCES_OF_CONCERN_ASSESSMENT';

async function evidenceFile(type) {
  const id = randomUUID();
  await admin(
    `INSERT INTO evidence_files (tenant_id,id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,uploaded_by)
     VALUES ($1,$2,'SUP',$3,'e.bin','e.bin','application/octet-stream','application/octet-stream',14,repeat('a',64),$4,'clean',$5)`,
    [tenantId, id, type, `${tenantId}/${id}.bin`, actorId]);
  return id;
}

const assessment = ({ packaging = 'PKG-5', outcome = 'substances_identified', evidence = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = randomUUID();
  return run(`INSERT INTO substances_of_concern_assessments (tenant_id, id, packaging_id, assessed_on, outcome, evidence_id, supersedes_id, recorded_by)
              VALUES ($1,$2,$3,DATE '2026-08-01',$4,$5,$6,$7)`, [tenant, id, packaging, outcome, evidence, supersedes, actorId]).then(() => id);
};

test('060: an assessment is append-only, per tenant, replaced once, and corrected only for the same packaging', async () => {
  await appendOnlyChecks({
    table: 'substances_of_concern_assessments', view: 'substances_of_concern_assessments_current', update: `outcome = 'none_identified'`,
    insert: ({ supersedes = null, tenant = tenantId, packaging = 'PKG-6' }) => assessment({ supersedes, tenant, packaging }),
    wrongSupersedes: [{ packaging: 'PKG-7' }], onceIndex: 'substances_of_concern_assessments_supersedes_once',
  });
  await assert.rejects(assessment({ outcome: 'unknown' }), refusedWith(CHECK_VIOLATION));
});

test('060: the evidence must be of type SUBSTANCES_OF_CONCERN_ASSESSMENT, and deleting the file keeps the row', async () => {
  const wrong = await evidenceFile('RECYCLED_CONTENT_DECLARATION');
  const right = await evidenceFile(SOC);
  await assert.rejects(assessment({ evidence: wrong }), refusedWith(FOREIGN_KEY_VIOLATION));
  await assert.rejects(assessment({ evidence: randomUUID() }), refusedWith(FOREIGN_KEY_VIOLATION));
  const id = await assessment({ evidence: right, packaging: 'PKG-7' });
  await admin('DELETE FROM evidence_files WHERE tenant_id = $1 AND id = $2', [tenantId, right]);
  const row = (await run('SELECT evidence_id, evidence_type FROM substances_of_concern_assessments WHERE id = $1', [id])).rows[0];
  assert.deepEqual([row.evidence_id, row.evidence_type], [null, SOC]);
  // The type is not a free column.
  await assert.rejects(run(`UPDATE substances_of_concern_assessments SET evidence_type = 'OTHER' WHERE id = $1`, [id]), refusedWith(INSUFFICIENT_PRIVILEGE));
  await assert.rejects(run(
    `INSERT INTO substances_of_concern_assessments (tenant_id, id, packaging_id, assessed_on, outcome, evidence_type, recorded_by) VALUES ($1,$2,'PKG-7',DATE '2026-08-01','none_identified','OTHER',$3)`,
    [tenantId, randomUUID(), actorId]), refusedWith(CHECK_VIOLATION));
});

const item = ({ assessmentId, packaging = 'PKG-5', name = 'Fictional substance', cas = null, value = null, unit = null, supersedes = null, tenant = tenantId } = {}) => {
  const id = randomUUID();
  return run(`INSERT INTO substances_of_concern_assessment_items (tenant_id, id, assessment_id, packaging_id, substance_name, cas_number, concentration_value, concentration_unit, supersedes_id, recorded_by)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [tenant, id, assessmentId, packaging, name, cas, value, unit, supersedes, actorId]).then(() => id);
};

test('060: a substance entry is append-only, per tenant, replaced once, and corrected only inside its assessment', async () => {
  const live = await assessment({ packaging: 'PKG-8' });
  const other = await assessment({ packaging: 'PKG-8' });
  await appendOnlyChecks({
    table: 'substances_of_concern_assessment_items', view: 'substances_of_concern_assessment_items_current', update: `substance_name = 'x'`,
    insert: ({ supersedes = null, tenant = tenantId, assessmentId = live }) => item({ assessmentId, packaging: 'PKG-8', supersedes, tenant }),
    wrongSupersedes: [{ assessmentId: other }], onceIndex: 'substances_of_concern_items_supersedes_once',
  });
});

test('060: an entry needs a standing assessment that names substances; an amount needs its unit; identifiers keep their shape', async () => {
  const none = await assessment({ packaging: 'PKG-4', outcome: 'none_identified' });
  await assert.rejects(item({ assessmentId: none, packaging: 'PKG-4' }), refusedWith(CHECK_VIOLATION));
  const original = await assessment({ packaging: 'PKG-4' });
  const entry = await item({ assessmentId: original, packaging: 'PKG-4', cas: '50-00-0', value: 12.5, unit: 'mg/kg' });
  // The assessment is corrected: the replaced one takes no more entries, the correction does.
  const corrected = await assessment({ packaging: 'PKG-4', supersedes: original });
  await assert.rejects(item({ assessmentId: original, packaging: 'PKG-4' }), refusedWith(CHECK_VIOLATION));
  await item({ assessmentId: corrected, packaging: 'PKG-4' });
  assert.ok(entry);
  const live = await assessment({ packaging: 'PKG-3' });
  await assert.rejects(item({ assessmentId: live, packaging: 'PKG-3', value: 5 }), refusedWith(CHECK_VIOLATION, 'substances_of_concern_items_amount_complete'));
  await assert.rejects(item({ assessmentId: live, packaging: 'PKG-3', unit: 'ppm' }), refusedWith(CHECK_VIOLATION, 'substances_of_concern_items_amount_complete'));
  await assert.rejects(item({ assessmentId: live, packaging: 'PKG-3', value: -1, unit: 'ppm' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(item({ assessmentId: live, packaging: 'PKG-3', cas: '1234' }), refusedWith(CHECK_VIOLATION));
  // The packaging of the entry must be the packaging of its assessment.
  await assert.rejects(item({ assessmentId: live, packaging: 'PKG-2' }), refusedWith(FOREIGN_KEY_VIOLATION));
  // Positive control: zero is a measurement.
  await item({ assessmentId: live, packaging: 'PKG-3', value: 0, unit: 'ppm' });
});

// ---------------------------------------------------------------------------------------------------------
// 061: Article 25 and Annex V

const classification = ({ packaging = 'PKG-5', cls = 'annex_v_3_horeca_filled_and_consumed_on_premises', features = {}, supersedes = null, tenant = tenantId } = {}) => {
  const id = randomUUID();
  const columns = ['tenant_id', 'id', 'packaging_id', 'format_class', 'stated_on', 'supersedes_id', 'recorded_by', ...Object.keys(features)];
  const values = [tenant, id, packaging, cls, '2026-09-01', supersedes, actorId, ...Object.values(features)];
  return run(`INSERT INTO packaging_format_classifications (${columns.join(', ')}) VALUES (${values.map((_, index) => `$${index + 1}`).join(', ')})`, values).then(() => id);
};

test('061: a classification is append-only, per tenant, replaced once, and may change class but not packaging', async () => {
  await appendOnlyChecks({
    table: 'packaging_format_classifications', view: 'packaging_format_classifications_current', update: `format_class = 'not_listed_in_annex_v'`,
    insert: ({ supersedes = null, tenant = tenantId, packaging = 'PKG-6' }) => classification({ supersedes, tenant, packaging }),
    wrongSupersedes: [{ packaging: 'PKG-7' }], onceIndex: 'packaging_format_classifications_supersedes_once',
  });
  // Positive control: a correction may reclassify, which is the likeliest error to correct.
  const wrong = await classification({ packaging: 'PKG-7', cls: 'annex_v_1_single_use_plastic_grouped' });
  await classification({ packaging: 'PKG-7', cls: 'not_listed_in_annex_v', supersedes: wrong });
});

test('061: the six rows of Annex V and an explicit "none" are accepted; anything else is not', async () => {
  for (const cls of ['annex_v_1_single_use_plastic_grouped', 'annex_v_2_fresh_fruit_vegetables_unprocessed', 'annex_v_3_horeca_filled_and_consumed_on_premises',
    'annex_v_4_horeca_individual_portions', 'annex_v_5_accommodation_individual_booking', 'annex_v_6_very_lightweight_carrier_bag', 'not_listed_in_annex_v']) {
    await classification({ packaging: 'PKG-8', cls });
  }
  await assert.rejects(classification({ packaging: 'PKG-8', cls: 'annex_v_7_something' }), refusedWith(CHECK_VIOLATION));
  assert.equal((await run(`SELECT count(*)::int AS n FROM packaging_format_classifications_current WHERE packaging_id = 'PKG-8'`)).rows[0].n, 7, 'a packaging can fall under several rows');
});

test('061: a feature stays on its Annex V row and the raw numbers are positive', async () => {
  const cases = [
    ['annex_v_1_single_use_plastic_grouped', { grouped_for_convenience_purchase: true, grouped_necessary_for_handling: false }, { wall_thickness_microns: 10 }, 'packaging_format_classifications_row_6_features'],
    ['annex_v_2_fresh_fruit_vegetables_unprocessed', { unprocessed_fresh_fruit_vegetables: true, prepacked_content_mass_g: 800 }, { filled_and_consumed_on_premises: true }, 'packaging_format_classifications_row_3_features'],
    ['annex_v_3_horeca_filled_and_consumed_on_premises', { filled_and_consumed_on_premises: true, horeca_establishment_has_drinking_water: false }, { individual_portion_condiment: true }, 'packaging_format_classifications_row_4_features'],
    ['annex_v_4_horeca_individual_portions', { individual_portion_condiment: true, provided_with_takeaway_ready_food: false, medical_individualised_care_setting: false }, { prepacked_content_mass_g: 800 }, 'packaging_format_classifications_row_2_features'],
    ['annex_v_5_accommodation_individual_booking', { accommodation_individual_booking_only: true }, { grouped_for_convenience_purchase: true }, 'packaging_format_classifications_row_1_features'],
    ['annex_v_6_very_lightweight_carrier_bag', { wall_thickness_microns: 12.5, required_for_hygiene: false, loose_food_wastage_prevention: true }, { accommodation_individual_booking_only: true }, 'packaging_format_classifications_row_5_features'],
  ];
  for (const [cls, own, foreign, constraint] of cases) {
    await classification({ packaging: 'PKG-4', cls, features: own });
    await assert.rejects(classification({ packaging: 'PKG-4', cls, features: foreign }), refusedWith(CHECK_VIOLATION, constraint));
  }
  await assert.rejects(classification({ packaging: 'PKG-4', cls: 'annex_v_2_fresh_fruit_vegetables_unprocessed', features: { prepacked_content_mass_g: 0 } }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(classification({ packaging: 'PKG-4', cls: 'annex_v_6_very_lightweight_carrier_bag', features: { wall_thickness_microns: 0 } }), refusedWith(CHECK_VIOLATION));
  // "none" carries no feature.
  await assert.rejects(classification({ packaging: 'PKG-4', cls: 'not_listed_in_annex_v', features: { required_for_hygiene: true } }), refusedWith(CHECK_VIOLATION));
});

const derogation = ({ packaging = 'PKG-5', market, country = 'DE', kind, row, adopted = null, operator = null, reason = null, material = null, supersedes = null, tenant = tenantId }) => {
  const id = randomUUID();
  return run(`INSERT INTO packaging_format_derogations (tenant_id, id, packaging_id, market_id, country_code, derogation_kind, annex_v_row, instrument_adopted_on, micro_enterprise_operator_id, exemption_reason, restricted_material_description, supersedes_id, recorded_by)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [tenant, id, packaging, market, country, kind, row, adopted, operator, reason, material, supersedes, actorId]).then(() => id);
};

test('061: a derogation is append-only, per tenant, replaced once, and corrected only as the same State and kind', async () => {
  const market = await seedMarket('PKG-1', 'DE');
  await appendOnlyChecks({
    table: 'packaging_format_derogations', view: 'packaging_format_derogations_current', update: 'annex_v_row = 1',
    insert: ({ supersedes = null, tenant = tenantId, kind = 'art_25_2_maintained_restriction', row = 3, reason = null }) => derogation({ packaging: 'PKG-1', market, kind, row, reason, supersedes, tenant }),
    wrongSupersedes: [{ kind: 'annex_v_point_2_exemption', row: 2, reason: 'avoid_oxidation' }], onceIndex: 'packaging_format_derogations_supersedes_once',
  });
});

test('061: each derogation keeps to what the text says: 25(2) before 2025, 25(4) for point 3 with a micro-enterprise, point 2 with a reason', async () => {
  const market = await seedMarket('PKG-2', 'DE');
  // Article 25(2): adopted before 1 January 2025, any Annex V row.
  await derogation({ packaging: 'PKG-2', market, kind: 'art_25_2_maintained_restriction', row: 6, adopted: '2024-12-31', material: 'Paper bags (fictional)' });
  await assert.rejects(derogation({ packaging: 'PKG-2', market, kind: 'art_25_2_maintained_restriction', row: 1, adopted: '2025-01-01' }), refusedWith(CHECK_VIOLATION, 'packaging_format_derogations_25_2_adopted_before_2025'));
  // Article 25(4): point 3 only, and it names the micro-enterprise.
  await derogation({ packaging: 'PKG-2', market, kind: 'art_25_4_micro_enterprise_allowance', row: 3, operator: operators.importer });
  await assert.rejects(derogation({ packaging: 'PKG-2', market, kind: 'art_25_4_micro_enterprise_allowance', row: 4, operator: operators.importer }), refusedWith(CHECK_VIOLATION, 'packaging_format_derogations_row_matches_kind'));
  await assert.rejects(derogation({ packaging: 'PKG-2', market, kind: 'art_25_4_micro_enterprise_allowance', row: 3 }), refusedWith(CHECK_VIOLATION));
  // Annex V point 2: row 2 only, and it names the reason; the reasons are the text's own.
  await derogation({ packaging: 'PKG-2', market, kind: 'annex_v_point_2_exemption', row: 2, reason: 'avoid_water_loss' });
  await derogation({ packaging: 'PKG-2', market, kind: 'annex_v_point_2_exemption', row: 2, reason: 'avoid_microbiological_hazard' });
  await assert.rejects(derogation({ packaging: 'PKG-2', market, kind: 'annex_v_point_2_exemption', row: 2, reason: 'avoid_water_loss' }), refusedWith(UNIQUE_VIOLATION, 'packaging_format_derogations_one_original'));
  await assert.rejects(derogation({ packaging: 'PKG-2', market, kind: 'annex_v_point_2_exemption', row: 3, reason: 'avoid_oxidation' }), refusedWith(CHECK_VIOLATION, 'packaging_format_derogations_row_matches_kind'));
  await assert.rejects(derogation({ packaging: 'PKG-2', market, kind: 'annex_v_point_2_exemption', row: 2 }), refusedWith(CHECK_VIOLATION, 'packaging_format_derogations_point_2_names_reason'));
  await assert.rejects(derogation({ packaging: 'PKG-2', market, kind: 'annex_v_point_2_exemption', row: 2, reason: 'because' }), refusedWith(CHECK_VIOLATION));
  // Fields do not wander between kinds.
  await assert.rejects(derogation({ packaging: 'PKG-2', market, kind: 'art_25_2_maintained_restriction', row: 2, reason: 'avoid_oxidation' }), refusedWith(CHECK_VIOLATION, 'packaging_format_derogations_kind_fields'));
  await assert.rejects(derogation({ packaging: 'PKG-2', market, kind: 'annex_v_point_2_exemption', row: 2, reason: 'avoid_oxidation', adopted: '2020-01-01' }), refusedWith(CHECK_VIOLATION));
});

test('061: the direction of a derogation is generated from its kind and cannot be written', async () => {
  const market = await seedMarket('PKG-3', 'DE');
  const restricts = await derogation({ packaging: 'PKG-3', market, kind: 'art_25_2_maintained_restriction', row: 1 });
  const allows = await derogation({ packaging: 'PKG-3', market, kind: 'art_25_4_micro_enterprise_allowance', row: 3, operator: operators.importer });
  const read = async (id) => (await run('SELECT derogation_effect AS e FROM packaging_format_derogations WHERE id = $1', [id])).rows[0].e;
  assert.equal(await read(restricts), 'national_restriction');
  assert.equal(await read(allows), 'placing_on_market_permitted');
  await assert.rejects(run(
    `INSERT INTO packaging_format_derogations (tenant_id, id, packaging_id, market_id, country_code, derogation_kind, derogation_effect, annex_v_row, recorded_by)
     VALUES ($1,$2,'PKG-3',$3,'DE','art_25_2_maintained_restriction','placing_on_market_permitted',1,$4)`, [tenantId, randomUUID(), market, actorId]), refusedWith(GENERATED_ALWAYS));
});

test('061: a derogation hangs from a market of the same packaging and country, and a micro-enterprise of the same tenant', async () => {
  const market = await seedMarket('PKG-4', 'DE');
  await assert.rejects(derogation({ packaging: 'PKG-4', market, country: 'FR', kind: 'art_25_2_maintained_restriction', row: 1 }), refusedWith(FOREIGN_KEY_VIOLATION));
  await assert.rejects(derogation({ packaging: 'PKG-8', market, kind: 'art_25_2_maintained_restriction', row: 1 }), refusedWith(FOREIGN_KEY_VIOLATION));
  await assert.rejects(derogation({ packaging: 'PKG-4', market: randomUUID(), kind: 'art_25_2_maintained_restriction', row: 1 }), refusedWith(FOREIGN_KEY_VIOLATION));
  await assert.rejects(derogation({ packaging: 'PKG-4', market, kind: 'art_25_4_micro_enterprise_allowance', row: 3, operator: operators.foreign }), refusedWith(FOREIGN_KEY_VIOLATION));
  await derogation({ packaging: 'PKG-4', market, kind: 'art_25_2_maintained_restriction', row: 1 });
});

// ---------------------------------------------------------------------------------------------------------
// Demonstration reset compatibility: deleting a packaging removes every row of these registers.

test('deleting a packaging, as the demonstration reset does, removes its rows in all five migrations', async () => {
  const id = 'RESET-PKG';
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,$2,'sales','DE','SUP')`, [tenantId, id]);
  const market = await seedMarket(id, 'DE');
  const assessmentId = await assessment({ packaging: id });
  await item({ assessmentId, packaging: id });
  await deemed({ packaging: id });
  await custody({ packaging: id, reusability: 'reusable' });
  await declaration({ packaging: id });
  await condition({ packaging: id });
  await epr({ packaging: id, market });
  await classification({ packaging: id });
  await derogation({ packaging: id, market, kind: 'art_25_2_maintained_restriction', row: 1 });
  const tables = ['deemed_manufacturer_facts', 'packaging_chain_of_custody', 'packaging_reuse_declarations', 'packaging_reuse_conditions', 'packaging_epr_references',
    'substances_of_concern_assessments', 'substances_of_concern_assessment_items', 'packaging_format_classifications', 'packaging_format_derogations', 'packaging_markets'];
  for (const table of tables) {
    assert.equal((await admin(`SELECT count(*)::int AS n FROM ${table} WHERE packaging_id = $1`, [id])).rows[0].n, 1, `${table} holds the row before the delete`);
  }
  await admin('DELETE FROM packaging WHERE tenant_id = $1 AND id = $2', [tenantId, id]);
  for (const table of tables) {
    assert.equal((await admin(`SELECT count(*)::int AS n FROM ${table} WHERE packaging_id = $1`, [id])).rows[0].n, 0, `${table} still holds the row after the delete`);
  }
});
