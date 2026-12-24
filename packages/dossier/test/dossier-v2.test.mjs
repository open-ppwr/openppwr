// Schema 2.0.0: builder, scope, German marker, and the verifier with its negative controls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDossierArtifacts, buildScope, dossierPdfLines, GERMAN_REVIEW_MARKER, pdfCarriesMarker, snapshotSha256, validateDossier2, verifyDossierArchive } from '../src/index.mjs';
import { SUBJECT_KIND_FIELDS as ASSESSMENT_KINDS, PACKAGING_SUBJECT_KINDS as ASSESSMENT_PACKAGING_KINDS } from '../../assessment/src/subjects.mjs';
import { SUBJECT_KIND_FIELDS, PACKAGING_SUBJECT_KINDS } from '../src/v2/subjects.mjs';
import { fileOf, jsonOf, rewrite, setJson, snapshot2 } from './support/archive.mjs';

const EVIDENCE = [{ name: 'dir/x y.txt', content: 'e' }];
const ANNEX = [{ name: 'annex/ACME-PKG-001/technical-documentation.json', content: '{}' }];
const build2 = (snapshot) => buildDossierArtifacts(snapshot, EVIDENCE, ANNEX);
const codes = (result) => result.errors.map((error) => error.code);
const built = {};
for (const locale of ['en', 'pl', 'de']) built[locale] = await build2(snapshot2(locale));

test('the table of subject kinds equals the one of the assessment package', () => {
  assert.deepEqual(SUBJECT_KIND_FIELDS, ASSESSMENT_KINDS);
  assert.deepEqual(PACKAGING_SUBJECT_KINDS, ASSESSMENT_PACKAGING_KINDS);
});

test('the same snapshot gives the same bytes, and the archive carries the schema, locale, snapshot hash and scope', async () => {
  const again = await build2(snapshot2('en'));
  assert.ok(again.zip.equals(built.en.zip));
  const manifest = JSON.parse(built.en.manifest);
  assert.equal(manifest.schemaVersion, '2.0.0');
  assert.equal(manifest.manifestVersion, 2);
  assert.equal(manifest.snapshotSha256, snapshotSha256(snapshot2('en')));
  assert.deepEqual(manifest.scope.subjectKinds, ['operator_market_year', 'packaging', 'packaging_market', 'plant_year']);
  assert.deepEqual(manifest.scope.countries, ['DE', 'FR', 'PL']);
  assert.deepEqual(manifest.scope.years, [2025, 2026]);
  assert.deepEqual(manifest.scope.effects, { binding: 4, informational: 1, unspecified: 0 });
  assert.equal(manifest.scope.assessmentCount, 6);
  assert.equal(manifest.scope.historicalAssessmentCount, 1);
  assert.deepEqual(manifest.scope.gapIds, ['G-01', 'G-02']);
  assert.ok(manifest.files.some((file) => file.name === 'evidence/dir_x_y.txt'));
});

for (const locale of ['en', 'pl', 'de']) {
  test(`${locale}: the archive verifies, the PDF reproduces, the manifest is in the language of the dossier`, async () => {
    const result = await verifyDossierArchive(built[locale].zip, { expectedSnapshotSha256: snapshotSha256(snapshot2(locale)), expectedSchemaVersion: '2.0.0' });
    assert.deepEqual(result.errors, []);
    assert.equal(result.valid, true);
    assert.equal(result.pdfReproducible, true);
    assert.equal(result.locale, locale);
  });
}

test('the lines of the PDF name the subject, the country, the year and the effect of each result, and list the scope', () => {
  const lines = dossierPdfLines(built.pl.dossier);
  assert.ok(lines.includes('Zakres tego dossier'));
  assert.ok(lines.some((line) => line.includes('packaging_market packagingId=ACME-PKG-001 country=DE') && line.includes('FAIL') && line.includes('binding')));
  assert.ok(lines.some((line) => line.includes('operator_market_year') && line.includes('year=2026') && line.includes('informational')));
  assert.ok(lines.some((line) => line.startsWith('Państwa: DE, FR, PL')));
  assert.ok(lines.some((line) => line.startsWith('Lata: 2025, 2026')));
  assert.ok(lines.some((line) => line.includes('[historyczna]')));
  assert.ok(dossierPdfLines(built.de.dossier).some((line) => line.startsWith('Länder: DE, FR, PL')));
});

