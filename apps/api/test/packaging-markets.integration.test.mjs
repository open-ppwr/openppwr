// Packaging markets (migration 056): the Member States in which one packaging is made available.
//
// The claims worth proving are the ones a schema cannot make by being read:
//
//   1. The migration copies `packaging.country` into one market row per packaging, and the copy states nothing
//      more than the country. This is the backward-compatibility condition of the whole change, so it is tested
//      on a database that holds packaging BEFORE the migration runs, not on an empty one where the copy is
//      vacuously complete.
//   2. The runtime role can read and add a market and can neither change nor remove one. A record of where a
//      packaging was on the market is only evidence if it cannot be rewritten.
//   3. There is never more than one active row for a packaging and a country, and that is the database's rule,
//      not the handler's: a second original, a second replacement of the same row, a replacement aimed at
//      another country's row and a row for another tenant's packaging are each refused, and the legitimate
//      path (withdraw, then re-enter) is accepted, so the refusals are not just a table that rejects everything.
//
// Written without a database in the authoring session; it runs with the rest of `npm run test:integration`.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, tokenHash, withTenantTransaction } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';

const MIGRATION = '056_packaging_markets.sql';
const migrationPath = resolve(import.meta.dirname, '..', '..', '..', 'packages', 'database', 'migrations', MIGRATION);

let database;
let pool;
let tenantId;
let actorId;
let otherTenantId;
let rowsBeforeMigration;

const tenant = (id, label) => database.admin.query(
  'INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [id, `${label}-${randomUUID().slice(0, 8)}`, `${label} (fictional)`, 'Synthetic.'],
);

const asApp = (operation, id = tenantId) => withTenantTransaction(pool, { tenantId: id, actorId }, operation);

// The first statement the runtime role may run in a failing case. Each failure is its own transaction, so one
// refusal never poisons the next case.
async function refused(statement, params, code, message) {
  await assert.rejects(asApp((client) => client.query(statement, params)), (error) => error.code === code, message ?? `expected ${code} for: ${statement}`);
}

const insertMarket = (client, { packagingId, country, id = randomUUID(), supersedes = null, firstOn = null, withdrawnOn = null, role = null, origin = 'recorded', by = actorId, forTenant = tenantId }) => client.query(
  `INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, market_role, first_made_available_on, withdrawn_on, origin, supersedes_id, recorded_by)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
  [forTenant, id, packagingId, country, role, firstOn, withdrawnOn, origin, supersedes, by],
);

before(async () => {
  database = await startTestDatabase('api-packaging-markets');
  // Mark 056 as applied so that `migrate` stops short of it: the packaging below must exist BEFORE the
  // migration runs, which is the only situation in which the copy means anything.
  await database.admin.query('CREATE TABLE IF NOT EXISTS openppwr_schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  // The later ones too: migration 059 references the table this one creates.
  const held = (await readdir(resolve(migrationPath, '..'))).filter((name) => name.endsWith('.sql') && name >= MIGRATION);
  await database.admin.query('INSERT INTO openppwr_schema_migrations (name) SELECT unnest($1::text[])', [held]);
  await migrate(database.adminUrl);
  assert.equal((await database.admin.query(`SELECT to_regclass('packaging_markets') AS t`)).rows[0].t, null, 'the table must not exist before the migration under test');

  tenantId = randomUUID();
  otherTenantId = randomUUID();
  actorId = randomUUID();
  await tenant(tenantId, 'markets');
  await tenant(otherTenantId, 'markets-other');
  await database.admin.query(
    `INSERT INTO identities (tenant_id,id,display_name,role,supplier_id,token_hash) VALUES ($1,$2,'markets editor','packaging_editor',NULL,$3)`,
    [tenantId, actorId, tokenHash(`markets-${randomUUID()}`)],
  );
  for (const id of [tenantId, otherTenantId]) await database.admin.query(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'SUP-1','Fictional supplier')`, [id]);
  const seeded = [
    [tenantId, 'PKG-PL', 'PL'], [tenantId, 'PKG-DE', 'DE'], [tenantId, 'PKG-FR', 'FR'], [tenantId, 'PKG-MULTI', 'PL'],
    [otherTenantId, 'PKG-OTHER', 'FR'],
  ];
  for (const [id, packagingId, country] of seeded) {
    await database.admin.query(
      `INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,$2,'sales',$3,'SUP-1')`, [id, packagingId, country],
    );
  }
  rowsBeforeMigration = seeded.length;

  // The migration under test, applied the way `migrate` applies it: one multi-statement query that carries its own transaction.
  await database.admin.query(await readFile(migrationPath, 'utf8'));
  await database.admin.query('INSERT INTO openppwr_schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING', [MIGRATION]);
  pool = createPool(database.runtimeUrl);
});

