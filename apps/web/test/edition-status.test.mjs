// One status per edition, everywhere, in all three languages.
//
// The statuses of the editions used to be written out by hand on the home page, the pricing page, the roadmap, the page metadata and
// the documentation. Community stayed "Beta" after four stable releases, Cloud stayed "Private Beta" with no installation behind it,
// and the roadmap still announced a first public release. `src/edition-status.js` is now the only place a status is chosen.
//
// This test reads every site text in every language and fails when an edition is named with a status other than the one in that
// source, when a status word that no edition has any more appears, or when a sentence known to be out of date comes back.
// Each rule has a negative control: a text that breaks it must be reported.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';

register('./jsx-loader.mjs', import.meta.url);
const { EDITIONS, EDITION_STATUS, STATUS_LABELS } = await import('../src/edition-status.js');
const { pageCopy, commonCopy, SITE_ROUTES } = await import('../src/site-content.js');
const { pageSections } = await import('../src/site-sections.js');
const { metaFor } = await import('../src/site-meta.js');
const { DOCS_PAGES } = await import('../src/docs-content.js');
const { RELEASE } = await import('../src/release-info.js');
const { DOCS_PL } = await import('../src/docs-content-pl.js');
const { DOCS_DE } = await import('../src/docs-content-de.js');

const LOCALES = ['en', 'pl', 'de'];
const NAMES = { community: 'Community', cloud: 'Cloud', connect: 'Connect', regulatory: 'Regulatory', enterprise: 'Enterprise', services: 'Services' };

const collectStrings = (value, out = []) => {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) collectStrings(item, out);
  return out;
};

const docsTexts = (locale) => {
  if (locale === 'pl') return collectStrings(DOCS_PL);
  if (locale === 'de') return collectStrings(DOCS_DE);
  return collectStrings(DOCS_PAGES);
};

const siteTexts = (locale) => [
  ...collectStrings(pageCopy[locale]),
  ...collectStrings(pageSections[locale]),
  ...collectStrings(SITE_ROUTES.map((route) => metaFor(locale, route))),
  ...docsTexts(locale),
];

// "OpenPPWR Cloud — Planned", "SAP Connect — Early access", "Community — Available": an edition, a dash, a status label.
const NAMED = new RegExp(`\\b(Community|Cloud|Connect|Regulatory|Enterprise)(?: \\d[\\d.]*)? [—-] ([^.;,'|\\]]+)`, 'gu');
const allLabels = (locale) => Object.values(STATUS_LABELS[locale]);

// The status an edition is named with, for every "<Edition> — <label>" the texts contain. Returns the offending pairs.
function wrongStatuses(texts, locale) {
  const wrong = [];
  const labels = allLabels(locale);
  for (const text of texts) {
    for (const match of text.matchAll(NAMED)) {
      const edition = Object.keys(NAMES).find((key) => NAMES[key] === match[1]);
      const said = labels.find((label) => match[2].startsWith(label));
      if (!said) continue; // "Cloud — managed OpenPPWR": not a status
      if (said !== STATUS_LABELS[locale][EDITION_STATUS[edition]]) wrong.push(`${match[0]} (expected ${STATUS_LABELS[locale][EDITION_STATUS[edition]]})`);
    }
  }
  return wrong;
}

test('every status the editions use has a label in all three languages', () => {
  for (const edition of EDITIONS) {
    for (const locale of LOCALES) assert.ok(STATUS_LABELS[locale][EDITION_STATUS[edition]], `${edition} ${locale}`);
  }
  assert.deepEqual(new Set(Object.keys(STATUS_LABELS.en)), new Set(Object.keys(STATUS_LABELS.pl)));
  assert.deepEqual(new Set(Object.keys(STATUS_LABELS.en)), new Set(Object.keys(STATUS_LABELS.de)));
});

test('the common labels are the labels of the single source, and no retired status remains', () => {
  for (const locale of LOCALES) {
    for (const [key, label] of Object.entries(STATUS_LABELS[locale])) assert.equal(commonCopy[locale][key], label, `${locale} ${key}`);
    for (const retired of ['beta', 'privateBeta', 'regulatoryDependency']) assert.equal(commonCopy[locale][retired], undefined, `${locale} ${retired}`);
  }
});

