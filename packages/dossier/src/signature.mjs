// Optional digital signature over the dossier artifact manifest.
//
// Decision D-AI-75 (2026-12-21): dossier artifacts may carry a signature made with a key owned by
// the deployment. ECDSA P-384 or P-521 and ML-DSA-65 or ML-DSA-87; Ed25519 verifies signatures made before 2.6.0 and signs no new ones. The mechanism is OFF by default and its absence is a normal state, not an error.
//
// What is signed, and why it is not the files themselves:
//   * The signature covers a small manifest — snapshot id, one entry per artifact (type, size, SHA-256),
//     signing time and key id — never the artifact bytes. The artifacts are byte-deterministic and are
//     checksummed together; signing them in place, or embedding a signature in any of them, would change
//     the bytes and break the property that the same snapshot always regenerates the same artifacts.
//   * The signature therefore lives next to the artifacts as a detached envelope and binds them through
//     their digests. Altering one byte of an artifact changes its digest, which no longer matches the
//     signed manifest.
//
// Conventions are shared with `packages/rule-packages/src/index.mjs` on purpose: node:crypto Ed25519
// (`verify(null, ...)`), a deterministic serialisation with sorted keys at every depth, a base64 signature
// value, and a key identifier that is the SHA-256 of the SPKI DER of the public key. No second signing
// library or scheme is introduced. This module does not import rule-packages: `@openppwr/dossier` does not
// depend on it, and the serialiser is small enough to repeat with identical semantics.
//
// One deliberate addition over the rule-package scheme: the signed bytes carry a domain-separation prefix,
// so a signature produced here can never be replayed as a rule-package signature, or the reverse, if an
// operator happens to reuse one key for both purposes.
//
// What a valid signature does NOT establish: it is not a declaration of conformity, not a regulatory
// review and not a legally effective signature. It states only that the holder of the named key vouched for
// exactly this set of digests at the stated time.

import {
  createHash, createPrivateKey, createPublicKey, sign as signBytes, verify as verifyBytes,
} from 'node:crypto';
import * as nodeFs from 'node:fs';
import { isAbsolute } from 'node:path';

export const DOSSIER_SIGNATURE_SCHEMA_VERSION = 'dossier-signature-1';
// The value of the released export does not change: it names the algorithm of the envelopes made before 2.6.0. An envelope names its own.
export const DOSSIER_SIGNATURE_ALGORITHM = 'ed25519';
export const DOSSIER_SIGNING_KEY_ENV = 'OPENPPWR_DOSSIER_SIGNING_PRIVATE_KEY';

// Prefix of the byte string that is actually signed. Changing it invalidates every existing signature, so
// it is tied to the schema version rather than being a free parameter.
const SIGNING_DOMAIN = `openppwr.dossier.signature.v1\n`;

export const SIGNATURE_STATES = Object.freeze({ VALID: 'VALID', INVALID: 'INVALID', ABSENT: 'ABSENT' });

const MAX_KEY_FILE_BYTES = 16 * 1024;
const MAX_ARTIFACTS = 64;
// The algorithms of a dossier signature; the same table as in rule-packages, which this package does not depend on.
// The algorithm follows from the key, never from the envelope: an envelope that names another one is refused.
const SIGNATURE_SCHEMES = Object.freeze({
  ed25519: Object.freeze({ digest: null, bytes: 64, legacy: true }),
  'ecdsa-p384': Object.freeze({ digest: 'sha384', bytes: 96 }),
  'ecdsa-p521': Object.freeze({ digest: 'sha512', bytes: 132 }),
  'ml-dsa-65': Object.freeze({ digest: null, bytes: 3309 }),
  'ml-dsa-87': Object.freeze({ digest: null, bytes: 4627 }),
});
const CURVES = Object.freeze({ secp384r1: 'ecdsa-p384', secp521r1: 'ecdsa-p521' });

/** The algorithm of a key object, or null when the product does not sign or verify with such a key. */
function algorithmOfKey(key) {
  const name = key.asymmetricKeyType === 'ec' ? CURVES[key.asymmetricKeyDetails?.namedCurve] : key.asymmetricKeyType;
  return name && Object.hasOwn(SIGNATURE_SCHEMES, name) ? name : null;
}
const keyInput = (key) => (key.asymmetricKeyType === 'ec' ? { key, dsaEncoding: 'ieee-p1363' } : key);
const SHA256_HEX = /^[0-9a-f]{64}$/;

const MANIFEST_FIELDS = Object.freeze(['schemaVersion', 'snapshotId', 'artifacts', 'signedAt', 'keyId']);
const ARTIFACT_FIELDS = Object.freeze(['type', 'sizeBytes', 'sha256']);
const SIGNATURE_FIELDS = Object.freeze(['algorithm', 'keyId', 'value']);

