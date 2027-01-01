// SPDX-License-Identifier: Apache-2.0
//
// The builder of a dossier of schema 2.0.0, 2.1.0, 2.2.0 or 2.3.0: JSON, PDF in English, Polish or German, the checksum manifest and the ZIP.
//
// The same rules as for schema 1 hold: the JSON is the snapshot, canonical, with the disclaimer added; the PDF has fixed
// timestamps and an embedded font, so the same snapshot gives the same bytes; the ZIP holds the files and the manifest.
// What is new: the snapshot is refused when it does not fit the schema; the manifest names its schema, its locale, the hash
// of the snapshot it was made from and the explicit scope; a German dossier carries the review marker in the PDF text, in the
// PDF information and in the manifest.

import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { buildEvidenceZip } from '@openppwr/evidence';
import { FICTION_DISCLAIMER, refuseWorkingReport, stableStringify } from '../v1/index.mjs';
import { GERMAN_REVIEW_MARKER, catalogs, manifestDescription } from './catalog.mjs';
import { buildScope, sha256Hex } from './scope.mjs';
import { SCHEMA_VERSION_2_LABELS, drawsNames, validateDossier2 } from './validate.mjs';
import { describeSubject, orderedFields } from './subjects.mjs';
import { fieldNames, namedRecordFacts, recordFacts } from './records.mjs';

const require = createRequire(import.meta.url);
const fontPath = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');

export const MANIFEST_VERSION_2 = 2;

function refuse(code, message, detail = {}) {
  throw Object.assign(new TypeError(message), { code, ...detail });
}

// The disclaimer belongs to the tenant the dossier describes (see the renderer of schema 1); the constant is the default.
function disclaimerFor(snapshot) {
  const organization = snapshot?.organization;
  return organization && typeof organization === 'object' && typeof organization.disclaimer === 'string' ? organization.disclaimer : FICTION_DISCLAIMER;
}

/** The hash of a snapshot as it is stored: SHA-256 of its canonical text. */
export function snapshotSha256(snapshot) {
  return sha256Hex(stableStringify(snapshot));
}

// The records of the operator in the PDF. The lines come from dossier.json alone (the titles are part of each record), so a later release draws the same
// bytes for a register it does not know. Cut per register and per value: the drawing costs memory per line, and a long word costs time.
export const PDF_RECORDS_PER_REGISTER = 500;

function recordLines(dossier, text) {
  const records = Array.isArray(dossier.operatorRecords) ? dossier.operatorRecords : [];
  if (!records.length) return [];
  const groups = new Map();
  for (const item of records) { if (!groups.has(item.register)) groups.set(item.register, []); groups.get(item.register).push(item); }
  const named = drawsNames(dossier.schemaVersion);
  const lines = [text.recordList, text.recordNote];
  for (const items of groups.values()) {
    lines.push(`${items[0].title} (${items.length})`);
    for (const { record, references, withheldFields } of items.slice(0, PDF_RECORDS_PER_REGISTER)) {
      lines.push(`- ${named ? namedRecordFacts(record, references, dossier.locale) : recordFacts(record)} | ${record.recordedAt}`);
      if (withheldFields?.length) lines.push(`  ${text.recordWithheld}: ${(named ? fieldNames(withheldFields, dossier.locale) : withheldFields).join(', ')}`);
    }
    if (items.length > PDF_RECORDS_PER_REGISTER) lines.push(text.recordOmitted.replace('{n}', String(items.length - PDF_RECORDS_PER_REGISTER)));
  }
  return lines;
}

