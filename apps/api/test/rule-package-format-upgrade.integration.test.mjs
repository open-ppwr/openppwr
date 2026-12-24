// An installation that has the K1 package of format 1 takes the package of format 2 and gives the results it gave.
//
//   1. the packages of format 1 and 2 share 142 rule versions; each is one version (the loader's own comparison), so format 2 loads over format 1
//      with no RULE_VERSION_IMMUTABLE; the results of format 1 stay as rows and are labelled historical where format 2 replaces the rule;
//      on a day exactly one version of each rule is in force;
//   2. the same rule versions on the same data give the same results after the upgrade of the database as before it: the market rows that
//      the upgrade copies from the country of a packaging (and that nobody recorded) do not turn UNKNOWN into NOT_APPLICABLE.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/rule-package-format-upgrade.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate, withTenantTransaction } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { createAcmeCatalog, createAcmeSupplementalCsv, createAcmeValidJsonImportUpgraded } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp } from '../src/app.mjs';
import { reviewReadiness } from '../src/review-readiness.mjs';
import { importCatalog, importMasterDataCsv, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database; let pool; let server; let baseUrl; let identities; let tenantId; let actorId; let client; let assessor;
const storageRoot = resolve('.runtime-test', `rule-package-format-upgrade-${randomUUID()}`);
const json = { 'content-type': 'application/json' };
const docs = (name) => readFile(resolve('..', '..', 'docs', 'examples', name), 'utf8');

async function call(path, { method = 'GET', as = 'compliance_manager', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { authorization: `Bearer ${identities[as].token}`, ...headers }, body });
  const text = await response.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body: parsed };
}
const admin = (sql, values = []) => database.admin.query(sql, values);

