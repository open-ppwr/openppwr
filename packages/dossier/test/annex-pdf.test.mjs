// Annex VII / VIII PDF: banner states, Polish and German glyphs reach the page, annex files join the ZIP and manifest,
// and a dossier built without annex files is unchanged (old dossiers keep verifying).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDossierArtifacts, createChecksumManifest, verifyChecksumManifest } from '../src/index.mjs';
import { renderAnnexDocumentPdf, annexDocumentBanner } from '../src/annex-pdf.mjs';
import { buildTechnicalDocumentation } from '../src/technical-documentation.mjs';
import { buildDeclarationOfConformity } from '../src/declaration-of-conformity.mjs';

const GENERATED_AT = '2026-12-22T10:00:00.000Z';
const PACKAGING_ID = '11111111-1111-4111-8111-111111111111';
const OPERATOR = { id: '22222222-2222-4222-8222-222222222222', legal_name: 'Zażółć Gęślą Jaźń GmbH – Größe', address_line: 'Łódzka 1', postal_code: '90-001', city: 'Łódź', country_code: 'PL' };

function technicalData(overrides = {}) {
  return {
    documentation: { id: '33333333-3333-4333-8333-333333333333', packaging_id: PACKAGING_ID, version: 1, manufacturer_operator_id: OPERATOR.id, authorised_representative_operator_id: null, general_description: 'Pojemnik: ąćęłńóśźż ÄÖÜß', placed_on_market_on: null, reusability: null, ...overrides },
    packaging: { id: PACKAGING_ID, name: 'Butelka ŁÓDŹ' }, drawings: [], standards: [], testReports: [], manufacturer: OPERATOR, representative: null, mandate: null,
  };
}

function declarationData() {
  return {
    declaration: { id: '44444444-4444-4444-8444-444444444444', packaging_id: PACKAGING_ID, version: 1, documentation_id: '33333333-3333-4333-8333-333333333333', manufacturer_operator_id: OPERATOR.id, authorised_representative_operator_id: null, declaration_number: 'DoC-1' },
    packaging: { id: PACKAGING_ID, name: 'Butelka' }, manufacturer: OPERATOR, representative: null, signatures: [], documentationData: technicalData(),
  };
}

// --- minimal PDF text reader (same technique as locale-glyphs.test.mjs: ToUnicode CMap, uncompressed streams)
function readObjects(pdf) {
  const text = pdf.toString('latin1'); const objects = new Map(); let cursor = 0;
  while (cursor < text.length) {
    const marker = text.indexOf(' 0 obj', cursor); if (marker < 0) break;
    let digits = marker; while (digits > 0 && text[digits - 1] >= '0' && text[digits - 1] <= '9') digits -= 1;
    if (digits === marker) { cursor = marker + 6; continue; }
    const id = Number(text.slice(digits, marker)); const start = marker + 6;
    const streamAt = text.indexOf('stream', start); const endAt = text.indexOf('endobj', start);
    if (streamAt >= 0 && (endAt < 0 || streamAt < endAt)) {
      const dict = text.slice(start, streamAt); let data = streamAt + 6;
      if (text[data] === '\r') data += 1; if (text[data] === '\n') data += 1;
      const length = Number(/\/Length\s+(\d+)/u.exec(dict)?.[1]);
      objects.set(id, { dict, data: pdf.subarray(data, data + length) }); cursor = data + length;
    } else { objects.set(id, { dict: text.slice(start, endAt), data: null }); cursor = endAt + 6; }
  }
  return objects;
}
const hex = (t) => { const d = t.replace(/[^0-9a-fA-F]/gu, ''); return Buffer.from(d.length % 2 ? `${d}0` : d, 'hex'); };
const u16 = (b) => Buffer.from(b).swap16().toString('utf16le');
function readText(pdf) {
  const objects = readObjects(pdf);
  const maps = [...objects.values()].filter((o) => o.data && /begincmap/u.test(o.data.toString('latin1', 0, 400)));
  const pages = [...objects.values()].filter((o) => o.data && /BT/u.test(o.data.toString('latin1', 0, 4000)) && !/begincmap/u.test(o.data.toString('latin1', 0, 400)));
  return { maps, pages };
}
// Per text run the font changes between regular and bold; decode every run with every CMap and take, per run, the one with no misses.
function pageText(pdf) {
  const { maps, pages } = readText(pdf); let all = '';
  const decodeRun = (cm, run) => {
    const map = new Map(); let t = cm.data.toString('latin1');
    t = t.replace(/<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>\s*\[([^\]]*)\]/gu, (w, low, _h, body) => { const first = hex(low).readUInt16BE(0); let i = 0; for (const d of body.matchAll(/<([0-9a-fA-F\s]+)>/gu)) { map.set(first + i, u16(hex(d[1]))); i += 1; } return ''; });
    for (const m of t.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/gu)) map.set(hex(m[1]).readUInt16BE(0), u16(hex(m[2])));
    let out = ''; const b = hex(run);
    for (let a = 0; a + 1 < b.length; a += 2) { const c = map.get(b.readUInt16BE(a)); if (c === undefined) return null; out += c; }
    return out;
  };
  for (const page of pages) {
    for (const run of page.data.toString('latin1').matchAll(/<([0-9a-fA-F\s]+)>/gu)) {
      const candidates = maps.map((cm) => decodeRun(cm, run[1])).filter((v) => v !== null);
      all += candidates.length ? candidates[0] : '';
    }
  }
  return all;
}

