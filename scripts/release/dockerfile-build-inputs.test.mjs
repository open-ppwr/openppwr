import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';

// The image runs `npm run build` on the files the Dockerfile copies, and the quality gate runs it on the whole tree. A
// build script that calls a file outside the copied set therefore passes the gate and fails the image, which is found
// out when a release is built.

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

function scriptsCalledByBuild() {
  const called = new Set();
  for (const group of ['apps', 'packages']) {
    for (const name of readdirSync(new URL(`${group}/`, root))) {
      const manifest = `${group}/${name}/package.json`;
      if (!existsSync(new URL(manifest, root))) continue;
      const scripts = JSON.parse(read(manifest)).scripts ?? {};
      for (const command of [scripts.prebuild, scripts.build, scripts.postbuild]) {
        for (const [, path] of (command ?? '').matchAll(/(\.\.\/\.\.\/[\w./-]+\.mjs)/gu)) called.add(posix.normalize(`${group}/${name}/${path}`));
      }
    }
  }
  return [...called];
}

const copied = (dockerfile) => [...dockerfile.matchAll(/^COPY (?!--from)(.+)$/gmu)].flatMap((match) => match[1].trim().split(/\s+/u).slice(0, -1)).map((path) => path.replace(/^\.\//u, ''));
const missing = (called, sources) => called.filter((path) => !sources.some((source) => path === source || path.startsWith(`${source}/`)));

test('every script a workspace build calls is copied into the image before the build', () => {
  const called = scriptsCalledByBuild();
  assert.ok(called.length >= 1, 'the build scripts must be found');
  assert.deepEqual(missing(called, copied(read('Dockerfile'))), []);
});

test('negative control: a called script the Dockerfile does not copy is reported', () => {
  assert.deepEqual(missing(['scripts/validation/syntax-check.mjs'], copied('COPY apps ./apps\nCOPY scripts/acme ./scripts/acme\n')), ['scripts/validation/syntax-check.mjs']);
  assert.deepEqual(missing(['scripts/acme/a.mjs'], copied('COPY scripts/acme ./scripts/acme\n')), []);
});

// The web build copies the K1 rule package from `docs/examples` (apps/web/scripts/export-rule-package.mjs). Outside a
// context that carries that file the script only warns and the download link answers 404, so the image build has to
// carry the file and has to refuse to continue without it.
const RULE_PACKAGE = 'docs/examples/ppwr-k1-rule-package.json';
const rulePackageFindings = (dockerfile, dockerignore) => {
  const findings = [];
  const buildAt = dockerfile.search(/^RUN npm run build$/mu);
  const copyAt = dockerfile.search(new RegExp(`^COPY ${RULE_PACKAGE.replaceAll('.', '\\.')} `, 'mu'));
  if (copyAt < 0) findings.push('RULE_PACKAGE_NOT_COPIED');
  else if (buildAt >= 0 && copyAt > buildAt) findings.push('RULE_PACKAGE_COPIED_AFTER_BUILD');
  const requireAt = dockerfile.search(/^ENV OPENPPWR_REQUIRE_RULE_PACKAGE=1$/mu);
  if (requireAt < 0) findings.push('RULE_PACKAGE_NOT_REQUIRED');
  else if (buildAt >= 0 && requireAt > buildAt) findings.push('RULE_PACKAGE_REQUIRED_AFTER_BUILD');
  for (const line of dockerignore.split(/\r?\n/u).map((entry) => entry.trim()).filter((entry) => entry && !entry.startsWith('#') && !entry.startsWith('!'))) {
    const pattern = line.replace(/^\//u, '').replace(/\/$/u, '');
    if (pattern === 'docs' || pattern === 'docs/examples' || pattern === RULE_PACKAGE || pattern === '**/*.json') findings.push(`RULE_PACKAGE_IGNORED_BY ${line}`);
  }
  return findings;
};

test('the K1 rule package is in the image build context before the build and the build requires it', () => {
  assert.ok(existsSync(new URL(RULE_PACKAGE, root)), `${RULE_PACKAGE} must exist in the tree`);
  assert.deepEqual(rulePackageFindings(read('Dockerfile'), read('.dockerignore')), []);
});

// The list comes from the export script, not from this file: a package added there and forgotten in the Dockerfile stops the image build.
const exportedPackages = (script) => [...script.matchAll(/'docs', 'examples', '([\w.-]+\.json)'/gu)].map(([, name]) => `docs/examples/${name}`);

test('every rule package the web build exports is copied into the image', () => {
  const exported = exportedPackages(read('apps/web/scripts/export-rule-package.mjs'));
  assert.ok(exported.length >= 2, 'the exported packages must be found in the script');
  assert.deepEqual(missing(exported, copied(read('Dockerfile'))), []);
  assert.deepEqual(missing(exported, copied(`COPY ${RULE_PACKAGE} ./${RULE_PACKAGE}\n`)), exported.filter((path) => path !== RULE_PACKAGE), 'negative control');
});

test('negative control: a Dockerfile that does not copy, does not require, copies late or has the file ignored is reported', () => {
  const good = `COPY ${RULE_PACKAGE} ./${RULE_PACKAGE}\nENV OPENPPWR_REQUIRE_RULE_PACKAGE=1\nRUN npm run build\n`;
  assert.deepEqual(rulePackageFindings(good, ''), []);
  assert.deepEqual(rulePackageFindings('RUN npm run build\n', ''), ['RULE_PACKAGE_NOT_COPIED', 'RULE_PACKAGE_NOT_REQUIRED']);
  assert.deepEqual(rulePackageFindings(`COPY ${RULE_PACKAGE} ./x\nRUN npm run build\n`, ''), ['RULE_PACKAGE_NOT_REQUIRED']);
  assert.deepEqual(rulePackageFindings(`RUN npm run build\nCOPY ${RULE_PACKAGE} ./x\nENV OPENPPWR_REQUIRE_RULE_PACKAGE=1\n`, ''), ['RULE_PACKAGE_COPIED_AFTER_BUILD', 'RULE_PACKAGE_REQUIRED_AFTER_BUILD']);
  assert.deepEqual(rulePackageFindings(good, 'docs\n'), ['RULE_PACKAGE_IGNORED_BY docs']);
  assert.deepEqual(rulePackageFindings(good, 'docs/examples/\n'), ['RULE_PACKAGE_IGNORED_BY docs/examples/']);
});
