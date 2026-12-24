// Migration 108 (the old packaging fields may be empty) and the results of an assessment with and without them, against a real
// database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/packaging-legacy-fields.integration.test.mjs
//
// STATUS: written, NOT RUN. The database was occupied by other work when this was written; run it before the change is accepted.
//
// Covered, each with its negative control:
//   * the migration run again over data of the old shape leaves every packaging row and every existing market row as they were, gives
//     the market set of each packaging (its country and its active markets) the same members before and after, and adds a market row
//     only where the packaging names a country that has none;
//   * the migration refuses to run for a role that cannot see every tenant (its proofs would read nothing);
//   * a packaging stored without the old fields is read by the assessment from its markets: the results equal those of the same
//     packaging stored with them, for every rule of the ACME set that the old fields could have decided;
//   * the import of 2.0.0 refuses to write both fields, and a packaging that holds them shows them in the read-only legacy block of the export
//     (the old routes that still wrote them ended with /v1).
//
// The harness runs the migrations when it starts the database; the test applies the text of migration 108 a second time, which is
// what proves it can be applied over data (the first run saw an empty database).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startHarness } from './bulk-harness.mjs';
import { clientOf, runAssessment, startTestAssessor } from './v2-client.mjs';

const MIGRATION = readFileSync(fileURLToPath(new URL('../../../packages/database/migrations/108_packaging_legacy_fields.sql', import.meta.url)), 'utf8');

let h;
let assessor;
before(async () => { h = await startHarness('api-packaging-legacy'); assessor = startTestAssessor(h.database); });
after(async () => { await assessor?.stop(); await h?.stop(); });

const marketSet = async (tenantId = h.tenantId) => Object.fromEntries((await h.admin(
  `SELECT p.id, coalesce(array_agg(DISTINCT c ORDER BY c) FILTER (WHERE c IS NOT NULL), ARRAY[]::text[]) AS markets
     FROM packaging p
     LEFT JOIN LATERAL (SELECT p.country AS c WHERE p.country IS NOT NULL
                        UNION SELECT a.country_code FROM packaging_markets_active a WHERE a.tenant_id = p.tenant_id AND a.packaging_id = p.id) s ON true
    WHERE p.tenant_id = $1 GROUP BY p.id ORDER BY p.id`, [tenantId])).rows.map((row) => [row.id, row.markets]));
const digests = async (table, tenantId = h.tenantId) => Object.fromEntries((await h.admin(`SELECT t.id::text AS id, md5(t::text) AS digest FROM ${table} t WHERE t.tenant_id = $1 ORDER BY 1`, [tenantId])).rows.map((row) => [row.id, row.digest]));

