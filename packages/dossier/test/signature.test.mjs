// Tests for the optional dossier artifact signature.
//
// No key material is stored in this repository. Every key below is generated in memory by the test that
// uses it; the one test that needs a key file writes a freshly generated key to a temporary directory it
// creates and removes itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DOSSIER_SIGNING_KEY_ENV, SIGNATURE_STATES, buildSignatureManifest, canonicalSignatureManifest, computeSigningKeyId,
  loadSigningKeyConfig, signArtifactManifest, verifyArtifactSignature,
} from '../src/signature.mjs';
import { buildDossierArtifacts } from '../src/index.mjs';

function newKeyPair() {
  return generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

const artifactContents = {
  json: Buffer.from('{"dossier":true}'),
  pdf: Buffer.from('%PDF-1.4 fake'),
  manifest: Buffer.from('{"algorithm":"SHA-256"}'),
  zip: Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
};
const artifacts = Object.entries(artifactContents).map(([type, content]) => ({ type, content }));
const signedAt = '2026-12-21T10:00:00.000Z';

function signFixture(privateKey) {
  return signArtifactManifest({ snapshotId: 'snap-2026-0001', artifacts, privateKey, signedAt });
}

function flipLastHexCharacter(hex) {
  const last = hex[hex.length - 1];
  return `${hex.slice(0, -1)}${last === '0' ? '1' : '0'}`;
}

test('a correct manifest signs and verifies, and binds snapshot, artifacts, time and key id', () => {
  const { privateKey, publicKey } = newKeyPair();
  const envelope = signFixture(privateKey);

  assert.deepEqual(Object.keys(envelope).sort(), ['manifest', 'signature']);
  assert.deepEqual(Object.keys(envelope.manifest).sort(), ['artifacts', 'keyId', 'schemaVersion', 'signedAt', 'snapshotId']);
  assert.deepEqual(envelope.manifest.artifacts.map((item) => Object.keys(item).sort()), Array(4).fill(['sha256', 'sizeBytes', 'type']));
  assert.equal(envelope.manifest.signedAt, signedAt);
  assert.equal(envelope.manifest.keyId, computeSigningKeyId(publicKey));
  assert.equal(envelope.signature.keyId, envelope.manifest.keyId);
  assert.equal(envelope.signature.algorithm, 'ecdsa-p384');
  const json = envelope.manifest.artifacts.find((item) => item.type === 'json');
  assert.equal(json.sha256, sha256(artifactContents.json));
  assert.equal(json.sizeBytes, artifactContents.json.length);

  const result = verifyArtifactSignature(envelope, { publicKey });
  assert.equal(result.state, SIGNATURE_STATES.VALID);
  assert.equal(result.ok, true);
  assert.equal(result.reason, null);
  assert.equal(result.keyId, envelope.manifest.keyId);

  // Also valid against the real artifact bytes and the expected snapshot, and after a JSON round trip.
  const roundTripped = JSON.parse(JSON.stringify(envelope));
  const strict = verifyArtifactSignature(roundTripped, { publicKey, artifacts, snapshotId: 'snap-2026-0001' });
  assert.equal(strict.state, SIGNATURE_STATES.VALID);
});

test('the signed manifest is reproducible and each of two signatures over it verifies', () => {
  const { privateKey } = newKeyPair();
  const first = signFixture(privateKey), second = signFixture(privateKey);
  assert.deepEqual(first.manifest, second.manifest);
  for (const envelope of [first, second]) assert.equal(verifyArtifactSignature(envelope, { publicKey: createPublicKey(privateKey) }).state, 'VALID');
});

test('NEGATIVE: changing one character of an artifact SHA-256 in the manifest invalidates the signature', () => {
  const { privateKey, publicKey } = newKeyPair();
  const envelope = signFixture(privateKey);
  const tampered = structuredClone(envelope);
  tampered.manifest.artifacts[0].sha256 = flipLastHexCharacter(tampered.manifest.artifacts[0].sha256);
  assert.notEqual(tampered.manifest.artifacts[0].sha256, envelope.manifest.artifacts[0].sha256);

  const result = verifyArtifactSignature(tampered, { publicKey });
  assert.equal(result.state, SIGNATURE_STATES.INVALID);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'SIGNATURE_MISMATCH');

  // Control: the untouched envelope still verifies, so the failure above is caused by the change alone.
  assert.equal(verifyArtifactSignature(envelope, { publicKey }).state, SIGNATURE_STATES.VALID);
});

