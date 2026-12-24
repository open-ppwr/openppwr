// SPDX-License-Identifier: Apache-2.0
//
// Fingerprint of a database, and the comparison of two of them (SPEC_2.0.0 section 7.1, points 1 and 2).
//
//   capture OUT.json              every base table of schema public: its columns, its primary key, and for every row the md5 of every
//                                 column (as the JSON text of the value). Read as the owner, in one REPEATABLE READ READ ONLY transaction.
//   compare BASELINE.json [OUT]   the same capture of the present database, held against the baseline, per table:
//                                   - the table exists (or is named in RENAMED_TABLES);
//                                   - every primary key of the baseline exists;
//                                   - every column of the baseline that still exists has the same md5 in every row, unless the
//                                     column is on the list of changed columns (CHANGED_COLUMNS), which is explicit and empty of
//                                     value changes: the specification names changes of nullability only, and those do not change a value;
//                                   - columns that disappeared are reported as dropped (a failure unless on DROPPED_COLUMNS).
//                                 New tables, new columns and new rows are counted and reported, never a failure.
//
// Reads only. Prints counts and identifiers of tables and columns, never a value.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';

// The explicit lists the specification asks for. Each entry carries the migration and the rule of the transformation.
export const CHANGED_COLUMNS = Object.freeze([
  { table: 'assessments', column: 'packaging_id', change: 'NOT NULL dropped', migration: 'see docs/release/UPGRADE_NOTES_2.0.0.md', valueChange: false },
  { table: 'gaps', column: 'packaging_id', change: 'NOT NULL dropped', migration: 'see docs/release/UPGRADE_NOTES_2.0.0.md', valueChange: false },
  { table: 'packaging', column: 'packaging_type', change: 'NOT NULL dropped', migration: 'see docs/release/UPGRADE_NOTES_2.0.0.md', valueChange: false },
  { table: 'packaging', column: 'country', change: 'NOT NULL dropped', migration: 'see docs/release/UPGRADE_NOTES_2.0.0.md', valueChange: false },
]);
export const RENAMED_TABLES = Object.freeze({});
// Operational counters the running product writes on its own (a request count per window): they change with every request the rehearsal itself makes,
// so they are not records of the customer's data. Listed so the exception is visible; their ids and row counts are still compared.
export const VOLATILE_COLUMNS = Object.freeze({ rate_limit_buckets: ['count', 'updated_at'] });
export const DROPPED_COLUMNS = Object.freeze([]);

const md5 = (text) => createHash('md5').update(text).digest('hex');

export async function capture(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tables = (await client.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname`)).rows.map((row) => row.name);
    const result = {};
    for (const name of tables) {
      const columns = (await client.query(`SELECT a.attname AS name FROM pg_attribute a WHERE a.attrelid = format('public.%I', $1::text)::regclass
         AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [name])).rows.map((row) => row.name);
      const pk = (await client.query(`SELECT a.attname AS name FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
         WHERE i.indrelid = format('public.%I', $1::text)::regclass AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`, [name])).rows.map((row) => row.name);
      const keyExpr = pk.length > 0 ? `concat_ws('|', ${pk.map((column) => `t.${JSON.stringify(column)}::text`).join(', ')})` : `md5(to_jsonb(t)::text)`;
      const rows = (await client.query(`SELECT ${keyExpr} AS k, (SELECT jsonb_object_agg(key, md5(value::text)) FROM jsonb_each(to_jsonb(t))) AS cols
         FROM public.${JSON.stringify(name)} t`)).rows;
      const map = {};
      for (const row of rows) {
        // Without a primary key the key is the row hash itself; equal rows count up so that duplicates are not lost.
        let key = row.k; if (pk.length === 0) { let n = 0; while (map[`${key}#${n}`]) n += 1; key = `${key}#${n}`; }
        map[key] = row.cols ?? {};
      }
      result[name] = { columns, pk, rows: map };
    }
    await client.query('ROLLBACK');
    return result;
  } finally { await client.end(); }
}