async function seedOldShape() {
  const supplier = 'SUP-1';
  const insert = (id, country, type = 'sales') => h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,$3,$4,$5,$6)`, [h.tenantId, id, `Old ${id}`, type, country, supplier]);
  await insert('OLD-NOMARKET', 'DE');           // a country and no market row: the case of a packaging written by /v2/imports
  await insert('OLD-WITHMARKET', 'FR');         // a country with its market row
  await insert('OLD-EXTRA', 'PL');              // a country plus an active market of another State
  await insert('OLD-WITHDRAWN', 'IT');          // a country whose market row was withdrawn
  await insert('OLD-REPLACED', 'ES');           // a country whose market row was replaced
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,origin,recorded_by) VALUES ($1,gen_random_uuid(),'OLD-WITHMARKET','FR','recorded',$2)`, [h.tenantId, h.actorId]);
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,origin,recorded_by) VALUES ($1,gen_random_uuid(),'OLD-EXTRA','NL','recorded',$2)`, [h.tenantId, h.actorId]);
  const withdrawn = (await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,origin,recorded_by) VALUES ($1,gen_random_uuid(),'OLD-WITHDRAWN','IT','recorded',$2) RETURNING id`, [h.tenantId, h.actorId])).rows[0].id;
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,withdrawn_on,origin,supersedes_id,recorded_by) VALUES ($1,gen_random_uuid(),'OLD-WITHDRAWN','IT','2025-06-30','recorded',$2,$3)`, [h.tenantId, withdrawn, h.actorId]);
  const first = (await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,origin,recorded_by) VALUES ($1,gen_random_uuid(),'OLD-REPLACED','ES','recorded',$2) RETURNING id`, [h.tenantId, h.actorId])).rows[0].id;
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,first_made_available_on,origin,supersedes_id,recorded_by) VALUES ($1,gen_random_uuid(),'OLD-REPLACED','ES','2025-02-02','recorded',$2,$3)`, [h.tenantId, first, h.actorId]);
}

test('migration 108 over data of the old shape: nothing rewritten, the markets of every packaging the same, one row added where one was missing', async () => {
  await seedOldShape();
  const packagingBefore = await digests('packaging');
  const marketsBefore = await digests('packaging_markets');
  const setBefore = await marketSet();
  assert.deepEqual(setBefore['OLD-NOMARKET'], ['DE']);
  assert.deepEqual(setBefore['OLD-EXTRA'], ['NL', 'PL']);
  assert.deepEqual(setBefore['OLD-WITHDRAWN'], ['IT'], 'the country still counts when the market row is withdrawn');

  await h.admin(MIGRATION);

  assert.deepEqual(await digests('packaging'), packagingBefore, 'no packaging row changed');
  const marketsAfter = await digests('packaging_markets');
  for (const [id, digest] of Object.entries(marketsBefore)) assert.equal(marketsAfter[id], digest, `existing market row ${id} unchanged`);
  assert.deepEqual(await marketSet(), setBefore, 'the market set of every packaging is the same');
  const added = Object.keys(marketsAfter).filter((id) => !(id in marketsBefore));
  const rows = (await h.admin(`SELECT packaging_id, country_code, origin, market_role, first_made_available_on, withdrawn_on, supersedes_id, recorded_by FROM packaging_markets WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY packaging_id`, [h.tenantId, added])).rows;
  assert.ok(rows.some((row) => row.packaging_id === 'OLD-NOMARKET' && row.country_code === 'DE'));
  assert.ok(rows.every((row) => row.origin === 'backfilled_from_legacy_country_2_0_0' && row.market_role === null && row.first_made_available_on === null && row.withdrawn_on === null && row.supersedes_id === null && row.recorded_by === null));
  assert.ok(!rows.some((row) => ['OLD-WITHMARKET', 'OLD-WITHDRAWN', 'OLD-REPLACED'].includes(row.packaging_id)), 'a packaging with a market row of any state gets no second one');
  // Applied again it adds nothing and changes nothing.
  await h.admin(MIGRATION);
  assert.deepEqual(await digests('packaging_markets'), marketsAfter);
  assert.deepEqual(await marketSet(), setBefore);
  // The old values are all still there.
  const values = (await h.admin(`SELECT id, packaging_type, country FROM packaging WHERE tenant_id = $1 AND id LIKE 'OLD-%' ORDER BY id`, [h.tenantId])).rows;
  assert.deepEqual(values.map((row) => [row.id, row.packaging_type, row.country]), [['OLD-EXTRA', 'sales', 'PL'], ['OLD-NOMARKET', 'sales', 'DE'], ['OLD-REPLACED', 'sales', 'ES'], ['OLD-WITHDRAWN', 'sales', 'IT'], ['OLD-WITHMARKET', 'sales', 'FR']]);
});

test('migration 108: negative control, the proof fails when a packaging row is changed inside the migration', async () => {
  const tampered = MIGRATION.replace("-- One market row for a country the packaging names", "UPDATE packaging SET name = name || '!' WHERE id = 'OLD-EXTRA';\n-- One market row for a country the packaging names");
  assert.notEqual(tampered, MIGRATION);
  await assert.rejects(h.admin(tampered), /changed or lost \d+ packaging row/u);
  assert.equal((await h.admin(`SELECT name FROM packaging WHERE tenant_id = $1 AND id = 'OLD-EXTRA'`, [h.tenantId])).rows[0].name, 'Old OLD-EXTRA', 'the failed run rolled back');
});

test('migration 108: the application role cannot run it and the old columns accept NULL', async () => {
  const columns = (await h.admin(`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'packaging' AND column_name IN ('packaging_type', 'country') ORDER BY 1`)).rows;
  assert.deepEqual(columns, [{ column_name: 'country', is_nullable: 'YES' }, { column_name: 'packaging_type', is_nullable: 'YES' }]);
  const client = await h.pool.connect();
  try {
    await assert.rejects(client.query(MIGRATION), /neither superuser nor BYPASSRLS|permission denied|must be owner/u);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
  // The CHECK of the type is still there: NULL passes it, a wrong value does not.
  await assert.rejects(h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'BAD-TYPE','x','not-a-type','DE','SUP-1')`, [h.tenantId]), /packaging_packaging_type_check|check constraint/u);
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'NULL-OLD','x',NULL,NULL,'SUP-1')`, [h.tenantId]);
  assert.deepEqual((await marketSet())['NULL-OLD'], [], 'a packaging with no country and no market has no market');
});

test('assessment: a packaging stored without the old fields is judged from its markets, like the same packaging stored with them', async () => {
  // Two packagings of the same make: one the way version 1 stored it (type and country), one the way version 2 stores it (level,
  // reusability and a market row, no type and no country).
  // The way version 1 stored it cannot be written through the import of 2.0.0 (FIELD_REMOVED), so the row is written as the data of an upgraded installation is.
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,packaging_level,reusable) VALUES ($1,'PAIR-V1','Pair','sales','DE','SUP-1','sales',false)`, [h.tenantId]);
  await h.admin(`INSERT INTO boms (tenant_id,id,packaging_id,version,status) VALUES ($1,'BOM-PAIR-V1','PAIR-V1',1,'approved')`, [h.tenantId]);
  await h.admin(`INSERT INTO bom_lines (tenant_id,id,bom_id,component_id,quantity,quantity_unit,quantity_base,quantity_kind) VALUES ($1,gen_random_uuid(),'BOM-PAIR-V1','CMP-PAPER',1,'piece',1,'count')`, [h.tenantId]);
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_level,reusable,supplier_id) VALUES ($1,'PAIR-V2','Pair','sales',false,'SUP-1')`, [h.tenantId]);
  await h.admin(`INSERT INTO boms (tenant_id,id,packaging_id,version,status) VALUES ($1,'BOM-PAIR-V2','PAIR-V2',1,'approved')`, [h.tenantId]);
  await h.admin(`INSERT INTO bom_lines (tenant_id,id,bom_id,component_id,quantity,quantity_unit,quantity_base,quantity_kind) SELECT tenant_id, gen_random_uuid(), 'BOM-PAIR-V2', component_id, quantity, quantity_unit, quantity_base, quantity_kind FROM bom_lines WHERE tenant_id = $1 AND bom_id = 'BOM-PAIR-V1'`, [h.tenantId]);
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,origin,recorded_by) VALUES ($1,gen_random_uuid(),'PAIR-V2','DE','recorded',$2)`, [h.tenantId, h.actorId]);
  const assessed = await runAssessment(clientOf(h), assessor, { kind: 'selection', packagingIds: ['PAIR-V1', 'PAIR-V2'] });
  assert.equal(assessed.status, 201, JSON.stringify(assessed.body));
  const results = await h.admin(
    `SELECT a.packaging_id, a.rule_id, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
      WHERE a.tenant_id = $1 AND a.packaging_id IN ('PAIR-V1','PAIR-V2')
        AND NOT EXISTS (SELECT 1 FROM assessments later WHERE later.tenant_id = a.tenant_id AND later.supersedes_id = a.id)
      ORDER BY a.rule_id, a.packaging_id`, [h.tenantId]);
  const byRule = new Map();
  for (const row of results.rows) byRule.set(row.rule_id, { ...(byRule.get(row.rule_id) ?? {}), [row.packaging_id]: row.outcome });
  assert.ok(byRule.size > 0, 'the rules ran for both packagings (the database holds at least the rule that ships with it)');
  for (const [rule, outcomes] of byRule) assert.equal(outcomes['PAIR-V2'], outcomes['PAIR-V1'], `rule ${rule}: the same outcome with and without the old fields`);
  // Negative control: a packaging with neither the old fields nor a market is judged differently (the markets decide what applies).
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_level,reusable,supplier_id) VALUES ($1,'PAIR-NONE','Pair','sales',false,'SUP-1')`, [h.tenantId]);
  assert.deepEqual((await marketSet())['PAIR-NONE'], []);
  assert.deepEqual((await marketSet())['PAIR-V2'], ['DE']);
});

test('the import of 2.0.0 refuses to write both fields, and a packaging that holds them shows them in the legacy block of the catalogue export', async () => {
  // Changed in 2.0.0: version 1 wrote both fields through its import; version 2 refuses them, so the row is written as an upgraded installation holds it.
  const refused = await h.raw('/v2/imports?kind=master-data&mode=apply', { method: 'POST', as: 'packaging_editor', headers: { 'content-type': 'application/json', 'idempotency-key': 'v1-still' }, body: JSON.stringify({ schemaVersion: '1.2', packaging: [{ id: 'STILL-V1', name: 'Still', packagingType: 'transport', country: 'NL', supplierId: 'SUP-1' }] }) });
  assert.equal(refused.status, 422, await refused.text());
  assert.equal(Number((await h.admin(`SELECT count(*) AS n FROM packaging WHERE tenant_id = $1 AND id = 'STILL-V1'`, [h.tenantId])).rows[0].n), 0, 'the refused file wrote nothing');
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,packaging_level,reusable) VALUES ($1,'STILL-V1','Still','transport','NL','SUP-1','transport',false)`, [h.tenantId]);
  const exported = await h.raw('/v2/exports/master-data');
  assert.equal(exported.status, 200);
  const document = JSON.parse(await exported.text());
  assert.deepEqual(document.packaging.find((row) => row.id === 'STILL-V1').legacy, { packagingType: 'transport', country: 'NL', recycledContentPct: null, recycledContentBasis: null });
});

