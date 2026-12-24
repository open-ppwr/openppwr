// Measurement of the assessment write path: 200 packaging records under the whole K1 package, three runs, with the time of each
// run, the time of the freeze's recomputation over the same records, and the peak memory of the process. The same measurement
// is taken once with the reference writer (one result at a time) for comparison. Lines start with `PERF`.
//
// The measurement takes a quarter of an hour and asserts no time, so it runs only when asked for (PERF_FULL=yes). Without it the test makes
// one run over the 32 sample records and asserts what must hold at any size: the freeze finds none of the fresh results stale.
//
//   cd apps/api && PERF_FULL=yes node ../../scripts/testing/run-integration-tests.mjs api test/assessment-run-timing.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, test } from 'node:test';
import { appendAudit, createPool, migrate, withTenantTransaction } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { acmeRowVersion2, createAcmeCatalog, createAcmeSupplementalCsv, createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../src/app.mjs';
import { gapIdentity, persistPackagingResults, runAssessments } from '../src/assessment-service.mjs';
import { staleAgainstRecomputation } from '../src/dossier-service.mjs';
import { importCatalog, importMasterDataCsv, makeClient } from './v2-client.mjs';

const FULL = process.env.PERF_FULL === 'yes';
const RECORDS = FULL ? 200 : 32;
const RUNS = FULL ? 3 : 1;

const environments = [];
after(async () => {
  for (const env of environments) {
    env.server.closeAllConnections?.();
    await new Promise((done) => env.server.close(done));
    await env.pool.end();
    await env.workerPool.end();
    await env.database.stop();
    await rm(env.storageRoot, { recursive: true, force: true });
  }
});

// One tenant, the 32 ACME packaging records (28 by JSON, 4 by CSV) and the given rule package.
async function startEnvironment(name, rulePackageFile, { legacyColumns = false } = {}) {
  delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE;
  const database = await startTestDatabase(name);
  await migrate(database.adminUrl);
  const pool = createPool(database.runtimeUrl);
  const workerPool = createPool(database.workerUrl);
  const storageRoot = resolve('.runtime-test', `${name}-${randomUUID()}`);
  const big = [{ dimension: 'subject', windowMs: 60_000, max: 1_000_000 }];
  const rules = { ...DEFAULT_RATE_LIMIT_RULES };
  for (const key of Object.keys(rules)) rules[key] = big;
  const bootstrapSecret = `boot-${randomUUID()}-${randomUUID()}`;
  const app = createApp({
    pool, bootstrapToken: bootstrapSecret, storageRoot,
    rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules }),
  });
  const server = await new Promise((done) => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
  const env = { database, pool, workerPool, server, storageRoot, baseUrl: `http://127.0.0.1:${server.address().port}` };
  environments.push(env);
  const created = await fetch(`${env.baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': bootstrapSecret }, body: '{}' });
  const bootstrapped = await created.json();
  assert.equal(created.status, 201, JSON.stringify(bootstrapped));
  env.identities = bootstrapped.identities;
  env.client = makeClient({ baseUrl: env.baseUrl, tokenOf: (role) => env.identities[role].token });
  env.call = async (path, { method = 'GET', as = 'compliance_manager', body, headers = {} } = {}) => {
    const response = await fetch(`${env.baseUrl}${path}`, {
      method, headers: { authorization: `Bearer ${env.identities[as].token}`, ...headers }, body,
    });
    const text = await response.text();
    let parsed = text;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: parsed };
  };
  const jsonHeaders = { 'content-type': 'application/json' };
  const documents = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', rulePackageFile), 'utf8'));
  const loaded = await env.call('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: JSON.stringify(documents), headers: jsonHeaders });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  env.loaded = loaded.body;
  // The catalogue as a visitor loads it: 28 records by JSON, 4 by CSV. Version 2 answers 200 with the run (rowCounts), also for the CSV file.
  // The four demonstration rules (format 1) read the legacy columns `packaging_type` and `recycled_content_pct`, which a file of version 2 does not
  // write: with `legacyColumns` the figures of the 1.x fixture are set on them, as a database upgraded from 1.4.0 carries them, and the file is
  // applied once more with every record renamed so that the evidence requirements follow the data.
  env.importCatalogue = async (tag) => {
    const first = await importCatalog(env.client, createAcmeValidJsonImportV2(), { key: `${tag}-json` });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.rowCounts.rejected, 0);
    const second = await importMasterDataCsv(env.client, createAcmeSupplementalCsv(), { key: `${tag}-csv` });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.rowCounts.rejected, 0);
    if (!legacyColumns) return;
    const catalogue = createAcmeCatalog();
    for (const row of catalogue.packaging) await database.admin.query('UPDATE packaging SET recycled_content_pct = $1, packaging_type = $2 WHERE id = $3', [row.recycledContentPct ?? null, row.packagingType ?? null, row.id]);
    const renamed = { ...createAcmeValidJsonImportV2(), packaging: catalogue.packaging.map((row) => ({ ...acmeRowVersion2(row), name: `${row.name} (updated)` })) };
    const again = await importCatalog(env.client, { payload: renamed, decisions: Object.fromEntries(renamed.packaging.map((row) => [row.id, { conformityMayBeAffected: false, reassessmentRequired: false }])) }, { key: `${tag}-again`, as: 'compliance_manager' });
    assert.equal(again.status, 200, JSON.stringify(again.body));
  };
  env.count = async (sql) => Number((await database.admin.query(sql)).rows[0].n);
  await env.importCatalogue('first');
  assert.equal(await env.count('SELECT count(*)::int AS n FROM packaging'), 32);
  return env;
}

// The reference: the statements of the implementation that wrote one result at a time.
async function synchronizeGapsOneResult(client, identity, packagingId, assessmentId, result, at) {
  const failed = new Map();
  for (const item of (result.trace || []).filter((entry) => entry.passed === false)) {
    const discriminator = item.checkId || item.field || item.evidenceType || item.code;
    failed.set(discriminator, item);
  }
  const existing = await client.query('SELECT * FROM gaps WHERE packaging_id=$1 AND rule_id=$2 FOR UPDATE', [packagingId,result.ruleId]);
  const byKey = new Map(existing.rows.map((gap) => [gap.deduplication_key,gap]));
  for (const [discriminator, trace] of failed) {
    const current = byKey.get(discriminator);
    const event = { action: current?.status === 'closed' ? 'reopened' : 'assessment_linked', actorId: identity.actorId, assessmentId, at };
    if (current) {
      const status = ['closed','remediated'].includes(current.status) ? 'reopened' : current.status;
      await client.query(`UPDATE gaps SET current_assessment_id=$1,rule_version=$2,status=$3,history=$4::jsonb,updated_at=$5 WHERE id=$6`, [assessmentId,result.ruleVersion,status,JSON.stringify([...(current.history || []),event]),at,current.id]);
    } else {
      const key = gapIdentity(identity.tenantId,packagingId,result.ruleId,discriminator);
      await client.query(
        `INSERT INTO gaps (tenant_id,id,packaging_id,rule_id,rule_version,deduplication_key,current_assessment_id,status,history) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8::jsonb)`,
        [identity.tenantId,key.id,packagingId,result.ruleId,result.ruleVersion,key.deduplicationKey,assessmentId,JSON.stringify([{ action:'created', actorId:identity.actorId, assessmentId, code:trace.checkId || trace.code, at }])],
      );
    }
  }
  for (const gap of existing.rows) {
    if (!failed.has(gap.deduplication_key) && gap.status !== 'closed') {
      await client.query(`UPDATE gaps SET current_assessment_id=$1,status='closed',history=$2::jsonb,updated_at=$3 WHERE id=$4`, [assessmentId,JSON.stringify([...(gap.history || []),{action:'closed_by_reassessment',actorId:identity.actorId,assessmentId,at}]),at,gap.id]);
    }
  }
}
async function writeOneResultAtATime(client, identity, item, inputJson, entries, at) {
  const prior = new Map();
  for (const { assessmentId, rule, evidence, result } of entries) {
    const found = await client.query(`SELECT id FROM assessments WHERE packaging_id=$1 AND rule_id=$2 AND status='completed' ORDER BY evaluated_at DESC,id DESC LIMIT 1 FOR UPDATE`, [item.id, rule.id]);
    if (found.rowCount) await client.query(`UPDATE assessments SET status='superseded' WHERE id=$1`, [found.rows[0].id]);
    prior.set(rule.id, found.rows[0]?.id || null);
    await client.query(
      `INSERT INTO assessments (tenant_id,id,packaging_id,rule_id,rule_version,supersedes_id,input_snapshot,evidence_snapshot,evaluated_by,evaluated_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`,
      [identity.tenantId, assessmentId, item.id, rule.id, rule.version, found.rows[0]?.id || null, inputJson, JSON.stringify(evidence), identity.actorId, at.toISOString()],
    );
    await client.query(
      `INSERT INTO assessment_results (tenant_id,id,assessment_id,outcome,explanation,missing_inputs,missing_evidence,evidence_ids) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb)`,
      [identity.tenantId, randomUUID(), assessmentId, result.outcome, JSON.stringify(result.trace), JSON.stringify(result.missingInputs), JSON.stringify(result.missingEvidence), JSON.stringify(result.evidenceIds)],
    );
    await synchronizeGapsOneResult(client, identity, item.id, assessmentId, result, at.toISOString());
    await appendAudit(client, { action: 'assessment.completed', entityType: 'assessment', entityId: assessmentId, payload: { packagingId: item.id, ruleId: rule.id, ruleVersion: rule.version, outcome: result.outcome, evidenceIds: result.evidenceIds } });
  }
  return prior;
}

async function growCatalogue(env, total) {
  const admin = env.database.admin;
  const columns = (await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='packaging' ORDER BY ordinal_position`)).rows.map((row) => row.column_name);
  const list = columns.map((name) => `"${name}"`);
  const select = columns.map((name) => (name === 'id' ? `p.id || '-C' || g.n` : `p."${name}"`));
  for (let n = 1; (await admin.query('SELECT count(*)::int AS n FROM packaging')).rows[0].n < total; n += 1) {
    const missing = total - (await admin.query('SELECT count(*)::int AS n FROM packaging')).rows[0].n;
    await admin.query(`INSERT INTO packaging (${list.join(',')}) SELECT ${select.join(',')} FROM (SELECT * FROM packaging WHERE id NOT LIKE '%-C%' ORDER BY id LIMIT ${Math.min(32, missing)}) p, (SELECT ${n} AS n) g`);
  }
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM packaging')).rows[0].n, total);
}