test('NEGATIVE: tampering with size, snapshot id, signing time or an artifact type is detected', () => {
  const { privateKey, publicKey } = newKeyPair();
  const envelope = signFixture(privateKey);
  const mutations = [
    (copy) => { copy.manifest.artifacts[1].sizeBytes += 1; },
    (copy) => { copy.manifest.snapshotId = 'snap-2026-0002'; },
    (copy) => { copy.manifest.signedAt = '2026-12-21T10:00:00.001Z'; },
    (copy) => { copy.manifest.artifacts[2].type = 'other'; },
  ];
  for (const mutate of mutations) {
    const copy = structuredClone(envelope);
    mutate(copy);
    const result = verifyArtifactSignature(copy, { publicKey });
    assert.equal(result.state, SIGNATURE_STATES.INVALID, JSON.stringify(result));
  }
});

test('NEGATIVE: a signature made with a different key is detected, including a forged key id', () => {
  const genuine = newKeyPair();
  const attacker = newKeyPair();

  // 1. Honest signature by another key, checked against the key the verifier trusts.
  const foreign = signFixture(attacker.privateKey);
  const wrongKey = verifyArtifactSignature(foreign, { publicKey: genuine.publicKey });
  assert.equal(wrongKey.state, SIGNATURE_STATES.INVALID);
  assert.equal(wrongKey.reason, 'SIGNATURE_KEY_ID_MISMATCH');
  assert.notEqual(foreign.manifest.keyId, computeSigningKeyId(genuine.publicKey));

  // 2. The attacker writes the genuine key id into the manifest but can only sign with their own key.
  const forged = signArtifactManifest({
    snapshotId: 'snap-2026-0001', artifacts, privateKey: attacker.privateKey, signedAt,
  });
  forged.manifest.keyId = computeSigningKeyId(genuine.publicKey);
  forged.signature.keyId = forged.manifest.keyId;
  const forgedResult = verifyArtifactSignature(forged, { publicKey: genuine.publicKey });
  assert.equal(forgedResult.state, SIGNATURE_STATES.INVALID);
  assert.equal(forgedResult.reason, 'SIGNATURE_MISMATCH');

  // Control: the genuine key verifies its own signature.
  assert.equal(verifyArtifactSignature(signFixture(genuine.privateKey), { publicKey: genuine.publicKey }).state, SIGNATURE_STATES.VALID);
});

test('NEGATIVE: an artifact whose bytes no longer match the signed digest is detected', () => {
  const { privateKey, publicKey } = newKeyPair();
  const envelope = signFixture(privateKey);
  const altered = artifacts.map((item) => (item.type === 'pdf' ? { type: 'pdf', content: Buffer.from('%PDF-1.4 FAKE') } : item));
  const result = verifyArtifactSignature(envelope, { publicKey, artifacts: altered });
  assert.equal(result.state, SIGNATURE_STATES.INVALID);
  assert.equal(result.reason, 'ARTIFACT_MISMATCH');
  const missing = verifyArtifactSignature(envelope, { publicKey, artifacts: artifacts.filter((item) => item.type !== 'zip') });
  assert.equal(missing.state, SIGNATURE_STATES.INVALID);
  assert.equal(missing.reason, 'ARTIFACT_MISSING');
  const wrongSnapshot = verifyArtifactSignature(envelope, { publicKey, snapshotId: 'snap-other' });
  assert.equal(wrongSnapshot.state, SIGNATURE_STATES.INVALID);
  assert.equal(wrongSnapshot.reason, 'SNAPSHOT_ID_MISMATCH');
});

test('NEGATIVE: a field the signature does not cover cannot ride along', () => {
  const { privateKey, publicKey } = newKeyPair();
  const envelope = signFixture(privateKey);
  const extraInManifest = structuredClone(envelope);
  extraInManifest.manifest.note = 'unsigned';
  assert.equal(verifyArtifactSignature(extraInManifest, { publicKey }).state, SIGNATURE_STATES.INVALID);
  const extraInArtifact = structuredClone(envelope);
  extraInArtifact.manifest.artifacts[0].name = 'dossier.json';
  assert.equal(verifyArtifactSignature(extraInArtifact, { publicKey }).state, SIGNATURE_STATES.INVALID);
  const garbledValue = structuredClone(envelope);
  garbledValue.signature.value = 'AAAA';
  assert.equal(verifyArtifactSignature(garbledValue, { publicKey }).state, SIGNATURE_STATES.INVALID);
  assert.equal(verifyArtifactSignature('this is not json', { publicKey }).state, SIGNATURE_STATES.INVALID);
});