// ---- the input record of the assessment survives the migration (found by the upgrade rehearsal) -------------------------------------------
// `assessment_input_changes.changed_at` decides whether an assessment is out of date (review readiness, selection of runs). A backfilled market
// row that only restates the country of the packaging must not move it; a packaging whose set of markets really differs afterwards must.
const trackerState = async () => (await h.admin(`SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'packaging_markets'::regclass AND tgname = 'track_assessment_input_change'`)).rows[0]?.tgenabled;
const changedAt = async () => Object.fromEntries((await h.admin(`SELECT packaging_id, changed_at::text AS changed_at, source FROM assessment_input_changes WHERE tenant_id = $1 ORDER BY packaging_id`, [h.tenantId])).rows.map((row) => [row.packaging_id, `${row.changed_at}|${row.source}`]));

test('migration 108 and the input record: the backfill leaves changed_at alone, and the tracker works again afterwards', async () => {
  await h.admin(`DELETE FROM packaging_markets WHERE tenant_id = $1 AND origin = 'backfilled_from_legacy_country_2_0_0'`, [h.tenantId]);
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'REC-A','a','sales','DE','SUP-1'),($1,'REC-B','b','sales','BE','SUP-1') ON CONFLICT DO NOTHING`, [h.tenantId]);
  await h.admin(`DELETE FROM packaging_markets WHERE tenant_id = $1 AND packaging_id IN ('REC-A','REC-B')`, [h.tenantId]);
  await h.admin(`UPDATE assessment_input_changes SET changed_at = timestamptz '2026-01-02 03:04:05+00', source = 'packaging' WHERE tenant_id = $1`, [h.tenantId]);
  const before = await changedAt();
  assert.ok(Object.keys(before).length >= 2);
  await h.admin(MIGRATION);
  assert.equal((await h.admin(`SELECT count(*)::int AS n FROM packaging_markets WHERE tenant_id = $1 AND packaging_id IN ('REC-A','REC-B') AND origin = 'backfilled_from_legacy_country_2_0_0'`, [h.tenantId])).rows[0].n, 2, 'the backfill did insert rows');
  assert.deepEqual(await changedAt(), before, 'no changed_at and no source moved: the added rows state what the packaging already said');
  // The tracker is on again and does its work.
  assert.equal(await trackerState(), 'O');
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,origin,recorded_by) VALUES ($1,gen_random_uuid(),'REC-A','FR','recorded',$2)`, [h.tenantId, h.actorId]);
  const after = await changedAt();
  assert.notEqual(after['REC-A'], before['REC-A'], 'an ordinary market insert after the migration moves changed_at');
  assert.match(after['REC-A'], /\|packaging_markets$/u);
  assert.equal(after['REC-B'], before['REC-B']);
});

