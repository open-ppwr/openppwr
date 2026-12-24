// The `/v2` contract of the rule-package list, the rule withdrawal and the scan queue, over the real `/v1` handlers and made-up rows.

import { test } from 'node:test';
import { S4B_RULES_SCANS_DESCRIPTORS } from '../src/v2-contract-s4b-rules-scans.mjs';
import { CREATED, ID_A, ID_B, runCase } from './v2-contract-fixture.mjs';

const at = new Date('2026-03-01T10:00:00.000Z');
const packageRow = {
  package_id: 'ppwr-core', package_version: '1.2.0', schema_version: '2', issuer: 'OpenPPWR', jurisdiction: 'EU', issued_at: at, digest: 'sha256:abc',
  signature_state: 'verified', signature_key_sha256: 'ff00', rule_count: 12, imported_at: at, supported_until: new Date('2027-01-01T00:00:00.000Z'),
};
const jobRow = {
  id: ID_A, evidence_id: ID_B, status: 'dead', attempts: 3, infrastructure_attempts: '1', last_error_code: 'SCANNER_DOWN', last_failure_class: 'infrastructure',
  terminal_reason: 'infrastructure_attempts_exhausted', terminal_at: at, available_at: at, correlation_id: 'c-1', created_at: at, updated_at: at,
};

const cases = [
  { key: 'GET /v2/rule-packages', responders: [[/FROM rule_packages/u, [packageRow]]] },
  {
    key: 'POST /v2/rules/:ruleId/versions/:version/withdraw', body: {}, expectItems: false,
    responders: [[/SELECT lifecycle_status FROM rule_versions/u, [{ lifecycle_status: 'approved' }]]],
  },
  {
    key: 'POST /v2/scan-jobs/:id/requeue', expectItems: false,
    responders: [[/FROM scan_jobs WHERE id=/u, [jobRow]], [/requeue_openppwr_scan_job/u, [{ requeued: true }]]],
  },
];

for (const testCase of cases) {
  test(`${testCase.key}${testCase.query ?? ''} answers what its contract says and refuses the roles /v2 refuses`, async () => {
    await runCase(S4B_RULES_SCANS_DESCRIPTORS, testCase);
  });
}
