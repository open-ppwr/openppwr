// The beverage sales import against a real database: one transaction, the refused line named, a dry run that refuses what the import refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './bulk-harness.mjs';
import { registerReuseCountsRoutes } from '../src/reuse-counts-service.mjs';

const HEADER = 'country_code,calendar_year,beverage_class,measure,reusable_in_system_quantity,other_quantity';
const csv = (...rows) => `${[HEADER, ...rows].join('\n')}\n`;

test('beverage sales import: all or nothing, refused lines named, dry run equals import', async (t) => {
  const h = await startHarness('reuse-counts-import', { extraRouteModules: [registerReuseCountsRoutes] });
  t.after(() => h.stop());
  const operator = h.operators.distributor;
  const post = async (text, dryRun = false) => {
    const response = await h.raw(`/v1/economic-operators/${operator}/beverage-sales/import${dryRun ? '?dryRun=true' : ''}`, { method: 'POST', body: text, headers: { 'content-type': 'text/csv' } });
    return { status: response.status, body: await response.json() };
  };
  const stored = async () => Number((await h.admin('SELECT count(*) AS n FROM beverage_sales_annual WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  const audited = async () => Number((await h.admin(`SELECT count(*) AS n FROM audit_events WHERE tenant_id = $1 AND action = 'operator.beverage_sales_recorded'`, [h.tenantId])).rows[0].n);

  const first = await post(csv('DE,2030,alcoholic,sales_units,1,2'));
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(await stored(), 1);

  // Five rows; the fifth repeats the subject recorded above. Nothing of the other four may be written.
  const rows = ['DE,2031,alcoholic,sales_units,1,2', 'DE,2032,alcoholic,sales_units,1,2', 'DE,2033,alcoholic,sales_units,1,2', 'DE,2034,alcoholic,sales_units,1,2', 'DE,2030,alcoholic,sales_units,9,9'];
  const refused = await post(csv(...rows));
  assert.equal(refused.status, 422);
  assert.equal(refused.body.error.code, 'BULK_IMPORT_REJECTED');
  assert.deepEqual(refused.body.error.rowErrors?.map((item) => item.row) ?? null, [6]);
  assert.equal(await stored(), 1, 'the four valid rows were rolled back with the fifth');
  assert.equal(await audited(), 1, 'and so were their audit events');

  const dry = await post(csv(...rows), true);
  assert.equal(dry.status, 422, 'a dry run refuses the subject recorded earlier');
  const twice = await post(csv('DE,2040,alcoholic,sales_units,1,2', 'DE,2040,alcoholic,sales_units,3,4'), true);
  assert.equal(twice.status, 422, 'a dry run refuses a subject twice in the file');
  assert.equal(await stored(), 1);

  const cleanDry = await post(csv(...rows.slice(0, 4)), true);
  assert.equal(cleanDry.status, 200);
  assert.equal(await stored(), 1, 'a clean dry run writes nothing');
  const good = await post(csv(...rows.slice(0, 4)));
  assert.equal(good.status, 201);
  assert.equal(await stored(), 5);
  assert.equal(await audited(), 5);
});
