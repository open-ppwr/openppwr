// SPDX-License-Identifier: Apache-2.0
//
// The thread that draws the PDF of a dossier of schema 2. Started by `renderDossierPdf2Isolated` (render-isolated.mjs): it reads one job
// (the canonical JSON of the dossier), answers with the bytes and ends.

import { parentPort, workerData } from 'node:worker_threads';
import { drawPdf, pdfJob } from './build.mjs';

try {
  // The text of the PDF is built here, not in the thread of the caller: the caller sends the canonical JSON of the dossier (one string).
  const pdf = await drawPdf(pdfJob(JSON.parse(workerData.json)));
  const bytes = new Uint8Array(pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength));
  parentPort.postMessage({ ok: true, bytes }, [bytes.buffer]);
} catch (error) {
  parentPort.postMessage({ ok: false, message: String(error?.message ?? error) });
}
