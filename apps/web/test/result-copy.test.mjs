// The result screens print the answer of the API field by field. Every field name and code their response contracts
// can carry has a label in the three languages; without one the screen shows the raw name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inventory } from '../../../scripts/validation/api-inventory.mjs';
import { translate } from '../src/i18n.js';

const ROUTES = ['act-criteria', 'reuse-counts/transport'].map((route) => `/v2/${route}`)
  .concat(['compostability', 'minimisation', 'reuse-system-obligations', 'component-facts', 'epr-rule-inputs', 'epr-registration-inputs']
    .map((route) => `/v2/packaging/:id/${route}`));

function walk(schema, keys, codes) {
  if (!schema || typeof schema !== 'object') return;
  for (const variant of [...(schema.anyOf || []), ...(schema.oneOf || []), ...(schema.allOf || [])]) walk(variant, keys, codes);
  for (const [name, property] of Object.entries(schema.properties || {})) { keys.add(name); walk(property, keys, codes); }
  if (typeof schema.additionalProperties === 'object') walk(schema.additionalProperties, keys, codes);
  if (schema.items) walk(schema.items, keys, codes);
  for (const value of [...(schema.enum || []), ...(schema.const === undefined ? [] : [schema.const])]) if (typeof value === 'string') codes.add(value);
}

test('every field name and code of the result screens has a label in en, pl and de', () => {
  const keys = new Set(), codes = new Set(), entries = inventory().entries;
  for (const path of ROUTES) {
    const entry = entries.find((candidate) => candidate.method === 'get' && candidate.path === path);
    assert.ok(entry, `control: the route ${path} exists`);
    walk(entry.response.schema, keys, codes);
  }
  assert.ok(keys.size > 100 && codes.size > 50, `control: the contracts were read (${keys.size} names, ${codes.size} codes)`);
  const missing = [];
  for (const locale of ['en', 'pl', 'de']) {
    const has = (key) => translate(locale, key) !== key;
    for (const name of keys) if (!has(`rf_${name}`)) missing.push(`${locale} rf_${name}`);
    for (const code of codes) if (!has(`rr_${code}`) && !has(`rv_${code}`)) missing.push(`${locale} ${code}`);
  }
  assert.deepEqual(missing, []);
});
