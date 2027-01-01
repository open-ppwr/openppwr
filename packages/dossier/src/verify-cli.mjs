#!/usr/bin/env node
// Verifies a dossier archive on this computer: no server, no database, no network.
//
//   node packages/dossier/src/verify-cli.mjs ARCHIVE.zip [--snapshot-sha256 HEX] [--manifest-sha256 HEX] [--schema 1.0.0|2.0.0|2.1.0|2.2.0|2.3.0|2.4.0] [--json]
//
// Exit code 0: the archive is valid. 1: it is not valid (the reasons are printed). 2: the command was used wrongly.
// A valid archive is internally consistent. The first line says how far it is tied to a record held outside it:
//   VALID_ANCHORED          --manifest-sha256 (SHA-256 of checksum-manifest.json as stored) matched: every file is tied
//   VALID_PARTLY_ANCHORED   only --snapshot-sha256 matched: the snapshot, the evidence and the PDF are tied, the annex documents are not
//   VALID_NOT_ANCHORED      no hash given: consistent, origin not established
//   INVALID

import { readFileSync } from 'node:fs';
import { verifyDossierArchive } from './index.mjs';

const args = process.argv.slice(2);
const flag = (name) => { const at = args.indexOf(name); if (at < 0) return undefined; const [, value] = args.splice(at, 2); return value ?? ''; };
const json = args.includes('--json');
if (json) args.splice(args.indexOf('--json'), 1);
const expectedSnapshotSha256 = flag('--snapshot-sha256');
const expectedManifestSha256 = flag('--manifest-sha256');
const expectedSchemaVersion = flag('--schema');
const [file, ...rest] = args;

if (!file || rest.length || expectedSnapshotSha256 === '' || expectedManifestSha256 === '' || expectedSchemaVersion === '') {
  console.error('Usage: node packages/dossier/src/verify-cli.mjs ARCHIVE.zip [--snapshot-sha256 HEX] [--manifest-sha256 HEX] [--schema 1.0.0|2.0.0|2.1.0|2.2.0|2.3.0|2.4.0] [--json]');
  process.exit(2);
}

let bytes;
try {
  bytes = readFileSync(file);
} catch (error) {
  console.error(`The archive could not be read: ${error.code ?? error.message}`);
  process.exit(2);
}

const result = await verifyDossierArchive(bytes, { expectedSnapshotSha256, expectedManifestSha256, expectedSchemaVersion });
if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`${result.status}: schema ${result.schemaVersion ?? 'unknown'}, locale ${result.locale ?? 'unknown'}, ${result.fileCount} file(s) in the archive`);
  if (result.snapshotSha256) console.log(`snapshot sha256: ${result.snapshotSha256}`);
  for (const error of result.errors) console.log(`  error ${error.code}: ${error.message}`);
  for (const warning of result.warnings) console.log(`  warning ${warning.code}: ${warning.message}`);
}
process.exit(result.valid ? 0 : 1);
