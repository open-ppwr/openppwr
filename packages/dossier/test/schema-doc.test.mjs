// The JSON schema document of schema 2.0.0 must not drift from the code that judges a dossier.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SUBJECT_KIND_FIELDS, EFFECTS, OUTCOMES, RULE_PACKAGE_FORMATS } from '../src/v2/subjects.mjs';
import { LOCALES } from '../src/v2/catalog.mjs';
import { SCHEMA_VERSIONS_2 } from '../src/v2/validate.mjs';

const schema = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/dossier/DOSSIER_SCHEMA_2.schema.json', import.meta.url)), 'utf8'));
const known = schema.$defs.subject.oneOf.filter((entry) => entry.properties.kind.const);

test('the subject kinds and their fields in the schema document are the ones of the code', () => {
  assert.deepEqual(Object.fromEntries(known.map((entry) => [entry.properties.kind.const, entry.required.filter((field) => field !== 'kind')])), Object.fromEntries(Object.entries(SUBJECT_KIND_FIELDS).map(([kind, fields]) => [kind, [...fields]])));
  for (const entry of known) assert.deepEqual(Object.keys(entry.properties).sort(), ['kind', ...SUBJECT_KIND_FIELDS[entry.properties.kind.const]].sort());
  const open = schema.$defs.subject.oneOf.find((entry) => !entry.properties.kind.const);
  assert.deepEqual(open.properties.kind.not.enum.sort(), Object.keys(SUBJECT_KIND_FIELDS).sort());
});

test('the enumerations of the schema document are the ones of the code', () => {
  assert.deepEqual(schema.$defs.result.properties.outcome.enum, [...OUTCOMES]);
  assert.deepEqual(schema.$defs.result.properties.effect.enum, [...EFFECTS]);
  assert.deepEqual(schema.properties.locale.enum, [...LOCALES]);
  assert.deepEqual(schema.properties.rules.items.properties.packageFormat.enum, [...RULE_PACKAGE_FORMATS]);
  assert.deepEqual(schema.properties.schemaVersion.enum, [...SCHEMA_VERSIONS_2]);
});
