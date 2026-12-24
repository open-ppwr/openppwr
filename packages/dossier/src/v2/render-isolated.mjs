// SPDX-License-Identifier: Apache-2.0
//
// The PDF of a dossier of schema 2, drawn in a worker thread with a time limit and a memory limit.
//
// Why: drawing is synchronous CPU work in proportion to the number of results and gaps (measured: 100 packagings with 128 rules = 3.4 s,
// 500 = 16.8 s, 1000 = 40 s and 872 MB in the thread of the API). Done there it stops every request of every tenant. In a worker the API
// keeps answering, a dossier that takes too long is stopped (the thread is terminated) and one that needs too much memory is stopped by the
// memory limit of the thread, not of the process. The refusal is a coded error, not a hang or a crash of the process.

import { Worker } from 'node:worker_threads';
import { stableStringify } from '../v1/index.mjs';

export const DOSSIER_PDF_TIMEOUT_MS = 120_000;
export const DOSSIER_PDF_MEMORY_MB = 384;
// The canonical JSON of the dossier is copied into the thread, which parses it and builds the text of the PDF (so that neither costs the
// caller anything but one string). A thread that cannot hold even its input dies with a fatal error that takes the process with it, so the
// input is bounded before the thread starts.
export const DOSSIER_PDF_MAX_CHARACTERS = 120_000_000;

const failure = (code, message, status) => Object.assign(new Error(message), { code, status });

/** `options.json` is the canonical text of `dossier` when the caller has it already (the builder has); otherwise it is made here. */
export function renderDossierPdf2Isolated(dossier, { json = undefined, timeoutMs = DOSSIER_PDF_TIMEOUT_MS, maxOldGenerationSizeMb = DOSSIER_PDF_MEMORY_MB, worker: workerUrl = new URL('./render-worker.mjs', import.meta.url), maxCharacters = DOSSIER_PDF_MAX_CHARACTERS } = {}) {
  return new Promise((resolvePdf, rejectPdf) => {
    const text = typeof json === 'string' ? json : stableStringify(dossier);
    if (text.length > maxCharacters) {
      rejectPdf(failure('DOSSIER_PDF_TOO_LARGE', 'The PDF of the dossier would hold more text than allowed; freeze a review with fewer results, or take the JSON.', 413));
      return;
    }
    const worker = new Worker(workerUrl, { workerData: { json: text }, resourceLimits: { maxOldGenerationSizeMb, maxYoungGenerationSizeMb: 64 } });
    let settled = false;
    const finish = (action, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      action(value);
    };
    const timer = setTimeout(() => finish(rejectPdf, failure('DOSSIER_PDF_TIMED_OUT', 'The PDF of the dossier took longer than the time allowed; freeze a review with fewer results, or take the JSON.', 503)), timeoutMs);
    timer.unref?.();
    worker.once('message', (message) => {
      if (message?.ok) finish(resolvePdf, Buffer.from(message.bytes));
      else finish(rejectPdf, failure('DOSSIER_PDF_RENDER_FAILED', 'The PDF of the dossier could not be drawn.', 500));
    });
    worker.once('error', (error) => {
      const memory = error?.code === 'ERR_WORKER_OUT_OF_MEMORY';
      finish(rejectPdf, memory ? failure('DOSSIER_PDF_TOO_LARGE', 'The PDF of the dossier needs more memory than allowed; freeze a review with fewer results, or take the JSON.', 413) : failure('DOSSIER_PDF_RENDER_FAILED', 'The PDF of the dossier could not be drawn.', 500));
    });
    worker.once('exit', (code) => { if (code !== 0) finish(rejectPdf, failure('DOSSIER_PDF_RENDER_FAILED', 'The PDF of the dossier could not be drawn.', 500)); });
  });
}
