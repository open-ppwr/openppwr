// The three `/v2/views/*` routes and `GET /v2/rule-packages/:id/impact` against a real database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/views-v2.integration.test.mjs
//
// Covered, each with its negative control: the quantities and the re-use pieces are summed per producer, Member State, year and unit, a
// quantity of a packaging with no producer is listed under none and says why, nothing recorded is absent and not zero; the recycled share of a
// plant is null with a reason while a packaging of the plant cannot be established; the pages are read without a gap or a repeat, the limit
// and a cursor of another list are 400; the supplier is 404, the other tenant sees nothing; a view changes no result, no gap and no readiness;
// the impact of a package compares a rule with the version it replaces, reports a change of subject apart from a change of outcome, and says
// "not assessed" with null and a reason, never with zeros.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { ROUTE_CONTRACT } from '../src/views-v2-routes.mjs';
import { drive, request } from './assessment-runs-harness.mjs';
import { RULES, rulePackage, startSubjectHarness } from './assessment-subjects-harness.mjs';

let h; let supplierToken;
const entry = (path) => ROUTE_CONTRACT.find((candidate) => candidate.path === path);
const get = (path, options = {}) => h.json(path, { as: 'tenant_admin', ...options });
const PATHS = ['/v2/views/recycled-share-by-plant-year', '/v2/views/quantities-by-operator-market-year', '/v2/views/reuse-units-by-operator-market-year'];

before(async () => {
  h = await startSubjectHarness('api-views-v2', { rules: [RULES.packaging], status: null, count: 4 });
  const [a, b, c, d] = h.fifty;
  const quantity = (packaging, country, year, amount, unit) => h.admin(
    `INSERT INTO packaging_market_quantities (tenant_id,id,packaging_id,country_code,period_start,period_end,quantity,quantity_unit,source,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,make_date($4,1,1),make_date($4,12,31),$5,$6,'erp_extract',$7)`,
    [h.tenantId, packaging, country, year, amount, unit, h.actorId]);
  // Producer: the harness producer on DE for all four packagings. 2025: a and b 100.500 + 20 pieces; c in kg; 2026: a 7 pieces. FR has no producer linked.
  await quantity(a, 'DE', 2025, '100.500', 'piece'); await quantity(b, 'DE', 2025, '20', 'piece'); await quantity(c, 'DE', 2025, '3.250', 'kg');
  await quantity(a, 'DE', 2026, '7', 'piece'); await quantity(c, 'DE', 2026, '0', 'piece');
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,origin,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR','subsequent_market',DATE '2026-09-01','recorded',$3)`, [h.tenantId, d, h.actorId]);
  await quantity(d, 'FR', 2025, '5', 'piece');
  const units = (packaging, year, target, reusable, other) => h.admin(
    `INSERT INTO transport_packaging_annual_units (tenant_id,id,packaging_id,country_code,calendar_year,target,reusable_in_system_units,other_units,recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE',$3,$4,$5,$6,$7)`,
    [h.tenantId, packaging, year, target, reusable, other, h.actorId]);
  await units(a, 2025, 'art_29_1', 10, 90); await units(b, 2025, 'art_29_1', 5, 15); await units(a, 2025, 'art_29_5', 1, 2);
  await h.admin(`INSERT INTO manufacturing_plants (tenant_id,id,operator_id,plant_code,plant_name,country_code,recorded_by) VALUES ($1,gen_random_uuid(),$2,'PLANT-A','Plant A','DE',$3)`, [h.tenantId, h.operators.producer, h.actorId]);
  for (const [packaging, year] of [[a, 2025], [b, 2025], [a, 2026]]) {
    await h.admin(`INSERT INTO packaging_plant_production (tenant_id,id,packaging_id,plant_code,calendar_year,units_produced,recorded_by) VALUES ($1,gen_random_uuid(),$2,'PLANT-A',$3,1000,$4)`, [h.tenantId, packaging, year, h.actorId]);
  }
  const account = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'Supplier one' } });
  assert.equal(account.status, 201);
  supplierToken = account.body.credential;
});
after(async () => { await h?.stop(); });

const all = async (path, query = '') => {
  const seen = [];
  let cursor = null;
  for (let guard = 0; guard < 30; guard += 1) {
    const page = await get(`${path}?limit=1${query}${cursor ? `&cursor=${cursor}` : ''}`);
    assert.equal(page.status, 200, JSON.stringify(page.body));
    seen.push(...page.body.items);
    cursor = page.body.nextCursor;
    if (cursor === null) return seen;
  }
  throw new Error('the pages did not end');
};

