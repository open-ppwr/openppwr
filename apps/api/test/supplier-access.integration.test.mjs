// Supplier access (migration 075, apps/api/src/supplier-access-service.mjs): the tenant administrator creates, blocks and
// renews `supplier_user` accounts of an existing supplier; the missing-evidence list and request text. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/supplier-access.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { tokenHash } from '@openppwr/database';
import { splitCsv, startHarness } from './bulk-harness.mjs';

let h;
const accounts = {};
before(async () => {
  h = await startHarness('api-supplier-access');
  await h.admin(
    `INSERT INTO rule_versions (tenant_id, rule_id, version, source_reference, publication_date, effective_from, lifecycle_status, reviewer_status,
                                required_inputs, required_evidence, applicability, checks, explanation_keys)
     VALUES ($1,'RULE-X','1','test','2026-01-01','2026-01-01','approved','approved','[]','[]','{}','[]','[]')`, [h.tenantId]);
  const requirement = async (packagingId, supplierId, type) => {
    const id = randomUUID();
    await h.admin(`INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,$4,$5,'RULE-X','1')`, [h.tenantId, id, packagingId, supplierId, type]);
    return id;
  };
  h.req = {
    aDecl: await requirement('PKG-A', 'SUP-1', 'declaration'),
    aCert: await requirement('PKG-A', 'SUP-1', 'certificate'),
    cDecl: await requirement('PKG-C', 'SUP-1', 'declaration'),
    bDecl: await requirement('PKG-B', 'SUP-2', 'declaration'),
  };
  // aCert has an accepted, clean file: it is not missing. cDecl has a rejected file: it is.
  const file = async (requirementId, supplierId, scan, review) => h.admin(
    `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,uploaded_by)
     VALUES ($1,$2,$3,$4,'x','a.pdf','a.pdf','application/pdf','application/pdf',10,$5,$6,$7,$8,$9)`,
    [h.tenantId, randomUUID(), requirementId, supplierId, 'a'.repeat(64), `k/${randomUUID()}`, scan, review, h.actorId]);
  await file(h.req.aCert, 'SUP-1', 'clean', 'accepted');
  await file(h.req.cDecl, 'SUP-1', 'clean', 'rejected');
});
after(async () => { await h?.stop(); });

const live = async (token, path = '/v2/evidence-requirements') => (await h.raw(path, { token })).status;
const identityRow = async (id) => (await h.admin('SELECT role, supplier_id, active, token_hash, display_name FROM identities WHERE tenant_id = $1 AND id = $2', [h.tenantId, id])).rows[0];
const auditOf = async (action) => (await h.admin('SELECT payload FROM audit_events WHERE tenant_id = $1 AND action = $2 ORDER BY sequence', [h.tenantId, action])).rows;

test('create: the credential is shown once, only its hash is stored, and the account works at once', async () => {
  const created = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'Warehouse team of supplier one', validDays: 30 } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.role, 'supplier_user');
  assert.equal(created.body.shownOnce, true);
  assert.match(created.body.credential, /^opp_sup_[0-9a-f]{48}$/u);
  accounts.one = { id: created.body.identityId, token: created.body.credential };

  const row = await identityRow(accounts.one.id);
  assert.equal(row.role, 'supplier_user');
  assert.equal(row.supplier_id, 'SUP-1');
  assert.equal(row.active, true);
  assert.equal(row.token_hash, tokenHash(accounts.one.token));
  assert.notEqual(row.token_hash, accounts.one.token, 'the credential itself is never stored');

  const list = await h.json('/v2/suppliers/SUP-1/accounts', { as: 'tenant_admin' });
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].status, 'active');
  assert.equal(JSON.stringify(list.body).includes(accounts.one.token), false, 'listing never repeats the credential');
  assert.equal(JSON.stringify(list.body).includes(row.token_hash), false);

  const audit = await auditOf('supplier_access.created');
  assert.equal(audit.length, 1);
  const text = JSON.stringify(audit);
  assert.equal(text.includes(accounts.one.token), false, 'no secret in the audit event');
  assert.equal(text.includes(row.token_hash), false, 'no digest in the audit event');
  assert.equal(text.includes('Warehouse'), false, 'no free text copied into the immutable chain');

  // The new account is a supplier account in every respect: it reads its own supplier's requirements and nobody else's.
  const own = await h.json('/v2/evidence-requirements', { token: accounts.one.token });
  assert.equal(own.status, 200);
  assert.ok(own.body.items.length >= 3);
  assert.ok(own.body.items.every((item) => (item.supplierId ?? item.supplier_id) === 'SUP-1'), 'only the own supplier');
});

