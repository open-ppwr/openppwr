// SPDX-License-Identifier: Apache-2.0
//
// PPWR coverage gate: turns "we cover obligation X" into something measured at every release.
//
// A coverage matrix kept as prose goes stale, and a register that folds several duties into one line hides the
// duty that is not built behind the one that is. Version 1 of the register had 34 lines; "Article 18" was one
// of them and was COVERED although only paragraphs 2, 3 and 7 were. Version 2 keeps one entry per duty of an
// operator (a paragraph, and a point where a paragraph carries different duties), and this script compares
// every entry with the things it speaks about: the database schema as the migrations build it, the HTTP routes
// the API mounts, the registers the web interface draws, the rules the product ships, the code that computes
// their inputs, and the test files that exercise them.
//
//   node scripts/validation/ppwr-coverage-gate.mjs             prints the coverage line; exit 1 on any finding
//   node scripts/validation/ppwr-coverage-gate.mjs --verbose   also prints what was measured per entry
//   --registry <file> --migrations <dir> --rule-package <file> (repeatable) override the default inputs
//
// The status of an entry is measured, not declared. The register states a status and the gate derives one from
// the code; a difference in either direction is a finding.
//
//   COVERED           needs all five at once: data in the schema, a mounted API route, a register in the web
//                     interface, a rule (or a stated reason why the text gives no basis for one), and a test
//                     file that names the element under test - and no stated gap. Any one missing is PARTIAL.
//   PARTIAL           at least one named element exists, and an element, a whole facet or a stated part of the
//                     duty is missing.
//   NOT_COVERED       nothing named exists. The entry carries a definition of done or a stated gap.
//   AWAITING_ACT      a Commission act that fixes the criterion or the method is not adopted. What the product
//                     records in the meantime is named and must exist.
//   OUTSIDE_SOFTWARE  the duty is discharged outside software (a payment, a physical handling, a conduct). The
//                     rationale says why. It takes no elements.
//
// Permissions, exemptions, definitions, presumptions and the duties of Member States and of the Commission are
// not duties of an operator. They are listed under "nonObligations" so that nobody can add them to the
// denominator to dilute the result or drop a duty into them to improve it without that being visible in a
// diff; they never enter a ratio.
//
// What it prints: numerator and denominator for (a) the duties that can be checked today and (b) the same
// together with the duties that wait for a Commission act. Duties outside software are counted and shown, and
// are in neither denominator. The numbers come from the derived statuses, so they describe the code and not
// the register.
//
// What it refuses, and why each refusal exists:
//
//   * A status the code does not support: COVERED with a missing element, an empty facet or a stated gap;
//     PARTIAL with nothing present or with nothing missing; NOT_COVERED with something present.
//   * A rule in a shipped package that no entry accounts for, and an entry that has neither a rule nor a reason
//     why it has none. A rule nobody placed in the register is a verdict nobody mapped to the text.
//   * A rule assigned to an entry whose provision it does not cite (article and paragraph), and a rule that
//     cites no paragraph in an article where paragraphs carry different duties, unless the register places it.
//   * A threshold written without the act that governs it. This is the defect release 1.1.1 removed, and the
//     check is by paragraph, not by article: Article 10 has a completeness rule that uses no threshold, and
//     Articles 24(4), 32 and 33 depend on no act at all, so an article-level refusal would block them for the
//     wrong reason. Where the act supplies the criterion itself, a rule on that paragraph may record facts but
//     may not compare anything with a number. Where the threshold is in the text and only the method waits,
//     the rule stays a draft and the entry quotes the threshold from the text.
//   * AWAITING_ACT without a pending act (the act may have been adopted, so the status is stale), and any other
//     status while a blocking act is pending.
//   * A route that exists as text in a module the server does not mount. A route nobody can call is not an API.
//   * A table that no migration creates and that the entry does not declare as planned, a retired identifier
//     used again, a different number of entries than the register declares, and inputs the gate cannot read
//     (a reader that sees nothing would make every NOT_COVERED claim pass trivially).
//
// What it cannot do, stated so the result is not over-read. Existence is measured, correctness is not: a rule
// that exists may still be wrong, and a test file that names a rule may test it badly. A threshold hidden in
// the code that computes an input is not visible here; only numbers in the rule itself are. Coverage describes
// the product. It says nothing about whether a user of the product complies with the Regulation, and every
// rule is a draft without legal review.
//
// The schema is read from the migration files themselves, not from a database, so the gate runs without
// PostgreSQL. The reader understands CREATE TABLE, ALTER TABLE ... ADD / DROP / RENAME COLUMN, RENAME TO and
// DROP TABLE, and it ignores comments, string literals and dollar-quoted bodies. DDL that only runs inside a
// procedural block (a DO block or a function body) cannot be evaluated statically, so it is reported as a
// schema anomaly and fails the gate instead of being silently assumed.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

// The rules the gate reads are the rules of the package a user receives: `docs/examples/ppwr-k1-rule-package-2.json`, and nothing else.
// An earlier version read every `*rule-package.json` and the fragments they were built from; a rule removed from the shipped package
// was then still found in a fragment or in a demonstration package, and the obligation it served stayed COVERED. An obligation whose
// rule is not in this file is not covered, whatever else the repository holds.
export const SHIPPED_RULE_PACKAGE = 'ppwr-k1-rule-package-2.json';
export function defaultRulePackagePaths() {
  const file = join(ROOT, 'docs', 'examples', SHIPPED_RULE_PACKAGE);
  return existsSync(file) ? [file] : [];
}

// The subject kinds a rule of format 2 may state; a rule that states none is about a packaging.
export const RULE_SUBJECT_KINDS = Object.freeze(['packaging', 'packaging_market', 'operator', 'operator_market', 'operator_market_year', 'plant_year']);
export const DEFAULT_RULE_SUBJECT = 'packaging';

export const DEFAULT_PATHS = Object.freeze({
  registry: join(ROOT, 'scripts', 'validation', 'ppwr-obligations.json'),
  migrations: join(ROOT, 'packages', 'database', 'migrations'),
  rulePackages: defaultRulePackagePaths(),
  root: ROOT,
});

export const REGISTRY_SCHEMA_VERSION = 'ppwr-obligations-2';
export const STATUSES = Object.freeze(['COVERED', 'PARTIAL', 'NOT_COVERED', 'AWAITING_ACT', 'OUTSIDE_SOFTWARE']);
export const FACETS = Object.freeze(['data', 'api', 'ui', 'rule', 'test']);

// What a pending Commission act withholds. "criterion": the act fixes the criterion, format or label itself, so
// a rule can record facts and compare nothing. "method": the threshold is in the Regulation and the act fixes
// how to calculate or when it starts, so a rule may carry the threshold as a draft. "nothing": the act gives a
// presumption or guidance and the duty stands without it.
// criterion: the act fixes the criterion, format or label itself. method: the threshold is in the text and the
// act fixes the calculation or the start of application. Both make the duty wait. part: the act supplies one
// point of a list and the rest of the duty stands, so the status is measured, but a number on that paragraph
// still has to be quoted from the text. nothing: a presumption, a report or guidance.
export const ACT_SUPPLIES = Object.freeze(['criterion', 'method', 'part', 'nothing']);
const BLOCKING_SUPPLIES = Object.freeze(['criterion', 'method']);
// Why a duty lies outside software. A closed list, so that "outside software" cannot become the place where
// an uncovered duty is put to leave the denominator.
export const OUTSIDE_REASONS = Object.freeze(['conduct', 'payment', 'physical', 'other_party']);

// Who a duty binds. A closed vocabulary, so a typo cannot create a party nobody filters on. "manufacturer" is
// the economic operator of Articles 15 to 22; "producer" is the party of extended producer responsibility
// (Article 3(1), point (15)), which may be a manufacturer, an importer or a distributor. Version 1 used
// "producer" for both.
export const ADDRESSEES = Object.freeze([
  'manufacturer',
  'importer',
  'distributor',
  'final_distributor',
  'supplier',
  'authorised_representative',
  'fulfilment_service_provider',
  'online_platform',
  'economic_operator',
  'economic_operator_filling_packaging',
  'economic_operator_using_packaging',
  'economic_operator_offering_refill',
  'producer',
  'epr_authorised_representative',
  'producer_responsibility_organisation',
  're_use_system_operator',
  'waste_management_operator',
  'member_state',
  'commission',
]);
const PUBLIC_ADDRESSEES = new Set(['member_state', 'commission']);

