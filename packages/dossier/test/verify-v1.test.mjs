// The verifier of schema 1.0.0 works without a server on the archives that releases 1.0.0, 1.3.0 and 1.4.0 wrote, and refuses
// every change to them. The archives are in test/fixtures/dossier/patterns (the fictional ACME set).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyDossierArchive } from '../src/index.mjs';
import { fileOf, rewrite, setJson, jsonOf } from './support/archive.mjs';

const dir = (path) => fileURLToPath(new URL(`./fixtures/dossier/${path}`, import.meta.url));
const patterns = readdirSync(dir('patterns')).filter((name) => name.endsWith('.zip')).sort();
const golden = readdirSync(dir('frozen-v1')).filter((name) => name.endsWith('.zip')).sort();
const load = (path) => readFileSync(dir(path));
const codes = (result) => result.errors.map((error) => error.code);

test('the pattern set holds the archives of 1.0.0, 1.3.0 and 1.4.0', () => {
  assert.deepEqual(patterns, ['acme-1.0.0-en.zip', 'acme-1.3.0-pl.zip', 'acme-1.4.0-de.zip']);
});

for (const name of patterns) {
  test(`${name}: valid as schema 1.0.0`, async () => {
    const result = await verifyDossierArchive(load(`patterns/${name}`));
    assert.deepEqual(result.errors, []);
    assert.equal(result.valid, true);
    assert.equal(result.schemaVersion, '1.0.0');
    assert.match(result.snapshotSha256, /^[0-9a-f]{64}$/u);
  });
}

test('the archive of 1.0.0 (names with underscore instead of a slash) verifies with a warning, the later ones without', async () => {
  const old = await verifyDossierArchive(load('patterns/acme-1.0.0-en.zip'));
  assert.deepEqual(old.warnings.map((warning) => warning.code).sort(), ['NOT_ANCHORED', 'ZIP_NAMES_FLATTENED']);
  assert.ok(readdirSync(dir('patterns')).length === 3);
  for (const name of ['acme-1.3.0-pl.zip', 'acme-1.4.0-de.zip']) assert.deepEqual((await verifyDossierArchive(load(`patterns/${name}`))).warnings.map((warning) => warning.code).sort(), ['ANNEX_NOT_BOUND', 'NOT_ANCHORED']);
});

// The golden archives pin the renderer; their snapshot holds placeholder evidence hashes, which is exactly what the verifier must report.
for (const name of golden) {
  test(`${name}: the golden archive is consistent in itself, and the placeholder evidence hash is reported`, async () => {
    const result = await verifyDossierArchive(load(`frozen-v1/${name}`));
    assert.deepEqual(codes(result), ['EVIDENCE_MISMATCH']);
  });
}

