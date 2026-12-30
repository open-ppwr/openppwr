// Measurement, not a pass/fail comparison: how long a background assessment run takes on many packaging records under the whole K1 package,
// the peak memory of the assessor PROCESS (the container limit is 1 GB), and what a second, incremental run costs after one packaging changed.
// The assessor runs as the product runs it: `node apps/api/src/assessor.mjs` as a child process on the assessor principal, health on a port of its own.
// Peak memory is the peak working set the operating system reports for that process (Windows: PeakWorkingSet64; elsewhere VmHWM).
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/assessment-runs-measure.integration.test.mjs
//
// The gate runs a sample of 100 records, which proves that the runs work. The measurement itself (and the memory limit at that size) is
// OPENPPWR_MEASURE_PACKAGINGS=1000, to be run when the assessment engine changed and before a release that says anything about its speed.
//
// The assertions are the ones a measurement can make: the runs succeed, every pair is evaluated by the full runs, the incremental run evaluates
// far fewer pairs than the full run and the peak stays under the container limit. The numbers are printed as ASSESSMENT_RUN_MEASURE lines.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { ageInputChanges, getRun, loadK1AndAcme, request, startRunHarness } from './assessment-runs-harness.mjs';

const TOTAL = Number(process.env.OPENPPWR_MEASURE_PACKAGINGS ?? 100);
const LIMIT_BYTES = 1024 ** 3;
let h;
let child;
let verifierChild;

async function growCatalogue(total) {
  const columns = (await h.admin(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='packaging' ORDER BY ordinal_position`)).rows.map((row) => row.column_name);
  const list = columns.map((name) => `"${name}"`);
  const select = columns.map((name) => (name === 'id' ? `p.id || '-C' || g.n` : `p."${name}"`));
  for (let n = 1; ; n += 1) {
    const have = (await h.admin('SELECT count(*)::int AS n FROM packaging WHERE tenant_id = $1', [h.tenantId])).rows[0].n;
    if (have >= total) break;
    await h.admin(`INSERT INTO packaging (${list.join(',')}) SELECT ${select.join(',')} FROM (SELECT * FROM packaging WHERE tenant_id = $1 AND id NOT LIKE '%-C%' ORDER BY id LIMIT ${Math.min(35, total - have)}) p, (SELECT ${n} AS n) g`, [h.tenantId]);
  }
}

function peakBytes(pid) {
  if (process.platform === 'win32') {
    return Number(execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).PeakWorkingSet64`], { encoding: 'utf8' }).trim());
  }
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  return Number(/VmHWM:\s+(\d+) kB/u.exec(status)[1]) * 1024;
}

before(async () => {
  h = await startRunHarness('api-assessment-runs-measure');
  await loadK1AndAcme(h);
  await growCatalogue(TOTAL);
  await ageInputChanges(h);
  await h.admin('ANALYZE');
  // what autovacuum does on a table that grows by tens of thousands of rows in minutes: the planner keeps seeing the real size
  globalThis.analyzeTimer = setInterval(() => { h.admin('ANALYZE assessments, assessment_results, gaps').catch(() => {}); }, 5000); globalThis.analyzeTimer.unref?.();
  child = spawn(process.execPath, [resolve('src', 'assessor.mjs')], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, OPENPPWR_ASSESSOR_DATABASE_URL: h.database.assessorUrl, OPENPPWR_ASSESSOR_HEALTH_PORT: '39871', OPENPPWR_ASSESSOR_POLL_INTERVAL_MS: '200' },
  });
  verifierChild = spawn(process.execPath, [resolve('src', 'verifier.mjs')], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, OPENPPWR_VERIFIER_DATABASE_URL: h.database.verifierUrl, OPENPPWR_VERIFIER_HEALTH_PORT: '39872', OPENPPWR_VERIFIER_POLL_INTERVAL_MS: '200' },
  });
});
after(async () => {
  child?.kill();
  verifierChild?.kill();
  await h?.stop();
});

async function finish(kind) {
  const started = performance.now();
  const created = await request(h, { kind });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  let run;
  do {
    await new Promise((done) => setTimeout(done, 1000));
    run = await getRun(h, created.body.id);
  } while (['queued', 'running', 'verifying'].includes(run.status) && performance.now() - started < 3_000_000);
  const seconds = Math.round((performance.now() - started) / 100) / 10;
  assert.equal(run.status, 'succeeded', JSON.stringify(run));
  const peak = peakBytes(child.pid);
  console.log(`ASSESSMENT_RUN_MEASURE kind=${kind} packagings=${TOTAL} pairs=${run.totalPairs} seconds=${seconds} outcomes=${JSON.stringify(run.outcomeCounts)} assessor_peak_mb=${Math.round(peak / 1048576)}`);
  const verifierPeak = peakBytes(verifierChild.pid);
  console.log(`ASSESSMENT_RUN_MEASURE_VERIFIER kind=${kind} verifier_peak_mb=${Math.round(verifierPeak / 1048576)}`);
  assert.ok(verifierPeak < LIMIT_BYTES, 'the verifier peaked over the 1 GB limit of its container');
  assert.ok(peak < LIMIT_BYTES, `the assessor peaked at ${Math.round(peak / 1048576)} MB, over the 1 GB limit of its container`);
  return { run, seconds, peak };
}

test(`${TOTAL} packagings under the whole K1 package: a full run, a second full run, then an incremental run after one packaging changed`, { timeout: 3_300_000 }, async () => {
  const rows = (await h.admin('SELECT count(*)::int AS n FROM packaging WHERE tenant_id = $1', [h.tenantId])).rows[0].n;
  assert.ok(rows >= TOTAL, `control: ${rows} packagings`);
  const first = await finish('full');
  assert.equal(first.run.donePairs, first.run.totalPairs);
  const second = process.env.OPENPPWR_MEASURE_SINGLE_FULL ? first : await finish('full');
  await ageInputChanges(h);
  await h.admin('ANALYZE');
  await h.admin(`UPDATE packaging SET recycled_content_pct = 5 WHERE tenant_id = $1 AND id = (SELECT min(id) FROM packaging WHERE tenant_id = $1)`, [h.tenantId]);
  const incremental = await finish('incremental');
  const evaluated = incremental.run.totalPairs - (incremental.run.outcomeCounts.skipped ?? 0);
  console.log(`ASSESSMENT_RUN_MEASURE_SUMMARY full_first_s=${first.seconds} full_second_s=${second.seconds} incremental_s=${incremental.seconds} incremental_evaluated=${evaluated} of ${incremental.run.totalPairs}`);
  const written = (await h.admin('SELECT count(*)::int AS n FROM assessments WHERE run_id = $1', [incremental.run.id])).rows[0].n;
  const confirmed = incremental.run.outcomeCounts.confirmed ?? 0;
  console.log(`ASSESSMENT_RUN_MEASURE_INCREMENTAL computed=${evaluated} confirmed=${confirmed} written=${written} skipped=${incremental.run.outcomeCounts.skipped ?? 0} of ${incremental.run.totalPairs}`);
  assert.ok(evaluated < incremental.run.totalPairs, 'control: the incremental run skipped pairs');
  // one packaging changed: only its pairs may be written, every other pair is skipped or confirmed without a new row
  assert.ok(written <= 200, `control: the incremental run wrote ${written} assessments after one packaging changed`);
  assert.ok(confirmed > 0, 'control: the incremental run confirmed no pair');
  assert.ok(second.run.totalPairs === first.run.totalPairs);
});