test('a manifest without a signature is ABSENT, never INVALID — and ABSENT is told apart from INVALID', () => {
  const { privateKey, publicKey } = newKeyPair();
  const envelope = signFixture(privateKey);

  const unsignedManifest = { manifest: envelope.manifest };
  const nullSignature = { manifest: envelope.manifest, signature: null };
  for (const candidate of [null, undefined, unsignedManifest, nullSignature]) {
    const result = verifyArtifactSignature(candidate, { publicKey });
    assert.equal(result.state, SIGNATURE_STATES.ABSENT, JSON.stringify(candidate));
    assert.equal(result.reason, 'SIGNATURE_ABSENT');
    assert.equal(result.ok, true, 'an absent signature is the normal state of a deployment that does not sign');
  }
  // Control: a present but wrong signature is a different state from an absent one.
  const tampered = structuredClone(envelope);
  tampered.manifest.artifacts[0].sha256 = flipLastHexCharacter(tampered.manifest.artifacts[0].sha256);
  assert.equal(verifyArtifactSignature(tampered, { publicKey }).state, SIGNATURE_STATES.INVALID);
  assert.notEqual(SIGNATURE_STATES.ABSENT, SIGNATURE_STATES.INVALID);

  // ABSENT needs no key at all.
  assert.equal(verifyArtifactSignature(null).state, SIGNATURE_STATES.ABSENT);

  // A caller whose policy makes signing mandatory can refuse ABSENT without confusing it with INVALID.
  const required = verifyArtifactSignature(null, { publicKey, requireSignature: true });
  assert.equal(required.state, SIGNATURE_STATES.ABSENT);
  assert.equal(required.ok, false);
});

test('canonical serialisation is deterministic: reordered keys and artifacts still verify with the same bytes', () => {
  const { privateKey, publicKey } = newKeyPair();
  const envelope = signFixture(privateKey);

  const reorderObject = (value) => {
    if (Array.isArray(value)) return value.map(reorderObject);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reorderObject(inner)]));
    }
    return value;
  };
  const reordered = reorderObject(envelope);
  reordered.manifest.artifacts.reverse();
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(envelope), 'the fixture must really differ in key order');

  const result = verifyArtifactSignature(reordered, { publicKey });
  assert.equal(result.state, SIGNATURE_STATES.VALID, JSON.stringify(result));
  assert.equal(canonicalSignatureManifest(reordered.manifest), canonicalSignatureManifest(envelope.manifest));
  assert.equal(
    canonicalSignatureManifest(buildSignatureManifest({
      snapshotId: 'snap-2026-0001', artifacts: [...artifacts].reverse(), signedAt, keyId: envelope.manifest.keyId,
    })),
    canonicalSignatureManifest(envelope.manifest),
    'the order the caller lists artifacts in must not reach the signed bytes',
  );
});

test('the key id is the SHA-256 of the SPKI DER and reveals nothing of the private key', () => {
  const { privateKey, publicKey } = newKeyPair();
  const expected = sha256(publicKey.export({ type: 'spki', format: 'der' }));
  assert.equal(computeSigningKeyId(publicKey), expected);
  assert.equal(computeSigningKeyId(publicKey.export({ type: 'spki', format: 'pem' })), expected);
  const envelope = signFixture(privateKey);
  const serialised = JSON.stringify(envelope);
  const privateDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  assert.equal(serialised.includes(privateDer.toString('base64')), false);
  assert.equal(serialised.includes(privateDer.toString('hex')), false);
});

