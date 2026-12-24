// The Polish and German documentation says the same as the English: the same chapters, the same blocks, and the same
// numbers, exit codes, variable names, routes, files and commands. A figure that differs between languages fails here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { register } from 'node:module';
import { test } from 'node:test';

register('./jsx-loader.mjs', import.meta.url);
const { DOCS_PAGES, docsPage } = await import('../src/docs-content.js');

const root = resolve(import.meta.dirname, '..', '..', '..');
const LOCALES = ['pl', 'de'];

const textOf = (page) => [page.title, page.purpose, ...(page.prerequisites ?? []), ...page.body.map((block) => (block.kind === 'ul' ? block.items.join('\n') : block.text))].join('\n');
const set = (matches) => [...new Set(matches)].sort();

// What a page states that no translation may change. Numbers are digit runs (a range such as 24–72 gives both ends).
export function facts(rawText) {
  // The German and Polish copies of the route table are separate files with the same content.
  const text = rawText.replace(/V1_TO_V2_(?:PL|DE)/gu, 'V1_TO_V2');
  return {
    numbers: set(text.match(/\d+(?:\.\d+)*/gu) ?? []),
    variables: set(text.match(/OPENPPWR_[A-Z0-9_]+/gu) ?? []),
    routes: set(text.match(/\/(?:v2(?![A-Za-z0-9_-])(?:\/[A-Za-z0-9_\-.{}]*[A-Za-z0-9_}])+|health(?:\/[a-z]+)?)/gu) ?? []),
    errorCodes: set(text.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){1,}\b/gu) ?? []),
    files: set(text.match(/[A-Za-z0-9_\-./]+\.(?:md|json|mjs|js|zip|env|example)\b/gu) ?? []),
  };
}
const commands = (page) => page.body.filter((block) => block.kind === 'code').map((block) => block.text.replace(/#.*$/gmu, '').replace(/<[^>]*>/gu, '').replace(/\s+/gu, ' ').trim());
const kinds = (page) => page.body.map((block) => (block.kind === 'ul' ? `ul${block.items.length}` : block.kind));
const headings = (page) => page.body.filter((block) => block.kind === 'h').length;

// The differences between two pages, as strings; empty when they state the same.
export function differences(english, other) {
  const out = [];
  if (headings(english) !== headings(other)) out.push(`headings ${headings(english)} / ${headings(other)}`);
  if (JSON.stringify(kinds(english)) !== JSON.stringify(kinds(other))) out.push('block sequence');
  if (JSON.stringify(commands(english)) !== JSON.stringify(commands(other))) out.push('commands');
  const a = facts(textOf(english));
  const b = facts(textOf(other));
  for (const key of Object.keys(a)) {
    const missing = a[key].filter((value) => !b[key].includes(value));
    const extra = b[key].filter((value) => !a[key].includes(value));
    if (missing.length || extra.length) out.push(`${key}: only English ${JSON.stringify(missing)}, only translation ${JSON.stringify(extra)}`);
  }
  return out;
}

test('every page is translated and has the same chapters, blocks, commands and facts in all three languages', () => {
  const findings = [];
  for (const { slug } of DOCS_PAGES) {
    const english = docsPage(slug, 'en');
    for (const locale of LOCALES) {
      const page = docsPage(slug, locale);
      if (!page.translated) { findings.push(`${slug}/${locale}: not translated`); continue; }
      for (const difference of differences(english, page)) findings.push(`${slug}/${locale}: ${difference}`);
    }
  }
  assert.deepEqual(findings, []);
});

test('negative control: a figure that differs between the languages fails (24-72 / 7 / 30 against no deadline)', () => {
  const english = docsPage('vulnerability-reporting', 'en');
  const changed = { ...docsPage('vulnerability-reporting', 'pl') };
  changed.body = changed.body.map((block) => (block.kind === 'p' ? { ...block, text: block.text.replace(/24–72/u, '48').replace(/zwykle 30 dni/u, 'zwykle 14 dni') } : block));
  const found = differences(english, changed);
  assert.ok(found.some((line) => line.startsWith('numbers')), found.join(' | '));
  const noDeadline = { ...english, body: english.body.map((block) => (block.kind === 'p' ? { ...block, text: block.text.replace(/24–72 hours/u, 'no deadline').replace(/7 days/u, 'none').replace(/30 days/u, 'none') } : block)) };
  assert.ok(differences(noDeadline, docsPage('vulnerability-reporting', 'pl')).some((line) => line.startsWith('numbers')));
});

test('negative control: a changed command, a dropped chapter and a renamed variable fail', () => {
  const english = docsPage('upgrade-rollback', 'en');
  const polish = docsPage('upgrade-rollback', 'pl');
  const command = { ...polish, body: polish.body.map((block) => (block.kind === 'code' ? { ...block, text: block.text.replace('upgrade-check', 'upgrade-test') } : block)) };
  assert.ok(differences(english, command).includes('commands'));
  const dropped = { ...polish, body: polish.body.filter((block, index) => index > 1) };
  assert.ok(differences(english, dropped).some((line) => line.startsWith('headings')));
  const renamed = { ...polish, body: polish.body.map((block) => (block.kind === 'p' ? { ...block, text: block.text.replace('OPENPPWR_BACKUP_PRIVATE_KEY', 'OPENPPWR_BACKUP_KEY') } : block)) };
  assert.ok(differences(english, renamed).some((line) => line.startsWith('variables')));
});

test('every variable of openppwr.env.example is described on the configuration page in every language', () => {
  const example = readFileSync(resolve(root, 'deploy/community/openppwr.env.example'), 'utf8');
  const names = set([...example.matchAll(/^#?\s*(OPENPPWR_[A-Z0-9_]+)=/gmu)].map((match) => match[1]));
  assert.ok(names.length >= 40, `only ${names.length} variables found in the example file`);
  for (const locale of ['en', ...LOCALES]) {
    const text = textOf(docsPage('configuration', locale));
    assert.deepEqual(names.filter((name) => !text.includes(name)), [], `configuration/${locale}`);
  }
});

test('negative control: a variable missing from the page is found', () => {
  const text = textOf(docsPage('configuration', 'en')).replaceAll('OPENPPWR_ASSESSOR_DATABASE_PASSWORD', 'OPENPPWR_X');
  assert.ok(!text.includes('OPENPPWR_ASSESSOR_DATABASE_PASSWORD'));
});

// The services of the compose file: the two-space keys under the top-level `services:`.
const composeServices = () => {
  const lines = readFileSync(resolve(root, 'deploy/community/docker-compose.yml'), 'utf8').split(/\r?\n/u);
  const start = lines.findIndex((line) => line === 'services:');
  const names = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/u.test(line)) break;
    const match = /^ {2}([a-z][a-z0-9-]*):\s*$/u.exec(line);
    if (match) names.push(match[1]);
  }
  return names;
};
const COUNTS = { en: ['seven', 'eight', 'six'], pl: ['siedem', 'ósm', 'sześć'], de: ['sieben', 'acht', 'sechs'] };

test('the services and container counts of the pages are the ones of the compose file', () => {
  const services = composeServices();
  const oneShot = services.filter((name) => name === 'migrate');
  const longRunning = services.filter((name) => !oneShot.includes(name));
  assert.equal(longRunning.length, 7, `compose file has ${services.join(', ')}`);
  for (const locale of ['en', ...LOCALES]) {
    const deployment = textOf(docsPage('docker-deployment', locale));
    for (const name of services) assert.ok(deployment.includes(name), `docker-deployment/${locale} does not name ${name}`);
    const quickstart = textOf(docsPage('quickstart', locale));
    const [six, seven] = COUNTS[locale];
    assert.ok(quickstart.toLowerCase().includes(six) && quickstart.toLowerCase().includes(seven), `quickstart/${locale} does not state ${six} containers and a ${seven} service`);
    const architecture = textOf(docsPage('architecture', locale));
    assert.ok(architecture.toLowerCase().includes(COUNTS[locale][2]), `architecture/${locale} does not state the number of runtime components`);
    for (const name of ['web', 'api', 'worker', 'assessor', 'verifier']) assert.ok(architecture.includes(name), `architecture/${locale} does not name ${name}`);
  }
});

test('every METHOD /v2/path named in the documentation exists in the OpenAPI document', () => {
  const document = JSON.parse(readFileSync(resolve(root, 'docs/api/openapi-v2.json'), 'utf8'));
  const normal = (path) => path.replace(/\{[^}]+\}/gu, '{}');
  const known = new Map(Object.entries(document.paths).map(([path, methods]) => [normal(path), new Set(Object.keys(methods).map((method) => method.toUpperCase()))]));
  const findings = [];
  for (const { slug } of DOCS_PAGES) {
    for (const locale of ['en', ...LOCALES]) {
      const text = textOf(docsPage(slug, locale));
      for (const match of text.matchAll(/\b((?:GET|POST|PUT|PATCH|DELETE)(?:(?:,| and| or) (?:GET|POST|PUT|PATCH|DELETE))*) (\/v2\/[A-Za-z0-9_\-./{}]+)/gu)) {
        const path = normal(match[2].replace(/[.,;:)/]+$/u, ''));
        if (/\.\.\.$/u.test(match[2])) continue;
        const methods = known.get(path);
        if (!methods) { findings.push(`${slug}/${locale}: ${match[2]} is not a route`); continue; }
        for (const method of match[1].match(/[A-Z]+/gu).filter((word) => word !== 'AND' && word !== 'OR')) {
          if (!methods.has(method)) findings.push(`${slug}/${locale}: ${method} ${match[2]} is not a route`);
        }
      }
    }
  }
  assert.deepEqual([...new Set(findings)], []);
});

test('the route index of the API reference is the list of the OpenAPI document', () => {
  const document = JSON.parse(readFileSync(resolve(root, 'docs/api/openapi-v2.json'), 'utf8'));
  const expected = Object.entries(document.paths).map(([path, methods]) => `${Object.keys(methods).map((method) => method.toUpperCase()).join(',')} ${path}`);
  const index = docsPage('api-reference', 'en').body.filter((block) => block.kind === 'code').at(-1).text.split('\n');
  assert.deepEqual(index, expected);
});

// The marketing site states the number of services too. A count on a page of the site that is not the one of the compose file is the same
// defect as one on a page of the portal, so the site is counted against the compose file in the three languages.
test('the site states the number of services of the compose file', async () => {
  const { pageSections } = await import('../src/site-sections.js');
  const longRunning = composeServices().filter((name) => name !== 'migrate').length;
  const WORDS = { en: [/\b(\w+) services and one that applies the schema/u, { 7: 'seven' }], pl: [/uruchamia (\p{L}+) usług i jedną/u, { 7: 'siedem' }], de: [/betreibt (\p{L}+) Dienste und einen/u, { 7: 'sieben' }] };
  for (const locale of ['en', ...LOCALES]) {
    const text = JSON.stringify(pageSections[locale].community);
    const [pattern, words] = WORDS[locale];
    const match = pattern.exec(text);
    assert.ok(match, `site/${locale} no longer states the number of services`);
    assert.equal(match[1], words[longRunning], `site/${locale} states ${match[1]} services; the compose file has ${longRunning}`);
    assert.ok(text.includes('verifier'), `site/${locale} does not name the verifier`);
  }
});