// Why an entry is not a duty of an operator. Closed, for the same reason as the addressees.
export const NON_OBLIGATION_KINDS = Object.freeze([
  'permission',
  'exemption',
  'definition',
  'presumption',
  'general_clause',
  'duty_of_member_state',
  'duty_of_commission',
  'duty_under_other_law',
]);

const MIN_RATIONALE_LENGTH = 40;
const OBLIGATION_ID_PATTERN = /^PPWR-A(\d{2})-[A-Z0-9]+(?:-[A-Z0-9]+)*$/u;
const NON_OBLIGATION_ID_PATTERN = /^PPWR-N-A(\d{2})-[A-Z0-9]+(?:-[A-Z0-9]+)*$/u;
const RETIRED_ID_PATTERN = /^PPWR-OBL-\d{2}$/u;
const ACT_ID_PATTERN = /^ACT-[A-Z0-9-]+$/u;
const TABLE_OR_COLUMN_PATTERN = /^[a-z][a-z0-9_]*$/u;
const EVIDENCE_TYPE_PATTERN = /^[A-Z][A-Z0-9_]*$/u;
const RULE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._-]*$/u;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const INPUT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]*$/u;
const ROUTE_PATTERN = /^\/v2(?:\/(?::[A-Za-z][A-Za-z0-9]*|[a-z0-9][a-z0-9.-]*))+$/u;
const UI_REGISTER_PATTERN = /^[a-z][a-z0-9-]*$/u;
const TEST_FILE_PATTERN = /^(?:apps|packages|scripts)\/[A-Za-z0-9._/-]+\.(?:test|spec)\.(?:mjs|js|cjs)$/u;
const PARAGRAPH_PATTERN = /^\d{1,2}$/u;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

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
// 2. Reading the rule packages

function articleNumbersOf(text) {
  if (typeof text !== 'string') return [];
  const numbers = new Set();
  for (const match of text.matchAll(/\bArt(?:icles?|s?\.)?\s+(\d{1,2})\b/giu)) numbers.add(Number(match[1]));
  return [...numbers];
}