// Negative controls: every one of these must make a valid archive invalid.
for (const name of patterns) {
  const bytes = () => load(`patterns/${name}`);
  test(`${name}: a changed byte in the zip is refused`, async () => {
    const copy = Buffer.from(bytes());
    copy[40] ^= 0x01;
    assert.equal((await verifyDossierArchive(copy)).valid, false);
  });
  test(`${name}: a replaced result (same manifest) is refused`, async () => {
    const zip = rewrite(bytes(), (files) => {
      const dossier = jsonOf(files, 'dossier.json');
      const target = dossier.assessments?.[0] ?? dossier.assessment;
      target.outcome = target.outcome === 'PASS' ? 'FAIL' : 'PASS';
      setJson(files, 'dossier.json', dossier);
      return files;
    });
    const result = await verifyDossierArchive(zip);
    assert.equal(result.valid, false);
    assert.ok(codes(result).includes('MANIFEST_FILES_MISMATCH'));
  });
  test(`${name}: a removed file, an extra file and a changed PDF are refused`, async () => {
    let dropped = null;
    const removed = rewrite(bytes(), (files) => { dropped = files.find((file) => !['dossier.json', 'dossier.pdf', 'checksum-manifest.json'].includes(file.name)); return files.filter((file) => file !== dropped); });
    assert.ok(dropped, 'the pattern holds an evidence or annex file to remove');
    assert.equal((await verifyDossierArchive(removed)).valid, false);
    const extra = rewrite(bytes(), (files) => [...files, { name: 'extra.txt', content: Buffer.from('x') }]);
    assert.equal((await verifyDossierArchive(extra)).valid, false);
    const pdf = rewrite(bytes(), (files) => { fileOf(files, 'dossier.pdf').content = Buffer.concat([fileOf(files, 'dossier.pdf').content, Buffer.from('\n')]); return files; });
    assert.equal((await verifyDossierArchive(pdf)).valid, false);
  });
  test(`${name}: a manifest that lists a file twice or lies about a size is refused`, async () => {
    const twice = rewrite(bytes(), (files) => { const manifest = jsonOf(files, 'checksum-manifest.json'); manifest.files.push(manifest.files[0]); setJson(files, 'checksum-manifest.json', manifest); return files; });
    assert.equal((await verifyDossierArchive(twice)).valid, false);
    const size = rewrite(bytes(), (files) => { const manifest = jsonOf(files, 'checksum-manifest.json'); manifest.files[0].sizeBytes += 1; setJson(files, 'checksum-manifest.json', manifest); return files; });
    assert.equal((await verifyDossierArchive(size)).valid, false);
  });
  test(`${name}: schema 1 given as schema 2 is refused (expected version, and a relabelled dossier.json)`, async () => {
    const asked = await verifyDossierArchive(bytes(), { expectedSchemaVersion: '2.0.0' });
    assert.equal(asked.valid, false);
    assert.deepEqual(codes(asked), ['SCHEMA_VERSION_MISMATCH']);
    const relabelled = rewrite(bytes(), (files) => { const dossier = jsonOf(files, 'dossier.json'); dossier.schemaVersion = '2.0.0'; setJson(files, 'dossier.json', dossier); return files; });
    assert.equal((await verifyDossierArchive(relabelled)).valid, false);
  });
  test(`${name}: the hash held outside the archive decides`, async () => {
    const own = (await verifyDossierArchive(bytes())).snapshotSha256;
    assert.equal((await verifyDossierArchive(bytes(), { expectedSnapshotSha256: own })).valid, true);
    assert.equal((await verifyDossierArchive(bytes(), { expectedSnapshotSha256: '0'.repeat(64) })).valid, false);
  });
}

test('an unknown schema version is refused with a code, not tried', async () => {
  const zip = rewrite(load('patterns/acme-1.4.0-de.zip'), (files) => { const dossier = jsonOf(files, 'dossier.json'); dossier.schemaVersion = '3.0.0'; setJson(files, 'dossier.json', dossier); return files; });
  const result = await verifyDossierArchive(zip);
  assert.equal(result.valid, false);
  assert.deepEqual(codes(result), ['DOSSIER_SCHEMA_UNSUPPORTED']);
});

test('a working report and a file that is not an archive are refused', async () => {
  assert.equal((await verifyDossierArchive(Buffer.from('not a zip at all, but long enough to pass the length test'))).valid, false);
  const zip = rewrite(load('patterns/acme-1.4.0-de.zip'), (files) => { const dossier = jsonOf(files, 'dossier.json'); dossier.documentKind = 'working_report'; setJson(files, 'dossier.json', dossier); return files; });
  assert.deepEqual(codes(await verifyDossierArchive(zip)), ['WORKING_REPORT_NOT_A_DOSSIER']);
});

test('the command line verifies without a server: exit 0 for a valid archive, 1 for a changed one, 2 for wrong use', () => {
  const cli = fileURLToPath(new URL('../src/verify-cli.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 60000 });
  const ok = run(dir('patterns/acme-1.3.0-pl.zip'));
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /^VALID_NOT_ANCHORED: schema 1\.0\.0/u);
  assert.equal(run(dir('patterns/acme-1.3.0-pl.zip'), '--schema', '2.0.0').status, 1);
  assert.equal(run().status, 2);
  assert.equal(run(dir('patterns/does-not-exist.zip')).status, 2);
});
