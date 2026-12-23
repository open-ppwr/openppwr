// SPDX-License-Identifier: Apache-2.0
//
// The PDF of a working report, drawn in a worker thread with a time limit and a memory limit.
//
// Why: drawing is synchronous CPU work. Measured on 35 packaging records and 88 rules it takes 6 to 18 seconds, and 58 seconds for 225
// records; in the thread of the API that is the time during which no request is answered. In a worker the API keeps answering, a report
// that takes too long is stopped (the thread is terminated), and one that needs too much memory is stopped by the memory limit of the
// thread, not of the process.

import { Worker } from 'node:worker_threads';
import { limitForPdf } from './working-report.mjs';

export const WORKING_REPORT_PDF_TIMEOUT_MS = 45_000;
export const WORKING_REPORT_PDF_MEMORY_MB = 384;

const failure = (code, message, status) => Object.assign(new Error(message), { code, status });

export function renderWorkingReportPdfIsolated(report, { timeoutMs = WORKING_REPORT_PDF_TIMEOUT_MS, maxOldGenerationSizeMb = WORKING_REPORT_PDF_MEMORY_MB, worker: workerUrl = new URL('./working-report-pdf-worker.mjs', import.meta.url) } = {}) {
  return new Promise((resolvePdf, rejectPdf) => {
    // Only the rows the PDF prints are copied into the thread: the lists are cut here, before the copy, and the thread learns what was left out.
    const limited = limitForPdf(report);
    const worker = new Worker(workerUrl, { workerData: { report: limited.printable, omitted: limited.omitted }, resourceLimits: { maxOldGenerationSizeMb, maxYoungGenerationSizeMb: 64 } });
    let settled = false;
    const finish = (action, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      action(value);
    };
    const timer = setTimeout(() => finish(rejectPdf, failure('WORKING_REPORT_TIMED_OUT', 'The PDF took longer than the time allowed; make the report as JSON or CSV, or select fewer packaging records.', 503)), timeoutMs);
    timer.unref?.();
    worker.once('message', (message) => {
      if (message?.ok) finish(resolvePdf, { pdf: Buffer.from(message.bytes), pageCount: message.pageCount, omitted: message.omitted });
      else finish(rejectPdf, failure('WORKING_REPORT_RENDER_FAILED', 'The PDF could not be drawn.', 500));
    });
    worker.once('error', (error) => {
      const memory = error?.code === 'ERR_WORKER_OUT_OF_MEMORY';
      finish(rejectPdf, memory ? failure('WORKING_REPORT_TOO_LARGE', 'The PDF needs more memory than allowed.', 413) : failure('WORKING_REPORT_RENDER_FAILED', 'The PDF could not be drawn.', 500));
    });
    worker.once('exit', (code) => { if (code !== 0) finish(rejectPdf, failure('WORKING_REPORT_RENDER_FAILED', 'The PDF could not be drawn.', 500)); });
  });
}