// The paragraph numbers a rule's legal basis names: "5(a)" -> 5; "1 and 4, Annex V" -> 1, 4; "2(a) to (d)" -> 2;
// "1 to 3" -> 1, 2, 3; "first paragraph, point (a)" -> none (an article without numbered paragraphs). A number
// that belongs to an annex is not a paragraph.
export function paragraphNumbersOf(text) {
  if (typeof text !== 'string') return [];
  const cleaned = text.replace(/\bAnnex(?:es)?\s+[IVXLC]+\b/giu, ' ').replace(/\bpoints?\s+\d+/giu, ' ');
  const numbers = new Set();
  for (const match of cleaned.matchAll(/(?<![A-Za-z0-9(])(\d{1,2})(?:\s+to\s+(\d{1,2})(?![A-Za-z0-9]))?(?![A-Za-z0-9])/gu)) {
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    for (let value = from; value <= to && value <= 99; value += 1) numbers.add(String(value));
  }
  return [...numbers];
}

function compareVersions(left, right) {
  const parts = (value) => String(value ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

// A number a rule compares an input with. Zero is not a threshold: "count greater than 0" and "count equals 0"
// record that something exists. Any other number is a limit somebody chose, and the question the gate asks is
// where it came from.
function numericThresholdsOf(rule) {
  const found = [];
  for (const check of Array.isArray(rule.checks) ? rule.checks : []) {
    if (isPlainObject(check) && typeof check.value === 'number' && check.value !== 0) found.push(`${check.operator ?? '?'} ${check.value}`);
  }
  return found;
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
      paragraphs: paragraphNumbersOf(rule.legalBasis?.paragraph),
      lifecycleStatus: rule.lifecycleStatus ?? null,
      reviewerStatus: rule.reviewerStatus ?? null,
      subjectKind: typeof rule.subjectKind === 'string' ? rule.subjectKind : DEFAULT_RULE_SUBJECT,
      requiredEvidence: new Set(Array.isArray(rule.requiredEvidence) ? rule.requiredEvidence : []),
      derivedInputs: (Array.isArray(rule.requiredInputs) ? rule.requiredInputs : [])
        .filter((name) => typeof name === 'string' && (name.startsWith('derived.') || name.startsWith('subject.')))
        .map((name) => name.slice(name.indexOf('.') + 1)),
      thresholds: numericThresholdsOf(rule),
    };
    versions.push(entry);
    const merged = byId.get(rule.ruleId) ?? { ruleId: rule.ruleId, requiredEvidence: new Set(), articles: new Set(), paragraphs: new Set(), versions: [], subjectKinds: new Set(), latest: null };
    for (const type of entry.requiredEvidence) merged.requiredEvidence.add(type);
    for (const article of entry.articles) merged.articles.add(article);
    for (const paragraph of entry.paragraphs) merged.paragraphs.add(paragraph);
    merged.versions.push(entry);
    merged.subjectKinds.add(entry.subjectKind);
    if (merged.latest === null || compareVersions(entry.version, merged.latest.version) >= 0) merged.latest = entry;
    byId.set(rule.ruleId, merged);
  }
  return { versions, byId };
}

// ---------------------------------------------------------------------------------------------------
// 3. Reading the code: runtime sources, mounted routes, interface registers, test files

// Whether a name occurs as a whole word in the code that runs: `apps/*/src` and `packages/*/src`. Tests,
// documents and rule packages are not the code that runs, so a name that only the tests or the package
// mention is not computed by anything. Deliberately a word match and not a call graph: it shows that a
// derived input is produced somewhere, which is the question; it cannot show that it is produced correctly.
export function buildSourceIndex(files) {
  const text = files.map((file) => file.text).join('\n');
  const cache = new Map();
  // A name may be composed: `derived.prefix${part}Suffix` with the part as a string literal in the same file (a loop over
  // a list of parts). Both halves are required, as for routes: the template alone would accept any name between its ends.
  const composed = (name) => files.some((file) => [...file.text.matchAll(/`derived\.([A-Za-z0-9_]*)\$\{[A-Za-z0-9_$.]+\}([A-Za-z0-9_]*)`/gu)].some(([, prefix, suffix]) => {
    if (prefix.length + suffix.length === 0 || name.length <= prefix.length + suffix.length || !name.startsWith(prefix) || !name.endsWith(suffix)) return false;
    const part = name.slice(prefix.length, name.length - suffix.length);
    return [`'${part}'`, `"${part}"`].some((literal) => file.text.includes(literal));
  }));
  return {
    fileCount: files.length,
    has(name) {
      if (typeof name !== 'string' || !INPUT_NAME_PATTERN.test(name)) return false;
      if (!cache.has(name)) cache.set(name, new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`, 'u').test(text) || composed(name));
      return cache.get(name);
    },
  };
}

function walkSources(directory, files) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'test' || entry.name === 'tests') continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) walkSources(full, files);
    else if (/\.(?:mjs|js|cjs|jsx)$/u.test(entry.name) && !/\.test\.(?:mjs|js|cjs)$/u.test(entry.name)) files.push({ path: full, text: readFileSync(full, 'utf8') });
  }
}

export function readRuntimeSources(root) {
  const files = [];
  for (const group of ['apps', 'packages']) {
    const base = join(root, group);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const src = join(base, entry.name, 'src');
      if (entry.isDirectory() && existsSync(src)) walkSources(src, files);
    }
  }
  return files;
}

export function readSourceDirectory(directory) {
  const files = [];
  if (existsSync(directory)) walkSources(directory, files);
  return files;
}

// The files that decide what the server mounts. A route written in a module that none of them names is text.
const WIRING_FILES = new Set(['app.mjs', 'server.mjs', 'route-modules.mjs']);

// Which route templates the API serves. `files` is `[{ path, text }]` for `apps/api/src`.
//
// A route is found in one of two shapes, because the code writes it in two: as a whole literal
// ('/v1/packaging/:id/statements'), or as a template with the last segment interpolated
// (`/v1/packaging/:id/${path}`) next to the segment as a literal ('epr-status') in the same file.
// Either way the file has to be mounted: it is `app.mjs`, or a function it exports is named in a wiring file.
// A module that was written and never added to the list of mounted modules passed every test of its own and
// served nothing; the mounted check is what turns that from a silent state into a finding.
export function buildRouteIndex(files) {
  const entries = files.map((file) => ({ name: basename(file.path), text: file.text }));
  const wiring = entries.filter((entry) => WIRING_FILES.has(entry.name));
  const exportsOf = (entry) => [...entry.text.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gu)].map((match) => match[1]);
  const names = (entry, name) => new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(name)}(?![A-Za-z0-9_$])`, 'u').test(entry.text);
  const isMounted = (entry) => {
    if (entry.name === 'app.mjs') return true;
    const exported = [...entry.text.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gu)].map((match) => match[1]);
    return exported.some((name) => wiring.some((file) => file !== entry && new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(name)}(?![A-Za-z0-9_$])`, 'u').test(file.text)));
  };
  const declares = (entry, template) => {
    if ([`'${template}'`, `"${template}"`, `\`${template}\``].some((literal) => entry.text.includes(literal))) return true;
    const cut = template.lastIndexOf('/');
    const prefix = template.slice(0, cut);
    const segment = template.slice(cut + 1);
    if (segment.startsWith(':') || prefix.length < 4) return false;
    if (!entry.text.includes(`\`${prefix}/\${`)) return false;
    if ([`'${segment}'`, `"${segment}"`].some((literal) => entry.text.includes(literal))) return true;
    // The list of segments may live in another module: `{ path: 'segment', ... }` in a file one of whose
    // exports the file with the template names (it imports the list and loops over it).
    const listed = new RegExp(`(?<![A-Za-z0-9_$])path:\\s*['"]${escapeRegExp(segment)}['"]`, 'u');
    return entries.some((other) => other !== entry && listed.test(other.text) && exportsOf(other).some((name) => names(entry, name)));
  };
  const cache = new Map();
  const look = (template) => {
    if (typeof template !== 'string' || !ROUTE_PATTERN.test(template)) return { present: false, detail: 'not a route template' };
    if (!cache.has(template)) {
      const declaring = entries.filter((entry) => declares(entry, template));
      const mounted = declaring.filter(isMounted);
      let detail = 'no module declares it';
      if (mounted.length > 0) detail = `mounted from ${mounted[0].name}`;
      else if (declaring.length > 0) detail = `declared in ${declaring.map((entry) => entry.name).join(', ')}, which the server does not mount`;
      cache.set(template, { present: mounted.length > 0, detail });
    }
    return cache.get(template);
  };
  return { fileCount: files.length, has: (template) => look(template).present, detail: (template) => look(template).detail };
}

// Which registers the web interface draws. A register is an entry with `id: '<name>'` in the code of
// `apps/web/src`; the interface renders registers from such descriptions, so the description is the screen.
export function buildUiIndex(files) {
  const text = files.map((file) => file.text).join('\n');
  const cache = new Map();
  return {
    fileCount: files.length,
    has(id) {
      if (typeof id !== 'string' || !UI_REGISTER_PATTERN.test(id)) return false;
      if (!cache.has(id)) cache.set(id, new RegExp(`(?<![A-Za-z0-9_$])id:\\s*['"]${escapeRegExp(id)}['"]`, 'u').test(text));
      return cache.get(id);
    },
  };
}

// Whether a test file exists and names what it is said to test. `read(relativePath)` returns the text of the
// file or null. The file has to be a test file by its name and has to contain every string in `mentions`; an
// entry cannot point at a file that happens to exist, it has to point at one that speaks about the element.
// This shows that a test addresses the duty. It cannot show that the test is a good one.
export function buildTestIndex(read) {
  const cache = new Map();
  const textOf = (file) => {
    if (!cache.has(file)) cache.set(file, read(file));
    return cache.get(file);
  };
  return {
    has(file, mentions) {
      if (typeof file !== 'string' || !TEST_FILE_PATTERN.test(file) || file.includes('..')) return false;
      const text = textOf(file);
      if (typeof text !== 'string') return false;
      return (Array.isArray(mentions) ? mentions : []).every((mention) => typeof mention === 'string' && mention.length > 0 && text.includes(mention));
    },
  };
}

export function fileReader(root) {
  return (relative) => {
    if (isAbsolute(relative)) return null;
    const full = join(root, relative);
    if (!resolve(full).startsWith(resolve(root)) || !existsSync(full)) return null;
    return readFileSync(full, 'utf8');
  };
}

// ---------------------------------------------------------------------------------------------------
// 4. Measuring one entry

const EMPTY_REQUIRED = () => ({ schema: [], apiRoutes: [], uiRegisters: [], ruleIds: [], computedInputs: [], evidenceTypes: [], tests: [] });

// Reads the `required` block, reporting what is malformed. Returns a normalised shape even for a broken
// block so the rest of the evaluation can proceed and report everything in one pass.
function normaliseRequired(required, id, add) {
  const normalised = EMPTY_REQUIRED();
  if (required === undefined || required === null) return { block: normalised, declared: false };
  if (!isPlainObject(required)) {
    add('INVALID_REQUIREMENTS', id, '"required" must be an object with schema, apiRoutes, uiRegisters, ruleIds, computedInputs, evidenceTypes and tests');
    return { block: normalised, declared: true };
  }
  for (const key of Object.keys(required)) {
    if (!(key in normalised)) add('INVALID_REQUIREMENTS', id, `unknown key "${key}" under "required"; a misspelt key would be a requirement nobody measures`);
  }
  if (required.schema !== undefined) {
    if (!Array.isArray(required.schema)) add('INVALID_REQUIREMENTS', id, 'required.schema must be an array');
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
    ['apiRoutes', ROUTE_PATTERN, 'API route template'],
    ['uiRegisters', UI_REGISTER_PATTERN, 'interface register id'],
    ['ruleIds', RULE_ID_PATTERN, 'rule id'],
    ['computedInputs', INPUT_NAME_PATTERN, 'computed input name'],
    ['evidenceTypes', EVIDENCE_TYPE_PATTERN, 'evidence type'],
  ]) {
    if (required[key] === undefined) continue;
    if (!Array.isArray(required[key])) {
      add('INVALID_REQUIREMENTS', id, `required.${key} must be an array`);
      continue;
    }
    for (const value of required[key]) {
      if (typeof value !== 'string' || !pattern.test(value)) add('INVALID_REQUIREMENTS', id, `invalid ${label}: ${JSON.stringify(value)}`);
      else normalised[key].push(value);
    }
  }
  if (required.tests !== undefined) {
    if (!Array.isArray(required.tests)) add('INVALID_REQUIREMENTS', id, 'required.tests must be an array');
    else {
      for (const entry of required.tests) {
        const mentions = isPlainObject(entry) ? entry.mentions : null;
        if (!isPlainObject(entry) || !TEST_FILE_PATTERN.test(entry.file ?? '') || !Array.isArray(mentions) || mentions.length === 0 || mentions.some((mention) => !isNonEmptyString(mention))) {
          add('INVALID_REQUIREMENTS', id, `a test requirement needs a test "file" under apps/, packages/ or scripts/ and a non-empty "mentions" list of strings the file must contain: ${JSON.stringify(entry)}`);
          continue;
        }
        normalised.tests.push({ file: entry.file, mentions });
      }
    }
  }
  return { block: normalised, declared: true };
}

const FACET_OF_KIND = Object.freeze({ table: 'data', column: 'data', route: 'api', ui_register: 'ui', rule: 'rule', rule_input: 'rule', computed_input: 'rule', evidence_type: 'rule', test: 'test' });
const CODE_OF_KIND = Object.freeze({ table: 'SCHEMA', column: 'SCHEMA', route: 'API_ROUTE', ui_register: 'UI_REGISTER', rule: 'RULE', rule_input: 'RULE_INPUT', computed_input: 'COMPUTED_INPUT', evidence_type: 'EVIDENCE_TYPE', test: 'TEST' });