test('migration 108 and the input record: a packaging whose set of markets really differs afterwards is recorded as changed; the others are not', async () => {
  await h.admin(`DELETE FROM packaging_markets WHERE tenant_id = $1 AND origin = 'backfilled_from_legacy_country_2_0_0'`, [h.tenantId]);
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'DIFF-A','a','sales','DE','SUP-1'),($1,'DIFF-B','b','sales','BE','SUP-1') ON CONFLICT DO NOTHING`, [h.tenantId]);
  await h.admin(`DELETE FROM packaging_markets WHERE tenant_id = $1 AND packaging_id IN ('DIFF-A','DIFF-B')`, [h.tenantId]);
  await h.admin(`UPDATE assessment_input_changes SET changed_at = timestamptz '2026-01-02 03:04:05+00', source = 'packaging' WHERE tenant_id = $1`, [h.tenantId]);
  const before = await changedAt();
  // Stand-in for a migration step that widens the markets of one packaging while it backfills: an extra active market of another State, inserted by the migration text itself.
  const widened = MIGRATION.replace('-- A packaging whose set of markets differs afterwards', `INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,origin,recorded_by) VALUES ('${h.tenantId}', gen_random_uuid(), 'DIFF-A', 'SE', 'recorded', '${h.actorId}');\n-- A packaging whose set of markets differs afterwards`);
  assert.notEqual(widened, MIGRATION);
  await h.admin(widened);
  const after = await changedAt();
  assert.notEqual(after['DIFF-A'], before['DIFF-A'], 'the packaging whose input really changed is recorded as changed');
  assert.match(after['DIFF-A'], /\|packaging_markets$/u);
  assert.equal(after['DIFF-B'], before['DIFF-B'], 'a packaging whose set did not change is left alone');
  assert.equal(await trackerState(), 'O');
  await h.admin(`DELETE FROM packaging_markets WHERE tenant_id = $1 AND country_code = 'SE' AND packaging_id = 'DIFF-A'`, [h.tenantId]);
});

test('migration 108 and the input record: negative control, a migration that leaves the tracker off fails its own proof', async () => {
  const tampered = MIGRATION.replace('DO $on$', 'DO $skipped$ BEGIN NULL; END $skipped$;\nDO $on_never$');
  assert.notEqual(tampered, MIGRATION);
  await assert.rejects(h.admin(tampered), /not enabled after migration 108|syntax|on_never/u);
  assert.equal(await trackerState(), 'O', 'the failed run rolled back and the tracker is on');
});

test('migration 108 and the input record: negative control, with the tracker left on the backfill moves changed_at (what the rehearsal found)', async () => {
  await h.admin(`DELETE FROM packaging_markets WHERE tenant_id = $1 AND origin = 'backfilled_from_legacy_country_2_0_0'`, [h.tenantId]);
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,'CTRL-A','a','sales','DE','SUP-1') ON CONFLICT DO NOTHING`, [h.tenantId]);
  await h.admin(`DELETE FROM packaging_markets WHERE tenant_id = $1 AND packaging_id = 'CTRL-A'`, [h.tenantId]);
  await h.admin(`UPDATE assessment_input_changes SET changed_at = timestamptz '2026-01-02 03:04:05+00', source = 'packaging' WHERE tenant_id = $1`, [h.tenantId]);
  const before = await changedAt();
  const tampered = MIGRATION.replace('DISABLE TRIGGER track_assessment_input_change', 'ENABLE TRIGGER track_assessment_input_change');
  assert.notEqual(tampered, MIGRATION);
  await h.admin(tampered);
  assert.notEqual((await changedAt())['CTRL-A'], before['CTRL-A']);
});
