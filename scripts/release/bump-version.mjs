// SPDX-License-Identifier: Apache-2.0
//
// Version bump — one command that moves every place declaring the release version, and a check that finds any place it missed.
//
//   node scripts/release/bump-version.mjs <new-version> [--previous-migration NNN] [--dry-run] [--root <dir>]
//   node scripts/release/bump-version.mjs --check [<new-version>] [--root <dir>]
//
// A bump is not one edit (see `scripts/validation/version-coherence-gate.mjs`): the manifests of every workspace, the lockfile,
// the Dockerfile argument, the release workflow, the deployment example, the documentation portal, the README status line, the
// installer guide and the facts of the portal in `apps/web/src/release-info.js` all name the version. This script rewrites them
// from the same definition the gate reads (`scripts/validation/version-constructs.mjs`), so the two cannot disagree about what
// a declaration is. Prose that names an older version ("since 1.4.0") is history and is never touched; only the syntactic
// forms of a deployable or publishable identity are.
//
// What it changes, and from where it takes the values:
//   - every construct of `version-constructs.mjs` in every non-exempt tracked file that names the CURRENT version (package.json
//     of the root and of every workspace, the `@openppwr/*` ranges, the Dockerfile, the release workflow, the env example,
//     DOCS_LAST_VALIDATED, the release contract, the README status line, `release-info.js` version, the guides naming archive or image);
//   - `package-lock.json`: the version of the root and of every workspace entry (parsed, rewritten, written back byte-identical
//     elsewhere; refused when the file does not survive a parse and write unchanged);
//   - `release-info.js`: `previous` becomes the old version, `previousMigration` the last migration of the old release (taken from
//     `--previous-migration`, else from "moves from `NNN`" in `docs/release/UPGRADE_NOTES_<new>.md`), `highestMigration` the highest
//     migration file; `k1PackageVersion` is not touched (the K1 package has its own version and a test compares it with the file);
//   - the version of the `/v2` contract (`CONTRACT_VERSION` in `scripts/validation/api-inventory.mjs` and `info.version` in
//     `docs/api/openapi-v2.json`) when it is `<new>-draft`: the draft becomes the release.
// It does not touch the CHANGELOG heading (the date of a release is the owner's decision), the release notes or the upgrade notes
// (they must already exist), and it never commits, tags or pushes.
//
// `--check` runs the coherence gate (every declaration, every manifest, the lockfile, residue of any other version), then the facts
// the gate does not read: `release-info.js` (`previous` is not the current version, `previousMigration` is not above `highestMigration` (equal for a release without a migration),
// `highestMigration` is the highest migration file) and the contract version (the same in the script and in the OpenAPI file, and
// not the draft of the release being checked). Exit code 1 and one line per finding when something is missed.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SEMVER_EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const RELEASE_INFO = 'apps/web/src/release-info.js';
const INVENTORY = 'scripts/validation/api-inventory.mjs';
const OPENAPI = 'docs/api/openapi-v2.json';
const LOCKFILE = 'package-lock.json';
const MIGRATIONS = 'packages/database/migrations';

function parseArguments(argv) {
  const options = { check: false, dryRun: false, root: null, previousMigration: null, version: null };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--check') options.check = true;
    else if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--root') options.root = argv[++index];
    else if (argument === '--previous-migration') options.previousMigration = argv[++index];
    else if (argument.startsWith('--')) throw new Error(`Unknown option ${argument}.`);
    else if (options.version === null) options.version = argument;
    else throw new Error(`Unexpected argument ${argument}.`);
  }
  if (options.version !== null && !SEMVER_EXACT.test(options.version)) throw new Error(`"${options.version}" is not an exact SemVer version.`);
  if (options.previousMigration !== null && !/^\d{3}$/u.test(options.previousMigration)) throw new Error('--previous-migration takes three digits, for example 097.');
  if (!options.check && options.version === null) throw new Error('Usage: bump-version.mjs <new-version> | --check [<new-version>]');
  return options;
}

export function highestMigration(root) {
  const files = readdirSync(join(root, MIGRATIONS)).filter((name) => /^\d{3}_.*\.sql$/u.test(name)).sort();
  if (files.length === 0) throw new Error(`No migration found in ${MIGRATIONS}.`);
  return files.at(-1).slice(0, 3);
}

// Replace the capture group of every match that equals `from`. Returns the new text and the number of replacements.
export function replaceCapture(text, expression, from, to) {
  expression.lastIndex = 0;
  let out = '';
  let last = 0;
  let count = 0;
  for (const match of text.matchAll(expression)) {
    if (match[1] !== from) continue;
    const offset = match.index + match[0].lastIndexOf(match[1]);
    out += text.slice(last, offset) + to;
    last = offset + match[1].length;
    count += 1;
  }
  return { text: out + text.slice(last), count };
}

