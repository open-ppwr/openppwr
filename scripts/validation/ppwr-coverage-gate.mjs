// SPDX-License-Identifier: Apache-2.0
//
// PPWR coverage gate: turns "we cover obligation X" into something measured at every release.
//
// A coverage matrix kept as prose goes stale. The matrix this gate replaces was written for 1.1.0 and was
// already wrong on 1.1.1, and the same drift has hit the task list, the roadmap and the risk counts of this
// programme. A claim that lives in a document and is checked by nothing is true on the day it is written and
// unreliable afterwards. So the claim is kept as data (`ppwr-obligations.json`) and this script compares it
// with the things it speaks about: the database schema as the migrations build it, the rule packages the
// product ships (every docs/examples/*rule-package.json), and the runtime code that must compute their inputs.
//
//   node scripts/validation/ppwr-coverage-gate.mjs             prints one summary line; exit 1 on any finding
//   node scripts/validation/ppwr-coverage-gate.mjs --verbose   also prints what was measured per obligation
//   --registry <file> --migrations <dir> --rule-package <file> (repeatable) override the default inputs
//
// What it refuses, and why each refusal exists:
//
//   * COVERED without the schema, the rule or the evidence type that the claim names. The claim is the thing
//     being checked; a status nobody can falsify is decoration.
//   * COVERED with no named coverage at all. An empty list is vacuously satisfied, which makes the status
//     unfalsifiable in a different way.
//   * COVERED while a Commission act that the obligation depends on is not adopted. Full coverage of a duty
//     whose method does not exist yet is not a measurable state.
//   * BLOCKED_BY_ACT with a rule assigned to it, either by the registry or because a rule in the package
//     cites the same article. This is the defect release 1.1.1 removed: a threshold written for a duty whose
//     governing act did not exist, shipped to every new deployment and producing PASS/FAIL verdicts with no
//     legal basis. The gate makes that mistake impossible to repeat quietly.
//   * BLOCKED_BY_ACT that no longer names a pending act. When the act is adopted the status is stale and the
//     obligation has to be re-classified, not left blocked.
//   * A rule that is no longer a draft on an article whose act is still pending.
//   * A rule whose input no runtime code computes, when the obligation names it under computedInputs. Such a
//     rule exists but can only ever answer UNKNOWN, which is not coverage.
//   * A status that has fallen behind the code: NOT_COVERED although everything it asks for exists now, or
//     PARTIAL with nothing present (or with nothing left missing). Drift in either direction is a finding.
//   * COVERED is measured existence only. It says nothing about regulatory review, which each rule carries in
//     its own lifecycleStatus and reviewerStatus (`--verbose` prints how many rules are still drafts).
//   * An obligation without a status or a rationale, a different number of obligations than the registry
//     declares, and a schema that cannot be read (a parser that sees nothing would make every NOT_COVERED
//     claim pass trivially).
//
// The schema is read from the migration files themselves, not from a database, so the gate runs without
// PostgreSQL. The reader understands CREATE TABLE, ALTER TABLE ... ADD / DROP / RENAME COLUMN, RENAME TO and
// DROP TABLE, and it ignores comments, string literals and dollar-quoted bodies. DDL that only runs inside a
// procedural block (a DO block or a function body) cannot be evaluated statically, so it is reported as a
// schema anomaly and fails the gate instead of being silently assumed.
//
// Article matching between a rule and an obligation is by article number only. That is deliberately coarse:
// a rule citing Article 12 is held against every Article 12 obligation, including one that is not blocked.
// It errs towards refusing, which is the safe direction for a gate whose job is to stop unsupported rules.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

// Every shipped rule package, not one named file. A package added later is subject to the same refusals;
// reading only the demonstration package would leave a hole exactly where a new threshold would be written.
export function defaultRulePackagePaths() {
  const directory = join(ROOT, 'docs', 'examples');
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => /rule-package\.json$/u.test(name))
    .sort()
    .map((name) => join(directory, name));
}

export const DEFAULT_PATHS = Object.freeze({
  registry: join(ROOT, 'scripts', 'validation', 'ppwr-obligations.json'),
  migrations: join(ROOT, 'packages', 'database', 'migrations'),
  rulePackages: defaultRulePackagePaths(),
});

export const REGISTRY_SCHEMA_VERSION = 'ppwr-obligations-1';
export const STATUSES = Object.freeze(['COVERED', 'PARTIAL', 'NOT_COVERED', 'BLOCKED_BY_ACT', 'OUT_OF_SCOPE_CODE']);
const STATUSES_WITHOUT_REQUIREMENTS = new Set(['BLOCKED_BY_ACT', 'OUT_OF_SCOPE_CODE']);

// Who a duty binds. A closed vocabulary, so a typo cannot create a party nobody filters on.
export const PARTIES = Object.freeze([
  'producer',
  'importer',
  'distributor',
  'supplier',
  'filler',
  'authorised_representative',
  'fulfilment_service_provider',
  'online_platform',
  'producer_responsibility_organisation',
  'member_state',
]);

