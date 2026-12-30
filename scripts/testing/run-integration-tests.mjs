// Runs a workspace's integration files, several at a time, one PostgreSQL cluster per lane.
//
//   node ../../scripts/testing/run-integration-tests.mjs <label> <test path or pattern>...
//
// Why this exists rather than `node --test` directly: see the header of embedded-postgres.mjs. In short,
// every file used to start a cluster of its own, and the twentieth `initdb` on a loaded host crossed the
// 30-second bound that guards it — a green suite turning red with nothing wrong in the code under test.
// This process starts the clusters once, publishes the address of one to each child through the environment,
// and each file creates its own database inside it.
//
// Lanes, not concurrency inside one cluster: roles are global to a cluster and several files change them on
// purpose, so a cluster runs one file at a time. Files run side by side only on different clusters.
// OPENPPWR_TEST_SHARDS (1 to 8) sets the number of lanes; the default follows the processors and the free memory.
//
// This process owns the clusters and nothing else owns them, so:
//
//   - the output of a file is held back and written in one piece when the file ends, so that the reports of
//     files running side by side do not interleave; the totals of all files are written at the end;
//   - the clusters are stopped in a `finally`, so a child that fails, throws or is killed still releases them;
//   - SIGINT and SIGTERM are handled, because a developer pressing Ctrl+C is the ordinary way this run
//     ends early and an orphaned cluster is what that used to leave behind;
//   - any file that fails, is killed or reports no test makes this process exit non-zero. A wrapper that
//     swallows a failure is worse than no wrapper.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { startTestCluster, SHARED_CLUSTER_VARIABLE } from './embedded-postgres.mjs';

const [label, ...targets] = process.argv.slice(2);
if (!label || targets.length === 0) {
  console.error('usage: run-integration-tests.mjs <label> <test path or pattern>...');
  process.exit(2);
}

// Longest first, so that a long file does not start last and run alone. Seconds measured on a workstation; a file
// not listed counts as short. A stale entry costs time, never a result.
const SECONDS = {
  'assessment-batch-write': 344, 'assessment-runs-equivalence-second-gate': 260, 'assessment-runs-equivalence-clock': 230,
  'upgrade-check': 203, 'assessment-runs-equivalence-controls': 200, 'assessment-runs-equivalence-changes': 190,
  'assessment-runs-measure': 90, 'freeze-recomputation-timing': 61, 'assessor-write-limits': 60, 'acme-full-rule-sets': 59,
};
const weight = (file) => SECONDS[basename(file).replace('.integration.test.mjs', '')] ?? 10;

function expand(target) {
  if (!target.includes('*')) return [target];
  const pattern = new RegExp(`^${basename(target).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return readdirSync(dirname(target)).filter((name) => pattern.test(name)).sort().map((name) => join(dirname(target), name));
}

const files = targets.flatMap(expand).sort((a, b) => weight(b) - weight(a));
if (files.length === 0) {
  console.error(`TEST_FILES_NONE targets=${targets.join(' ')}`);
  process.exit(1);
}

const requested = process.env.OPENPPWR_TEST_SHARDS;
if (requested !== undefined && !/^[1-8]$/.test(requested)) {
  console.error('OPENPPWR_TEST_SHARDS must be a number from 1 to 8.');
  process.exit(2);
}
// A lane is a test process, a database server and the processes a file starts: about two gigabytes. The gate runs the
// browser stages beside this suite; six lanes on a workstation with 7 GB free ran it out of memory.
const automatic = Math.min(4, Math.floor(availableParallelism() / 2), Math.floor(freemem() / 2e9));
const lanes = Math.min(files.length, requested ? Number(requested) : Math.max(1, automatic));

const clusters = [];
const children = new Set();
let stopping = false;

async function releaseClusters() {
  if (stopping) return;
  stopping = true;
  for (const cluster of clusters) await cluster.stop();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    for (const child of children) child.kill(signal);
    // Not awaited: a signal handler cannot hold the process open indefinitely, and stop() is itself
    // bounded at every step. Exiting non-zero is correct — the run did not finish.
    releaseClusters().finally(() => process.exit(130));
  });
}

const totals = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
const failed = [];

function runFile(file, cluster) {
  const startedAt = Date.now();
  return new Promise((settle, fail) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=spec', file], {
      stdio: ['ignore', 'pipe', 'pipe'],
      // Since 1.1.1 bootstrap installs no rule. The suites that exercise the assessment engine need one in
      // force, so the runner asks for the legacy test rule through the explicit switch. Tests that assert the
      // fresh-installation behaviour delete the variable themselves (apps/api/test/no-rule-bootstrap...).
      env: { ...process.env, [SHARED_CLUSTER_VARIABLE]: cluster.url, OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE: 'legacy-demo-rule-not-for-production' },
    });
    children.add(child);
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.on('error', fail);
    // A child killed by a signal reports a null exit code; that is a failure, not a success.
    child.on('close', (exitCode, signal) => {
      children.delete(child);
      const output = Buffer.concat(chunks).toString('utf8');
      const counts = {};
      for (const [, name, value] of output.matchAll(/^ℹ (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)) counts[name] = Number(value);
      for (const name of Object.keys(totals)) totals[name] += counts[name] ?? 0;
      const ok = !signal && exitCode === 0 && counts.tests > 0;
      if (!ok) failed.push(file);
      process.stdout.write(`\nTEST_FILE_BEGIN ${file}\n${output}TEST_FILE_END ${file} status=${ok ? 'PASS' : 'FAIL'} exit=${signal ?? exitCode} seconds=${Math.round((Date.now() - startedAt) / 1000)}\n`);
      settle();
    });
  });
}

let code = 1;
try {
  // One after another: initdb is the step that times out on a loaded machine.
  for (let lane = 0; lane < lanes; lane += 1) clusters.push(await startTestCluster(`${label}-${lane + 1}`));
  console.error(`TEST_CLUSTERS label=${label} lanes=${lanes} files=${files.length}`);
  const queue = [...files];
  await Promise.all(clusters.map(async (cluster) => {
    while (queue.length > 0) await runFile(queue.shift(), cluster);
  }));
  console.log(`\n${Object.entries(totals).map(([name, value]) => `ℹ ${name} ${value}`).join('\n')}`);
  for (const file of failed) console.log(`TEST_FILE_FAILED ${file}`);
  code = failed.length === 0 && totals.fail === 0 ? 0 : 1;
} finally {
  await releaseClusters();
}

process.exit(code);
