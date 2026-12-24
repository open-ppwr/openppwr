// The whole dossier of schema 2 is built in a child process: the process that asks keeps answering (the longest stop is a fraction of a second at 200 packagings
// judged by 128 rules, where building in the calling thread stops it for more than a second), the bytes are the bytes of the in-thread build, a review that differs
// from the database is refused, and a file outside the places of a dossier does not verify.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDossierArtifacts, buildDossierIsolated as buildIn, compareWithDatabase, snapshotSha256, stableStringify, verifyDossierArchive } from '../src/index.mjs';
import { crc32, crc32Reference } from '../src/verify/zip.mjs';
import { fileOf, rewrite, setJson, snapshot2 } from './support/archive.mjs';

// The build writes its files into a directory; the tests read them back and remove the directory.
async function buildDossierIsolated(input, options) {
  const outputDir = await mkdtemp(join(tmpdir(), 'dossier-test-'));
  try {
    const answer = await buildIn({ ...input, outputDir }, options);
    for (const file of answer.files) file.bytes = await readFile(file.path);
    answer.leftover = (await readdir(outputDir)).filter((name) => name.startsWith('.b-'));
    return answer;
  } finally { await rm(outputDir, { recursive: true, force: true }); }
}

function wide(packagings, rules = 128) {
  const snapshot = snapshot2('en');
  snapshot.assessments = [];
  for (let p = 0; p < packagings; p += 1) for (let r = 0; r < rules; r += 1) snapshot.assessments.push({ id: `A-${p}-${r}`, packagingId: `PKG-${p}`, subject: { kind: 'packaging', packagingId: `PKG-${p}` }, ruleId: `OPENPPWR-RULE-${r}`, ruleVersion: '1.0.0', outcome: 'PASS', effect: 'binding', evaluatedAt: '2026-12-01T10:00:00.000Z' });
  snapshot.gaps = []; snapshot.packaging = []; snapshot.annexDocuments = []; snapshot.evidence = []; snapshot.subjectKinds = ['packaging'];
  return snapshot;
}

// The longest time the event loop was blocked while `work` ran, with a light task every 50 ms (what another request of the process would feel).
async function stallDuring(work) {
  let last = performance.now();
  let longest = 0;
  const ticker = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 50);
  try { await work(); } finally { await new Promise((resolve) => setTimeout(resolve, 80)); clearInterval(ticker); }
  return longest;
}

test('building and checking in the calling thread stops the process; in the child process it does not, and the archive is byte for byte the same', async () => {
  const snapshot = wide(200);
  const recorded = snapshotSha256(snapshot);
  let inCaller;
  const stopped = await stallDuring(async () => {
    inCaller = await buildDossierArtifacts(snapshot);
    await verifyDossierArchive(inCaller.zip, { expectedSnapshotSha256: recorded, reproducePdf: false });
  });
  assert.ok(stopped > 200, `the control: the build in the calling thread stops the process (${Math.round(stopped)} ms)`);
  let isolated;
  const stall = await stallDuring(async () => { isolated = await buildDossierIsolated({ snapshotText: stableStringify(snapshot), recordedSha256: recorded }); });
  assert.ok(stall < Math.min(500, stopped / 2), `the longest stop with the build in a child process was ${Math.round(stall)} ms`);
  const zip = isolated.files.find((file) => file.type === 'zip');
  assert.equal(Buffer.compare(zip.bytes, inCaller.zip), 0, 'the archive is the same bytes');
  assert.equal(zip.sha256, createHash('sha256').update(inCaller.zip).digest('hex'));
  assert.equal(isolated.snapshotSha256, recorded);
  assert.equal(isolated.manifestSha256, createHash('sha256').update(inCaller.manifest).digest('hex'));
});

test('a review whose digest is not the recorded one is refused, with its code', async () => {
  const snapshot = snapshot2('en');
  await assert.rejects(buildDossierIsolated({ snapshotText: stableStringify(snapshot), recordedSha256: '0'.repeat(64) }), (error) => error.code === 'REVIEW_SNAPSHOT_INTEGRITY_MISMATCH');
  await assert.rejects(buildDossierIsolated({ snapshotText: stableStringify({ ...snapshot, schemaVersion: '9.9.9' }) }), (error) => error.code === 'DOSSIER_SNAPSHOT_INVALID' && error.status === 422);
});

