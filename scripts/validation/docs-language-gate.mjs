// SPDX-License-Identifier: Apache-2.0
//
// Documentation language-policy gate.
//
// The owner approved a specific, asymmetric policy on 2026-07-29: sixteen areas complete in English,
// nine of them additionally complete in Polish and German, and the remaining seven carrying a
// localized notice that says so. Each half of that can fail silently — a missing translation looks
// like an English page, and a stale notice on a translated page is a false statement about the page
// the reader is looking at.
//
// Section 6 checks a different kind of drift, added after the published ACME walkthrough was found
// describing a demonstration that no longer exists: it opened by telling the reader to import a
// catalogue `bootstrap-acme` had already imported for them, and quoted a 32-record catalogue and its
// 20/1/1/10 outcome as the state of a fresh deployment, when a fresh deployment holds 28 records and
// reads 16/1/1/10. Nothing compared the published figures to the product, in any language, so the
// page could be — and was — confidently wrong in three of them at once.
//
//   node scripts/validation/docs-language-gate.mjs

import { readFileSync } from 'node:fs';
import { createAcmeCatalog, createAcmeInvalidImportV2, createAcmeSupplementalCsv, createAcmeValidJsonImportV2 } from "@openppwr/testing";
import { CRITICAL_SLUGS, DOCS_PAGES, docsChrome, docsIndexFor, docsPage, isTranslated } from '../../apps/web/src/docs-content.js';

const LOCALES = ['en', 'pl', 'de'];
const TRANSLATED_LOCALES = ['pl', 'de'];
const findings = [];

// 1. Twenty-two areas, complete in English. "Complete" is checked structurally rather than by length:
// a page with a purpose, an audience and a body containing at least one heading and one instruction
// is a page; a stub is not.
if (DOCS_PAGES.length !== 23) findings.push(`expected 23 documentation areas, found ${DOCS_PAGES.length}`);
for (const page of DOCS_PAGES) {
  if (!page.purpose) findings.push(`${page.slug}: no purpose`);
  if (!page.audience) findings.push(`${page.slug}: no audience`);
  const headings = page.body.filter((block) => block.kind === 'h').length;
  const substance = page.body.filter((block) => block.kind === 'p' || block.kind === 'ul' || block.kind === 'code').length;
  if (headings < 2) findings.push(`${page.slug}: fewer than two sections`);
  if (substance < 3) findings.push(`${page.slug}: too little content to be a page`);
  if (!page.related?.length) findings.push(`${page.slug}: no related pages`);
}

// 2. The nine critical areas exist, and are translated into both languages.
for (const slug of CRITICAL_SLUGS) {
  if (!DOCS_PAGES.some((page) => page.slug === slug)) {
    findings.push(`critical slug "${slug}" does not exist in the documentation set`);
    continue;
  }
  for (const locale of TRANSLATED_LOCALES) {
    if (!isTranslated(slug, locale)) findings.push(`${slug}: required translation missing for ${locale}`);
  }
}

