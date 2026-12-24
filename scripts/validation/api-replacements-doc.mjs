#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// The `/v1` to `/v2` replacements table, its gate and the documents generated from it.
//
//   node scripts/validation/api-replacements-doc.mjs            writes docs/api/V1_TO_V2.md, V1_TO_V2_PL.md and V1_TO_V2_DE.md
//   node scripts/validation/api-replacements-doc.mjs --check    fails when the table or a document is out of line
//
// The data is `docs/api/v1-to-v2.json`, maintained by hand: one entry for every `/v1` route and the fate of that route in `/v2`.
// The documents are generated from it and never edited. The check fails when
//   - a `/v1` route has no entry, or has two, or an entry names a route `/v1` does not have;
//   - a fate is not one of the five, or an entry lacks what its fate needs (a `/v2` route that is served, a reason);
//   - a `/v1` route whose `/v2` twin is served is recorded as anything but `same` or `replaced`;
//   - a generated document differs from the committed one.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TABLE_PATH = resolve(ROOT, 'docs/api/v1-to-v2.json');
export const DOCUMENTS = Object.freeze({ en: 'docs/api/V1_TO_V2.md', pl: 'docs/api/V1_TO_V2_PL.md', de: 'docs/api/V1_TO_V2_DE.md' });
export const REMOVED_TABLE_PATH = resolve(ROOT, 'apps/api/src/v1-removed-table.mjs');
export const FATES = Object.freeze(['same', 'replaced', 'removed', 'pending-s1', 'deferred']);

const fromOpenApi = (path) => path.replace(/\{([A-Za-z0-9]+)\}/gu, ':$1');
export const servedRoutes = (openapi) => new Set(Object.entries(openapi.paths).flatMap(([path, operations]) => Object.keys(operations).map((method) => `${method.toUpperCase()} ${fromOpenApi(path)}`)));