test('the German marker is in every German dossier (PDF text lines, PDF information, manifest) and in no other', () => {
  assert.equal(GERMAN_REVIEW_MARKER, 'REQUIRES HUMAN DE REGULATORY REVIEW');
  assert.ok(dossierPdfLines(built.de.dossier).includes(GERMAN_REVIEW_MARKER));
  assert.equal(pdfCarriesMarker(built.de.pdf), true);
  assert.equal(JSON.parse(built.de.manifest).reviewNotice, GERMAN_REVIEW_MARKER);
  for (const locale of ['en', 'pl']) {
    assert.equal(pdfCarriesMarker(built[locale].pdf), false);
    assert.ok(!('reviewNotice' in JSON.parse(built[locale].manifest)));
    assert.ok(!dossierPdfLines(built[locale].dossier).includes(GERMAN_REVIEW_MARKER));
  }
});

test('the three languages differ in the PDF and in the manifest description', () => {
  const descriptions = new Set(['en', 'pl', 'de'].map((locale) => JSON.stringify(JSON.parse(built[locale].manifest).description)));
  assert.equal(descriptions.size, 3);
  assert.equal(new Set(['en', 'pl', 'de'].map((locale) => dossierPdfLines(built[locale].dossier)[0])).size, 3);
});

test('a German dossier without the marker is refused: removed from the manifest, removed from the PDF', async () => {
  const noManifestNotice = rewrite(built.de.zip, (files) => {
    const manifest = jsonOf(files, 'checksum-manifest.json');
    manifest.reviewNotice = 'REVIEWED';
    setJson(files, 'checksum-manifest.json', manifest);
    return files;
  });
  assert.ok(codes(await verifyDossierArchive(noManifestNotice)).includes('GERMAN_MARKER_MISSING'));
  // The PDF of the English dossier under the German manifest: consistent hashes, no marker in the PDF.
  const swapped = rewrite(built.de.zip, (files) => {
    fileOf(files, 'dossier.pdf').content = Buffer.from(built.en.pdf);
    const manifest = jsonOf(files, 'checksum-manifest.json');
    manifest.files.find((file) => file.name === 'dossier.pdf').sha256 = JSON.parse(built.en.manifest).files.find((file) => file.name === 'dossier.pdf').sha256;
    manifest.files.find((file) => file.name === 'dossier.pdf').sizeBytes = built.en.pdf.length;
    setJson(files, 'checksum-manifest.json', manifest);
    return files;
  });
  assert.ok(codes(await verifyDossierArchive(swapped)).includes('GERMAN_MARKER_MISSING'));
});