export function dossierPdfLines2(dossier) {
  const text = catalogs[dossier.locale] ?? catalogs.en;
  const scope = buildScope(dossier);
  const organization = typeof dossier.organization === 'string' ? dossier.organization : dossier.organization?.name;
  const list = (values) => (values.length ? values.join(', ') : text.none);
  // From 2.4.0 a code is written as its word; the code stays where there is no word for it.
  const worded = dossier.schemaVersion === SCHEMA_VERSION_2_LABELS;
  const word = (group, code) => (worded ? text[group][code] ?? code : code);
  const kindLabel = (kind) => (worded ? text.kind[kind] ?? kind : `${kind} (${text.kind[kind] ?? kind})`);
  const outcomes = Object.entries(scope.outcomes).map(([key, value]) => (worded ? `${word('outcome', key)}: ${value}` : `${key}=${value}`));
  const standing = (item) => (item.ruleStanding === 'historical' ? ` [${text.historicalTag}]` : '');
  const infringements = Array.isArray(dossier.recordedInfringements) ? dossier.recordedInfringements : [];
  const covered = new Set(infringements.map((item) => item.assessmentId));
  const warnings = Array.isArray(dossier.historicalRuleWarnings) ? dossier.historicalRuleWarnings.filter((item) => item && typeof item.message === 'string') : [];
  const packagingNames = new Map((drawsNames(dossier.schemaVersion) && Array.isArray(dossier.packaging) ? dossier.packaging : [])
    .filter((item) => typeof item?.name === 'string').map((item) => [item.id, item.name]));
  const operatorNames = new Map((Array.isArray(dossier.subjectNames) ? dossier.subjectNames : []).map((item) => [item.id, item.name]));
  const labelledSubject = (subject) => {
    const { kind, ...fields } = subject;
    const named = (names, id) => (names.has(id) ? `${names.get(id)} (${id})` : id);
    const parts = orderedFields(subject).map(([field]) => {
      if (field === 'operatorId') return `${text.field.operatorId}: ${named(operatorNames, fields.operatorId)}`;
      if (field === 'packagingId') return `${text.field.packagingId}: ${named(packagingNames, fields.packagingId)}`;
      return `${text.field[field] ?? field}: ${fields[field]}`;
    });
    return `${text.kind[kind] ?? kind} - ${parts.join(', ')}`;
  };
  const subjectText = (subject) => {
    if (worded && subject?.kind) return labelledSubject(subject);
    if (operatorNames.has(subject?.operatorId)) return describeSubject({ ...subject, operatorId: operatorNames.get(subject.operatorId) }).replace('operatorId=', 'operator=');
    if (!packagingNames.has(subject?.packagingId)) return describeSubject(subject);
    const { packagingId, kind, ...rest } = subject;
    return [kind, `${packagingNames.get(packagingId)} (${packagingId})`, ...Object.entries(rest).map(([field, value]) => `${field}=${value}`)].join(' ');
  };
  const lines = [
    text.title,
    `${text.schema}: ${dossier.schemaVersion}`,
    `${text.organization}: ${organization}`,
    `${text.generated}: ${dossier.generatedAt || dossier.frozenAt}`,
    `${text.assessments}: ${scope.assessmentCount}`,
    `${text.outcomes}: ${list(outcomes)}`,
    `${text.rules}: ${list(scope.rules.map((rule) => `${rule.ruleId} ${rule.version}${rule.standing === 'historical' ? ` [${text.historicalTag}]` : ''}`))}`,
    ...(warnings.length ? [text.historical, text.historicalCounts.replace('{a}', String(scope.historicalAssessmentCount)).replace('{g}', String((Array.isArray(dossier.gaps) ? dossier.gaps : []).filter((item) => item.ruleStanding === 'historical').length)), ...warnings.map((item) => `! ${item.message}`)] : []),
    text.scope,
    `${text.subjectKinds}: ${list(scope.subjectKinds.map(kindLabel))}`,
    ...scope.subjectKinds.map((kind) => `  ${worded ? kindLabel(kind) : kind}: ${scope.subjectCounts[kind]}`),
    `${text.countries}: ${list(scope.countries)}`,
    `${text.years}: ${list(scope.years.map(String))}`,
    `${text.effects}: ${scope.effects.binding} / ${scope.effects.informational} / ${scope.effects.unspecified}`,
    `${text.gaps}: ${scope.gapCount}`,
    `${text.gapsByStatus}: ${list(Object.entries(scope.gapStatuses).map(([key, value]) => (worded ? `${word('gapStatus', key)}: ${value}` : `${key}=${value}`)))}`,
    ...(infringements.length ? [
      text.infringementList,
      text.infringementNote,
      ...infringements.flatMap((item) => [
        `! ${subjectText(item.subject)} | ${item.ruleId} ${item.ruleVersion} | ${word('outcome', 'FAIL')} | ${text.infringementRecorded} ${item.recordedAt}`,
        `  ${text.infringementStatement}: ${item.note}`,
        `  ${text.infringementActions}: ${item.actions}`,
      ]),
    ] : []),
    text.resultList,
    ...(Array.isArray(dossier.assessments) ? dossier.assessments : []).map((item) => `- ${subjectText(item.subject)} | ${item.ruleId} ${item.ruleVersion}${standing(item)} | ${word('outcome', item.outcome)}${item.effect ? ` | ${item.effect}` : ''}${covered.has(item.id) ? ` | ${text.infringementTag}` : ''}`),
    text.gapList,
    ...(Array.isArray(dossier.gaps) ? dossier.gaps : []).map((item) => `- ${subjectText(item.subject)} | ${item.ruleId ?? item.rule_id} ${item.ruleVersion ?? item.rule_version ?? ''}${standing(item)} | ${word('gapStatus', item.status)}`),
    ...recordLines(dossier, text),
    dossier.disclaimer ?? FICTION_DISCLAIMER,
    dossier.locale === 'de' ? GERMAN_REVIEW_MARKER : '',
  ];
  return lines.filter((line) => line !== '');
}

