// Stand-in for the PDF thread in a test: answers with what it was given, as JSON, instead of a PDF.
import { parentPort, workerData } from 'node:worker_threads';
const sizes = Object.fromEntries(['results', 'gaps', 'toComplete', 'missingAssessments', 'evidenceOutstanding', 'operatorRecords'].map((name) => [name, workerData.report[name].length]));
const bytes = new TextEncoder().encode(JSON.stringify({ sizes, omitted: workerData.omitted }));
parentPort.postMessage({ ok: true, bytes, pageCount: 0, omitted: workerData.omitted }, [bytes.buffer]);
