// What a hash held outside the archive ties, and what it does not. Every case here is an archive that is consistent in itself (the manifest was
// rewritten to match the change), so only the content rules and the anchors can catch it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildDossierArtifacts, renderDossierPdf2Isolated, snapshotSha256, verifyDossierArchive } from '../src/index.mjs';
import { manifestEntries, renderDossierPdf2 } from '../src/v2/build.mjs';
import { buildScope } from '../src/v2/scope.mjs';
import { fileOf, jsonOf, rewrite, setJson, sha256, snapshot2 } from './support/archive.mjs';

const codes = (result) => result.errors.map((error) => error.code);
const warned = (result) => result.warnings.map((warning) => warning.code);
const EVIDENCE = [{ name: 'dir/x y.txt', content: 'e' }];
const ANNEX = [{ name: 'annex/ACME-PKG-001/technical-documentation.json', content: '{}' }];
const built = await buildDossierArtifacts(snapshot2('en'), EVIDENCE, ANNEX);
const snapshotHash = snapshotSha256(snapshot2('en'));
const manifestHash = sha256(built.manifest);

// Rewrites an archive of schema 2 and makes the manifest agree with the result (sizes, hashes, snapshot hash, scope).
function reseal2(zip, change) {
  return rewrite(zip, (files) => {
    const result = change(files) ?? files;
    const dossier = jsonOf(result, 'dossier.json');
    const { disclaimer: _ignored, ...snapshot } = dossier;
    const manifest = jsonOf(result, 'checksum-manifest.json');
    manifest.files = manifestEntries(result.filter((file) => file.name !== 'checksum-manifest.json'));
    manifest.snapshotSha256 = snapshotSha256(snapshot);
    manifest.scope = buildScope(dossier);
    setJson(result, 'checksum-manifest.json', manifest);
    return result;
  });
}

test('anchors: no hash, the snapshot hash, the manifest hash give three different statuses, and a wrong hash is an error', async () => {
  const none = await verifyDossierArchive(built.zip);
  assert.equal(none.status, 'VALID_NOT_ANCHORED');
  assert.ok(warned(none).includes('NOT_ANCHORED') && warned(none).includes('ANNEX_NOT_BOUND'));
  const partly = await verifyDossierArchive(built.zip, { expectedSnapshotSha256: snapshotHash });
  assert.equal(partly.status, 'VALID_PARTLY_ANCHORED');
  assert.ok(warned(partly).includes('ANNEX_NOT_BOUND'), 'the annex is named as not confirmed');
  const full = await verifyDossierArchive(built.zip, { expectedSnapshotSha256: snapshotHash, expectedManifestSha256: manifestHash });
  assert.equal(full.status, 'VALID_ANCHORED');
  assert.deepEqual(full.warnings, []);
  const wrong = await verifyDossierArchive(built.zip, { expectedManifestSha256: '0'.repeat(64) });
  assert.deepEqual(codes(wrong), ['MANIFEST_HASH_MISMATCH']);
  assert.equal(wrong.status, 'INVALID');
});

test('S20-04: a substituted, a removed and an added evidence file are refused even with the matching snapshot hash', async () => {
  for (const [label, change] of [
    ['substituted', (files) => { fileOf(files, 'evidence/dir_x_y.txt').content = Buffer.from('other'); }],
    ['removed', (files) => files.filter((file) => file.name !== 'evidence/dir_x_y.txt')],
    ['added', (files) => [...files, { name: 'evidence/extra.txt', content: Buffer.from('extra') }]],
  ]) {
    const zip = reseal2(built.zip, change);
    const result = await verifyDossierArchive(zip, { expectedSnapshotSha256: snapshotHash });
    assert.equal(result.valid, false, label);
    assert.deepEqual(codes(result), ['EVIDENCE_MISMATCH'], label);
  }
});

