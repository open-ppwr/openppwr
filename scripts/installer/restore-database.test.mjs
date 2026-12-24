// SPDX-License-Identifier: Apache-2.0
//
// How `restore` replaces the database (review finding S20-06). `pg_restore --clean --if-exists` into the live database cannot drop the tables of a
// NEWER release (their foreign keys point at the tables of the older one), so a rollback from 2.0.0 stopped half-way with the services down. The
// replacement restores into a new database first and swaps the names only when the dump restored completely. Run in /bin/sh against a stub `compose`
// that records every statement; the negative controls run the same measurement against mutated copies of the function.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('./openppwr-installer', import.meta.url)), 'utf8');
const posix = (path) => path.replace(/\\/gu, '/');
const take = (name) => {
  const start = source.indexOf(`\n${name}(){`);
  assert.notEqual(start, -1, `${name} exists`);
  const rest = source.slice(start + 1);
  return rest.slice(0, rest.search(/\n\}\n/u) + 2);
};
const replaceDatabase = take('replace_database');
const psqlAdmin = take('psql_admin');

// The stub compose: `exec ... pg_restore` fails when RESTORE_FAILS=1, `exec ... psql` fails for the statement named in PSQL_FAILS.
function run(functionText, { restoreFails = false, psqlFails = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'restoredb-'));
  try {
    const script = `LOG=${posix(join(dir, 'calls'))}; : > "$LOG"
fail(){ printf 'FAIL: %s (%s)\\n' "$1" "$2"; exit "$2"; }
compose(){
  case "$*" in
    *pg_restore*) printf 'pg_restore %s\\n' "$*" >> "$LOG"; [ "${restoreFails ? 1 : 0}" = 1 ] && { echo 'pg_restore: error: could not execute query' >&2; return 1; }; return 0;;
    *psql*) printf 'psql %s\\n' "$*" >> "$LOG"; case "$*" in *'${psqlFails}'*) [ -n '${psqlFails}' ] && return 1;; esac; return 0;;
  esac
}
${psqlAdmin}
${functionText}
( replace_database /dev/null the-safety-backup ); echo "RC=$?"; cat "$LOG"`;
    const result = spawnSync('sh', ['-c', script], { encoding: 'utf8' });
    return { out: result.stdout, err: result.stderr, calls: result.stdout.split('\n').filter((line) => /^(psql|pg_restore)/u.test(line)) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const indexOfCall = (calls, needle) => calls.findIndex((line) => line.includes(needle));

test('the installer no longer restores with --clean into the live database', () => {
  assert.doesNotMatch(source.split("\n").filter((line) => !/^\s*#/u.test(line)).join("\n"), /pg_restore[^\n]*--clean/u);
  assert.match(take('restore'), /replace_database "\$restore_dump"/u);
});

test('a complete restore: created, restored with --exit-on-error into the NEW database, connections closed, names swapped, in that order', () => {
  const r = run(replaceDatabase);
  assert.match(r.out, /RC=0/u);
  const order = ['CREATE DATABASE openppwr_restoring_', 'pg_restore', 'pg_terminate_backend', 'RENAME TO openppwr_replaced_', 'RENAME TO openppwr'].map((needle) => indexOfCall(r.calls, needle));
  assert.ok(order.every((index) => index >= 0), r.calls.join('\n'));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in order');
  const restoreCall = r.calls[indexOfCall(r.calls, 'pg_restore')];
  assert.match(restoreCall, /--exit-on-error/u);
  assert.match(restoreCall, /-d openppwr_restoring_[0-9a-z]+ /u, 'into the new database, named in lower case as the server folds it');
  assert.doesNotMatch(restoreCall, /--clean/u);
  assert.doesNotMatch(restoreCall, /--no-owner/u, 'owners come from the dump: SECURITY DEFINER functions stay with their owner role');
  assert.doesNotMatch(r.calls.join('\n'), /DROP DATABASE openppwr\b/u, 'the live database is never dropped by this function');
});

test('a dump that does not restore leaves the live database untouched: no connection closed, no rename, the new database dropped, the safety backup named', () => {
  const r = run(replaceDatabase, { restoreFails: true });
  assert.doesNotMatch(r.out, /RC=0/u);
  assert.match(r.out, /FAIL: .*NOT been changed.*the-safety-backup \(106\)/u);
  const text = r.calls.join('\n');
  assert.doesNotMatch(text, /pg_terminate_backend|RENAME/u);
  assert.match(text, /DROP DATABASE IF EXISTS openppwr_restoring_[0-9a-z]+ WITH \(FORCE\)/u);
});

test('a failing second rename puts the old database back', () => {
  const r = run(replaceDatabase, { psqlFails: 'ALTER DATABASE openppwr_restoring_' });
  const text = r.calls.join('\n');
  assert.match(r.out, /old database was put back/u);
  assert.match(text, /ALTER DATABASE openppwr_replaced_[0-9a-z]+ RENAME TO openppwr/u);
});

test('control: the mutated function (the old --clean restore into the live database) is caught by the same measurement', () => {
  const mutated = replaceDatabase.replace('--exit-on-error', '--clean --if-exists --no-owner').replace('-d "$fresh_database"', '-d openppwr');
  assert.notEqual(mutated, replaceDatabase);
  const r = run(mutated);
  const restoreCall = r.calls[indexOfCall(r.calls, 'pg_restore')];
  assert.match(restoreCall, /--clean/u, 'the mutation is visible to the measurement');
  assert.doesNotMatch(restoreCall, /--exit-on-error/u);
});
