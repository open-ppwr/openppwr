// The stored results of one assessment run are the same whether the packaging's results are written together or one at a time.
//
// Two databases are loaded with the same data and the same rule package and assessed at the same instant: one through the writer a
// run uses, one through a reference writer that issues the statements of the one-result-at-a-time implementation (a lock read,
// an update, two inserts, the gap reconciliation and one audit call per result). A second run follows on changed data, so the
// `supersedes_id` chain, the reopening and closing of gaps and their history are exercised too (with the four demonstration rules a third run reopens a closed gap). Everything the run stores is then
// compared field by field: assessments (inputs, evidence snapshots, chain), results, gaps with their history, and the audit
// events of the run in their order, with every random identifier replaced by the key it stands for. The audit chain of both
// databases must verify. The scenario with 200 packaging records and the whole K1 package prints the time and the heap each writer
// needed.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/assessment-batch-write.integration.test.mjs

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, test } from 'node:test';
import { appendAudit, createPool, migrate, verifyAuditChain, withTenantTransaction } from '@openppwr/database';
import { createRateLimiter, DEFAULT_RATE_LIMIT_RULES } from '@openppwr/security';
import { acmeRowVersion2, createAcmeCatalog, createAcmeSupplementalCsv, createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../src/app.mjs';
import { gapIdentity, runAssessments } from '../src/assessment-service.mjs';
import { importCatalog, importMasterDataCsv, makeClient } from './v2-client.mjs';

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
async function startEnvironment(name, rulePackageFile, { legacyColumns = true } = {}) {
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

// Everything a run stores, with random identifiers replaced by what they stand for.
async function snapshotStorage(env) {
  const q = async (sql) => (await env.database.admin.query(sql)).rows;
  const assessments = await q('SELECT * FROM assessments ORDER BY packaging_id, rule_id, evaluated_at, id');
  const generation = new Map();
  const key = new Map();
  for (const row of assessments) {
    const pair = `${row.packaging_id}|${row.rule_id}`;
    const n = (generation.get(pair) ?? 0) + 1;
    generation.set(pair, n);
    key.set(row.id, `${pair}|${n}`);
  }
  const named = (id) => (id === null || id === undefined ? null : key.get(id) ?? `UNKNOWN:${id}`);
  const actor = (id) => (id === null ? null : 'actor');
  const results = new Map((await q('SELECT * FROM assessment_results')).map((row) => [row.assessment_id, row]));
  const normalizeHistory = (history) => (history || []).map((event) => ({ ...event, assessmentId: named(event.assessmentId), actorId: actor(event.actorId ?? null) }));
  const audit = (await q(`SELECT sequence, action, entity_type, entity_id, payload, actor_id FROM audit_events WHERE action = 'assessment.completed' ORDER BY sequence`));
  return {
    assessments: assessments.map((row) => ({
      key: key.get(row.id), packaging_id: row.packaging_id, rule_id: row.rule_id, rule_version: row.rule_version, supersedes: named(row.supersedes_id), status: row.status,
      input_snapshot: row.input_snapshot, evidence_snapshot: row.evidence_snapshot, evaluated_by: actor(row.evaluated_by), evaluated_at: row.evaluated_at.toISOString(),
      result: (({ outcome, explanation, missing_inputs, missing_evidence, evidence_ids }) => ({ outcome, explanation, missing_inputs, missing_evidence, evidence_ids }))(results.get(row.id) ?? {}),
    })),
    gaps: (await q('SELECT * FROM gaps ORDER BY packaging_id, rule_id, deduplication_key')).map((row) => ({
      identity: `${row.packaging_id}|${row.rule_id}|${row.deduplication_key}`, rule_version: row.rule_version, current: named(row.current_assessment_id), status: row.status,
      owner_id: row.owner_id, remediation_notes: row.remediation_notes, remediation_evidence_ids: row.remediation_evidence_ids, history: normalizeHistory(row.history),
      // A gap that was only created has the time of the database as its update time (the column default), in both writers: it differs between two
      // runs by the time between them and is compared as what it is. A gap that a run updated carries the time of the run, and is compared as it is.
      updated_at: (row.history || []).at(-1)?.action === 'created' ? 'DATABASE_DEFAULT_NOW' : row.updated_at.toISOString(), idMatchesIdentity: row.id.startsWith('GAP-') && row.id.length === 28,
    })),
    audit: audit.map((row) => ({ action: row.action, entity_type: row.entity_type, entity: named(row.entity_id), payload: row.payload, actor: actor(row.actor_id) })),
    auditByAction: (await q('SELECT action, count(*)::int AS n FROM audit_events GROUP BY action ORDER BY action')),
  };
}

// 200 packaging records from the 32 of the demonstration set: the records are copied under new identifiers.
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

async function runWith(env, writer, at, label) {
  const identity = await createVerifiedContext(env.pool, env.identities.compliance_manager.token);
  let peak = 0;
  const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().heapUsed); }, 25);
  const started = performance.now();
  let run;
  try { run = await runAssessments(env.pool, identity, { at, writer }); } finally { clearInterval(sampler); }
  const ms = Math.round(performance.now() - started);
  console.log(`ASSESSMENT_WRITE ${label} results=${run.results.length} ms=${ms} heap_peak_mb=${Math.round(peak / 1048576)}`);
  return { run, ms, peak };
}