test('S20-04: an annex file for a document the snapshot does not record, or for another packaging, is refused', async () => {
  for (const name of ['annex/ACME-PKG-001/declaration-of-conformity.json', 'annex/ACME-PKG-009/technical-documentation.json', 'annex/ACME-PKG-001/notes.json']) {
    const zip = reseal2(built.zip, (files) => [...files, { name, content: Buffer.from('{}') }]);
    assert.deepEqual(codes(await verifyDossierArchive(zip, { expectedSnapshotSha256: snapshotHash })), ['ANNEX_NOT_IN_SNAPSHOT'], name);
  }
});

test('S20-04: a replaced annex document is not tied by the snapshot hash and the result says so; the manifest hash catches it', async () => {
  const zip = reseal2(built.zip, (files) => { fileOf(files, 'annex/ACME-PKG-001/technical-documentation.json').content = Buffer.from('{"forged":true}'); });
  const partly = await verifyDossierArchive(zip, { expectedSnapshotSha256: snapshotHash });
  assert.equal(partly.valid, true);
  assert.equal(partly.status, 'VALID_PARTLY_ANCHORED');
  assert.ok(warned(partly).includes('ANNEX_NOT_BOUND'), 'not VALID without a warning');
  const anchored = await verifyDossierArchive(zip, { expectedSnapshotSha256: snapshotHash, expectedManifestSha256: manifestHash });
  assert.deepEqual(codes(anchored), ['MANIFEST_HASH_MISMATCH']);
});

test('S20-04: a changed disclaimer is refused, with the PDF redrawn to match', async () => {
  const forged = rewrite(built.zip, (files) => files);
  const zip = reseal2(forged, (files) => {
    const dossier = jsonOf(files, 'dossier.json');
    dossier.disclaimer = 'This is real data and a certified compliance declaration.';
    setJson(files, 'dossier.json', dossier);
    return files;
  });
  const result = await verifyDossierArchive(zip, { expectedSnapshotSha256: snapshotHash });
  assert.ok(codes(result).includes('DISCLAIMER_MISMATCH'));
  assert.equal(result.valid, false);
});

test('S20-04: a substituted PDF is an error when the snapshot hash is the only anchor, a warning when the manifest hash anchors the bytes', async () => {
  const other = await renderDossierPdf2({ ...built.dossier, organization: { ...built.dossier.organization, name: 'Somebody else' } });
  const zip = reseal2(built.zip, (files) => { fileOf(files, 'dossier.pdf').content = other; });
  const partly = await verifyDossierArchive(zip, { expectedSnapshotSha256: snapshotHash });
  assert.deepEqual(codes(partly), ['PDF_NOT_REPRODUCED']);
  assert.equal(partly.pdfReproducible, false);
  const unanchored = await verifyDossierArchive(zip);
  assert.equal(unanchored.valid, true);
  assert.ok(warned(unanchored).includes('PDF_NOT_REPRODUCED'));
  const resealedManifestHash = sha256(jsonOfManifest(zip));
  const anchored = await verifyDossierArchive(zip, { expectedSnapshotSha256: snapshotHash, expectedManifestSha256: resealedManifestHash });
  assert.equal(anchored.valid, true);
  assert.ok(warned(anchored).includes('PDF_NOT_REPRODUCED'));
});
function jsonOfManifest(zip) {
  let bytes;
  rewrite(zip, (files) => { bytes = fileOf(files, 'checksum-manifest.json').content; return files; });
  return bytes;
}

test('S20-04: a renderer that refuses leaves the PDF unconfirmed, named in the result, not silently passed', async () => {
  const refused = await verifyDossierArchive(built.zip, { renderPdf: async () => { throw Object.assign(new Error('x'), { code: 'DOSSIER_PDF_TIMED_OUT' }); } });
  assert.equal(refused.valid, true);
  assert.ok(warned(refused).includes('PDF_NOT_CONFIRMED'));
  assert.equal(refused.pdfReproducible, null);
  assert.ok(warned(await verifyDossierArchive(built.zip, { reproducePdf: false })).includes('PDF_NOT_CONFIRMED'));
});

