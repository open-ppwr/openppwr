// Negative controls for the migration structure gate.
//
// The gate passed on all fifty migrations the first time it ran, and that proves nothing on its own: a gate
// that cannot fail is indistinguishable from a gate that passes. Worse, the first version of this gate really
// did measure nothing — its `main()` guard compared `import.meta.url` with `file://` plus a Windows path and
// was false on every run, so it exited 0 in silence. Every check below is therefore stated as a pair: a
// deliberately broken input that must be reported, and a correct input that must not be.
//
// Each case reproduces a defect that was actually shipped into this repository on 2026-12-21.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyse, dollarQuotingFindings, sequenceFindings, statementsOf } from './migration-structure-gate.mjs';

const of = (files) => (file) => files[file];

test('a lost dollar is reported, and a correct block is not', () => {
  // The shipped defect: `DO $$ ... $$;` arrived as `DO $ ... $;` after a quoted heredoc and a replacement
  // string each ate one dollar. PostgreSQL answered `syntax error at or near "$"`; every text tool was happy.
  const broken = 'DO $\nDECLARE\n  n integer;\nBEGIN\n  n := 1;\nEND\n$;\n';
  const findings = dollarQuotingFindings(broken, '051_x.sql');
  assert.ok(findings.length >= 1, 'the half-written block was not reported');
  assert.match(findings[0], /half of a \$\$ pair/u);

  const correct = 'DO $$\nDECLARE\n  n integer;\nBEGIN\n  n := 1;\nEND\n$$;\n';
  assert.deepEqual(dollarQuotingFindings(correct, '051_x.sql'), [], 'a correct block was reported');
});

test('an unclosed block is reported, and a tagged block containing $$ is not', () => {
  assert.match(
    dollarQuotingFindings('DO $$\nBEGIN\n  NULL;\nEND\n', '051_x.sql')[0],
    /is never closed/u,
  );
  // `$body$ ... $$ ... $body$` is one string that happens to contain `$$`. A check counting bare `$$` would
  // call this unbalanced, which is why the opening tag is compared rather than the characters.
  assert.deepEqual(
    dollarQuotingFindings("CREATE FUNCTION f() RETURNS text AS $body$ SELECT '$$'; $body$ LANGUAGE sql;", '051_x.sql'),
    [],
  );
});

test('statements split on semicolons outside dollar quoting, never inside it', () => {
  const sql = 'CREATE TABLE t (a int);\nDO $$\nBEGIN\n  PERFORM 1;\n  PERFORM 2;\nEND\n$$;\nINSERT INTO t (a) VALUES (1);';
  const statements = statementsOf(sql).map((entry) => entry.trim()).filter((entry) => entry !== '');
  assert.equal(statements.length, 3, 'the assertion block was shredded at its internal semicolons');
  assert.ok(statements[1].includes('PERFORM 2'), 'the block lost its tail');
});

// The two cases below are the defect that made this gate under-report for its whole life, found on 2026-12-21.
// Semicolons are ordinary punctuation in English, and these migrations comment every column with a sentence
// from the Regulation, so a semicolon inside a comment or inside a COMMENT ON string was guaranteed. The scan
// cut the statement there, the table lost its columns, and the only symptom was a table count that was quietly
// too low while the gate still printed PASS. Under-reporting is worse than a false alarm here: the insert
// checks are validated against the set of tables the scan saw, so every table it lost stopped being checked.
test('a semicolon inside a line comment does not cut the statement', () => {
  const sql = [
    'CREATE TABLE t (',
    '  -- the law allows a shorter period; a longer one has no basis in the text',
    '  a int,',
    '  b int',
    ');',
    'INSERT INTO t (a, b) VALUES (1, 2);',
  ].join('\n');
  const statements = statementsOf(sql).map((entry) => entry.trim()).filter((entry) => entry !== '');
  assert.equal(statements.length, 2, 'the comment\'s semicolon split the CREATE TABLE in half');
  assert.ok(/\bb int/u.test(statements[0]), 'the table lost the columns written after the comment');
  // The consequence, not just the split: a column written after the comment must still be known, or every
  // insert naming it is reported against a table the gate only half read.
  const { findings, tables } = analyse(['001_t.sql'], of({ '001_t.sql': sql }));
  assert.deepEqual(findings, [], 'the column written after the comment was lost, so a valid insert was reported');
  assert.equal(tables, 1, 'the table was counted twice or not at all');
});

test('a semicolon inside a single-quoted string does not cut the statement', () => {
  const sql = [
    'CREATE TABLE t (a int);',
    "COMMENT ON COLUMN t.a IS 'Article 15(10): no extension is provided for; a shorter period is allowed.';",
    'CREATE TABLE u (b int);',
  ].join('\n');
  const statements = statementsOf(sql).map((entry) => entry.trim()).filter((entry) => entry !== '');
  assert.equal(statements.length, 3, 'the comment text was split at the semicolon inside its string literal');
  const { findings, tables } = analyse(['001_t.sql'], of({ '001_t.sql': sql }));
  assert.deepEqual(findings, [], 'a statement after the comment string was misread');
  assert.equal(tables, 2, 'the table declared after the comment string was never seen');
});

