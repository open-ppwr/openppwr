// SPDX-License-Identifier: Apache-2.0
//
// A coverage gate that cannot fail proves nothing, so most of this file tries to make it fail.
//
// Three kinds of test, deliberately kept apart:
//
//   * Negative controls on small constructed inputs. Each one breaks exactly one thing in an input that is
//     known to pass, and names the finding it must produce. Every negative is paired with its positive
//     control (the same input, unbroken, produces nothing), so a finding cannot come from an unrelated
//     defect in the fixture.
//   * The same negatives on the real schema, the real rule packages and the real source tree: take a
//     migration, remove one column, and a COVERED claim about it must fail. The registry in the repository
//     has no COVERED obligation today, so these are the only place the COVERED path meets real data.
//   * The real registry against the real tree, which must pass, and the command line, which must exit 1 on a
//     broken registry and print the summary line on a good one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PATHS,
  PARTIES,
  STATUSES,
  buildSchema,
  buildSourceIndex,
  defaultRulePackagePaths,
  evaluateCoverage,
  indexRulePackage,
  loadInputs,
  readMigrationFiles,
  readRuntimeSources,
  statementEffects,
  stripSql,
  summaryLine,
} from './ppwr-coverage-gate.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const GATE = join(ROOT, 'scripts', 'validation', 'ppwr-coverage-gate.mjs');
const clone = (value) => structuredClone(value);
const codes = (result) => result.findings.map((finding) => finding.code);

// ---------------------------------------------------------------------------------------------------
// Constructed fixtures

const LONG_RATIONALE = 'A rationale that is long enough to say why the status holds in this fixture.';

function schemaFrom(files) {
  return buildSchema(Object.entries(files).map(([name, sql]) => ({ name, sql })));
}

const act = (id, adopted = false) => ({ id, name: 'A test act', provision: 'Article 99', kind: 'implementing_act', dueDate: '2027-01-01', adopted, statusNote: 'fixture' });

function obligation(coverage, extra = {}) {
  return {
    article: 'Article 7',
    articleNumbers: [7],
    description: 'A duty used by a test.',
    obligedParties: ['producer'],
    applicableFrom: '2030-01-01',
    applicabilityNote: 'A test note.',
    commissionActs: [],
    coverage: { rationale: LONG_RATIONALE, ...coverage },
    ...extra,
  };
}

const required = (parts = {}) => ({ schema: [], evidenceTypes: [], ruleIds: [], computedInputs: [], ...parts });

function registryOf(obligations, acts = []) {
  return {
    schemaVersion: 'ppwr-obligations-1',
    measuredOn: '2026-12-21',
    actStatusAsOf: '2026-12-18',
    expectedObligationCount: obligations.length,
    commissionActs: acts,
    obligations: obligations.map((entry, index) => ({ id: `PPWR-OBL-${String(index + 1).padStart(2, '0')}`, ...entry })),
  };
}

// The input that passes: one COVERED obligation whose every named element exists.
function passing() {
  return {
    registry: registryOf([
      obligation({
        status: 'COVERED',
        required: required({
          schema: [{ table: 'widgets', columns: ['id', 'size'] }],
          evidenceTypes: ['EV_ONE'],
          ruleIds: ['R-1'],
          computedInputs: ['computedThing'],
        }),
      }),
    ]),
    schema: schemaFrom({ '001_widgets.sql': 'CREATE TABLE widgets (id int PRIMARY KEY, name text);\nALTER TABLE widgets ADD COLUMN size int;' }),
    rulePackage: { rules: [{ ruleId: 'R-1', version: '1', legalBasis: { article: 'Article 7' }, lifecycleStatus: 'draft', requiredEvidence: ['EV_ONE'] }] },
    sources: buildSourceIndex([{ text: 'export const compute = () => ({ computedThing: 1 });' }]),
  };
}

function broken(mutate) {
  const input = passing();
  mutate(input);
  return evaluateCoverage(input);
}

describe('the constructed input that passes', () => {
  test('is clean, so every negative below has a baseline to differ from', () => {
    const result = evaluateCoverage(passing());
    assert.deepEqual(result.findings, []);
    assert.equal(result.counts.COVERED, 1);
    assert.equal(result.total, 1);
  });
});

// ---------------------------------------------------------------------------------------------------
// COVERED has to be true