const MIN_RATIONALE_LENGTH = 40;
const ID_PATTERN = /^PPWR-OBL-\d{2}$/u;
const ACT_ID_PATTERN = /^ACT-[A-Z0-9-]+$/u;
const TABLE_OR_COLUMN_PATTERN = /^[a-z][a-z0-9_]*$/u;
const EVIDENCE_TYPE_PATTERN = /^[A-Z][A-Z0-9_]*$/u;
const RULE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._-]*$/u;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const INPUT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]*$/u;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

function isIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

// ---------------------------------------------------------------------------------------------------
// 1. Reading the schema from migration text

// One pass over the SQL that removes everything that can hide or fake a statement: comments, string
// literals and dollar-quoted bodies. Without it a comment that says "ADD COLUMN" would add a column, and a
// literal containing a semicolon would split a statement in two. The bodies are returned separately because
// DDL inside them is a blind spot the caller must report rather than ignore.
export function stripSql(sql, { keepStrings = false } = {}) {
  let code = '';
  const bodies = [];
  const length = sql.length;
  let index = 0;
  while (index < length) {
    const char = sql[index];
    const next = sql[index + 1];
    if (char === '-' && next === '-') {
      while (index < length && sql[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      let depth = 1;
      index += 2;
      while (index < length && depth > 0) {
        if (sql[index] === '/' && sql[index + 1] === '*') {
          depth += 1;
          index += 2;
        } else if (sql[index] === '*' && sql[index + 1] === '/') {
          depth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      code += ' ';
      continue;
    }
    if (char === "'") {
      const start = index;
      index += 1;
      while (index < length) {
        if (sql[index] === "'") {
          if (sql[index + 1] === "'") {
            index += 2;
            continue;
          }
          break;
        }
        index += 1;
      }
      index += 1;
      code += keepStrings ? sql.slice(start, index) : "''";
      continue;
    }
    if (char === '"') {
      const end = sql.indexOf('"', index + 1);
      if (end === -1) throw new Error('unterminated quoted identifier');
      code += sql.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    if (char === '$') {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/u.exec(sql.slice(index, index + 64));
      if (tag) {
        const end = sql.indexOf(tag[0], index + tag[0].length);
        if (end === -1) throw new Error(`unterminated dollar-quoted body ${tag[0]}`);
        bodies.push(sql.slice(index + tag[0].length, end));
        code += ' $$ ';
        index = end + tag[0].length;
        continue;
      }
    }
    code += char;
    index += 1;
  }
  return { code, bodies };
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function matchingParenthesis(text, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

const IDENT = '(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)';
const QUALIFIED = `${IDENT}(?:\\s*\\.\\s*${IDENT})?`;
const CONSTRAINT_WORDS = new Set(['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK', 'EXCLUDE', 'LIKE']);

function normaliseIdentifier(token) {
  const trimmed = token.trim();
  return trimmed.startsWith('"') ? trimmed.slice(1, -1) : trimmed.toLowerCase();
}

// `public.packaging` and `packaging` are the same table here; the last segment is the name.
function normaliseTable(token) {
  const segments = token.split('.').map((segment) => segment.trim());
  return normaliseIdentifier(segments[segments.length - 1]);
}

function columnNameOfDefinition(definition) {
  const match = new RegExp(`^(${IDENT})`, 'u').exec(definition);
  if (!match) return null;
  const raw = match[1];
  if (!raw.startsWith('"') && CONSTRAINT_WORDS.has(raw.toUpperCase())) return null;
  return normaliseIdentifier(raw);
}

// Turns one statement into the schema effects it has, or none. Pure; the caller applies the effects.
// `anywhere` is for statements found inside procedural bodies, where the DDL keyword is not at the start
// (`IF ... THEN ALTER TABLE ...`).
export function statementEffects(statement, { anywhere = false } = {}) {
  let text = statement.replace(/\s+/gu, ' ').trim();
  if (anywhere) {
    const found = /\b(?:CREATE (?:UNLOGGED )?TABLE|ALTER TABLE|DROP TABLE)\b/iu.exec(text);
    if (!found) return [];
    text = text.slice(found.index);
  }
  const effects = [];

  const create = new RegExp(`^CREATE (?:UNLOGGED )?TABLE (?:IF NOT EXISTS )?(${QUALIFIED})\\s*\\(`, 'iu').exec(text);
  if (create) {
    const table = normaliseTable(create[1]);
    const open = text.indexOf('(', create[0].length - 1);
    const close = matchingParenthesis(text, open);
    const body = close === -1 ? text.slice(open + 1) : text.slice(open + 1, close);
    const columns = splitTopLevel(body).map(columnNameOfDefinition).filter(Boolean);
    effects.push({ type: 'createTable', table, columns });
    return effects;
  }

  const drop = new RegExp(`^DROP TABLE (?:IF EXISTS )?(.+?)(?: CASCADE| RESTRICT)?$`, 'iu').exec(text);
  if (drop) {
    for (const name of splitTopLevel(drop[1])) effects.push({ type: 'dropTable', table: normaliseTable(name) });
    return effects;
  }

  const alter = new RegExp(`^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(${QUALIFIED}) (.+)$`, 'iu').exec(text);
  if (!alter) return effects;
  const table = normaliseTable(alter[1]);
  for (const action of splitTopLevel(alter[2])) {
    const renameTable = new RegExp(`^RENAME TO (${IDENT})$`, 'iu').exec(action);
    if (renameTable) {
      effects.push({ type: 'renameTable', table, to: normaliseIdentifier(renameTable[1]) });
      continue;
    }
    const renameColumn = new RegExp(`^RENAME (COLUMN )?(${IDENT}) TO (${IDENT})$`, 'iu').exec(action);
    if (renameColumn) {
      if (!renameColumn[1] && normaliseIdentifier(renameColumn[2]) === 'constraint') continue;
      effects.push({ type: 'renameColumn', table, from: normaliseIdentifier(renameColumn[2]), to: normaliseIdentifier(renameColumn[3]) });
      continue;
    }
    const dropColumn = new RegExp(`^DROP COLUMN (?:IF EXISTS )?(${IDENT})`, 'iu').exec(action);
    if (dropColumn) {
      effects.push({ type: 'dropColumn', table, column: normaliseIdentifier(dropColumn[1]) });
      continue;
    }
    const addColumn = new RegExp(`^ADD (COLUMN )?(?:IF NOT EXISTS )?(${IDENT})`, 'iu').exec(action);
    if (addColumn) {
      const raw = addColumn[2];
      if (!addColumn[1] && !raw.startsWith('"') && CONSTRAINT_WORDS.has(raw.toUpperCase())) continue;
      effects.push({ type: 'addColumn', table, column: normaliseIdentifier(raw) });
    }
  }
  return effects;
}

// Applies every migration, in file-name order, to an empty schema. `files` is `[{ name, sql }]`.
export function buildSchema(files) {
  const tables = new Map();
  const anomalies = [];
  const ordered = [...files].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  const apply = (effect, file) => {
    switch (effect.type) {
      case 'createTable': {
        const columns = new Map(effect.columns.map((name) => [name, file]));
        tables.set(effect.table, { createdBy: file, columns });
        break;
      }
      case 'dropTable':
        tables.delete(effect.table);
        break;
      case 'renameTable': {
        const entry = tables.get(effect.table);
        if (!entry) {
          anomalies.push(`${file}: RENAME of table "${effect.table}", which no earlier migration creates`);
          break;
        }
        tables.delete(effect.table);
        tables.set(effect.to, entry);
        break;
      }
      case 'addColumn': {
        const entry = tables.get(effect.table);
        if (!entry) {
          anomalies.push(`${file}: ADD COLUMN "${effect.column}" on table "${effect.table}", which no earlier migration creates`);
          break;
        }
        if (!entry.columns.has(effect.column)) entry.columns.set(effect.column, file);
        break;
      }
      case 'dropColumn': {
        const entry = tables.get(effect.table);
        if (!entry) {
          anomalies.push(`${file}: DROP COLUMN "${effect.column}" on table "${effect.table}", which no earlier migration creates`);
          break;
        }
        entry.columns.delete(effect.column);
        break;
      }
      case 'renameColumn': {
        const entry = tables.get(effect.table);
        if (!entry || !entry.columns.has(effect.from)) {
          anomalies.push(`${file}: RENAME COLUMN "${effect.from}" on table "${effect.table}", which is not in the schema built so far`);
          break;
        }
        entry.columns.delete(effect.from);
        entry.columns.set(effect.to, file);
        break;
      }
      default:
        break;
    }
  };

  for (const file of ordered) {
    let stripped;
    try {
      stripped = stripSql(file.sql);
    } catch (error) {
      anomalies.push(`${file.name}: cannot be read (${error.message})`);
      continue;
    }
    for (const statement of stripped.code.split(';')) {
      for (const effect of statementEffects(statement)) apply(effect, file.name);
    }
    // DDL inside a DO block or a function body may or may not run, and an EXECUTE builds its text at
    // runtime. Neither can be evaluated here. The tree's present DO blocks only change ownership, grants and
    // row-level security, which is not schema this gate measures; anything that creates, drops or renames a
    // table or column in there has to be reported, because the schema view would otherwise be wrong without
    // saying so.
    for (const body of stripped.bodies) {
      let inner;
      try {
        inner = stripSql(body, { keepStrings: true });
      } catch (error) {
        anomalies.push(`${file.name}: a procedural body cannot be read (${error.message})`);
        continue;
      }
      const dynamic = /\bEXECUTE\b[^;]*?\b(?:ADD\s+COLUMN|DROP\s+COLUMN|RENAME\s+(?:COLUMN|TO)\b|CREATE\s+(?:UNLOGGED\s+)?TABLE|DROP\s+TABLE)/iu.test(inner.code);
      if (dynamic) anomalies.push(`${file.name}: dynamic DDL (EXECUTE) that changes tables or columns inside a procedural block`);
      const plain = stripSql(body);
      for (const statement of plain.code.split(';')) {
        const effects = statementEffects(statement, { anywhere: true });
        for (const effect of effects) {
          anomalies.push(`${file.name}: ${effect.type} on "${effect.table}" inside a procedural block cannot be evaluated statically`);
        }
      }
    }
  }
  return { tables, anomalies };
}

export function readMigrationFiles(directory) {
  if (!existsSync(directory)) throw new Error(`migrations directory not found: ${directory}`);
  const names = readdirSync(directory).filter((name) => name.endsWith('.sql')).sort();
  return names.map((name) => ({ name, sql: readFileSync(join(directory, name), 'utf8') }));
}

// ---------------------------------------------------------------------------------------------------
// 2. Reading the rule package

function articleNumbersOf(text) {
  if (typeof text !== 'string') return [];
  const numbers = new Set();
  for (const match of text.matchAll(/\bArt(?:icles?|s?\.)?\s+(\d{1,2})\b/giu)) numbers.add(Number(match[1]));
  return [...numbers];
}

// Accepts one package object or an array of them.
export function indexRulePackage(rulePackage) {
  const versions = [];
  const byId = new Map();
  const packages = Array.isArray(rulePackage) ? rulePackage : [rulePackage];
  const rules = packages.flatMap((entry) => (isPlainObject(entry) && Array.isArray(entry.rules) ? entry.rules : []));
  for (const rule of rules) {
    if (!isPlainObject(rule) || !isNonEmptyString(rule.ruleId)) continue;
    const entry = {
      ruleId: rule.ruleId,
      version: rule.version ?? null,
      articles: articleNumbersOf(rule.legalBasis?.article),
      lifecycleStatus: rule.lifecycleStatus ?? null,
      reviewerStatus: rule.reviewerStatus ?? null,
      requiredEvidence: new Set(Array.isArray(rule.requiredEvidence) ? rule.requiredEvidence : []),
    };
    versions.push(entry);
    const merged = byId.get(rule.ruleId) ?? { ruleId: rule.ruleId, requiredEvidence: new Set() };
    for (const type of entry.requiredEvidence) merged.requiredEvidence.add(type);
    byId.set(rule.ruleId, merged);
  }
  return { versions, byId };
}

// ---------------------------------------------------------------------------------------------------
// 3. Measuring one obligation

// Reads the `required` block, reporting what is malformed. Returns a normalised shape even for a broken
// block so the rest of the evaluation can proceed and report everything in one pass.
function normaliseRequired(required, id, add) {
  const normalised = { schema: [], evidenceTypes: [], ruleIds: [], computedInputs: [], engineCapabilities: [] };
  if (required === undefined || required === null) return { block: normalised, declared: false };
  if (!isPlainObject(required)) {
    add('INVALID_REQUIREMENTS', id, 'coverage.required must be an object with schema, evidenceTypes, ruleIds, computedInputs and engineCapabilities');
    return { block: normalised, declared: true };
  }
  if (required.schema !== undefined) {
    if (!Array.isArray(required.schema)) add('INVALID_REQUIREMENTS', id, 'coverage.required.schema must be an array');
    else {
      for (const entry of required.schema) {
        if (!isPlainObject(entry) || !TABLE_OR_COLUMN_PATTERN.test(entry.table ?? '')) {
          add('INVALID_REQUIREMENTS', id, `schema requirement needs a snake_case "table": ${JSON.stringify(entry)}`);
          continue;
        }
        const columns = entry.columns === undefined ? [] : entry.columns;
        if (!Array.isArray(columns) || columns.some((column) => !TABLE_OR_COLUMN_PATTERN.test(column ?? ''))) {
          add('INVALID_REQUIREMENTS', id, `schema requirement for "${entry.table}" has an invalid column list`);
          continue;
        }
        // `note` is carried through because a table that no migration creates has to say so in words. See
        // the UNDECLARED_FUTURE_TABLE finding below for why.
        normalised.schema.push({ table: entry.table, columns, note: typeof entry.note === 'string' ? entry.note : null });
      }
    }
  }
  for (const [key, pattern, label] of [
    ['evidenceTypes', EVIDENCE_TYPE_PATTERN, 'evidence type'],
    ['ruleIds', RULE_ID_PATTERN, 'rule id'],
    ['computedInputs', INPUT_NAME_PATTERN, 'computed input name'],
    ['engineCapabilities', INPUT_NAME_PATTERN, 'engine capability name'],
  ]) {
    if (required[key] === undefined) continue;
    if (!Array.isArray(required[key])) {
      add('INVALID_REQUIREMENTS', id, `coverage.required.${key} must be an array`);
      continue;
    }
    for (const value of required[key]) {
      if (typeof value !== 'string' || !pattern.test(value)) add('INVALID_REQUIREMENTS', id, `invalid ${label}: ${JSON.stringify(value)}`);
      else normalised[key].push(value);
    }
  }
  return { block: normalised, declared: true };
}

// What exists and what does not, element by element. A schema entry with columns is judged by its columns
// (a table that exists says nothing about a column that does not); one without columns is a table-level
// requirement. An evidence type counts only if a rule in the package demands it, and when the obligation
// names rules the type has to be demanded by one of those rules, so the evidence is tied to the duty.
export function measureRequirements(block, schema, rules, sources) {
  const elements = [];
  for (const entry of block.schema) {
    const table = schema.tables.get(entry.table);
    if (entry.columns.length === 0) elements.push({ kind: 'table', name: entry.table, present: Boolean(table) });
    for (const column of entry.columns) {
      elements.push({ kind: 'column', name: `${entry.table}.${column}`, present: Boolean(table && table.columns.has(column)) });
    }
  }
  for (const ruleId of block.ruleIds) elements.push({ kind: 'rule', name: ruleId, present: rules.byId.has(ruleId) });
  const scope = block.ruleIds.length > 0 ? block.ruleIds.filter((ruleId) => rules.byId.has(ruleId)) : [...rules.byId.keys()];
  for (const type of block.evidenceTypes) {
    const present = scope.some((ruleId) => rules.byId.get(ruleId).requiredEvidence.has(type));
    elements.push({ kind: 'evidence_type', name: type, present });
  }
  // A rule that exists but whose input no code computes can only ever answer UNKNOWN, so it is not coverage.
  // Without a source index the input cannot be shown to exist, which is the failing answer.
  for (const input of block.computedInputs) {
    elements.push({ kind: 'computed_input', name: input, present: Boolean(sources && sources.has(input)) });
  }
  // An obligation can be held open by something the engine cannot do, which is none of the kinds above. The
  // first case was Article 5(5): the data, the rules and the computed inputs were all in place, and what was
  // missing was the ability to scope a rule to food-contact packaging, because applicability carries no
  // conditions on inputs. Without this kind the gate saw "every named element exists" and demanded COVERED
  // for an obligation whose rules answer UNKNOWN wherever the limit does not apply - the gate's vocabulary
  // forced a false claim rather than catching one. A capability is present when its name occurs as a whole
  // word in the code that runs, measured by the same source index as a computed input.
  for (const capability of block.engineCapabilities) {
    elements.push({ kind: 'engine_capability', name: capability, present: Boolean(sources && sources.has(capability)) });
  }
  return elements;
}

const codeFor = (kind) => ({ column: 'SCHEMA', table: 'SCHEMA', rule: 'RULE', evidence_type: 'EVIDENCE_TYPE', computed_input: 'COMPUTED_INPUT', engine_capability: 'ENGINE_CAPABILITY' })[kind];

// ---------------------------------------------------------------------------------------------------
// 4. The evaluation

export function evaluateCoverage({ registry, schema, rulePackage, sources }) {
  const findings = [];
  const add = (code, id, message) => findings.push({ code, id, message });
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const measurements = [];

  for (const anomaly of schema.anomalies) add('SCHEMA_ANOMALY', null, anomaly);
  if (schema.tables.size === 0) add('SCHEMA_EMPTY', null, 'no table was read from the migrations; a gate that sees no schema would pass every NOT_COVERED claim');

  const rules = indexRulePackage(rulePackage);
  if (rules.versions.length === 0) add('RULE_PACKAGE_EMPTY', null, 'the rule package has no readable rule; coverage by rule cannot be measured');

  if (!isPlainObject(registry) || !Array.isArray(registry.obligations)) {
    add('REGISTRY_INVALID', null, 'the registry must be an object with an "obligations" array');
    return { findings, counts, measurements, total: 0 };
  }
  if (registry.schemaVersion !== REGISTRY_SCHEMA_VERSION) {
    add('REGISTRY_INVALID', null, `schemaVersion must be "${REGISTRY_SCHEMA_VERSION}", found ${JSON.stringify(registry.schemaVersion)}`);
  }
  for (const key of ['measuredOn', 'actStatusAsOf']) {
    if (!isIsoDate(registry[key])) add('REGISTRY_INVALID', null, `${key} must be an ISO date (YYYY-MM-DD)`);
  }
  if (!Number.isInteger(registry.expectedObligationCount) || registry.expectedObligationCount < 1) {
    add('REGISTRY_INVALID', null, 'expectedObligationCount must be a positive integer');
  } else if (registry.obligations.length !== registry.expectedObligationCount) {
    add('OBLIGATION_COUNT_MISMATCH', null, `the registry declares ${registry.expectedObligationCount} obligations and lists ${registry.obligations.length}; an obligation removed from the list is an obligation no longer measured`);
  }

  // The acts the obligations depend on, kept once so that adopting an act is one edit, not one per duty.
  const acts = new Map();
  const actList = Array.isArray(registry.commissionActs) ? registry.commissionActs : [];
  if (!Array.isArray(registry.commissionActs)) add('REGISTRY_INVALID', null, 'commissionActs must be an array');
  for (const act of actList) {
    if (!isPlainObject(act) || !ACT_ID_PATTERN.test(act.id ?? '')) {
      add('ACT_INVALID', null, `a commission act needs an id like ACT-IMPL-44-14: ${JSON.stringify(act)}`);
      continue;
    }
    if (acts.has(act.id)) add('ACT_INVALID', act.id, 'duplicate act id');
    if (!isNonEmptyString(act.name) || !isNonEmptyString(act.provision)) add('ACT_INVALID', act.id, 'name and provision are required');
    if (typeof act.adopted !== 'boolean') add('ACT_INVALID', act.id, '"adopted" must be true or false; an unknown status is not a status');
    if (act.dueDate !== null && !isIsoDate(act.dueDate)) add('ACT_INVALID', act.id, 'dueDate must be an ISO date or null');
    acts.set(act.id, act);
  }

  registry.obligations.forEach((obligation, index) => {
    const expectedId = `PPWR-OBL-${String(index + 1).padStart(2, '0')}`;
    const id = isPlainObject(obligation) && typeof obligation.id === 'string' ? obligation.id : `obligation[${index}]`;
    if (!isPlainObject(obligation)) {
      add('OBLIGATION_INVALID', id, 'an obligation must be an object');
      return;
    }
    if (!ID_PATTERN.test(obligation.id ?? '') || obligation.id !== expectedId) {
      add('OBLIGATION_ID_SEQUENCE', id, `expected id ${expectedId} at position ${index + 1}; ids are contiguous and never renumbered`);
    }

    // Identity of the duty.
    if (!isNonEmptyString(obligation.article)) add('OBLIGATION_INVALID', id, 'article is required');
    const numbers = obligation.articleNumbers;
    if (!Array.isArray(numbers) || numbers.length === 0 || numbers.some((value) => !Number.isInteger(value) || value < 1 || value > 71)) {
      add('OBLIGATION_INVALID', id, 'articleNumbers must be a non-empty array of integers between 1 and 71');
    } else if (isNonEmptyString(obligation.article)) {
      for (const value of numbers) {
        if (!new RegExp(`\\b${value}\\b`, 'u').test(obligation.article)) add('OBLIGATION_INVALID', id, `articleNumbers lists ${value}, which "${obligation.article}" does not mention`);
      }
    }
    if (!isNonEmptyString(obligation.description)) add('OBLIGATION_INVALID', id, 'description is required');
    if (!Array.isArray(obligation.obligedParties) || obligation.obligedParties.length === 0 || obligation.obligedParties.some((party) => !PARTIES.includes(party))) {
      add('OBLIGATION_INVALID', id, `obligedParties must be a non-empty subset of: ${PARTIES.join(', ')}`);
    }
    if (obligation.applicableFrom !== null && !isIsoDate(obligation.applicableFrom)) add('OBLIGATION_INVALID', id, 'applicableFrom must be an ISO date or null');
    if (!isNonEmptyString(obligation.applicabilityNote)) add('OBLIGATION_INVALID', id, 'applicabilityNote is required, also when applicableFrom is null (it says why)');

    // Commission acts the duty depends on.
    const links = Array.isArray(obligation.commissionActs) ? obligation.commissionActs : null;
    if (links === null) add('OBLIGATION_INVALID', id, 'commissionActs must be an array (empty when the duty depends on no act)');
    const pendingBlocking = [];
    for (const link of links ?? []) {
      const act = isPlainObject(link) ? acts.get(link.id) : undefined;
      if (!act) {
        add('ACT_UNKNOWN', id, `refers to commission act ${JSON.stringify(isPlainObject(link) ? link.id : link)}, which commissionActs does not define`);
        continue;
      }
      if (typeof link.blocksOperationalisation !== 'boolean') add('OBLIGATION_INVALID', id, `link to ${act.id} needs "blocksOperationalisation": true or false`);
      if (act.adopted === false && link.blocksOperationalisation === true) pendingBlocking.push(act);
    }

    // Status and rationale: the two things every obligation must have.
    const coverage = isPlainObject(obligation.coverage) ? obligation.coverage : {};
    const status = coverage.status;
    if (status === undefined || status === null || status === '') add('MISSING_STATUS', id, 'the obligation has no coverage status');
    else if (!STATUSES.includes(status)) add('INVALID_STATUS', id, `unknown status ${JSON.stringify(status)}; allowed: ${STATUSES.join(', ')}`);
    else counts[status] += 1;
    if (!isNonEmptyString(coverage.rationale)) add('MISSING_RATIONALE', id, 'the obligation has no rationale for its status');
    else if (coverage.rationale.trim().length < MIN_RATIONALE_LENGTH) add('MISSING_RATIONALE', id, `the rationale is shorter than ${MIN_RATIONALE_LENGTH} characters and cannot say why the status holds`);
    if (!STATUSES.includes(status)) return;

    const { block, declared } = normaliseRequired(coverage.required, id, add);
    const named = block.schema.length + block.evidenceTypes.length + block.ruleIds.length + block.computedInputs.length + block.engineCapabilities.length;
    const obligationArticles = Array.isArray(numbers) ? numbers.filter((value) => Number.isInteger(value)) : [];
    const citingRules = rules.versions.filter((rule) => rule.articles.some((article) => obligationArticles.includes(article)));

    if (STATUSES_WITHOUT_REQUIREMENTS.has(status)) {
      if (block.ruleIds.length > 0) {
        add(status === 'BLOCKED_BY_ACT' ? 'BLOCKED_BY_ACT_HAS_RULE' : 'OUT_OF_SCOPE_HAS_RULE', id, `${status} but the registry assigns rules to it: ${block.ruleIds.join(', ')}`);
      }
      if (named - block.ruleIds.length > 0) {
        add('REQUIREMENTS_NOT_ALLOWED', id, `${status} takes no schema or evidence requirements; they would describe coverage that the status denies`);
      }
      if (status === 'BLOCKED_BY_ACT') {
        for (const rule of citingRules) {
          add('BLOCKED_BY_ACT_HAS_RULE', id, `rule ${rule.ruleId} v${rule.version} cites Article ${obligationArticles.filter((value) => rule.articles.includes(value)).join(', ')}, which this BLOCKED_BY_ACT obligation depends on; a rule here is a threshold written without the act that governs it`);
        }
        if (pendingBlocking.length === 0) {
          add('BLOCKED_WITHOUT_PENDING_ACT', id, 'BLOCKED_BY_ACT requires at least one linked act that is not adopted and blocks operationalisation; the act may have been adopted, in which case the status is stale');
        }
      }
      measurements.push({ id, status, elements: [], pendingActs: pendingBlocking.map((act) => act.id) });
      return;
    }

    // COVERED, PARTIAL, NOT_COVERED: the coverage has to be named, and it is measured.
    if (!declared || named === 0) {
      add(status === 'COVERED' ? 'COVERED_WITHOUT_REQUIREMENTS' : 'MISSING_REQUIREMENTS', id, `${status} names no schema, evidence type or rule; an empty list cannot be falsified, and a NOT_COVERED claim needs a definition of done`);
    }
    const elements = measureRequirements(block, schema, rules, sources);
    const present = elements.filter((element) => element.present);
    const missing = elements.filter((element) => !element.present);

    // A table that no migration creates is either a definition of done or a name that has gone stale, and
    // nothing in the measurement tells the two apart: a PARTIAL status allows missing elements, so a table
    // built under a different name sits there passing the gate for as long as nobody re-reads the entry.
    // That is how this register came to name corrective_actions while migration 052 built the same register
    // as corrective_measures, and declarations_of_conformity while migration 049 built the EU declaration
    // as eu_declarations_of_conformity: the claim was false for two days and the gate was green throughout.
    // Requiring the entry to say in words that the table does not exist yet does not catch a wrong name by
    // itself, but it puts every such name in front of whoever next changes the register, and it makes the
    // omission - an entry that quietly assumes a table - the thing that fails.
    // Only for the statuses that allow a missing element: under COVERED the missing table is already a
    // finding of its own, and saying it twice would make the output longer without saying anything more.
    for (const entry of status === 'COVERED' ? [] : block.schema) {
      if (schema.tables.has(entry.table) || entry.note) continue;
      add(
        'UNDECLARED_FUTURE_TABLE',
        id,
        `no migration creates table "${entry.table}" and the requirement does not say so; a table that does not exist yet needs a "note" stating that it is a definition of done, otherwise a name that has gone stale is indistinguishable from one that is still planned`
      );
    }
    measurements.push({ id, status, elements, pendingActs: pendingBlocking.map((act) => act.id) });

    if (status === 'COVERED') {
      for (const element of missing) {
        add(`COVERED_WITHOUT_${codeFor(element.kind)}`, id, `COVERED but ${element.kind.replace('_', ' ')} "${element.name}" does not exist`);
      }
      if (pendingBlocking.length > 0) {
        add('COVERED_WHILE_ACT_PENDING', id, `COVERED while ${pendingBlocking.map((act) => act.id).join(', ')} is not adopted; full coverage of a duty whose method does not exist is not a measurable state`);
      }
    } else if (elements.length > 0) {
      if (status === 'PARTIAL' && present.length === 0) {
        add('PARTIAL_WITHOUT_PRESENT_ELEMENT', id, 'PARTIAL but none of the named elements exists; nothing backs the claim, so the status is NOT_COVERED');
      }
      // With a blocking act pending, "everything named exists" is still partial: what is missing is the act,
      // which is not an element anyone can add.
      if (status === 'PARTIAL' && missing.length === 0 && pendingBlocking.length === 0) {
        add('PARTIAL_BUT_REQUIREMENTS_MET', id, 'PARTIAL but every named element exists and no blocking act is pending; either the status is COVERED or the missing part is not named');
      }
      if (status === 'NOT_COVERED' && missing.length === 0) {
        add('NOT_COVERED_BUT_REQUIREMENTS_MET', id, 'NOT_COVERED but every named element exists now; the status is stale and has to be re-classified');
      }
    }

    // A duty whose act is pending may carry a rule only as a draft.
    if ((status === 'PARTIAL' || status === 'NOT_COVERED') && pendingBlocking.length > 0) {
      for (const rule of citingRules) {
        if (rule.lifecycleStatus !== 'draft' && rule.lifecycleStatus !== 'withdrawn') {
          add('RULE_APPROVED_WHILE_ACT_PENDING', id, `rule ${rule.ruleId} v${rule.version} has lifecycle status ${JSON.stringify(rule.lifecycleStatus)} while ${pendingBlocking.map((act) => act.id).join(', ')} is not adopted; only draft or withdrawn is allowed until the act exists`);
        }
      }
    }
  });

  return { findings, counts, measurements, total: registry.obligations.length };
}

// ---------------------------------------------------------------------------------------------------
// 4b. The runtime source index

// Whether a name occurs as a whole word in the code that runs: `apps/*/src` and `packages/*/src`. Tests,
// documents and rule packages are not the code that runs, so a name that only the tests or the package
// mention is not computed by anything. Deliberately a word match and not a call graph: it shows that a
// derived input is produced somewhere, which is the question; it cannot show that it is produced correctly.
export function buildSourceIndex(files) {
  const text = files.map((file) => file.text).join('\n');
  const cache = new Map();
  return {
    fileCount: files.length,
    has(name) {
      if (typeof name !== 'string' || !INPUT_NAME_PATTERN.test(name)) return false;
      if (!cache.has(name)) cache.set(name, new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`, 'u').test(text));
      return cache.get(name);
    },
  };
}

export function readRuntimeSources(root) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'test' || entry.name === 'tests') continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:mjs|js|cjs)$/u.test(entry.name) && !/\.test\.(?:mjs|js|cjs)$/u.test(entry.name)) files.push({ path: full, text: readFileSync(full, 'utf8') });
    }
  };
  for (const group of ['apps', 'packages']) {
    const base = join(root, group);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const src = join(base, entry.name, 'src');
      if (entry.isDirectory() && existsSync(src)) walk(src);
    }
  }
  return files;
}

// ---------------------------------------------------------------------------------------------------
// 5. Input and output

export function loadInputs(paths = DEFAULT_PATHS) {
  const readJson = (file, label) => {
    if (!existsSync(file)) throw new Error(`${label} not found: ${file}`);
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`${label} is not valid JSON (${file}): ${error.message}`);
    }
  };
  const registry = readJson(paths.registry, 'registry');
  const packagePaths = paths.rulePackages ?? (paths.rulePackage ? [paths.rulePackage] : []);
  if (packagePaths.length === 0) throw new Error('no rule package found; expected docs/examples/*rule-package.json or --rule-package <file>');
  const rulePackage = packagePaths.map((file) => readJson(file, 'rule package'));
  const files = readMigrationFiles(paths.migrations);
  const sources = buildSourceIndex(readRuntimeSources(paths.root ?? ROOT));
  return { registry, rulePackage, schema: buildSchema(files), sources, migrationCount: files.length };
}

export function summaryLine(result) {
  const { counts, total } = result;
  return `PPWR_COVERAGE_PASS obligations=${total} covered=${counts.COVERED} partial=${counts.PARTIAL} not_covered=${counts.NOT_COVERED} blocked_by_act=${counts.BLOCKED_BY_ACT} out_of_scope=${counts.OUT_OF_SCOPE_CODE}`;
}

function parseArguments(argv) {
  const options = { verbose: false, paths: { ...DEFAULT_PATHS } };
  let explicitPackages = false;
  const values = { '--registry': 'registry', '--migrations': 'migrations' };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--verbose') options.verbose = true;
    else if (argument === '--rule-package') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--rule-package needs a value');
      if (!explicitPackages) options.paths.rulePackages = [];
      explicitPackages = true;
      options.paths.rulePackages.push(resolve(value));
      index += 1;
    } else if (argument in values) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${argument} needs a value`);
      options.paths[values[argument]] = resolve(value);
      index += 1;
    } else throw new Error(`unknown argument ${argument}`);
  }
  return options;
}

function printFailure(findings) {
  console.error(`PPWR_COVERAGE_FAIL findings=${findings.length}`);
  for (const finding of findings) console.error(`  [${finding.code}]${finding.id ? ` ${finding.id}` : ''} ${finding.message}`);
}

export function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArguments(argv);
  } catch (error) {
    console.error(`PPWR_COVERAGE_USAGE ${error.message}`);
    console.error('usage: ppwr-coverage-gate.mjs [--verbose] [--registry <file>] [--migrations <dir>] [--rule-package <file>]');
    process.exitCode = 2;
    return;
  }
  let inputs;
  try {
    inputs = loadInputs(options.paths);
  } catch (error) {
    printFailure([{ code: 'INPUT_UNREADABLE', id: null, message: error.message }]);
    process.exitCode = 1;
    return;
  }
  const result = evaluateCoverage(inputs);
  if (options.verbose) {
    const packaged = indexRulePackage(inputs.rulePackage).versions;
    console.log(`registry measuredOn=${inputs.registry.measuredOn} actStatusAsOf=${inputs.registry.actStatusAsOf} migrations=${inputs.migrationCount} tables=${inputs.schema.tables.size} rules=${packaged.length} rules_draft=${packaged.filter((rule) => rule.lifecycleStatus === 'draft').length}`);
    for (const measurement of result.measurements) {
      const present = measurement.elements.filter((element) => element.present).length;
      console.log(`${measurement.id} ${measurement.status} present=${present} missing=${measurement.elements.length - present}${measurement.pendingActs.length ? ` pending_acts=${measurement.pendingActs.join(',')}` : ''}`);
    }
  }
  if (result.findings.length > 0) {
    printFailure(result.findings);
    process.exitCode = 1;
    return;
  }
  console.log(summaryLine(result));
}

// Only when run as a command, so the test file can import the evaluation without acting on this machine.
const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
