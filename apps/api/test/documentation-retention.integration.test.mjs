// Migrations 053, 054 and 055: the retention period of the technical documentation (Article 15(3)), the verifications
// of importers and distributors (Articles 18(2) and 19(2)) and the packaging change log (Article 15(4)).
//
// These are schema tests: they talk to the database directly, as the runtime role where the claim is about what the
// runtime role can do, and as the owner where the claim is about the data model itself. Every refusal has a positive
// control next to it, because a test that only sees an error cannot tell a working constraint from a broken insert.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createPool, migrate, withTenantTransaction } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';

let database;
let pool;
let tenantId;
let actorId;
let otherTenantId;
const operators = {};

const CHECK_VIOLATION = '23514';
const GENERATED_ALWAYS = '428C9';
const INSUFFICIENT_PRIVILEGE = '42501';
const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

const asTenant = (operation) => withTenantTransaction(pool, { tenantId, actorId }, operation);

// Rejects with a PostgreSQL error carrying the given SQLSTATE and, when given, naming the given constraint.
const refusedWith = (code, constraint) => (error) => {
  assert.equal(error.code, code, `expected SQLSTATE ${code}, got ${error.code}: ${error.message}`);
  if (constraint) assert.equal(error.constraint, constraint, `expected constraint ${constraint}, got ${error.constraint}`);
  return true;
};

async function seedOperator(tenant, name, roles) {
  const id = randomUUID();
  await database.admin.query(`INSERT INTO economic_operators (tenant_id, id, legal_name, address_line, postal_code, city, country_code, created_by)
     VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin','DE',$4)`, [tenant, id, name, actorId]);
  for (const role of roles) {
    await database.admin.query('INSERT INTO economic_operator_roles (tenant_id, operator_id, role, assigned_by) VALUES ($1,$2,$3,$4)', [tenant, id, role, actorId]);
  }
  return id;
}

async function seedDocumentation(packagingId, { reusability = null, placedOn = null, version = 1 } = {}) {
  const id = randomUUID();
  await database.admin.query(
    `INSERT INTO technical_documentation (tenant_id, id, packaging_id, version, manufacturer_operator_id, reusability, placed_on_market_on, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [tenantId, id, packagingId, version, operators.manufacturer, reusability, placedOn, actorId],
  );
  return id;
}

const retainUntil = async (id) => (await database.admin.query(`SELECT to_char(retain_until, 'YYYY-MM-DD') AS d FROM technical_documentation WHERE id = $1`, [id])).rows[0].d;

before(async () => {
  database = await startTestDatabase('api-documentation-retention');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  tenantId = randomUUID();
  otherTenantId = randomUUID();
  actorId = randomUUID();
  for (const [id, slug] of [[tenantId, 'retention'], [otherTenantId, 'retention-other']]) {
    await database.admin.query('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [id, `${slug}-${randomUUID().slice(0, 8)}`, `${slug} (fictional)`, 'Synthetic.']);
    await database.admin.query(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'SUP','Supplier')`, [id]);
  }
  for (const id of ['PKG-1', 'PKG-2', 'PKG-3']) {
    await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,$2,'sales','DE','SUP')`, [tenantId, id]);
  }
  await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'OTHER-PKG','Other','sales','DE','SUP')`, [otherTenantId]);
  operators.manufacturer = await seedOperator(tenantId, 'Fictional Manufacturer GmbH', ['manufacturer']);
  operators.importer = await seedOperator(tenantId, 'Fictional Importer BV', ['importer']);
  operators.distributor = await seedOperator(tenantId, 'Fictional Distributor SA', ['distributor']);
  operators.both = await seedOperator(tenantId, 'Fictional Importer and Distributor Sp. z o.o.', ['importer', 'distributor']);
  operators.foreign = await seedOperator(otherTenantId, 'Other Tenant Importer', ['importer']);
});

after(async () => {
  await pool?.end();
  await database?.stop();
});

// ---------------------------------------------------------------------------------------------------------
// 053: retention period, Article 15(3)

test('retain_until is 5 years for single-use and 10 years for reusable packaging, counted from placing on the market', async () => {
  assert.equal(await retainUntil(await seedDocumentation('PKG-1', { reusability: 'single_use', placedOn: '2026-03-15', version: 1 })), '2031-03-15');
  assert.equal(await retainUntil(await seedDocumentation('PKG-1', { reusability: 'reusable', placedOn: '2026-03-15', version: 2 })), '2036-03-15');
  // 29 February plus whole years lands on 28 February of a non-leap year; the period is calendar years.
  assert.equal(await retainUntil(await seedDocumentation('PKG-1', { reusability: 'single_use', placedOn: '2028-02-29', version: 3 })), '2033-02-28');
});