describe('a COVERED claim is falsifiable', () => {
  test('a missing column fails it', () => {
    const result = broken((input) => {
      input.registry.obligations[0].coverage.required.schema[0].columns.push('colour');
    });
    assert.deepEqual(codes(result), ['COVERED_WITHOUT_SCHEMA']);
    assert.match(result.findings[0].message, /widgets\.colour/u);
  });

  test('a missing table fails it, and a column of that table is not found either', () => {
    const result = broken((input) => {
      input.registry.obligations[0].coverage.required.schema = [{ table: 'gadgets', columns: ['id'] }];
    });
    assert.deepEqual(codes(result), ['COVERED_WITHOUT_SCHEMA']);
  });

  test('a table-level requirement is judged by the table', () => {
    const present = broken((input) => { input.registry.obligations[0].coverage.required.schema = [{ table: 'widgets', columns: [] }]; });
    assert.deepEqual(present.findings, []);
    const absent = broken((input) => { input.registry.obligations[0].coverage.required.schema = [{ table: 'gadgets', columns: [] }]; });
    assert.deepEqual(codes(absent), ['COVERED_WITHOUT_SCHEMA']);
  });

  test('a missing rule fails it', () => {
    const result = broken((input) => {
      input.registry.obligations[0].coverage.required.ruleIds.push('R-MISSING');
    });
    assert.deepEqual(codes(result), ['COVERED_WITHOUT_RULE']);
    assert.match(result.findings[0].message, /R-MISSING/u);
  });

  test('a missing evidence type fails it, and so does one the named rules do not demand', () => {
    const absent = broken((input) => { input.registry.obligations[0].coverage.required.evidenceTypes.push('EV_NOBODY_ASKS'); });
    assert.deepEqual(codes(absent), ['COVERED_WITHOUT_EVIDENCE_TYPE']);
    // The type exists in the package, but only on a rule the obligation does not name: evidence is tied to
    // the duty through the rules it lists, not to the package as a whole.
    const elsewhere = broken((input) => {
      input.rulePackage.rules.push({ ruleId: 'R-OTHER', version: '1', legalBasis: { article: 'Article 7' }, lifecycleStatus: 'draft', requiredEvidence: ['EV_ELSEWHERE'] });
      input.registry.obligations[0].coverage.required.evidenceTypes.push('EV_ELSEWHERE');
    });
    assert.deepEqual(codes(elsewhere), ['COVERED_WITHOUT_EVIDENCE_TYPE']);
  });

  test('a computed input that no runtime code produces fails it', () => {
    const result = broken((input) => { input.sources = buildSourceIndex([{ text: 'export const unrelated = 1;' }]); });
    assert.deepEqual(codes(result), ['COVERED_WITHOUT_COMPUTED_INPUT']);
  });

  test('a computed input is a whole word, not a fragment of a longer name', () => {
    const result = broken((input) => { input.sources = buildSourceIndex([{ text: 'const notComputedThingAtAll = 1; const computedThings = 2;' }]); });
    assert.deepEqual(codes(result), ['COVERED_WITHOUT_COMPUTED_INPUT']);
  });

  test('with no source index at all a computed input cannot be shown, which is a failure', () => {
    const result = broken((input) => { delete input.sources; });
    assert.deepEqual(codes(result), ['COVERED_WITHOUT_COMPUTED_INPUT']);
  });

  test('naming nothing at all fails it: an empty list cannot be falsified', () => {
    const result = broken((input) => { input.registry.obligations[0].coverage.required = required(); });
    assert.ok(codes(result).includes('COVERED_WITHOUT_REQUIREMENTS'));
    const omitted = broken((input) => { delete input.registry.obligations[0].coverage.required; });
    assert.ok(codes(omitted).includes('COVERED_WITHOUT_REQUIREMENTS'));
  });

  test('a pending blocking act fails it, and an adopted act or a non-blocking link does not', () => {
    const link = (blocks) => [{ id: 'ACT-TEST-1', blocksOperationalisation: blocks }];
    const pending = broken((input) => { input.registry.commissionActs = [act('ACT-TEST-1', false)]; input.registry.obligations[0].commissionActs = link(true); });
    assert.deepEqual(codes(pending), ['COVERED_WHILE_ACT_PENDING']);
    const adopted = broken((input) => { input.registry.commissionActs = [act('ACT-TEST-1', true)]; input.registry.obligations[0].commissionActs = link(true); });
    assert.deepEqual(adopted.findings, []);
    const informational = broken((input) => { input.registry.commissionActs = [act('ACT-TEST-1', false)]; input.registry.obligations[0].commissionActs = link(false); });
    assert.deepEqual(informational.findings, []);
  });
});

// ---------------------------------------------------------------------------------------------------
// BLOCKED_BY_ACT must stay free of rules (the 1.1.1 defect)

describe('a rule cannot be written for a duty whose act does not exist', () => {
  const blocked = (input) => {
    input.registry.commissionActs = [act('ACT-TEST-1', false)];
    input.registry.obligations[0] = { id: 'PPWR-OBL-01', ...obligation({ status: 'BLOCKED_BY_ACT' }, { commissionActs: [{ id: 'ACT-TEST-1', blocksOperationalisation: true }] }) };
    input.rulePackage = { rules: [{ ruleId: 'R-1', version: '1', legalBasis: { article: 'Article 12' }, lifecycleStatus: 'draft', requiredEvidence: [] }] };
  };

  test('positive control: a blocked obligation with no rule on its article passes', () => {
    assert.deepEqual(broken(blocked).findings, []);
    assert.equal(broken(blocked).counts.BLOCKED_BY_ACT, 1);
  });

  test('a rule assigned to it by the registry fails', () => {
    const result = broken((input) => {
      blocked(input);
      input.registry.obligations[0].coverage.required = required({ ruleIds: ['R-1'] });
    });
    assert.deepEqual(codes(result), ['BLOCKED_BY_ACT_HAS_RULE']);
  });

  test('a rule in the package that cites the same article fails, although the registry assigns none', () => {
    const result = broken((input) => {
      blocked(input);
      input.rulePackage.rules[0].legalBasis.article = 'Article 7';
    });
    assert.deepEqual(codes(result), ['BLOCKED_BY_ACT_HAS_RULE']);
    assert.match(result.findings[0].message, /threshold written without the act/u);
  });

  test('the reproduction of the defect 1.1.1 removed: an approved 30 % recycled-content rule on Article 7', () => {
    const result = broken((input) => {
      blocked(input);
      input.rulePackage = {
        rules: [{
          ruleId: 'OPENPPWR-DEMO-RC',
          version: '1.0.0',
          legalBasis: { article: 'Article 7' },
          lifecycleStatus: 'draft',
          requiredEvidence: ['RECYCLED_CONTENT_DECLARATION'],
        }],
      };
    });
    assert.deepEqual(codes(result), ['BLOCKED_BY_ACT_HAS_RULE']);
  });

  test('a rule in a second package is seen too', () => {
    const result = broken((input) => {
      blocked(input);
      input.rulePackage = [input.rulePackage, { rules: [{ ruleId: 'R-LATE', version: '1', legalBasis: { article: 'Article 7' }, lifecycleStatus: 'draft', requiredEvidence: [] }] }];
    });
    assert.deepEqual(codes(result), ['BLOCKED_BY_ACT_HAS_RULE']);
  });

  test('a blocked status that no longer names a pending act is stale', () => {
    const adopted = broken((input) => { blocked(input); input.registry.commissionActs = [act('ACT-TEST-1', true)]; });
    assert.deepEqual(codes(adopted), ['BLOCKED_WITHOUT_PENDING_ACT']);
    const unlinked = broken((input) => { blocked(input); input.registry.obligations[0].commissionActs = []; });
    assert.deepEqual(codes(unlinked), ['BLOCKED_WITHOUT_PENDING_ACT']);
  });

  test('out-of-scope and blocked obligations take no schema or evidence requirements', () => {
    const result = broken((input) => {
      blocked(input);
      input.registry.obligations[0].coverage.required = required({ schema: [{ table: 'widgets', columns: ['id'] }] });
    });
    assert.deepEqual(codes(result), ['REQUIREMENTS_NOT_ALLOWED']);
  });

  test('an out-of-scope obligation with a registry rule fails', () => {
    const result = broken((input) => {
      input.registry.obligations[0] = { id: 'PPWR-OBL-01', ...obligation({ status: 'OUT_OF_SCOPE_CODE', required: required({ ruleIds: ['R-1'] }) }) };
    });
    assert.deepEqual(codes(result), ['OUT_OF_SCOPE_HAS_RULE']);
  });
});

