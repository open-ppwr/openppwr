import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { buildEvidenceZip } from '@openppwr/evidence';
import PDFDocument from 'pdfkit';

export const FICTION_DISCLAIMER = 'All companies, products, materials, suppliers and documents in this environment are fictional and generated exclusively for demonstration and testing.';

// The disclaimer a dossier carries belongs to the tenant it describes, and the tenant row has held one
// since migration 001 — `dossier-service.mjs` already selects it and puts it in `organization`. This
// module then overwrote it with the constant above, on every dossier, so the product's actual deliverable
// declared its own contents fictional no matter whose data it held. A deployment holding one real
// organization's packaging data produced a compliance dossier saying that organization does not exist.
//
// Resolved from the snapshot instead, with the constant kept as the default rather than as the answer.
// That direction matters: a tenant created without a disclaimer, or a snapshot from before this change,
// still gets marked fictional. Nothing silently loses the marker — a document only stops declaring itself
// a demonstration when a tenant explicitly says it is not one, which is a decision someone had to make and
// record in the database.
//
// An empty string is honoured as "no disclaimer", deliberately: it is the only way for a real tenant to
// produce a document with no such line at all, and `??` rather than `||` is what makes it reachable.
function disclaimerFor(snapshot) {
  const organization = snapshot?.organization;
  if (organization && typeof organization === 'object' && typeof organization.disclaimer === 'string') {
    return organization.disclaimer;
  }
  return FICTION_DISCLAIMER;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function stableStringify(value) {
  return `${JSON.stringify(canonical(value), null, 2)}\n`;
}

const dossierCatalogs={
  en:{title:'OpenPPWR Community dossier',organization:'Organization',assessments:'Assessments',outcomes:'Outcomes',rules:'Rules',generated:'Generated',review:'',historical:'Historical results (rules no longer in force)',historicalCounts:'Results and gaps under rules that are not in force: {a} result(s), {g} gap(s)',historicalTag:'historical'},
  pl:{title:'Dokumentacja OpenPPWR Community',organization:'Organizacja',assessments:'Oceny',outcomes:'Wyniki',rules:'Reguły',generated:'Wygenerowano',review:'',historical:'Wyniki historyczne (reguły, które nie obowiązują)',historicalCounts:'Wyniki i luki według reguł, które nie obowiązują: wyniki {a}, luki {g}',historicalTag:'historyczna'},
  de:{title:'OpenPPWR Community Dossier',organization:'Organisation',assessments:'Bewertungen',outcomes:'Ergebnisse',rules:'Regeln',generated:'Erstellt',review:'REQUIRES HUMAN DE REGULATORY REVIEW',historical:'Historische Ergebnisse (Regeln, die nicht mehr gelten)',historicalCounts:'Ergebnisse und Lücken unter nicht geltenden Regeln: {a} Ergebnis(se), {g} Lücke(n)',historicalTag:'historisch'},
};
const require=createRequire(import.meta.url);
const fontPath=require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');

// The text lines of the PDF, exported so the wording (the historical-rule warnings in particular) can be tested
// without parsing a PDF whose font is embedded as glyph identifiers.
export function dossierPdfLines(dossier) {
  const assessments = dossier.assessments || (dossier.assessment ? [dossier.assessment] : []);
  const organization = typeof dossier.organization === 'string' ? dossier.organization : dossier.organization?.name;
  const text=dossierCatalogs[dossier.locale]||dossierCatalogs.en;
  // A snapshot from 1.3.0 on labels every result `ruleStanding`. Results under a rule that is no longer in force
  // (withdrawn, replaced, expired) are listed apart and flagged: the headline outcomes describe the rules in force,
  // and the warning per rule names why the others are historical. An older snapshot has no label, so every result
  // counts as before and its dossier regenerates byte for byte.
  const isHistorical = (item) => item.ruleStanding === 'historical';
  const outcomes = assessments.filter((item) => !isHistorical(item)).reduce((summary, item) => ({ ...summary, [item.outcome]: (summary[item.outcome] || 0) + 1 }), {});
  const ruleVersions = [...new Set(assessments.map((item) => `${item.ruleId} ${item.ruleVersion}${isHistorical(item) ? ` [${text.historicalTag}]` : ''}`))].sort().join(', ');
  const warnings = Array.isArray(dossier.historicalRuleWarnings) ? dossier.historicalRuleWarnings.filter((item) => item && typeof item.message === 'string') : [];
  const historicalLines = warnings.length
    ? [
        text.historical,
        text.historicalCounts.replace('{a}', String(assessments.filter(isHistorical).length)).replace('{g}', String((Array.isArray(dossier.gaps) ? dossier.gaps : []).filter(isHistorical).length)),
        ...warnings.map((item) => `! ${item.message}`),
      ]
    : [];
  const lines = [
    text.title,
    `${text.organization}: ${organization}`,
    `${text.assessments}: ${assessments.length}`,
    `${text.outcomes}: ${Object.entries(outcomes).sort().map(([key,value]) => `${key}=${value}`).join(', ')}`,
    `${text.rules}: ${ruleVersions}`,
    `${text.generated}: ${dossier.generatedAt || dossier.frozenAt}`,
    ...historicalLines,
    // `buildDossierArtifacts` has already resolved this onto the canonical object, so the PDF and the JSON
    // cannot disagree about it. Read from the dossier rather than re-resolved here: two call sites deciding
    // the same thing separately is how a document ends up saying one thing and its machine-readable twin
    // another, and this pair is checksummed together and presented as one artifact.
    dossier.disclaimer ?? FICTION_DISCLAIMER,
    text.review,
  ].filter((line) => line !== '');
  return lines;
}

export async function renderDossierPdf(dossier) {
  const lines = dossierPdfLines(dossier);
  const timestamp=new Date(dossier.generatedAt||dossier.frozenAt);
  const document=new PDFDocument({size:'A4',margin:56,pdfVersion:'1.4',compress:false,info:{Title:lines[0],Author:'OpenPPWR Community',Creator:'OpenPPWR',Producer:'OpenPPWR',CreationDate:timestamp,ModDate:timestamp}});
  const chunks=[];
  document.on('data',(chunk)=>chunks.push(chunk));
  const finished=new Promise((resolvePdf,rejectPdf)=>{document.on('end',()=>resolvePdf(Buffer.concat(chunks)));document.on('error',rejectPdf);});
  document.font(fontPath).fontSize(18).text(lines[0]);
  document.moveDown().fontSize(10);
  for(const line of lines.slice(1).filter(Boolean))document.text(line,{lineGap:5});
  document.end();
  return finished;
}

function checksum(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function createChecksumManifest(files) {
  return {
    algorithm: 'SHA-256',
    files: [...files].sort((a, b) => a.name.localeCompare(b.name)).map((file) => ({
      name: file.name,
      sizeBytes: Buffer.byteLength(file.content),
      sha256: checksum(file.content),
    })),
  };
}

// A working report is not a dossier and is never verified as one: it has no manifest, no checksums and no snapshot. Handing one to a
// verifier or to the builder of dossiers is refused by name, so the refusal says what the file is.
export const WORKING_REPORT_REFUSAL = 'working report, not a frozen dossier';
export function refuseWorkingReport(value) {
  if (value && typeof value === 'object' && value.documentKind === 'working_report') {
    throw Object.assign(new TypeError(WORKING_REPORT_REFUSAL), { code: 'WORKING_REPORT_NOT_A_DOSSIER' });
  }
}

export function verifyChecksumManifest(manifestInput, files) {
  const manifest = typeof manifestInput === 'string' ? JSON.parse(manifestInput) : manifestInput;
  refuseWorkingReport(manifest);
  return stableStringify(manifest) === stableStringify(createChecksumManifest(files));
}

// The folder name of a packaging's annex documents. An identifier of the safe set (letters, digits, dot, dash, underscore, at
// most 128 characters, a letter or digit first) keeps its name, so a dossier made before this function existed verifies as it
// did. Anything else becomes `h-` and 40 hexadecimal digits of its SHA-256; a safe identifier that looks like that is encoded
// too, so the two sets cannot meet. The document inside carries the real identifier.
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const ENCODED_SEGMENT = /^h-[0-9a-f]{40}$/u;
export function annexPathSegment(packagingId) {
  const id = String(packagingId ?? '');
  if (SAFE_SEGMENT.test(id) && !ENCODED_SEGMENT.test(id)) return id;
  return `h-${checksum(id).slice(0, 40)}`;
}
// The name of an evidence file inside the dossier: characters outside the safe set become an underscore, which is what the ZIP
// has always done; doing it here makes the manifest list the name the ZIP holds.
const safeEvidenceName = (name) => String(name).replace(/[^a-zA-Z0-9._-]/gu, '_');

// `annexFiles` are the Annex VII and VIII documents (PDF and JSON) generated for the packaging in the snapshot:
// `{ name, content }` entries whose names start with `annex/`. They join the ZIP and the checksum manifest exactly
// like the evidence files, so the manifest covers them and verification stays one rule for every file.
export async function buildDossierArtifacts(snapshot, evidenceFiles = [], annexFiles = []) {
  refuseWorkingReport(snapshot);
  for (const file of annexFiles) {
    if (typeof file?.name !== 'string' || !/^annex\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[a-z-]+\.(pdf|json)$/u.test(file.name)) {
      throw new TypeError('Annex files must be named annex/<packaging id>/<document>.pdf or .json (packaging id: letters, digits, dot, dash, underscore).');
    }
  }
  const dossier = canonical({ ...structuredClone(snapshot), disclaimer: disclaimerFor(snapshot) });
  const json = stableStringify(dossier);
  const pdf = await renderDossierPdf(dossier);
  const files = [
    { name: 'dossier.json', content: Buffer.from(json) },
    { name: 'dossier.pdf', content: pdf },
    ...evidenceFiles.map((file) => ({ name: `evidence/${safeEvidenceName(file.name)}`, content: Buffer.from(file.content) })),
    ...annexFiles.map((file) => ({ name: file.name, content: Buffer.from(file.content) })),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const manifest = stableStringify(createChecksumManifest(files));
  const zip = buildEvidenceZip([...files, { name: 'checksum-manifest.json', content: Buffer.from(manifest) }]);
  return { dossier, json, pdf, manifest, zip, files };
}