test('a review compared with the rows it was made from: a forged result, gap, rule, evidence file or packaging is a difference (S20b-01)', () => {
  const snapshot = snapshot2('en');
  const rows = {
    assessments: snapshot.assessments.map((item) => { const { kind, ...rest } = item.subject; return [item.id, item.ruleId, item.ruleVersion, kind, rest, item.outcome]; }),
    gaps: snapshot.gaps.map((item) => { const { kind, ...rest } = item.subject; return [item.id, item.ruleId, item.ruleVersion, kind, rest]; }),
    evidence: snapshot.evidence.map((item) => [item.id, item.sha256]),
    packaging: snapshot.packaging.map((item) => item.id),
    rules: snapshot.rules.map((item) => [item.rule_id, item.version]),
  };
  assert.deepEqual(compareWithDatabase(snapshot, rows), [], 'the control: the review that was made from these rows has no difference');
  const forged = structuredClone(snapshot);
  forged.assessments[1].outcome = forged.assessments[1].outcome === 'PASS' ? 'FAIL' : 'PASS';
  forged.assessments.push({ ...forged.assessments[0], id: 'A-forged' });
  forged.gaps[0].ruleId = 'R-OTHER';
  forged.evidence[0].sha256 = 'f'.repeat(64);
  forged.packaging.push({ id: 'NOT-THERE' });
  forged.rules.push({ rule_id: 'R-NEW', version: '1.0.0' });
  const kinds = compareWithDatabase(forged, rows).map((difference) => `${difference.kind}:${difference.id}`).sort();
  assert.deepEqual(kinds, ['assessment:A-02', 'assessment:A-forged', 'evidence:E-1', 'gap:G-01', 'packaging:NOT-THERE', 'rule:R-NEW 1.0.0']);
  // Rows recorded after the freeze are not a difference.
  assert.deepEqual(compareWithDatabase(snapshot, { ...rows, assessments: [...rows.assessments, ['A-later', 'R-X', '1.0.0', 'packaging', {}, 'PASS']] }), []);
});

test('the evidence handed to the process is checked there: a file that is not what the review quotes is refused', async () => {
  const snapshot = snapshot2('en');
  const content = Buffer.from('e');
  const evidence = (sha256) => [{ name: 'E-1-x y.txt', content: new Uint8Array(content), expect: { sizeBytes: 1, sha256 } }];
  const good = await buildDossierIsolated({ snapshotText: stableStringify(snapshot), evidence: evidence(createHash('sha256').update('e').digest('hex')) });
  assert.ok(good.files.length === 4);
  await assert.rejects(buildDossierIsolated({ snapshotText: stableStringify(snapshot), evidence: evidence('0'.repeat(64)) }), (error) => error.code === 'EVIDENCE_INTEGRITY_MISMATCH');
});

test('a file outside dossier.json, dossier.pdf, evidence/ and annex/ makes the archive invalid, even when the manifest lists it (S20b-09)', async () => {
  const built = await buildDossierArtifacts(snapshot2('en'), [{ name: 'E-1-x y.txt', content: Buffer.from('e') }]);
  assert.equal((await verifyDossierArchive(built.zip, { reproducePdf: false })).valid, true, 'the control: the archive as built verifies');
  const stray = rewrite(built.zip, (files) => {
    files.push({ name: 'zz-certificate.pdf', content: Buffer.from('%PDF-1.4 certificate') });
    const manifest = JSON.parse(fileOf(files, 'checksum-manifest.json').content.toString('utf8'));
    manifest.files.push({ name: 'zz-certificate.pdf', sha256: createHash('sha256').update('%PDF-1.4 certificate').digest('hex'), sizeBytes: 20 });
    manifest.files.sort((a, b) => (a.name < b.name ? -1 : 1));
    setJson(files, 'checksum-manifest.json', manifest);
    return files;
  });
  const verified = await verifyDossierArchive(stray, { reproducePdf: false });
  assert.equal(verified.valid, false);
  assert.ok(verified.errors.some((error) => error.code === 'ARCHIVE_FILE_UNEXPECTED'), JSON.stringify(verified.errors));
});

test('the CRC-32 of the archive is the native one when there is one, and equal to the reference loop', () => {
  const data = Buffer.from('OpenPPWR dossier '.repeat(1000));
  assert.equal(crc32(data), crc32Reference(data));
  assert.equal(crc32(Buffer.alloc(0)), 0);
  if (typeof zlib.crc32 === 'function') assert.equal(crc32(data), zlib.crc32(data) >>> 0);
});

test('a review and evidence over the budget are refused before anything is started, with their own code and the numbers', async () => {
  const snapshot = snapshot2('en');
  const text = stableStringify(snapshot);
  const evidence = [{ name: 'E-1-x y.txt', content: Buffer.from('e'), expect: { sizeBytes: 1, sha256: createHash('sha256').update('e').digest('hex') } }];
  const ok = await buildDossierIsolated({ snapshotText: text, evidence }, { inputBudgetBytes: text.length + 1 });
  assert.equal(ok.files.length, 4, 'the control: a budget that fits the review and the evidence builds');
  await assert.rejects(buildDossierIsolated({ snapshotText: text, evidence }, { inputBudgetBytes: text.length }), (error) => error.code === 'DOSSIER_INPUT_TOO_LARGE' && error.status === 413 && error.details.evidenceBytes === 1);
});

test('a build that outgrows the memory of its process ends with a refusal, nothing is left on disk, and the calling process builds the next one', async () => {
  const snapshot = wide(120, 128);
  const text = stableStringify(snapshot);
  const recorded = snapshotSha256(snapshot);
  const before = process.memoryUsage().rss;
  await assert.rejects(buildDossierIsolated({ snapshotText: text, recordedSha256: recorded }, { maxOldGenerationSizeMb: 24 }), (error) => error.code === 'DOSSIER_PDF_TOO_LARGE' && error.status === 413);
  const again = await buildDossierIsolated({ snapshotText: stableStringify(snapshot), recordedSha256: recorded });
  assert.equal(again.files.length, 4, 'the process that asked is alive and builds');
  assert.deepEqual(again.leftover, [], 'the working directory is removed');
  assert.ok(process.memoryUsage().rss - before < 400_000_000, 'the failed build did not take the memory of the caller');
});