async function loadShared(root) {
  const base = join(root, 'scripts', 'validation');
  const constructs = await import(pathToFileURL(join(base, 'version-constructs.mjs')).href);
  const published = await import(pathToFileURL(join(base, 'version-coherence-published.mjs')).href);
  return { ...constructs, publishedVersionsNamedInHead: published.publishedVersionsNamedInHead };
}

function trackedFiles(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);
}

function readFacts(root) {
  const info = readFileSync(join(root, RELEASE_INFO), 'utf8');
  const field = (name) => new RegExp(String.raw`^\s*${name}:\s*'([^']*)'`, 'mu').exec(info)?.[1] ?? null;
  return { version: field('version'), previous: field('previous'), previousMigration: field('previousMigration'), highestMigration: field('highestMigration') };
}

async function apply(root, options) {
  const oldVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const next = options.version;
  if (oldVersion === next) throw new Error(`package.json already says ${next}; nothing to bump.`);
  for (const kind of ['RELEASE', 'UPGRADE']) {
    if (!existsSync(join(root, `docs/release/${kind}_NOTES_${next}.md`))) throw new Error(`docs/release/${kind}_NOTES_${next}.md does not exist; write the notes of the release first.`);
  }
  let previousMigration = options.previousMigration;
  if (previousMigration === null) {
    const notes = readFileSync(join(root, `docs/release/UPGRADE_NOTES_${next}.md`), 'utf8');
    previousMigration = /moves from `(\d{3})`/u.exec(notes)?.[1] ?? null;
  }
  if (previousMigration === null) throw new Error('The last migration of the old release is unknown: pass --previous-migration NNN.');
  const highest = highestMigration(root);
  if (previousMigration > highest) throw new Error(`previousMigration ${previousMigration} is above the highest migration ${highest}.`);

  const { CONSTRUCTS, isDerivedExemption } = await loadShared(root);
  const writes = new Map();
  const report = [];
  const stage = (path, text, note) => { writes.set(path, text); report.push(`${path}: ${note}`); };

  // 1. The constructs, in every tracked file that is not a historical record.
  for (const path of trackedFiles(root)) {
    let text;
    try { text = readFileSync(join(root, path), 'utf8'); } catch { continue; }
    if (text.includes('\0') || isDerivedExemption(path, text)) continue;
    let total = 0;
    for (const [, expression, applies] of CONSTRUCTS) {
      if (!applies(path)) continue;
      const result = replaceCapture(text, expression, oldVersion, next);
      text = result.text;
      total += result.count;
    }
    if (total > 0) stage(path, text, `${total} declaration(s) ${oldVersion} -> ${next}`);
  }

  // 2. The lockfile: the versions of the root and of every workspace entry.
  const lockText = readFileSync(join(root, LOCKFILE), 'utf8');
  const lock = JSON.parse(lockText);
  const indent = /^\{\n( +)"/u.exec(lockText)?.[1].length ?? 2;
  const serialise = (value) => JSON.stringify(value, null, indent) + (lockText.endsWith('\n') ? '\n' : '');
  if (serialise(JSON.parse(lockText)) !== lockText) throw new Error(`${LOCKFILE} does not survive a parse and write unchanged; refusing to rewrite it. Run npm install --package-lock-only instead.`);
  let lockChanges = 0;
  if (lock.version === oldVersion) { lock.version = next; lockChanges += 1; }
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    const workspace = key === '' || key.startsWith('apps/') || key.startsWith('packages/');
    if (!workspace || entry.link) continue;
    if (entry.version === oldVersion) { entry.version = next; lockChanges += 1; }
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, range] of Object.entries(entry[field] ?? {})) {
        if (name.startsWith('@openppwr/') && range === oldVersion) { entry[field][name] = next; lockChanges += 1; }
      }
    }
  }
  if (lockChanges > 0) stage(LOCKFILE, serialise(lock), `${lockChanges} version field(s) ${oldVersion} -> ${next}`);

  // 3. The facts of the documentation portal.
  let info = writes.get(RELEASE_INFO) ?? readFileSync(join(root, RELEASE_INFO), 'utf8');
  const setField = (name, value) => {
    const expression = new RegExp(String.raw`^(\s*${name}:\s*')[^']*(')`, 'mu');
    if (!expression.test(info)) throw new Error(`${RELEASE_INFO}: no field ${name}.`);
    info = info.replace(expression, (_all, head, tail) => `${head}${value}${tail}`);
  };
  setField('previous', oldVersion);
  setField('previousMigration', previousMigration);
  setField('highestMigration', highest);
  stage(RELEASE_INFO, info, `previous ${oldVersion}, previousMigration ${previousMigration}, highestMigration ${highest}`);

  // 4. The contract of /v2: a draft of this release becomes the release.
  const inventory = writes.get(INVENTORY) ?? readFileSync(join(root, INVENTORY), 'utf8');
  const draft = `${next}-draft`;
  if (inventory.includes(`CONTRACT_VERSION = '${draft}'`)) {
    stage(INVENTORY, inventory.replace(`CONTRACT_VERSION = '${draft}'`, () => `CONTRACT_VERSION = '${next}'`), `CONTRACT_VERSION ${draft} -> ${next}`);
    const openapi = readFileSync(join(root, OPENAPI), 'utf8');
    if (!openapi.includes(`"version": "${draft}"`)) throw new Error(`${OPENAPI} does not carry "version": "${draft}".`);
    stage(OPENAPI, openapi.replace(`"version": "${draft}"`, () => `"version": "${next}"`), `info.version ${draft} -> ${next}`);
  }

  for (const line of report) console.log(`${options.dryRun ? 'WOULD CHANGE' : 'CHANGED'} ${line}`);
  if (!options.dryRun) for (const [path, text] of writes) writeFileSync(join(root, path), text);
  console.log(`BUMP_${options.dryRun ? 'DRY_RUN' : 'DONE'} ${oldVersion} -> ${next} files=${writes.size}`);
  return writes.size;
}

