// The `/v2` contract of the append-only registers, over the real `/v1` handlers and a row built from each register's own shape.

import { test } from 'node:test';
import { eprReferences, deemedManufacturerFacts, reuseSystems } from '../src/producer-facts-service.mjs';
import { formatClassifications, formatDerogations } from '../src/restricted-formats-service.mjs';
import { S4B_REGISTERS_DESCRIPTORS } from '../src/v2-contract-s4b-registers.mjs';
import { CREATED, ID_A, ID_B, ID_C, PACKAGING, runCase } from './v2-contract-fixture.mjs';

// A row the database would hand over: every field of the register filled with a value of its type.
function rowOf(register, overrides = {}) {
  const row = { id: ID_A, packaging_id: PACKAGING, supersedes_id: null, recorded_by: ID_C, created_at: CREATED, superseded: false };
  for (const field of register.shape.fields) {
    row[field.column] = {
      uuid: ID_B, enum: field.values?.[0], date: '2026-01-02', text: 'text', boolean: true, number: '1.500', integer: field.min ?? 1, country: 'DE',
    }[field.type] ?? null;
  }
  for (const item of register.shape.derived) row[item.column] = 'permitted';
  return { ...row, ...overrides };
}

const listOf = (register, overrides) => [/^\s*SELECT t\.id/u, [rowOf(register, overrides)]];
const onePackaging = [/SELECT 1 FROM packaging WHERE/u, [{ '?column?': 1 }]];
const nothingYet = [/^\s*SELECT 1 FROM \w+ WHERE .*(supersedes_id IS NULL|supersedes_id = )/u, []];
const present = [/^\s*SELECT (1|m\.id|id) FROM (economic_operators|economic_operator_roles|evidence_files|packaging_markets)/u, [{ '?column?': 1, id: ID_B }]];

const post = (key, register, body, extra = []) => ({
  key, body, responders: [onePackaging, listOf(register), ...extra, present, nothingYet],
});

const cases = [
  { key: 'GET /v2/packaging/:id/deemed-manufacturer-facts', responders: [onePackaging, listOf(deemedManufacturerFacts)] },
  post('POST /v2/packaging/:id/deemed-manufacturer-facts', deemedManufacturerFacts, { operatorId: ID_B, operatorRole: 'importer', triggerKind: 'own_name_or_trademark' }),
  { key: 'GET /v2/packaging/:id/epr-references', responders: [onePackaging, listOf(eprReferences)] },
  post('POST /v2/packaging/:id/epr-references', eprReferences, { countryCode: 'DE', registrationReference: 'REG-1' }),
  { key: 'GET /v2/packaging/:id/format-classifications', responders: [onePackaging, listOf(formatClassifications)] },
  post('POST /v2/packaging/:id/format-classifications', formatClassifications, { formatClass: formatClassifications.shape.fields[0].values[0], statedOn: '2026-01-02' }),
  { key: 'GET /v2/packaging/:id/format-derogations', responders: [onePackaging, listOf(formatDerogations)] },
  post('POST /v2/packaging/:id/format-derogations', formatDerogations, { countryCode: 'DE', derogationKind: formatDerogations.shape.fields.find((f) => f.name === 'derogationKind').values[0], annexVRow: 1 }),
  { key: 'GET /v2/reuse-systems', responders: [listOf(reuseSystems)] },
  post('POST /v2/reuse-systems', reuseSystems, { systemName: 'Pool' }),
];

for (const testCase of cases) {
  test(`${testCase.key} answers what its contract says and refuses the roles /v2 refuses`, async () => {
    await runCase(S4B_REGISTERS_DESCRIPTORS, testCase);
  });
}