// ---------------------------------------------------------------------------------------------------
// A pending act allows a draft rule, not an approved one

describe('a rule on a pending act stays a draft', () => {
  const partial = (input, lifecycleStatus) => {
    input.registry.commissionActs = [act('ACT-TEST-1', false)];
    input.registry.obligations[0] = {
      id: 'PPWR-OBL-01',
      ...obligation(
        { status: 'PARTIAL', required: required({ schema: [{ table: 'widgets', columns: ['id', 'colour'] }], ruleIds: ['R-1'] }) },
        { commissionActs: [{ id: 'ACT-TEST-1', blocksOperationalisation: true }] },
      ),
    };
    input.rulePackage.rules[0].lifecycleStatus = lifecycleStatus;
  };

  test('draft and withdrawn pass; approved fails', () => {
    assert.deepEqual(broken((input) => partial(input, 'draft')).findings, []);
    assert.deepEqual(broken((input) => partial(input, 'withdrawn')).findings, []);
    assert.deepEqual(codes(broken((input) => partial(input, 'approved'))), ['RULE_APPROVED_WHILE_ACT_PENDING']);
  });
});

// ---------------------------------------------------------------------------------------------------
// Statuses cannot fall behind the code

describe('a status that no longer matches the code is a finding', () => {
  const asStatus = (status, parts, extra) => (input) => {
    input.registry.obligations[0] = { id: 'PPWR-OBL-01', ...obligation({ status, required: required(parts) }, extra) };
  };
  const present = { schema: [{ table: 'widgets', columns: ['id', 'size'] }] };
  const mixed = { schema: [{ table: 'widgets', columns: ['id', 'colour'] }] };
  const absent = { schema: [{ table: 'widgets', columns: ['colour', 'weight'] }] };

  test('NOT_COVERED although everything it asks for exists', () => {
    assert.deepEqual(codes(broken(asStatus('NOT_COVERED', present))), ['NOT_COVERED_BUT_REQUIREMENTS_MET']);
    assert.deepEqual(broken(asStatus('NOT_COVERED', absent)).findings, []);
  });

  test('PARTIAL with nothing present, and PARTIAL with nothing missing', () => {
    assert.deepEqual(codes(broken(asStatus('PARTIAL', absent))), ['PARTIAL_WITHOUT_PRESENT_ELEMENT']);
    assert.deepEqual(codes(broken(asStatus('PARTIAL', present))), ['PARTIAL_BUT_REQUIREMENTS_MET']);
    assert.deepEqual(broken(asStatus('PARTIAL', mixed)).findings, []);
  });

  test('PARTIAL with every element present is allowed while a blocking act is pending', () => {
    const input = passing();
    input.registry.commissionActs = [act('ACT-TEST-1', false)];
    asStatus('PARTIAL', present, { commissionActs: [{ id: 'ACT-TEST-1', blocksOperationalisation: true }] })(input);
    assert.deepEqual(evaluateCoverage(input).findings, []);
  });

  test('NOT_COVERED and PARTIAL must name a definition of done', () => {
    assert.ok(codes(broken(asStatus('NOT_COVERED', {}))).includes('MISSING_REQUIREMENTS'));
    assert.ok(codes(broken(asStatus('PARTIAL', {}))).includes('MISSING_REQUIREMENTS'));
  });

  // The case this check was written for: the register named a table that migration 052 had built under a
  // different name, the status was PARTIAL, missing elements are allowed under PARTIAL, and so the gate
  // stayed green on a false claim. A missing table now has to say in words that it does not exist yet.
  test('a table no migration creates has to be declared as a definition of done', () => {
    const silent = { schema: [{ table: 'widgets', columns: ['id'] }, { table: 'corrective_actions', columns: ['packaging_id'] }] };
    assert.deepEqual(codes(broken(asStatus('PARTIAL', silent))), ['UNDECLARED_FUTURE_TABLE']);

    const declared = clone(silent);
    declared.schema[1].note = 'Does not exist. A definition of done, not a fact.';
    assert.deepEqual(broken(asStatus('PARTIAL', declared)).findings, []);

    // A note on a table that does exist changes nothing, and a NOT_COVERED claim is held to the same rule.
    const onExisting = { schema: [{ table: 'widgets', columns: ['id', 'colour'], note: 'A note.' }] };
    assert.deepEqual(broken(asStatus('PARTIAL', onExisting)).findings, []);
    assert.ok(codes(broken(asStatus('NOT_COVERED', { schema: [{ table: 'corrective_actions', columns: ['packaging_id'] }] }))).includes('UNDECLARED_FUTURE_TABLE'));
  });
});

// ---------------------------------------------------------------------------------------------------
// Every obligation has a status and a reason