after(async () => {
  await pool?.end();
  await database?.stop();
});

// ---------------------------------------------------------------------------------------------------
// 1. The copy

test('the migration copies every packaging country into exactly one market row, and states nothing more', async () => {
  const markets = (await database.admin.query(
    `SELECT m.tenant_id, m.packaging_id, m.country_code, m.market_role, m.first_made_available_on, m.withdrawn_on, m.origin, m.supersedes_id, m.recorded_by,
            p.country AS packaging_country
       FROM packaging_markets m JOIN packaging p ON p.tenant_id = m.tenant_id AND p.id = m.packaging_id
      ORDER BY m.tenant_id, m.packaging_id`,
  )).rows;
  assert.equal(markets.length, rowsBeforeMigration, 'one market row per packaging, counted from the seeded rows and not from the table under test');
  assert.equal((await database.admin.query('SELECT count(*)::int AS n FROM packaging')).rows[0].n, rowsBeforeMigration);
  for (const row of markets) {
    assert.equal(row.country_code, row.packaging_country, `${row.packaging_id}: the market is the packaging's own country`);
    assert.equal(row.origin, 'backfilled_from_packaging_country');
    assert.deepEqual([row.market_role, row.first_made_available_on, row.withdrawn_on, row.supersedes_id, row.recorded_by], [null, null, null, null, null],
      `${row.packaging_id}: the copy must not invent a role, a date or an author`);
  }
  // packaging.country is untouched.
  const countries = (await database.admin.query(`SELECT id, country FROM packaging WHERE tenant_id = $1 ORDER BY id`, [tenantId])).rows.map((row) => `${row.id}:${row.country}`);
  assert.deepEqual(countries, ['PKG-DE:DE', 'PKG-FR:FR', 'PKG-MULTI:PL', 'PKG-PL:PL']);
});

test('negative control: the migration refuses to run while a packaging country is not two capital letters', async () => {
  // The guard is the first statement of the migration, so on a database that already holds the table it fires
  // before anything else would, and the message tells it apart from the "already exists" error a missing guard
  // would produce further down. The row is inserted by the administrator because the import path validated the
  // country but the database never did.
  await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'PKG-BAD','PKG-BAD','sales','pl','SUP-1')`, [otherTenantId]);
  // A dedicated connection: the migration carries its own BEGIN, and after a failure the session is left in an
  // aborted transaction that a pooled connection would hand to the next caller.
  const client = await database.admin.connect();
  try {
    await assert.rejects(client.query(await readFile(migrationPath, 'utf8')), /not two capital letters/u);
    await client.query('ROLLBACK');
  } finally {
    client.release();
    await database.admin.query(`DELETE FROM packaging WHERE tenant_id = $1 AND id = 'PKG-BAD'`, [otherTenantId]);
  }
  // Positive control: with the row gone the same SQL no longer trips the guard (it then fails on the existing table).
  const second = await database.admin.connect();
  try {
    await assert.rejects(second.query(await readFile(migrationPath, 'utf8')), (error) => !/not two capital letters/u.test(error.message));
    await second.query('ROLLBACK');
  } finally {
    second.release();
  }
});

// ---------------------------------------------------------------------------------------------------
// 2. The privilege boundary

test('the table forces row-level security and the runtime role can only read and insert', async () => {
  const flags = (await database.admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'packaging_markets'`)).rows[0];
  assert.deepEqual([flags.relrowsecurity, flags.relforcerowsecurity], [true, true]);
  assert.equal((await database.admin.query(`SELECT 1 FROM pg_policies WHERE tablename = 'packaging_markets' AND policyname = 'tenant_isolation'`)).rowCount, 1);
  const held = (await database.admin.query(
    `SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) AS held FROM information_schema.table_privileges WHERE grantee = 'openppwr_app' AND table_name = 'packaging_markets'`,
  )).rows[0].held;
  assert.equal(held, 'INSERT,SELECT');
  assert.equal((await database.admin.query(`SELECT has_any_column_privilege('openppwr_app', 'packaging_markets', 'UPDATE') AS ok`)).rows[0].ok, false, 'no column-level UPDATE either');
  for (const principal of ['openppwr_worker', 'openppwr_auth', 'openppwr_maintenance', 'openppwr_rotation']) {
    assert.equal((await database.admin.query('SELECT has_table_privilege($1, $2, $3) AS ok', [principal, 'packaging_markets', 'SELECT'])).rows[0].ok, false, `${principal} must not read packaging_markets`);
  }
});

