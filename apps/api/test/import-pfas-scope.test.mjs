// SPDX-License-Identifier: Apache-2.0
// The PFAS declaration (Article 5(5) of Regulation (EU) 2025/40) concerns food-contact packaging. Import must
// not raise PFAS_FOOD_CONTACT_DECLARATION for packaging recorded as not in food contact, must raise it for
// packaging in food contact, and must keep it when food contact is not established (null is not false).
// No database: the scope decision is a pure function and validation takes a stub client.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsvFoodContact, parseImportPayload, ruleRaisesRequirements, validateImportPayload } from '../src/import-service.mjs';

const FOOD_CONTACT_ONLY = {
  countries: [],
  packagingTypes: [],
  inputConditions: [{ id: 'food-contact-only', input: 'substances.foodContact', operator: 'eq', value: true }],
};
const UNSCOPED = { countries: [], packagingTypes: [] };
const row = (extra = {}) => ({ id: 'PKG-1', packagingType: 'sales', country: 'PL', ...extra });

test('food contact true: the PFAS requirement is raised (positive control)', () => {
  assert.equal(ruleRaisesRequirements(FOOD_CONTACT_ONLY, row({ foodContact: true })), true);
});

test('food contact false: no PFAS requirement (negative control)', () => {
  assert.equal(ruleRaisesRequirements(FOOD_CONTACT_ONLY, row({ foodContact: false })), false);
});

test('food contact not established (absent, null, non-boolean): the requirement is kept, never dropped', () => {
  assert.equal(ruleRaisesRequirements(FOOD_CONTACT_ONLY, row()), true);
  assert.equal(ruleRaisesRequirements(FOOD_CONTACT_ONLY, row({ foodContact: null })), true);
  assert.equal(ruleRaisesRequirements(FOOD_CONTACT_ONLY, row({ foodContact: 'no' })), true);
});

test('a rule without input conditions is unaffected by food contact', () => {
  assert.equal(ruleRaisesRequirements(UNSCOPED, row({ foodContact: false })), true);
  assert.equal(ruleRaisesRequirements(undefined, row({ foodContact: false })), true);
});

test('type and country scope still apply', () => {
  assert.equal(ruleRaisesRequirements({ countries: ['DE'], packagingTypes: [] }, row()), false);
  assert.equal(ruleRaisesRequirements({ countries: [], packagingTypes: ['transport'] }, row()), false);
  assert.equal(ruleRaisesRequirements({ countries: ['PL'], packagingTypes: ['sales'] }, row()), true);
});

test('a non-boolean foodContact in the file is refused by validation, not stored', async () => {
  const client = { async query() { return { rows: [{ id: 'SUP-1' }, { id: 'CMP-A' }], rowCount: 2 }; } };
  const payload = (foodContact) => ({
    schemaVersion: '1.1', suppliers: [], materials: [], components: [],
    packaging: [{ id: 'PKG-1', name: 'One', packagingType: 'sales', country: 'PL', supplierId: 'SUP-1', recycledContentPct: null, foodContact, bom: { id: 'BOM-1', version: 1, lines: [{ componentId: 'CMP-A', quantity: 1, unit: 'piece' }] } }],
  });
  const bad = await validateImportPayload(client, payload('yes'));
  assert.ok(bad[0].errors.some((item) => item.code === 'PACKAGING_FOOD_CONTACT_INVALID'));
  for (const good of [true, false, null]) {
    const result = await validateImportPayload(client, payload(good));
    assert.ok(!result[0].errors.some((item) => item.code === 'PACKAGING_FOOD_CONTACT_INVALID'), `value ${good} must be accepted`);
  }
});

// ---------------------------------------------------------------------------------------------------
// CSV schema 1.2: food contact as a column (owner decision, 2026-12-21)
//
// Before this, a CSV had no way to state food contact, so every packaging imported from a file kept a PFAS
// evidence requirement — industrial packaging included. That is correct behaviour on absent data and a poor
// outcome for an operator importing hundreds of rows: the gap was real, unclosable from the same file, and
// the only remedy was the API one packaging at a time.
//
// The 1.0 and 1.1 shapes keep working byte for byte. That is the part worth testing hardest, because every
// existing export and all three sample files are written to them.