const statementMs = new Map();
async function timingWriter(client, ...rest) {
  const proxy = new Proxy(client, { get(target, name) {
    if (name !== 'query') return Reflect.get(target, name);
    return async (text, values) => { const t = performance.now(); try { return await target.query(text, values); } finally { const key = String(text).replace(/\s+/g, ' ').slice(0, 60); statementMs.set(key, (statementMs.get(key) ?? 0) + performance.now() - t); } };
  } });
  return persistPackagingResults(proxy, ...rest);
}
async function measureEnvironment(label, writer) {
  const env = await startEnvironment(`perf-${label}`, 'ppwr-k1-rule-package.json');
  await growCatalogue(env, RECORDS);
  const identity = await createVerifiedContext(env.pool, env.identities.compliance_manager.token);
  const rows = [];
  for (let index = 0; index < RUNS; index += 1) {
    const at = new Date(Date.now() - 3_600_000 + index * 600_000);
    if (global.gc) global.gc();
    let heap = 0; let rss = 0;
    const sampler = setInterval(() => { const m = process.memoryUsage(); heap = Math.max(heap, m.heapUsed); rss = Math.max(rss, m.rss); }, 20);
    const started = performance.now();
    let run;
    try { run = await runAssessments(env.pool, identity, { at, writer }); } finally { clearInterval(sampler); }
    const runMs = Math.round(performance.now() - started);
    heap = Math.max(heap, 0);
    let recomputeHeap = 0;
    const sampler2 = setInterval(() => { recomputeHeap = Math.max(recomputeHeap, process.memoryUsage().heapUsed); }, 20);
    const started2 = performance.now();
    let stale;
    try { stale = await withTenantTransaction(env.pool, identity, (client) => staleAgainstRecomputation(client, identity, { at }), { deadline: 'extended' }); } finally { clearInterval(sampler2); }
    const recomputeMs = Math.round(performance.now() - started2);
    console.log(`PERF ${label} run=${index + 1} results=${run.results.length} run_ms=${runMs} run_heap_mb=${Math.round(heap / 1048576)} run_rss_mb=${Math.round(rss / 1048576)} recompute_ms=${recomputeMs} recompute_heap_mb=${Math.round(recomputeHeap / 1048576)} stale=${stale.length}`);
    assert.ok(run.results.length > 0 && run.results.length % RECORDS === 0, 'every packaging record has a result for every rule in force');
    assert.equal(Array.isArray(stale) ? stale.length : stale, 0, 'the freeze recomputation agrees with the run it follows');
    rows.push({ runMs, recomputeMs });
  }
  const counts = (await env.database.admin.query('SELECT (SELECT count(*) FROM assessments)::int AS a, (SELECT count(*) FROM gaps)::int AS g, (SELECT count(*) FROM audit_events)::int AS e')).rows[0];
  console.log(`PERF ${label} rows=${JSON.stringify(counts)}`);
  const sizes = (await env.database.admin.query("SELECT avg(octet_length(input_snapshot::text))::int AS text_bytes, avg(pg_column_size(input_snapshot))::int AS stored_bytes, avg(pg_column_size(evidence_snapshot))::int AS evidence_bytes, pg_total_relation_size('assessments') AS table_bytes FROM assessments")).rows[0];
  console.log(`PERF ${label} sizes=${JSON.stringify(sizes)}`);
  return rows;
}

test(`${RECORDS} packaging records x the whole K1 package: ${RUNS} run(s) and the freeze recomputation agree`, { timeout: 3_600_000 }, async () => {
  const batched = await measureEnvironment('batched', process.env.PERF_STATEMENTS ? timingWriter : undefined);
  if (process.env.PERF_STATEMENTS) for (const [key, ms] of [...statementMs.entries()].sort((a, b) => b[1] - a[1])) console.log(`PERF statement ms=${Math.round(ms)} ${key}`);
  if (!FULL || process.env.PERF_BATCHED_ONLY) return;
  const reference = await measureEnvironment('one-at-a-time', writeOneResultAtATime);
  console.log(`PERF median run_ms batched=${batched.map((r) => r.runMs).sort((a, b) => a - b)[1]} one-at-a-time=${reference.map((r) => r.runMs).sort((a, b) => a - b)[1]}`);
});