test('an insert naming a column the table does not have is reported', () => {
  // The shipped defect, in miniature: migration 023 created a registry with an `action` column, migration 024
  // replaced that table with one keyed on `(action_pattern, allowed_principal)`, and migration 050 was written
  // against the shape that had not existed for twenty-six migrations.
  const files = {
    '023_a.sql': 'CREATE TABLE audit_action_registry (action text PRIMARY KEY, allowed_principal text NOT NULL);',
    '024_b.sql': 'DROP TABLE audit_action_registry;\nCREATE TABLE audit_action_registry (action_pattern text NOT NULL, allowed_principal text NOT NULL, PRIMARY KEY (action_pattern, allowed_principal));',
    '050_c.sql': "INSERT INTO audit_action_registry (action, description, performed_by_role) VALUES ('x', 'y', 'z');",
  };
  const names = Object.keys(files);
  const { findings } = analyse(names, of(files));
  const text = findings.join('\n');
  assert.match(text, /names column "action"/u);
  assert.match(text, /names column "description"/u);
  assert.match(text, /names column "performed_by_role"/u);

  // POSITIVE TWIN: the same insert against the shape that exists is accepted. Without this the test above
  // would pass for a gate that rejects every insert.
  const fixed = { ...files, '050_c.sql': "INSERT INTO audit_action_registry (action_pattern, allowed_principal) VALUES ('x', 'z');" };
  assert.deepEqual(analyse(names, of(fixed)).findings, []);
});

test('a column added by ALTER TABLE counts as present', () => {
  const files = {
    '001_a.sql': 'CREATE TABLE t (a int);',
    '002_b.sql': 'ALTER TABLE t ADD COLUMN b text;',
    '003_c.sql': "INSERT INTO t (a, b) VALUES (1, 'x');",
  };
  assert.deepEqual(analyse(Object.keys(files), of(files)).findings, [], 'an added column was treated as missing');
});

test('a bad ON CONFLICT target is reported', () => {
  const files = {
    '001_a.sql': 'CREATE TABLE t (a int, b text, PRIMARY KEY (a));',
    '002_b.sql': "INSERT INTO t (a, b) VALUES (1, 'x') ON CONFLICT (nope) DO NOTHING;",
  };
  assert.match(analyse(Object.keys(files), of(files)).findings.join('\n'), /ON CONFLICT on t names column "nope"/u);
});

test('an insert into a table the gate never saw created is counted, not guessed', () => {
  // The honest outcome for something it cannot read. It is counted so that the summary line tells the truth
  // about how much of the tree is actually covered — a rising count means this gate is checking less than it
  // appears to, which is the failure mode that let `known_issue` entries mask fixed defects for months.
  const files = { '001_a.sql': "INSERT INTO something_from_a_view (x) VALUES (1);" };
  const result = analyse(Object.keys(files), of(files));
  assert.deepEqual(result.findings, [], 'an unreadable insert was reported as a defect');
  assert.equal(result.unparsedInserts, 1, 'an unreadable insert was not counted');
});

test('a constraint line is not mistaken for a column', () => {
  const files = {
    '001_a.sql': 'CREATE TABLE t (\n  a uuid NOT NULL,\n  b numeric(10, 2),\n  PRIMARY KEY (a),\n  CONSTRAINT t_b_positive CHECK (b > 0),\n  UNIQUE (a, b)\n);',
    '002_b.sql': 'INSERT INTO t (a, b) VALUES (gen_random_uuid(), 1.5);',
  };
  assert.deepEqual(analyse(Object.keys(files), of(files)).findings, []);
  // And the constraint names are not columns, so naming one is a finding.
  const bad = { ...files, '002_b.sql': 'INSERT INTO t (a, t_b_positive) VALUES (gen_random_uuid(), 1);' };
  assert.match(analyse(Object.keys(bad), of(bad)).findings.join('\n'), /names column "t_b_positive"/u);
});

test('a gap, a duplicate and an unnumbered file in the sequence are each reported', () => {
  assert.deepEqual(sequenceFindings(['001_a.sql', '002_b.sql', '003_c.sql']), []);
  assert.match(sequenceFindings(['001_a.sql', '003_c.sql']).join('\n'), /jump from 1 to 3/u);
  assert.match(sequenceFindings(['001_a.sql', '001_b.sql']).join('\n'), /shares migration number 001/u);
  assert.match(sequenceFindings(['001_a.sql', 'fixup.sql']).join('\n'), /must begin with a three digit number/u);
});
