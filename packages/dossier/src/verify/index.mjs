// SPDX-License-Identifier: Apache-2.0
//
// Verification of a dossier archive, without a server, a database or a network.
//
// The verifier is chosen by the `schemaVersion` written in the archive's own dossier.json, never by the version of the
// code that runs it: a dossier made by 1.0.0, 1.3.0, 1.4.0, 2.0.0 or 2.3.0 is judged by the rules of its own schema. A schema
// version this code does not know is refused with a code. The verifier of schema 1.0.0 is never removed.
//
// What a valid result proves, and what it does not. It proves that the archive is internally consistent: every file is
// listed with its size and SHA-256, nothing is missing or extra, the JSON is canonical, the manifest agrees with the JSON
// (schema 2: the hash of the snapshot, the locale, the explicit scope). It does not prove who made the archive. Whoever
// rewrites the JSON, the PDF, the manifest and the scope together produces an archive that is consistent again. That is
// caught only by a value held outside the archive. Two such values can be passed, and the result says which of them were:
//   - `expectedSnapshotSha256` (stored with the frozen snapshot) ties the content of dossier.json, and with it the evidence files (their
//     SHA-256 are listed in the snapshot) and, by re-rendering, the PDF. It does NOT tie the annex documents: they are generated when the
//     dossier is built and nothing in the snapshot holds their bytes (warning ANNEX_NOT_BOUND).
//   - `expectedManifestSha256` (the SHA-256 of checksum-manifest.json, stored with the dossier artifacts) ties every file of the archive.
// `status` says it: VALID_ANCHORED (manifest hash matched), VALID_PARTLY_ANCHORED (only the snapshot hash matched), VALID_NOT_ANCHORED
// (consistent, origin unknown), INVALID.

import { createHash } from 'node:crypto';
import { FICTION_DISCLAIMER, annexPathSegment, renderDossierPdf as renderDossierPdf1, dossierPdfLines as dossierPdfLines1, stableStringify } from '../v1/index.mjs';
import { readZip, ZipError } from './zip.mjs';
import { GERMAN_REVIEW_MARKER, manifestDescription, LOCALES } from '../v2/catalog.mjs';
import { buildScope } from '../v2/scope.mjs';
import { MANIFEST_VERSION_2, manifestEntries } from '../v2/build.mjs';
import { renderDossierPdf2Isolated } from '../v2/render-isolated.mjs';
import { SCHEMA_VERSIONS_2, isSchema2, validateDossier2 } from '../v2/validate.mjs';

export const SCHEMA_VERSION_1 = '1.0.0';
export const SUPPORTED_SCHEMA_VERSIONS = Object.freeze([SCHEMA_VERSION_1, ...SCHEMA_VERSIONS_2]);
export const MANIFEST_NAME = 'checksum-manifest.json';

const sha256 = (content) => createHash('sha256').update(content).digest('hex');
const byName = (left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sameKeys = (value, keys) => isObject(value) && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
const sameJson = (left, right) => stableStringify(left) === stableStringify(right);
const FLATTEN = /[^a-zA-Z0-9._-]/gu;

// Does the PDF carry the marker as plain text in its information dictionary? pdfkit writes a string either as ASCII in
// parentheses or as UTF-16BE in angle brackets; both are looked for.
export function pdfCarriesMarker(pdf, marker = GERMAN_REVIEW_MARKER) {
  const ascii = Buffer.from(marker, 'latin1');
  const utf16 = Buffer.from(`feff${Buffer.from(marker, 'utf16le').swap16().toString('hex')}`, 'latin1');
  return pdf.includes(ascii) || pdf.includes(utf16);
}

function entryOf(entries, name) {
  return entries.find((entry) => entry.name === name) ?? null;
}

function decodeJson(entry, label, fail) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(entry.content);
  } catch {
    fail('JSON_ENCODING', `${label} is not valid UTF-8.`);
    return null;
  }
  if (text.charCodeAt(0) === 0xfeff) { fail('JSON_BOM', `${label} starts with a byte order mark.`); return null; }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail('JSON_SYNTAX', `${label} is not valid JSON.`);
    return null;
  }
  if (stableStringify(value) !== text) fail('JSON_NOT_CANONICAL', `${label} is not in the canonical form (sorted keys, two spaces, one trailing newline).`);
  return value;
}