describe('every obligation has a status and a rationale', () => {
  test('a missing, empty or unknown status', () => {
    for (const status of [undefined, null, '', 'MOSTLY_COVERED']) {
      const result = broken((input) => { input.registry.obligations[0].coverage.status = status; });
      assert.ok(codes(result).includes(status === 'MOSTLY_COVERED' ? 'INVALID_STATUS' : 'MISSING_STATUS'), `status ${JSON.stringify(status)}`);
      assert.equal(Object.values(result.counts).reduce((sum, value) => sum + value, 0), 0, 'a status that is not valid is not counted');
    }
    const noCoverage = broken((input) => { delete input.registry.obligations[0].coverage; });
    assert.ok(codes(noCoverage).includes('MISSING_STATUS'));
    assert.ok(codes(noCoverage).includes('MISSING_RATIONALE'));
  });

  test('a missing, blank or token rationale', () => {
    for (const rationale of [undefined, '', '   ', 'n/a', 'Covered.']) {
      const result = broken((input) => { input.registry.obligations[0].coverage.rationale = rationale; });
      assert.ok(codes(result).includes('MISSING_RATIONALE'), `rationale ${JSON.stringify(rationale)}`);
    }
  });
});

describe('the registry as a whole', () => {
  test('a removed obligation is noticed: the count is declared separately', () => {
    const result = broken((input) => {
      input.registry.obligations.push(...clone([input.registry.obligations[0]]).map((entry) => ({ ...entry, id: 'PPWR-OBL-02' })));
      input.registry.expectedObligationCount = 3;
    });
    assert.ok(codes(result).includes('OBLIGATION_COUNT_MISMATCH'));
  });

  test('ids are contiguous: a gap or a duplicate fails', () => {
    const gap = broken((input) => { input.registry.obligations[0].id = 'PPWR-OBL-03'; });
    assert.ok(codes(gap).includes('OBLIGATION_ID_SEQUENCE'));
    const malformed = broken((input) => { input.registry.obligations[0].id = 'OBL-1'; });
    assert.ok(codes(malformed).includes('OBLIGATION_ID_SEQUENCE'));
  });

  test('an act link to nothing, and an act without an adoption flag', () => {
    const unknown = broken((input) => { input.registry.obligations[0].commissionActs = [{ id: 'ACT-NOPE', blocksOperationalisation: true }]; });
    assert.ok(codes(unknown).includes('ACT_UNKNOWN'));
    const unflagged = broken((input) => { input.registry.commissionActs = [{ ...act('ACT-TEST-1'), adopted: 'unknown' }]; });
    assert.ok(codes(unflagged).includes('ACT_INVALID'));
  });

  test('identity fields are validated', () => {
    const badParty = broken((input) => { input.registry.obligations[0].obligedParties = ['the_government']; });
    assert.ok(codes(badParty).includes('OBLIGATION_INVALID'));
    const badDate = broken((input) => { input.registry.obligations[0].applicableFrom = '2030-02-30'; });
    assert.ok(codes(badDate).includes('OBLIGATION_INVALID'));
    const wrongArticle = broken((input) => { input.registry.obligations[0].articleNumbers = [44]; });
    assert.ok(codes(wrongArticle).includes('OBLIGATION_INVALID'));
    const noNote = broken((input) => { input.registry.obligations[0].applicabilityNote = ''; });
    assert.ok(codes(noNote).includes('OBLIGATION_INVALID'));
  });

  test('a registry that is not a registry', () => {
    assert.ok(codes(evaluateCoverage({ ...passing(), registry: {} })).includes('REGISTRY_INVALID'));
    assert.ok(codes(evaluateCoverage({ ...passing(), registry: { ...passing().registry, schemaVersion: 'something-else' } })).includes('REGISTRY_INVALID'));
  });
});

describe('inputs that cannot be read are not inputs that pass', () => {
  test('an empty schema fails, because every NOT_COVERED claim would otherwise pass', () => {
    const result = broken((input) => { input.schema = buildSchema([]); input.registry.obligations[0].coverage.status = 'NOT_COVERED'; });
    assert.ok(codes(result).includes('SCHEMA_EMPTY'));
  });

  test('an empty rule package fails', () => {
    const result = broken((input) => { input.rulePackage = { rules: [] }; });
    assert.ok(codes(result).includes('RULE_PACKAGE_EMPTY'));
  });

  test('DDL that only runs inside a procedural block is reported, not assumed', () => {
    const dynamic = broken((input) => {
      input.schema = schemaFrom({
        '001_widgets.sql': "CREATE TABLE widgets (id int);\nDO $$ BEGIN EXECUTE format('ALTER TABLE widgets ADD COLUMN size int'); END $$;",
      });
    });
    assert.ok(codes(dynamic).includes('SCHEMA_ANOMALY'));
    const conditional = broken((input) => {
      input.schema = schemaFrom({
        '001_widgets.sql': 'CREATE TABLE widgets (id int);\nDO $$ BEGIN IF true THEN ALTER TABLE widgets ADD COLUMN size int; END IF; END $$;',
      });
    });
    assert.ok(codes(conditional).includes('SCHEMA_ANOMALY'));
  });
});

// ---------------------------------------------------------------------------------------------------
// The SQL reader

