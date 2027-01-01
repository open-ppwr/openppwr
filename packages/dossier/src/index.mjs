// The public entry of the dossier package.
//
// Two schemas live side by side. The program of schema 1.0.0 is frozen in ./v1/index.mjs (moved there byte for byte, with
// golden archives that pin its output). The program of schema 2.0.0 and 2.1.0 is in ./v2. The program that renders, and the one that
// verifies, is chosen by the `schemaVersion` of the snapshot or of the archive, never by the version of the code that runs.
// A schema version that is none of these is refused with the code DOSSIER_SCHEMA_UNSUPPORTED, not attempted.

import * as v1 from './v1/index.mjs';
import { buildDossierArtifacts2, dossierPdfLines2, renderDossierPdf2 } from './v2/build.mjs';
import { renderDossierPdf2Isolated } from './v2/render-isolated.mjs';
import { isSchema2 } from './v2/validate.mjs';

export * from './v1/index.mjs';
export { GERMAN_REVIEW_MARKER } from './v2/catalog.mjs';
export { buildScope } from './v2/scope.mjs';
export { SCHEMA_VERSION_2, SCHEMA_VERSION_2_LABELS, SCHEMA_VERSION_2_NAMED, SCHEMA_VERSION_2_RECORDS, SCHEMA_VERSION_2_SUBJECTS, SCHEMA_VERSIONS_2, isSchema2, validateDossier2 } from './v2/validate.mjs';
export { MANIFEST_VERSION_2, snapshotSha256 } from './v2/build.mjs';
export { DOSSIER_PDF_MEMORY_MB, DOSSIER_PDF_TIMEOUT_MS, renderDossierPdf2Isolated } from './v2/render-isolated.mjs';
export { DOSSIER_BUILD_INPUT_BUDGET_BYTES, DOSSIER_BUILD_MEMORY_MB, DOSSIER_BUILD_STALE_MS, DOSSIER_BUILD_TIMEOUT_MS, buildDossierIsolated, sweepStaleBuildDirs } from './v2/build-isolated.mjs';
export { compareWithDatabase, elementDigest, sectionDigest, REVIEW_SECTIONS } from './v2/database-compare.mjs';
export { SCHEMA_VERSION_1, SUPPORTED_SCHEMA_VERSIONS, pdfCarriesMarker, verifyDossierArchive } from './verify/index.mjs';

function unsupported(version) {
  return Object.assign(new TypeError(`The dossier schema version ${JSON.stringify(version)} is not supported; supported: 1.0.0, 2.0.0, 2.1.0.`), { code: 'DOSSIER_SCHEMA_UNSUPPORTED' });
}

// A dossier of schema 2 draws its PDF in a worker thread with a time and a memory limit (a refusal is a coded error), so that building one
// does not stop the other requests of the process. `options.renderPdf` replaces the drawing (tests).
export async function buildDossierArtifacts(snapshot, evidenceFiles = [], annexFiles = [], options = {}) {
  v1.refuseWorkingReport(snapshot);
  const version = snapshot?.schemaVersion;
  if (version === '1.0.0') return v1.buildDossierArtifacts(snapshot, evidenceFiles, annexFiles);
  if (isSchema2(version)) return buildDossierArtifacts2(snapshot, evidenceFiles, annexFiles, { renderPdf: options.renderPdf ?? renderDossierPdf2Isolated });
  throw unsupported(version);
}

export function dossierPdfLines(dossier) {
  if (isSchema2(dossier?.schemaVersion)) return dossierPdfLines2(dossier);
  if (dossier?.schemaVersion === '1.0.0') return v1.dossierPdfLines(dossier);
  throw unsupported(dossier?.schemaVersion);
}

export function renderDossierPdf(dossier) {
  if (isSchema2(dossier?.schemaVersion)) return renderDossierPdf2(dossier);
  if (dossier?.schemaVersion === '1.0.0') return v1.renderDossierPdf(dossier);
  throw unsupported(dossier?.schemaVersion);
}
