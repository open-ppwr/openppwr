import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ART_9_1_APPLIES_FROM, buildCompostabilitySection, computeArt91Format, computeCompostabilityDocumentation, computeHomeComposting, computeIndustrialCompostability,
} from '../src/compostability.mjs';

const FILE = 'f-1';
const industrial = (extra = {}) => ({ id: 'i1', supersedesId: null, compostingKind: 'industrial', countryCode: null, compatible: true, standardReference: 'EN 13432', evidenceId: FILE, ...extra });
const home = (countryCode, extra = {}) => ({ id: `h-${countryCode}`, supersedesId: null, compostingKind: 'home', countryCode, compatible: true, standardReference: 'NF T51-800', evidenceId: FILE, ...extra });
const need = (countryCode, required = true) => ({ id: `r-${countryCode}`, supersedesId: null, countryCode, required });
const citable = new Set([FILE]);

test('the date is the one of the text', () => assert.equal(ART_9_1_APPLIES_FROM, '2028-02-12'));

test('format: one stated format applies; two stated "no" do not; anything else is unknown, never "does not apply"', () => {
  assert.equal(computeArt91Format({ declaration: { beverageBagOrSoftSingleServeUnit: true, stickyLabelFruitVegetables: null } }).applies, true);
  assert.equal(computeArt91Format({ declaration: { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: false } }).applies, false);
  assert.equal(computeArt91Format({ declaration: { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: null } }).applies, null);
  assert.equal(computeArt91Format({ declaration: { beverageBagOrSoftSingleServeUnit: null, stickyLabelFruitVegetables: null } }).applies, null);
  assert.equal(computeArt91Format({ declaration: null }).applies, null);
  assert.equal(computeArt91Format({}).reason, 'format_not_stated');
});

test('industrial: a named standard and a citable file give true; no statement is null', () => {
  assert.equal(computeIndustrialCompostability({ statements: [industrial()], citableEvidenceIds: citable }).stated, true);
  assert.equal(computeIndustrialCompostability({ statements: [], citableEvidenceIds: citable }).stated, null);
});

test('industrial negative controls: a file of another packaging, an expired or rejected file (not in the citable set) is unknown, not true', () => {
  const result = computeIndustrialCompostability({ statements: [industrial({ evidenceId: 'other-packaging-file' })], citableEvidenceIds: citable });
  assert.equal(result.stated, null);
  assert.equal(result.reason, 'evidence_not_citable');
  assert.equal(computeIndustrialCompostability({ statements: [industrial({ evidenceId: null })], citableEvidenceIds: citable }).reason, 'evidence_missing');
  assert.equal(computeIndustrialCompostability({ statements: [industrial({ standardReference: '  ' })], citableEvidenceIds: citable }).reason, 'standard_not_named');
});

test('industrial: a recorded "not compatible" is read without a file (it is not hidden by a missing one)', () => {
  const result = computeIndustrialCompostability({ statements: [industrial({ compatible: false, evidenceId: null, standardReference: null })], citableEvidenceIds: new Set() });
  assert.equal(result.stated, false);
});

test('industrial: a corrected statement replaces the one it names', () => {
  const corrected = industrial({ id: 'i2', supersedesId: 'i1', compatible: false });
  assert.equal(computeIndustrialCompostability({ statements: [industrial(), corrected], citableEvidenceIds: citable }).stated, false);
});

test('home: only markets that require it count; a market without a recorded requirement is not "not required"', () => {
  const settled = computeHomeComposting({ markets: ['DE', 'PL'], requirements: [need('DE'), need('PL', false)], statements: [home('DE')], citableEvidenceIds: citable });
  assert.equal(settled.requiredMarketCount, 1);
  assert.equal(settled.incompatibleMarketCount, 0);
  const unknownMarket = computeHomeComposting({ markets: ['DE', 'FR'], requirements: [need('DE')], statements: [home('DE')], citableEvidenceIds: citable });
  assert.equal(unknownMarket.requiredMarketCount, 1, 'DE requires it; FR is not settled');
  assert.equal(unknownMarket.incompatibleMarketCount, null, 'FR is not settled, so zero violations is not known');
  assert.equal(computeHomeComposting({ markets: ['FR'], requirements: [], statements: [], citableEvidenceIds: citable }).requiredMarketCount, null);
  assert.equal(computeHomeComposting({ markets: [], requirements: [], statements: [], citableEvidenceIds: citable }).requiredMarketCount, null);
  assert.equal(computeHomeComposting({ markets: ['PL'], requirements: [need('PL', false)], statements: [], citableEvidenceIds: citable }).requiredMarketCount, 0);
});