describe('the schema reader', () => {
  test('comments and string literals cannot add or hide a statement', () => {
    const schema = schemaFrom({
      '001.sql': [
        '-- ALTER TABLE ghost ADD COLUMN phantom int;',
        '/* CREATE TABLE ghost (id int); /* nested */ still a comment */',
        "COMMENT ON TABLE widgets IS 'ALTER TABLE widgets ADD COLUMN phantom int; -- not a comment';",
        'CREATE TABLE widgets (id int, name text);',
      ].join('\n'),
    });
    assert.deepEqual([...schema.tables.keys()], ['widgets']);
    assert.deepEqual([...schema.tables.get('widgets').columns.keys()], ['id', 'name']);
    assert.deepEqual(schema.anomalies, []);
  });

  test('CREATE TABLE reads columns and skips constraints, with commas inside types and checks', () => {
    const schema = schemaFrom({
      '001.sql': `CREATE TABLE IF NOT EXISTS public.things (
        tenant_id uuid NOT NULL,
        mass numeric(14,6) CHECK (mass > 0),
        kind text CHECK (kind IN ('a','b','c')),
        "Quoted Name" text,
        unique_id int,
        PRIMARY KEY (tenant_id, mass),
        CONSTRAINT things_kind CHECK (kind <> ''),
        UNIQUE (kind, mass),
        FOREIGN KEY (tenant_id) REFERENCES tenants(id)
      );`,
    });
    assert.deepEqual([...schema.tables.get('things').columns.keys()], ['tenant_id', 'mass', 'kind', 'Quoted Name', 'unique_id']);
  });

  test('ALTER TABLE adds several columns at once, with and without COLUMN, and ignores constraints', () => {
    const schema = schemaFrom({
      '001.sql': 'CREATE TABLE t (id int);',
      '002.sql': [
        'ALTER TABLE t',
        '  ADD COLUMN a numeric(5,2) CHECK (a IN (1,2)),',
        '  ADD COLUMN IF NOT EXISTS b text,',
        '  ADD c text,',
        '  ADD CONSTRAINT t_a CHECK (a > 0),',
        '  ADD PRIMARY KEY (id),',
        '  ADD UNIQUE (b),',
        '  ADD FOREIGN KEY (c) REFERENCES t(id);',
        'ALTER TABLE t ENABLE ROW LEVEL SECURITY;',
        'ALTER TABLE t OWNER TO somebody;',
        'ALTER TABLE t ALTER COLUMN b SET NOT NULL;',
        'ALTER TABLE t DROP CONSTRAINT t_a;',
      ].join('\n'),
    });
    assert.deepEqual([...schema.tables.get('t').columns.keys()], ['id', 'a', 'b', 'c']);
    assert.deepEqual(schema.anomalies, []);
  });

  test('DROP COLUMN, RENAME COLUMN, RENAME TO and DROP TABLE change the schema', () => {
    const schema = schemaFrom({
      '001.sql': 'CREATE TABLE t (id int, old_name text, doomed text); CREATE TABLE gone (id int);',
      '002.sql': 'ALTER TABLE t DROP COLUMN doomed; ALTER TABLE t RENAME COLUMN old_name TO new_name; ALTER TABLE t RENAME TO u; DROP TABLE IF EXISTS gone CASCADE;',
    });
    assert.deepEqual([...schema.tables.keys()], ['u']);
    assert.deepEqual([...schema.tables.get('u').columns.keys()], ['id', 'new_name']);
  });

  test('a table that is dropped and created again has only its new columns', () => {
    const schema = schemaFrom({
      '001.sql': 'CREATE TABLE r (a int, b int);',
      '002.sql': 'DROP TABLE IF EXISTS r; CREATE TABLE r (c int);',
    });
    assert.deepEqual([...schema.tables.get('r').columns.keys()], ['c']);
  });

  test('migrations apply in file-name order, whatever order they are listed in', () => {
    const files = [
      { name: '010_later.sql', sql: 'ALTER TABLE t ADD COLUMN later int;' },
      { name: '002_early.sql', sql: 'CREATE TABLE t (id int);' },
    ];
    const schema = buildSchema(files);
    assert.deepEqual([...schema.tables.get('t').columns.keys()], ['id', 'later']);
    assert.deepEqual(schema.anomalies, []);
  });

  test('a change to a table nothing created is an anomaly, not a silent no-op', () => {
    const schema = schemaFrom({ '001.sql': 'ALTER TABLE nowhere ADD COLUMN x int;' });
    assert.equal(schema.anomalies.length, 1);
  });

  test('procedural blocks: ownership and security changes are fine, schema changes are anomalies', () => {
    const harmless = schemaFrom({
      '001.sql': [
        'CREATE TABLE t (id int);',
        "DO $$ DECLARE v text; BEGIN FOR v IN SELECT 't' LOOP EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v); END LOOP; END $$;",
        "DO $x$ BEGIN ALTER TABLE t ADD CONSTRAINT t_chk CHECK (id > 0); EXECUTE format('ALTER FUNCTION %s OWNER TO somebody', 'f'); END $x$;",
        "CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $body$ BEGIN CREATE TEMP TABLE scratch (x int); END $body$;",
      ].join('\n'),
    });
    assert.deepEqual(harmless.anomalies, [], 'a temporary table inside a function is not schema');
    const harmful = schemaFrom({
      '001.sql': 'CREATE TABLE t (id int);\nDO $$ BEGIN CREATE TABLE inside (id int); END $$;',
    });
    assert.equal(harmful.anomalies.length, 1);
  });

  test('stripSql returns the dollar-quoted bodies it removes', () => {
    const { code, bodies } = stripSql("SELECT $a$ one; two $a$, $$ three $$, 'it''s; fine';");
    assert.deepEqual(bodies.map((body) => body.trim()), ['one; two', 'three']);
    assert.ok(!code.includes('one'));
    assert.throws(() => stripSql('SELECT $x$ never closed'), /unterminated/u);
  });

  test('statementEffects is pure and returns nothing for statements that are not schema', () => {
    assert.deepEqual(statementEffects('CREATE INDEX i ON t (a)'), []);
    assert.deepEqual(statementEffects('COMMENT ON COLUMN t.a IS \'x\''), []);
    assert.deepEqual(statementEffects('ALTER TABLE t ADD COLUMN a int'), [{ type: 'addColumn', table: 't', column: 'a' }]);
  });

  test('the real migrations read without a single anomaly', () => {
    const files = readMigrationFiles(DEFAULT_PATHS.migrations);
    assert.ok(files.length >= 44, `expected at least 44 migrations, read ${files.length}`);
    const schema = buildSchema(files);
    assert.deepEqual(schema.anomalies, []);
    // Spot checks that cross several migrations: a column added by 041, one added by 043, a table created by
    // 042, one re-created by 024 after a drop.
    assert.ok(schema.tables.get('packaging').columns.has('mass_g'));
    assert.ok(schema.tables.get('packaging').columns.has('contact_sensitivity'));
    assert.ok(schema.tables.has('packaging_composition'));
    assert.deepEqual([...schema.tables.get('audit_action_registry').columns.keys()], ['action_pattern', 'allowed_principal']);
    assert.ok(schema.tables.get('evidence_files').columns.has('retention_operation_id'));
  });
});