test('a missing fact gives NULL and never a default period', async () => {
  assert.equal(await retainUntil(await seedDocumentation('PKG-2', { reusability: null, placedOn: '2026-03-15', version: 1 })), null, 'no reusability statement');
  assert.equal(await retainUntil(await seedDocumentation('PKG-2', { reusability: 'reusable', placedOn: null, version: 2 })), null, 'no date of placing on the market');
  assert.equal(await retainUntil(await seedDocumentation('PKG-2', { version: 3 })), null, 'neither fact');
});

test('negative control: a caller cannot write its own retain_until, as the runtime role or as the owner', async () => {
  const insert = `INSERT INTO technical_documentation (tenant_id, id, packaging_id, version, manufacturer_operator_id, reusability, placed_on_market_on, retain_until, recorded_by)
                  VALUES ($1,$2,'PKG-3',1,$3,'single_use','2026-03-15','2099-01-01',$4)`;
  const values = () => [tenantId, randomUUID(), operators.manufacturer, actorId];
  await assert.rejects(asTenant((client) => client.query(insert, values())), refusedWith(GENERATED_ALWAYS));
  await assert.rejects(database.admin.query(insert, values()), refusedWith(GENERATED_ALWAYS));
  // Positive control: the same row without the forged column is accepted, so the refusal above is about that column.
  const accepted = await asTenant((client) => client.query(
    `INSERT INTO technical_documentation (tenant_id, id, packaging_id, version, manufacturer_operator_id, reusability, placed_on_market_on, recorded_by)
     VALUES ($1,$2,'PKG-3',1,$3,'single_use','2026-03-15',$4) RETURNING to_char(retain_until, 'YYYY-MM-DD') AS d`,
    values(),
  ));
  assert.equal(accepted.rows[0].d, '2031-03-15');
});

test('negative control: the runtime role cannot update the column or the row', async () => {
  const id = await seedDocumentation('PKG-3', { reusability: 'single_use', placedOn: '2026-03-15', version: 2 });
  // A generated column is refused while the statement is analysed, before privileges are looked at; the next line proves the privilege.
  await assert.rejects(asTenant((client) => client.query(`UPDATE technical_documentation SET retain_until = DATE '2099-01-01' WHERE id = $1`, [id])), refusedWith('428C9'));
  await assert.rejects(asTenant((client) => client.query(`UPDATE technical_documentation SET placed_on_market_on = DATE '2000-01-01' WHERE id = $1`, [id])), refusedWith(INSUFFICIENT_PRIVILEGE));
  assert.equal(await retainUntil(id), '2031-03-15', 'the stored period is unchanged');
});

test('the column is a stored generated column and cites Article 15(3)', async () => {
  const column = (await database.admin.query(
    `SELECT a.attgenerated, col_description(a.attrelid, a.attnum) AS comment FROM pg_attribute a
      WHERE a.attrelid = 'technical_documentation'::regclass AND a.attname = 'retain_until'`)).rows[0];
  assert.equal(column.attgenerated, 's');
  assert.match(column.comment, /Article 15\(3\)/);
});

// ---------------------------------------------------------------------------------------------------------
// 054: operator verifications, Articles 18(2) and 19(2)

const IMPORTER_KINDS = ['art_18_2_a_assessment_and_documentation', 'art_18_2_b_labelling', 'art_18_2_c_accompanying_documents', 'art_18_2_d_manufacturer_marking'];
const DISTRIBUTOR_KINDS = ['art_19_2_a_producer_registered', 'art_19_2_b_labelling', 'art_19_2_c_manufacturer_and_importer_marking'];

async function recordVerification({ operatorId, role, kind, packagingId = 'PKG-1', outcome = 'confirmed', supersedes = null, as = asTenant, id = randomUUID() }) {
  await as((client) => client.query(
    `INSERT INTO operator_verifications (tenant_id, id, packaging_id, operator_id, operator_role, verification_kind, verified_on, outcome, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,DATE '2026-04-01',$7,$8,$9)`,
    [tenantId, id, packagingId, operatorId, role, kind, outcome, supersedes, actorId],
  ));
  return id;
}