test('home: a recorded "not compatible" is counted although another market is unsettled (the violation is not hidden)', () => {
  const result = computeHomeComposting({ markets: ['DE', 'FR'], requirements: [need('DE')], statements: [home('DE', { compatible: false })], citableEvidenceIds: citable });
  assert.equal(result.incompatibleMarketCount, 1);
});

test('home: a statement of another country does not settle this market', () => {
  const result = computeHomeComposting({ markets: ['DE'], requirements: [need('DE')], statements: [home('FR')], citableEvidenceIds: citable });
  assert.equal(result.perMarket[0].state, 'statement_missing');
  assert.equal(result.incompatibleMarketCount, null);
});

test('documentation: complete only with format, standard, result and file; an element not recorded is unknown, never a breach', () => {
  const format = computeArt91Format({ declaration: { beverageBagOrSoftSingleServeUnit: true, stickyLabelFruitVegetables: null } });
  const full = computeIndustrialCompostability({ statements: [industrial()], citableEvidenceIds: citable });
  assert.deepEqual(computeCompostabilityDocumentation({ format, industrial: full, home: computeHomeComposting({ markets: [] }) }), { complete: true, missing: [] });
  const noFile = computeIndustrialCompostability({ statements: [industrial({ evidenceId: null })], citableEvidenceIds: citable });
  const partial = computeCompostabilityDocumentation({ format, industrial: noFile, home: computeHomeComposting({ markets: [] }) });
  assert.equal(partial.complete, null);
  assert.deepEqual(partial.missing, ['industrial_evidence']);
  const none = computeCompostabilityDocumentation({ format, industrial: computeIndustrialCompostability({ statements: [] }), home: computeHomeComposting({ markets: [] }) });
  assert.deepEqual(none.missing, ['industrial_result']);
  const homeGap = computeCompostabilityDocumentation({ format, industrial: full, home: computeHomeComposting({ markets: ['DE'], requirements: [need('DE')], statements: [], citableEvidenceIds: citable }) });
  assert.deepEqual(homeGap.missing, ['home_result:DE']);
});

test('the section is printed only for the formats of Article 9(1)', () => {
  const yes = computeArt91Format({ declaration: { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: true } });
  const no = computeArt91Format({ declaration: { beverageBagOrSoftSingleServeUnit: false, stickyLabelFruitVegetables: false } });
  assert.equal(buildCompostabilitySection({ format: yes }).printed, true);
  assert.equal(buildCompostabilitySection({ format: no }).printed, false);
  assert.equal(buildCompostabilitySection({ format: computeArt91Format({}) }).printed, false);
});

test('documentation: a recorded "not compatible" result is not a demonstration, neither for industrial nor for home composting', () => {
  const format = computeArt91Format({ declaration: { beverageBagOrSoftSingleServeUnit: true, stickyLabelFruitVegetables: null } });
  const noHome = computeHomeComposting({ markets: [] });
  const bad = computeIndustrialCompostability({ statements: [industrial({ compatible: false })], citableEvidenceIds: citable });
  assert.equal(bad.stated, false);
  assert.deepEqual(computeCompostabilityDocumentation({ format, industrial: bad, home: noHome }), { complete: null, missing: ['industrial_recorded_not_compatible'] });
  const good = computeIndustrialCompostability({ statements: [industrial()], citableEvidenceIds: citable });
  const badHome = computeHomeComposting({ markets: ['DE'], requirements: [need('DE')], statements: [home('DE', { compatible: false })], citableEvidenceIds: citable });
  assert.deepEqual(computeCompostabilityDocumentation({ format, industrial: good, home: badHome }), { complete: null, missing: ['home_recorded_not_compatible:DE'] });
});