test('the runtime role cannot change or remove a market row, and can read and add one (positive control)', async () => {
  // Positive control first: the refusals below mean something only if the same role can do the permitted things.
  const added = await asApp((client) => insertMarket(client, { packagingId: 'PKG-PL', country: 'CZ', role: 'subsequent_market', firstOn: '2026-03-01' }));
  const id = added.rows[0].id;
  const read = await asApp((client) => client.query('SELECT country_code FROM packaging_markets_current WHERE id = $1', [id]));
  assert.equal(read.rowCount, 1);

  for (const statement of [
    `UPDATE packaging_markets SET withdrawn_on = DATE '2026-06-01' WHERE id = $1`,
    `UPDATE packaging_markets SET country_code = 'SK' WHERE id = $1`,
    `DELETE FROM packaging_markets WHERE id = $1`,
  ]) {
    await refused(statement, [id], '42501', `expected permission denied for: ${statement}`);
  }
  await refused('TRUNCATE packaging_markets', [], '42501');
  const unchanged = (await database.admin.query('SELECT country_code, withdrawn_on FROM packaging_markets WHERE id = $1', [id])).rows[0];
  assert.deepEqual([unchanged.country_code, unchanged.withdrawn_on], ['CZ', null], 'the refused statements changed nothing');
});

test('a market of another tenant is invisible, and a row cannot be written into or aimed at another tenant', async () => {
  const seenByOther = (await asApp((client) => client.query('SELECT packaging_id FROM packaging_markets'), otherTenantId)).rows.map((row) => row.packaging_id);
  assert.deepEqual(seenByOther, ['PKG-OTHER'], 'tenant B sees its own market and none of tenant A');
  // Writing a row that names the other tenant: refused by the row-level security check.
  await assert.rejects(asApp((client) => insertMarket(client, { packagingId: 'PKG-OTHER', country: 'DE', forTenant: otherTenantId })), (error) => error.code === '42501', 'row-level security must refuse a row of another tenant');
  // Aiming a row of this tenant at the other tenant's packaging: there is no such packaging in this tenant.
  await assert.rejects(asApp((client) => insertMarket(client, { packagingId: 'PKG-OTHER', country: 'DE' })), (error) => error.code === '23503', 'the packaging key is composite with the tenant');
});

// ---------------------------------------------------------------------------------------------------
// 3. One active row per packaging and country

test('negative: a second active row for the same packaging and country is refused', async () => {
  // PKG-DE already has its copied row for DE: a second ORIGINAL for the same pair is the duplicate.
  await assert.rejects(asApp((client) => insertMarket(client, { packagingId: 'PKG-DE', country: 'DE' })),
    (error) => error.code === '23505' && error.constraint === 'packaging_markets_one_original_per_market', 'a second original for packaging and country');
  // The same through the administrator, so the rule is the database's and not a property of the runtime role.
  await assert.rejects(insertMarket(database.admin, { packagingId: 'PKG-DE', country: 'DE' }), (error) => error.code === '23505');
  // Positive control: the same packaging in a different country, and a different packaging in the same country, are fine.
  await asApp((client) => insertMarket(client, { packagingId: 'PKG-DE', country: 'NL' }));
  await asApp((client) => insertMarket(client, { packagingId: 'PKG-FR', country: 'DE' }));
  const count = (await database.admin.query(`SELECT count(*)::int AS n FROM packaging_markets_current WHERE tenant_id = $1 AND packaging_id = 'PKG-DE'`, [tenantId])).rows[0].n;
  assert.equal(count, 2, 'DE (copied) and NL (added)');
});

test('negative: a row cannot be replaced twice, and a replacement cannot be aimed at another packaging or another country', async () => {
  const original = (await database.admin.query(`SELECT id FROM packaging_markets WHERE tenant_id = $1 AND packaging_id = 'PKG-FR' AND country_code = 'FR'`, [tenantId])).rows[0].id;
  // Positive control: the first correction is accepted.
  const first = (await asApp((client) => insertMarket(client, { packagingId: 'PKG-FR', country: 'FR', supersedes: original, role: 'first_market', firstOn: '2026-01-15' }))).rows[0].id;
  // The same row again: the "replace only once" index.
  await assert.rejects(asApp((client) => insertMarket(client, { packagingId: 'PKG-FR', country: 'FR', supersedes: original })),
    (error) => error.code === '23505' && error.constraint === 'packaging_markets_supersedes_once');
  // Another country's row, and another packaging's row: the four-column supersede key.
  await assert.rejects(asApp((client) => insertMarket(client, { packagingId: 'PKG-FR', country: 'BE', supersedes: first })), (error) => error.code === '23503', 'another country');
  await assert.rejects(asApp((client) => insertMarket(client, { packagingId: 'PKG-PL', country: 'FR', supersedes: first })), (error) => error.code === '23503', 'another packaging');
  // An original cannot be disguised as a correction, and a correction cannot name itself.
  await assert.rejects(asApp((client) => { const id = randomUUID(); return insertMarket(client, { packagingId: 'PKG-FR', country: 'FR', id, supersedes: id }); }), (error) => error.code === '23514' || error.code === '23503');
});