test('every item of Article 18(2) is accepted for an importer and every item of Article 19(2) for a distributor', async () => {
  for (const kind of IMPORTER_KINDS) await recordVerification({ operatorId: operators.importer, role: 'importer', kind, packagingId: 'PKG-1' });
  for (const kind of DISTRIBUTOR_KINDS) await recordVerification({ operatorId: operators.distributor, role: 'distributor', kind, packagingId: 'PKG-1' });
  const stored = await database.admin.query(`SELECT count(*)::int AS n FROM operator_verifications WHERE packaging_id = 'PKG-1' AND tenant_id = $1`, [tenantId]);
  assert.equal(stored.rows[0].n, 7);
});

test('negative control: a distributor verification of an importer kind is refused by the CHECK, and the reverse', async () => {
  await assert.rejects(
    recordVerification({ operatorId: operators.distributor, role: 'distributor', kind: 'art_18_2_a_assessment_and_documentation', packagingId: 'PKG-2' }),
    refusedWith(CHECK_VIOLATION, 'operator_verifications_kind_matches_role'),
  );
  await assert.rejects(
    recordVerification({ operatorId: operators.importer, role: 'importer', kind: 'art_19_2_a_producer_registered', packagingId: 'PKG-2' }),
    refusedWith(CHECK_VIOLATION, 'operator_verifications_kind_matches_role'),
  );
  // Every cross pairing, not only the two above.
  for (const kind of IMPORTER_KINDS) {
    await assert.rejects(recordVerification({ operatorId: operators.both, role: 'distributor', kind, packagingId: 'PKG-2' }), refusedWith(CHECK_VIOLATION, 'operator_verifications_kind_matches_role'));
  }
  for (const kind of DISTRIBUTOR_KINDS) {
    await assert.rejects(recordVerification({ operatorId: operators.both, role: 'importer', kind, packagingId: 'PKG-2' }), refusedWith(CHECK_VIOLATION, 'operator_verifications_kind_matches_role'));
  }
  // Positive control: the same operator holding both roles is accepted when the kind matches the role it acts in.
  await recordVerification({ operatorId: operators.both, role: 'importer', kind: 'art_18_2_b_labelling', packagingId: 'PKG-2' });
  await recordVerification({ operatorId: operators.both, role: 'distributor', kind: 'art_19_2_b_labelling', packagingId: 'PKG-2' });
});