// What exists and what does not, element by element. A schema entry with columns is judged by its columns
// (a table that exists says nothing about a column that does not); one without columns is a table-level
// requirement. An evidence type counts only if one of the entry's rules demands it. For every rule the entry
// names, each derived input of the rule's latest version has to be produced by the code that runs, whether
// or not the entry lists it: a rule whose input nothing computes can only ever answer UNKNOWN.
export function measureRequirements(block, indexes) {
  const { schema, rules, sources, routes, ui, tests } = indexes;
  const elements = [];
  const push = (kind, name, present, detail = null) => elements.push({ kind, facet: FACET_OF_KIND[kind], name, present: Boolean(present), detail });
  for (const entry of block.schema) {
    const table = schema.tables.get(entry.table);
    if (entry.columns.length === 0) push('table', entry.table, table);
    for (const column of entry.columns) push('column', `${entry.table}.${column}`, table && table.columns.has(column));
  }
  for (const route of block.apiRoutes) push('route', route, routes && routes.has(route), routes ? routes.detail(route) : 'no route index');
  for (const id of block.uiRegisters) push('ui_register', id, ui && ui.has(id));
  const automatic = new Set();
  for (const ruleId of block.ruleIds) {
    const rule = rules.byId.get(ruleId);
    push('rule', ruleId, rule);
    for (const input of rule?.latest?.derivedInputs ?? []) {
      if (automatic.has(input)) continue;
      automatic.add(input);
      push('rule_input', input, sources && sources.has(input), `derived input of ${ruleId}`);
    }
  }
  const scope = block.ruleIds.filter((ruleId) => rules.byId.has(ruleId));
  for (const type of block.evidenceTypes) push('evidence_type', type, scope.some((ruleId) => rules.byId.get(ruleId).requiredEvidence.has(type)));
  for (const input of block.computedInputs) {
    if (!automatic.has(input)) push('computed_input', input, sources && sources.has(input));
  }
  for (const test of block.tests) push('test', `${test.file} [${test.mentions.join(', ')}]`, tests && tests.has(test.file, test.mentions));
  return elements;
}

// The status the code supports. `ruleFacetWaived` is true when the entry states why the text gives no basis for
// a rule; that statement stands in for the rule facet and for nothing else.
export function deriveStatus({ elements, gaps, ruleFacetWaived }) {
  const present = elements.filter((element) => element.present);
  const missing = elements.filter((element) => !element.present);
  const emptyFacets = FACETS.filter((facet) => !(facet === 'rule' && ruleFacetWaived) && !elements.some((element) => element.facet === facet));
  let status = 'PARTIAL';
  if (present.length === 0) status = 'NOT_COVERED';
  else if (missing.length === 0 && emptyFacets.length === 0 && gaps === 0) status = 'COVERED';
  return { status, present, missing, emptyFacets };
}

// ---------------------------------------------------------------------------------------------------
// 5. The evaluation

// The subject of each rule of an entry. A rule is about a packaging unless the entry says otherwise (`ruleSubjects`: rule id -> kind), and the
// latest version of the rule in the shipped packages has to be about the subject the entry states: a rule that moved to another subject while
// the register still counts it as a rule about a packaging (or the other way round) is a verdict about something the register does not describe.
// A rule that has had versions with different subjects needs a unit test of its own that names it, because the move changes what one finding means.
function checkRuleSubjects(obligation, id, block, rules, add) {
  const stated = obligation.ruleSubjects;
  if (stated !== undefined && !isPlainObject(stated)) {
    add('RULE_SUBJECT_INVALID', id, '"ruleSubjects" must be an object that maps a rule id to a subject kind');
    return;
  }
  for (const [ruleId, kind] of Object.entries(stated ?? {})) {
    if (!RULE_SUBJECT_KINDS.includes(kind)) add('RULE_SUBJECT_INVALID', id, `ruleSubjects names the unknown kind ${JSON.stringify(kind)} for ${ruleId}; allowed: ${RULE_SUBJECT_KINDS.join(', ')}`);
    else if (kind === DEFAULT_RULE_SUBJECT) add('RULE_SUBJECT_INVALID', id, `ruleSubjects states the default kind for ${ruleId}; a rule about a packaging is not listed`);
    if (!block.ruleIds.includes(ruleId)) add('RULE_SUBJECT_STALE', id, `ruleSubjects names ${ruleId}, which the entry does not list under required.ruleIds`);
  }
  for (const ruleId of block.ruleIds) {
    const rule = rules.byId.get(ruleId);
    if (!rule) continue;
    const expected = stated?.[ruleId] ?? DEFAULT_RULE_SUBJECT;
    if (rule.latest.subjectKind !== expected) {
      add('RULE_SUBJECT_MISMATCH', id, `rule ${ruleId} is about ${rule.latest.subjectKind} in version ${rule.latest.version} and the entry counts it as about ${expected}`);
    }
    if (rule.subjectKinds.size > 1 && !block.tests.some((test) => test.mentions.includes(ruleId) && !/\.integration\.test\.mjs$/u.test(test.file))) {
      add('RULE_SUBJECT_CHANGE_WITHOUT_TEST', id, `rule ${ruleId} changed its subject between versions (${[...rule.subjectKinds].sort().join(', ')}) and the entry names no unit test that mentions it`);
    }
  }
}

function readProvision(provision, id, add) {
  if (!isPlainObject(provision) || !Number.isInteger(provision.article) || provision.article < 1 || provision.article > 71) {
    add('ENTRY_INVALID', id, 'provision.article must be an integer between 1 and 71');
    return null;
  }
  const paragraphs = provision.paragraphs;
  if (!Array.isArray(paragraphs) || paragraphs.some((value) => typeof value !== 'string' || !PARAGRAPH_PATTERN.test(value))) {
    add('ENTRY_INVALID', id, 'provision.paragraphs must be an array of paragraph numbers as strings (empty for an article without numbered paragraphs)');
    return null;
  }
  if (!isNonEmptyString(provision.citation) || !new RegExp(`\\b${provision.article}\\b`, 'u').test(provision.citation)) {
    add('ENTRY_INVALID', id, `provision.citation is required and has to name Article ${provision.article}`);
  } else {
    for (const paragraph of paragraphs) {
      if (!provision.citation.includes(`${provision.article}(${paragraph})`)) add('ENTRY_INVALID', id, `provision.paragraphs lists ${paragraph}, which the citation "${provision.citation}" does not name as ${provision.article}(${paragraph})`);
    }
  }
  return { article: provision.article, paragraphs };
}

// A rule touches a provision when it cites the same article and, where both name paragraphs, at least one
// common paragraph. A rule without a paragraph is held against every paragraph of the article: coarse, and it
// errs towards refusing, which is the safe direction for a check whose job is to stop unsupported rules.
function ruleTouches(ruleParagraphs, ruleArticles, provision) {
  if (!ruleArticles.has(provision.article)) return false;
  if (provision.paragraphs.length === 0 || ruleParagraphs.size === 0) return true;
  return provision.paragraphs.some((paragraph) => ruleParagraphs.has(paragraph));
}