// ---- schema 1, on the archives of 1.0.0, 1.3.0 and 1.4.0 ----
const pattern = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/dossier/patterns/${name}`, import.meta.url)));
const PATTERNS = ['acme-1.0.0-en.zip', 'acme-1.3.0-pl.zip', 'acme-1.4.0-de.zip'];
const flatName = (name) => name.replace(/[^a-zA-Z0-9._-]/gu, '_');

// Rewrites a schema 1 archive and makes its manifest agree: every listed file takes the size and hash of the entry of its (or its flattened) name.
function reseal1(zip, change) {
  return rewrite(zip, (files) => {
    const result = change(files) ?? files;
    const manifest = jsonOf(result, 'checksum-manifest.json');
    manifest.files = manifest.files.filter((listed) => result.some((file) => file.name === listed.name || file.name === flatName(listed.name)));
    for (const listed of manifest.files) {
      const entry = result.find((file) => file.name === listed.name) ?? result.find((file) => file.name === flatName(listed.name));
      listed.sha256 = sha256(entry.content);
      listed.sizeBytes = entry.content.length;
    }
    for (const file of result) if (file.name !== 'checksum-manifest.json' && !manifest.files.some((listed) => listed.name === file.name || flatName(listed.name) === file.name)) manifest.files.push({ name: file.name, sha256: sha256(file.content), sizeBytes: file.content.length });
    setJson(result, 'checksum-manifest.json', manifest);
    return result;
  });
}

for (const name of PATTERNS) {
  test(`${name}: still valid, now with its hash anchors; the snapshot hash alone leaves the annex unconfirmed`, async () => {
    const plain = await verifyDossierArchive(pattern(name));
    assert.equal(plain.valid, true, JSON.stringify(plain.errors));
    const partly = await verifyDossierArchive(pattern(name), { expectedSnapshotSha256: plain.snapshotSha256 });
    assert.equal(partly.status, 'VALID_PARTLY_ANCHORED');
    assert.equal(partly.pdfReproducible, true);
    assert.equal(warned(partly).includes('ANNEX_NOT_BOUND'), !name.includes('1.0.0'));
    let manifestBytes;
    rewrite(pattern(name), (files) => { manifestBytes = fileOf(files, 'checksum-manifest.json').content; return files; });
    const anchored = await verifyDossierArchive(pattern(name), { expectedSnapshotSha256: plain.snapshotSha256, expectedManifestSha256: sha256(manifestBytes) });
    assert.equal(anchored.status, 'VALID_ANCHORED');
    assert.ok(!warned(anchored).includes('ANNEX_NOT_BOUND'));
  });
  test(`${name}: a substituted evidence file, with the manifest rewritten and the right snapshot hash, is refused`, async () => {
    const hash = (await verifyDossierArchive(pattern(name))).snapshotSha256;
    const zip = reseal1(pattern(name), (files) => { const entry = files.find((file) => file.name.startsWith('evidence')); entry.content = Buffer.from('substituted\n'); });
    const result = await verifyDossierArchive(zip, { expectedSnapshotSha256: hash });
    assert.deepEqual(codes(result), ['EVIDENCE_MISMATCH']);
  });
  test(`${name}: a removed and an added evidence file are refused`, async () => {
    const removed = reseal1(pattern(name), (files) => files.filter((file) => !file.name.startsWith('evidence')));
    assert.deepEqual(codes(await verifyDossierArchive(removed)), ['EVIDENCE_MISMATCH']);
    const added = reseal1(pattern(name), (files) => [...files, { name: 'evidence/extra.txt', content: Buffer.from('extra') }]);
    assert.deepEqual(codes(await verifyDossierArchive(added)), ['EVIDENCE_MISMATCH']);
  });
  test(`${name}: a changed disclaimer and a substituted PDF are refused with the snapshot hash`, async () => {
    const hash = (await verifyDossierArchive(pattern(name))).snapshotSha256;
    const text = reseal1(pattern(name), (files) => { const dossier = jsonOf(files, 'dossier.json'); dossier.disclaimer = 'Certified.'; setJson(files, 'dossier.json', dossier); });
    assert.ok(codes(await verifyDossierArchive(text, { expectedSnapshotSha256: hash })).includes('DISCLAIMER_MISMATCH'));
    const pdf = reseal1(pattern(name), (files) => { fileOf(files, 'dossier.pdf').content = Buffer.from(fileOf(files, 'dossier.pdf').content.toString('latin1').replace('OpenPPWR', 'OpenXXWR'), 'latin1'); });
    assert.deepEqual(codes(await verifyDossierArchive(pdf, { expectedSnapshotSha256: hash })), ['PDF_NOT_REPRODUCED']);
    assert.equal((await verifyDossierArchive(pdf)).valid, true, 'without an anchor the difference is a warning');
  });
}

// ---- S20-12: limits ----
test('S20-12: a 200 kB organization name is refused by the builder and by the verifier, quickly, before any drawing', async () => {
  const long = 'N'.repeat(200_000);
  await assert.rejects(buildDossierArtifacts({ ...snapshot2('en'), organization: { ...snapshot2('en').organization, name: long } }, EVIDENCE, ANNEX), (error) => error.code === 'DOSSIER_SNAPSHOT_INVALID' && error.problems.some((problem) => problem.code === 'FIELD_TOO_LONG'));
  // An archive made outside the builder: consistent in every other way.
  const zip = reseal2(built.zip, (files) => { const dossier = jsonOf(files, 'dossier.json'); dossier.organization.name = long; setJson(files, 'dossier.json', dossier); return files; });
  const started = performance.now();
  const result = await verifyDossierArchive(zip);
  assert.ok(performance.now() - started < 5000, 'the verifier ends');
  assert.ok(codes(result).includes('FIELD_TOO_LONG') || codes(result).includes('DOSSIER_CONTENT'));
  assert.equal(result.valid, false);
  assert.equal(result.pdfReproducible, null, 'nothing was drawn');
});

test('S20-12: the same name in a dossier of schema 1 is not drawn by the verifier either', async () => {
  const long = 'N'.repeat(200_000);
  const zip = reseal1(pattern('acme-1.4.0-de.zip'), (files) => { const dossier = jsonOf(files, 'dossier.json'); dossier.organization = { ...dossier.organization, name: long }; setJson(files, 'dossier.json', dossier); });
  const started = performance.now();
  const result = await verifyDossierArchive(zip);
  assert.ok(performance.now() - started < 5000);
  assert.ok(warned(result).includes('PDF_NOT_CONFIRMED'));
});

test('S20-12: an entry name longer than the limit is refused by the reader of the archive', async () => {
  const zip = rewrite(built.zip, (files) => [...files, { name: `evidence/${'a'.repeat(2000)}`, content: Buffer.from('x') }]);
  const result = await verifyDossierArchive(zip);
  assert.deepEqual(codes(result), ['ZIP_NAME']);
});

test('S20-12: the drawing has a time limit and a memory limit and refuses with a code', async () => {
  await assert.rejects(renderDossierPdf2Isolated(built.dossier, { timeoutMs: 1 }), (error) => error.code === 'DOSSIER_PDF_TIMED_OUT' && error.status === 503);
  await assert.rejects(renderDossierPdf2Isolated(built.dossier, { maxCharacters: 10 }), (error) => error.code === 'DOSSIER_PDF_TOO_LARGE' && error.status === 413);
  const wide = { ...built.dossier, assessments: Array.from({ length: 300 * 128 }, (_, index) => ({ id: `A-${index}`, subject: { kind: 'packaging', packagingId: `PKG-${index % 300}` }, ruleId: `R-${index % 128}`, ruleVersion: '1.0.0', outcome: 'PASS', effect: 'binding' })) };
  await assert.rejects(renderDossierPdf2Isolated(wide, { maxOldGenerationSizeMb: 16 }), (error) => error.code === 'DOSSIER_PDF_TOO_LARGE' && error.status === 413);
});
