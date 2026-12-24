// The `/v2` contract of the packaging routes that tie a packaging to its operators, over the real `/v1` handlers and rows the test
// makes up (no database). `runCase` states what each case proves and which controls make it fail.

import { test } from 'node:test';
import { S4B_HANDOVER_OPERATORS_DESCRIPTORS, S4B_OPERATORS_DESCRIPTORS } from '../src/v2-contract-s4b-operators.mjs';
import { CREATED, ID_A, ID_B, ID_C, PACKAGING, runCase } from './v2-contract-fixture.mjs';

const linkRow = {
  id: ID_A, packaging_id: PACKAGING, operator_id: ID_B, legal_name: 'ACME Packaging GmbH', role: 'manufacturer', valid_from: '2026-01-01', valid_to: null,
  designation_basis: 'own_name_or_trademark', type_number: 'T-1', batch_number: null, serial_number: null, manufacturer_details_location: 'on_packaging',
  importer_details_location: null, created_at: CREATED,
};
const transferRow = {
  id: ID_A, packaging_id: PACKAGING, from_operator_id: ID_B, from_name: 'ACME Packaging GmbH', to_operator_id: ID_C, to_name: 'Beverage Trading Ltd',
  transferred_on: '2026-03-01', document_reference: 'DN-1', reusability: 'single_use', retain_until: '2031-03-01', created_at: CREATED,
};
const verificationRow = {
  id: ID_A, seq: 1, packaging_id: PACKAGING, operator_id: ID_B, operator_role: 'importer', verification_kind: 'art_18_2_b_labelling', verified_on: '2026-03-01',
  outcome: 'confirmed', evidence_id: null, supersedes_id: null, recorded_by: ID_C, created_at: CREATED, superseded: false,
};
const changeRow = {
  id: ID_A, seq: 1, packaging_id: PACKAGING, changed_at: '2026-03-01', change_kind: 'design', change_description: 'The closure was redesigned.',
  conformity_may_be_affected: true, reassessment_required: true, reassessment_assessment_id: null, supersedes_id: null, recorded_by: ID_C, created_at: CREATED, superseded: false,
};
const packagingExists = [/SELECT 1 FROM packaging WHERE/u, [{ '?column?': 1 }]];
const reusablePackaging = [/SELECT reusable FROM packaging WHERE/u, [{ reusable: false }]];

const cases = [
  { key: 'GET /v2/packaging/:id/operators', responders: [packagingExists, [/FROM packaging_operators p\b/u, [linkRow]]] },
  { key: 'GET /v2/packaging/:id/operators', query: '?role=manufacturer', responders: [packagingExists, [/FROM packaging_operators p\b/u, [linkRow]]], roleMatrix: false },
  {
    key: 'POST /v2/packaging/:id/operators',
    body: { operatorId: ID_B, role: 'manufacturer', validFrom: '2026-01-01', designationBasis: 'own_name_or_trademark', typeNumber: 'T-1', manufacturerDetailsLocation: 'on_packaging' },
    responders: [packagingExists, [/SELECT 1 FROM economic_operators/u, [{ '?column?': 1 }]], [/SELECT role FROM economic_operator_roles/u, [{ role: 'manufacturer' }, { role: 'importer' }]], [/FROM packaging_operators p\b/u, [linkRow]]],
  },
  { key: 'GET /v2/packaging/:id/chain-of-custody', responders: [reusablePackaging, [/FROM packaging_chain_of_custody c/u, [transferRow]]] },
  {
    key: 'GET /v2/packaging/:id/chain-of-custody', query: `?operatorId=${ID_B}`, roleMatrix: false,
    responders: [reusablePackaging, [/FROM packaging_chain_of_custody c/u, [transferRow]]],
  },
  {
    key: 'POST /v2/packaging/:id/chain-of-custody',
    body: { fromOperatorId: ID_B, toOperatorId: ID_C, transferredOn: '2026-03-01', documentReference: 'DN-1', reusability: 'single_use' },
    responders: [reusablePackaging, [/FROM economic_operators o WHERE/u, [{ id: ID_B, has_role: true }, { id: ID_C, has_role: true }]], [/FROM packaging_chain_of_custody c/u, [transferRow]]],
  },
  { key: 'GET /v2/packaging/:id/operator-verifications', responders: [packagingExists, [/FROM operator_verifications v\b/u, [verificationRow]]] },
  {
    key: 'POST /v2/packaging/:id/operator-verifications',
    body: { operatorId: ID_B, operatorRole: 'importer', verificationKind: 'art_18_2_b_labelling', verifiedOn: '2026-03-01', outcome: 'confirmed' },
    responders: [packagingExists, [/SELECT 1 FROM economic_operator_roles/u, [{ '?column?': 1 }]], [/FROM operator_verifications v\b/u, [verificationRow]]],
  },
  { key: 'GET /v2/packaging/:id/change-log', responders: [packagingExists, [/FROM packaging_change_log l\b/u, [changeRow]]] },
  {
    key: 'POST /v2/packaging/:id/change-log',
    body: { changedAt: '2026-03-01', changeKind: 'design', changeDescription: 'The closure was redesigned.', conformityMayBeAffected: true, reassessmentRequired: true },
    responders: [packagingExists, [/FROM packaging_change_log l\b/u, [changeRow]]],
  },
];

for (const testCase of cases) {
  test(`${testCase.key}${testCase.query ?? ''} answers what its contract says and refuses the roles /v2 refuses`, async () => {
    await runCase({ ...S4B_OPERATORS_DESCRIPTORS, ...S4B_HANDOVER_OPERATORS_DESCRIPTORS }, testCase);
  });
}