test('withdrawing and re-entering a market is accepted and leaves exactly one current row per packaging and country', async () => {
  const original = (await database.admin.query(`SELECT id FROM packaging_markets WHERE tenant_id = $1 AND packaging_id = 'PKG-MULTI' AND country_code = 'PL'`, [tenantId])).rows[0].id;
  const withdrawn = (await asApp((client) => insertMarket(client, { packagingId: 'PKG-MULTI', country: 'PL', supersedes: original, firstOn: '2026-01-10', withdrawnOn: '2026-05-01' }))).rows[0].id;
  assert.equal((await database.admin.query(`SELECT count(*)::int AS n FROM packaging_markets_active WHERE tenant_id = $1 AND packaging_id = 'PKG-MULTI' AND country_code = 'PL'`, [tenantId])).rows[0].n, 0, 'withdrawn: not active');
  await asApp((client) => insertMarket(client, { packagingId: 'PKG-MULTI', country: 'PL', supersedes: withdrawn, firstOn: '2026-01-10' }));
  assert.equal((await database.admin.query(`SELECT count(*)::int AS n FROM packaging_markets_active WHERE tenant_id = $1 AND packaging_id = 'PKG-MULTI' AND country_code = 'PL'`, [tenantId])).rows[0].n, 1, 're-entered: active again');

  // The invariant over the whole table, not over the rows this test touched: no packaging and country has two current rows.
  const duplicates = await database.admin.query(
    `SELECT tenant_id, packaging_id, country_code, count(*)::int AS n FROM packaging_markets_current GROUP BY 1, 2, 3 HAVING count(*) > 1`,
  );
  assert.equal(duplicates.rowCount, 0, `duplicate current rows: ${JSON.stringify(duplicates.rows)}`);
  // And every packaging and country that was ever recorded still has one current row, so a correction never leaves a market without one.
  const pairs = (await database.admin.query(`SELECT count(DISTINCT (tenant_id, packaging_id, country_code))::int AS n FROM packaging_markets`)).rows[0].n;
  const current = (await database.admin.query('SELECT count(*)::int AS n FROM packaging_markets_current')).rows[0].n;
  assert.equal(current, pairs);
});

test('negative: shape and consistency checks on a market row', async () => {
  const cases = [
    [{ country: 'pl' }, 'a lower-case country'],
    [{ country: 'POL' }, 'a three-letter country'],
    [{ country: 'P1' }, 'a country with a digit'],
    [{ country: 'SE', role: 'primary' }, 'a role outside the two stated'],
    [{ country: 'SE', firstOn: '2026-06-01', withdrawnOn: '2026-01-01' }, 'a withdrawal before the first availability'],
    [{ country: 'SE', by: null }, 'a recorded row with no author'],
    [{ country: 'SE', origin: 'backfilled_from_packaging_country', by: null, role: 'first_market' }, 'a copied row that states a role'],
    [{ country: 'SE', origin: 'unknown' }, 'an origin outside the two stated'],
  ];
  for (const [fields, label] of cases) {
    await assert.rejects(asApp((client) => insertMarket(client, { packagingId: 'PKG-PL', ...fields })), (error) => error.code === '23514', `${label} must violate a check constraint`);
  }
  // Positive control for the same table and packaging: a well-formed row goes in.
  await asApp((client) => insertMarket(client, { packagingId: 'PKG-PL', country: 'SE', role: 'subsequent_market', firstOn: '2026-02-01' }));
});

test('deleting the packaging removes its market rows, which is what lets the demonstration reset work', async () => {
  await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'PKG-TEMP','PKG-TEMP','sales','AT','SUP-1')`, [otherTenantId]);
  await asApp((client) => insertMarket(client, { packagingId: 'PKG-TEMP', country: 'AT', forTenant: otherTenantId }), otherTenantId);
  await asApp((client) => insertMarket(client, { packagingId: 'PKG-TEMP', country: 'HU', forTenant: otherTenantId }), otherTenantId);
  const rowsBefore = (await database.admin.query(`SELECT count(*)::int AS n FROM packaging_markets WHERE tenant_id = $1 AND packaging_id = 'PKG-TEMP'`, [otherTenantId])).rows[0].n;
  assert.equal(rowsBefore, 2);
  await database.admin.query(`DELETE FROM packaging WHERE tenant_id = $1 AND id = 'PKG-TEMP'`, [otherTenantId]);
  assert.equal((await database.admin.query(`SELECT count(*)::int AS n FROM packaging_markets WHERE tenant_id = $1 AND packaging_id = 'PKG-TEMP'`, [otherTenantId])).rows[0].n, 0);
});