function fail(code, message, detail = {}) {
  throw Object.assign(new Error(message), { code, ...detail });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value) {
  // Same restricted alphabet as rule-package identifiers: the snapshot id ends up in audit payloads and in
  // file names, so it is bounded and limited to characters that need no escaping anywhere.
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return false;
  for (const character of value) {
    const ok = (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z')
      || (character >= '0' && character <= '9') || character === '-' || character === '_' || character === '.';
    if (!ok) return false;
  }
  return true;
}

function isCanonicalTimestamp(value) {
  // Only the exact `toISOString()` form is accepted. A looser parse would let two different strings
  // describe the same instant, i.e. two different signed byte sequences for one logical manifest.
  if (typeof value !== 'string') return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value;
}

// Deterministic serialisation: keys sorted at every depth, so insertion order never reaches the signature.
// Identical to the rule-package serialiser for every value this module can produce.
function canonicalise(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalise).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.keys(value).sort().filter((key) => value[key] !== undefined);
    return `{${entries.map((key) => `${JSON.stringify(key)}:${canonicalise(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

// Accepts a PEM string or Buffer, a public KeyObject, or a private KeyObject (the public half is derived).
// `createPublicKey` itself refuses a public KeyObject, which is the form callers most naturally hold.
function toPublicKeyObject(key) {
  if (key && typeof key === 'object' && key.type === 'public') return key;
  return createPublicKey(key);
}

// Key identifier: SHA-256 of the SPKI DER encoding of the public key (the same value rule packages call
// `publicKeySha256`). Derivable from the public key alone, reveals nothing about the private key.
export function computeSigningKeyId(key) {
  let publicKey;
  try {
    publicKey = toPublicKeyObject(key);
  } catch {
    fail('DOSSIER_SIGNATURE_PUBLIC_KEY_INVALID', 'The supplied value is not a usable public key.');
  }
  if (!algorithmOfKey(publicKey)) fail('DOSSIER_SIGNATURE_KEY_ALGORITHM_UNSUPPORTED', `Supported keys: ${Object.keys(SIGNATURE_SCHEMES).join(', ')}.`);
  return sha256Hex(publicKey.export({ type: 'spki', format: 'der' }));
}

function normaliseArtifact(entry, index) {
  if (!isPlainObject(entry)) fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', `Artifact at position ${index} is not an object.`);
  if (!isIdentifier(entry.type)) fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', `Artifact at position ${index} has an invalid type.`);
  const hasContent = entry.content !== undefined;
  const hasDigest = entry.sha256 !== undefined || entry.sizeBytes !== undefined;
  if (hasContent && hasDigest) {
    // Two sources for one fact is how a manifest ends up describing bytes other than the ones supplied.
    fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', `Artifact ${entry.type} supplies both content and a precomputed digest.`);
  }
  if (hasContent) {
    if (!Buffer.isBuffer(entry.content) && !(entry.content instanceof Uint8Array)) {
      fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', `Artifact ${entry.type} content must be a Buffer.`);
    }
    return { type: entry.type, sizeBytes: entry.content.length, sha256: sha256Hex(entry.content) };
  }
  if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0) {
    fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', `Artifact ${entry.type} has an invalid sizeBytes.`);
  }
  if (typeof entry.sha256 !== 'string' || !SHA256_HEX.test(entry.sha256)) {
    fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', `Artifact ${entry.type} has an invalid sha256 (expected 64 lowercase hex characters).`);
  }
  return { type: entry.type, sizeBytes: entry.sizeBytes, sha256: entry.sha256 };
}

function normaliseArtifactList(artifacts) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', 'At least one artifact is required.');
  }
  if (artifacts.length > MAX_ARTIFACTS) fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', `At most ${MAX_ARTIFACTS} artifacts are supported.`);
  const list = artifacts.map(normaliseArtifact);
  const types = new Set();
  for (const item of list) {
    if (types.has(item.type)) fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', `Artifact type ${item.type} appears twice.`);
    types.add(item.type);
  }
  // Sorted by type, so the order the caller listed artifacts in is not part of what is signed.
  return list.sort((left, right) => (left.type < right.type ? -1 : 1));
}