// The negative controls of the task: each tampering below must make a valid dossier invalid, without the help of the
// hash held outside (the archive's own consistency catches them); and the rewrite that is consistent again is caught by the hash held outside.
const tampers = {
  'a replaced result': (dossier) => { dossier.assessments[1].outcome = 'PASS'; },
  'a removed gap': (dossier) => { dossier.gaps.pop(); },
  'a changed country': (dossier) => { dossier.assessments[1].subject.country = 'FR'; },
  'a changed year': (dossier) => { dossier.assessments[3].subject.year = 2027; },
  'a changed effect': (dossier) => { dossier.assessments[1].effect = 'informational'; },
  'a changed order of the results': (dossier) => { dossier.assessments.reverse(); },
  'a changed order of the gaps': (dossier) => { dossier.gaps.reverse(); },
  'a removed result': (dossier) => { dossier.assessments.pop(); },
};
for (const [label, mutate] of Object.entries(tampers)) {
  test(`${label}: the dossier no longer verifies`, async () => {
    const zip = rewrite(built.en.zip, (files) => {
      const dossier = jsonOf(files, 'dossier.json');
      mutate(dossier);
      setJson(files, 'dossier.json', dossier);
      return files;
    });
    const result = await verifyDossierArchive(zip);
    assert.equal(result.valid, false, label);
    assert.ok(codes(result).includes('MANIFEST_FILES_MISMATCH'), `${label}: the file hash`);
    assert.ok(codes(result).includes('SNAPSHOT_HASH_MISMATCH'), `${label}: the snapshot hash`);
  });
  test(`${label}: rewritten consistently (JSON, manifest, scope, hash), only the hash held outside catches it`, async () => {
    const expected = snapshotSha256(snapshot2('en'));
    const forged = snapshot2('en');
    mutate(forged);
    const zip = (await build2(forged)).zip;
    assert.equal((await verifyDossierArchive(zip)).valid, true, 'consistent in itself');
    const result = await verifyDossierArchive(zip, { expectedSnapshotSha256: expected });
    assert.equal(result.valid, false);
    assert.deepEqual(codes(result), ['SNAPSHOT_HASH_MISMATCH']);
  });
}

test('the scope in the manifest is recomputed: a manifest whose scope was edited, with a matching file hash, is refused', async () => {
  for (const edit of [(scope) => { scope.countries = ['DE']; }, (scope) => { scope.assessmentCount += 1; }, (scope) => { scope.gapIds.reverse(); }, (scope) => { scope.years = [2026]; }]) {
    const zip = rewrite(built.en.zip, (files) => { const manifest = jsonOf(files, 'checksum-manifest.json'); edit(manifest.scope); setJson(files, 'checksum-manifest.json', manifest); return files; });
    assert.deepEqual(codes(await verifyDossierArchive(zip)), ['SCOPE_MISMATCH']);
  }
});

test('a dossier of schema 1 passed as schema 2 does not pass', async () => {
  const snapshot1 = { schemaVersion: '1.0.0', locale: 'en', generatedAt: '2026-07-28T12:00:00.000Z', organization: 'ACME', assessment: { id: 'A-1', outcome: 'PASS', ruleId: 'R', ruleVersion: '1.0.0' }, evidence: [], gaps: [], auditVerification: { valid: true } };
  const one = await buildDossierArtifacts(snapshot1);
  assert.deepEqual(codes(await verifyDossierArchive(one.zip, { expectedSchemaVersion: '2.0.0' })), ['SCHEMA_VERSION_MISMATCH']);
  assert.equal((await verifyDossierArchive(one.zip)).valid, true);
  // The same snapshot declared as schema 2 is refused by the builder, and the archive of schema 1 relabelled is refused by the verifier.
  await assert.rejects(buildDossierArtifacts({ ...snapshot1, schemaVersion: '2.0.0' }), (error) => error.code === 'DOSSIER_SNAPSHOT_INVALID');
  const relabelled = rewrite(one.zip, (files) => { const dossier = jsonOf(files, 'dossier.json'); dossier.schemaVersion = '2.0.0'; setJson(files, 'dossier.json', dossier); return files; });
  assert.equal((await verifyDossierArchive(relabelled)).valid, false);
});

test('a dossier of schema 2 passed as schema 1 does not pass', async () => {
  const relabelled = rewrite(built.en.zip, (files) => { const dossier = jsonOf(files, 'dossier.json'); dossier.schemaVersion = '1.0.0'; setJson(files, 'dossier.json', dossier); return files; });
  const result = await verifyDossierArchive(relabelled);
  assert.equal(result.valid, false);
  assert.equal((await verifyDossierArchive(built.en.zip, { expectedSchemaVersion: '1.0.0' })).valid, false);
});