test('negative: an attempt to grant another role, or any other field, is rejected', async () => {
  const before_ = Number((await h.admin('SELECT count(*) AS n FROM identities WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  for (const field of ['role', 'supplierId', 'tenantId', 'active', 'token', 'permissions']) {
    const attempt = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'Escalation', [field]: field === 'role' ? 'tenant_admin' : 'x' } });
    assert.equal(attempt.status, 422, field);
    assert.equal(attempt.body.error.code, 'SUPPLIER_ACCESS_FIELD_UNKNOWN', field);
  }
  const invalid = [{}, { displayName: '' }, { displayName: 'x'.repeat(121) }, { displayName: 'a\nb' }, { displayName: 'ok', validDays: 0 }, { displayName: 'ok', validDays: 366 }, { displayName: 'ok', validDays: 1.5 }, { displayName: 7 }];
  for (const body of invalid) assert.equal((await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body })).status, 422, JSON.stringify(body));
  assert.equal(Number((await h.admin('SELECT count(*) AS n FROM identities WHERE tenant_id = $1', [h.tenantId])).rows[0].n), before_, 'nothing was created');
  assert.equal((await h.admin(`SELECT count(*) AS n FROM identities WHERE tenant_id = $1 AND display_name = 'Escalation'`, [h.tenantId])).rows[0].n, '0');
});

test('negative: only the tenant administrator can create, block or renew; suppliers and staff are refused', async () => {
  const body = { displayName: 'Not allowed' };
  for (const role of ['compliance_manager', 'packaging_editor', 'evidence_reviewer', 'read_only_auditor', 'supplier_user']) {
    assert.equal((await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: role, body })).status, 404, role);
    assert.equal((await h.json(`/v2/supplier-accounts/${accounts.one.id}/block`, { method: 'POST', as: role })).status, 404, role);
    assert.equal((await h.json(`/v2/supplier-accounts/${accounts.one.id}/renew`, { method: 'POST', as: role, body: {} })).status, 404, role);
    assert.equal((await h.json('/v2/suppliers/SUP-1/accounts', { as: role })).status, 404, role);
  }
  // A supplier account cannot mint a sibling for itself.
  assert.equal((await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', token: accounts.one.token, body })).status, 404);
  assert.equal((await identityRow(accounts.one.id)).active, true);
  // The database refuses on its own as well, whatever the route lets through: an ordinary user's credential does nothing.
  const direct = await h.supplierAccessPool.query('SELECT * FROM provision_openppwr_supplier_identity($1,$2,$3,30)', [tokenHash(h.identities.compliance_manager.token), 'SUP-1', 'Direct']).catch((e) => e);
  assert.equal(direct.code, 'P0002');
  const forged = await h.supplierAccessPool.query('SELECT * FROM provision_openppwr_supplier_identity($1,$2,$3,30)', ['not-a-credential', 'SUP-1', 'Direct']).catch((e) => e);
  assert.equal(forged.code, '42501');
});