test('quantities: summed per producer, Member State, year and unit; no producer is said; nothing recorded is absent', async () => {
  const page = await get(PATHS[1]);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  await assertMatchesContract(entry(PATHS[1]), page);
  const rows = page.body.items;
  const find = (country, year, unit, operatorId) => rows.find((row) => row.countryCode === country && row.calendarYear === year && row.quantityUnit === unit && row.operatorId === operatorId);
  const producer = h.operators.producer;
  assert.equal(find('DE', 2025, 'piece', producer).totalQuantity, '120.500');
  assert.equal(find('DE', 2025, 'piece', producer).packagingCount, 2);
  assert.equal(find('DE', 2025, 'kg', producer).totalQuantity, '3.250', 'a kilogram is never added to a piece');
  assert.equal(find('DE', 2026, 'piece', producer).totalQuantity, '7.000', 'a recorded zero is a statement and does not change the sum');
  assert.equal(find('DE', 2026, 'piece', producer).rowCount, 2);
  const unlinked = find('FR', 2025, 'piece', null);
  assert.ok(unlinked && unlinked.reason === 'no_producer_linked' && unlinked.totalQuantity === '5.000');
  assert.equal(rows.find((row) => row.calendarYear === 2024), undefined, 'a year nothing was recorded for is absent, not a row of zeros');
  assert.deepEqual((await all(PATHS[1])).map((row) => `${row.operatorId}|${row.countryCode}|${row.calendarYear}|${row.quantityUnit}`), rows.map((row) => `${row.operatorId}|${row.countryCode}|${row.calendarYear}|${row.quantityUnit}`), 'one at a time gives the same rows');
  assert.equal((await get(`${PATHS[1]}?year=2026`)).body.items.length, 1);
  assert.equal((await get(`${PATHS[1]}?country=FR`)).body.items.length, 1);
  assert.equal((await get(`${PATHS[1]}?operatorId=${randomUUID()}`)).body.items.length, 0, 'another producer has nothing');
});

test('re-use pieces: summed per target, no share is computed, the notice is given', async () => {
  const page = await get(PATHS[2]);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  await assertMatchesContract(entry(PATHS[2]), page);
  const first = page.body.items.find((row) => row.target === 'art_29_1' && row.calendarYear === 2025);
  assert.deepEqual([first.reusableInSystemUnits, first.otherUnits, first.totalUnits, first.packagingCount], ['15', '105', '120', 2]);
  assert.equal(page.body.items.length, 2, 'two targets in one year, nothing for a year without a row');
  assert.ok(page.body.items.every((row) => row.informationOnly === true && /equivalent units/u.test(row.notice) && !('share' in row) && !('percent' in row)));
  assert.equal((await all(PATHS[2])).length, 2);
});

test('recycled share by plant: null with a reason while a packaging of the plant cannot be established; the pages and the search', async () => {
  const page = await get(PATHS[0]);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  await assertMatchesContract(entry(PATHS[0]), page);
  assert.deepEqual(page.body.items.map((row) => `${row.plantCode}|${row.calendarYear}`), ['PLANT-A|2025', 'PLANT-A|2026']);
  for (const row of page.body.items) {
    assert.equal(row.complete, false, 'the packagings have no approved bill of materials');
    assert.deepEqual(row.groups, [], 'no average is given where it cannot be established');
    assert.equal(row.reason, 'plant_average_not_established');
    assert.ok(row.undeterminedCount > 0 && row.informationOnly === true);
  }
  assert.deepEqual((await all(PATHS[0])).map((row) => row.calendarYear), [2025, 2026]);
  assert.equal((await get(`${PATHS[0]}?q=plant`)).body.items.length, 2, 'the search is not case sensitive');
  assert.equal((await get(`${PATHS[0]}?q=zzz`)).body.items.length, 0);
  assert.equal((await get(`${PATHS[0]}?q=%25`)).body.items.length, 0, 'a percent sign is a character, not a wildcard');
  assert.equal((await get(`${PATHS[0]}?year=2026`)).body.items.length, 1);
});

test('views: page limit, a cursor of another list, a bad filter are 400', async () => {
  for (const path of PATHS) {
    for (const query of ['?limit=0', '?limit=100000', '?limit=abc', '?cursor=%21%21', '?year=20x6', '?year=1999']) assert.equal((await get(`${path}${query}`)).status, 400, `${path}${query}`);
    const foreign = Buffer.from(JSON.stringify({ t: '2026-01-01T00:00:00.000000Z', i: randomUUID() }), 'utf8').toString('base64url');
    assert.equal((await get(`${path}?cursor=${foreign}`)).status, 400, `${path} a cursor of another list`);
    const first = await get(`${path}?limit=1`);
    if (first.body.nextCursor) assert.equal((await get(`${path}?limit=1&cursor=${first.body.nextCursor}`)).status, 200, 'its own cursor is read');
  }
  for (const query of ['?country=de', '?operatorId=nope']) assert.equal((await get(`${PATHS[1]}${query}`)).status, 400, query);
});