/**
 * Verifies a dossier archive (a Buffer holding the ZIP).
 * Options: `expectedSnapshotSha256` (hash held outside the archive), `expectedSchemaVersion` (refuse any other schema),
 * `reproducePdf` (default true: re-render the PDF of a schema 2 dossier and report whether it is byte for byte the same;
 * informational, because a later PDF library may lay a page out differently without the dossier being wrong).
 * Never throws for a bad archive: the result says `valid: false` and why.
 */
export async function verifyDossierArchive(input, options = {}) {
  const result = { valid: false, status: 'INVALID', anchors: { snapshot: false, manifest: false }, schemaVersion: null, locale: null, snapshotSha256: null, fileCount: 0, pdfReproducible: null, checks: [], errors: [], warnings: [] };
  const check = (id, ok, code, message) => {
    result.checks.push({ id, ok });
    if (!ok) result.errors.push({ code, message });
    return ok;
  };
  const fail = (code, message) => { result.errors.push({ code, message }); };
  const finish = () => {
    result.valid = result.errors.length === 0;
    result.status = !result.valid ? 'INVALID' : result.anchors.manifest ? 'VALID_ANCHORED' : result.anchors.snapshot ? 'VALID_PARTLY_ANCHORED' : 'VALID_NOT_ANCHORED';
    if (result.valid && !result.anchors.manifest && !result.anchors.snapshot) result.warnings.push({ code: 'NOT_ANCHORED', message: 'No hash held outside the archive was given: the archive is consistent, its origin is not established.' });
    return result;
  };

  let entries;
  try {
    entries = readZip(input);
  } catch (error) {
    if (error instanceof ZipError) { check('zip', false, error.code, error.message); return finish(); }
    throw error;
  }
  result.checks.push({ id: 'zip', ok: true });
  result.fileCount = entries.length;

  const manifestEntry = entryOf(entries, MANIFEST_NAME);
  const dossierEntry = entryOf(entries, 'dossier.json');
  const pdfEntry = entryOf(entries, 'dossier.pdf');
  if (!check('required-files', Boolean(manifestEntry && dossierEntry && pdfEntry), 'ARCHIVE_FILE_MISSING', 'The archive must hold checksum-manifest.json, dossier.json and dossier.pdf.')) return finish();

  const dossier = decodeJson(dossierEntry, 'dossier.json', fail);
  if (!check('dossier-json', isObject(dossier), 'DOSSIER_JSON_INVALID', 'dossier.json is not a JSON object.')) return finish();
  if (dossier.documentKind === 'working_report') { check('not-a-working-report', false, 'WORKING_REPORT_NOT_A_DOSSIER', 'working report, not a frozen dossier'); return finish(); }
  result.schemaVersion = typeof dossier.schemaVersion === 'string' ? dossier.schemaVersion : null;
  result.locale = typeof dossier.locale === 'string' ? dossier.locale : null;
  if (!check('schema-known', SUPPORTED_SCHEMA_VERSIONS.includes(result.schemaVersion), 'DOSSIER_SCHEMA_UNSUPPORTED', `The schema version ${JSON.stringify(dossier.schemaVersion)} is not supported; supported: ${SUPPORTED_SCHEMA_VERSIONS.join(', ')}.`)) return finish();
  if (options.expectedSchemaVersion !== undefined && !check('schema-expected', options.expectedSchemaVersion === result.schemaVersion, 'SCHEMA_VERSION_MISMATCH', `The archive is a dossier of schema ${result.schemaVersion}, not ${options.expectedSchemaVersion}.`)) return finish();

  const { disclaimer: _disclaimer, ...snapshot } = dossier;
  result.snapshotSha256 = sha256(stableStringify(snapshot));
  if (options.expectedSnapshotSha256 !== undefined) {
    const wanted = String(options.expectedSnapshotSha256).toLowerCase();
    result.anchors.snapshot = check('snapshot-hash-expected', /^[0-9a-f]{64}$/u.test(wanted) && wanted === result.snapshotSha256, 'SNAPSHOT_HASH_MISMATCH', 'The hash of the snapshot in the archive differs from the expected hash.');
  }
  check('pdf-header', pdfEntry.content.subarray(0, 7).toString('latin1') === '%PDF-1.' && pdfEntry.content.subarray(-8).toString('latin1').includes('%%EOF'), 'PDF_INVALID', 'dossier.pdf is not a complete PDF file.');

  const manifest = decodeJson(manifestEntry, MANIFEST_NAME, fail);
  if (!check('manifest-json', isObject(manifest), 'MANIFEST_INVALID', 'The manifest is not a JSON object.')) return finish();
  if (options.expectedManifestSha256 !== undefined) {
    const wantedManifest = String(options.expectedManifestSha256).toLowerCase();
    result.anchors.manifest = check('manifest-hash-expected', /^[0-9a-f]{64}$/u.test(wantedManifest) && wantedManifest === sha256(manifestEntry.content), 'MANIFEST_HASH_MISMATCH', 'The hash of checksum-manifest.json differs from the expected hash.');
  }
  const disclaimerWanted = isObject(dossier.organization) && typeof dossier.organization.disclaimer === 'string' ? dossier.organization.disclaimer : FICTION_DISCLAIMER;
  const disclaimerFine = dossier.disclaimer === disclaimerWanted || (result.schemaVersion === SCHEMA_VERSION_1 && dossier.disclaimer === FICTION_DISCLAIMER);
  check('disclaimer', disclaimerFine, 'DISCLAIMER_MISMATCH', 'The disclaimer of dossier.json is not the one of the organization (schema 1.0.0 releases also wrote the constant fiction notice).');

  let logical;
  if (result.schemaVersion === SCHEMA_VERSION_1) logical = verifySchema1({ entries, manifest, check, result });
  else logical = await verifySchema2({ entries, manifest, dossier, pdfEntry, check, result, options });
  // A file outside the places a dossier has (the two documents, `evidence/` and `annex/`) is a file nobody listed in the snapshot: the manifest can be rewritten to carry
  // it, so it is refused here rather than accepted because the manifest names it (S20b-09). Schema 1 archives keep their own, frozen, rules.
  if (logical && isSchema2(result.schemaVersion)) {
    const stray = logical.filter((file) => !(file.name === 'dossier.json' || file.name === 'dossier.pdf' || file.name.startsWith('evidence/') || file.name.startsWith('annex/')));
    check('file-names-known', stray.length === 0, 'ARCHIVE_FILE_UNEXPECTED', `The archive holds files a dossier does not have: ${stray.slice(0, 5).map((file) => JSON.stringify(file.name)).join(', ')}.`);
  }
  if (logical) {
    checkEvidence({ dossier, files: logical, check, result });
    checkAnnex({ dossier, files: logical, check, result });
  }
  if (result.schemaVersion === SCHEMA_VERSION_1 && result.errors.length === 0) await checkPdf1({ dossier, pdfEntry, result });
  return finish();
}