test('negative control: an unknown kind, an unknown role and an unknown outcome are refused', async () => {
  await assert.rejects(recordVerification({ operatorId: operators.importer, role: 'importer', kind: 'art_18_2_e_something', packagingId: 'PKG-2' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(recordVerification({ operatorId: operators.manufacturer, role: 'manufacturer', kind: 'art_18_2_b_labelling', packagingId: 'PKG-2' }), refusedWith(CHECK_VIOLATION));
  await assert.rejects(recordVerification({ operatorId: operators.importer, role: 'importer', kind: 'art_18_2_b_labelling', outcome: 'not_done', packagingId: 'PKG-2' }), refusedWith(CHECK_VIOLATION));
});

test('the party must hold the role it is recorded under, and must belong to the same tenant', async () => {
  // The distributor holds no importer role.
  await assert.rejects(recordVerification({ operatorId: operators.distributor, role: 'importer', kind: 'art_18_2_b_labelling', packagingId: 'PKG-3' }), refusedWith(FOREIGN_KEY_VIOLATION));
  // An operator of another tenant is invisible to the foreign key's tenant column.
  await assert.rejects(recordVerification({ operatorId: operators.foreign, role: 'importer', kind: 'art_18_2_b_labelling', packagingId: 'PKG-3' }), refusedWith(FOREIGN_KEY_VIOLATION));
});

test('a correction replaces a verification once, and only one of the same packaging, operator and kind', async () => {
  const original = await recordVerification({ operatorId: operators.importer, role: 'importer', kind: 'art_18_2_c_accompanying_documents', packagingId: 'PKG-3', outcome: 'not_confirmed' });
  const correction = await recordVerification({ operatorId: operators.importer, role: 'importer', kind: 'art_18_2_c_accompanying_documents', packagingId: 'PKG-3', outcome: 'confirmed', supersedes: original });
  // Replaced twice.
  await assert.rejects(
    recordVerification({ operatorId: operators.importer, role: 'importer', kind: 'art_18_2_c_accompanying_documents', packagingId: 'PKG-3', supersedes: original }),
    refusedWith(UNIQUE_VIOLATION, 'operator_verifications_supersedes_once'),
  );
  // A correction of another kind, another packaging or another operator is not a correction of this record.
  await assert.rejects(recordVerification({ operatorId: operators.importer, role: 'importer', kind: 'art_18_2_b_labelling', packagingId: 'PKG-3', supersedes: correction }), refusedWith(FOREIGN_KEY_VIOLATION));
  await assert.rejects(recordVerification({ operatorId: operators.importer, role: 'importer', kind: 'art_18_2_c_accompanying_documents', packagingId: 'PKG-2', supersedes: correction }), refusedWith(FOREIGN_KEY_VIOLATION));
  await assert.rejects(recordVerification({ operatorId: operators.both, role: 'importer', kind: 'art_18_2_c_accompanying_documents', packagingId: 'PKG-3', supersedes: correction }), refusedWith(FOREIGN_KEY_VIOLATION));
  const current = await asTenant((client) => client.query(
    `SELECT id, outcome FROM operator_verifications_current WHERE packaging_id = 'PKG-3' AND operator_id = $1 AND verification_kind = 'art_18_2_c_accompanying_documents'`, [operators.importer]));
  assert.deepEqual(current.rows.map((row) => [row.id, row.outcome]), [[correction, 'confirmed']]);
});

test('operator_verifications is append-only for the runtime role and isolated by tenant', async () => {
  const id = await recordVerification({ operatorId: operators.importer, role: 'importer', kind: 'art_18_2_d_manufacturer_marking', packagingId: 'PKG-3' });
  await assert.rejects(asTenant((client) => client.query(`UPDATE operator_verifications SET outcome = 'not_confirmed' WHERE id = $1`, [id])), refusedWith(INSUFFICIENT_PRIVILEGE));
  await assert.rejects(asTenant((client) => client.query(`DELETE FROM operator_verifications WHERE id = $1`, [id])), refusedWith(INSUFFICIENT_PRIVILEGE));
  const seenByOther = await withTenantTransaction(pool, { tenantId: otherTenantId, actorId }, (client) => client.query('SELECT count(*)::int AS n FROM operator_verifications'));
  assert.equal(seenByOther.rows[0].n, 0, 'another tenant sees no verification');
  const seenByOwner = await asTenant((client) => client.query('SELECT count(*)::int AS n FROM operator_verifications WHERE id = $1', [id]));
  assert.equal(seenByOwner.rows[0].n, 1, 'positive control: the owning tenant sees it');
});

// ---------------------------------------------------------------------------------------------------------
// 055: packaging change log, Article 15(4)

async function recordChange({ kind = 'design', mayBeAffected, required, assessmentId = null, packagingId = 'PKG-1', supersedes = null, id = randomUUID(), as = asTenant }) {
  await as((client) => client.query(
    `INSERT INTO packaging_change_log (tenant_id, id, packaging_id, changed_at, change_kind, change_description, conformity_may_be_affected, reassessment_required, reassessment_assessment_id, supersedes_id, recorded_by)
     VALUES ($1,$2,$3,DATE '2026-05-01',$4,'A change (fictional)',$5,$6,$7,$8,$9)`,
    [tenantId, id, packagingId, kind, mayBeAffected, required, assessmentId, supersedes, actorId],
  ));
  return id;
}

test('all five kinds of change named in Article 15(4) are accepted', async () => {
  for (const kind of ['design', 'characteristics', 'harmonised_standard', 'common_specification', 'other_technical_specification']) {
    await recordChange({ kind, mayBeAffected: false, required: false });
  }
  await assert.rejects(recordChange({ kind: 'price', mayBeAffected: false, required: false }), refusedWith(CHECK_VIOLATION));
});

test('a finding that conformity could be affected requires a re-assessment; the reverse is open', async () => {
  // Negative control: affected but no re-assessment required.
  await assert.rejects(recordChange({ mayBeAffected: true, required: false }), refusedWith(CHECK_VIOLATION, 'packaging_change_log_reassessment_follows_finding'));
  // Positive controls: the consistent states.
  await recordChange({ mayBeAffected: true, required: true });
  await recordChange({ mayBeAffected: false, required: false });
  // Not affected, yet the manufacturer re-assesses anyway: the text does not forbid it.
  await recordChange({ mayBeAffected: false, required: true });
});

test('a re-assessment cannot be linked where none is required', async () => {
  await assert.rejects(
    recordChange({ mayBeAffected: false, required: false, assessmentId: randomUUID() }),
    refusedWith(CHECK_VIOLATION, 'packaging_change_log_link_needs_requirement'),
  );
  // Required, but the assessment does not exist: refused by the foreign key, not accepted as a dangling link.
  await assert.rejects(recordChange({ mayBeAffected: true, required: true, assessmentId: randomUUID() }), refusedWith(FOREIGN_KEY_VIOLATION));
});

test('the finding and the requirement have no default: an insert that omits them is refused', async () => {
  await assert.rejects(
    asTenant((client) => client.query(
      `INSERT INTO packaging_change_log (tenant_id, id, packaging_id, changed_at, change_kind, change_description, recorded_by)
       VALUES ($1,$2,'PKG-1',DATE '2026-05-01','design','No finding stated',$3)`, [tenantId, randomUUID(), actorId])),
    (error) => { assert.equal(error.code, '23502'); return true; },
  );
});

test('a correction links the re-assessment without rewriting the first entry, once, for the same packaging', async () => {
  const original = await recordChange({ mayBeAffected: true, required: true, packagingId: 'PKG-2' });
  const correction = await recordChange({ mayBeAffected: true, required: true, packagingId: 'PKG-2', supersedes: original });
  await assert.rejects(recordChange({ mayBeAffected: true, required: true, packagingId: 'PKG-2', supersedes: original }), refusedWith(UNIQUE_VIOLATION, 'packaging_change_log_supersedes_once'));
  await assert.rejects(recordChange({ mayBeAffected: true, required: true, packagingId: 'PKG-3', supersedes: correction }), refusedWith(FOREIGN_KEY_VIOLATION));
  const current = await asTenant((client) => client.query(`SELECT id FROM packaging_change_log_current WHERE packaging_id = 'PKG-2'`));
  assert.deepEqual(current.rows.map((row) => row.id), [correction]);
});

test('packaging_change_log is append-only for the runtime role and isolated by tenant', async () => {
  const id = await recordChange({ mayBeAffected: false, required: false, packagingId: 'PKG-3' });
  await assert.rejects(asTenant((client) => client.query(`UPDATE packaging_change_log SET conformity_may_be_affected = true WHERE id = $1`, [id])), refusedWith(INSUFFICIENT_PRIVILEGE));
  await assert.rejects(asTenant((client) => client.query(`DELETE FROM packaging_change_log WHERE id = $1`, [id])), refusedWith(INSUFFICIENT_PRIVILEGE));
  const seenByOther = await withTenantTransaction(pool, { tenantId: otherTenantId, actorId }, (client) => client.query('SELECT count(*)::int AS n FROM packaging_change_log'));
  assert.equal(seenByOther.rows[0].n, 0);
  const seenByOwner = await asTenant((client) => client.query('SELECT count(*)::int AS n FROM packaging_change_log WHERE id = $1', [id]));
  assert.equal(seenByOwner.rows[0].n, 1);
});

test('every new table forces row-level security and grants the runtime role SELECT and INSERT only', async () => {
  for (const table of ['operator_verifications', 'packaging_change_log']) {
    const flags = (await database.admin.query('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1', [table])).rows[0];
    assert.deepEqual([flags.relrowsecurity, flags.relforcerowsecurity], [true, true], `${table} must enable and force row-level security`);
    const held = (await database.admin.query(
      `SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) AS held FROM information_schema.table_privileges WHERE grantee = 'openppwr_app' AND table_name = $1`, [table])).rows[0].held;
    assert.equal(held, 'INSERT,SELECT', `${table}: the runtime role holds ${held}`);
    const publicRead = (await database.admin.query(`SELECT has_table_privilege('public', $1, 'SELECT') AS ok`, [table])).rows[0].ok;
    assert.equal(publicRead, false, `PUBLIC must not read ${table}`);
  }
});

test('Articles 15(3) and 18(7): the runtime role cannot delete the documentation or the declaration before the end of the retention period (a control, not a rule)', async () => {
  const id = await seedDocumentation('PKG-3', { reusability: 'reusable', placedOn: '2026-03-15', version: 3 });
  await assert.rejects(asTenant((client) => client.query(`DELETE FROM technical_documentation WHERE id = $1`, [id])), refusedWith(INSUFFICIENT_PRIVILEGE));
  await assert.rejects(asTenant((client) => client.query(`DELETE FROM eu_declarations_of_conformity WHERE tenant_id = $1`, [tenantId])), refusedWith(INSUFFICIENT_PRIVILEGE));
  await assert.rejects(asTenant((client) => client.query(`TRUNCATE technical_documentation`)), refusedWith(INSUFFICIENT_PRIVILEGE));
  // Control: the row is still there, so the refusals above are not an empty table answering nothing.
  assert.equal(await retainUntil(id), '2036-03-15');
  assert.equal((await database.admin.query(`SELECT has_table_privilege('openppwr_app', 'technical_documentation', 'DELETE') AS d`)).rows[0].d, false);
});
