// SPDX-License-Identifier: Apache-2.0
//
// Negative control of the rehearsal (SPEC_2.0.0 section 7.1 point 7). Runs after the upgrade, in the place of a test migration that did the damage, and does exactly one:
//   zero      one value of a column that is NOT on the list of changed columns is overwritten        -> the record comparison (point 2) has to fail
//   delete    one row of a table is removed                                                           -> the record comparison (point 1) has to fail
//   snapshot  one byte of a stored dossier artifact is changed                                        -> the artifact check (point 4) has to fail
// Prints what it did, never a value.
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';

const kind = process.argv[2];
const client = new pg.Client({ connectionString: process.env.REH_OWNER_URL });
await client.connect();
if (kind === 'zero') {
  const r = await client.query(`UPDATE suppliers SET name = '' WHERE (tenant_id, id) = (SELECT tenant_id, id FROM suppliers ORDER BY tenant_id, id LIMIT 1)`);
  console.log(`MUTATE zero: suppliers.name emptied on ${r.rowCount} row`);
} else if (kind === 'delete') {
  const r = await client.query(`DELETE FROM import_row_results WHERE (tenant_id, id) IN (SELECT tenant_id, id FROM import_row_results ORDER BY tenant_id, id LIMIT 1)`);
  console.log(`MUTATE delete: import_row_results ${r.rowCount} row removed`);
} else if (kind === 'snapshot') {
  const row = (await client.query(`SELECT storage_key FROM dossier_artifacts WHERE artifact_type = 'zip' ORDER BY tenant_id, id LIMIT 1`)).rows[0]
    ?? (await client.query('SELECT storage_key FROM dossier_artifacts ORDER BY tenant_id, id LIMIT 1')).rows[0];
  const path = `${process.env.OPENPPWR_EVIDENCE_STORAGE_ROOT}/${row.storage_key}`;
  const bytes = await readFile(path); bytes[Math.floor(bytes.length / 2)] ^= 0x01; await writeFile(path, bytes);
  console.log(`MUTATE snapshot: one bit of one stored artifact changed (${bytes.length} bytes)`);
} else { console.error('usage: zero | delete | snapshot'); process.exitCode = 64; }
await client.end();