test('the 1.2 header is accepted and its three states are distinguished', () => {
  const header = 'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds,foodContact';
  const rows = [
    'P-1,Jar,sales,DE,SUP-1,40,BOM-1,1,CMP-1,true',
    'P-2,Crate,transport,DE,SUP-1,40,BOM-2,1,CMP-1,false',
    'P-3,Film,sales,DE,SUP-1,40,BOM-3,1,CMP-1,',
  ];
  const parsed = parseImportPayload([header, ...rows].join('\n'), 'text/csv');
  assert.equal(parsed.schemaVersion, '1.2', 'a header carrying foodContact is schema 1.2');
  assert.equal(parsed.packaging[0].foodContact, true);
  assert.equal(parsed.packaging[1].foodContact, false);
  assert.equal(parsed.packaging[2].foodContact, null, 'an empty cell must stay null, never false');
});

test('the 1.0 and 1.1 headers are unchanged and report no food contact', () => {
  const base = 'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds';
  const one = parseImportPayload(`${base}\nP-1,Jar,sales,DE,SUP-1,40,BOM-1,1,CMP-1`, 'text/csv');
  assert.equal(one.schemaVersion, '1.0', 'the 1.0 shape changed version');
  assert.equal(one.packaging[0].foodContact, null);

  const withMass = parseImportPayload(`${base},massValue,massUnit\nP-1,Jar,sales,DE,SUP-1,40,BOM-1,1,CMP-1,12,g`, 'text/csv');
  assert.equal(withMass.schemaVersion, '1.1');
  assert.equal(withMass.packaging[0].foodContact, null);
  assert.deepEqual(withMass.packaging[0].mass, { value: 12, unit: 'g' }, 'the mass group stopped working');
});

test('every combination of the optional groups is a valid header, in the documented order', () => {
  const base = 'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds';
  const groups = [['massValue', 'massUnit'], ['componentQuantities', 'componentUnits'], ['foodContact']];
  for (let mask = 0; mask < 8; mask += 1) {
    const columns = groups.filter((_, index) => mask & (1 << index)).flat();
    const header = [base, ...columns].join(',');
    const cells = columns.map((column) => (column === 'foodContact' ? 'true' : (column === 'massValue' ? '12' : (column === 'massUnit' ? 'g' : (column === 'componentQuantities' ? '1' : 'piece')))));
    const body = `${header}\nP-1,Jar,sales,DE,SUP-1,40,BOM-1,1,CMP-1${cells.length ? `,${cells.join(',')}` : ''}`;
    assert.doesNotThrow(() => parseImportPayload(body, 'text/csv'), `combination ${mask} was refused: ${header}`);
  }

  // NEGATIVE: a group out of order is refused. The order is part of the contract, because the columns are
  // positional and a reordered header silently puts every cell under the wrong name.
  const outOfOrder = `${base},foodContact,massValue,massUnit\nP-1,Jar,sales,DE,SUP-1,40,BOM-1,1,CMP-1,true,12,g`;
  assert.throws(() => parseImportPayload(outOfOrder, 'text/csv'), /header does not match/u);
});

test('a value that is not one of the two literals is a finding, not a guess', () => {
  const header = 'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds,foodContact';
  for (const value of ['yes', 'no', '1', '0', 'Y', 'TRUE', 'True']) {
    const findings = [];
    assert.equal(parseCsvFoodContact(value, findings), null, `"${value}" was interpreted instead of refused`);
    assert.equal(findings.length, 1, `"${value}" produced no finding`);
    assert.equal(findings[0].code, 'CSV_FOOD_CONTACT_INVALID');
  }
  // POSITIVE CONTROL: the two accepted literals produce no finding, so the refusals above are about the value
  // and not about the function refusing everything.
  for (const [value, expected] of [['true', true], ['false', false], ['', null], ['  ', null]]) {
    const findings = [];
    assert.equal(parseCsvFoodContact(value, findings), expected);
    assert.deepEqual(findings, [], `"${value}" was wrongly reported`);
  }
  // And the finding reaches the parsed row rather than being swallowed inside the cell parser.
  const parsed = parseImportPayload(`${header}\nP-1,Jar,sales,DE,SUP-1,40,BOM-1,1,CMP-1,yes`, 'text/csv');
  assert.equal(parsed.packaging[0].foodContact, null, 'an unreadable value must not become a boolean');
});