test('inputs are validated: bad digests, duplicate types and a missing key are refused with codes', () => {
  const { privateKey, publicKey } = newKeyPair();
  const sign = (list) => signArtifactManifest({ snapshotId: 'snap-1', artifacts: list, privateKey, signedAt });
  assert.throws(() => sign([{ type: 'json', sizeBytes: 3, sha256: 'ABC' }]), { code: 'DOSSIER_SIGNATURE_ARTIFACT_INVALID' });
  assert.throws(() => sign([{ type: 'json', sizeBytes: -1, sha256: 'a'.repeat(64) }]), { code: 'DOSSIER_SIGNATURE_ARTIFACT_INVALID' });
  assert.throws(() => sign([{ type: 'json', content: Buffer.from('a') }, { type: 'json', content: Buffer.from('b') }]), { code: 'DOSSIER_SIGNATURE_ARTIFACT_INVALID' });
  assert.throws(() => sign([{ type: 'json', content: Buffer.from('a'), sizeBytes: 1, sha256: 'a'.repeat(64) }]), { code: 'DOSSIER_SIGNATURE_ARTIFACT_INVALID' });
  assert.throws(() => sign([]), { code: 'DOSSIER_SIGNATURE_ARTIFACT_INVALID' });
  assert.throws(() => signArtifactManifest({ snapshotId: 'bad id!', artifacts, privateKey, signedAt }), { code: 'DOSSIER_SIGNATURE_SNAPSHOT_ID_INVALID' });
  assert.throws(() => signArtifactManifest({ snapshotId: 'snap-1', artifacts, signedAt }), { code: 'DOSSIER_SIGNATURE_PRIVATE_KEY_REQUIRED' });
  // Precomputed digests are accepted, as the API service already holds them.
  const precomputed = sign([{ type: 'json', sizeBytes: 3, sha256: 'a'.repeat(64) }]);
  assert.equal(verifyArtifactSignature(precomputed, { publicKey }).state, SIGNATURE_STATES.VALID);
  // A signed envelope with no key supplied is a caller error, not a verdict about the artifacts.
  assert.throws(() => verifyArtifactSignature(precomputed), { code: 'DOSSIER_SIGNATURE_KEY_REQUIRED' });
  // An RSA key is not accepted anywhere.
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(() => verifyArtifactSignature(precomputed, { publicKey: rsa.publicKey }), { code: 'DOSSIER_SIGNATURE_KEY_ALGORITHM_UNSUPPORTED' });
  assert.throws(() => signArtifactManifest({ snapshotId: 'snap-1', artifacts, privateKey: rsa.privateKey, signedAt }), { code: 'DOSSIER_SIGNATURE_KEY_ALGORITHM_UNSUPPORTED' });
});

test('configuration: with the variable unset, empty or blank the result is "disabled" and nothing throws', () => {
  for (const env of [{}, { [DOSSIER_SIGNING_KEY_ENV]: '' }, { [DOSSIER_SIGNING_KEY_ENV]: '   ' }]) {
    let config;
    assert.doesNotThrow(() => { config = loadSigningKeyConfig({ env }); });
    assert.equal(config.enabled, false);
    assert.equal(config.reason, 'NOT_CONFIGURED');
    assert.equal(config.privateKey, undefined);
  }
  assert.doesNotThrow(() => loadSigningKeyConfig({ env: undefined }));
  assert.equal(DOSSIER_SIGNING_KEY_ENV, 'OPENPPWR_DOSSIER_SIGNING_PRIVATE_KEY');
});

test('configuration: misconfiguration also degrades to "disabled" with a reason, and never echoes key content', () => {
  const secretLooking = Buffer.from('definitely-not-a-key-but-treat-as-secret');
  const fakeFs = (overrides = {}) => ({
    openSync: () => 7,
    fstatSync: () => ({ isFile: () => true, size: secretLooking.length, mode: 0o100600 }),
    readFileSync: () => Buffer.from(secretLooking),
    closeSync: () => {},
    ...overrides,
  });
  const env = { [DOSSIER_SIGNING_KEY_ENV]: process.platform === 'win32' ? 'C:\\keys\\dossier.pem' : '/keys/dossier.pem' };
  const run = (fileSystem, platform = 'linux') => loadSigningKeyConfig({ env, fileSystem, platform });

  assert.equal(run(fakeFs({ openSync: () => { throw new Error('ENOENT: secret detail'); } })).reason, 'KEY_FILE_UNREADABLE');
  assert.equal(run(fakeFs({ fstatSync: () => ({ isFile: () => false, size: 10, mode: 0o100600 }) })).reason, 'KEY_FILE_NOT_REGULAR');
  assert.equal(run(fakeFs({ fstatSync: () => ({ isFile: () => true, size: 0, mode: 0o100600 }) })).reason, 'KEY_FILE_SIZE_INVALID');
  assert.equal(run(fakeFs({ fstatSync: () => ({ isFile: () => true, size: 1 << 20, mode: 0o100600 }) })).reason, 'KEY_FILE_SIZE_INVALID');
  assert.equal(run(fakeFs()).reason, 'KEY_INVALID');
  assert.equal(loadSigningKeyConfig({ env: { [DOSSIER_SIGNING_KEY_ENV]: 'relative/key.pem' } }).reason, 'KEY_PATH_NOT_ABSOLUTE');

  // Permission checks (POSIX modes), exercised through an injected filesystem so they also run on Windows.
  const loose = run(fakeFs({ fstatSync: () => ({ isFile: () => true, size: 10, mode: 0o100644 }) }));
  assert.equal(loose.enabled, false);
  assert.equal(loose.reason, 'KEY_FILE_PERMISSIONS_TOO_OPEN');
  assert.equal(run(fakeFs({ fstatSync: () => ({ isFile: () => true, size: 10, mode: 0o100640 }) })).reason, 'KEY_FILE_PERMISSIONS_TOO_OPEN');
  // On Windows the mode bits are meaningless, so the check is skipped rather than rejecting every key.
  assert.equal(run(fakeFs({ fstatSync: () => ({ isFile: () => true, size: 10, mode: 0o100666 }) }), 'win32').reason, 'KEY_INVALID');

  const everything = JSON.stringify([
    run(fakeFs()), run(fakeFs({ openSync: () => { throw new Error('ENOENT: secret detail'); } })), loose,
  ]);
  assert.equal(everything.includes(secretLooking.toString()), false, 'file content must never appear in the result');
  assert.equal(everything.includes('secret detail'), false, 'underlying error text must not be forwarded');
});

