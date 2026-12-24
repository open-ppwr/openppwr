// The markets of a packaging have ONE source for every reader that feeds a rule, a statement or a subject (`src/market-origin.mjs`): the market rows the
// upgrade copied from the legacy country are a supposition and are left out there. A file of `src` that names the table or one of its views anywhere else
// is a reader that could take the supposition for a record; this test fails on it.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { RECORDED_MARKETS_ACTIVE, RECORDED_MARKETS_CURRENT } from '../src/market-origin.mjs';

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));
// Files that show or write every row, or check the upgrade itself, by their path from the repository root: the register, the exports, the catalogue, the source, and the upgrade check.
const SHOWS_EVERY_ROW = new Set([
  'apps/api/src/append-only-register.mjs', 'apps/api/src/bulk-export-service.mjs', 'apps/api/src/catalog-v2-routes.mjs', 'apps/api/src/packaging-markets-service.mjs', 'apps/api/src/market-origin.mjs',
  'packages/packaging-master/src/market-origin.mjs', 'packages/database/src/upgrade-check.mjs',
]);
const NAMES_THE_TABLE = /\bpackaging_markets(_current|_active)?\b/u;

export const readersOutsideTheSource = (files) => files.filter(({ name, text }) => !SHOWS_EVERY_ROW.has(name) && NAMES_THE_TABLE.test(text.replace(/\/\/[^\n]*/gu, ''))).map(({ name }) => name);
// Every `src` of the repository that reads the database: the API and every package (the dossier read the table directly once, and a test of `apps/api` alone did not see it).
const filesOf = (directory) => readdirSync(directory).flatMap((entry) => {
  const path = join(directory, entry);
  if (statSync(path).isDirectory()) return entry === 'node_modules' ? [] : filesOf(path);
  return path.endsWith('.mjs') ? [path] : [];
});
const sourceRoots = () => ['apps', 'packages'].flatMap((top) => readdirSync(join(REPOSITORY, top)).map((entry) => join(REPOSITORY, top, entry, 'src')).filter((path) => { try { return statSync(path).isDirectory(); } catch { return false; } }));
const sources = () => sourceRoots().flatMap(filesOf).map((path) => ({ name: relative(REPOSITORY, path).split('\\').join('/'), text: readFileSync(path, 'utf8') }));

test('no file of any src of the repository reads the markets of a packaging except through the one source', () => {
  const all = sources();
  assert.ok(all.some((file) => file.name.startsWith('packages/dossier/src/')), 'premise: the packages are scanned, not only apps/api');
  assert.ok(all.some((file) => file.name === 'apps/api/src/subject-inputs-market.mjs'), 'premise: the API is scanned');
  assert.deepEqual(readersOutsideTheSource(all), []);
});

test('negative control: a new reader of the table or of a view outside the source is found', () => {
  const planted = [...sources(), { name: 'packages/dossier/src/new-reader.mjs', text: "const q = 'SELECT country_code FROM packaging_markets_active WHERE tenant_id = $1';" }];
  assert.deepEqual(readersOutsideTheSource(planted), ['packages/dossier/src/new-reader.mjs']);
  const viaCurrent = [{ name: 'other.mjs', text: 'await client.query(`SELECT 1 FROM packaging_markets_current`)' }];
  assert.deepEqual(readersOutsideTheSource(viaCurrent), ['other.mjs']);
});

test('the source leaves the supposed rows out and names its relations as subqueries', () => {
  for (const relation of [RECORDED_MARKETS_CURRENT, RECORDED_MARKETS_ACTIVE]) {
    assert.match(relation, /^\(SELECT \* FROM packaging_markets_(current|active) WHERE origin <> 'backfilled_from_legacy_country_2_0_0'\)$/u);
  }
});