// The drawing of the lines into bytes. Pure: the same lines, locale, schema and time give the same bytes. It is the part that costs
// CPU and memory in proportion to the number of lines, so it is also what runs in a worker thread (render-isolated.mjs).
export function drawPdf({ lines, locale, schemaVersion, timestamp }) {
  const time = new Date(timestamp);
  // The marker of a German dossier is also in the document information, which is plain text in the file: the verifier
  // finds it there without a font, and a reader can find it with any PDF tool.
  const info = { Title: lines[0], Author: 'OpenPPWR Community', Creator: 'OpenPPWR', Producer: 'OpenPPWR', Subject: `OpenPPWR dossier schema ${schemaVersion}`, CreationDate: time, ModDate: time, ...(locale === 'de' ? { Keywords: GERMAN_REVIEW_MARKER } : {}) };
  const document = new PDFDocument({ size: 'A4', margin: 56, pdfVersion: '1.4', compress: false, info });
  const chunks = [];
  document.on('data', (chunk) => chunks.push(chunk));
  const finished = new Promise((resolvePdf, rejectPdf) => { document.on('end', () => resolvePdf(Buffer.concat(chunks))); document.on('error', rejectPdf); });
  document.font(fontPath).fontSize(18).text(lines[0]);
  document.moveDown().fontSize(10);
  for (const line of lines.slice(1)) document.text(line, { lineGap: 5 });
  document.end();
  return finished;
}

/** What the drawing needs from a dossier: the lines are cheap to compute, the drawing is not. */
export function pdfJob(dossier) {
  return { lines: dossierPdfLines2(dossier), locale: dossier.locale, schemaVersion: dossier.schemaVersion, timestamp: dossier.generatedAt || dossier.frozenAt };
}

/** In the calling thread. Prefer `renderDossierPdf2Isolated` (render-isolated.mjs) wherever other requests share the thread. */
export async function renderDossierPdf2(dossier) {
  return drawPdf(pdfJob(dossier));
}

const byName = (left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

/** One entry per file: name, size and SHA-256, sorted by name in code unit order (the same on every machine). */
export function manifestEntries(files) {
  return [...files].sort(byName).map((file) => ({ name: file.name, sha256: sha256Hex(file.content), sizeBytes: Buffer.byteLength(file.content) }));
}

/** The manifest of schema 2, as an object. `files` are `{ name, content }` without the manifest itself. */
export function createManifest2({ dossier, files, snapshotHash }) {
  return {
    algorithm: 'SHA-256',
    description: manifestDescription(dossier.locale),
    files: manifestEntries(files),
    locale: dossier.locale,
    manifestVersion: MANIFEST_VERSION_2,
    ...(dossier.locale === 'de' ? { reviewNotice: GERMAN_REVIEW_MARKER } : {}),
    schemaVersion: dossier.schemaVersion,
    scope: buildScope(dossier),
    snapshotSha256: snapshotHash,
  };
}

const SAFE_EVIDENCE_NAME = /[^a-zA-Z0-9._-]/gu;
const ANNEX_NAME = /^annex\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[a-z-]+\.(pdf|json)$/u;

/** `renderPdf(dossier, { json })` draws the PDF (`json` is the canonical text of the dossier); the default is the calling thread, the package entry passes the isolated drawing. */
export async function buildDossierArtifacts2(snapshot, evidenceFiles = [], annexFiles = [], { renderPdf = renderDossierPdf2 } = {}) {
  refuseWorkingReport(snapshot);
  if (snapshot && typeof snapshot === 'object' && 'disclaimer' in snapshot) refuse('DOSSIER_SNAPSHOT_INVALID', 'A snapshot carries no top-level disclaimer: the builder adds it.');
  const { problems } = validateDossier2(snapshot);
  if (problems.length) refuse('DOSSIER_SNAPSHOT_INVALID', `The snapshot does not fit schema ${snapshot?.schemaVersion}: ${problems[0].message}`, { problems });
  for (const file of annexFiles) {
    if (typeof file?.name !== 'string' || !ANNEX_NAME.test(file.name)) refuse('ANNEX_NAME', 'Annex files must be named annex/<packaging id>/<document>.pdf or .json (packaging id: letters, digits, dot, dash, underscore).');
  }
  const dossier = JSON.parse(stableStringify({ ...snapshot, disclaimer: disclaimerFor(snapshot) }));
  const json = stableStringify(dossier);
  // The hash a reader holds outside the archive is the hash of the snapshot as it was stored: the dossier without the disclaimer
  // this function adds. It is recomputed here from the snapshot given, not trusted from anywhere.
  const snapshotHash = snapshotSha256(snapshot);
  const pdf = await renderPdf(dossier, { json });
  const files = [
    { name: 'dossier.json', content: Buffer.from(json) },
    { name: 'dossier.pdf', content: pdf },
    ...evidenceFiles.map((file) => ({ name: `evidence/${String(file.name).replace(SAFE_EVIDENCE_NAME, '_')}`, content: Buffer.from(file.content) })),
    ...annexFiles.map((file) => ({ name: file.name, content: Buffer.from(file.content) })),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const manifest = stableStringify(createManifest2({ dossier, files, snapshotHash }));
  const zip = buildEvidenceZip([...files, { name: 'checksum-manifest.json', content: Buffer.from(manifest) }]);
  return { dossier, json, pdf, manifest, zip, files, snapshotSha256: snapshotHash };
}
