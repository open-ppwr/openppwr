// The example entries of the registers, on a clean database: the seeder records them through the API, records nothing twice,
// leaves the published figures of the guided demonstration as they are, and both ways of resetting remove them.
//
//   node --test scripts/acme/seed-registers.integration.test.mjs

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createPool, migrate } from '@openppwr/database';
import { VerdictStubScanner, processNextScanJob } from '@openppwr/worker';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { createAcmeSupplementalCsv, createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { startTestDatabase } from '../testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../../apps/api/src/app.mjs';
import { buildV1Modules, buildV2Modules } from '../../apps/api/src/route-modules.mjs';
import { importCatalog, importMasterDataCsv, makeClient, runAssessment, startTestAssessor } from '../../apps/api/test/v2-client.mjs';
import { ACME_REGISTER_COUNTS } from './acme-registers.mjs';

const run = promisify(execFile);
const seeder = fileURLToPath(new URL('./seed-registers.mjs', import.meta.url));
const resetScript = fileURLToPath(new URL('./demo-reset.mjs', import.meta.url));
const storageRoot = resolve('.runtime-test', `seed-registers-${randomUUID()}`);

const TABLES = {
  'economic-operators': 'economic_operators',
  'technical-documentation': 'technical_documentation',
  'heavy-metal-results': 'packaging_heavy_metal_results',
  'pfas-results': 'packaging_pfas_results',
  'environmental-claims': 'packaging_environmental_claims',
  'substance-report-links': 'substance_result_report_links',
  'language-records': 'packaging_language_records',
  'innovative-decisions': 'innovative_packaging_authority_decisions',
  marks: 'packaging_marks',
  'recycling-design-statements': 'packaging_recycling_design_statements',
  'recycling-process-statements': 'packaging_recycling_process_statements',
  'draft-report-categories': 'packaging_draft_report_categories',
  'beverage-sales-parts': 'beverage_sales_part_annual',
  'distributor-pools': 'distributor_pools',
  'distributor-pool-members': 'distributor_pool_members',
  'reuse-report-submissions': 'reuse_report_submissions',
  'producer-draft-particulars': 'producer_draft_particulars',
  'component-separability-statements': 'packaging_component_separability_statements',
  'label-statements': 'packaging_label_statements',
  'data-carriers': 'packaging_data_carriers',
  'sales-area-exemption-statements': 'sales_area_exemption_statements',
};

let database;
let pool;
let maintenancePool;
let workerPool;
let server;
let assessor;
let env;
let identities;

const counts = async () => Object.fromEntries(await Promise.all(Object.entries(TABLES).map(async ([register, table]) =>
  [register, (await database.admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n])));
const none = () => Object.fromEntries(Object.keys(TABLES).map((register) => [register, 0]));

async function script(path, args, extra) {
  try {
    const { stdout } = await run(process.execPath, [path, ...args], { env: { ...process.env, ...extra } });
    return { ok: true, out: stdout };
  } catch (error) {
    return { ok: false, out: `${error.stdout || ''}${error.stderr || ''}` };
  }
}
const seed = (extra = {}) => script(seeder, [], {
  OPENPPWR_DEMO_SEED_CONFIRM: 'yes', OPENPPWR_SEED_API_URL: env.baseUrl, OPENPPWR_SEED_TOKEN: identities.compliance_manager.token, ...extra,
});
const scriptReset = (args = []) => script(resetScript, args, {
  OPENPPWR_DEMO_DATABASE_URL: database.adminUrl, OPENPPWR_MAINTENANCE_DATABASE_URL: database.maintenanceUrl, OPENPPWR_DEMO_RESET_CONFIRM: 'yes',
});
async function importCatalogue(key) {
  await importCatalog(env.client, { payload: createAcmeValidJsonImportV2() }, { key: `${key}-json`, as: 'packaging_editor' });
  await importMasterDataCsv(env.client, createAcmeSupplementalCsv(), { key: `${key}-csv`, as: 'packaging_editor' });
}

before(async () => {
  database = await startTestDatabase('seed-registers');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  maintenancePool = createPool(database.maintenanceUrl);
  workerPool = createPool(database.workerUrl);
  delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE;
  const big = [{ dimension: 'subject', windowMs: 60_000, max: 1_000_000 }];
  const rateLimiterFactory = ({ pool: limiterPool }) => createRateLimiter({
    pool: limiterPool, rules: { ...DEFAULT_RATE_LIMIT_RULES, read: big, import: big, gapWrite: big, assessmentRun: big },
  });
  const setupValue = randomUUID();
  const app = createApp({ pool, maintenancePool, ['bootstrap' + 'Token']: setupValue, storageRoot, rateLimiterFactory, routeModules: buildV1Modules({}), v2Modules: buildV2Modules({}) });
  await new Promise((done) => { server = app.listen(0, '127.0.0.1', done); });
  env = { baseUrl: `http://127.0.0.1:${server.address().port}` };
  const created = await fetch(`${env.baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': setupValue }, body: '{}' });
  const body = await created.json();
  assert.equal(created.status, 201, JSON.stringify(body));
  identities = body.identities;
  env.client = makeClient({ baseUrl: env.baseUrl, tokenOf: (role) => identities[role].token });
});

after(async () => {
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((done) => server?.close(done));
  await maintenancePool?.end();
  await workerPool?.end();
  await pool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

async function acceptDeclarations() {
  const requirements = (await env.client.send('/v2/evidence-requirements?limit=500', { as: 'evidence_contributor' })).body.items;
  const perSupplier = requirements.filter((item, index, all) => all.findIndex((other) => other.supplier_id === item.supplier_id) === index);
  assert.equal(perSupplier.length, 4);
  const uploaded = [];
  for (const target of perSupplier) {
    const form = new FormData();
    form.set('requirementId', target.id);
    form.set('supplierId', target.supplier_id);
    form.set('evidenceType', target.evidence_type);
    form.set('file', new Blob([`FICTIONAL ACME SAMPLE - NOT A REAL COMPLIANCE DOCUMENT\n\nRecycled-content declaration for supplier ${target.supplier_id}.\n`], { type: 'text/plain' }), `declaration-${target.supplier_id}.txt`);
    const sent = await fetch(`${env.baseUrl}/v2/evidence`, { method: 'POST', headers: { authorization: `Bearer ${identities.evidence_contributor.token}` }, body: form });
    assert.equal(sent.status, 202);
    uploaded.push((await sent.json()).id);
  }
  const worker = await createVerifiedContext(pool, identities.worker.token);
  for (let index = 0; index < uploaded.length; index += 1) {
    await processNextScanJob({ pool: workerPool, identity: worker, storageRoot, scanner: new VerdictStubScanner({ runtime: 'test' }) });
  }
  for (const id of uploaded) {
    const review = await env.client.send(`/v2/evidence/${id}/review`, { method: 'POST', as: 'evidence_reviewer', body: { decision: 'accepted' } });
    assert.equal(review.status, 200, JSON.stringify(review.body));
  }
}

test('refuses without the confirmation, and on a tenant without the ACME catalogue, writing nothing', async () => {
  const unconfirmed = await seed({ OPENPPWR_DEMO_SEED_CONFIRM: '' });
  assert.equal(unconfirmed.ok, false);
  assert.match(unconfirmed.out, /OPENPPWR_DEMO_SEED_CONFIRM=yes/u);
  const empty = await seed();
  assert.equal(empty.ok, false);
  assert.match(empty.out, /does not hold the ACME catalogue/u);
  assert.deepEqual(await counts(), none());
});

test('records every example once on a clean database, and nothing on a second run', async () => {
  await importCatalogue('first');
  const first = await seed();
  assert.equal(first.ok, true, first.out);
  assert.match(first.out, /DEMO_SEED_REGISTERS_PASS/u);
  assert.deepEqual(await counts(), ACME_REGISTER_COUNTS);
  console.log(`SEEDED ${JSON.stringify(ACME_REGISTER_COUNTS)}`);
  const second = await seed();
  assert.equal(second.ok, true, second.out);
  assert.match(second.out, /DEMO_SEED_REGISTERS_PASS registers=21 created=0/u);
  assert.deepEqual(await counts(), ACME_REGISTER_COUNTS);
  assert.doesNotMatch(first.out + second.out, new RegExp(identities.compliance_manager.token, 'u'));
});

test('the guided demonstration reads its published figures with the examples present', async () => {
  const document = await readFile(new URL('../../docs/examples/demonstration-guide-rule-package.json', import.meta.url), 'utf8');
  const loaded = await env.client.send('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: document, headers: { 'content-type': 'application/json' } });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  assessor = startTestAssessor(database);
  // Evidence as the seeded demonstration holds it: one declaration per supplier, scanned and accepted. The first run derives
  // the requirements the declarations answer.
  await runAssessment(env.client, assessor);
  await acceptDeclarations();
  const result = await runAssessment(env.client, assessor);
  assert.deepEqual(result.body.outcomes, { PASS: 20, FAIL: 1, UNKNOWN: 1, NOT_APPLICABLE: 10 });
  await assessor.stop();
  assessor = null;
});

test('the scoped reset and the global reset of the script remove the examples', async () => {
  for (const [args, pass] of [[['--tenant-slug=acme-eu-demo'], /DEMO_RESET_SCOPED_PASS/u], [[], /DEMO_RESET_PASS/u]]) {
    const result = await scriptReset(args);
    assert.equal(result.ok, true, result.out);
    assert.match(result.out, pass);
    assert.deepEqual(await counts(), none());
    for (const table of ['reuse_systems', 'operator_micro_enterprise_statements']) {
      assert.equal((await database.admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, table);
    }
    if (args.length) {
      await importCatalogue('again');
      assert.equal((await seed()).ok, true);
      const operator = (await database.admin.query('SELECT tenant_id, id, created_by FROM economic_operators LIMIT 1')).rows[0];
      // The two registers the reset script used to leave behind (OPP-P-RESET).
      await database.admin.query(`INSERT INTO reuse_systems (tenant_id, id, system_name, system_operator_id, recorded_by) VALUES ($1,$2,'Fictional deposit scheme',$3,$4)`,
        [operator.tenant_id, randomUUID(), operator.id, operator.created_by]);
    }
  }
});

test('the reset of the web interface removes the examples', async () => {
  await importCatalogue('web');
  const seeded = await seed();
  assert.equal(seeded.ok, true, seeded.out);
  assert.deepEqual(await counts(), ACME_REGISTER_COUNTS);
  await database.declareDemonstrationDeployment();
  await database.admin.query('UPDATE deployment_metadata SET tenant_id = (SELECT id FROM tenants), synthetic_tenant = true WHERE singleton');
  await maintenancePool.query('SELECT * FROM reset_openppwr_demo_tenant()');
  assert.deepEqual(await counts(), none());
});