export function evaluateCoverage({ registry, schema, rulePackage, sources, routes, ui, tests }) {
  const findings = [];
  const add = (code, id, message) => findings.push({ code, id, message });
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const measured = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const measurements = [];
  const empty = () => ({ findings, counts, measured, measurements, total: 0, nonObligations: 0, coverage: coverageOf(measured) });

  for (const anomaly of schema.anomalies) add('SCHEMA_ANOMALY', null, anomaly);
  if (schema.tables.size === 0) add('SCHEMA_EMPTY', null, 'no table was read from the migrations; a gate that sees no schema would pass every NOT_COVERED claim');
  if (!routes || routes.fileCount === 0) add('ROUTE_INDEX_EMPTY', null, 'no API source was read; without it no route can be shown to exist and every entry would lose its API facet for the wrong reason');
  if (!ui || ui.fileCount === 0) add('UI_INDEX_EMPTY', null, 'no web interface source was read; without it no register can be shown to exist');
  if (!sources || sources.fileCount === 0) add('SOURCE_INDEX_EMPTY', null, 'no runtime source was read; without it no rule input can be shown to be computed');

  const rules = indexRulePackage(rulePackage);
  if (rules.versions.length === 0) add('RULE_PACKAGE_EMPTY', null, 'the rule package has no readable rule; coverage by rule cannot be measured');

  if (!isPlainObject(registry) || !Array.isArray(registry.obligations) || !Array.isArray(registry.nonObligations)) {
    add('REGISTRY_INVALID', null, 'the registry must be an object with an "obligations" array and a "nonObligations" array');
    return empty();
  }
  if (registry.schemaVersion !== REGISTRY_SCHEMA_VERSION) {
    add('REGISTRY_INVALID', null, `schemaVersion must be "${REGISTRY_SCHEMA_VERSION}", found ${JSON.stringify(registry.schemaVersion)}`);
  }
  for (const key of ['measuredOn', 'actStatusAsOf']) {
    if (!isIsoDate(registry[key])) add('REGISTRY_INVALID', null, `${key} must be an ISO date (YYYY-MM-DD)`);
  }
  if (!isNonEmptyString(registry.measuredAtCommit)) add('REGISTRY_INVALID', null, 'measuredAtCommit must name the commit the statuses were measured on');
  const expected = isPlainObject(registry.expectedCounts) ? registry.expectedCounts : {};
  for (const [key, list] of [['obligations', registry.obligations], ['nonObligations', registry.nonObligations]]) {
    if (!Number.isInteger(expected[key]) || expected[key] < 1) add('REGISTRY_INVALID', null, `expectedCounts.${key} must be a positive integer`);
    else if (list.length !== expected[key]) add('COUNT_MISMATCH', null, `the registry declares ${expected[key]} ${key} and lists ${list.length}; an entry removed from the list is an entry no longer measured, and a duty moved to the non-obligations changes the denominator`);
  }

  // The acts the entries depend on, kept once so that adopting an act is one edit, not one per duty.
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

  // Rules that cite no paragraph are placed by the register, in the open, instead of being matched to
  // whatever paragraph happens to suit.
  const placements = new Map();
  for (const placement of Array.isArray(registry.rulePlacement) ? registry.rulePlacement : []) {
    if (!isPlainObject(placement) || !isNonEmptyString(placement.ruleId) || !Number.isInteger(placement.article) || !Array.isArray(placement.paragraphs) || placement.paragraphs.some((value) => typeof value !== 'string' || !PARAGRAPH_PATTERN.test(value)) || !isNonEmptyString(placement.reason)) {
      add('REGISTRY_INVALID', null, `a rulePlacement needs ruleId, article, paragraphs and reason: ${JSON.stringify(placement)}`);
      continue;
    }
    if (!rules.byId.has(placement.ruleId)) add('RULE_PLACEMENT_STALE', placement.ruleId, 'rulePlacement names a rule that no shipped package contains');
    else if (rules.byId.get(placement.ruleId).paragraphs.size > 0) add('RULE_PLACEMENT_STALE', placement.ruleId, 'rulePlacement names a rule whose legal basis states a paragraph itself; the rule decides, the placement is only for rules that state none');
    placements.set(placement.ruleId, placement);
  }
  const outside = new Map();
  for (const entry of Array.isArray(registry.rulesOutsideRegister) ? registry.rulesOutsideRegister : []) {
    if (!isPlainObject(entry) || !isNonEmptyString(entry.ruleId) || !isNonEmptyString(entry.reason) || entry.reason.trim().length < MIN_RATIONALE_LENGTH) {
      add('REGISTRY_INVALID', null, `a rulesOutsideRegister entry needs ruleId and a reason of at least ${MIN_RATIONALE_LENGTH} characters: ${JSON.stringify(entry)}`);
      continue;
    }
    if (!rules.byId.has(entry.ruleId)) add('RULE_PLACEMENT_STALE', entry.ruleId, 'rulesOutsideRegister names a rule that no shipped package contains');
    outside.set(entry.ruleId, entry);
  }
  const effective = (ruleId) => {
    const rule = rules.byId.get(ruleId);
    const placement = placements.get(ruleId);
    if (rule.paragraphs.size === 0 && placement) return { articles: new Set([placement.article]), paragraphs: new Set(placement.paragraphs), placed: true };
    return { articles: rule.articles, paragraphs: rule.paragraphs, placed: false };
  };

  // Identifiers of version 1 are retired, never reassigned. Each names the entries that replaced it.
  const retired = new Map();
  if (!Array.isArray(registry.retiredIds)) add('REGISTRY_INVALID', null, 'retiredIds must be an array');
  for (const entry of Array.isArray(registry.retiredIds) ? registry.retiredIds : []) {
    if (!isPlainObject(entry) || !RETIRED_ID_PATTERN.test(entry.id ?? '') || !Array.isArray(entry.replacedBy) || entry.replacedBy.length === 0) {
      add('RETIRED_ID_INVALID', null, `a retired id needs the form PPWR-OBL-nn and a non-empty "replacedBy": ${JSON.stringify(entry)}`);
      continue;
    }
    if (retired.has(entry.id)) add('RETIRED_ID_INVALID', entry.id, 'duplicate retired id');
    retired.set(entry.id, new Set(entry.replacedBy));
  }
  if (Number.isInteger(expected.retiredIds) && retired.size !== expected.retiredIds) {
    add('COUNT_MISMATCH', null, `the registry declares ${expected.retiredIds} retired ids and lists ${retired.size}; a retired id that disappears can be handed out again`);
  } else if (!Number.isInteger(expected.retiredIds)) add('REGISTRY_INVALID', null, 'expectedCounts.retiredIds must be an integer');

  const seenIds = new Set();
  const assignedRules = new Map();
  const entryProvisions = [];
  const formerOf = new Map();

  // Identity checks shared by duties and non-duties.
  const readIdentity = (entry, index, kind, pattern) => {
    const id = isPlainObject(entry) && typeof entry.id === 'string' ? entry.id : `${kind}[${index}]`;
    if (!isPlainObject(entry)) {
      add('ENTRY_INVALID', id, 'an entry must be an object');
      return { id, ok: false };
    }
    const match = pattern.exec(entry.id ?? '');
    if (RETIRED_ID_PATTERN.test(entry.id ?? '')) add('ID_INVALID', id, 'identifiers of the form PPWR-OBL-nn belong to version 1 of the register and are retired; they are never assigned again, to the same content or to another');
    else if (!match) add('ID_INVALID', id, `id does not have the form ${pattern.source}`);
    if (seenIds.has(entry.id)) add('ID_INVALID', id, 'duplicate id');
    seenIds.add(entry.id);
    const provision = readProvision(entry.provision, id, add);
    if (match && provision && Number(match[1]) !== provision.article) add('ID_INVALID', id, `the id names Article ${Number(match[1])} and the provision names Article ${provision.article}`);
    if (!isNonEmptyString(entry.summary)) add('ENTRY_INVALID', id, 'summary is required');
    if (!isNonEmptyString(entry.productDoes)) add('ENTRY_INVALID', id, 'productDoes is required: what the product records and checks for this provision, or that it does nothing');
    if (entry.formerId !== null && entry.formerId !== undefined) {
      if (!retired.has(entry.formerId)) add('FORMER_ID_INCONSISTENT', id, `formerId ${JSON.stringify(entry.formerId)} is not a retired id of version 1`);
      else if (!retired.get(entry.formerId).has(entry.id)) add('FORMER_ID_INCONSISTENT', id, `formerId is ${entry.formerId}, but retiredIds does not list this entry among its replacements`);
      formerOf.set(entry.id, entry.formerId);
    } else if (entry.formerId === undefined) add('ENTRY_INVALID', id, 'formerId is required (null when version 1 had no entry for this provision)');
    return { id, ok: true, provision };
  };

  const noteRules = (id, provision, ruleIds, entryKind) => {
    for (const ruleId of ruleIds) {
      const list = assignedRules.get(ruleId) ?? [];
      list.push({ id, provision, entryKind });
      assignedRules.set(ruleId, list);
      const rule = rules.byId.get(ruleId);
      if (!rule || !provision) continue;
      const basis = effective(ruleId);
      if (rule.paragraphs.size === 0 && provision.paragraphs.length > 0 && !basis.placed) {
        add('RULE_WITHOUT_PARAGRAPH', id, `rule ${ruleId} cites Article ${[...rule.articles].join(', ')} without a paragraph, and this entry is a single paragraph of it; the register has to place the rule under "rulePlacement" with the reason`);
      } else if (!ruleTouches(basis.paragraphs, basis.articles, provision)) {
        add('RULE_PROVISION_MISMATCH', id, `rule ${ruleId} cites Article ${[...basis.articles].join(', ')}${basis.paragraphs.size ? `(${[...basis.paragraphs].join(', ')})` : ''}, which is not the provision of this entry; a rule belongs to the entry whose text it reads`);
      }
    }
  };

  registry.obligations.forEach((obligation, index) => {
    const { id, ok, provision } = readIdentity(obligation, index, 'obligation', OBLIGATION_ID_PATTERN);
    if (!ok) return;

    const addressees = obligation.addressees;
    if (!Array.isArray(addressees) || addressees.length === 0 || addressees.some((party) => !ADDRESSEES.includes(party))) {
      add('ENTRY_INVALID', id, `addressees must be a non-empty subset of: ${ADDRESSEES.join(', ')}`);
    } else if (addressees.every((party) => PUBLIC_ADDRESSEES.has(party))) {
      add('NOT_AN_OPERATOR_DUTY', id, 'every addressee is a Member State or the Commission; that is not a duty of an operator and belongs under "nonObligations", outside the denominator');
    }
    if (obligation.applicableFrom !== null && !isIsoDate(obligation.applicableFrom)) add('ENTRY_INVALID', id, 'applicableFrom must be an ISO date or null');
    if (!isNonEmptyString(obligation.applicabilityNote)) add('ENTRY_INVALID', id, 'applicabilityNote is required, also when applicableFrom is null (it says why)');
    for (const key of ['exceptions', 'gaps', 'limits']) {
      if (!Array.isArray(obligation[key]) || obligation[key].some((value) => !isNonEmptyString(value))) add('ENTRY_INVALID', id, `${key} must be an array of non-empty strings (empty when there are none)`);
    }
    const gaps = Array.isArray(obligation.gaps) ? obligation.gaps.filter(isNonEmptyString).length : 0;

    // Commission acts the duty depends on, and what each of them withholds.
    const links = Array.isArray(obligation.actDependency) ? obligation.actDependency : null;
    if (links === null) add('ENTRY_INVALID', id, 'actDependency must be an array (empty when the duty depends on no act)');
    const pending = [];
    const partPending = [];
    for (const link of links ?? []) {
      const act = isPlainObject(link) ? acts.get(link.id) : undefined;
      if (!act) {
        add('ACT_UNKNOWN', id, `refers to commission act ${JSON.stringify(isPlainObject(link) ? link.id : link)}, which commissionActs does not define`);
        continue;
      }
      if (!ACT_SUPPLIES.includes(link.supplies)) {
        add('ENTRY_INVALID', id, `link to ${act.id} needs "supplies": one of ${ACT_SUPPLIES.join(', ')}`);
        continue;
      }
      if (act.adopted === false && BLOCKING_SUPPLIES.includes(link.supplies)) pending.push({ id: act.id, supplies: link.supplies });
      if (act.adopted === false && link.supplies === 'part') partPending.push({ id: act.id, supplies: link.supplies });
    }

    // Status and rationale: the two things every entry must have.
    const status = obligation.status;
    if (status === undefined || status === null || status === '') add('MISSING_STATUS', id, 'the entry has no status');
    else if (!STATUSES.includes(status)) add('INVALID_STATUS', id, `unknown status ${JSON.stringify(status)}; allowed: ${STATUSES.join(', ')}`);
    else counts[status] += 1;
    if (!isNonEmptyString(obligation.rationale)) add('MISSING_RATIONALE', id, 'the entry has no rationale for its status');
    else if (obligation.rationale.trim().length < MIN_RATIONALE_LENGTH) add('MISSING_RATIONALE', id, `the rationale is shorter than ${MIN_RATIONALE_LENGTH} characters and cannot say why the status holds`);

    const { block, declared } = normaliseRequired(obligation.required, id, add);
    const named = block.schema.length + block.apiRoutes.length + block.uiRegisters.length + block.ruleIds.length + block.computedInputs.length + block.evidenceTypes.length + block.tests.length;
    if (provision) entryProvisions.push({ id, provision, status, pending, partPending, siblings: Array.isArray(obligation.rulesOfOtherSubparagraphs) ? obligation.rulesOfOtherSubparagraphs : [], ruleIds: new Set(block.ruleIds), thresholdInText: obligation.thresholdInText });
    noteRules(id, provision, block.ruleIds, 'obligation');
    checkRuleSubjects(obligation, id, block, rules, add);

    // A rule, or the reason there is none. Not both: a reason for the absence of a rule next to a rule is a
    // sentence that has stopped being true.
    const reason = obligation.noRuleReason;
    const hasReason = isNonEmptyString(reason) && reason.trim().length >= MIN_RATIONALE_LENGTH;
    if (reason !== null && reason !== undefined && !hasReason) add('ENTRY_INVALID', id, `noRuleReason must be null or at least ${MIN_RATIONALE_LENGTH} characters`);
    if (STATUSES.includes(status) && status !== 'OUTSIDE_SOFTWARE') {
      // A missing rule that the entry itself states as a gap is a measured shortfall (the status cannot be COVERED),
      // not an unexplained one.
      const statedGaps = Array.isArray(obligation.gaps) ? obligation.gaps.filter(isNonEmptyString).length : 0;
      if (block.ruleIds.length === 0 && !hasReason && statedGaps === 0) add('OBLIGATION_WITHOUT_RULE_OR_REASON', id, 'the entry names no rule, states no gap and gives no reason why the text offers no basis for one (a permission, a fact, a conduct, a criterion that waits for an act); one of the two is required');
      if (block.ruleIds.length > 0 && hasReason) add('RULE_AND_NO_RULE_REASON', id, `the entry names rules (${block.ruleIds.join(', ')}) and also explains why it has none; one of the two statements is stale`);
    }
    if (!STATUSES.includes(status)) return;

    if (status === 'OUTSIDE_SOFTWARE') {
      if (!OUTSIDE_REASONS.includes(obligation.outsideReason)) add('OUTSIDE_SOFTWARE_WITHOUT_REASON', id, `OUTSIDE_SOFTWARE needs "outsideReason": one of ${OUTSIDE_REASONS.join(', ')}; a duty the product could record and does not is NOT_COVERED, not outside software`);
      if (named > 0) add('OUTSIDE_SOFTWARE_HAS_REQUIREMENTS', id, 'OUTSIDE_SOFTWARE takes no elements; naming a table, a route or a rule describes coverage that the status denies, so the status is PARTIAL or the elements belong elsewhere');
      measured.OUTSIDE_SOFTWARE += 1;
      measurements.push({ id, status, measuredStatus: 'OUTSIDE_SOFTWARE', elements: [], emptyFacets: [], pendingActs: pending.map((link) => link.id) });
      return;
    }

    const elements = measureRequirements(block, { schema, rules, sources, routes, ui, tests });
    const derived = deriveStatus({ elements, gaps, ruleFacetWaived: hasReason && block.ruleIds.length === 0 });
    const measuredStatus = pending.length > 0 ? 'AWAITING_ACT' : derived.status;
    measured[measuredStatus] += 1;
    measurements.push({ id, status, measuredStatus, elements, emptyFacets: derived.emptyFacets, pendingActs: pending.map((link) => link.id) });

    // A table that no migration creates is either a definition of done or a name that has gone stale, and
    // nothing in the measurement tells the two apart: a PARTIAL status allows missing elements, so a table
    // built under a different name sits there passing the gate for as long as nobody re-reads the entry.
    // That is how version 1 came to name corrective_actions while migration 052 built the same register as
    // corrective_measures. Requiring the entry to say in words that the table does not exist yet puts every
    // such name in front of whoever next changes the register.
    for (const entry of status === 'COVERED' ? [] : block.schema) {
      if (schema.tables.has(entry.table) || entry.note) continue;
      add('UNDECLARED_FUTURE_TABLE', id, `no migration creates table "${entry.table}" and the requirement does not say so; a table that does not exist yet needs a "note" stating that it is a definition of done, otherwise a name that has gone stale is indistinguishable from one that is still planned`);
    }

    if (status === 'AWAITING_ACT') {
      if (pending.length === 0) add('AWAITING_ACT_WITHOUT_PENDING_ACT', id, 'AWAITING_ACT requires at least one linked act that is not adopted and supplies the criterion or the method; the act may have been adopted, in which case the status is stale');
      for (const element of derived.missing) add('AWAITING_ACT_ELEMENT_MISSING', id, `the entry says the product records ${element.kind.replace('_', ' ')} "${element.name}" while the act is awaited, and it does not exist${element.detail ? ` (${element.detail})` : ''}`);
      return;
    }
    if (pending.length > 0) {
      add('STATUS_IGNORES_PENDING_ACT', id, `${status} while ${pending.map((link) => link.id).join(', ')} is not adopted; a duty whose criterion or method does not exist yet cannot be ${status === 'COVERED' ? 'covered' : 'judged'} today, so the status is AWAITING_ACT with what is recorded in the meantime`);
      return;
    }

    if (status === 'COVERED') {
      for (const element of derived.missing) add(`COVERED_WITHOUT_${CODE_OF_KIND[element.kind]}`, id, `COVERED but ${element.kind.replace('_', ' ')} "${element.name}" does not exist${element.detail ? ` (${element.detail})` : ''}`);
      for (const facet of derived.emptyFacets) add('COVERED_WITHOUT_FACET', id, `COVERED but the entry names nothing for "${facet}"; COVERED needs data, an API route, an interface register, a rule (or the reason there is none) and a test, all at once`);
      if (gaps > 0) add('COVERED_WITH_GAPS', id, `COVERED but the entry states ${gaps} part(s) of the duty the product does not do; that is PARTIAL`);
    } else if (status === 'PARTIAL') {
      if (derived.present.length === 0) add('PARTIAL_WITHOUT_PRESENT_ELEMENT', id, 'PARTIAL but none of the named elements exists; nothing backs the claim, so the status is NOT_COVERED');
      else if (derived.status === 'COVERED') add('PARTIAL_BUT_REQUIREMENTS_MET', id, 'PARTIAL but every named element exists, all five facets are named and no gap is stated; either the status is COVERED or the missing part is not named');
    } else if (status === 'NOT_COVERED') {
      if (derived.present.length > 0) add('NOT_COVERED_BUT_ELEMENT_PRESENT', id, `NOT_COVERED but ${derived.present.map((element) => `"${element.name}"`).slice(0, 3).join(', ')} exist${derived.present.length > 3 ? ` (and ${derived.present.length - 3} more)` : ''}; the status is stale and has to be re-classified`);
      if ((!declared || named === 0) && gaps === 0) add('NOT_COVERED_WITHOUT_DEFINITION', id, 'NOT_COVERED names no element and states no gap; a claim of absence needs a definition of done or a sentence saying what is absent');
    }
  });

  registry.nonObligations.forEach((entry, index) => {
    const { id, ok, provision } = readIdentity(entry, index, 'nonObligation', NON_OBLIGATION_ID_PATTERN);
    if (!ok) return;
    if (!NON_OBLIGATION_KINDS.includes(entry.kind)) add('ENTRY_INVALID', id, `kind must be one of: ${NON_OBLIGATION_KINDS.join(', ')}`);
    if (!isNonEmptyString(entry.whyNotCounted) || entry.whyNotCounted.trim().length < MIN_RATIONALE_LENGTH) add('MISSING_RATIONALE', id, `whyNotCounted has to say, in at least ${MIN_RATIONALE_LENGTH} characters, why this is not a duty of an operator under the Regulation`);
    if (entry.status !== undefined) add('ENTRY_INVALID', id, 'a non-obligation carries no status; a status would put it one edit away from the denominator');
    const { block } = normaliseRequired(entry.required, id, add);
    noteRules(id, provision, block.ruleIds, 'nonObligation');
    const elements = measureRequirements(block, { schema, rules, sources, routes, ui, tests });
    for (const element of elements.filter((item) => !item.present)) add('NON_OBLIGATION_ELEMENT_MISSING', id, `the entry says the product has ${element.kind.replace('_', ' ')} "${element.name}", and it does not exist${element.detail ? ` (${element.detail})` : ''}`);
    measurements.push({ id, status: null, measuredStatus: null, kind: entry.kind, elements, emptyFacets: [], pendingActs: [] });
  });

  // Every retired id points at entries that exist and that point back.
  for (const [oldId, replacements] of retired) {
    for (const replacement of replacements) {
      if (!seenIds.has(replacement)) add('FORMER_ID_INCONSISTENT', oldId, `retired id is said to be replaced by ${replacement}, which the register does not contain`);
      else if (formerOf.get(replacement) !== oldId) add('FORMER_ID_INCONSISTENT', oldId, `retired id is said to be replaced by ${replacement}, whose formerId is ${JSON.stringify(formerOf.get(replacement) ?? null)}`);
    }
  }

  // Every shipped rule is accounted for, and no rule reaches into a paragraph that waits for an act unless
  // the entry of that paragraph took it in knowingly.
  for (const [ruleId, rule] of rules.byId) {
    const assigned = assignedRules.get(ruleId) ?? [];
    if (assigned.length === 0 && !outside.has(ruleId)) {
      add('RULE_WITHOUT_ENTRY', ruleId, `the shipped rule cites Article ${[...rule.articles].join(', ') || '?'} and no entry of the register names it; a rule nobody placed is a verdict nobody mapped to the text (if it implements no provision, list it under "rulesOutsideRegister" with the reason)`);
    }
    if (assigned.length > 0 && outside.has(ruleId)) add('RULE_PLACEMENT_STALE', ruleId, 'the rule is listed under "rulesOutsideRegister" and is also assigned to an entry');
    const basis = effective(ruleId);
    for (const entry of entryProvisions) {
      if (!ruleTouches(basis.paragraphs, basis.articles, entry.provision)) continue;
      if (entry.pending.length === 0) {
        // An act that supplies one point of the duty: the rule may stand, a number still needs its source in the text.
        if (entry.partPending.length === 0 || !entry.ruleIds.has(ruleId) || isNonEmptyString(entry.thresholdInText)) continue;
        for (const version of rule.versions) {
          if (version.lifecycleStatus === 'withdrawn' || version.thresholds.length === 0) continue;
          add('THRESHOLD_NOT_QUOTED', entry.id, `rule ${ruleId} v${version.version} compares an input with a number (${version.thresholds.join('; ')}) while ${entry.partPending.map((link) => link.id).join(', ')}, which supplies a part of this duty, is not adopted; the entry has to quote the number from the text of the Regulation under "thresholdInText"`);
        }
        continue;
      }
      const where = `Article ${entry.provision.article}${entry.provision.paragraphs.length ? `(${entry.provision.paragraphs.join(', ')})` : ''}`;
      const actsNamed = entry.pending.map((link) => link.id).join(', ');
      if (!entry.ruleIds.has(ruleId)) {
        // One paragraph may carry several duties (subparagraphs), of which only some wait for the act. The entry
        // that waits says in the open which rule on its paragraph belongs to a sibling entry, and the rule
        // then may not compare anything with a number: a number on this paragraph has no entry to quote it.
        const sibling = entry.siblings.find((item) => isPlainObject(item) && item.ruleId === ruleId);
        const owner = sibling ? entryProvisions.find((item) => item.id === sibling.entry) : null;
        if (sibling && owner && owner.id !== entry.id && owner.ruleIds.has(ruleId) && owner.pending.length === 0 && owner.provision.article === entry.provision.article && isNonEmptyString(sibling.reason) && sibling.reason.trim().length >= MIN_RATIONALE_LENGTH) {
          for (const version of rule.versions) {
            if (version.lifecycleStatus !== 'withdrawn' && version.thresholds.length > 0) add('THRESHOLD_WITHOUT_ACT', entry.id, `rule ${ruleId} v${version.version} compares an input with a number (${version.thresholds.join('; ')}) on ${where}, which waits for ${actsNamed}; the rule is declared as belonging to ${owner.id}, and a rule on a paragraph that waits for an act may not carry a number from there`);
          }
          continue;
        }
        add('RULE_CITES_AWAITING_PARAGRAPH', entry.id, `rule ${ruleId} cites ${where}, which waits for ${actsNamed}, and the entry does not name the rule; a rule on a paragraph that waits for an act has to be taken in by that entry, where its thresholds are checked`);
        continue;
      }
      for (const version of rule.versions) {
        if (version.lifecycleStatus === 'withdrawn') continue;
        if (version.lifecycleStatus !== 'draft') {
          add('RULE_APPROVED_WHILE_ACT_PENDING', entry.id, `rule ${ruleId} v${version.version} has lifecycle status ${JSON.stringify(version.lifecycleStatus)} while ${actsNamed} is not adopted; only draft or withdrawn is allowed until the act exists`);
        }
        if (version.thresholds.length === 0) continue;
        if (entry.pending.some((link) => link.supplies === 'criterion')) {
          add('THRESHOLD_WITHOUT_ACT', entry.id, `rule ${ruleId} v${version.version} compares an input with a number (${version.thresholds.join('; ')}) on ${where}, whose criterion is fixed by ${actsNamed}, which is not adopted; the number has no source`);
        } else if (!isNonEmptyString(entry.thresholdInText)) {
          add('THRESHOLD_NOT_QUOTED', entry.id, `rule ${ruleId} v${version.version} compares an input with a number (${version.thresholds.join('; ')}) on ${where} while ${actsNamed} is pending; the entry has to quote the threshold from the text of the Regulation under "thresholdInText"`);
        }
      }
    }
  }

  // A declaration about a rule of another subparagraph has to stay true.
  for (const entry of entryProvisions) {
    for (const sibling of entry.siblings) {
      const rule = isPlainObject(sibling) ? rules.byId.get(sibling.ruleId) : null;
      const owner = isPlainObject(sibling) ? entryProvisions.find((item) => item.id === sibling.entry) : null;
      if (!rule || !owner || !owner.ruleIds.has(sibling.ruleId) || !isNonEmptyString(sibling.reason) || sibling.reason.trim().length < MIN_RATIONALE_LENGTH || entry.pending.length === 0 || !ruleTouches(effective(sibling.ruleId).paragraphs, effective(sibling.ruleId).articles, entry.provision)) {
        add('SIBLING_RULE_INVALID', entry.id, `rulesOfOtherSubparagraphs needs a shipped rule that cites this paragraph, the entry that names it, and a reason of at least ${MIN_RATIONALE_LENGTH} characters, on an entry that waits for an act: ${JSON.stringify(sibling)}`);
      }
    }
  }

  // The covered duties, split by what the product does with them: a rule of the shipped package judges the duty, or the product only
  // records the facts for a person to assess (the entry states why no rule has a basis). A covered duty is one or the other, never
  // both, so the two lists add up to the covered count.
  const coveredIds = new Set(measurements.filter((item) => item.measuredStatus === 'COVERED').map((item) => item.id));
  const checkedByRule = [];
  const recordedWithoutRule = [];
  for (const item of registry.obligations) {
    if (!coveredIds.has(item.id)) continue;
    const judged = (item.required?.ruleIds ?? []).some((ruleId) => rules.byId.has(ruleId));
    if (judged) checkedByRule.push(item.id);
    else recordedWithoutRule.push({ id: item.id, citation: item.provision?.citation ?? null, reason: item.noRuleReason ?? null });
  }
  return { findings, counts, measured, measurements, total: registry.obligations.length, nonObligations: registry.nonObligations.length, coverage: { ...coverageOf(measured), checkedByRule, recordedWithoutRule } };
}