// ---------------------------------------------------------------------------------------------------
// The same negatives, on the real schema, rule packages and source tree

describe('a COVERED claim about real data is falsifiable', () => {
  const real = loadInputs();
  const files = readMigrationFiles(DEFAULT_PATHS.migrations);
  const sourceFiles = readRuntimeSources(ROOT);

  // A COVERED obligation built only from things that exist today: the packaging mass added by migration 041,
  // the recycled-content rule and its evidence type, and the input that rule needs, which the code computes.
  const claim = () => ({
    schema: [{ table: 'packaging', columns: ['mass_g', 'recycled_content_pct'] }, { table: 'components', columns: ['recycled_content_pct'] }],
    evidenceTypes: ['RECYCLED_CONTENT_DECLARATION'],
    ruleIds: ['DEMO-RECYCLED-CONSISTENCY'],
    computedInputs: ['recycledShareDeviation'],
  });
  const withClaim = () => {
    const registry = clone(real.registry);
    // Injected into an obligation that software cannot discharge, and that waits for no act, so it never becomes COVERED on its own. A fixed
    // position stopped adding a covered obligation the day the obligation at that position was covered for real.
    const target = registry.obligations.findIndex((obligation) => obligation.coverage.status === 'OUT_OF_SCOPE_CODE' && !obligation.commissionActs.length);
    registry.obligations[target] = { ...registry.obligations[target], coverage: { status: 'COVERED', rationale: LONG_RATIONALE, required: claim() } };
    return registry;
  };
  const evaluate = (overrides = {}) => evaluateCoverage({ registry: withClaim(), schema: real.schema, rulePackage: real.rulePackage, sources: real.sources, ...overrides });

  test('positive control: the claim holds on the real tree', () => {
    const result = evaluate();
    assert.deepEqual(result.findings, []);
    // The baseline is measured, not written down. This assertion read `=== 1` while the registry held no
    // COVERED obligation at all; the moment two obligations reached full coverage it failed on a correct tree
    // and said nothing about why. What the injected claim proves is that it adds exactly one.
    const baseline = evaluateCoverage({ registry: real.registry, schema: real.schema, rulePackage: real.rulePackage, sources: real.sources }).counts.COVERED;
    assert.equal(result.counts.COVERED, baseline + 1, 'the injected claim did not add exactly one covered obligation');
  });

  test('removing the column from the migration that adds it fails the claim', () => {
    const mutated = files.map((file) => (file.name.startsWith('041_') ? { ...file, sql: file.sql.replace('ADD COLUMN mass_g ', 'ADD COLUMN mass_gram_renamed ') } : file));
    assert.notEqual(mutated.find((file) => file.name.startsWith('041_')).sql, files.find((file) => file.name.startsWith('041_')).sql, 'the mutation must change the migration, or this test proves nothing');
    const result = evaluate({ schema: buildSchema(mutated) });
    assert.deepEqual(codes(result), ['COVERED_WITHOUT_SCHEMA']);
    assert.match(result.findings[0].message, /packaging\.mass_g/u);
  });

  test('deleting the whole migration that creates the table fails it too', () => {
    const result = evaluate({ schema: buildSchema(files.filter((file) => !file.name.startsWith('043_'))) });
    assert.ok(codes(result).includes('COVERED_WITHOUT_SCHEMA'));
  });

  test('removing the rule from the package fails the claim', () => {
    const packages = clone(real.rulePackage).map((entry) => ({ ...entry, rules: entry.rules.filter((rule) => rule.ruleId !== 'DEMO-RECYCLED-CONSISTENCY') }));
    const result = evaluate({ rulePackage: packages });
    assert.ok(codes(result).includes('COVERED_WITHOUT_RULE'));
    assert.ok(codes(result).includes('COVERED_WITHOUT_EVIDENCE_TYPE'), 'the evidence type was demanded only by that rule');
  });

  test('renaming the code that computes the input fails the claim', () => {
    const mutated = sourceFiles.map((file) => ({ ...file, text: file.text.replaceAll('recycledShareDeviation', 'renamedElsewhere') }));
    assert.ok(mutated.some((file, index) => file.text !== sourceFiles[index].text), 'the mutation must change some source file');
    const result = evaluate({ sources: buildSourceIndex(mutated) });
    assert.deepEqual(codes(result), ['COVERED_WITHOUT_COMPUTED_INPUT']);
  });
});