test('views and impact: the supplier is 404, no credential is 401, the other tenant sees nothing, and reading changes nothing', async () => {
  const before = (await h.admin('SELECT (SELECT count(*) FROM assessments) AS a, (SELECT count(*) FROM audit_events) AS e', [])).rows[0];
  for (const path of [...PATHS, '/v2/rule-packages/subject-test/impact']) {
    assert.equal((await get(path, { token: supplierToken })).status, 404, `${path} supplier`);
    assert.equal((await h.raw(path, { token: 'nope' })).status, 401, `${path} no credential`);
    const foreign = await get(path, { token: h.other.token });
    assert.ok(foreign.status === 404 || (foreign.status === 200 && foreign.body.items.length === 0), `${path} other tenant: ${foreign.status}`);
    assert.equal((await get(path)).status, 200, `${path} is readable by the administrator`);
  }
  const after = (await h.admin('SELECT (SELECT count(*) FROM assessments) AS a, (SELECT count(*) FROM audit_events) AS e', [])).rows[0];
  assert.deepEqual(after, before, 'no result and no audit event was written by reading');
});

test('impact: a new version of a rule is compared with the version it replaces; a change of subject is apart from a change of outcome', async () => {
  // Version 1.0.0 of SUBJ-PACKAGING-RECYCLED is loaded; assess it, then load 2.0.0 (stricter) and a rule that changes its subject.
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202);
  await drive(h.assessor());
  const unassessed = await get('/v2/rule-packages/subject-test/impact');
  assert.equal(unassessed.status, 200, JSON.stringify(unassessed.body));
  assert.equal(unassessed.body.items[0].reason, 'new_rule');
  const stricter = { ...RULES.packaging, version: '2.0.0', effectiveFrom: '2026-12-01', checks: [{ ...RULES.packaging.checks[0], value: 50 }] };
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: rulePackage([stricter], '2') });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  const impact = await get('/v2/rule-packages/subject-test/impact?packageVersion=2');
  assert.equal(impact.status, 200, JSON.stringify(impact.body));
  await assertMatchesContract(entry('/v2/rule-packages/:id/impact'), impact);
  const item = impact.body.items[0];
  assert.equal(item.previousVersion, '1.0.0');
  assert.ok(item.before && item.before.total > 0, 'the old version has results');
  assert.equal(item.after, null, 'the new version has not been run: null, not zeros');
  assert.equal(item.reason, 'not_assessed_yet');
  assert.equal(item.comparison, null);
  // Run it: 40 % recycled passes 30 and fails 50, so the outcomes of the same packagings change.
  await request(h, { kind: 'full' });
  await drive(h.assessor());
  const compared = (await get('/v2/rule-packages/subject-test/impact?packageVersion=2')).body.items[0];
  assert.ok(compared.after && compared.after.total > 0);
  assert.ok(compared.comparison && compared.comparison.changed > 0, `outcomes changed: ${JSON.stringify(compared)}`);
  assert.equal(compared.subjectChange, null);
  // A version about another subject is a change of subject: no outcome comparison, whatever the counts are.
  const moved = { ...RULES.packagingMarket, ruleId: 'SUBJ-PACKAGING-RECYCLED', version: '3.0.0', effectiveFrom: '2026-12-02' };
  assert.equal((await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: rulePackage([moved], '3') })).status, 201);
  const changed = (await get('/v2/rule-packages/subject-test/impact?packageVersion=3')).body.items[0];
  assert.deepEqual(changed.subjectChange, { from: 'packaging', to: 'packaging_market' });
  assert.equal(changed.reason, 'subject_changed');
  assert.equal(changed.comparison, null);
  assert.ok(changed.before, 'the old results are still shown, apart');
});

test('impact: an unknown package, an unknown version and a bad page are refused', async () => {
  assert.equal((await get('/v2/rule-packages/none/impact')).status, 404);
  assert.equal((await get('/v2/rule-packages/subject-test/impact?packageVersion=99')).status, 404);
  for (const query of ['?limit=0', '?limit=100000', '?cursor=%21%21']) assert.equal((await get(`/v2/rule-packages/subject-test/impact${query}`)).status, 400, query);
  const foreign = Buffer.from(JSON.stringify({ t: 'x' }), 'utf8').toString('base64url');
  assert.equal((await get(`/v2/rule-packages/subject-test/impact?cursor=${foreign}`)).status, 400);
});