// Numerator and denominator, from the statuses the code supports. (a) is the duties that can be checked
// today: everything that neither waits for an act nor lies outside software. (b) adds the duties that wait
// for an act to the denominator, where they count as not covered, because for a user they are not.
export function coverageOf(measured) {
  const checkable = measured.COVERED + measured.PARTIAL + measured.NOT_COVERED;
  const ratio = (numerator, denominator) => ({ numerator, denominator, percent: denominator === 0 ? null : Math.round((numerator / denominator) * 1000) / 10 });
  return {
    checkableToday: ratio(measured.COVERED, checkable),
    includingAwaitingActs: ratio(measured.COVERED, checkable + measured.AWAITING_ACT),
    outsideSoftware: measured.OUTSIDE_SOFTWARE,
  };
}

// ---------------------------------------------------------------------------------------------------
// 6. Input and output

export function loadInputs(paths = DEFAULT_PATHS) {
  const readJson = (file, label) => {
    if (!existsSync(file)) throw new Error(`${label} not found: ${file}`);
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`${label} is not valid JSON (${file}): ${error.message}`);
    }
  };
  const root = paths.root ?? ROOT;
  const registry = readJson(paths.registry, 'registry');
  const packagePaths = paths.rulePackages ?? (paths.rulePackage ? [paths.rulePackage] : []);
  if (packagePaths.length === 0) throw new Error('no rule package found; expected docs/examples/*rule-package.json or --rule-package <file>');
  const rulePackage = packagePaths.map((file) => readJson(file, 'rule package'));
  const files = readMigrationFiles(paths.migrations);
  return {
    registry,
    rulePackage,
    schema: buildSchema(files),
    sources: buildSourceIndex(readRuntimeSources(root)),
    routes: buildRouteIndex(readSourceDirectory(join(root, 'apps', 'api', 'src'))),
    ui: buildUiIndex(readSourceDirectory(join(root, 'apps', 'web', 'src'))),
    tests: buildTestIndex(fileReader(root)),
    migrationCount: files.length,
  };
}

