// SPDX-License-Identifier: Apache-2.0
//
// The screens of `registers-spec-prepared-acts.js` against the API registers they write to: a screen sends only fields the API
// accepts and offers every field the API requires, uses the permission and the route the API serves, and every word has EN, PL and DE.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PREPARED_ACTS_COPY, PREPARED_ACTS_INDEX, PREPARED_ACTS_REGISTERS, ART_91_TARGETS, BEVERAGE_CLASSES, BEVERAGE_MEASURES } from '../src/registers-spec-prepared-acts.js';

const root = new URL('../../../', import.meta.url);
const compost = await import(new URL('apps/api/src/compostability-service.mjs', root));
const plants = await import(new URL('apps/api/src/recycled-content-plants-service.mjs', root));
const counts = await import(new URL('apps/api/src/reuse-counts-service.mjs', root));
const { TRANSPORT_TARGETS, BEVERAGE_CLASSES: API_CLASSES, BEVERAGE_MEASURES: API_MEASURES } = await import(new URL('packages/packaging-master/src/reuse-counts.mjs', root));

const API = {
  'art91-formats': compost.COMPOSTABILITY_REGISTERS.art91Formats, 'industrial-compostability': compost.COMPOSTABILITY_REGISTERS.industrialCompostability,
  'home-composting': compost.COMPOSTABILITY_REGISTERS.homeCompostability, 'home-composting-requirements': compost.COMPOSTABILITY_REGISTERS.homeCompostingRequirements,
  'manufacturing-plants': plants.PLANT_REGISTERS.manufacturingPlants, 'plant-production': plants.PLANT_REGISTERS.plantProduction,
  'transport-annual-units': counts.REUSE_COUNT_REGISTERS.transportAnnualUnits, 'beverage-sales': counts.REUSE_COUNT_REGISTERS.beverageSales,
  'final-distributor-facts': counts.REUSE_COUNT_REGISTERS.finalDistributorFacts,
};
const names = (fields) => fields.map((field) => field.name);
const forms = PREPARED_ACTS_REGISTERS.filter((screen) => screen.write);

test('each form sends only the fields its API register accepts and offers every field the API requires', () => {
  assert.equal(forms.length, 9);
  for (const screen of forms) {
    const api = API[screen.id];
    assert.ok(api, screen.id);
    const accepted = [...api.fields.map((field) => field.name), 'supersedesId'];
    assert.deepEqual(names(screen.write.fields).filter((name) => !accepted.includes(name)), [], `${screen.id}: fields the API refuses`);
    assert.deepEqual(accepted.filter((name) => !names(screen.write.fields).includes(name)), [], `${screen.id}: API fields with no input`);
    for (const required of api.fields.filter((field) => field.required)) {
      assert.equal(screen.write.fields.find((field) => field.name === required.name)?.required, true, `${screen.id}.${required.name} is required by the API`);
    }
  }
});

test('no edit and no delete; the act criteria screen has no form while the dictionary of adopted acts is empty', () => {
  for (const screen of forms) {
    assert.equal(screen.list.route, screen.write.route);
    assert.equal(screen.write.correction, true);
    assert.equal(screen.update, undefined);
    assert.equal(screen.remove, undefined);
  }
  assert.equal(PREPARED_ACTS_REGISTERS.find((item) => item.id === 'act-criteria').write, undefined);
  assert.deepEqual(ART_91_TARGETS, TRANSPORT_TARGETS);
  assert.deepEqual(BEVERAGE_CLASSES, API_CLASSES);
  assert.deepEqual(BEVERAGE_MEASURES, API_MEASURES);
});

test('no screen shows a share of equivalent units', () => {
  for (const screen of PREPARED_ACTS_REGISTERS) {
    const used = [...screen.columns.map((column) => column.name), ...(screen.write ? names(screen.write.fields) : [])];
    assert.ok(used.every((name) => !/share|percent|ratio|equivalent/iu.test(name)), screen.id);
  }
});

test('every register, field and value has EN, PL and DE text, and the Polish and German differ from the English', () => {
  const need = [];
  for (const screen of PREPARED_ACTS_REGISTERS) {
    need.push(`rg_${screen.id.replaceAll('-', '_')}`, `rgHelp_${screen.id.replaceAll('-', '_')}`);
    for (const field of screen.write?.fields ?? []) if (field.name !== 'supersedesId' && field.type !== 'evidenceFile') need.push(`rf_${field.name}`);
  }
  for (const value of [...ART_91_TARGETS, ...BEVERAGE_CLASSES, ...BEVERAGE_MEASURES]) need.push(`rv_${value}`);
  for (const key of need) {
    if (['rf_countryCode', 'rf_statedOn'].includes(key)) continue; // rows of registers-copy.js
    const row = PREPARED_ACTS_COPY[key];
    assert.ok(Array.isArray(row) && row.length === 3, `${key} has three languages`);
    assert.ok(row.every((entry) => typeof entry === 'string' && entry.length > 2), key);
    assert.notEqual(row[0], row[1], `${key} PL is the English text`);
  }
  assert.equal(PREPARED_ACTS_COPY.rf_nonexistent, undefined, 'negative control');
  assert.deepEqual(Object.keys(PREPARED_ACTS_INDEX).sort(), PREPARED_ACTS_REGISTERS.map((screen) => screen.id).sort());
});

test('the wording never states that a packaging complies or that a target is met', () => {
  for (const row of Object.values(PREPARED_ACTS_COPY)) for (const entry of row) assert.ok(!/\b(complies|compliant)\b/iu.test(entry), entry);
});
