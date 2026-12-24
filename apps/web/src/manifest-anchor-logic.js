// SPDX-License-Identifier: Apache-2.0
// The command that checks a downloaded dossier archive against the two fingerprints kept apart from it.
export function verifyCommand(anchor) {
  const parts = ['node packages/dossier/src/verify-cli.mjs dossier.zip'];
  if (anchor.snapshotSha256) parts.push(`--snapshot-sha256 ${anchor.snapshotSha256}`);
  parts.push(`--manifest-sha256 ${anchor.manifestSha256}`);
  return parts.join(' ');
}