before(async () => {
  delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE;
  database = await startTestDatabase('api-rule-package-format-upgrade');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  const big = [{ dimension: 'subject', windowMs: 60_000, max: 1_000_000 }];
  const rules = { ...DEFAULT_RATE_LIMIT_RULES };
  for (const key of Object.keys(rules)) rules[key] = big;
  const secret = `upgrade-${randomUUID()}`;
  const app = createApp({ pool, bootstrapToken: secret, storageRoot, rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules }) });
  await new Promise((done) => { server = app.listen(0, '127.0.0.1', done); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { ...json, 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  identities = bootstrapped.identities;
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  const first = await importCatalog(client, createAcmeValidJsonImportUpgraded(), { key: 'upgrade-json' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.rowCounts.rejected, 0);
  const second = await importMasterDataCsv(client, createAcmeSupplementalCsv(), { key: 'upgrade-csv' });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.rowCounts.rejected, 0);
  // A file of version 2 writes no country, packaging type or recycled share of a packaging. A database upgraded from 1.4.0 carries them in the
  // legacy columns: they are set here, with the figures of the 1.x file.
  for (const row of createAcmeCatalog().packaging) {
    await admin('UPDATE packaging SET country = $1, packaging_type = $2, recycled_content_pct = $3 WHERE id = $4', [row.country ?? null, row.packagingType ?? null, row.recycledContentPct ?? null, row.id]);
  }
  tenantId = (await admin('SELECT id FROM tenants ORDER BY created_at LIMIT 1')).rows[0].id;
  actorId = identities.compliance_manager.id;
});

after(async () => {
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((done) => server?.close(done));
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

const currentResults = async () => new Map((await admin(
  `SELECT a.packaging_id, a.rule_id, a.rule_version, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
    WHERE a.status = 'completed' AND a.tenant_id = $1 AND a.subject_kind = 'packaging'`, [tenantId])).rows.map((row) => [`${row.packaging_id}|${row.rule_id}|${row.rule_version}`, row.outcome]));
const run = async () => { const response = await runAssessment(client, assessor); assert.equal(response.status, 201, JSON.stringify(response.run ?? response.body).slice(0, 300)); };
const diff = (before, after) => [...before].filter(([key, outcome]) => after.get(key) !== outcome).map(([key, outcome]) => `${key}: ${outcome} -> ${after.get(key)}`);

// The data of the independent review: a reuse system in DE without an incentive, a recorded market FR with a producer and a registration, a home-composting
// requirement of DE with an incompatible statement. Each of them answered differently once the copy of migration 108 was read as a market.
async function seedReviewData() {
  const ids = (await admin(`SELECT id FROM packaging WHERE tenant_id = $1 AND country = 'DE' ORDER BY id LIMIT 6`, [tenantId])).rows.map((row) => row.id);
  assert.ok(ids.length >= 4, 'the sample has packagings of DE');
  const [reuseId, reuseWithIncentiveId, frId, homeId] = ids;
  const systemOf = async (name) => { const id = randomUUID(); await admin(`INSERT INTO reuse_systems (tenant_id, id, system_name, loop_type, recorded_by) VALUES ($1,$2,$3,'closed_loop',$4)`, [tenantId, id, name, actorId]); return id; };
  const withoutIncentive = await systemOf('Pool without incentive');
  const withIncentive = await systemOf('Pool with incentive');
  for (const [system, incentive] of [[withoutIncentive, false], [withIncentive, true]]) {
    await admin(`INSERT INTO reuse_system_markets (tenant_id, id, reuse_system_id, country_code, uses_existing_system, has_collection_incentive, stated_on, recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE',NULL,$3,DATE '2026-06-01',$4)`, [tenantId, system, incentive, actorId]);
  }
  for (const [packagingId, system] of [[reuseId, withoutIncentive], [reuseWithIncentiveId, withIncentive]]) {
    await admin(`UPDATE packaging SET reusable = true WHERE tenant_id = $1 AND id = $2`, [tenantId, packagingId]).catch(() => undefined);
    await admin(`INSERT INTO packaging_reuse_declarations (tenant_id, id, packaging_id, reuse_system_id, recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4)`, [tenantId, packagingId, system, actorId]);
  }
  const operator = randomUUID();
  await admin(`INSERT INTO economic_operators (tenant_id, id, legal_name, created_by) VALUES ($1,$2,'Fictional producer',$3)`, [tenantId, operator, actorId]);
  const market = randomUUID();
  await admin(`INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, market_role, origin, recorded_by) VALUES ($1,$2,$3,'FR','first_market','recorded',$4)`, [tenantId, market, frId, actorId]);
  await admin(`INSERT INTO packaging_epr_references (tenant_id, id, packaging_id, market_id, country_code, producer_operator_id, registration_reference, recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'FR',$4,'FR-REG-1',$5)`, [tenantId, frId, market, operator, actorId]);
  await admin(`INSERT INTO home_composting_requirement_facts (tenant_id, id, packaging_id, country_code, required, stated_on, recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE',true,DATE '2026-06-01',$3)`, [tenantId, homeId, actorId]);
  await admin(`INSERT INTO home_composting_statements (tenant_id, id, packaging_id, country_code, compatible, stated_on, recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE',false,DATE '2026-06-02',$3)`, [tenantId, homeId, actorId]);
}

test('the same rule versions on the same data give the same results after the upgrade copies the country into a market row: zero differences', async () => {
  const one = await call('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: await docs('ppwr-k1-rule-package.json'), headers: json });
  assert.equal(one.status, 201, JSON.stringify(one.body).slice(0, 300));
  await seedReviewData();
  // The state of 1.4.0: a packaging that names a country and has no market row. The copy of migration 108 is the statement below.
  await admin(`DELETE FROM packaging_markets WHERE tenant_id = $1 AND origin = 'backfilled_from_legacy_country_2_0_0'`, [tenantId]);
  // Two runs: an input that reads the earlier results (the findings of Article 15(8)) is the same on every later run, not only on the first.
  await run();
  await run();
  const before = await currentResults();
  assert.ok(before.size > 1000);
  await admin(`ALTER TABLE packaging_markets DISABLE TRIGGER track_assessment_input_change`);
  await admin(`INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, market_role, first_made_available_on, withdrawn_on, origin, supersedes_id, recorded_by)
    SELECT p.tenant_id, gen_random_uuid(), p.id, p.country, NULL, NULL, NULL, 'backfilled_from_legacy_country_2_0_0', NULL, NULL
      FROM packaging p WHERE p.country IS NOT NULL AND p.country ~ '^[A-Z]{2}$'
       AND NOT EXISTS (SELECT 1 FROM packaging_markets m WHERE m.tenant_id = p.tenant_id AND m.packaging_id = p.id AND m.country_code = p.country)`);
  await admin(`ALTER TABLE packaging_markets ENABLE TRIGGER track_assessment_input_change`);
  assert.ok((await admin(`SELECT count(*)::int AS n FROM packaging_markets WHERE tenant_id = $1 AND origin = 'backfilled_from_legacy_country_2_0_0'`, [tenantId])).rows[0].n > 0, 'the copy added rows');
  await run();
  const differences = diff(before, await currentResults());
  const kinds = [...new Set(differences.map((line) => line.split('|').slice(1).join('|')))].sort();
  assert.deepEqual(kinds, [], `${differences.length} of ${before.size} results changed`);
});
test('format 1 first, then format 2: no version is redefined, the results of format 1 stay unchanged and historical, one version of each rule is in force', async () => {
  await run();
  const rowsBefore = (await admin('SELECT count(*)::int AS n FROM assessments WHERE tenant_id = $1', [tenantId])).rows[0].n;
  const resultsBefore = await currentResults();
  assert.ok(resultsBefore.size > 1000, `format 1 was assessed (${resultsBefore.size} results)`);

  const two = await call('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: await docs('ppwr-k1-rule-package-2.json'), headers: json });
  assert.equal(two.status, 201, JSON.stringify(two.body).slice(0, 400));
  assert.equal((await admin('SELECT count(*)::int AS n FROM assessments WHERE tenant_id = $1', [tenantId])).rows[0].n, rowsBefore, 'loading a package writes no result');
  assert.deepEqual(diff(resultsBefore, await currentResults()), [], 'the stored results of format 1 are the same rows after format 2 is loaded');

  await withTenantTransaction(pool, { tenantId, actorId }, async (client) => {
    const readiness = await reviewReadiness(client, { at: new Date('2031-01-15T12:00:00.000Z') });
    const ids = readiness.inForce.map((rule) => rule.ruleId ?? rule.id);
    assert.equal(new Set(ids).size, ids.length, 'one version of each rule is in force on a day');
    const replaced = (await client.query(`SELECT DISTINCT a.rule_id, a.rule_version FROM assessments a WHERE a.tenant_id = $1`, [tenantId])).rows
      .map((row) => ({ ...row, ...readiness.standingOf(row.rule_id, row.rule_version) }));
    assert.ok(replaced.some((entry) => entry.standing === 'historical' && entry.reason === 'superseded'), 'a result of a rule that format 2 replaced is labelled historical');
    assert.ok(replaced.every((entry) => entry.standing === 'historical' || entry.standing === 'in_force' || entry.standing), 'every result has a standing');
  });
});

test('negative control: a released version that differs is refused, naming the version', async () => {
  const document = JSON.parse(await docs('ppwr-k1-rule-package-2.json'));
  const carried = document.rules.find((rule) => rule.ruleId === 'PPWR-ART10-1-MINIMISATION-ASSESSMENT-COMPLETE' && rule.version === '1.0.0');
  carried.checks[0] = { ...carried.checks[0], value: !carried.checks[0].value };
  document.packageVersion = 'tampered';
  const refused = await call('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: JSON.stringify(document), headers: json });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error?.code ?? refused.body.code, 'RULE_VERSION_IMMUTABLE');
});


// ---- the origin of a copied market row -------------------------------------------------------------------------------------------------------
// A row copied by migration 056 stood in 1.4.0 and was a market there; the row migration 108 copies is a supposition of the upgrade. The registration
// rules and the rules about an operator or a packaging on a market treat the first as before and answer UNKNOWN (no market recorded) for the second.

const { loadEprRegistrationInputsForRun } = await import('../src/epr-registration-service.mjs');
const { loadOperatorSubjectData } = await import('../src/subject-inputs-operator.mjs');
const { loadMarketSubjectContext } = await import('../src/subject-inputs-market.mjs');
const setMarketRow = async (packagingId, origin) => {
  await admin('DELETE FROM packaging_markets WHERE tenant_id = $1 AND packaging_id = $2', [tenantId, packagingId]);
  if (origin === null) return;
  await admin(`INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, market_role, first_made_available_on, withdrawn_on, origin, supersedes_id, recorded_by)
    VALUES ($1, gen_random_uuid(), $2, 'DE', NULL, NULL, NULL, $3, NULL, $4)`, [tenantId, packagingId, origin, origin === 'recorded' ? actorId : null]);
};
const AT = new Date('2031-01-15T12:00:00.000Z');

test('registration inputs: the row of migration 056 is a market as in 1.4.0 (the count is determined), the row of migration 108 is not (UNKNOWN), a recorded row is', async () => {
  const counts = {};
  for (const [packagingId, origin] of [['ACME-PKG-001', 'backfilled_from_packaging_country'], ['ACME-PKG-002', 'backfilled_from_legacy_country_2_0_0'], ['ACME-PKG-003', 'recorded'], ['ACME-PKG-004', null]]) {
    await setMarketRow(packagingId, origin);
    await withTenantTransaction(pool, { tenantId, actorId }, async (client) => {
      const map = await loadEprRegistrationInputsForRun(client, tenantId, [packagingId], { at: AT });
      counts[packagingId] = map.get(packagingId).inputs['derived.eprRegisteredChangeCount'];
    });
  }
  assert.deepEqual(counts, { 'ACME-PKG-001': 0, 'ACME-PKG-002': null, 'ACME-PKG-003': 0, 'ACME-PKG-004': null });
});

test('an operator subject does not take the copy of migration 108 for a market and still takes the other two', async () => {
  const seen = {};
  for (const [packagingId, origin] of [['ACME-PKG-001', 'backfilled_from_packaging_country'], ['ACME-PKG-002', 'backfilled_from_legacy_country_2_0_0'], ['ACME-PKG-003', 'recorded']]) await setMarketRow(packagingId, origin);
  await withTenantTransaction(pool, { tenantId, actorId }, async (client) => {
    const data = await loadOperatorSubjectData(client, tenantId, { at: AT });
    for (const id of ['ACME-PKG-001', 'ACME-PKG-002', 'ACME-PKG-003']) seen[id] = data.markets.filter((market) => market.packagingId === id).length;
  });
  assert.deepEqual(seen, { 'ACME-PKG-001': 1, 'ACME-PKG-002': 0, 'ACME-PKG-003': 1 });
});

test('a packaging on a market: nothing is answered for a country nobody recorded (no PASS, no NOT_APPLICABLE), and a recorded market is answered as before', async () => {
  for (const [packagingId, origin] of [['ACME-PKG-001', 'backfilled_from_packaging_country'], ['ACME-PKG-002', 'backfilled_from_legacy_country_2_0_0'], ['ACME-PKG-003', 'recorded'], ['ACME-PKG-004', null]]) await setMarketRow(packagingId, origin);
  await withTenantTransaction(pool, { tenantId, actorId }, async (client) => {
    const context = await loadMarketSubjectContext(client, tenantId, ['ACME-PKG-001', 'ACME-PKG-002', 'ACME-PKG-003', 'ACME-PKG-004'].map((id) => ({ id, reusable: false })), { at: AT });
    const answered = (id) => context.inputsFor(id, 'DE').inputs['subject.countryIsMemberState'];
    assert.equal(answered('ACME-PKG-001'), true, 'the copy of 056 is a market, as in 1.4.0');
    assert.equal(answered('ACME-PKG-003'), true, 'a recorded market is answered');
    assert.equal(answered('ACME-PKG-002'), null, 'the copy of 108 is a supposition');
    assert.equal(answered('ACME-PKG-004'), null, 'no row at all: the legacy country alone is a supposition');
    assert.deepEqual(Object.values(context.inputsFor('ACME-PKG-002', 'DE').inputs).filter((value) => value !== null), []);
    assert.equal(context.inputsFor('ACME-PKG-002', 'DE').reasons['subject.prohibitedFormatUnexempted'], 'market_not_recorded');
  });
});

test('the one source of markets: the copy of 108 is in no relation of it, the copy of 056 and a recorded row are; every loader that feeds a rule gives the same answer with or without the copy', async () => {
  const { RECORDED_MARKETS_ACTIVE, RECORDED_MARKETS_CURRENT } = await import('../src/market-origin.mjs');
  const { loadEprInputsForRun, loadReuseSystemInputsForRun, loadReuseTargetInputsForRun } = await import('../src/assessment-bulk-inputs.mjs');
  const { loadPreparedActsInputsForRun } = await import('../src/assessment-prepared-acts-inputs.mjs');
  const { loadCompostability } = await import('../src/compostability-service.mjs');
  const { loadReuseSystemResult } = await import('../src/reuse-systems-service.mjs');
  const ids = ['ACME-PKG-001', 'ACME-PKG-002', 'ACME-PKG-003'];
  for (const [packagingId, origin] of [['ACME-PKG-001', 'backfilled_from_packaging_country'], ['ACME-PKG-002', 'backfilled_from_legacy_country_2_0_0'], ['ACME-PKG-003', 'recorded']]) await setMarketRow(packagingId, origin);
  await withTenantTransaction(pool, { tenantId, actorId }, async (client) => {
    for (const relation of [RECORDED_MARKETS_CURRENT, RECORDED_MARKETS_ACTIVE]) {
      const seen = (await client.query(`SELECT packaging_id FROM ${relation} AS recorded_markets WHERE tenant_id = $1 AND packaging_id = ANY($2::text[]) ORDER BY packaging_id`, [tenantId, ids])).rows.map((row) => row.packaging_id);
      assert.deepEqual(seen, ['ACME-PKG-001', 'ACME-PKG-003']);
    }
  });
  const everyLoader = async () => withTenantTransaction(pool, { tenantId, actorId }, async (client) => {
    const packages = ids.map((id) => ({ id, reusable: false }));
    const [epr, reuse, target, prepared] = await Promise.all([
      loadEprInputsForRun(client, tenantId, ids, { at: AT }), loadReuseSystemInputsForRun(client, tenantId, packages, { at: AT }),
      loadReuseTargetInputsForRun(client, tenantId, packages, { at: AT }), loadPreparedActsInputsForRun(client, tenantId, packages, { at: AT }),
    ]);
    const forOne = (id) => ({ epr: epr instanceof Map ? epr.get(id) : epr?.[id], reuse: reuse instanceof Map ? reuse.get(id) : reuse?.[id], target: target instanceof Map ? target.get(id) : target?.[id], compost: prepared.compostabilityInputs(id) });
    return { ...Object.fromEntries(ids.map((id) => [id, forOne(id)])), compostability: await loadCompostability(client, tenantId, 'ACME-PKG-002', { at: AT }), reuseResult: await loadReuseSystemResult(client, tenantId, 'ACME-PKG-002', { at: AT }) };
  });
  const withCopy = JSON.stringify(await everyLoader());
  await setMarketRow('ACME-PKG-002', null);
  assert.equal(JSON.stringify(await everyLoader()), withCopy, 'ACME-PKG-002 reads as it does without the copy');
});