test('an edition page carries the status of its edition', () => {
  for (const locale of LOCALES) {
    for (const edition of EDITIONS) {
      if (pageCopy[locale][edition]) assert.equal(pageCopy[locale][edition].status, EDITION_STATUS[edition], `${locale} ${edition}`);
    }
  }
});

test('no page and no metadata names an edition with another status than the source', () => {
  for (const locale of LOCALES) assert.deepEqual(wrongStatuses(siteTexts(locale), locale), [], locale);
});

test('negative control: a wrong status next to an edition is reported', () => {
  assert.equal(wrongStatuses(['OpenPPWR Cloud — Private Beta, manual onboarding', 'OpenPPWR Cloud — Planned'], 'en').length, 0, 'an unknown label is not a status');
  assert.equal(wrongStatuses(['OpenPPWR Cloud — Available'], 'en').length, 1);
  assert.equal(wrongStatuses(['OpenPPWR Connect — Planned'], 'en').length, 1);
  assert.equal(wrongStatuses(['OpenPPWR Regulatory — W przygotowaniu'], 'pl').length, 1);
  assert.equal(wrongStatuses(['Community 1.4.0 — Verfügbar', 'Community — Geplant'], 'de').length, 1);
});

test('the pricing and roadmap sections name every paid edition with its status', () => {
  for (const locale of LOCALES) {
    const pricing = collectStrings(pageSections[locale].pricing).join('\n');
    const roadmap = collectStrings(pageSections[locale].roadmap).join('\n');
    for (const edition of ['cloud', 'connect', 'regulatory']) {
      const label = STATUS_LABELS[locale][EDITION_STATUS[edition]];
      assert.ok(pricing.includes(`${NAMES[edition]} — ${label}`), `${locale} pricing ${edition}`);
    }
    assert.ok(roadmap.includes(`Community ${RELEASE.version} — ${STATUS_LABELS[locale].available}`), `${locale} roadmap names the current release`);
    for (const label of Object.values(STATUS_LABELS[locale]).filter((l) => l !== STATUS_LABELS[locale].preview || roadmap.includes(l))) {
      assert.ok(roadmap.includes(label), `${locale} roadmap defines "${label}"`);
    }
  }
});

// Sentences that were true once and are not any more. Each is checked per language on all site texts.
const STALE = [
  /Private\s?Beta/iu,
  /Private\s?Alpha/iu,
  /preparing (the )?first public release/iu,
  /przygotowani[ea] pierwszego publicznego/iu,
  /Vorbereitung der ersten öffentlichen/iu,
  /No connector exists/iu,
  /Konektor jeszcze nie istnieje/u,
  /Es existiert noch kein Konnektor/u,
  /small transparent demonstration rule/iu,
  /access-controlled/iu,
  /request access/iu,
  /Fragen Sie den Zugang an/iu,
  /within roughly 24 hours/iu,
  /w ciągu około 24 godzin/iu,
  /in etwa 24 Stunden/iu,
  /in this beta/iu,
  /w tej becie/iu,
  /in dieser Beta/iu,
  /Community beta release/iu,
  /Regulatory dependency|Zależność regulacyjna|Regulatorische Abhängigkeit/iu,
  /authenticated at the edge|uwierzytelniany na brzegu|am Netzwerkrand/iu,
  /blocking the access-layer cookies|Zablokowanie plików warstwy dostępu|Cookies der Zugangsschicht blockiert/iu,
  /29 July 2026|29 lipca 2026|29\. Juli 2026/iu,
];

test('no outdated sentence is left on the site, in any language', () => {
  for (const locale of LOCALES) {
    const found = [];
    for (const text of siteTexts(locale)) for (const pattern of STALE) if (pattern.test(text)) found.push(`${pattern}: ${text.slice(0, 80)}`);
    assert.deepEqual(found, [], locale);
  }
});

test('negative control: the outdated-sentence list recognises the old wording', () => {
  const old = ['Cloud — Private Beta', 'The demonstration we host is access-controlled', 'resets, within roughly 24 hours', 'Community — Beta, preparing first public release'];
  for (const text of old) assert.ok(STALE.some((pattern) => pattern.test(text)), text);
});

test('the demo page does not promise a time for the reset and does not ask for a request', () => {
  for (const locale of LOCALES) {
    const demo = collectStrings(pageSections[locale].demo).join('\n');
    assert.match(demo, /demo\.openppwr\.eu/u, locale);
    assert.doesNotMatch(demo, /\b24\b/u, locale);
  }
});