function check(root, options) {
  const findings = [];
  const fail = (message) => findings.push(message);
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  if (options.version !== null && version !== options.version) fail(`package.json: version is ${version}, expected ${options.version}`);

  // 1. Every declaration, manifest, the lockfile, and any other version left in a construct that identifies the release.
  const gate = spawnSync(process.execPath, [join(root, 'scripts/validation/version-coherence-gate.mjs')], { cwd: root, encoding: 'utf8' });
  if (gate.status !== 0) {
    const lines = `${gate.stdout}${gate.stderr}`.split('\n').filter((line) => line.startsWith('  '));
    if (lines.length === 0) fail(`version-coherence-gate exited ${gate.status} without findings: ${(gate.stderr || gate.stdout).trim().slice(0, 300)}`);
    for (const line of lines) fail(`coherence: ${line.trim()}`);
  }

  // 2. The facts the gate does not read.
  const facts = readFacts(root);
  if (facts.version !== version) fail(`${RELEASE_INFO}: version is ${facts.version}, expected ${version}`);
  if (!facts.previous || !SEMVER_EXACT.test(facts.previous) || facts.previous === version) fail(`${RELEASE_INFO}: previous is ${facts.previous}, it must be an earlier release than ${version}`);
  const highest = highestMigration(root);
  if (facts.highestMigration !== highest) fail(`${RELEASE_INFO}: highestMigration is ${facts.highestMigration}, the highest migration file is ${highest}`);
  if (!facts.previousMigration || !(facts.previousMigration <= (facts.highestMigration ?? ''))) fail(`${RELEASE_INFO}: previousMigration ${facts.previousMigration} is above highestMigration ${facts.highestMigration}`);

  // 3. The contract version of /v2.
  const inventory = readFileSync(join(root, INVENTORY), 'utf8');
  const contractVersion = /CONTRACT_VERSION = '([^']+)'/u.exec(inventory)?.[1] ?? null;
  const openapiVersion = JSON.parse(readFileSync(join(root, OPENAPI), 'utf8')).info?.version ?? null;
  if (contractVersion === null) fail(`${INVENTORY}: no CONTRACT_VERSION`);
  else if (contractVersion !== openapiVersion) fail(`${OPENAPI}: info.version is ${openapiVersion}, ${INVENTORY} says ${contractVersion}`);
  if (contractVersion === `${version}-draft`) fail(`${INVENTORY}: the contract is still ${contractVersion} in release ${version}`);

  if (findings.length > 0) {
    console.error(`BUMP_CHECK_FAIL findings=${findings.length}`);
    for (const finding of findings) console.error(`  ${finding}`);
    return 1;
  }
  console.log(`BUMP_CHECK_PASS version=${version} previous=${facts.previous} migrations=${facts.previousMigration}..${facts.highestMigration} contract=${contractVersion}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const root = resolve(options.root ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
    if (options.check) process.exitCode = check(root, options);
    else await apply(root, options);
  } catch (error) {
    console.error(`BUMP_VERSION_ERROR ${error.message}`);
    process.exitCode = 2;
  }
}