// 3. A translation is whole or it is not a translation. A page whose title is Polish and whose body
// is English is worse than an honest English page, because nothing tells the reader which they have.
for (const locale of TRANSLATED_LOCALES) {
  for (const slug of CRITICAL_SLUGS) {
    const page = docsPage(slug, locale);
    if (!page?.translated) continue;
    const english = docsPage(slug, 'en');
    if (page.title === english.title && slug !== 'quickstart') findings.push(`${slug}/${locale}: title is not translated`);
    if (page.purpose === english.purpose) findings.push(`${slug}/${locale}: purpose is not translated`);
    if (page.body === english.body) findings.push(`${slug}/${locale}: body is the English one`);
    const codeBlocks = page.body.filter((block) => block.kind === 'code').map((block) => block.text);
    const englishCode = english.body.filter((block) => block.kind === 'code').map((block) => block.text);
    // Commands must survive translation untouched. A translated flag is a broken instruction.
    for (const [index, block] of codeBlocks.entries()) {
      const source = englishCode[index];
      if (source === undefined) continue;
      const strip = (text) => text.replace(/#.*$/gmu, '').replace(/<[^>]*>/gu, '').replace(/\s+/gu, ' ').trim();
      if (strip(block) !== strip(source)) {
        findings.push(`${slug}/${locale}: a command differs from the English original`);
      }
    }
  }
}

// 4. The notice exists in every locale, and the non-English ones are not the English string.
for (const locale of LOCALES) {
  const chrome = docsChrome[locale];
  if (!chrome) { findings.push(`${locale}: no portal chrome`); continue; }
  for (const key of ['englishOnly', 'englishBody', 'heading', 'contents', 'search', 'previous', 'next']) {
    if (!chrome[key]) findings.push(`${locale}: portal chrome is missing "${key}"`);
  }
  if (locale !== 'en' && chrome.englishOnly === docsChrome.en.englishOnly) {
    findings.push(`${locale}: the language notice is still the English string`);
  }
}

// 5. Every untranslated page in a translated locale must be reachable and flagged; every translated
// one must not be flagged. This is the assertion that catches the notice drifting out of step.
for (const locale of TRANSLATED_LOCALES) {
  const contents = docsIndexFor(locale);
  if (contents.length !== DOCS_PAGES.length) findings.push(`${locale}: contents list is incomplete`);
  const translated = contents.filter((entry) => entry.translated).map((entry) => entry.slug).sort();
  const expected = [...CRITICAL_SLUGS].sort();
  if (JSON.stringify(translated) !== JSON.stringify(expected)) {
    findings.push(`${locale}: translated set is ${translated.join(',')}, expected ${expected.join(',')}`);
  }
}

// 6. The ACME walkthrough states the figures the product actually produces, in every language.
//
// Nothing here is written down twice. The catalogue counts come from the dataset generator that feeds the shipped sample
// files; the outcome split, the number of rejected rows and the two packaging records of the findings are read out of the
// complete demonstration test (`demo-full-e2e.mjs`, which asserts them exactly against a real run); the minimum and the levels of
// the guide rule are read out of its rule package; the two corrected materials come from the correction file of the sample. A
// figure on the page that no longer matches any of them fails here rather than on someone's screen.
//
// Version 2.0.0 promises no figure for a deployment seeded by bootstrap-acme (the rule in force decides), so the page quotes none.

const E2E_SCRIPT = 'scripts/validation/demo-full-e2e.mjs';
const GUIDE_RULE = 'docs/examples/demonstration-guide-rule-package.json';
const e2eSource = readFileSync(E2E_SCRIPT, 'utf8');
const outcomesOf = (name) => {
  const match = new RegExp(`${name} = Object\\.freeze\\(\\{ PASS: (\\d+), FAIL: (\\d+), UNKNOWN: (\\d+), NOT_APPLICABLE: (\\d+) \\}\\)`, 'u').exec(e2eSource);
  if (!match) { findings.push(`could not read ${name} from ${E2E_SCRIPT}`); return [NaN, NaN, NaN, NaN]; }
  return match.slice(1, 5).map(Number);
};
const initialOutcome = outcomesOf('EXPECTED_INITIAL');
const remediatedOutcome = outcomesOf('EXPECTED_REMEDIATED');
const rejectedMatch = /assert\.equal\(invalid\.body\.rejectedRows, (\d+)\)/u.exec(e2eSource);
const decisionMatch = /\['(ACME-PKG-\d+)', '(ACME-PKG-\d+)'\]\.map/u.exec(e2eSource);
if (!rejectedMatch || !decisionMatch) findings.push(`could not read the rejected rows or the two findings from ${E2E_SCRIPT}`);
const blocking = [decisionMatch?.[1], decisionMatch?.[2]];

let ruleMinimum = NaN;
let ruleLevels = [];
try {
  const rule = JSON.parse(readFileSync(GUIDE_RULE, 'utf8')).rules[0];
  ruleMinimum = rule.checks[0].value;
  ruleLevels = rule.applicability.packagingLevels;
} catch { findings.push(`could not read the guide rule from ${GUIDE_RULE}`); }

const testing = await import('@openppwr/testing');
const fixes = testing.ACME_GUIDE_MATERIAL_FIXES ?? [];
if (fixes.length !== 2 || fixes[0].isPlastic !== true || fixes[1].isPlastic !== false) findings.push('the correction of the sample no longer states one plastic and one material that is not a plastic');

const catalog = createAcmeCatalog();
const sampleRecords = createAcmeValidJsonImportV2().packaging;
const supplementalRows = createAcmeSupplementalCsv().split('\n').filter((line) => line && !line.startsWith('#')).length - 1;
const versionOneInvalidRows = createAcmeInvalidImportV2().packaging.length;

// The page prints the first and the second assessment twice each: in the steps and under the expected result.
const OUTCOME_SEQUENCE = [initialOutcome, remediatedOutcome, initialOutcome, remediatedOutcome];
const OUTCOME_PATTERN = /(\d+) PASS, (\d+) FAIL, (\d+) UNKNOWN (?:and|i|und) (\d+) NOT APPLICABLE/gu;

// Each claim is a figure the reader acts on, pinned to the sentence that carries it. A rewrite that drops the sentence fails as
// loudly as a rewrite that changes the number, which is the point: the figures may not quietly leave the page either.
const FIGURE_CLAIMS = [
  {
    what: 'the catalogue of the valid sample file',
    expected: [sampleRecords.length, catalog.materials.length, catalog.components.length, sampleRecords.length, catalog.suppliers.length],
    en: /(\d+) packaging records, (\d+) materials, (\d+) components, (\d+) bills of material and (\d+) suppliers/u,
    pl: /(\d+) rekordów opakowań, (\d+) materiałów, (\d+) komponentów, (\d+) struktur BOM i (\d+) dostawców/u,
    de: /(\d+) Verpackungsdatensätze, (\d+) Materialien, (\d+) Komponenten, (\d+) Stücklisten und (\d+) Lieferanten/u,
  },
  {
    what: 'the complete portfolio and what the supplemental file adds',
    expected: [supplementalRows, catalog.packaging.length, catalog.packaging.length],
    en: /adds (\d+) packaging records and brings the portfolio to (\d+) packaging records and (\d+) bills of material/u,
    pl: /dodaje (\d+) rekordy opakowań i doprowadza portfolio do (\d+) rekordów opakowań i (\d+) struktur BOM/u,
    de: /fügt (\d+) Verpackungsdatensätze hinzu und bringt das Portfolio auf (\d+) Verpackungsdatensätze und (\d+) Stücklisten/u,
  },
  {
    what: 'the minimum of the guide rule',
    expected: [ruleMinimum],
    en: /at least (\d+) % for packaging of the levels/u,
    pl: /co najmniej (\d+) % dla opakowań poziomów/u,
    de: /mindestens (\d+) % beträgt/u,
  },
  {
    what: 'the packaging levels of the guide rule',
    expected: ruleLevels,
    en: /levels (\w+) and (\w+)\./u,
    pl: /poziomów (\w+) i (\w+)\./u,
    de: /Stufen (\w+) und (\w+) mindestens/u,
  },
  {
    what: 'the two materials of the correction file',
    expected: [fixes[0]?.id, fixes[0]?.recycledContentPct, fixes[1]?.id],
    en: /states (ACME-MAT-\d+) with (\d+) % recycled content and (ACME-MAT-\d+) as not a plastic/u,
    pl: /podaje (ACME-MAT-\d+) z (\d+) % recyklatu i (ACME-MAT-\d+) jako nie tworzywo/u,
    de: /nennt (ACME-MAT-\d+) mit (\d+) % Rezyklat und (ACME-MAT-\d+) als keinen Kunststoff/u,
  },
  {
    what: 'the rows the invalid sample rejects in version 2 and in version 1',
    expected: [Number(rejectedMatch?.[1]), versionOneInvalidRows],
    en: /(\d+) rows carry an error, not (\d+) as in version 1/u,
    pl: /Błąd ma (\d+) wierszy, a nie (\d+) jak w wersji 1/u,
    de: /(\d+) Zeilen tragen einen Fehler, nicht (\d+) wie in Version 1/u,
  },
  {
    what: 'which catalogue the expected result belongs to',
    expected: [catalog.packaging.length],
    en: /On the (\d+) packaging records the assessment reads/u,
    pl: /Na (\d+) rekordach opakowań ocena daje/u,
    de: /Auf den (\d+) Verpackungsdatensätzen ergibt die Bewertung/u,
  },
];

// Not a figure, but the statement a reader loses money on if it is wrong: reset empties the environment, and nothing puts the seeded
// demonstration back, because bootstrap cannot run twice.
const RESET_CLAIM = {
  what: 'that reset empties the environment and nothing re-seeds it',
  en: /Reset empties the environment\.[\s\S]*?nothing re-seeds it afterwards/u,
  pl: /Reset opróżnia środowisko\.[\s\S]*?nic go później nie zasiewa ponownie/u,
  de: /Zurücksetzen leert die Umgebung\.[\s\S]*?nichts befüllt sie danach erneut/u,
};

for (const locale of LOCALES) {
  const page = docsPage('acme-walkthrough', locale);
  if (!page) { findings.push(`acme-walkthrough/${locale}: page missing`); continue; }
  const text = page.body
    .map((block) => (block.kind === 'ul' ? block.items.join('\n') : block.text))
    .join('\n');

  const printed = [...text.matchAll(OUTCOME_PATTERN)].map((match) => match.slice(1, 5).map(Number));
  if (JSON.stringify(printed) !== JSON.stringify(OUTCOME_SEQUENCE)) {
    findings.push(`acme-walkthrough/${locale}: assessment outcomes read ${printed.map((row) => row.join('/')).join(' then ') || '(none)'}; the demonstration test asserts ${OUTCOME_SEQUENCE.map((row) => row.join('/')).join(' then ')}`);
  }

  for (const claim of FIGURE_CLAIMS) {
    const match = claim[locale].exec(text);
    if (!match) { findings.push(`acme-walkthrough/${locale}: no longer states ${claim.what}`); continue; }
    const stated = match.slice(1).map(String);
    if (stated.join(',') !== claim.expected.map(String).join(',')) {
      findings.push(`acme-walkthrough/${locale}: states ${stated.join('/')} for ${claim.what}; the product produces ${claim.expected.join('/')}`);
    }
  }

  for (const id of blocking) {
    if (!text.includes(id)) findings.push(`acme-walkthrough/${locale}: does not name ${id}, one of the records the first assessment leaves open`);
  }

  if (!RESET_CLAIM[locale].test(text)) findings.push(`acme-walkthrough/${locale}: no longer states ${RESET_CLAIM.what}`);
}

if (findings.length) {
  console.error(`DOCS_LANGUAGE_FAIL findings=${findings.length}`);
  for (const finding of findings) console.error(`  ${finding}`);
  process.exitCode = 1;
} else {
  console.log(`DOCS_LANGUAGE_PASS areas=${DOCS_PAGES.length} translated=${CRITICAL_SLUGS.length} locales=${LOCALES.join(',')} acme_figures=${(FIGURE_CLAIMS.length + 1) * LOCALES.length + LOCALES.length} initial=${initialOutcome.join("/")} remediated=${remediatedOutcome.join("/")}`);
}
