// The working report cannot be mistaken for a dossier: its kind, its schema, its file names, the bars and the watermark on every page of
// the PDF, the notice at the head of the JSON and the CSV, and the refusal of the dossier verifier and builder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { csvCell } from '../../packaging-master/src/epr.mjs';
import { buildDossierArtifacts, createChecksumManifest, refuseWorkingReport, verifyChecksumManifest, WORKING_REPORT_REFUSAL } from '../src/index.mjs';
import {
  buildWorkingReport, DE_REVIEW_MARKER, evidenceLabel, NOTICE, renderWorkingReportCsv, renderWorkingReportJson, renderWorkingReportPdfWithMeta,
  WORKING_REPORT_KIND, workingReportBarText, workingReportFileName, workingReportLines,
} from '../src/working-report.mjs';

const GENERATED_AT = '2026-12-22T10:00:00.000Z';

function fixture({ locale = 'en', packagingCount = 70, name = 'Opakowanie' } = {}) {
  const packaging = Array.from({ length: packagingCount }, (_, index) => ({ id: `PKG-${String(index + 1).padStart(3, '0')}`, name: `${name} ${index + 1}`, packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', supplierName: 'Dostawca Łódź' }));
  const results = [];
  const gaps = [];
  for (const item of packaging) {
    results.push({ packagingId: item.id, packagingName: item.name, ruleId: 'RULE-A', ruleVersion: '1.0.0', standing: 'in_force', outcome: 'UNKNOWN', evaluatedAt: GENERATED_AT, explanation: ['Brakuje wymaganej danej: żółć ąćęłńóśźż', 'Fehlt: Größe äöüß ÄÖÜ'], missingInputs: [{ name: 'derived.heavyMetalsLimitSatisfied', label: 'Results for lead, cadmium (Article 5(4))' }], missingEvidence: ['SUBSTANCES_OF_CONCERN_ASSESSMENT'] });
    results.push({ packagingId: item.id, packagingName: item.name, ruleId: 'RULE-B', ruleVersion: '2.0.0', standing: 'in_force', outcome: 'PASS', evaluatedAt: GENERATED_AT, explanation: ['ok'], missingInputs: [], missingEvidence: [] });
    results.push({ packagingId: item.id, packagingName: item.name, ruleId: 'RULE-OLD', ruleVersion: '1.0.0', standing: 'historical', outcome: 'FAIL', evaluatedAt: GENERATED_AT, explanation: ['old'], missingInputs: [], missingEvidence: [] });
    gaps.push({ id: `GAP-${item.id}`, packagingId: item.id, ruleId: 'RULE-A', ruleVersion: '1.0.0', status: 'open', ownerId: item.id === 'PKG-002' ? null : '11111111-1111-4111-8111-111111111111', standing: 'in_force', updatedAt: GENERATED_AT });
  }
  gaps.push({ id: 'GAP-OLD', packagingId: 'PKG-001', ruleId: 'RULE-OLD', ruleVersion: '1.0.0', status: 'open', ownerId: null, standing: 'historical', updatedAt: GENERATED_AT });
  gaps.push({ id: 'GAP-CLOSED', packagingId: 'PKG-001', ruleId: 'RULE-A', ruleVersion: '0.9.0', status: 'closed', ownerId: null, standing: 'in_force', updatedAt: GENERATED_AT });
  return buildWorkingReport({
    reportId: '00000000-0000-4000-8000-000000000001', generatedAt: GENERATED_AT, generatorVersion: '1.4.0', locale,
    organization: { name: 'ACME Łódź — Größe', disclaimer: 'Fictional.' }, packagingTotal: packagingCount, filters: { packagingIds: null, ruleIds: null },
    packaging, results, gaps,
    missingAssessments: [{ packagingId: 'PKG-001', ruleId: 'RULE-C', ruleVersion: '1.0.0' }], stale: [{ packagingId: 'PKG-003' }],
    evidenceOutstanding: [{ packagingId: 'PKG-001', supplierId: 'SUP-1', supplierName: 'Dostawca Łódź', evidenceType: 'RECYCLED_CONTENT_DECLARATION', ruleId: 'RULE-A', ruleVersion: '1.0.0', state: 'not_provided' }],
    rulesInForce: [{ ruleId: 'RULE-A', version: '1.0.0', sourceReference: 'Article 5(4)', effectiveFrom: '2026-01-01', effectiveTo: null }],
    upcomingRules: [{ ruleId: 'RULE-FUTURE', version: '1.0.0', sourceReference: 'Article 7', effectiveFrom: '2030-01-01' }],
    freeze: { code: 'READY_FOR_REVIEW_BLOCKED', packagingCount, rulesInForce: 2, expectedAssessments: packagingCount * 2, missingCount: 1, blockingCount: packagingCount, openGapCount: packagingCount, staleCount: 1 },
    registerFor: (ruleId) => (ruleId === 'RULE-A' ? { registers: [{ id: 'heavy-metals', name: 'Heavy metal results' }], evidence: true, data: false } : { registers: [] }),
  });
}

// ---- minimal PDF reader: page by page, each text run decoded with the font it was drawn in (Tf -> font -> ToUnicode) --------------------
function objectsOf(pdf) {
  const text = pdf.toString('latin1'); const objects = new Map(); const pattern = /(\d+) 0 obj/gu; let found;
  while ((found = pattern.exec(text)) !== null) {
    const start = found.index + found[0].length; const end = text.indexOf('endobj', start);
    const streamAt = text.indexOf('stream', start);
    if (streamAt >= 0 && streamAt < end) {
      const dict = text.slice(start, streamAt); let data = streamAt + 6;
      if (text[data] === '\r') data += 1; if (text[data] === '\n') data += 1;
      const length = Number(/\/Length\s+(\d+)/u.exec(dict)?.[1]);
      objects.set(Number(found[1]), { dict, data: pdf.subarray(data, data + length) });
      pattern.lastIndex = data + length;
    } else { objects.set(Number(found[1]), { dict: text.slice(start, end), data: null }); pattern.lastIndex = end; }
  }
  return objects;
}
const hexBytes = (t) => { const d = t.replace(/[^0-9a-fA-F]/gu, ''); return Buffer.from(d.length % 2 ? `${d}0` : d, 'hex'); };
const utf16 = (b) => Buffer.from(b).swap16().toString('utf16le');
function cmapOf(stream) {
  const map = new Map(); let text = stream.toString('latin1');
  text = text.replace(/<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>\s*\[([^\]]*)\]/gu, (_all, low, _high, body) => { const first = hexBytes(low).readUInt16BE(0); let i = 0; for (const d of body.matchAll(/<([0-9a-fA-F\s]+)>/gu)) { map.set(first + i, utf16(hexBytes(d[1]))); i += 1; } return ''; });
  for (const m of text.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/gu)) map.set(hexBytes(m[1]).readUInt16BE(0), utf16(hexBytes(m[2])));
  return map;
}
function pagesText(pdf) {
  const objects = objectsOf(pdf);
  const fonts = new Map();
  for (const [, object] of objects) for (const m of object.dict.matchAll(/\/(F\d+)\s+(\d+) 0 R/gu)) {
    const font = objects.get(Number(m[2])); const toUnicode = /\/ToUnicode\s+(\d+) 0 R/u.exec(font?.dict ?? '')?.[1];
    if (toUnicode) fonts.set(m[1], cmapOf(objects.get(Number(toUnicode)).data));
  }
  const pages = [];
  for (const [, object] of objects) {
    if (!/\/Type\s*\/Page\b(?!s)/u.test(object.dict) || !/\/Contents\s+(\d+) 0 R/u.test(object.dict)) continue;
    const content = objects.get(Number(/\/Contents\s+(\d+) 0 R/u.exec(object.dict)[1])).data.toString('latin1');
    let font = null; let out = '';
    for (const token of content.matchAll(/\/(F\d+)\s+[\d.]+\s+Tf|\[([^\]]*)\]\s*TJ|<([0-9a-fA-F]+)>\s*Tj/gu)) {
      if (token[1]) { font = fonts.get(token[1]); continue; }
      const runs = token[2] !== undefined ? [...token[2].matchAll(/<([0-9a-fA-F]+)>/gu)].map((m) => m[1]) : [token[3]];
      for (const run of runs) { const bytes = hexBytes(run); for (let i = 0; i + 1 < bytes.length; i += 2) out += font?.get(bytes.readUInt16BE(i)) ?? '\uFFFD'; }
    }
    pages.push(out);
  }
  return pages;
}