describe('the real rule packages cannot carry a rule for a blocked article', () => {
  const real = loadInputs();
  const blockedNumbers = () => {
    const numbers = new Set();
    for (const entry of real.registry.obligations) if (entry.coverage.status === 'BLOCKED_BY_ACT') for (const value of entry.articleNumbers) numbers.add(value);
    return [...numbers];
  };
  const extraRule = (article, lifecycleStatus = 'draft') => ({ ruleId: `INTRUDER-${article}`, version: '1', legalBasis: { act: 'Regulation (EU) 2025/40', article: `Article ${article}` }, lifecycleStatus, requiredEvidence: [] });

  test('the registry blocks at least the articles whose acts were found missing on 2026-12-18', () => {
    for (const article of [6, 9, 10, 12, 44]) assert.ok(blockedNumbers().includes(article), `Article ${article} is expected to be blocked`);
  });

  test('a rule for any blocked article, added to the shipped packages, fails the gate', () => {
    for (const article of blockedNumbers()) {
      const packages = clone(real.rulePackage);
      packages[0].rules.push(extraRule(article));
      const result = evaluateCoverage({ ...real, rulePackage: packages });
      assert.ok(codes(result).includes('BLOCKED_BY_ACT_HAS_RULE'), `Article ${article}`);
      assert.ok(result.findings.some((finding) => finding.message.includes(`INTRUDER-${article}`)), `Article ${article} finding names the rule`);
    }
  });

  test('the same rule on an article nothing blocks does not trip that check', () => {
    const packages = clone(real.rulePackage);
    packages[0].rules.push(extraRule(60));
    const result = evaluateCoverage({ ...real, rulePackage: packages });
    assert.ok(!codes(result).includes('BLOCKED_BY_ACT_HAS_RULE'));
  });

  test('approving a rule on an article whose act is pending fails the gate', () => {
    const packages = clone(real.rulePackage);
    const rule = packages.flatMap((entry) => entry.rules).find((candidate) => candidate.ruleId === 'DEMO-RECYCLED-CONSISTENCY');
    rule.lifecycleStatus = 'approved';
    const result = evaluateCoverage({ ...real, rulePackage: packages });
    assert.ok(codes(result).includes('RULE_APPROVED_WHILE_ACT_PENDING'));
  });

  test('the real packages are read from docs/examples, every one of them', () => {
    const paths = defaultRulePackagePaths();
    assert.ok(paths.some((file) => file.endsWith('demonstration-rule-package.json')));
    assert.deepEqual(paths, [...paths].sort());
    assert.equal(real.rulePackage.length, paths.length);
    assert.ok(indexRulePackage(real.rulePackage).versions.length >= 4);
  });
});

// ---------------------------------------------------------------------------------------------------
// The real registry against the real tree

describe('the real registry', () => {
  const real = loadInputs();
  const result = evaluateCoverage(real);

  test('passes against the real schema, rule packages and source tree', () => {
    assert.deepEqual(result.findings.map((finding) => `[${finding.code}] ${finding.id ?? ''} ${finding.message}`), []);
  });

  test('has exactly 34 obligations, numbered without a gap, each with a status and a rationale', () => {
    const { obligations } = real.registry;
    assert.equal(obligations.length, 34);
    assert.equal(real.registry.expectedObligationCount, 34);
    obligations.forEach((entry, index) => {
      assert.equal(entry.id, `PPWR-OBL-${String(index + 1).padStart(2, '0')}`);
      assert.ok(STATUSES.includes(entry.coverage.status), `${entry.id} status`);
      assert.ok(entry.coverage.rationale.trim().length >= 40, `${entry.id} rationale`);
      assert.ok(entry.obligedParties.every((party) => PARTIES.includes(party)), `${entry.id} parties`);
    });
    assert.equal(Object.values(result.counts).reduce((sum, value) => sum + value, 0), 34);
  });

  test('keeps the statuses of the obligations that need a Commission act', () => {
    const status = (id) => real.registry.obligations.find((entry) => entry.id === id).coverage.status;
    assert.equal(status('PPWR-OBL-04'), 'BLOCKED_BY_ACT', 'Article 6 recyclability');
    assert.equal(status('PPWR-OBL-09'), 'BLOCKED_BY_ACT', 'Article 12 label');
    assert.equal(status('PPWR-OBL-27'), 'BLOCKED_BY_ACT', 'Article 44 register');
    assert.equal(status('PPWR-OBL-13'), 'OUT_OF_SCOPE_CODE', 'a Member State duty');
    assert.equal(status('PPWR-OBL-34'), 'OUT_OF_SCOPE_CODE', 'penalties');
  });

  test('every act that blocks a BLOCKED_BY_ACT obligation is recorded as not adopted', () => {
    const acts = new Map(real.registry.commissionActs.map((entry) => [entry.id, entry]));
    for (const entry of real.registry.obligations.filter((candidate) => candidate.coverage.status === 'BLOCKED_BY_ACT')) {
      const pending = entry.commissionActs.filter((link) => link.blocksOperationalisation && acts.get(link.id)?.adopted === false);
      assert.ok(pending.length > 0, entry.id);
    }
  });

  test('the summary line carries the counts and the exact format', () => {
    assert.match(summaryLine(result), /^PPWR_COVERAGE_PASS obligations=34 covered=\d+ partial=\d+ not_covered=\d+ blocked_by_act=\d+ out_of_scope=\d+$/u);
  });
});

// ---------------------------------------------------------------------------------------------------
// The command line

