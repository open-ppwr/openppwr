// SPDX-License-Identifier: Apache-2.0
//
// The dossier of schema 2, built in a child process from the first byte to the last: parsing of the frozen review, the comparison with the database rows, the
// canonical JSON, the PDF, the hashes, the ZIP and the check of the archive. The caller reads the database and registers the result; what it sends is the review as a
// file, the evidence as paths and the annex documents as buffers; what it gets back is names, sizes and hashes, the four files being on disk in a directory the
// caller names. The process has its own heap limit, no environment (no secret, no database address) and a time limit. When a review is too big for it, it is that
// process that ends, with a coded refusal (413) to the caller, and the process of the API goes on with the other requests.

import { fork } from 'node:child_process';
import { link, lstat, mkdir, mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const DOSSIER_BUILD_TIMEOUT_MS = 300_000;
// The heap of the child; the PDF, the archive and the copies of the files live outside it, so the process as a whole takes more (see docs/release/KNOWN_LIMITATIONS.md).
export const DOSSIER_BUILD_MEMORY_MB = 640;
// What the build may be given as a whole: the text of the review and the bytes of the evidence it quotes. The same budget for both, because both are held at once.
export const DOSSIER_BUILD_INPUT_BUDGET_BYTES = 150_000_000;
export const DOSSIER_BUILD_MAX_CHARACTERS = 120_000_000;

// A build that was killed with its process (power, OOM of the whole container, a restart) leaves its working directory behind, with the text of the review and
// copies of evidence in it. A directory that is older than any build may run is certainly dead; the margin is twice the time limit.
export const DOSSIER_BUILD_STALE_MS = 2 * DOSSIER_BUILD_TIMEOUT_MS;
// The names `mkdtemp(join(workDir, '.b-'))` makes: the prefix and six characters. Nothing else in the storage is touched.
const BUILD_DIR_NAME = /^\.b-[A-Za-z0-9]{6}$/u;

/** Removes the working directories of dead builds under `workDir`: real directories of our name, untouched for longer than `olderThanMs`. Never throws; returns the names removed. */
export async function sweepStaleBuildDirs(workDir, { olderThanMs = DOSSIER_BUILD_STALE_MS, now = Date.now() } = {}) {
  const removed = [];
  let names;
  try { names = await readdir(workDir); } catch { return removed; }
  for (const name of names.filter((entry) => BUILD_DIR_NAME.test(entry))) {
    const path = join(workDir, name);
    try {
      // lstat: a link that carries our name is not ours and is not followed.
      const info = await lstat(path);
      if (!info.isDirectory() || now - info.mtimeMs <= olderThanMs) continue;
      await rm(path, { recursive: true, force: true });
      removed.push(name);
    } catch { /* gone meanwhile, or not removable: the next build or start tries again */ }
  }
  return removed;
}

const failure = (code, message, status, extra = {}) => Object.assign(new Error(message), { code, status, ...extra });
const TOO_LARGE = () => failure('DOSSIER_PDF_TOO_LARGE', 'The dossier needs more memory than allowed; freeze a review with fewer results, or take the JSON.', 413);

// The text of the review goes to a file in a function of its own, so that no reference to the text outlives the write.
async function spoolText(path, holder) {
  const text = holder.snapshotText;
  holder.snapshotText = null;
  await writeFile(path, text, { mode: 0o600 });
}

/**
 * `snapshotText` is the text of the frozen review as the database holds it (the caller does not parse it; the property is emptied once it is written to a file);
 * `recordedSha256` the digest recorded at the freeze; `identitiesText` (optional) the rows the review is compared with (see `compareWithDatabase`); `evidence` is
 * `[{ name, path | content, expect: { sizeBytes, sha256 } }]` and `annex` `[{ name, content }]`; `outputDir` an existing directory, in which the four files are
 * created (a file that exists there is not replaced and ends the build with `EEXIST`); `workDir` (default: `outputDir`) a directory on the same file system, for the temporary files. `sizeOfEvidence` (optional) is the total of the bytes of the evidence, for the budget.
 * Resolves `{ files: [{ type, name, sha256, size, path }], snapshotSha256, manifestSha256, schemaVersion }`.
 */
export async function buildDossierIsolated(input, { timeoutMs = DOSSIER_BUILD_TIMEOUT_MS, maxOldGenerationSizeMb = DOSSIER_BUILD_MEMORY_MB, maxCharacters = DOSSIER_BUILD_MAX_CHARACTERS, inputBudgetBytes = DOSSIER_BUILD_INPUT_BUDGET_BYTES, child = new URL('./build-child.mjs', import.meta.url) } = {}) {
  const { recordedSha256 = null, identitiesText = null, evidence = [], annex = [], outputDir, workDir = outputDir } = input;
  const characters = input.snapshotText.length;
  const evidenceBytes = evidence.reduce((sum, file) => sum + Number(file.expect?.sizeBytes ?? file.content?.length ?? 0), 0);
  if (characters > maxCharacters) throw failure('DOSSIER_PDF_TOO_LARGE', 'The frozen review holds more text than a dossier may carry; take the JSON of the review instead.', 413);
  // The refusal before anything is started: the review and the evidence together are one budget.
  if (characters + evidenceBytes > inputBudgetBytes) {
    throw failure('DOSSIER_INPUT_TOO_LARGE', 'The frozen review and the evidence it quotes together hold more than a dossier may carry; take the JSON of the review instead.', 413, { details: { characters, evidenceBytes, budgetBytes: inputBudgetBytes } });
  }
  await sweepStaleBuildDirs(workDir);
  const work = await mkdtemp(join(workDir, '.b-'));
  try {
    const snapshotPath = join(work, 's.json');
    await spoolText(snapshotPath, input);
    const sent = [];
    for (const [index, file] of evidence.entries()) {
      let path = file.path;
      if (!path) { path = join(work, `e${index}`); await writeFile(path, file.content, { mode: 0o600 }); }
      sent.push({ name: file.name, path, ...(file.expect ? { expect: file.expect } : {}) });
    }
    const staging = join(work, 'o');
    await mkdir(staging, { mode: 0o700 });
    const answer = await runChild(child, { snapshotPath, recordedSha256, identitiesText, evidence: sent, annex: annex.map((file) => ({ name: file.name, content: file.content })), outDir: staging }, { timeoutMs, maxOldGenerationSizeMb });
    // The files are placed under their names only now, that the build and its check are complete: `link` does not replace a file that is there.
    const placed = [];
    try {
      for (const file of answer.files) {
        const path = join(outputDir, file.name);
        await link(join(staging, file.name), path);
        placed.push(path);
        file.path = path;
      }
    } catch (error) {
      for (const path of placed) await unlink(path).catch(() => {});
      throw error;
    }
    return answer;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function runChild(child, job, { timeoutMs, maxOldGenerationSizeMb }) {
  return new Promise((resolveBuild, rejectBuild) => {
    const proc = fork(child, [], { execArgv: [`--max-old-space-size=${maxOldGenerationSizeMb}`], env: {}, serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    let settled = false;
    const finish = (action, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      action(value);
    };
    const timer = setTimeout(() => finish(rejectBuild, failure('DOSSIER_PDF_TIMED_OUT', 'The dossier took longer than the time allowed; freeze a review with fewer results, or take the JSON.', 503)), timeoutMs);
    timer.unref?.();
    proc.once('message', (message) => {
      if (message?.ok) { finish(resolveBuild, message); return; }
      const status = { DOSSIER_SCHEMA_UNSUPPORTED: 422, DOSSIER_SNAPSHOT_INVALID: 422, REVIEW_SNAPSHOT_DATABASE_MISMATCH: 409 }[message?.code] ?? message?.status ?? 500;
      finish(rejectBuild, failure(message?.code ?? 'DOSSIER_PDF_RENDER_FAILED', message?.message ?? 'The dossier could not be built.', status, { details: message?.details ?? undefined, problems: message?.problems ?? undefined }));
    });
    proc.once('error', () => finish(rejectBuild, failure('DOSSIER_PDF_RENDER_FAILED', 'The dossier could not be built.', 500)));
    // An end without an answer is the proc running out of memory (the heap limit aborts it, the kernel kills it) or failing; the first is a refusal of the size.
    proc.once('exit', (code, signal) => finish(rejectBuild, signal === 'SIGKILL' || signal === 'SIGABRT' || code === 134 || code === 137 ? TOO_LARGE() : failure('DOSSIER_PDF_RENDER_FAILED', 'The dossier could not be built.', 500)));
    proc.send(job);
  });
}
