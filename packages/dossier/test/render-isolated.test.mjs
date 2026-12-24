// The PDF of a dossier of schema 2 is drawn in a worker thread: the process keeps answering while it is drawn, the bytes are the same as when
// it is drawn in the calling thread, and a drawing that is too long or too big is refused with a code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDossierArtifacts, renderDossierPdf2Isolated } from '../src/index.mjs';
import { renderDossierPdf2 } from '../src/v2/build.mjs';
import { snapshot2 } from './support/archive.mjs';

// 100 packagings judged by 128 rules: the shape that stopped the API for seconds.
function wide(packagings, rules = 128) {
  const snapshot = snapshot2('en');
  snapshot.assessments = [];
  for (let p = 0; p < packagings; p += 1) for (let r = 0; r < rules; r += 1) snapshot.assessments.push({ id: `A-${p}-${r}`, packagingId: `PKG-${p}`, subject: { kind: 'packaging', packagingId: `PKG-${p}` }, ruleId: `OPENPPWR-RULE-${r}`, ruleVersion: '1.0.0', outcome: 'PASS', effect: 'binding', evaluatedAt: '2026-12-01T10:00:00.000Z' });
  snapshot.gaps = [];
  snapshot.packaging = [];
  snapshot.annexDocuments = [];
  snapshot.evidence = [];
  snapshot.subjectKinds = ['packaging'];
  return snapshot;
}

// The longest time the event loop of this process was blocked while `work` ran.
async function stallDuring(work) {
  let last = performance.now();
  let longest = 0;
  const ticker = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 20);
  const started = performance.now();
  try { await work(); } finally { await new Promise((resolve) => setTimeout(resolve, 60)); clearInterval(ticker); }
  return { stall: longest, total: performance.now() - started };
}

test('building a dossier of schema 2 does not stop the process: the stall is a fraction of the drawing time, and the bytes are the same', async () => {
  const snapshot = wide(100);
  const dossier = { ...snapshot, disclaimer: 'x' };
  let inThread;
  const before = await stallDuring(async () => { inThread = await renderDossierPdf2(dossier); });
  assert.ok(before.stall > 200, `the control: drawing in the calling thread stops the process (${Math.round(before.stall)} ms)`);
  let built;
  const after = await stallDuring(async () => { built = await buildDossierArtifacts(snapshot); });
  assert.ok(after.stall < before.stall / 2, `the process was stopped for ${Math.round(after.stall)} ms of ${Math.round(after.total)} ms, drawing in the thread stops it for ${Math.round(before.stall)} ms`);
  assert.ok(built.pdf.length > 1_000_000);
  const same = await renderDossierPdf2({ ...built.dossier });
  assert.ok(same.equals(built.pdf), 'the thread draws the same bytes as the calling thread');
  assert.ok(inThread.length > 1_000_000);
});

test('a drawing that takes longer than the limit, and one that holds more text than the limit, are refused with a code and a status', async () => {
  const dossier = { ...wide(20), disclaimer: 'x' };
  await assert.rejects(renderDossierPdf2Isolated(dossier, { timeoutMs: 5 }), (error) => error.code === 'DOSSIER_PDF_TIMED_OUT' && error.status === 503);
  await assert.rejects(renderDossierPdf2Isolated(dossier, { maxCharacters: 1000 }), (error) => error.code === 'DOSSIER_PDF_TOO_LARGE' && error.status === 413);
  const ok = await renderDossierPdf2Isolated(dossier);
  assert.match(ok.toString('latin1', 0, 8), /^%PDF-1\./u);
});

test('the builder passes the drawing it is given (the isolation can be replaced, and a refusal reaches the caller)', async () => {
  await assert.rejects(buildDossierArtifacts(snapshot2('en'), [{ name: 'dir/x y.txt', content: 'e' }], [], { renderPdf: async () => { throw Object.assign(new Error('refused'), { code: 'DOSSIER_PDF_TOO_LARGE' }); } }), (error) => error.code === 'DOSSIER_PDF_TOO_LARGE');
});