describe('the command line', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'ppwr-gate-'));
  after(() => rmSync(scratch, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8', cwd: scratch });
  const registryFile = (mutate) => {
    const registry = JSON.parse(readFileSync(DEFAULT_PATHS.registry, 'utf8'));
    mutate(registry);
    const file = join(scratch, `registry-${Math.random().toString(16).slice(2)}.json`);
    writeFileSync(file, JSON.stringify(registry), 'utf8');
    return file;
  };

  test('on the real tree it exits 0 and prints the one summary line', () => {
    const outcome = run();
    assert.equal(outcome.status, 0, outcome.stderr);
    assert.match(outcome.stdout, /^PPWR_COVERAGE_PASS obligations=34 covered=\d+ partial=\d+ not_covered=\d+ blocked_by_act=\d+ out_of_scope=\d+\n$/u);
    assert.equal(outcome.stderr, '');
  });

  test('--verbose adds the per-obligation lines before the same summary line', () => {
    const outcome = run('--verbose');
    assert.equal(outcome.status, 0, outcome.stderr);
    const lines = outcome.stdout.trim().split('\n');
    assert.ok(lines.length >= 35);
    assert.match(lines.at(-1), /^PPWR_COVERAGE_PASS /u);
    assert.equal(lines.filter((line) => /^PPWR-OBL-\d\d /u.test(line)).length, 34);
  });

  test('a registry that claims COVERED without coverage exits 1 and lists the finding', () => {
    const file = registryFile((registry) => {
      registry.obligations[0].coverage = { status: 'COVERED', rationale: LONG_RATIONALE, required: { schema: [{ table: 'packaging', columns: ['no_such_column'] }], evidenceTypes: [], ruleIds: [], computedInputs: [] } };
    });
    const outcome = run('--registry', file);
    assert.equal(outcome.status, 1);
    assert.equal(outcome.stdout, '');
    assert.match(outcome.stderr, /^PPWR_COVERAGE_FAIL findings=1\n/u);
    assert.match(outcome.stderr, /\[COVERED_WITHOUT_SCHEMA\] PPWR-OBL-01/u);
  });

  test('a blocked obligation given a rule exits 1', () => {
    const file = registryFile((registry) => {
      registry.obligations[3].coverage.required = { schema: [], evidenceTypes: [], ruleIds: ['DEMO-MASS-BALANCE'], computedInputs: [] };
    });
    const outcome = run('--registry', file);
    assert.equal(outcome.status, 1);
    assert.match(outcome.stderr, /\[BLOCKED_BY_ACT_HAS_RULE\] PPWR-OBL-04/u);
  });

  test('an obligation with its status removed exits 1', () => {
    const file = registryFile((registry) => { delete registry.obligations[10].coverage.status; });
    const outcome = run('--registry', file);
    assert.equal(outcome.status, 1);
    assert.match(outcome.stderr, /\[MISSING_STATUS\] PPWR-OBL-11/u);
  });

  test('a missing registry file is a failure with a reason, not a crash', () => {
    const outcome = run('--registry', join(scratch, 'does-not-exist.json'));
    assert.equal(outcome.status, 1);
    assert.match(outcome.stderr, /^PPWR_COVERAGE_FAIL findings=1\n\s+\[INPUT_UNREADABLE\] registry not found/u);
  });

  test('an unreadable migrations directory fails; so does an empty one', () => {
    const missing = run('--migrations', join(scratch, 'nope'));
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /INPUT_UNREADABLE/u);
    const empty = join(scratch, 'empty-migrations');
    spawnSync(process.execPath, ['-e', `require('node:fs').mkdirSync(${JSON.stringify(empty)})`]);
    const outcome = run('--migrations', empty);
    assert.equal(outcome.status, 1);
    assert.match(outcome.stderr, /SCHEMA_EMPTY/u);
  });

  test('an unknown argument is a usage error, not a pass', () => {
    const outcome = run('--no-such-flag');
    assert.equal(outcome.status, 2);
    assert.match(outcome.stderr, /PPWR_COVERAGE_USAGE/u);
  });

  test('--rule-package replaces the default list, and a package with a rule for a blocked article fails', () => {
    const file = join(scratch, 'intruder-package.json');
    writeFileSync(file, JSON.stringify({ rules: [{ ruleId: 'INTRUDER-44', version: '1', legalBasis: { article: 'Article 44' }, lifecycleStatus: 'draft', requiredEvidence: [] }] }), 'utf8');
    const outcome = run('--rule-package', file);
    assert.equal(outcome.status, 1);
    assert.match(outcome.stderr, /\[BLOCKED_BY_ACT_HAS_RULE\] PPWR-OBL-27/u);
  });
});

// ---------------------------------------------------------------------------------------------------
// Engine capabilities
//
// Added 2026-12-21, because the gate's vocabulary had no way to express the thing holding Article 5(5)
// open. The data, the three rules and all three computed inputs were in place; what was missing was the
// ability to scope a rule to food-contact packaging, since `applicability` carries no conditions on
// inputs. The gate saw "every named element exists", demanded COVERED, and would have recorded full
// coverage of an obligation whose rules answer UNKNOWN wherever the limit does not apply. A gate that
// forces a false claim is worse than one that misses a true one, because the false claim gets published.

describe('an engine capability is an element like any other', () => {
  const capability = (text, status = 'COVERED') => broken((input) => {
    input.registry.obligations[0].coverage.status = status;
    input.registry.obligations[0].coverage.required.engineCapabilities = ['inputConditions'];
    input.sources = buildSourceIndex([{ text }]);
  });
  const satisfied = 'export const compute = () => ({ computedThing: 1 });';

  test('a capability no runtime code provides fails a COVERED claim', () => {
    assert.deepEqual(codes(capability(satisfied)), ['COVERED_WITHOUT_ENGINE_CAPABILITY']);
  });

  // Positive control. Without it the test above would also pass for a gate that rejects every capability,
  // including the ones that are present.
  test('a capability the runtime provides satisfies the claim', () => {
    assert.deepEqual(capability(`${satisfied} if (rule.applicability.inputConditions) evaluate();`).findings, []);
  });

  test('a capability is a whole word, not a fragment of a longer name', () => {
    assert.deepEqual(codes(capability(`${satisfied} const inputConditionsPending = true;`)), ['COVERED_WITHOUT_ENGINE_CAPABILITY']);
  });

  // The case the kind exists for: PARTIAL stays justified when the only missing element is the engine.
  test('PARTIAL is justified when the engine is what is missing', () => {
    assert.deepEqual(capability(satisfied, 'PARTIAL').findings, []);
  });

  // Negative control on that: once the engine can do it, PARTIAL is challenged again.
  test('once the engine provides it, PARTIAL is challenged again', () => {
    const result = capability(`${satisfied} const inputConditions = {};`, 'PARTIAL');
    assert.deepEqual(codes(result), ['PARTIAL_BUT_REQUIREMENTS_MET']);
  });

  test('a capability counts as a named requirement, so naming only one is falsifiable', () => {
    const result = broken((input) => {
      input.registry.obligations[0].coverage.required = { schema: [], evidenceTypes: [], ruleIds: [], computedInputs: [], engineCapabilities: ['inputConditions'] };
      input.sources = buildSourceIndex([{ text: 'export const unrelated = 1;' }]);
    });
    assert.ok(!codes(result).includes('COVERED_WITHOUT_REQUIREMENTS'), 'an engine capability is a requirement');
    assert.ok(codes(result).includes('COVERED_WITHOUT_ENGINE_CAPABILITY'));
  });
});