test('negative: no supplier of another tenant, none that does not exist, none that is not active', async () => {
  const missing = await h.json('/v2/suppliers/NO-SUCH/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'x' } });
  assert.equal(missing.status, 404);
  // Tenant B's administrator naming tenant A's supplier reads exactly like an unknown supplier.
  const cross = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', token: h.other.token, body: { displayName: 'x' } });
  assert.equal(cross.status, 404);
  assert.deepEqual(cross.body.error.code, missing.body.error.code);
  assert.equal((await h.json('/v2/suppliers/SUP-1/accounts', { token: h.other.token })).status, 404);
  // Tenant A's administrator naming tenant B's supplier or identity.
  assert.equal((await h.json('/v2/suppliers/OTHER-SUP/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'x' } })).status, 404);
  const otherAccount = await h.json('/v2/suppliers/OTHER-SUP/accounts', { method: 'POST', token: h.other.token, body: { displayName: 'Other supplier user' } });
  assert.equal(otherAccount.status, 201, JSON.stringify(otherAccount.body));
  assert.equal((await h.json(`/v2/supplier-accounts/${otherAccount.body.identityId}/block`, { method: 'POST', as: 'tenant_admin' })).status, 404);
  assert.equal((await h.json(`/v2/supplier-accounts/${otherAccount.body.identityId}/renew`, { method: 'POST', as: 'tenant_admin', body: {} })).status, 404);
  assert.equal(await live(otherAccount.body.credential), 200, 'tenant B\'s account is untouched');
  // Only a `supplier_user` can be the target: an administrator's own identity cannot be blocked through this route.
  assert.equal((await h.json(`/v2/supplier-accounts/${h.identities.tenant_admin.id}/block`, { method: 'POST', as: 'tenant_admin' })).status, 404);
  assert.equal((await h.json(`/v2/supplier-accounts/${h.identities.compliance_manager.id}/renew`, { method: 'POST', as: 'tenant_admin', body: {} })).status, 404);
  assert.equal(await live(h.identities.tenant_admin.token, '/v2/gaps'), 200);
  // A supplier switched off cannot receive new accounts.
  await h.admin(`UPDATE suppliers SET status = 'inactive' WHERE tenant_id = $1 AND id = 'SUP-2'`, [h.tenantId]);
  assert.equal((await h.json('/v2/suppliers/SUP-2/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'x' } })).status, 404);
  await h.admin(`UPDATE suppliers SET status = 'active' WHERE tenant_id = $1 AND id = 'SUP-2'`, [h.tenantId]);
});

test('a blocked account loses access at once; blocking again is harmless', async () => {
  const created = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'To be blocked' } });
  const target = { id: created.body.identityId, token: created.body.credential };
  assert.equal(await live(target.token), 200);
  const blocked = await h.json(`/v2/supplier-accounts/${target.id}/block`, { method: 'POST', as: 'tenant_admin' });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.equal(blocked.body.blocked, true);
  assert.equal(await live(target.token), 401, 'the very next request is refused');
  assert.equal((await identityRow(target.id)).active, false);
  // Negative control: the other account of the same supplier is untouched.
  assert.equal(await live(accounts.one.token), 200);
  const again = await h.json(`/v2/supplier-accounts/${target.id}/block`, { method: 'POST', as: 'tenant_admin' });
  assert.equal(again.status, 200);
  assert.equal(again.body.blocked, false, 'already blocked: nothing changed');
  assert.equal((await auditOf('supplier_access.blocked')).length, 1, 'one event for one change');
  const list = await h.json('/v2/suppliers/SUP-1/accounts', { as: 'tenant_admin' });
  assert.deepEqual(list.body.items.map((item) => item.status).sort(), ['active', 'blocked']);
  accounts.blocked = target;
});

test('renew: a new credential, the old one dead, a blocked account switched back on', async () => {
  const old = accounts.blocked.token;
  const renewed = await h.json(`/v2/supplier-accounts/${accounts.blocked.id}/renew`, { method: 'POST', as: 'tenant_admin', body: { validDays: 10 } });
  assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
  assert.equal(renewed.body.wasBlocked, true);
  assert.match(renewed.body.credential, /^opp_sup_[0-9a-f]{48}$/u);
  assert.notEqual(renewed.body.credential, old);
  assert.equal(await live(old), 401, 'the replaced credential is dead');
  assert.equal(await live(renewed.body.credential), 200);
  const row = await identityRow(accounts.blocked.id);
  assert.equal(row.token_hash, tokenHash(renewed.body.credential));
  assert.equal(row.role, 'supplier_user');
  const text = JSON.stringify(await auditOf('supplier_access.renewed'));
  assert.equal(text.includes(renewed.body.credential), false);
  assert.equal(text.includes(old), false);
  // Renewing an active account replaces its credential as well.
  const second = await h.json(`/v2/supplier-accounts/${accounts.one.id}/renew`, { method: 'POST', as: 'tenant_admin', body: {} });
  assert.equal(second.body.wasBlocked, false);
  assert.equal(await live(accounts.one.token), 401);
  accounts.one.token = second.body.credential;
  assert.equal(await live(accounts.one.token), 200);
  assert.equal((await h.json(`/v2/supplier-accounts/${accounts.one.id}/renew`, { method: 'POST', as: 'tenant_admin', body: { validDays: 0 } })).status, 422);
  assert.equal((await h.json(`/v2/supplier-accounts/${accounts.one.id}/renew`, { method: 'POST', as: 'tenant_admin', body: { role: 'tenant_admin' } })).status, 422);
  assert.equal((await identityRow(accounts.one.id)).role, 'supplier_user');
});

test('an expired credential stops working without any administrator action', async () => {
  const created = await h.json('/v2/suppliers/SUP-1/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: 'Short lived', validDays: 1 } });
  assert.equal(await live(created.body.credential), 200);
  await h.admin(`UPDATE identities SET token_expires_at = now() - interval '1 minute' WHERE tenant_id = $1 AND id = $2`, [h.tenantId, created.body.identityId]);
  assert.equal(await live(created.body.credential), 401);
});

test('the number of active accounts per supplier is bounded', async () => {
  let reached = null;
  for (let i = 0; i < 30 && reached === null; i += 1) {
    const result = await h.json('/v2/suppliers/SUP-2/accounts', { method: 'POST', as: 'tenant_admin', body: { displayName: `Account ${i}` } });
    if (result.status !== 201) reached = { i, result };
  }
  assert.ok(reached, 'the cap must trigger');
  assert.equal(reached.i, 25);
  assert.equal(reached.result.status, 409);
  assert.equal(reached.result.body.error.code, 'SUPPLIER_ACCESS_LIMIT_REACHED');
});

// The CSV and the text are the routes .csv and .txt of /v2 (v1 took ?format=); the strict query refuses a language it does not know with 400, as before.
test('missing evidence: what is outstanding, as JSON, CSV and a request text in three languages; a supplier sees its own only', async () => {
  const list = await h.json('/v2/suppliers/SUP-1/evidence-requests', { as: 'compliance_manager' });
  assert.equal(list.status, 200);
  // aDecl: nothing provided. aCert: accepted file, not missing. cDecl: a rejected file, still missing. bDecl belongs to SUP-2.
  // (The catalogue import adds requirements of its own; the assertions name the ones this test seeded.)
  const seeded = list.body.items.filter((item) => ['declaration', 'certificate'].includes(item.evidence_type)).map((item) => [item.packaging_id, item.evidence_type, item.state]).sort();
  assert.deepEqual(seeded, [['PKG-A', 'declaration', 'not_provided'], ['PKG-C', 'declaration', 'rejected_or_expired']]);
  assert.ok(list.body.items.every((item) => item.supplier_id === 'SUP-1'));

  const csv = await h.raw('/v2/suppliers/SUP-1/evidence-requests.csv', { as: 'compliance_manager' });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv/u);
  const rows = splitCsv(await csv.text()).filter((row) => row.length > 1);
  assert.equal(rows.length, list.body.items.length + 1);
  assert.equal(rows[0][0], 'supplier_id');

  for (const [lang, expected] of [['en', /Documents we need/u], ['pl', /Dokumenty potrzebne/u], ['de', /Benötigte Unterlagen/u]]) {
    const text = await (await h.raw(`/v2/suppliers/SUP-1/evidence-requests.txt?lang=${lang}`, { as: 'compliance_manager' })).text();
    assert.match(text, expected, lang);
    assert.match(text, /PKG-A/u);
    assert.equal(text.includes('opp_'), false);
  }
  assert.equal((await h.raw('/v2/suppliers/SUP-1/evidence-requests.txt?lang=fr', { as: 'compliance_manager' })).status, 400);

  // Supplier one sees its own list, not supplier two's; the other supplier's list answers as an unknown supplier does.
  assert.equal((await h.json('/v2/suppliers/SUP-1/evidence-requests', { token: accounts.one.token })).body.items.length, list.body.items.length);
  assert.equal((await h.json('/v2/suppliers/SUP-2/evidence-requests', { token: accounts.one.token })).status, 404);
  assert.equal((await h.json('/v2/suppliers/SUP-1/evidence-requests', { token: h.other.token })).status, 404);
});

// --- the principal ------------------------------------------------------------------------------------------------------
//
// Migration 075 gives the three functions to a principal of its own. The rotation principal holds exactly one function
// (035, asserted in credential-rotation-production.integration.test.mjs), so a grant here that leaked back to it would
// be the defect this test exists to catch. Each negative below has its positive twin in the tests above, where the same
// calls succeed on the supplier access pool.

test('the supplier access principal holds the three functions and nothing else; no other principal holds them', async () => {
  const who = (await h.supplierAccessPool.query('SELECT session_user AS name')).rows[0].name;
  assert.equal(who, 'openppwr_supplier_access');

  const signatures = [
    'provision_openppwr_supplier_identity(text,text,text,integer)',
    'block_openppwr_supplier_identity(text,uuid)',
    'renew_openppwr_supplier_identity(text,uuid,integer)',
  ];
  for (const signature of signatures) {
    for (const [role, expected] of [
      ['openppwr_supplier_access', true], ['openppwr_rotation', false], ['openppwr_app', false],
      ['openppwr_auth', false], ['openppwr_maintenance', false], ['openppwr_worker', false],
    ]) {
      const row = (await h.admin('SELECT has_function_privilege($1, $2::regprocedure, \'EXECUTE\') AS ok', [role, signature])).rows[0];
      assert.equal(row.ok, expected, `${role} on ${signature}`);
    }
  }

  // No table, no sequence: a principal that can read nothing cannot read the credential verifiers either.
  const tables = (await h.admin(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S')
        AND has_table_privilege('openppwr_supplier_access', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')`)).rows;
  assert.deepEqual(tables, []);
  const denied = await h.supplierAccessPool.query('SELECT token_hash FROM identities').catch((error) => error);
  assert.equal(denied.code, '42501');

  // Every other function it can execute is not a definer function of this product.
  const definers = (await h.admin(
    `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege('openppwr_supplier_access', p.oid, 'EXECUTE')
      ORDER BY 1`)).rows.map((row) => row.proname);
  assert.deepEqual(definers, ['block_openppwr_supplier_identity', 'provision_openppwr_supplier_identity', 'renew_openppwr_supplier_identity']);

  // No membership in either direction: NOINHERIT stops inheritance, only the absence of membership stops SET ROLE.
  const memberships = (await h.admin(
    `SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles r ON r.oid = m.member
      WHERE g.rolname = 'openppwr_supplier_access' OR r.rolname = 'openppwr_supplier_access'`)).rows;
  assert.deepEqual(memberships, []);

});

test('without the supplier access credential the routes answer 404, with it they work', async () => {
  const { createSupplierAccessRoutes } = await import('../src/supplier-access-service.mjs');
  const { createApp } = await import('../src/app.mjs');
  const bare = createApp({
    pool: h.pool, bootstrapToken: `bare-${randomUUID()}-${randomUUID()}`, storageRoot: h.storageRoot,
    routeModules: [createSupplierAccessRoutes({ credentialPool: null })],
  });
  const server = await new Promise((done) => { const s = bare.listen(0, '127.0.0.1', () => done(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = (path, init = {}) => fetch(`${base}${path}`, {
      ...init, headers: { authorization: `Bearer ${h.identities.tenant_admin.token}`, 'content-type': 'application/json' },
    });
    const before = (await h.admin('SELECT count(*)::int AS n FROM identities WHERE tenant_id = $1', [h.tenantId])).rows[0].n;
    assert.equal((await call('/v2/suppliers/SUP-1/accounts', { method: 'POST', body: JSON.stringify({ displayName: 'Nobody' }) })).status, 404);
    assert.equal((await call(`/v2/supplier-accounts/${accounts.one.id}/block`, { method: 'POST' })).status, 404);
    assert.equal((await call(`/v2/supplier-accounts/${accounts.one.id}/renew`, { method: 'POST', body: '{}' })).status, 404);
    assert.equal((await h.admin('SELECT count(*)::int AS n FROM identities WHERE tenant_id = $1', [h.tenantId])).rows[0].n, before);
  } finally {
    server.closeAllConnections?.();
    await new Promise((done) => server.close(done));
  }
  // The positive twin: the full application, mounted with the credential, renews an account.
  const renewed = await h.json(`/v2/supplier-accounts/${accounts.one.id}/renew`, { method: 'POST', as: 'tenant_admin', body: {} });
  assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
});
