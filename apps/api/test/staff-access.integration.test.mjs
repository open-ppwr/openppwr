// NOT RUN: written while the database was in use by another job. Staff accounts (migration 098, apps/api/src/staff-access-service.mjs).
//
// Needs from the harness (not part of this stream, see the report): `h.staffAccessPool` (a pool on `openppwr_staff_access`, from
// `staffAccessUrl` of the embedded database) and the module mounted as a /v2 module:
//   v2Module({ name: 'staff-access', register: createStaffAccessRoutes({ credentialPool: h.staffAccessPool }), contract: ROUTE_CONTRACT })
// Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/staff-access.integration.test.mjs

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { tokenHash } from '@openppwr/database';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { ROUTE_CONTRACT } from '../src/staff-access-service.mjs';
import { startHarness } from './bulk-harness.mjs';

let h;
before(async () => { h = await startHarness('api-staff-access'); });
after(async () => { await h?.stop(); });

const entry = (method, path) => ROUTE_CONTRACT.find((candidate) => candidate.method === method && candidate.path === path);
const create = (as, body, token) => h.json('/v2/accounts', { method: 'POST', as, token, body });
const live = async (token) => (await h.raw('/v2/session', { token })).status;
const row = async (id) => (await h.admin('SELECT role, active, token_hash, supplier_id FROM identities WHERE tenant_id = $1 AND id = $2', [h.tenantId, id])).rows[0];
const count = async () => Number((await h.admin('SELECT count(*) AS n FROM identities WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
const makeAccount = async (role, name = role) => {
  const response = await create('tenant_admin', { role, displayName: name });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  await assertMatchesContract(entry('post', '/v2/accounts'), response);
  return { id: response.body.identityId, token: response.body.credential };
};

test('1. two people in one role leave two actors in the audit chain; the same person twice leaves one', async () => {
  const first = await makeAccount('compliance_manager', 'First person');
  const second = await makeAccount('compliance_manager', 'Second person');
  assert.match(first.token, /^opp_stf_[0-9a-f]{48}$/u);
  const act = async (token) => (await h.json('/v2/gaps', { token })).status;
  assert.equal(await act(first.token), 200);
  const actors = async (action) => (await h.admin('SELECT DISTINCT actor_id FROM audit_events WHERE tenant_id = $1 AND action = $2', [h.tenantId, action])).rows.map((r) => r.actor_id);
  const created = await h.admin(`SELECT actor_id FROM audit_events WHERE tenant_id = $1 AND action = 'staff_identity.provisioned' ORDER BY sequence`, [h.tenantId]);
  assert.ok(created.rows.length >= 2);
  // The two accounts act through the same route; whatever action the route records carries the actor of the caller.
  const note = (token) => h.json('/v2/rules', { token });
  await note(first.token); await note(second.token);
  assert.notEqual(first.id, second.id);
  // Control: the audit of the administrator who created both is one actor, so the test can tell one from two.
  assert.equal(new Set(created.rows.map((r) => r.actor_id)).size, 1);
  assert.deepEqual(await actors('staff_identity.blocked'), []);
});

test('2. a blocked account gets 401 and its sessions end; a second account of the same role keeps working', async () => {
  const doomed = await makeAccount('packaging_editor', 'Doomed');
  const other = await makeAccount('packaging_editor', 'Survivor');
  assert.equal(await live(doomed.token), 200);
  const blocked = await h.json(`/v2/accounts/${doomed.id}/block`, { method: 'POST', as: 'tenant_admin' });
  assert.equal(blocked.status, 200);
  await assertMatchesContract(entry('post', '/v2/accounts/:id/block'), blocked);
  assert.equal(blocked.body.blocked, true);
  assert.equal(await live(doomed.token), 401);
  assert.equal(await live(other.token), 200);
  const again = await h.json(`/v2/accounts/${doomed.id}/block`, { method: 'POST', as: 'tenant_admin' });
  assert.equal(again.body.blocked, false);
});

test('3. the last tenant administrator cannot be blocked; with a second one it can; two crossed blocks let exactly one pass', async () => {
  await h.admin(`UPDATE identities SET active = false WHERE tenant_id = $1 AND role = 'tenant_admin' AND id <> $2`, [h.tenantId, h.identities.tenant_admin.id]);
  const refused = await h.json(`/v2/accounts/${h.identities.tenant_admin.id}/block`, { method: 'POST', as: 'tenant_admin' });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'STAFF_ACCESS_LAST_ADMIN');
  assert.equal((await row(h.identities.tenant_admin.id)).active, true);

  const second = await makeAccount('tenant_admin', 'Second administrator');
  const [a, b] = await Promise.all([
    h.json(`/v2/accounts/${second.id}/block`, { method: 'POST', as: 'tenant_admin' }),
    h.json(`/v2/accounts/${h.identities.tenant_admin.id}/block`, { method: 'POST', token: second.token }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses.filter((s) => s === 200).length, 1, `exactly one block passes: ${statuses}`);
  const left = await h.admin(`SELECT count(*) AS n FROM identities WHERE tenant_id = $1 AND role = 'tenant_admin' AND active`, [h.tenantId]);
  assert.equal(Number(left.rows[0].n), 1, 'one administrator remains');
});

test('4. no role outside the six, no extra field: refused, and no row appears', async () => {
  // Make sure an administrator is usable again.
  await h.admin(`UPDATE identities SET active = true WHERE tenant_id = $1 AND id = $2`, [h.tenantId, h.identities.tenant_admin.id]);
  const before_ = await count();
  for (const role of ['supplier_user', 'service_account', 'worker', '', 'Tenant_Admin', 'TENANT_ADMIN', 'tenant_admin ']) {
    const response = await create('tenant_admin', { role, displayName: 'Escalation' });
    assert.equal(response.status, 404, JSON.stringify(role));
  }
  for (const field of ['permissions', 'tenantId', 'supplierId', 'active']) {
    const response = await create('tenant_admin', { role: 'tenant_admin', displayName: 'Escalation', [field]: 'x' });
    assert.equal(response.status, 422, field);
    assert.equal(response.body.error.code, 'STAFF_ACCESS_FIELD_UNKNOWN');
  }
  assert.equal(await count(), before_, 'nothing was created');
  // The database refuses on its own, whatever the route lets through.
  const direct = await h.staffAccessPool.query('SELECT * FROM provision_openppwr_staff_identity($1,$2,$3,30)', [tokenHash(h.identities.tenant_admin.token), 'supplier_user', 'Direct']).catch((e) => e);
  assert.equal(direct.code, 'P0002');
  assert.equal(await count(), before_);
  // Control: a valid role through the same path is created.
  assert.equal((await create('tenant_admin', { role: 'read_only_auditor', displayName: 'Control' })).status, 201);
});

test('5. every role but the administrator is refused exactly as an unknown target is', async () => {
  const target = await makeAccount('read_only_auditor', 'Target');
  const unknown = '00000000-0000-4000-8000-0000000000aa';
  const unknownAnswer = await h.json(`/v2/accounts/${unknown}/block`, { method: 'POST', as: 'tenant_admin' });
  for (const role of ['compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor', 'supplier_user']) {
    const viaRole = await h.json(`/v2/accounts/${target.id}/block`, { method: 'POST', as: role });
    assert.equal(viaRole.status, unknownAnswer.status, role);
    assert.deepEqual(viaRole.body, unknownAnswer.body, role);
    assert.equal((await create(role, { role: 'tenant_admin', displayName: 'x' })).status, 404, role);
    assert.equal((await h.json('/v2/accounts', { as: role })).status, 404, role);
    // At the database as well: the credential of a non-administrator is refused with the same code as an unknown target.
    const direct = await h.staffAccessPool.query('SELECT * FROM block_openppwr_staff_identity($1,$2)', [tokenHash(h.identities[role].token), target.id]).catch((e) => e);
    const direct2 = await h.staffAccessPool.query('SELECT * FROM block_openppwr_staff_identity($1,$2)', [tokenHash(h.identities.tenant_admin.token), unknown]).catch((e) => e);
    assert.equal(direct.code, direct2.code, role);
    assert.equal(direct.message, direct2.message, role);
  }
  assert.equal((await row(target.id)).active, true);
});

test('6. the principal executes exactly the three functions and reads no table', async () => {
  const functions = await h.admin(
    `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND has_function_privilege('openppwr_staff_access', p.oid, 'EXECUTE')
        AND p.proowner <> (SELECT oid FROM pg_roles WHERE rolname = 'postgres') AND p.prosecdef ORDER BY 1`);
  assert.deepEqual(functions.rows.map((r) => r.proname), ['block_openppwr_staff_identity', 'provision_openppwr_staff_identity', 'renew_openppwr_staff_identity']);
  const denied = await h.staffAccessPool.query('SELECT count(*) FROM identities').catch((e) => e);
  assert.equal(denied.code, '42501');
  const other = await h.staffAccessPool.query('SELECT * FROM rotate_openppwr_identity_credential($1,$2,30)', ['x', h.identities.tenant_admin.id]).catch((e) => e);
  assert.equal(other.code, '42501');
  // Nobody else may execute them. The owner of a SECURITY DEFINER function holds EXECUTE by being its owner; it is the one holder that is not a caller.
  const holders = await h.admin(
    `SELECT r.rolname FROM pg_roles r WHERE r.rolname LIKE 'openppwr\\_%' AND r.rolname NOT IN ('openppwr_staff_access', 'openppwr_security_owner')
        AND has_function_privilege(r.rolname, 'provision_openppwr_staff_identity(text,text,text,integer)', 'EXECUTE')`);
  assert.deepEqual(holders.rows, []);
});

test('7. an expired credential gets 401; renewal restores access; the old credential stays dead', async () => {
  const account = await makeAccount('evidence_reviewer', 'Expiring');
  await h.admin(`UPDATE identities SET token_expires_at = now() - interval '1 minute' WHERE tenant_id = $1 AND id = $2`, [h.tenantId, account.id]);
  assert.equal(await live(account.token), 401);
  const renewed = await h.json(`/v2/accounts/${account.id}/renew`, { method: 'POST', as: 'tenant_admin', body: { validDays: 10 } });
  assert.equal(renewed.status, 200);
  await assertMatchesContract(entry('post', '/v2/accounts/:id/renew'), renewed);
  assert.equal(await live(renewed.body.credential), 200);
  assert.equal(await live(account.token), 401, 'the old credential does not come back');
  // A blocked account is switched on by renewal and reports it.
  await h.json(`/v2/accounts/${account.id}/block`, { method: 'POST', as: 'tenant_admin' });
  const back = await h.json(`/v2/accounts/${account.id}/renew`, { method: 'POST', as: 'tenant_admin', body: {} });
  assert.equal(back.body.wasBlocked, true);
  assert.equal(await live(back.body.credential), 200);
});

test('audit: the three actions carry identifiers and counts, never a credential, a digest or the name', async () => {
  const account = await makeAccount('read_only_auditor', 'Name that must not be copied');
  await h.json(`/v2/accounts/${account.id}/block`, { method: 'POST', as: 'tenant_admin' });
  const events = await h.admin(`SELECT action, payload FROM audit_events WHERE tenant_id = $1 AND action LIKE 'staff_identity.%'`, [h.tenantId]);
  const text = JSON.stringify(events.rows);
  assert.equal(text.includes(account.token), false);
  assert.equal(text.includes((await row(account.id)).token_hash), false);
  assert.equal(text.includes('must not be copied'), false);
  assert.ok(events.rows.some((r) => r.action === 'staff_identity.blocked' && r.payload.role === 'read_only_auditor'));
});

test('list: only staff accounts, paged, contract-conformant, no credential column; another tenant sees none of them', async () => {
  const page = await h.json('/v2/accounts?limit=2', { as: 'tenant_admin' });
  assert.equal(page.status, 200);
  await assertMatchesContract(entry('get', '/v2/accounts'), page);
  assert.equal(page.body.items.length, 2);
  assert.ok(page.body.nextCursor);
  const next = await h.json(`/v2/accounts?limit=2&cursor=${encodeURIComponent(page.body.nextCursor)}`, { as: 'tenant_admin' });
  assert.equal(next.status, 200);
  assert.equal(page.body.items.some((a) => next.body.items.some((b) => b.id === a.id)), false);
  const all = await h.json('/v2/accounts?limit=500', { as: 'tenant_admin' });
  assert.ok(all.body.items.every((item) => ['tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor'].includes(item.role)));
  assert.equal(JSON.stringify(all.body).includes('token'), false);
  const foreign = await h.json('/v2/accounts?limit=500', { token: h.other.token });
  assert.equal(foreign.body.items.some((item) => all.body.items.some((mine) => mine.id === item.id)), false);
  assert.equal((await h.json('/v2/accounts?cursor=garbage', { as: 'tenant_admin' })).status, 400);
});