// Schema 1.0.0: the manifest is `{ algorithm, files: [{ name, sizeBytes, sha256 }] }`. Archives made before 1.3.0 flattened
// the slash of a name in the ZIP (`evidence/x.txt` is stored as `evidence_x.txt`) while the manifest kept the slash; both
// spellings are accepted here and only here, and each file must be matched exactly once.
function verifySchema1({ entries, manifest, check, result }) {
  check('manifest-shape-v1', sameKeys(manifest, ['algorithm', 'files']) && manifest.algorithm === 'SHA-256' && Array.isArray(manifest.files) && manifest.files.every((file) => sameKeys(file, ['name', 'sha256', 'sizeBytes']) && typeof file.name === 'string' && Number.isInteger(file.sizeBytes) && /^[0-9a-f]{64}$/u.test(String(file.sha256))), 'MANIFEST_SHAPE', 'The manifest of schema 1.0.0 is { algorithm: "SHA-256", files: [{ name, sizeBytes, sha256 }] }.');
  if (!result.checks.at(-1).ok) return null;
  const logical = [];
  const zipFiles = entries.filter((entry) => entry.name !== MANIFEST_NAME);
  const used = new Set();
  let flattened = false;
  let covered = true;
  const problems = [];
  for (const listed of manifest.files) {
    const exact = zipFiles.find((entry) => entry.name === listed.name && !used.has(entry.name));
    const flat = exact ? null : zipFiles.find((entry) => entry.name === listed.name.replace(FLATTEN, '_') && !used.has(entry.name));
    const entry = exact ?? flat;
    if (!entry) { covered = false; problems.push(`${listed.name} is listed but missing`); continue; }
    if (flat) flattened = true;
    used.add(entry.name);
    logical.push({ name: listed.name, content: entry.content });
    if (Buffer.byteLength(entry.content) !== listed.sizeBytes) problems.push(`${listed.name}: size differs`);
    if (sha256(entry.content) !== listed.sha256) problems.push(`${listed.name}: SHA-256 differs`);
  }
  for (const entry of zipFiles) if (!used.has(entry.name)) problems.push(`${entry.name} is in the archive but not in the manifest`);
  if (new Set(manifest.files.map((file) => file.name)).size !== manifest.files.length) problems.push('a name is listed twice');
  check('manifest-files-v1', covered && problems.length === 0, 'MANIFEST_FILES_MISMATCH', `The archive does not match its manifest: ${problems.slice(0, 5).join('; ')}.`);
  if (flattened) result.warnings.push({ code: 'ZIP_NAMES_FLATTENED', message: 'This archive was written by a release that stored names without folders; the manifest names were matched to the flattened names.' });
  return logical;
}