// Builds and validates the manifest that is signed. Exported for callers that need to show or store it.
export function buildSignatureManifest({ snapshotId, artifacts, signedAt = new Date(), keyId }) {
  if (!isIdentifier(snapshotId)) fail('DOSSIER_SIGNATURE_SNAPSHOT_ID_INVALID', 'snapshotId is not a valid identifier.');
  if (typeof keyId !== 'string' || !SHA256_HEX.test(keyId)) fail('DOSSIER_SIGNATURE_KEY_ID_INVALID', 'keyId must be 64 lowercase hex characters.');
  const instant = signedAt instanceof Date ? signedAt : new Date(signedAt);
  if (Number.isNaN(instant.valueOf())) fail('DOSSIER_SIGNATURE_TIMESTAMP_INVALID', 'signedAt is not a valid timestamp.');
  return {
    schemaVersion: DOSSIER_SIGNATURE_SCHEMA_VERSION,
    snapshotId,
    artifacts: normaliseArtifactList(artifacts),
    signedAt: instant.toISOString(),
    keyId,
  };
}

// Exact bytes that are signed and verified.
export function canonicalSignatureManifest(manifest) {
  // The artifact list is ordered by type here as well, so this function is order-independent on its own and
  // not only when it is reached through `buildSignatureManifest`.
  const ordered = Array.isArray(manifest?.artifacts)
    ? { ...manifest, artifacts: [...manifest.artifacts].sort((left, right) => (left.type < right.type ? -1 : left.type > right.type ? 1 : 0)) }
    : manifest;
  return `${SIGNING_DOMAIN}${canonicalise(ordered)}`;
}

// Signs the artifact manifest. `privateKey` is a KeyObject (as returned by `loadSigningKeyConfig`) or a
// PEM accepted by `createPrivateKey`. Returns the detached envelope `{ manifest, signature }`; the artifacts
// themselves are never modified.
export function signArtifactManifest({ snapshotId, artifacts, privateKey, signedAt = new Date() }) {
  if (!privateKey) fail('DOSSIER_SIGNATURE_PRIVATE_KEY_REQUIRED', 'A private key is required to sign.');
  let key;
  try {
    key = typeof privateKey === 'object' && privateKey.type === 'private' ? privateKey : createPrivateKey(privateKey);
  } catch {
    // The underlying error text is not forwarded: it is produced while parsing key material.
    fail('DOSSIER_SIGNATURE_PRIVATE_KEY_INVALID', 'The supplied value is not a usable private key.');
  }
  const algorithm = algorithmOfKey(key);
  if (!algorithm) fail('DOSSIER_SIGNATURE_KEY_ALGORITHM_UNSUPPORTED', `Supported keys: ${Object.keys(SIGNATURE_SCHEMES).join(', ')}.`);
  if (SIGNATURE_SCHEMES[algorithm].legacy) fail('DOSSIER_SIGNATURE_KEY_ALGORITHM_RETIRED', 'An Ed25519 key verifies signatures that exist and signs no new ones: use ECDSA P-384 or P-521, or ML-DSA.');
  const keyId = computeSigningKeyId(createPublicKey(key));
  const manifest = buildSignatureManifest({ snapshotId, artifacts, signedAt, keyId });
  const value = signBytes(SIGNATURE_SCHEMES[algorithm].digest, Buffer.from(canonicalSignatureManifest(manifest), 'utf8'), keyInput(key)).toString('base64');
  return { manifest, signature: { algorithm, keyId, value } };
}

function verdict(state, reason, extra = {}) {
  return {
    state,
    ok: state === SIGNATURE_STATES.VALID,
    reason,
    keyId: null,
    signedAt: null,
    snapshotId: null,
    ...extra,
  };
}

function hasOnly(object, allowed) {
  return Object.keys(object).every((key) => allowed.includes(key));
}

