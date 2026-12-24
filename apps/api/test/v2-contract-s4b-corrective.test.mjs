// The `/v2` contract of the corrective-measure, authority-request and market routes, over the real `/v1` handlers and made-up rows.

import { test } from 'node:test';
import { S4B_CORRECTIVE_DESCRIPTORS } from '../src/v2-contract-s4b-corrective.mjs';
import { CREATED, ID_A, ID_B, ID_C, PACKAGING, runCase } from './v2-contract-fixture.mjs';

const packagingExists = [/SELECT 1 FROM packaging WHERE/u, [{ '?column?': 1 }]];
const measureRow = {
  id: ID_A, seq: 1, packaging_id: PACKAGING, nonconformity_description: 'The seal fails the leak test.', requirement_reference: 'Art 5(1)', nonconformity_identified_on: '2026-03-01',
  measure_kind: 'recall', measure_description: null, measure_taken_on: '2026-03-05', affected_scope_description: null, acting_operator_id: ID_B, acting_role: 'manufacturer',
  authority_order_basis: null, authority_deadline_on: null, evidence_id: null, supersedes_id: null, recorded_by: ID_C, created_at: CREATED, superseded: false,
};
const notificationRow = {
  id: ID_B, seq: 1, measure_id: ID_A, packaging_id: PACKAGING, authority_member_state: 'DE', authority_name: 'Landesamt', notified_on: '2026-03-06', notification_reference: null,
  informed_of_non_compliance: true, informed_of_measures: true, evidence_id: null, supersedes_id: null, recorded_by: ID_C, created_at: CREATED, superseded: false,
};
const requestRow = {
  id: ID_A, seq: 1, packaging_id: PACKAGING, received_on: '2026-03-01', authority_name: 'Landesamt', authority_member_state: 'DE', request_reference: 'R-1', subject_description: 'Documents',
  request_reasons: null, authority_languages: ['de', 'en'], acting_role: null, response_period_days: 10, response_due_on: '2026-03-11', supersedes_id: null, recorded_by: ID_C,
  created_at: CREATED, superseded: false,
};
const responseRow = {
  id: ID_B, seq: 1, request_id: ID_A, packaging_id: PACKAGING, responded_on: '2026-03-05', completeness: 'complete', delivery_form: 'electronic', response_languages: ['de'],
  description: 'Sent.', evidence_id: null, supersedes_id: null, recorded_by: ID_C, created_at: CREATED, superseded: false,
};
const marketRow = {
  id: ID_A, seq: 1, packaging_id: PACKAGING, country_code: 'DE', market_role: 'first_market', first_made_available_on: '2026-01-01', withdrawn_on: null, origin: 'recorded',
  supersedes_id: null, recorded_by: ID_C, created_at: CREATED, superseded: false,
};
// The queries of the notifications and the responses carry a chain over their parent table, so they are listed first.
const notifications = [/FROM corrective_measure_notifications n\b/u, [notificationRow]];
const measures = [/FROM corrective_measures m\b/u, [measureRow]];
const responses = [/FROM authority_request_responses p\b/u, [responseRow]];
const requests = [/FROM authority_requests r\b/u, [requestRow]];
const measureExists = [/SELECT 1 FROM corrective_measures/u, [{ '?column?': 1 }]];
const requestExists = [/SELECT 1 FROM authority_requests/u, [{ '?column?': 1 }]];

const cases = [
  { key: 'GET /v2/packaging/:id/corrective-measures', responders: [packagingExists, notifications, measures] },
  {
    key: 'POST /v2/packaging/:id/corrective-measures',
    body: { nonconformityDescription: 'The seal fails the leak test.', nonconformityIdentifiedOn: '2026-03-01', measureKind: 'recall', measureTakenOn: '2026-03-05' },
    responders: [packagingExists, notifications, measures],
  },
  { key: 'GET /v2/packaging/:id/corrective-measures/:measureId/notifications', responders: [packagingExists, measureExists, notifications] },
  {
    key: 'POST /v2/packaging/:id/corrective-measures/:measureId/notifications',
    body: { authorityMemberState: 'DE', notifiedOn: '2026-03-06', informedOfNonCompliance: true, informedOfMeasures: true },
    responders: [packagingExists, [/AS identified_on/u, [{ identified_on: '2026-03-01', superseded: false }]], notifications],
  },
  { key: 'GET /v2/packaging/:id/authority-requests', responders: [packagingExists, responses, requests] },
  {
    key: 'POST /v2/packaging/:id/authority-requests',
    body: { receivedOn: '2026-03-01', authorityName: 'Landesamt', authorityMemberState: 'DE', subjectDescription: 'Documents', authorityLanguages: ['de', 'en'] },
    responders: [packagingExists, responses, requests],
  },
  { key: 'GET /v2/packaging/:id/authority-requests/:requestId/responses', responders: [packagingExists, requestExists, responses] },
  {
    key: 'POST /v2/packaging/:id/authority-requests/:requestId/responses',
    body: { respondedOn: '2026-03-05', completeness: 'complete', deliveryForm: 'electronic', description: 'Sent.', responseLanguages: ['de'] },
    responders: [packagingExists, [/AS received_on,/u, [{ received_on: '2026-03-01', superseded: false }]], responses],
  },
  { key: 'GET /v2/packaging/:id/markets', responders: [packagingExists, [/FROM packaging_markets m\b/u, [marketRow]]] },
  {
    key: 'POST /v2/packaging/:id/markets', body: { countryCode: 'DE', marketRole: 'first_market', firstMadeAvailableOn: '2026-01-01' },
    responders: [packagingExists, [/SELECT m.id, m.withdrawn_on/u, []], [/FROM packaging_markets m\b/u, [marketRow]]],
  },
];

for (const testCase of cases) {
  test(`${testCase.key}${testCase.query ?? ''} answers what its contract says and refuses the roles /v2 refuses`, async () => {
    await runCase(S4B_CORRECTIVE_DESCRIPTORS, testCase);
  });
}
