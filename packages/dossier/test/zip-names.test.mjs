// R2-05 and R2-11: every identifier an import accepts produces a dossier, and the names inside the ZIP are the names in the
// checksum manifest. Run with: node --test packages/dossier/test/zip-names.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { annexPathSegment, buildDossierArtifacts, createChecksumManifest } from '../src/index.mjs';

// The names of the entries of a ZIP, read from its central directory.
function zipNames(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  const names = [];
  for (let index = 0; index < count; index += 1) {
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    names.push(zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

const snapshot = { id: 's1', schemaVersion: '1.0.0', locale: 'en', frozenAt: '2026-01-01T00:00:00.000Z', generatedAt: '2026-01-01T00:00:00.000Z', packaging: [], assessments: [], gaps: [], evidence: [], organization: { name: 'Fictional' } };

test('R2-11: the names in the ZIP are the names in the manifest, folders included', async () => {
  const built = await buildDossierArtifacts(snapshot, [{ name: 'e1-declaration.pdf', content: 'e' }], [{ name: 'annex/PKG-1/technical-documentation.json', content: '{}' }]);
  const inZip = zipNames(built.zip).sort();
  const inManifest = [...JSON.parse(built.manifest).files.map((file) => file.name), 'checksum-manifest.json'].sort();
  assert.deepEqual(inZip, inManifest);
  assert.ok(inZip.includes('annex/PKG-1/technical-documentation.json') && inZip.includes('evidence/e1-declaration.pdf'));
});

test('R2-05: an identifier outside the safe set, or longer than 128 characters, still produces a dossier, without collisions', async () => {
  const ids = ['PKG 1/2', 'Ä-ß/ü', 'a'.repeat(200), 'a'.repeat(201), 'PKG-1', 'PKG_1', '../../etc', '', ' ', 'h-' + 'a'.repeat(40), 'x'.repeat(128), 'y'.repeat(129)];
  const segments = ids.map((id) => annexPathSegment(id));
  assert.equal(new Set(segments).size, ids.length, 'one segment per identifier');
  for (const segment of segments) assert.match(segment, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u, segment);
  assert.equal(annexPathSegment('PKG-1'), 'PKG-1', 'a safe identifier keeps its name: dossiers made before this change still verify');
  assert.equal(annexPathSegment('PKG-1'), annexPathSegment('PKG-1'), 'deterministic');
  const annex = segments.map((segment) => ({ name: `annex/${segment}/technical-documentation.json`, content: '{}' }));
  const built = await buildDossierArtifacts(snapshot, [], annex);
  assert.equal(zipNames(built.zip).length, annex.length + 3, 'dossier.json, dossier.pdf, annex files, manifest');
  assert.deepEqual(zipNames(built.zip).sort(), [...built.files.map((file) => file.name), 'checksum-manifest.json'].sort());
});

test('R2-05: an evidence file name with characters outside the safe set is made safe before it is listed, so the manifest matches the ZIP', async () => {
  const built = await buildDossierArtifacts(snapshot, [{ name: 'e1-Zertifikat für Käse (1).pdf', content: 'e' }], []);
  const name = built.files.find((file) => file.name.startsWith('evidence/')).name;
  assert.match(name, /^evidence\/[A-Za-z0-9._-]+$/u);
  assert.ok(zipNames(built.zip).includes(name));
  assert.equal(createChecksumManifest(built.files).files.length, built.files.length);
});
