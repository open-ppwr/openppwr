// SPDX-License-Identifier: Apache-2.0
//
// The thread that draws the PDF of a working report. Started by `renderWorkingReportPdfIsolated` (working-report-isolated.mjs); it reads one
// message (the report), answers with the bytes, and ends. Drawing a PDF is CPU work in proportion to the rows; done in the thread of the API it
// stops every other request until it ends, so it is done here, where a time limit and a memory limit can be enforced.

import { parentPort, workerData } from 'node:worker_threads';
import { renderWorkingReportPdfWithMeta } from './working-report.mjs';

try {
  const { pdf, pageCount, omitted } = await renderWorkingReportPdfWithMeta(workerData.report, { limited: { printable: workerData.report, omitted: workerData.omitted } });
  const bytes = new Uint8Array(pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength));
  parentPort.postMessage({ ok: true, bytes, pageCount, omitted }, [bytes.buffer]);
} catch (error) {
  parentPort.postMessage({ ok: false, message: String(error?.message ?? error) });
}