// Verifies a detached envelope. Three outcomes, never two:
//   VALID    the signature verifies against the supplied public key and (when supplied) the artifacts and
//            snapshot id match what was signed;
//   INVALID  a signature is present and something about it is wrong — tampering, a different key, an
//            unsupported algorithm, a malformed envelope or an artifact that no longer matches;
//   ABSENT   no signature is present. This is the normal state of a deployment that does not sign, and it
//            is NOT a failure and NOT evidence of tampering by itself.
// `ok` is true only for VALID, or for ABSENT when `requireSignature` is false. A caller whose policy says
// signing is mandatory sets `requireSignature: true` — otherwise stripping the signature would downgrade a
// forgery to the harmless-looking ABSENT.
//
// A bad call (no usable public key while a signature is present) throws instead of returning a verdict:
// it is a caller error, not a statement about the artifacts.
export function verifyArtifactSignature(envelopeInput, {
  publicKey, artifacts, snapshotId, requireSignature = false,
} = {}) {
  let envelope = envelopeInput;
  if (envelope === null || envelope === undefined) {
    return verdict(SIGNATURE_STATES.ABSENT, 'SIGNATURE_ABSENT', { ok: !requireSignature });
  }
  if (typeof envelope === 'string') {
    try {
      envelope = JSON.parse(envelope);
    } catch {
      return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MALFORMED');
    }
  }
  if (!isPlainObject(envelope)) return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MALFORMED');
  if (!hasOnly(envelope, ['manifest', 'signature'])) return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MALFORMED');
  if (envelope.signature === null || envelope.signature === undefined) {
    // A manifest without a signature block is an unsigned manifest — the same state as no envelope at all.
    if (envelope.manifest === null || envelope.manifest === undefined) {
      return verdict(SIGNATURE_STATES.ABSENT, 'SIGNATURE_ABSENT', { ok: !requireSignature });
    }
    if (!isPlainObject(envelope.manifest)) return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MALFORMED');
    return verdict(SIGNATURE_STATES.ABSENT, 'SIGNATURE_ABSENT', {
      ok: !requireSignature,
      snapshotId: typeof envelope.manifest.snapshotId === 'string' ? envelope.manifest.snapshotId : null,
    });
  }

  // From here a signature is present, so a public key is mandatory.
  if (!publicKey) fail('DOSSIER_SIGNATURE_KEY_REQUIRED', 'The envelope is signed but no public key was supplied.');
  let key;
  try {
    key = toPublicKeyObject(publicKey);
  } catch {
    fail('DOSSIER_SIGNATURE_PUBLIC_KEY_INVALID', 'The supplied value is not a usable public key.');
  }
  const algorithm = algorithmOfKey(key);
  if (!algorithm) fail('DOSSIER_SIGNATURE_KEY_ALGORITHM_UNSUPPORTED', `Supported keys: ${Object.keys(SIGNATURE_SCHEMES).join(', ')}.`);
  const suppliedKeyId = sha256Hex(key.export({ type: 'spki', format: 'der' }));

  const { manifest, signature } = envelope;
  if (!isPlainObject(manifest) || !isPlainObject(signature)) return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MALFORMED');
  if (!hasOnly(manifest, MANIFEST_FIELDS) || !hasOnly(signature, SIGNATURE_FIELDS)) {
    // Unknown fields are refused rather than ignored: a field the signature does not cover must not be able
    // to ride along inside an object that looks signed.
    return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MALFORMED');
  }
  if (manifest.schemaVersion !== DOSSIER_SIGNATURE_SCHEMA_VERSION) {
    return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_SCHEMA_UNSUPPORTED');
  }
  if (signature.algorithm !== algorithm) {
    return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_ALGORITHM_UNSUPPORTED');
  }

  let normalised;
  try {
    if (!isCanonicalTimestamp(manifest.signedAt)) fail('DOSSIER_SIGNATURE_TIMESTAMP_INVALID', 'signedAt is not canonical.');
    if (!Array.isArray(manifest.artifacts) || !manifest.artifacts.every((item) => isPlainObject(item) && hasOnly(item, ARTIFACT_FIELDS))) {
      fail('DOSSIER_SIGNATURE_ARTIFACT_INVALID', 'Artifact entries are malformed.');
    }
    normalised = buildSignatureManifest({
      snapshotId: manifest.snapshotId, artifacts: manifest.artifacts, signedAt: manifest.signedAt, keyId: manifest.keyId,
    });
  } catch {
    return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MALFORMED');
  }
  const base = { keyId: normalised.keyId, signedAt: normalised.signedAt, snapshotId: normalised.snapshotId };

  // Which key signed? The manifest names it, and so does the signature block; both must name the key the
  // caller trusts. A mismatch is reported before any cryptography, so "wrong key" is distinguishable from
  // "right key, altered content".
  if (signature.keyId !== normalised.keyId || normalised.keyId !== suppliedKeyId) {
    return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_KEY_ID_MISMATCH', base);
  }
  if (typeof signature.value !== 'string' || signature.value.length === 0) {
    return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MALFORMED', base);
  }
  const raw = Buffer.from(signature.value, 'base64');
  if (raw.length !== SIGNATURE_SCHEMES[algorithm].bytes || raw.toString('base64') !== signature.value) {
    return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MALFORMED', base);
  }
  const verified = verifyBytes(SIGNATURE_SCHEMES[algorithm].digest, Buffer.from(canonicalSignatureManifest(normalised), 'utf8'), keyInput(key), raw);
  if (!verified) return verdict(SIGNATURE_STATES.INVALID, 'SIGNATURE_MISMATCH', base);

  // The signature is genuine; now check it is about the thing the caller is holding.
  if (snapshotId !== undefined && snapshotId !== normalised.snapshotId) {
    return verdict(SIGNATURE_STATES.INVALID, 'SNAPSHOT_ID_MISMATCH', base);
  }
  if (artifacts !== undefined) {
    let actual;
    try {
      actual = normaliseArtifactList(artifacts);
    } catch {
      return verdict(SIGNATURE_STATES.INVALID, 'ARTIFACT_MISMATCH', base);
    }
    const signedByType = new Map(normalised.artifacts.map((item) => [item.type, item]));
    for (const item of actual) {
      const signed = signedByType.get(item.type);
      if (!signed || signed.sha256 !== item.sha256 || signed.sizeBytes !== item.sizeBytes) {
        return verdict(SIGNATURE_STATES.INVALID, 'ARTIFACT_MISMATCH', base);
      }
    }
    if (actual.length !== normalised.artifacts.length) return verdict(SIGNATURE_STATES.INVALID, 'ARTIFACT_MISSING', base);
  }
  return verdict(SIGNATURE_STATES.VALID, null, base);
}