test('a snapshot of an unknown schema version is refused by the builder, with a code', async () => {
  for (const schemaVersion of ['3.0.0', '1.1.0', undefined]) {
    await assert.rejects(buildDossierArtifacts({ ...snapshot2('en'), schemaVersion }), (error) => error.code === 'DOSSIER_SCHEMA_UNSUPPORTED');
  }
});

test('the content rules: a result without a subject, a bad country, a wrong packaging, an unlisted kind, a double id', () => {
  const problemsOf = (change) => { const snapshot = snapshot2('en'); change(snapshot); return validateDossier2(snapshot).problems.map((problem) => problem.code); };
  assert.deepEqual(problemsOf(() => {}), []);
  assert.ok(problemsOf((s) => { delete s.assessments[0].subject; }).includes('SUBJECT_MISSING'));
  assert.ok(problemsOf((s) => { s.assessments[1].subject.country = 'de'; }).includes('SUBJECT_INVALID'));
  assert.ok(problemsOf((s) => { s.assessments[1].subject.year = 2026; }).includes('SUBJECT_INVALID'));
  assert.ok(problemsOf((s) => { s.assessments[1].packagingId = 'OTHER'; }).includes('SUBJECT_PACKAGING_MISMATCH'));
  assert.ok(problemsOf((s) => { s.assessments[3].packagingId = 'ACME-PKG-001'; }).includes('SUBJECT_PACKAGING_MISMATCH'));
  assert.ok(problemsOf((s) => { s.subjectKinds = ['packaging']; }).includes('SUBJECT_KINDS'));
  assert.ok(problemsOf((s) => { s.assessments[1].id = 'A-01'; }).includes('RESULT_ID_DUPLICATE'));
  assert.ok(problemsOf((s) => { s.assessments[0].effect = 'maybe'; }).includes('RESULT_EFFECT'));
  assert.ok(problemsOf((s) => { s.auditVerification = { valid: false }; }).includes('DOSSIER_AUDIT'));
  assert.ok(problemsOf((s) => { s.rules[0].packageFormat = 'rule-package-9'; }).includes('RULE_PACKAGE_FORMAT'));
  assert.ok(problemsOf((s) => { s.packaging[0].legacy = { secret: 1 }; }).includes('PACKAGING_LEGACY'));
});

test('a subject kind added in a later release is a warning, not a refusal', async () => {
  const snapshot = snapshot2('en');
  snapshot.assessments[0].subject = { kind: 'site_year', siteId: 'S-1' };
  snapshot.assessments[0].packagingId = null;
  snapshot.subjectKinds = ['operator_market_year', 'packaging', 'packaging_market', 'plant_year', 'site_year'];
  snapshot.gaps = snapshot.gaps.filter((gap) => gap.subject.kind !== 'packaging');
  const archive = await build2(snapshot);
  const result = await verifyDossierArchive(archive.zip);
  assert.equal(result.valid, true);
  assert.ok(result.warnings.some((warning) => warning.code === 'SUBJECT_KIND_UNKNOWN'));
  assert.equal(result.warnings.filter((warning) => warning.code === 'SUBJECT_KIND_UNKNOWN').length, 1);
});

test('the scope counts each subject once, whatever the number of results and gaps about it', () => {
  const scope = buildScope(snapshot2('en'));
  assert.equal(scope.subjects.length, 6);
  assert.deepEqual(scope.subjectCounts, { operator_market_year: 1, packaging: 2, packaging_market: 2, plant_year: 1 });
  assert.deepEqual(scope.gapStatuses, { in_remediation: 1, open: 1 });
});

test('a dossier whose audit chain is not valid, and a snapshot with a top-level disclaimer, are refused by the builder', async () => {
  await assert.rejects(buildDossierArtifacts({ ...snapshot2('en'), auditVerification: { valid: false } }), (error) => error.code === 'DOSSIER_SNAPSHOT_INVALID');
  await assert.rejects(buildDossierArtifacts({ ...snapshot2('en'), disclaimer: 'x' }), (error) => error.code === 'DOSSIER_SNAPSHOT_INVALID');
});
