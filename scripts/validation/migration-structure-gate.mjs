#!/usr/bin/env node
// Static structure gate for the SQL migrations.
//
// Why this exists
//
//   A migration is only validated today by applying it to a real database, which costs about fifteen minutes
//   inside the integration suite. Two defects in one file on 2026-12-21 were each caught that way, far too
//   late and at the cost of an entire test file:
//
//     1. An insert named `action`, `description` and `performed_by_role` on `audit_action_registry`. Migration
//        023 created a table with an `action` column; migration 024 replaced that table with one keyed on
//        `(action_pattern, allowed_principal)` and no description column. The insert was written against the
//        shape that had not existed for twenty-six migrations.
//
//     2. A `DO $$ ... $$;` block reached the file as `DO $ ... $;`. A quoted heredoc and a replacement string
//        each ate one dollar, the second time because `$$` inside a `String.prototype.replace` replacement
//        means one literal `$`, so the obvious repair replaced a single dollar with a single dollar and
//        reported success. The file stayed valid UTF-8, passed every text tool, and failed only in PostgreSQL
//        as `syntax error at or near "$"`.
//
//   Both are cheap to see without a database, and both belong to a class this repository keeps meeting: a
//   silent corruption or a stale assumption that no check is looking for.
//
// What it checks, and what each check caught
//
//   * dollar quoting balances in every file (defect 2);
//   * an INSERT names only columns the table has at that point in the migration order, following CREATE TABLE
//     and ALTER TABLE ... ADD COLUMN, and following a table that a later migration drops and recreates with a
//     different shape (defect 1);
//   * ON CONFLICT names columns that exist on the target table (the same defect, one line further down);
//   * a file is numbered, uniquely, and the sequence has no gap, so a migration cannot be skipped by a naming
//     slip.
//
// What it deliberately does not do
//
//   It does not parse SQL. A real parser would be the right answer and is not warranted for four checks; this
//   reads the statements it recognises and counts what it could not read. The count is printed on success and
//   it is the number that matters most here: a gate that quietly stops recognising anything looks exactly like
//   a gate that passes. If `unparsed_inserts` climbs, this gate is covering less than its summary suggests.
//
//   It also does not know about views, functions or `CREATE TABLE AS`. Inserts into anything it did not watch
//   being created are counted as unparsed, never assumed correct and never assumed wrong.

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolved from this file, not from the working directory: a gate that only works when run from the repository
// root is a gate that reports nothing from anywhere else.
const MIGRATIONS = fileURLToPath(new URL('../../packages/database/migrations', import.meta.url));

// A dollar-quoted string in PostgreSQL opens with $tag$ and closes with the same $tag$. The tag may be empty,
// which is the common `$$`. Matching the tag matters: `$body$ ... $$ ... $body$` is one string containing `$$`,
// and a check that counted bare `$$` would call that unbalanced.
const DOLLAR_TAG = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/gu;

export function dollarQuotingFindings(sql, file) {
  const findings = [];
  let open = null;
  let match;
  DOLLAR_TAG.lastIndex = 0;
  while ((match = DOLLAR_TAG.exec(sql)) !== null) {
    const tag = match[1] ?? '';
    if (open === null) {
      open = { tag, index: match.index };
    } else if (open.tag === tag) {
      open = null;
    }
    // A different tag inside an open block is literal text, which is exactly why the tag is compared.
  }
  if (open !== null) {
    const line = sql.slice(0, open.index).split('\n').length;
    findings.push(`${file}: dollar-quoted block opened at line ${line} with $${open.tag}$ is never closed`);
  }

  // A lone `$` on its own line, or `DO $` opening a block, is the corruption described in the header: one
  // dollar of a `$$` pair eaten in transit. The check above cannot see it, because a single `$` is not a tag
  // at all, so the block simply looks absent.
  for (const [offset, text] of sql.split('\n').entries()) {
    const trimmed = text.trim();
    if (trimmed === '$' || trimmed === '$;' || /^DO\s+\$$/u.test(trimmed) || /^(BEGIN|END)\s+\$$/u.test(trimmed)) {
      findings.push(`${file}:${offset + 1}: "${trimmed}" is half of a $$ pair; one dollar was lost writing this file`);
    }
  }
  return findings;
}