async function verifySchema2({ entries, manifest, dossier, pdfEntry, check, result, options }) {
  const keys = ['algorithm', 'description', 'files', 'locale', 'manifestVersion', 'schemaVersion', 'scope', 'snapshotSha256', ...(dossier.locale === 'de' ? ['reviewNotice'] : [])];
  if (!check('manifest-shape-v2', sameKeys(manifest, keys) && manifest.manifestVersion === MANIFEST_VERSION_2 && manifest.algorithm === 'SHA-256' && Array.isArray(manifest.files), 'MANIFEST_SHAPE', `The manifest of schema ${dossier.schemaVersion} has exactly the keys ${keys.join(', ')}, manifestVersion ${MANIFEST_VERSION_2} and algorithm SHA-256.`)) return null;
  check('manifest-schema', manifest.schemaVersion === dossier.schemaVersion, 'MANIFEST_SCHEMA_MISMATCH', 'The manifest names another schema than dossier.json.');
  check('manifest-locale', LOCALES.includes(dossier.locale) && manifest.locale === dossier.locale, 'MANIFEST_LOCALE_MISMATCH', 'The locale of the manifest differs from the locale of dossier.json, or it is not en, pl or de.');
  if (!LOCALES.includes(dossier.locale)) return null;
  check('manifest-description', sameJson(manifest.description, manifestDescription(dossier.locale)), 'MANIFEST_DESCRIPTION', 'The description in the manifest is not the one of its locale.');
  const listed = manifest.files;
  const wellFormed = listed.every((file) => sameKeys(file, ['name', 'sha256', 'sizeBytes']) && typeof file.name === 'string' && Number.isInteger(file.sizeBytes) && /^[0-9a-f]{64}$/u.test(String(file.sha256)));
  const zipFiles = entries.filter((entry) => entry.name !== MANIFEST_NAME);
  const expected = manifestEntries(zipFiles);
  check('manifest-files-v2', wellFormed && sameJson(listed, expected) && listed.every((file, index) => index === 0 || byName(listed[index - 1], file) < 0), 'MANIFEST_FILES_MISMATCH', 'The files of the archive are not exactly the files of the manifest, with their sizes and SHA-256, sorted by name.');
  check('snapshot-hash', manifest.snapshotSha256 === result.snapshotSha256, 'SNAPSHOT_HASH_MISMATCH', 'The hash of the snapshot in the manifest differs from the hash of dossier.json without its disclaimer.');
  const content = validateDossier2(dossier);
  for (const warning of content.warnings) result.warnings.push(warning);
  check('dossier-content', content.problems.length === 0, content.problems[0]?.code ?? 'DOSSIER_CONTENT', content.problems.map((problem) => problem.message).slice(0, 5).join(' '));
  check('scope', content.problems.length === 0 && sameJson(manifest.scope, buildScope(dossier)), 'SCOPE_MISMATCH', 'The scope in the manifest is not the scope of dossier.json: a result, a gap, a subject, a country or a year was added, removed or changed.');
  if (dossier.locale === 'de') {
    check('german-marker', manifest.reviewNotice === GERMAN_REVIEW_MARKER && pdfCarriesMarker(pdfEntry.content), 'GERMAN_MARKER_MISSING', `A German dossier carries ${GERMAN_REVIEW_MARKER} in the manifest and in the PDF.`);
  }
  if (content.problems.length === 0) await checkPdf2({ dossier, pdfEntry, result, options });
  return zipFiles.map((entry) => ({ name: entry.name, content: entry.content }));
}