test('the report says what it is and is not: kind, frozen, no snapshot, own schema, no manifest, no signature', () => {
  const report = fixture();
  assert.equal(report.documentKind, WORKING_REPORT_KIND);
  assert.equal(report.frozen, false);
  assert.equal(report.reviewSnapshotId, null);
  assert.equal(report.complete, false);
  assert.match(report.schema, /^openppwr\.working-report\//u);
  assert.equal(report.schemaVersion, undefined, 'the dossier field is not borrowed');
  assert.equal(report.frozenAt, undefined);
  for (const forbidden of ['manifest', 'checksums', 'signature', 'snapshotSha256', 'sha256', 'zip']) assert.equal(Object.hasOwn(report, forbidden), false, forbidden);
  assert.deepEqual(report.notice, NOTICE);
  assert.equal(report.review, DE_REVIEW_MARKER);
  assert.match(workingReportFileName(GENERATED_AT, 'pdf'), /^working-report-2026-12-22-INCOMPLETE\.pdf$/u);
});

test('the numbers of the summary equal the lists they summarise', () => {
  const report = fixture();
  const s = report.summary;
  assert.equal(s.results, report.results.length);
  assert.equal(s.resultsInForce, report.results.filter((r) => r.standing === 'in_force').length);
  assert.equal(s.unknown, report.results.filter((r) => r.standing === 'in_force' && r.outcome === 'UNKNOWN').length);
  assert.equal(s.fail, 0, 'a FAIL under a rule no longer in force is not counted as current');
  assert.equal(s.historicalResults, 70);
  assert.equal(s.openGaps, 70, 'a closed gap and a gap under a historical rule are not open gaps of the report');
  assert.equal(s.openGapsWithoutOwner, 1);
  assert.equal(s.missingAssessments, 1);
  assert.equal(s.staleAssessments, 1);
  assert.equal(s.toComplete, report.toComplete.length);
  assert.equal(report.toComplete.filter((r) => r.kind === 'input').length, 70);
  assert.equal(report.toComplete.filter((r) => r.kind === 'evidence').length, 70);
  assert.deepEqual(report.toComplete.find((r) => r.kind === 'input').registers, [{ id: 'heavy-metals', name: 'Heavy metal results' }]);
  assert.equal(workingReportBarText(report).includes('open gaps: 70, unknown: 70'), true);
});

test('missing evidence is named for a person, in three languages, and an unknown type is not invented', () => {
  assert.equal(evidenceLabel('SUBSTANCES_OF_CONCERN_ASSESSMENT', 'de'), 'Bewertung bedenklicher Stoffe');
  assert.equal(evidenceLabel('SUBSTANCES_OF_CONCERN_ASSESSMENT', 'pl'), 'Ocena substancji zanieczyszczających');
  assert.equal(evidenceLabel('SOME_NEW_TYPE', 'en'), 'Evidence: some new type');
});

test('JSON: the notice is at the head, the content is the report, nothing of a dossier is added', () => {
  const text = renderWorkingReportJson(fixture());
  assert.deepEqual(Object.keys(JSON.parse(text)).slice(0, 7), ['documentKind', 'frozen', 'reviewSnapshotId', 'complete', 'schema', 'notice', 'review']);
  assert.ok(text.indexOf('"notice"') < text.indexOf('"results"'));
  assert.ok(!/"manifest"|"signature"|"snapshotSha256"/u.test(text));
});

test('CSV: the notice leads in three languages, every cell passes the formula guard, the count column stays numeric', () => {
  const report = fixture({ packagingCount: 3 });
  report.results[0].explanation = ['=HYPERLINK("http://x","y")'];
  report.results[0].packagingName = '@cmd';
  const csv = renderWorkingReportCsv(report, { cell: csvCell });
  const lines = csv.split('\r\n');
  assert.ok(lines[0].startsWith('document_kind'));
  assert.ok(csv.slice(0, csv.indexOf('row_type')).includes(NOTICE.pl) || csv.slice(0, 2000).includes('RAPORT ROBOCZY'));
  assert.ok(lines.slice(0, 10).some((line) => line.includes(DE_REVIEW_MARKER)));
  assert.ok(csv.includes("'=HYPERLINK"), 'a formula in a cell gets an apostrophe');
  assert.ok(csv.includes(",'@cmd,") || csv.includes("'@cmd"));
  for (const line of lines.filter(Boolean)) assert.ok(!/(^|,)[=+@]/u.test(line.replace(/"[^"]*"/gu, '""')), `unguarded cell in: ${line.slice(0, 80)}`);
  assert.throws(() => renderWorkingReportCsv(report), /CSV cell function/u, 'no cell function, no CSV');
});

test('PDF: at least three pages, and the bar, the notice in three languages, the German marker and the watermark are on EVERY page', async () => {
  const report = fixture();
  const { pdf, pageCount, topBars, bottomBars, watermarks } = await renderWorkingReportPdfWithMeta(report);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pageCount >= 3, `expected a long report, got ${pageCount} pages`);
  assert.equal(topBars, pageCount);
  assert.equal(bottomBars, pageCount);
  assert.equal(watermarks, pageCount);
  const pages = pagesText(pdf);
  assert.equal(pages.length, pageCount, 'the pages read from the file are the pages drawn');
  const squash = (value) => value.replace(/\s+/gu, ""); const bar = squash(workingReportBarText(report));
  pages.map(squash).forEach((text, index) => {
    assert.equal(text.split(bar).length - 1, 2, `page ${index + 1}: the bar must be at the top and at the bottom`);
    assert.ok(text.includes(squash(NOTICE.en)) && text.includes(squash(NOTICE.pl)) && text.includes(squash(NOTICE.de)), `page ${index + 1}: notice in three languages`);
    assert.ok(text.includes(squash(DE_REVIEW_MARKER)), `page ${index + 1}: German review marker`);
    assert.ok(text.includes('INCOMPLETE'), `page ${index + 1}: watermark`);
    assert.ok(text.includes(`${index + 1}/${pageCount}`), `page ${index + 1}: page number`);
  });
  assert.ok(pdf.toString('latin1').includes('WORKING REPORT - INCOMPLETE - NOT A REVIEW DOSSIER'), 'the metadata says it too');
  assert.deepEqual((await renderWorkingReportPdfWithMeta(report)).pdf, pdf, 'reproducible');
});

for (const [locale, alphabet] of [['pl', 'ąćęłńóśźżĄĆĘŁŃÓŚŹŻ'], ['de', 'äöüßÄÖÜ']]) {
  test(`PDF in ${locale}: the alphabet of the language reaches the page, with outlines`, async () => {
    const report = fixture({ locale, packagingCount: 4, name: `Name ${alphabet}` });
    const text = pagesText((await renderWorkingReportPdfWithMeta(report)).pdf).join('\n');
    for (const character of alphabet) assert.ok(text.includes(character), `${character} missing in ${locale}`);
    assert.ok(!text.includes('\uFFFD'), 'every glyph decodes through the font');
    assert.ok(text.includes(locale === 'pl' ? 'Raport roboczy' : 'Arbeitsbericht'), 'the language is the one asked for');
  });
}

test('the lines say how the report differs from the dossier and what stops the freeze', () => {
  const lines = workingReportLines(fixture({ locale: 'en' })).map((l) => l.text).join('\n');
  assert.match(lines, /This is not the dossier/u);
  assert.match(lines, /READY_FOR_REVIEW_BLOCKED/u);
  assert.match(lines, /Rules that start later/u);
  assert.match(lines, /RULE-FUTURE 1\.0\.0 \| in force from 2030-01-01/u);
});

test('the dossier verifier and the dossier builder refuse a working report by name; a real dossier snapshot is not refused', async () => {
  const report = fixture({ packagingCount: 2 });
  assert.throws(() => verifyChecksumManifest(report, []), (error) => error.code === 'WORKING_REPORT_NOT_A_DOSSIER' && error.message === WORKING_REPORT_REFUSAL);
  assert.throws(() => verifyChecksumManifest(renderWorkingReportJson(report), []), /working report, not a frozen dossier/u);
  await assert.rejects(buildDossierArtifacts(report), /working report, not a frozen dossier/u);
  // Controls: the refusal is for this kind and nothing else.
  assert.doesNotThrow(() => refuseWorkingReport({ schemaVersion: '1.0.0' }));
  assert.equal(verifyChecksumManifest(createChecksumManifest([{ name: 'a', content: Buffer.from('x') }]), [{ name: 'a', content: Buffer.from('x') }]), true);
  const built = await buildDossierArtifacts({ schemaVersion: '1.0.0', locale: 'en', generatedAt: GENERATED_AT, organization: { name: 'X', disclaimer: '' }, assessments: [], gaps: [], evidence: [], auditVerification: { valid: true } });
  assert.ok(built.manifest && built.zip, 'a dossier still has a manifest and a ZIP');
});

test('input without an identifier or a time is refused', () => {
  assert.throws(() => buildWorkingReport({ generatedAt: GENERATED_AT }), /reportId/u);
  assert.throws(() => buildWorkingReport({ reportId: 'x' }), /generatedAt/u);
  assert.throws(() => renderWorkingReportJson({ documentKind: 'dossier' }), /Not a working report/u);
});

// ---- R4-01: the PDF is bounded per list, says what it leaves out, and is drawn off the thread of the API ----------------------------------
import { limitForPdf, WORKING_REPORT_PDF_LIMITS } from '../src/working-report.mjs';
import { renderWorkingReportPdfIsolated } from '../src/working-report-isolated.mjs';

function heavy({ packagingCount = 200, locale = 'en' } = {}) {
  const report = fixture({ packagingCount, locale });
  return report;
}

test('PDF: every list is cut to its limit and the PDF states how many rows it leaves out and where the whole is', async () => {
  const report = heavy();
  assert.ok(report.results.length > WORKING_REPORT_PDF_LIMITS.results, 'the fixture is larger than the limit');
  const { printable, omitted } = limitForPdf(report);
  assert.equal(printable.results.length, WORKING_REPORT_PDF_LIMITS.results);
  assert.equal(omitted.results.total, report.results.length);
  assert.equal(report.results.length, 600, 'the report itself keeps every row');
  for (const [name, max] of Object.entries(WORKING_REPORT_PDF_LIMITS)) assert.ok(printable[name].length <= max, name);
  for (const locale of ['en', 'pl', 'de']) {
    const loc = heavy({ locale });
    const lines = workingReportLines(limitForPdf(loc).printable, { omitted: limitForPdf(loc).omitted }).filter((l) => l.style === 'note').map((l) => l.text).join('\n');
    const left = loc.results.length - WORKING_REPORT_PDF_LIMITS.results;
    assert.ok(lines.includes(`${WORKING_REPORT_PDF_LIMITS.results}`) && lines.includes(`${loc.results.length}`) && lines.includes(String(left)), `${locale}: shown, total and left out are named`);
    assert.match(lines, /JSON/u);
    assert.match(lines, /CSV/u);
  }
  const text = pagesText((await renderWorkingReportPdfWithMeta(report)).pdf).join('\n').replace(/\s+/gu, ' ');
  assert.match(text, /rows are printed here;/u);
});

test('PDF: a report within the limits states nothing as left out (negative control)', () => {
  const small = fixture({ packagingCount: 3 });
  const { omitted } = limitForPdf(small);
  assert.deepEqual(omitted, {});
  assert.equal(workingReportLines(small).some((l) => /left out of this PDF/u.test(l.text)), false);
});

function loopGaps(work) {
  // The longest time between two ticks of a 10 ms timer while `work` runs: what the API would not answer for.
  let longest = 0; let last = performance.now();
  const timer = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 10);
  return work().then((value) => { clearInterval(timer); longest = Math.max(longest, performance.now() - last); return { value, longest }; }, (error) => { clearInterval(timer); throw error; });
}

test('PDF in a worker thread: the event loop keeps ticking while the PDF is drawn (the in-thread rendering of the same report is the control)', async () => {
  const report = heavy({ packagingCount: 400 });
  const inThread = await loopGaps(() => renderWorkingReportPdfWithMeta(report));
  const isolated = await loopGaps(() => renderWorkingReportPdfIsolated(report));
  assert.equal(isolated.value.pdf.subarray(0, 5).toString(), '%PDF-');
  // The two are compared with each other, not with a clock: a fast machine draws in less time and a busy one answers later.
  assert.ok(inThread.longest > 60, `the control must block the loop (it blocked ${Math.round(inThread.longest)} ms)`);
  assert.ok(isolated.longest < inThread.longest / 2, `the loop was blocked for ${Math.round(isolated.longest)} ms while the worker drew the PDF, ${Math.round(inThread.longest)} ms without it`);
  assert.deepEqual(isolated.value.pdf, inThread.value.pdf, 'the same bytes either way');
});

test('PDF in a worker thread: a time limit and a memory limit stop it with a named error', async () => {
  const report = heavy({ packagingCount: 400 });
  await assert.rejects(renderWorkingReportPdfIsolated(report, { timeoutMs: 20 }), (e) => e.code === 'WORKING_REPORT_TIMED_OUT' && e.status === 503);
  await assert.rejects(renderWorkingReportPdfIsolated(report, { maxOldGenerationSizeMb: 4 }), (e) => ['WORKING_REPORT_TOO_LARGE', 'WORKING_REPORT_RENDER_FAILED'].includes(e.code));
  assert.ok((await renderWorkingReportPdfIsolated(fixture({ packagingCount: 2 }))).pdf.length > 1000, 'control: within limits it renders');
});

// ---- R4-03: the report does not promise a freeze it has not checked ---------------------------------------------------------------------
test('a ready readiness check is worded as a check, not as a promise: the freeze also recomputes and can still be refused', () => {
  for (const [locale, word] of [['en', /recomputes/u], ['pl', /przelicza/u], ['de', /neu/u]]) {
    const report = buildWorkingReport({ ...JSON.parse('{}'), reportId: 'r', generatedAt: GENERATED_AT, generatorVersion: '1', locale, organization: {}, freeze: { code: null } });
    const text = workingReportLines(report).map((l) => l.text).join('\n');
    assert.match(text, word, locale);
    assert.doesNotMatch(text, /can be made|Można wykonać|kann erstellt werden/u, locale);
  }
});

// ---- R4b-02: only the rows that are drawn are copied into the thread -----------------------------------------------------------------------
test('the thread receives the lists already cut, and what was left out; the report itself keeps every row', async () => {
  const report = heavy({ packagingCount: 200 });
  const echoed = await renderWorkingReportPdfIsolated(report, { worker: new URL('./fixtures/echo-worker.mjs', import.meta.url) });
  const seen = JSON.parse(echoed.pdf.toString());
  assert.equal(report.results.length, 600);
  assert.equal(seen.sizes.results, WORKING_REPORT_PDF_LIMITS.results, 'not the 600 rows of the report');
  assert.equal(seen.omitted.results.total, 600);
  for (const [name, max] of Object.entries(WORKING_REPORT_PDF_LIMITS)) assert.ok(seen.sizes[name] <= max, name);
  // The PDF drawn from the cut lists is the PDF drawn from the whole report.
  const small = heavy({ packagingCount: 200 });
  assert.deepEqual((await renderWorkingReportPdfIsolated(small)).pdf, (await renderWorkingReportPdfWithMeta(small)).pdf);
});