const showRatio = (ratio) => `${ratio.numerator}/${ratio.denominator}${ratio.percent === null ? '' : ` (${ratio.percent.toFixed(1)}%)`}`;

// The coverage as the code supports it. Printed on success and on failure alike: the percentage is a
// measurement, and a failing register does not make the measurement unavailable.
export function coverageLine(result) {
  const { measured, coverage } = result;
  const split = coverage.checkedByRule ? ` checked_by_rule=${coverage.checkedByRule.length} recorded_without_rule=${coverage.recordedWithoutRule.length}` : '';
  return `obligations=${result.total} covered=${measured.COVERED} partial=${measured.PARTIAL} not_covered=${measured.NOT_COVERED} awaiting_act=${measured.AWAITING_ACT} outside_software=${measured.OUTSIDE_SOFTWARE} non_obligations=${result.nonObligations} coverage_checkable_today=${showRatio(coverage.checkableToday)} coverage_including_awaiting_acts=${showRatio(coverage.includingAwaitingActs)}${split}`;
}

export function summaryLine(result) {
  return `PPWR_COVERAGE_PASS ${coverageLine(result)}`;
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
    const packaged = indexRulePackage(inputs.rulePackage);
    console.log(`registry measuredOn=${inputs.registry.measuredOn} measuredAtCommit=${inputs.registry.measuredAtCommit} actStatusAsOf=${inputs.registry.actStatusAsOf} migrations=${inputs.migrationCount} tables=${inputs.schema.tables.size} rules=${packaged.byId.size} rule_versions=${packaged.versions.length} rule_versions_draft=${packaged.versions.filter((rule) => rule.lifecycleStatus === 'draft').length}`);
    for (const measurement of result.measurements) {
      const present = measurement.elements.filter((element) => element.present).length;
      const missing = measurement.elements.filter((element) => !element.present);
      const label = measurement.status === null ? `(${measurement.kind})` : `${measurement.status}${measurement.measuredStatus !== measurement.status ? ` measured=${measurement.measuredStatus}` : ''}`;
      console.log(`${measurement.id} ${label} present=${present} missing=${missing.length}${measurement.emptyFacets.length ? ` empty_facets=${measurement.emptyFacets.join(',')}` : ''}${measurement.pendingActs.length ? ` pending_acts=${measurement.pendingActs.join(',')}` : ''}`);
      for (const element of missing) console.log(`    missing ${element.kind} ${element.name}${element.detail ? ` (${element.detail})` : ''}`);
    }
  }
  if (result.findings.length > 0) {
    printFailure(result.findings);
    console.error(`PPWR_COVERAGE_MEASURED ${coverageLine(result)}`);
    process.exitCode = 1;
    return;
  }
  console.log(summaryLine(result));
}

// Only when run as a command, so the test file can import the evaluation without acting on this machine.
const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
