// The renderer of schema 1 is frozen: for the same snapshot it produces the same bytes as the code of the releases
// that wrote the dossiers in the field. The golden archives in test/fixtures/dossier were produced by the code before
// the renderer was moved into src/v1; they hold the JSON, the PDF, the evidence, an annex file and the manifest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildDossierArtifacts } from '../src/v1/index.mjs';
import { buildDossierArtifacts as buildFromEntry } from '../src/index.mjs';

const fixture = (path) => readFileSync(fileURLToPath(new URL(`./fixtures/dossier/${path}`, import.meta.url)));
const evidenceFiles = [{ name: 'acme-declaration.txt', content: Buffer.from('ACME fictional declaration text\n') }];
const annexFiles = [{ name: 'annex/ACME-PKG-001/technical-documentation.json', content: Buffer.from('{"fictional":true,"packagingId":"ACME-PKG-001"}\n') }];

for (const locale of ['en', 'pl', 'de']) {
  test(`frozen schema 1 renderer: the ${locale.toUpperCase()} archive is byte for byte the golden one`, async () => {
    const snapshot = JSON.parse(fixture(`frozen-v1/frozen-v1-${locale}.snapshot.json`).toString('utf8'));
    const built = await buildDossierArtifacts(snapshot, evidenceFiles, annexFiles);
    assert.ok(built.zip.equals(fixture(`frozen-v1/frozen-v1-${locale}.zip`)), 'the whole archive');
    const viaEntry = await buildFromEntry(snapshot, evidenceFiles, annexFiles);
    assert.ok(viaEntry.zip.equals(built.zip), 'the package entry gives the same bytes for a schema 1 snapshot');
  });
}

test('frozen schema 1 renderer: control, one changed field changes the archive', async () => {
  const snapshot = JSON.parse(fixture('frozen-v1/frozen-v1-en.snapshot.json').toString('utf8'));
  snapshot.assessments[0].outcome = 'FAIL';
  const built = await buildDossierArtifacts(snapshot, evidenceFiles, annexFiles);
  assert.ok(!built.zip.equals(fixture('frozen-v1/frozen-v1-en.zip')));
});
