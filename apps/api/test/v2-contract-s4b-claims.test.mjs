// The `/v2` contract of the claims, claims-review, heavy-metal and identification routes, over the real `/v1` handlers and made-up rows.

import { test } from 'node:test';
import { S4B_CLAIMS_DESCRIPTORS } from '../src/v2-contract-s4b-claims.mjs';
import { CREATED, ID_A, ID_B, ID_C, PACKAGING, runCase } from './v2-contract-fixture.mjs';

const packagingExists = [/SELECT 1 FROM packaging WHERE/u, [{ '?column?': 1 }]];
const claimRow = {
  id: ID_A, packaging_id: PACKAGING, claim_text: 'Made of 30% recycled material.', characteristic: 'recycled content', scope: 'packaging_unit', part_reference: null,
  declared_beyond_minimum: true, regulated_property: 'recycled_content', minimum_requirement_reference: null, criterion_or_method_reference: 'EN 15343', evidence_id: null, supersedes_id: null,
  recorded_by: ID_C, created_at: CREATED, superseded: false, withdrawal_reason: null, withdrawn_at: null,
};
const claims = [/FROM packaging_environmental_claims c\b/u, [claimRow]];
const reviewRow = { id: ID_B, packaging_id: PACKAGING, reviewed_by: ID_C, reviewed_at: CREATED };
const metalRow = {
  id: ID_A, seq: 1, packaging_id: PACKAGING, component_id: 'comp-1', metal: 'lead', value: '12.5', value_unit: 'mg/kg', value_qualifier: 'measured', detection_limit: null,
  evidence_id: null, measured_on: '2026-02-01', expires_on: null, supersedes_id: null, recorded_by: ID_C, created_at: CREATED, superseded: false,
};
const identificationRow = {
  id: ID_A, packaging_id: PACKAGING, element: 'T-100', element_kind: 'type_number', medium: 'on_packaging', accompanying_document_reason: null, recorded_by: ID_C, created_at: CREATED,
};

const cases = [
  { key: 'GET /v2/packaging/:id/environmental-claims', responders: [packagingExists, claims] },
  {
    key: 'POST /v2/packaging/:id/environmental-claims', body: { claimText: 'Made of 30% recycled material.', scope: 'packaging_unit' },
    responders: [packagingExists, claims],
  },
  {
    key: 'POST /v2/packaging/:id/environmental-claims/:claimId/withdrawal', body: { reason: 'No longer made.' },
    responders: [packagingExists, [/^\s*SELECT c\.id/u, [{ ...claimRow, withdrawal_reason: 'No longer made.', withdrawn_at: CREATED }]], [/SELECT 1 FROM packaging_environmental_claims WHERE tenant_id = \$1 AND id = \$2 AND packaging_id/u, [{ '?column?': 1 }]], [/AND supersedes_id = \$2/u, []], [/SELECT 1 FROM packaging_environmental_claim_withdrawals/u, []]],
  },
  { key: 'GET /v2/packaging/:id/claims-reviews', responders: [packagingExists, [/FROM packaging_claims_reviews/u, [reviewRow]]] },
  {
    key: 'POST /v2/packaging/:id/claims-reviews', body: {},
    responders: [packagingExists, [/count\(\*\)::integer AS count/u, [{ count: 2 }]], [/FROM packaging_claims_reviews/u, [reviewRow]]],
  },
  { key: 'GET /v2/packaging/:id/heavy-metal-results', responders: [packagingExists, [/FROM packaging_heavy_metal_results r\b/u, [metalRow]]] },
  {
    key: 'POST /v2/packaging/:id/heavy-metal-results',
    body: { componentId: 'comp-1', metal: 'lead', value: 12.5, valueUnit: 'mg/kg', valueQualifier: 'measured' },
    responders: [packagingExists, [/FROM boms b JOIN bom_lines/u, [{ '?column?': 1 }]], [/FROM packaging_heavy_metal_results r\b/u, [metalRow]]],
  },
  { key: 'GET /v2/packaging/:id/identification', responders: [packagingExists, [/FROM packaging_identification/u, [identificationRow]]] },
  {
    key: 'POST /v2/packaging/:id/identification', body: { element: 'T-100', elementKind: 'type_number', medium: 'on_packaging' },
    responders: [packagingExists, [/FROM packaging_identification/u, [identificationRow]]],
  },
];

for (const testCase of cases) {
  test(`${testCase.key} answers what its contract says and refuses the roles /v2 refuses`, async () => {
    await runCase(S4B_CLAIMS_DESCRIPTORS, testCase);
  });
}