// Statements are split on semicolons that sit outside dollar-quoted strings, single-quoted strings and line
// comments. Without the first exclusion every assertion block in these migrations would be shredded at its
// internal semicolons. The other two were added on 2026-12-21 after this gate quietly lost a table: a comment
// inside a CREATE TABLE contained a semicolon, the statement was cut in half, and the only visible symptom was
// the table count falling from 39 to 38 while the gate still reported PASS. A gate that answers a smaller
// question than it did yesterday, without saying so, is the defect it exists to catch, so the scan now carries
// the same quoting rules the database itself applies.
export function statementsOf(sql) {
  const statements = [];
  let current = '';
  let open = null;
  let index = 0;
  while (index < sql.length) {
    // A line comment ends the line, whatever it contains. Its text is kept so that line numbers and the
    // dollar-pair check downstream still line up with the file on disk.
    if (open === null && sql[index] === '-' && sql[index + 1] === '-') {
      const end = sql.indexOf('\n', index);
      const stop = end === -1 ? sql.length : end;
      current += sql.slice(index, stop);
      index = stop;
      continue;
    }
    // A single-quoted string ends at the next unescaped quote; '' inside one is an escaped quote, not an end.
    if (open === null && sql[index] === "'") {
      let cursor = index + 1;
      while (cursor < sql.length) {
        if (sql[cursor] === "'" && sql[cursor + 1] === "'") { cursor += 2; continue; }
        if (sql[cursor] === "'") { cursor += 1; break; }
        cursor += 1;
      }
      current += sql.slice(index, cursor);
      index = cursor;
      continue;
    }
    if (sql[index] === '$') {
      DOLLAR_TAG.lastIndex = index;
      const match = DOLLAR_TAG.exec(sql);
      if (match !== null && match.index === index) {
        const tag = match[1] ?? '';
        if (open === null) open = tag;
        else if (open === tag) open = null;
        current += match[0];
        index += match[0].length;
        continue;
      }
    }
    if (sql[index] === ';' && open === null) {
      statements.push(current);
      current = '';
      index += 1;
      continue;
    }
    current += sql[index];
    index += 1;
  }
  if (current.trim() !== '') statements.push(current);
  return statements;
}

const stripComments = (text) => text.replace(/--[^\n]*/gu, ' ').replace(/\/\*[\s\S]*?\*\//gu, ' ');

const splitColumns = (list) =>
  list
    .split(',')
    .map((part) => part.trim().replace(/^"(.*)"$/u, '$1').toLowerCase())
    .filter((part) => part !== '');

// The column list of a CREATE TABLE: the first identifier of each top-level comma-separated item, skipping the
// table constraints, which are items beginning with a constraint keyword rather than a column name.
const CONSTRAINT_START = /^(primary|unique|foreign|check|constraint|exclude|like)\b/iu;

function columnsOfCreateTable(body) {
  const columns = [];
  let depth = 0;
  let item = '';
  for (const character of body) {
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (character === ',' && depth === 0) {
      columns.push(item);
      item = '';
      continue;
    }
    item += character;
  }
  columns.push(item);
  return columns
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && !CONSTRAINT_START.test(entry))
    .map((entry) => entry.split(/\s+/u)[0].replace(/^"(.*)"$/u, '$1').toLowerCase());
}

// Balanced parentheses from a starting index, so a column list containing `numeric(10, 2)` or a nested
// expression is read whole instead of being cut at its first inner bracket.
function balanced(text, start) {
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    if (text[index] === ')') {
      depth -= 1;
      if (depth === 0) return text.slice(start + 1, index);
    }
  }
  return null;
}