// ---- what the snapshot (and so the hash held outside) ties to the files of the archive ----

const hex64 = /^[0-9a-f]{64}$/u;
const isLogicalEvidence = (name) => name.startsWith('evidence/');

// The evidence files are exactly the ones the snapshot lists, in both directions. The snapshot holds the SHA-256 of every accepted evidence
// file, and the dossier was built from files the service had verified against those hashes, so a replaced, removed or added file shows
// here whatever the manifest says. Matched by content hash, not by name: the names the releases gave the files differ.
function checkEvidence({ dossier, files, check, result }) {
  const items = Array.isArray(dossier.evidence) ? dossier.evidence : [];
  const archived = files.filter((file) => isLogicalEvidence(file.name));
  const unverifiable = items.filter((item) => !isObject(item) || !hex64.test(String(item.sha256)));
  if (unverifiable.length) {
    result.warnings.push({ code: 'EVIDENCE_NOT_CONFIRMED', message: `${unverifiable.length} evidence entr${unverifiable.length === 1 ? 'y' : 'ies'} of the snapshot carr${unverifiable.length === 1 ? 'ies' : 'y'} no SHA-256: the evidence files cannot be compared with the snapshot.` });
    return;
  }
  const wanted = new Map();
  for (const item of items) wanted.set(item.sha256, [...(wanted.get(item.sha256) ?? []), item]);
  const missing = [];
  const unmatched = [];
  const sizeWrong = [];
  const remaining = new Map([...wanted.entries()].map(([hash, list]) => [hash, [...list]]));
  for (const file of archived) {
    const hash = sha256(file.content);
    const list = remaining.get(hash);
    if (!list?.length) { unmatched.push(file.name); continue; }
    const item = list.shift();
    if (item.sizeBytes !== undefined && item.sizeBytes !== Buffer.byteLength(file.content)) sizeWrong.push(file.name);
  }
  for (const [hash, list] of remaining) for (const item of list) missing.push(String(item.id ?? hash.slice(0, 12)));
  const problems = [
    ...(missing.length ? [`${missing.length} listed evidence file(s) are not in the archive (${missing.slice(0, 3).join(', ')})`] : []),
    ...(unmatched.length ? [`${unmatched.length} evidence file(s) match no hash of the snapshot (${unmatched.slice(0, 3).join(', ')})`] : []),
    ...(sizeWrong.length ? [`${sizeWrong.length} evidence file(s) differ in size from the snapshot`] : []),
  ];
  check('evidence-files', problems.length === 0, 'EVIDENCE_MISMATCH', `The evidence files do not match the snapshot: ${problems.join('; ')}.`);
}

const ANNEX_DOCUMENTS = Object.freeze({ 'technical-documentation': 'technicalDocumentationVersion', 'declaration-of-conformity': 'declarationVersion' });