function disabled(reason, source = null) {
  return { enabled: false, reason, source };
}

// Reads the signing configuration from the deployment environment.
//
//   OPENPPWR_DOSSIER_SIGNING_PRIVATE_KEY  absolute path of a PEM (PKCS#8) private key file: ECDSA P-384 or P-521, or ML-DSA.
//
// Contract: this function never throws and never returns key material in a form that can be logged. Not
// configured, unreadable, too open, malformed or the wrong algorithm all come back as `{ enabled: false,
// reason }` — dossier generation must continue unsigned rather than fail because signing is misconfigured.
// A caller that wants to notice a misconfiguration (variable set, signing still off) inspects `reason`:
// `NOT_CONFIGURED` is the normal off state, anything else is worth a warning. The warning must never include
// more than `source.path`.
//
// On success: `{ enabled: true, privateKey: KeyObject, keyId, publicKeyPem, source, permissionsChecked }`.
// A KeyObject serialises to `{}`, so an accidental `JSON.stringify` or log line cannot reveal the key.
//
// File permissions are enforced where the platform has POSIX modes: a key readable by group or others is
// refused, because a signing key that other accounts can read signs nothing in particular. On Windows the
// check is skipped (`permissionsChecked: false`) and protection rests on the file ACL.
export function loadSigningKeyConfig({ env = process.env, fileSystem = nodeFs, platform = process.platform } = {}) {
  const configured = env?.[DOSSIER_SIGNING_KEY_ENV];
  if (typeof configured !== 'string' || configured.trim() === '') return disabled('NOT_CONFIGURED');
  const path = configured.trim();
  const source = { variable: DOSSIER_SIGNING_KEY_ENV, path };
  if (path.includes('\0') || !isAbsolute(path)) return disabled('KEY_PATH_NOT_ABSOLUTE', source);

  let descriptor = null;
  let content = null;
  try {
    try {
      descriptor = fileSystem.openSync(path, 'r');
    } catch {
      return disabled('KEY_FILE_UNREADABLE', source);
    }
    // Everything below works on the open descriptor, so the file that is checked is the file that is read.
    const stats = fileSystem.fstatSync(descriptor);
    if (!stats.isFile()) return disabled('KEY_FILE_NOT_REGULAR', source);
    if (stats.size === 0 || stats.size > MAX_KEY_FILE_BYTES) return disabled('KEY_FILE_SIZE_INVALID', source);
    const posix = platform !== 'win32';
    if (posix && (stats.mode & 0o077) !== 0) return disabled('KEY_FILE_PERMISSIONS_TOO_OPEN', source);
    try {
      content = fileSystem.readFileSync(descriptor);
    } catch {
      return disabled('KEY_FILE_UNREADABLE', source);
    }
    let privateKey;
    try {
      privateKey = createPrivateKey(content);
    } catch {
      return disabled('KEY_INVALID', source);
    }
    const algorithm = algorithmOfKey(privateKey);
    if (!algorithm) return disabled('KEY_ALGORITHM_UNSUPPORTED', source);
    if (SIGNATURE_SCHEMES[algorithm].legacy) return disabled('KEY_ALGORITHM_RETIRED', source);
    const publicKey = createPublicKey(privateKey);
    return {
      enabled: true,
      reason: null,
      algorithm,
      privateKey,
      keyId: computeSigningKeyId(publicKey),
      publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
      source,
      permissionsChecked: posix,
    };
  } finally {
    if (content) content.fill(0);
    if (descriptor !== null) {
      try { fileSystem.closeSync(descriptor); } catch { /* nothing useful to do while unwinding */ }
    }
  }
}
