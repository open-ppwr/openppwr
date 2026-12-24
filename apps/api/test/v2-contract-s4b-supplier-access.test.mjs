// The `/v2` contract of the supplier-account and supplier-evidence-request routes, over the real `/v1` handlers and made-up rows.

import { test } from 'node:test';
import { S4B_SUPPLIER_ACCESS_DESCRIPTORS } from '../src/v2-contract-s4b-supplier-access.mjs';
import assert from 'node:assert/strict';
import { CREATED, ID_A, ID_B, fakeDatabasePool, runCase, startMirrored } from './v2-contract-fixture.mjs';
import { SAMPLE_ID, SUPPLIER_ID } from './v2-mirror-harness.mjs';

// The credential principal: a client that answers the three database functions of migrations 013/014/034.
const credentialPool = {
  async connect() {
    return {
      release() {},
      async query(sql) {
        if (/provision_openppwr_supplier_identity/u.test(sql)) return { rows: [{ identity_id: ID_A, new_credential: 'secret-one-time', credential_expires_at: CREATED }], rowCount: 1 };
        if (/block_openppwr_supplier_identity/u.test(sql)) return { rows: [{ blocked: true, revoked_sessions: '2' }], rowCount: 1 };
        if (/renew_openppwr_supplier_identity/u.test(sql)) return { rows: [{ new_credential: 'secret-one-time', credential_expires_at: CREATED, was_blocked: true, revoked_sessions: '1' }], rowCount: 1 };
        throw new Error(`unanswered statement: ${sql}`);
      },
    };
  },
};

const supplier = [/FROM suppliers WHERE tenant_id/u, [{ id: 'sup-1', name: 'Supplier One', status: 'active' }]];
const accounts = [/FROM identities/u, [
  { id: ID_A, display_name: 'Line 1', active: true, token_expires_at: '2099-01-01T00:00:00.000Z', created_at: CREATED },
  { id: ID_B, display_name: 'Line 2', active: false, token_expires_at: '2099-01-01T00:00:00.000Z', created_at: CREATED },
]];
const missing = [/FROM evidence_requirements r/u, [{
  requirement_id: ID_A, packaging_id: 'pkg-1', packaging_name: 'Bottle', supplier_id: 'sup-1', supplier_name: 'Supplier One', evidence_type: 'declaration', rule_id: 'R-1', rule_version: '1', state: 'not_provided',
}]];

const cases = [
  { key: 'GET /v2/suppliers/:supplierId/accounts', responders: [supplier, accounts] },
  { key: 'POST /v2/suppliers/:supplierId/accounts', body: { displayName: 'Line 1', validDays: 30 }, supplierAccessPool: credentialPool, expectItems: false },
  { key: 'POST /v2/supplier-accounts/:id/block', supplierAccessPool: credentialPool, expectItems: false },
  { key: 'POST /v2/supplier-accounts/:id/renew', body: { validDays: 30 }, supplierAccessPool: credentialPool, expectItems: false },
  // A supplier account reads its own supplier only and another supplier answers as an unknown one (404), so with a path that is not its own the
  // account is refused after the identity is read: the own-supplier case is checked separately below.
  { key: 'GET /v2/suppliers/:supplierId/evidence-requests', responders: [supplier, missing], permissionAfterData: ['/v2/suppliers/:supplierId/evidence-requests'] },
  { key: 'GET /v2/suppliers/:supplierId/evidence-requests', query: '', responders: [supplier, missing], permissionAfterData: ['/v2/suppliers/:supplierId/evidence-requests'] },
];

for (const testCase of cases) {
  test(`${testCase.key}${testCase.query ?? ''} answers what its contract says and refuses the roles /v2 refuses`, async () => {
    await runCase(S4B_SUPPLIER_ACCESS_DESCRIPTORS, testCase);
  });
}

// The isolation itself: a supplier account reads the list of its own supplier and gets the answer of an unknown supplier for any other one.
test('GET /v2/suppliers/:supplierId/evidence-requests: a supplier account reads its own supplier and not another', async () => {
  const running = await startMirrored(S4B_SUPPLIER_ACCESS_DESCRIPTORS, fakeDatabasePool([supplier, missing]), {});
  try {
    const own = await running.request('GET', `/v2/suppliers/${SUPPLIER_ID}/evidence-requests`, { role: 'supplier_user' });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    const other = await running.request('GET', `/v2/suppliers/${SAMPLE_ID}/evidence-requests`, { role: 'supplier_user' });
    assert.equal(other.status, 404);
    assert.equal(other.body.error.code, 'RESOURCE_NOT_FOUND');
  } finally { await running.close(); }
});