// The annex documents are generated when the dossier is built; the snapshot records which versions exist but not their bytes, so no hash
// held outside the snapshot can tie them. What can be checked is that each one belongs to a packaging of the snapshot and, where the
// snapshot records versions, to a version that exists. The rest is reported, not assumed: ANNEX_NOT_BOUND, until a manifest hash is given.
function checkAnnex({ dossier, files, check, result }) {
  const annex = files.filter((file) => file.name.startsWith('annex/'));
  if (!annex.length) return;
  const packaging = Array.isArray(dossier.packaging) ? dossier.packaging : null;
  if (packaging) {
    const folders = new Map(packaging.filter((item) => isObject(item) && typeof item.id === 'string').map((item) => [annexPathSegment(item.id), item.id]));
    const versions = Array.isArray(dossier.annexDocuments) ? new Map(dossier.annexDocuments.filter(isObject).map((entry) => [entry.packagingId, entry])) : null;
    const strange = [];
    for (const file of annex) {
      const [, folder, leaf] = file.name.split('/');
      const match = /^(technical-documentation|declaration-of-conformity)\.(pdf|json)$/u.exec(leaf ?? '');
      const packagingId = folders.get(folder);
      if (!match || packagingId === undefined) { strange.push(file.name); continue; }
      if (versions && !versions.get(packagingId)?.[ANNEX_DOCUMENTS[match[1]]]) strange.push(file.name);
    }
    check('annex-belongs-to-snapshot', strange.length === 0, 'ANNEX_NOT_IN_SNAPSHOT', `Annex file(s) that the snapshot does not account for: ${strange.slice(0, 3).join(', ')}.`);
  } else {
    result.warnings.push({ code: 'ANNEX_NOT_CONFIRMED', message: 'The snapshot lists no packaging, so the annex files cannot be assigned to one.' });
  }
  if (!result.anchors.manifest) result.warnings.push({ code: 'ANNEX_NOT_BOUND', message: 'The annex documents are not tied to the snapshot hash: their bytes are covered only by the manifest. Pass the SHA-256 of checksum-manifest.json (expectedManifestSha256) to confirm them.' });
}

// A mismatch of the re-rendered PDF is an error when only the snapshot hash anchors the archive (then nothing else vouches for the PDF
// bytes), and a warning when the manifest hash anchors it (the bytes are vouched for; a different PDF library is the usual reason) or when
// nothing is anchored (the archive is not trusted either way).
function pdfVerdict({ result, again, pdfEntry, options }) {
  result.pdfReproducible = again.equals(pdfEntry.content);
  if (result.pdfReproducible) return;
  const message = 'The PDF is not byte for byte what this code renders from dossier.json.';
  if (result.anchors.snapshot && !result.anchors.manifest) result.errors.push({ code: 'PDF_NOT_REPRODUCED', message: `${message} With the snapshot hash as the only anchor nothing else vouches for the PDF; give expectedManifestSha256 to accept a PDF written by another version of the library.` });
  else result.warnings.push({ code: 'PDF_NOT_REPRODUCED', message: `${message} The manifest still vouches for the bytes; a different PDF library version is the usual reason.` });
}

const notConfirmed = (result, reason) => {
  result.warnings.push({ code: 'PDF_NOT_CONFIRMED', message: `The PDF was not compared with dossier.json: ${reason}.` });
};

async function checkPdf2({ dossier, pdfEntry, result, options }) {
  if (options.reproducePdf === false) { notConfirmed(result, 'reproduction was switched off'); return; }
  let again;
  try {
    again = await (options.renderPdf ?? renderDossierPdf2Isolated)(dossier);
  } catch (error) {
    notConfirmed(result, `the drawing was refused (${error?.code ?? 'error'})`);
    return;
  }
  pdfVerdict({ result, again, pdfEntry, options });
}

const MAX_V1_LINE = 2000;
// Schema 1: the renderer is frozen and cheap (a few lines), so it runs in this thread; a line too long for it is not drawn.
async function checkPdf1({ dossier, pdfEntry, result, options = {} }) {
  let lines;
  try { lines = dossierPdfLines1(dossier); } catch { notConfirmed(result, 'the dossier cannot be rendered by the renderer of schema 1.0.0'); return; }
  if (lines.some((line) => String(line).length > MAX_V1_LINE) || lines.length > 100000) { notConfirmed(result, 'a line of the summary is too long to be drawn safely'); return; }
  let again;
  try { again = await renderDossierPdf1(dossier); } catch { notConfirmed(result, 'the renderer of schema 1.0.0 failed'); return; }
  pdfVerdict({ result, again, pdfEntry, options });
}