export function analyse(files, read) {
  const schema = new Map();
  const findings = [];
  let inserts = 0;
  let unparsedInserts = 0;
  let conflicts = 0;

  for (const file of files) {
    const sql = read(file);
    findings.push(...dollarQuotingFindings(sql, file));

    for (const raw of statementsOf(sql)) {
      const statement = stripComments(raw).trim();
      if (statement === '') continue;

      const created = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("?[\w.]+"?)\s*\(/iu.exec(statement);
      if (created !== null) {
        const name = created[1].replace(/"/gu, '').toLowerCase();
        const body = balanced(statement, statement.indexOf('(', created.index + created[0].length - 1));
        if (body === null) continue;
        // A recreated table replaces what was known: migration 024 did exactly this, and a gate that merged
        // the two shapes would have accepted the insert that failed.
        schema.set(name, new Set(columnsOfCreateTable(body)));
        continue;
      }

      const dropped = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?("?[\w.]+"?)/iu.exec(statement);
      if (dropped !== null) {
        schema.delete(dropped[1].replace(/"/gu, '').toLowerCase());
        continue;
      }

      const added = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?("?[\w.]+"?)\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?("?[\w]+"?)/iu.exec(statement);
      if (added !== null) {
        const name = added[1].replace(/"/gu, '').toLowerCase();
        if (schema.has(name)) schema.get(name).add(added[2].replace(/"/gu, '').toLowerCase());
        continue;
      }

      const renamed = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?("?[\w.]+"?)\s+RENAME/iu.exec(statement);
      if (renamed !== null) {
        // A rename is not tracked, so the table stops being checked rather than being checked wrongly.
        schema.delete(renamed[1].replace(/"/gu, '').toLowerCase());
        continue;
      }

      const inserted = /^INSERT\s+INTO\s+("?[\w.]+"?)\s*\(/iu.exec(statement);
      if (inserted === null) continue;
      inserts += 1;
      const table = inserted[1].replace(/"/gu, '').toLowerCase();
      const known = schema.get(table);
      if (known === undefined) {
        unparsedInserts += 1;
        continue;
      }
      const listStart = statement.indexOf('(', inserted.index + inserted[0].length - 1);
      const list = balanced(statement, listStart);
      if (list === null) {
        unparsedInserts += 1;
        continue;
      }
      for (const column of splitColumns(list)) {
        if (!known.has(column)) {
          findings.push(`${file}: INSERT INTO ${table} names column "${column}", which that table does not have (it has: ${[...known].sort().join(', ')})`);
        }
      }

      const conflict = /ON\s+CONFLICT\s*\(/iu.exec(statement);
      if (conflict !== null) {
        const target = balanced(statement, statement.indexOf('(', conflict.index + conflict[0].length - 1));
        if (target !== null && !/\s/u.test(target.trim().replace(/[\w",\s]/gu, ''))) {
          conflicts += 1;
          for (const column of splitColumns(target)) {
            if (!known.has(column)) {
              findings.push(`${file}: ON CONFLICT on ${table} names column "${column}", which that table does not have`);
            }
          }
        }
      }
    }
  }

  return { findings, inserts, unparsedInserts, conflicts, tables: schema.size };
}

export function sequenceFindings(files) {
  const findings = [];
  const seen = new Map();
  for (const file of files) {
    const match = /^(\d{3})_/u.exec(file);
    if (match === null) {
      findings.push(`${file}: a migration file must begin with a three digit number`);
      continue;
    }
    const number = Number(match[1]);
    if (seen.has(number)) findings.push(`${file}: shares migration number ${match[1]} with ${seen.get(number)}`);
    seen.set(number, file);
  }
  const numbers = [...seen.keys()].sort((left, right) => left - right);
  for (let index = 1; index < numbers.length; index += 1) {
    if (numbers[index] !== numbers[index - 1] + 1) {
      findings.push(`migration numbers jump from ${numbers[index - 1]} to ${numbers[index]}; a migration is missing or misnamed`);
    }
  }
  return findings;
}

function main() {
  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
  if (files.length === 0) {
    process.stdout.write('MIGRATION_STRUCTURE_FAIL no migrations found\n');
    process.exit(1);
  }
  const read = (file) => readFileSync(join(MIGRATIONS, file), 'utf8');
  const { findings, inserts, unparsedInserts, conflicts, tables } = analyse(files, read);
  const all = [...findings, ...sequenceFindings(files)];

  if (all.length > 0) {
    process.stdout.write(`MIGRATION_STRUCTURE_FAIL findings=${all.length}\n`);
    for (const finding of all) process.stdout.write(`  ${finding}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `MIGRATION_STRUCTURE_PASS files=${files.length} tables=${tables} inserts=${inserts} unparsed_inserts=${unparsedInserts} conflict_targets=${conflicts}\n`,
  );
}

// `file://` + a Windows path yields two slashes where import.meta.url has three, so the obvious comparison is
// false on Windows and main() never runs: the gate exits 0 having measured nothing. This is the form the other
// gates in this directory use.
const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
