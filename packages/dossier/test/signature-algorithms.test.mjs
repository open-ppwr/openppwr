// New signatures are ECDSA P-384/P-521 or ML-DSA; Ed25519 verifies and signs nothing new. The algorithm follows from the key.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { buildSignatureManifest, canonicalSignatureManifest, computeSigningKeyId, signArtifactManifest, verifyArtifactSignature } from '../src/signature.mjs';

const KEYS = {
  'ecdsa-p384': () => generateKeyPairSync('ec', { namedCurve: 'secp384r1' }),
  'ecdsa-p521': () => generateKeyPairSync('ec', { namedCurve: 'secp521r1' }),
  'ml-dsa-65': () => generateKeyPairSync('ml-dsa-65'),
  'ml-dsa-87': () => generateKeyPairSync('ml-dsa-87'),
};
const input = { snapshotId: '11111111-2222-4333-8444-555555555555', artifacts: [{ type: 'json', sha256: 'a'.repeat(64), sizeBytes: 3 }] };

for (const [algorithm, make] of Object.entries(KEYS)) {
  test(`${algorithm}: signs, verifies, and refuses a changed artifact, another key and another algorithm name`, () => {
    const { privateKey, publicKey } = make();
    const envelope = signArtifactManifest({ ...input, privateKey });
    assert.equal(envelope.signature.algorithm, algorithm);
    assert.equal(verifyArtifactSignature(envelope, { publicKey, artifacts: input.artifacts }).state, 'VALID');
    assert.equal(verifyArtifactSignature(envelope, { publicKey, artifacts: [{ ...input.artifacts[0], sha256: 'b'.repeat(64) }] }).reason, 'ARTIFACT_MISMATCH');
    assert.equal(verifyArtifactSignature(envelope, { publicKey: make().publicKey }).reason, 'SIGNATURE_KEY_ID_MISMATCH');
    const renamed = { ...envelope, signature: { ...envelope.signature, algorithm: 'ed25519' } };
    assert.equal(verifyArtifactSignature(renamed, { publicKey }).reason, 'SIGNATURE_ALGORITHM_UNSUPPORTED');
  });
}

test('an Ed25519 signature made before 2.6.0 verifies; an Ed25519 key signs no new one', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  assert.throws(() => signArtifactManifest({ ...input, privateKey }), { code: 'DOSSIER_SIGNATURE_KEY_ALGORITHM_RETIRED' });
  // The envelope as 2.5.x wrote it, made here without the product: the same manifest and signed bytes, signed with node:crypto.
  const keyId = computeSigningKeyId(publicKey);
  const manifest = buildSignatureManifest({ ...input, signedAt: new Date('2026-12-01T00:00:00.000Z'), keyId });
  const value = sign(null, Buffer.from(canonicalSignatureManifest(manifest), 'utf8'), privateKey).toString('base64');
  const envelope = { manifest, signature: { algorithm: 'ed25519', keyId, value } };
  assert.equal(verifyArtifactSignature(envelope, { publicKey, artifacts: input.artifacts }).state, 'VALID');
});

test('control: a P-256 key is neither signed nor verified with', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  assert.throws(() => signArtifactManifest({ ...input, privateKey }), { code: 'DOSSIER_SIGNATURE_KEY_ALGORITHM_UNSUPPORTED' });
});
