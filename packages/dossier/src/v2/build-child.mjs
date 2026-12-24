// SPDX-License-Identifier: Apache-2.0
//
// The thread that builds a whole dossier of schema 2: reads the frozen review, compares it with what the database holds, draws the PDF, hashes and zips the
// files and checks the archive it made. Started by `buildDossierIsolated` (build-isolated.mjs). The caller does a read of the database and a write of the
// result, nothing else; the bytes come back as transferred buffers, with the hashes made here.

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { stableStringify } from '../v1/index.mjs';
import { verifyDossierArchive } from '../verify/index.mjs';
import { buildDossierArtifacts2, drawPdf, pdfJob } from './build.mjs';
import { compareWithDatabase } from './database-compare.mjs';
import { validateDossier2 } from './validate.mjs';

const sha256 = (content) => createHash('sha256').update(content).digest('hex');
const refusal = (code, message, details, problems) => Object.assign(new Error(message), { code, ...(details ? { details } : {}), ...(problems ? { problems } : {}) });
async function run({ snapshotPath, recordedSha256, identitiesText, evidence, annex, outDir }) {
  let snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
  if (recordedSha256 && sha256(stableStringify(snapshot)) !== recordedSha256) throw refusal('REVIEW_SNAPSHOT_INTEGRITY_MISMATCH', 'The frozen review no longer matches its recorded digest.');
  // A review that does not fit the schema is refused as such before it is compared with anything.
  const { problems } = validateDossier2(snapshot);
  if (problems.length) throw refusal('DOSSIER_SNAPSHOT_INVALID', `The snapshot does not fit schema ${snapshot?.schemaVersion}: ${problems[0].message}`, undefined, problems);
  if (identitiesText) {
    const differences = compareWithDatabase(snapshot, JSON.parse(identitiesText));
    if (differences.length) throw refusal('REVIEW_SNAPSHOT_DATABASE_MISMATCH', 'The frozen review differs from what the database holds.', { differences });
  }
  const files = async (list) => { const loaded = []; for (const file of list) loaded.push({ ...file, content: file.path ? await readFile(file.path) : Buffer.from(file.content.buffer, file.content.byteOffset, file.content.byteLength) }); return loaded.map((file) => {
    const content = file.content;
    // An evidence file is read by the caller and checked here: size and digest against the review that quotes it.
    if (file.expect && (content.length !== Number(file.expect.sizeBytes) || sha256(content) !== file.expect.sha256)) throw refusal('EVIDENCE_INTEGRITY_MISMATCH', 'Evidence integrity verification failed.');
    return { name: file.name, content };
  }); };
  // The PDF is drawn in this thread: the whole build is already off the thread of the caller.
  const schemaVersion = snapshot.schemaVersion;
  let built = await buildDossierArtifacts2(snapshot, await files(evidence), await files(annex), { renderPdf: (dossier) => drawPdf(pdfJob(dossier)) });
  // What the rest needs is the bytes; the parsed review and the parsed dossier (hundreds of thousands of objects) are let go before the archive is checked.
  snapshot = null; built.dossier = null;
  if (recordedSha256 && built.snapshotSha256 !== recordedSha256) throw refusal('REVIEW_SNAPSHOT_INTEGRITY_MISMATCH', 'The digest of the built dossier differs from the one recorded at the freeze.');
  const manifestBytes = Buffer.from(built.manifest);
  const jsonBytes = built.files.find((file) => file.name === 'dossier.json').content;
  built.json = null; built.files = null;
  const manifestSha256 = sha256(manifestBytes);
  const checked = await verifyDossierArchive(built.zip, { expectedSnapshotSha256: recordedSha256 ?? built.snapshotSha256, expectedManifestSha256: manifestSha256, reproducePdf: false });
  if (!checked.valid) throw refusal('DOSSIER_SELF_CHECK_FAILED', 'The archive that was built does not verify against the frozen review.', { errors: checked.errors.slice(0, 5).map((error) => error.code) });
  const out = [];
  for (const file of [
    { type: 'json', name: 'dossier.json', content: jsonBytes },
    { type: 'pdf', name: 'dossier.pdf', content: built.pdf },
    { type: 'manifest', name: 'checksum-manifest.json', content: manifestBytes },
    { type: 'zip', name: 'dossier.zip', content: built.zip },
  ]) {
    await writeFile(resolve(outDir, file.name), file.content, { flag: 'wx', mode: 0o600 });
    out.push({ type: file.type, name: file.name, sha256: sha256(file.content), size: file.content.length });
  }
  return { ok: true, files: out, snapshotSha256: built.snapshotSha256, manifestSha256, schemaVersion };
}

// One job per process: the parent sends it once and waits for the answer. A parent that goes away takes the process with it.
process.on('disconnect', () => process.exit(1));
process.once('message', async (job) => {
  let answer;
  try { answer = await run(job); } catch (error) {
    answer = { ok: false, code: error?.code ?? null, status: error?.status ?? null, message: String(error?.message ?? error), details: error?.details ?? null, problems: error?.problems ?? null };
  }
  process.send(answer, () => process.exit(0));
});