async function scenario({ name, rulePackageFile, packagingTotal = 32, runs = 2 }) {
  const reference = await startEnvironment(`${name}-ref`, rulePackageFile);
  const batched = await startEnvironment(`${name}-new`, rulePackageFile);
  for (const env of [reference, batched]) if (packagingTotal > 32) await growCatalogue(env, packagingTotal);
  const first = new Date(Date.now() - 3_600_000);
  const timings = [];
  // ACME-PKG-009 is the record of the demonstration set whose mass balance fails: taking its mass away closes that gap, giving it back reopens it.
  const offBalance = await reference.count(`SELECT mass_g AS n FROM packaging WHERE id = 'ACME-PKG-009'`);
  for (let index = 0; index < runs; index += 1) {
    const at = new Date(first.getTime() + index * 600_000);
    if (index === 1) {
      // Changed data between runs: outcomes flip, gaps reopen and close, every result of the second run supersedes one of the first.
      for (const env of [reference, batched]) {
        await env.database.admin.query(`UPDATE packaging SET recycled_content_pct = CASE WHEN recycled_content_pct IS NULL THEN 33 ELSE recycled_content_pct + 17 END WHERE id IN (SELECT id FROM packaging ORDER BY id LIMIT 12)`);
        await env.database.admin.query(`UPDATE packaging SET mass_g = NULL WHERE id IN (SELECT id FROM packaging ORDER BY id OFFSET 12 LIMIT 5) OR id = 'ACME-PKG-009'`);
        // The K1 package reads neither of the two columns above. An identification element recorded for eight packaging records turns the
        // failing check of Article 15(5) into a passing one, so that the second run has gaps to close under that package too.
        await env.database.admin.query(
          `INSERT INTO packaging_identification (tenant_id, id, packaging_id, element, element_kind, medium, recorded_by)
           SELECT tenant_id, md5('batch-write-identification|' || id)::uuid, id, 'LOT-1', 'batch_number', 'on_packaging', $1::uuid
             FROM packaging ORDER BY id LIMIT 8`, [env.identities.compliance_manager.id]);
      }
    } else if (index === 2) {
      for (const env of [reference, batched]) await env.database.admin.query(`UPDATE packaging SET mass_g = $1 WHERE id = 'ACME-PKG-009'`, [offBalance]);
    }
    const old = await runWith(reference, writeOneResultAtATime, at, `${name} run=${index + 1} writer=one-at-a-time`);
    const fresh = await runWith(batched, undefined, at, `${name} run=${index + 1} writer=per-packaging`);
    timings.push({ old: old.ms, fresh: fresh.ms });
    assert.deepEqual(
      fresh.run.results.map((item) => [item.packagingId, item.ruleId, item.ruleVersion, item.outcome, item.evidenceIds, item.trace, item.supersedesId === null]),
      old.run.results.map((item) => [item.packagingId, item.ruleId, item.ruleVersion, item.outcome, item.evidenceIds, item.trace, item.supersedesId === null]),
      'the response of the run',
    );
    assert.deepEqual(fresh.run.outcomes, old.run.outcomes);
  }
  const a = await snapshotStorage(reference);
  const b = await snapshotStorage(batched);
  assert.ok(a.assessments.length > 0 && a.gaps.length > 0 && a.audit.length === a.assessments.length, 'control: the reference stored assessments, gaps and one audit event each');
  assert.ok(runs < 2 || a.assessments.some((row) => row.supersedes !== null), 'control: the second run chained to the first');
  const recorded = new Set(a.gaps.flatMap((gap) => gap.history.map((event) => event.action)));
  assert.ok(runs < 2 || recorded.has('closed_by_reassessment'), 'control: the second run closed a gap');
  if (runs >= 2 && rulePackageFile === 'ppwr-k1-rule-package.json') {
    const identified = a.gaps.filter((gap) => gap.identity.includes('|PPWR-K1-A15-5-IDENTIFICATION|') && gap.status === 'closed');
    assert.equal(identified.length, 8, 'control: the recorded identification element closed the gap of Article 15(5) of eight packaging records');
  }
  assert.ok(runs < 3 || recorded.has('reopened'), 'control: the third run reopened a gap');
  assert.deepEqual(b.assessments, a.assessments, 'assessments, inputs, evidence snapshots, results and the supersedes chain');
  assert.deepEqual(b.gaps, a.gaps, 'gaps and their history');
  assert.deepEqual(b.audit, a.audit, 'audit events of the run, in order');
  assert.deepEqual(b.auditByAction, a.auditByAction, 'audit events of every action');
  for (const env of [reference, batched]) {
    const verified = await withTenantTransaction(env.pool, await createVerifiedContext(env.pool, env.identities.compliance_manager.token), (client) => verifyAuditChain(client));
    assert.equal(verified.valid, true, JSON.stringify(verified).slice(0, 300));
  }
  return { timings, results: a.assessments.length };
}

test('the stored result of a run is identical for the batched writer and the one-result-at-a-time writer: the four demonstration rules', async () => {
  const outcome = await scenario({ name: 'wb-demo4', rulePackageFile: 'demonstration-rule-package.json', runs: 3 });
  assert.ok(outcome.results > 0);
});

test('the stored result of a run is identical for the batched writer and the one-result-at-a-time writer: the whole K1 package, two runs', async () => {
  const outcome = await scenario({ name: 'wb-k1', rulePackageFile: 'ppwr-k1-rule-package.json' });
  assert.ok(outcome.results > 32 * 40);
});

test('200 packaging records under the whole K1 package: same storage, and the batched writer is at least twice as fast', { timeout: 1_800_000 }, async () => {
  const outcome = await scenario({ name: 'wb-k1-200', rulePackageFile: 'ppwr-k1-rule-package.json', packagingTotal: 200, runs: 1 });
  const { old, fresh } = outcome.timings[0];
  console.log(`ASSESSMENT_WRITE_SPEEDUP one_at_a_time_ms=${old} per_packaging_ms=${fresh} factor=${(old / fresh).toFixed(2)}`);
  assert.ok(fresh * 2 <= old, `the batched writer took ${fresh} ms against ${old} ms`);
});