test('banner: incomplete technical documentation is a blocking draft with the gap count', () => {
  const doc = buildTechnicalDocumentation(technicalData(), { locale: 'en', generatedAt: GENERATED_AT });
  const banner = annexDocumentBanner(doc);
  assert.equal(banner.level, 'blocking');
  assert.equal(banner.code, 'INCOMPLETE');
  assert.match(banner.text, new RegExp(`${doc.gaps.length} required`));
});

test('banner: an unsigned declaration is blocking even when its fields are complete; no declaration is blocking-free by default', () => {
  const doc = buildDeclarationOfConformity(declarationData(), { locale: 'pl', generatedAt: GENERATED_AT });
  assert.notEqual(annexDocumentBanner(doc).level, 'ok');
  const forced = { ...doc, gaps: [], status: 'COMPLETE_UNSIGNED' };
  assert.equal(annexDocumentBanner(forced).code, 'UNSIGNED');
  assert.equal(annexDocumentBanner({ ...forced, status: 'COMPLETE_SIGNATURE_RECORDED' }).level, 'ok');
  assert.equal(annexDocumentBanner({ ...forced, status: 'SIGNATURE_DIGEST_MISMATCH' }).code, 'SIGNATURE_DIGEST_MISMATCH');
});

for (const [locale, alphabet, marker] of [['pl', 'ąćęłńóśźżŁÓŻŹ', null], ['de', 'äöüßÄÖÜ', 'REQUIRES HUMAN DE REGULATORY REVIEW']]) {
  test(`${locale}: technical documentation PDF renders the locale alphabet, banner and (de) review marker`, async () => {
    const data = technicalData({ general_description: `Zażółć ${alphabet} ÄÖÜß` });
    const doc = buildTechnicalDocumentation(data, { locale, generatedAt: GENERATED_AT });
    const pdf = await renderAnnexDocumentPdf(doc);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    const text = pageText(pdf);
    for (const ch of alphabet) assert.ok(text.includes(ch), `missing ${ch} in rendered ${locale} PDF`);
    assert.ok(text.includes(annexDocumentBanner(doc).text.slice(0, 12)), 'banner text must be on the page');
    if (marker) assert.ok(text.includes(marker), 'German review marker must stay on the PDF');
    else assert.ok(!text.includes('REQUIRES HUMAN DE REGULATORY REVIEW'));
    assert.deepEqual(await renderAnnexDocumentPdf(doc), pdf, 'rendering is reproducible');
  });
}

test('declaration PDF says it is not signed', async () => {
  const doc = buildDeclarationOfConformity(declarationData(), { locale: 'en', generatedAt: GENERATED_AT });
  const text = pageText(await renderAnnexDocumentPdf(doc));
  assert.ok(/INCOMPLETE DRAFT|NOT SIGNED/u.test(text));
  assert.ok(text.includes('not recorded') || text.includes('Annex VIII'), 'declaration body is on the page');
});

test('rejects anything that is not a generated annex document', async () => {
  await assert.rejects(() => renderAnnexDocumentPdf({ kind: 'dossier', text: 'x' }), TypeError);
  await assert.rejects(() => renderAnnexDocumentPdf(null), TypeError);
});

test('annex files join the zip and the manifest; without them the dossier is exactly as before', async () => {
  const snapshot = { schemaVersion: '1.0.0', locale: 'en', generatedAt: GENERATED_AT, organization: { name: 'ACME' }, assessments: [], evidence: [], gaps: [] };
  const before = await buildDossierArtifacts(snapshot);
  const same = await buildDossierArtifacts(snapshot, [], []);
  assert.equal(same.manifest, before.manifest);
  assert.ok(same.zip.equals(before.zip));
  const doc = buildTechnicalDocumentation(technicalData(), { locale: 'en', generatedAt: GENERATED_AT });
  const annex = [
    { name: `annex/${PACKAGING_ID}/technical-documentation.pdf`, content: await renderAnnexDocumentPdf(doc) },
    { name: `annex/${PACKAGING_ID}/technical-documentation.json`, content: Buffer.from(JSON.stringify(doc)) },
  ];
  const withAnnex = await buildDossierArtifacts(snapshot, [], annex);
  const manifest = JSON.parse(withAnnex.manifest);
  for (const file of annex) assert.ok(manifest.files.some((m) => m.name === file.name && m.sha256.length === 64), `${file.name} in manifest`);
  assert.ok(verifyChecksumManifest(withAnnex.manifest, withAnnex.files));
  assert.ok(!verifyChecksumManifest(before.manifest, withAnnex.files), 'old manifest does not cover new files');
  assert.ok(verifyChecksumManifest(createChecksumManifest(before.files), before.files));
  assert.ok(withAnnex.zip.includes(Buffer.from(`annex/${PACKAGING_ID}/technical-documentation.pdf`)));
});

test('annex file names are confined to annex/<uuid>/<name>.pdf|json', async () => {
  const snapshot = { schemaVersion: '1.0.0', locale: 'en', generatedAt: GENERATED_AT, organization: { name: 'ACME' } };
  for (const name of ['../x.pdf', 'annex/../x.pdf', 'evidence/x.pdf', `annex/${PACKAGING_ID}/x.exe`]) {
    await assert.rejects(() => buildDossierArtifacts(snapshot, [], [{ name, content: 'x' }]), TypeError, name);
  }
});