export function tableFindings({ table, v1Routes, openapi }) {
  const findings = [];
  const served = servedRoutes(openapi);
  const known = new Map(v1Routes.map((route) => [`${route.method} ${route.path}`, route]));
  const seen = new Map();
  for (const entry of table.routes) {
    const key = `${entry.method} ${entry.v1}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (!known.has(key)) findings.push(`${key} is in the table and /v1 has no such route`);
    if (!FATES.includes(entry.fate)) { findings.push(`${key} has fate "${entry.fate}", which is not one of ${FATES.join(', ')}`); continue; }
    if (entry.fate === 'same' && !served.has(`${entry.method} ${entry.v2}`)) findings.push(`${key} is "same" and ${entry.method} ${entry.v2} is not served`);
    if (entry.fate === 'replaced' && !served.has(entry.replacedBy)) findings.push(`${key} is replaced by ${entry.replacedBy}, which is not served`);
    if (entry.fate !== 'same' && !(typeof entry.reason === 'string' && entry.reason.length >= 10)) findings.push(`${key} is "${entry.fate}" and states no reason`);
    if (entry.fate !== 'same' && entry.fate !== 'replaced' && served.has(`${entry.method} ${entry.v1.replace('/v1/', '/v2/')}`)) findings.push(`${key} is "${entry.fate}" and its /v2 twin is served`);
  }
  for (const key of known.keys()) {
    const count = seen.get(key) ?? 0;
    if (count === 0) findings.push(`${key} is a /v1 route with no entry in the table`);
    if (count > 1) findings.push(`${key} has ${count} entries in the table`);
  }
  return findings;
}

const TEXT = {
  en: {
    title: 'Replacements: /v1 to /v2', generated: 'Generated from `docs/api/v1-to-v2.json` by `scripts/validation/api-replacements-doc.mjs`. Do not edit by hand.',
    intro: 'Every `/v1` route and what became of it in `/v2`. In 2.0.0 the `/v1` API is removed in one step and a request under `/v1` is answered with 410 and the name of the replacement; `/v2` is the contracted surface. A route is `same` when `/v2` serves it with the same logic, the same permission and the same rate limit. Lists in `/v2` are paged by cursor (`items`, `limit`, `nextCursor`) instead of `offset` and `hasMore`, and response schemas are closed. Routes marked `removed` have no equivalent: the register routes that only refused a rewrite stay refused, because a correction is a new entry.',
    summary: 'Summary', fate: 'Fate', routes: 'Routes', method: 'Method', v1: '/v1 route', v2: '/v2 route', reason: 'Reason',
    fates: { same: 'Served in /v2 as it is', replaced: 'Replaced by another /v2 route', removed: 'Removed; no equivalent in /v2', 'pending-s1': 'Waiting for stream S1', deferred: 'Not yet in /v2' },
  },
  pl: {
    title: 'Zamienniki: /v1 do /v2', generated: 'Wygenerowano z `docs/api/v1-to-v2.json` przez `scripts/validation/api-replacements-doc.mjs`. Nie edytuj ręcznie.',
    intro: 'Każda trasa `/v1` i jej los w `/v2`. W 2.0.0 API `/v1` znika jednym krokiem, a żądanie pod `/v1` dostaje 410 z nazwą zamiennika; `/v2` jest powierzchnią objętą kontraktem. Trasa ma los `same`, gdy `/v2` obsługuje ją tą samą logiką, tym samym uprawnieniem i tym samym limitem. Listy w `/v2` są stronicowane kursorem (`items`, `limit`, `nextCursor`) zamiast `offset` i `hasMore`, a schematy odpowiedzi są zamknięte. Trasy `removed` nie mają odpowiednika: trasy rejestrów, które tylko odmawiały nadpisania, pozostają odmową, bo korekta to nowy wpis.',
    summary: 'Podsumowanie', fate: 'Los', routes: 'Trasy', method: 'Metoda', v1: 'Trasa /v1', v2: 'Trasa /v2', reason: 'Powód',
    fates: { same: 'Dostępna w /v2 bez zmian', replaced: 'Zastąpiona inną trasą /v2', removed: 'Usunięta; brak odpowiednika w /v2', 'pending-s1': 'Czeka na strumień S1', deferred: 'Jeszcze nie w /v2' },
  },
  de: {
    title: 'Ersatz: /v1 nach /v2', generated: 'Erzeugt aus `docs/api/v1-to-v2.json` durch `scripts/validation/api-replacements-doc.mjs`. Nicht von Hand ändern.',
    intro: 'Jede `/v1`-Route und was in `/v2` aus ihr wurde. In 2.0.0 entfällt die API `/v1` in einem Schritt, und eine Anfrage unter `/v1` wird mit 410 und dem Namen des Ersatzes beantwortet; `/v2` ist die vertraglich beschriebene Oberfläche. Eine Route ist `same`, wenn `/v2` sie mit derselben Logik, derselben Berechtigung und demselben Limit bedient. Listen in `/v2` werden per Cursor geblättert (`items`, `limit`, `nextCursor`) statt mit `offset` und `hasMore`, und die Antwortschemata sind geschlossen. Routen mit `removed` haben keinen Ersatz: Register-Routen, die nur das Überschreiben verweigerten, bleiben verweigert, denn eine Korrektur ist ein neuer Eintrag.',
    summary: 'Übersicht', fate: 'Schicksal', routes: 'Routen', method: 'Methode', v1: '/v1-Route', v2: '/v2-Route', reason: 'Grund',
    fates: { same: 'In /v2 unverändert bedient', replaced: 'Durch eine andere /v2-Route ersetzt', removed: 'Entfernt; kein Gegenstück in /v2', 'pending-s1': 'Wartet auf Strang S1', deferred: 'Noch nicht in /v2' },
  },
};

// The table the API answers a `/v1` request from (`apps/api/src/v1-removed.mjs`): the method, the path of the removed route and the name of the
// route that replaces it, if one does. Generated, so the answer and the table of replacements cannot disagree.
export function renderRemovedTable(table) {
  const sorted = [...table.routes].sort((a, b) => (a.v1 === b.v1 ? a.method.localeCompare(b.method) : a.v1.localeCompare(b.v1)));
  const rows = sorted.map((entry) => {
    const replacement = entry.fate === 'same' ? `${entry.method} ${entry.v2}` : entry.fate === 'replaced' ? entry.replacedBy : null;
    return `  [${JSON.stringify(entry.method)}, ${JSON.stringify(entry.v1)}, ${JSON.stringify(replacement)}],`;
  });
  return `// SPDX-License-Identifier: Apache-2.0
//
// GENERATED from docs/api/v1-to-v2.json by scripts/validation/api-replacements-doc.mjs. Do not edit by hand.
// [method, path of the removed /v1 route, "METHOD /v2/path" that replaces it or null].

export const V1_REMOVED_ROUTES = Object.freeze([
${rows.join('\n')}
]);
`;
}

const escape = (text) => String(text).replace(/\|/gu, '\\|');

export function renderDocument(table, locale) {
  const words = TEXT[locale];
  const sorted = [...table.routes].sort((a, b) => (a.v1 === b.v1 ? a.method.localeCompare(b.method) : a.v1.localeCompare(b.v1)));
  const lines = [`# ${words.title}`, '', words.generated, '', words.intro, '', `## ${words.summary}`, '', `| ${words.fate} | ${words.routes} |`, '| --- | ---: |'];
  for (const fate of FATES) lines.push(`| \`${fate}\`: ${words.fates[fate]} | ${sorted.filter((entry) => entry.fate === fate).length} |`);
  lines.push(`| | ${sorted.length} |`);
  for (const fate of FATES) {
    const group = sorted.filter((entry) => entry.fate === fate);
    lines.push('', `## \`${fate}\`: ${words.fates[fate]} (${group.length})`, '');
    if (group.length === 0) { lines.push('-'); continue; }
    if (fate === 'same') {
      lines.push(`| ${words.method} | ${words.v1} |`, '| --- | --- |');
      for (const entry of group) lines.push(`| ${entry.method} | \`${entry.v1}\` |`);
    } else {
      lines.push(`| ${words.method} | ${words.v1} | ${fate === 'replaced' ? words.v2 : ''} | ${words.reason} |`.replace('|  |', '| |'), '| --- | --- | --- | --- |');
      for (const entry of group) lines.push(`| ${entry.method} | \`${entry.v1}\` | ${fate === 'replaced' ? `\`${entry.replacedBy}\`` : ''} | ${escape(entry.reason)} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function documentFindings({ table, readDocument }) {
  const findings = [];
  for (const [locale, path] of Object.entries(DOCUMENTS)) {
    const expected = renderDocument(table, locale);
    const actual = readDocument(path);
    if (actual === null) findings.push(`${path} does not exist; run node scripts/validation/api-replacements-doc.mjs`);
    else if (actual !== expected) findings.push(`${path} differs from the document generated from docs/api/v1-to-v2.json; run node scripts/validation/api-replacements-doc.mjs`);
  }
  return findings;
}

export function removedTableFindings(table) {
  const actual = readIfPresent('apps/api/src/v1-removed-table.mjs');
  if (actual === null) return ['apps/api/src/v1-removed-table.mjs does not exist; run node scripts/validation/api-replacements-doc.mjs'];
  return actual === renderRemovedTable(table) ? [] : ['apps/api/src/v1-removed-table.mjs differs from the table generated from docs/api/v1-to-v2.json; run node scripts/validation/api-replacements-doc.mjs'];
}

const readIfPresent = (path) => { try { return readFileSync(resolve(ROOT, path), 'utf8'); } catch { return null; } };

export async function runCheck() {
  const table = JSON.parse(readFileSync(TABLE_PATH, 'utf8'));
  const v1Routes = JSON.parse(readFileSync(resolve(ROOT, 'docs/api/routes-v1.json'), 'utf8')).routes;
  const openapi = JSON.parse(readFileSync(resolve(ROOT, 'docs/api/openapi-v2.json'), 'utf8'));
  return { table, findings: [...tableFindings({ table, v1Routes, openapi }), ...documentFindings({ table, readDocument: readIfPresent }), ...removedTableFindings(table)] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const table = JSON.parse(readFileSync(TABLE_PATH, 'utf8'));
  if (process.argv.includes('--check')) {
    const { findings } = await runCheck();
    if (findings.length) { for (const finding of findings) console.error(`API_REPLACEMENTS_GATE FAIL ${finding}`); process.exit(1); }
    console.log(`API_REPLACEMENTS_GATE PASS routes=${table.routes.length}`);
  } else {
    for (const [locale, path] of Object.entries(DOCUMENTS)) writeFileSync(resolve(ROOT, path), renderDocument(table, locale));
    writeFileSync(REMOVED_TABLE_PATH, renderRemovedTable(table));
    console.log(`API_REPLACEMENTS_DOC wrote ${Object.values(DOCUMENTS).join(', ')}`);
  }
}