test('configuration: a real key file, referenced only by the path in the environment, enables signing end to end', () => {
  const directory = mkdtempSync(join(tmpdir(), 'openppwr-signature-test-'));
  try {
    const { privateKey, publicKey } = newKeyPair();
    const keyPath = join(directory, 'signing.pem');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    chmodSync(keyPath, 0o600);

    const config = loadSigningKeyConfig({ env: { [DOSSIER_SIGNING_KEY_ENV]: keyPath } });
    assert.equal(config.enabled, true, JSON.stringify({ reason: config.reason }));
    assert.equal(config.keyId, computeSigningKeyId(publicKey));
    assert.equal(config.source.path, keyPath);
    // The marker is assembled at run time so this file contains no PEM header, not even as a string.
    const pemMarker = ['BEGIN', 'PRIVATE', 'KEY'].join(' ');
    assert.equal(JSON.stringify(config).includes(pemMarker), false, 'a KeyObject must not serialise into logs');
    assert.equal(JSON.stringify(config).includes(privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')), false);

    const envelope = signArtifactManifest({ snapshotId: 'snap-1', artifacts, privateKey: config.privateKey, signedAt });
    assert.equal(verifyArtifactSignature(envelope, { publicKey: config.publicKeyPem, artifacts }).state, SIGNATURE_STATES.VALID);
    assert.equal(verifyArtifactSignature(envelope, { publicKey }).state, SIGNATURE_STATES.VALID);

    if (process.platform !== 'win32') {
      chmodSync(keyPath, 0o644);
      const open = loadSigningKeyConfig({ env: { [DOSSIER_SIGNING_KEY_ENV]: keyPath } });
      assert.equal(open.enabled, false);
      assert.equal(open.reason, 'KEY_FILE_PERMISSIONS_TOO_OPEN');
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('signing does not change a single artifact byte: dossier output is identical with the mechanism on or off', async () => {
  const snapshot = {
    schemaVersion: '1.0.0', locale: 'en', generatedAt: '2026-07-28T12:00:00.000Z', tenantId: 'ACME-EU-DEMO',
    organization: 'ACME Packaging Europe GmbH', assessment: { id: 'A-1', outcome: 'PASS', ruleId: 'OPENPPWR-DEMO-001', ruleVersion: '1.0.0' },
    evidence: [{ id: 'ACME-EVD-001', checksum: 'a'.repeat(64) }], gaps: [], auditVerification: { valid: true },
  };
  const before = await buildDossierArtifacts(snapshot);
  const digestsBefore = [before.json, before.pdf, before.manifest, before.zip].map((content) => sha256(Buffer.from(content)));

  const { privateKey, publicKey } = newKeyPair();
  const list = [
    { type: 'json', content: Buffer.from(before.json) }, { type: 'pdf', content: before.pdf },
    { type: 'manifest', content: Buffer.from(before.manifest) }, { type: 'zip', content: before.zip },
  ];
  const envelope = signArtifactManifest({ snapshotId: 'snap-1', artifacts: list, privateKey, signedAt });
  const after = await buildDossierArtifacts(structuredClone(snapshot));
  const digestsAfter = [after.json, after.pdf, after.manifest, after.zip].map((content) => sha256(Buffer.from(content)));

  assert.deepEqual(digestsAfter, digestsBefore);
  assert.equal(verifyArtifactSignature(envelope, { publicKey, artifacts: list }).state, SIGNATURE_STATES.VALID);
  // Control: one flipped byte in the PDF makes the same envelope fail against the artifacts.
  const flipped = Buffer.from(before.pdf);
  flipped[flipped.length - 1] ^= 0xff;
  const result = verifyArtifactSignature(envelope, { publicKey, artifacts: list.map((item) => (item.type === 'pdf' ? { type: 'pdf', content: flipped } : item)) });
  assert.equal(result.state, SIGNATURE_STATES.INVALID);
  assert.equal(result.reason, 'ARTIFACT_MISMATCH');
});