export function compare(baseline, current) {
  const report = { tables: { baseline: Object.keys(baseline).length, current: Object.keys(current).length }, missingTables: [], renamedTables: [], droppedColumns: [], missingRows: [], valueMismatches: [],
    changedColumnsObserved: [], mismatchSamples: {}, newTables: [], newColumns: [], newRows: 0, rowsCompared: 0, columnsCompared: 0, perTable: {} };
  for (const [name, before] of Object.entries(baseline)) {
    const target = current[name] ? name : RENAMED_TABLES[name];
    if (!target || !current[target]) { report.missingTables.push(name); continue; }
    if (target !== name) report.renamedTables.push(`${name}->${target}`);
    const after = current[target];
    const common = before.columns.filter((column) => after.columns.includes(column));
    for (const column of before.columns) if (!after.columns.includes(column) && !DROPPED_COLUMNS.some((d) => d.table === name && d.column === column)) report.droppedColumns.push(`${name}.${column}`);
    for (const column of after.columns) if (!before.columns.includes(column)) report.newColumns.push(`${target}.${column}`);
    let missing = 0; let mismatches = 0;
    for (const [key, columns] of Object.entries(before.rows)) {
      const now = after.rows[key];
      if (!now) { missing += 1; report.missingRows.push(`${name}[${before.pk.join(',')}]`); continue; }
      report.rowsCompared += 1;
      for (const column of common) {
        report.columnsCompared += 1;
        if (columns[column] !== now[column]) {
          if ((VOLATILE_COLUMNS[name] ?? []).includes(column)) continue;
          const listed = CHANGED_COLUMNS.find((entry) => entry.table === name && entry.column === column && entry.valueChange === true);
          if (listed) report.changedColumnsObserved.push(`${name}.${column}`);
          else { mismatches += 1; report.valueMismatches.push(`${name}.${column}`); (report.mismatchSamples[`${name}.${column}`] ||= []).length < 3 && report.mismatchSamples[`${name}.${column}`].push(key); }
        }
      }
    }
    const added = Object.keys(after.rows).filter((key) => !(key in before.rows)).length;
    report.newRows += added;
    report.perTable[name] = { rowsBefore: Object.keys(before.rows).length, rowsAfter: Object.keys(after.rows).length, missing, mismatches, added };
  }
  for (const name of Object.keys(current)) if (!baseline[name] && !Object.values(RENAMED_TABLES).includes(name)) report.newTables.push(name);
  const unique = (list) => [...new Set(list)];
  report.missingRows = unique(report.missingRows); report.valueMismatches = unique(report.valueMismatches); report.droppedColumns = unique(report.droppedColumns);
  report.ok = report.missingTables.length === 0 && report.missingRows.length === 0 && report.valueMismatches.length === 0 && report.droppedColumns.length === 0;
  return report;
}

async function main() {
  const [command, file, out] = process.argv.slice(2);
  const url = process.env.REH_OWNER_URL;
  if (!url) throw new Error('REH_OWNER_URL is required');
  if (command === 'capture') {
    const data = await capture(url);
    await writeFile(file, JSON.stringify(data));
    const rows = Object.values(data).reduce((sum, table) => sum + Object.keys(table.rows).length, 0);
    console.log(`FINGERPRINT_CAPTURED tables=${Object.keys(data).length} rows=${rows} nonEmptyTables=${Object.values(data).filter((t) => Object.keys(t.rows).length > 0).length}`);
  } else if (command === 'compare') {
    const baseline = JSON.parse(await readFile(file, 'utf8'));
    const report = compare(baseline, await capture(url));
    if (out) await writeFile(out, JSON.stringify(report, null, 2));
    const { perTable, ...summary } = report;
    console.log(`FINGERPRINT_COMPARE ${report.ok ? 'PASS' : 'FAIL'} ${JSON.stringify({ ...summary, newTables: report.newTables.length, newColumns: report.newColumns.length })}`);
    if (!report.ok) {
      console.log(`  missingTables=${report.missingTables.join(',')} droppedColumns=${report.droppedColumns.join(',')} missingRows=${report.missingRows.slice(0, 20).join(',')} valueMismatches=${report.valueMismatches.slice(0, 40).join(',')}`);
      process.exitCode = 1;
    }
  } else { console.error('usage: capture OUT.json | compare BASELINE.json [OUT.json]'); process.exitCode = 64; }
}
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('rehearse-fingerprint.mjs')) await main();
