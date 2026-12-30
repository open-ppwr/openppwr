// The SECURITY DEFINER execution boundary, enumerated from a real database rather than from the migrations.
//
// A SECURITY DEFINER function runs with its owner's rights. One callable by PUBLIC hands those rights to
// anything that can open a connection. Migration 005 created `revoke_openppwr_session` and granted EXECUTE to
// the application role *without revoking from PUBLIC first* — PostgreSQL grants EXECUTE to PUBLIC by default,
// so the explicit grant added nothing the function did not already have. Fixing that one function would
// have left the property untested.
//
// Migration 011 revokes and then asserts the property inside the migration. This file asserts it again from
// outside, against the schema as actually built, because a migration's own assertion runs once at apply time
// and cannot speak for a function added later by a different migration.
//
// The check reads `pg_proc.proacl`. `NULL` means the defaults are still in force, which include EXECUTE for
// PUBLIC; an aclitem whose grantee is empty is an explicit PUBLIC grant. Either is a finding.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { migrate } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';

let database;

before(async () => {
  database = await startTestDatabase('api-security-definer');
  await migrate(database.adminUrl);
});

after(async () => {
  await database?.stop();
});

const definerFunctions = async () => (await database.admin.query(`
  SELECT p.proname AS name,
         pg_get_function_identity_arguments(p.oid) AS args,
         p.proacl IS NULL AS default_acl,
         coalesce(array_to_string(p.proacl, ','), '') AS acl,
         pg_get_userbyid(p.proowner) AS owner,
         p.proconfig AS config,
         p.prosrc AS source
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prosecdef
   ORDER BY p.proname`)).rows;

// The exact set, by name. A count would pass against the wrong nine, and a threshold would pass against a
// schema that had silently lost one. The first version of this test asserted `>= 10` from a guess and failed
// against the real schema, which is how the miscount below came to light.
const EXPECTED_DEFINER_FUNCTIONS = Object.freeze([
  // Migrations 098 to 100: staff accounts, and the background assessor's claim and purge functions.
  'block_openppwr_staff_identity',
  // Migration 104. A boolean on the reset principal: whether the reset can run on this deployment.
  'openppwr_demo_reset_available',
  'provision_openppwr_staff_identity',
  'renew_openppwr_staff_identity',
  'claim_openppwr_assessment_run',
  'claim_openppwr_review_freeze_run',
  'purge_openppwr_assessment_run_chunks',
  // Migration 118. The trigger of review_snapshots that records what the database held at the freeze.
  'review_snapshot_record_basis',
  // Migration 125. The trigger of review_snapshots that copies the recorded infringements in effect into the record of the freeze (reviewed below).
  'review_snapshot_record_infringements',
  // Migration 133. The records of the attached registers, for the freeze and the working report (the current tenant only; the verifier only inside its job),
  // and the trigger that copies them into the record of the freeze.
  'openppwr_current_register_records',
  'review_snapshot_record_registers',
  'review_snapshot_record_subject_names',
  // Migration 115 (reviewed one by one, see the test "the functions of migration 115 are each reviewed" below): the verifier claims the runs awaiting
  // verification, promotes or rejects the proposals of the run it is bound to and returns a chunk to the assessor; the assessor plans the chunks of its run.
  'claim_openppwr_verification',
  'plan_openppwr_run_chunks',
  'promote_openppwr_assessment_proposals',
  'return_openppwr_chunk_for_recomputation',
  // Migration 119 (review S20d). Two calls of the verifier, each checking the caller, the bound run and its heartbeat before writing: the confirmation of pairs and the
  // change of gaps. Four trigger functions nobody can call: the end of a run, the gate of a review snapshot, the whole record of a freeze and the check of the audit
  // event of a result.
  'confirm_openppwr_assessments',
  'update_openppwr_gaps',
  'openppwr_assessment_runs_end',
  'openppwr_review_snapshots_gate',
  'review_snapshot_record_sections',
  'openppwr_audit_verifier_result',
  // Migration 018 replaced `lookup_openppwr_demo_user` and `issue_openppwr_session` with one operation that
  // verifies and issues together. Both were dropped rather than revoked: sign-in split across two
  // primitives held by one principal is a boundary only in the description of it.
  // Migration 020 moved the audit write behind a function, and 019 added lease renewal.
  'append_openppwr_audit_event',
  'authenticate_openppwr_demo_login',
  'authenticate_openppwr_token',
  'bootstrap_openppwr_demo_users',
  'bootstrap_openppwr_identities',
  // Migration 021 moved every retention transition behind a function: the fence was in a function while the
  // capability sat in a table-wide UPDATE grant.
  'claim_openppwr_retention',
  'complete_openppwr_retention',
  'create_openppwr_tenant',
  'mark_openppwr_retention_uncertain',
  'openppwr_demo_login_salt',
  'openppwr_tenant_count',
  'reclaim_openppwr_retention',
  'release_openppwr_retention',
  'renew_openppwr_retention_lease',
  // Migration 028: an operator requeue of a dead scan job, gated on the tenant-admin permission inside
  // the function body rather than left as a table-wide UPDATE grant.
  'requeue_openppwr_scan_job',
  'reset_openppwr_demo_tenant',
  'revoke_openppwr_identity_token',
  'revoke_openppwr_session',
  // Migration 034: the supported per-identity credential rotation. It mints the replacement itself, derives
  // the actor from the credential presented, records the change and ends the target's sessions — none of
  // which the 009 function beside it does.
  'rotate_openppwr_identity_credential',
  'rotate_openppwr_identity_token',
  // Migration 075: create, block and renew the accounts of one supplier. Each resolves the acting tenant
  // administrator from the credential presented and writes the literal role supplier_user.
  'block_openppwr_supplier_identity',
  'provision_openppwr_supplier_identity',
  'renew_openppwr_supplier_identity',
  // Migration 089: a trigger function, so nobody can call it directly. It writes the change marker of an assessment input for the
  // row being changed and reads nothing else; the request-serving role lost its own UPDATE on the marker in exchange (review R2b-07).
  'track_assessment_input_change',
]);

// Which principal may call what (migration 014). Being SECURITY DEFINER and having a fixed search_path says
// the function is not a privilege-escalation primitive; it says nothing about who should hold it. Two of
// these were reachable by the request-serving role and were used, in a reproduced attack, to mint a session
// with no credential and to wipe a tenant the caller named.
const EXECUTE_BY_ROLE = Object.freeze({
  openppwr_app: [
    'append_openppwr_audit_event',
    'authenticate_openppwr_token',
    // One-time and self-closing: they refuse once any identity or demonstration account exists.
    'bootstrap_openppwr_demo_users',
    'bootstrap_openppwr_identities',
    'create_openppwr_tenant',
    // Migration 133: the register entries of the tenant of the transaction, which this role may already read table by table.
    'openppwr_current_register_records',
    'openppwr_tenant_count',
    // Migration 028. The route it backs (`POST /v1/scan-jobs/:id/requeue`) is gated on the tenant-admin
    // permission inside the function body — the request-serving role must still hold EXECUTE to reach it.
    'requeue_openppwr_scan_job',
    'revoke_openppwr_session',
    // Genuine proof-of-possession again. The argument was a formality while the caller could read the
    // verifier it was asked to present; it no longer can, because SELECT on identities is now column-level
    // and excludes token_hash.
    //
    // `rotate_openppwr_identity_token` left this list in migration 034. Rotation is a credential write, and
    // the supported path runs on the credential principal below; leaving the 009 function reachable here
    // would have been a second door to the same write — one that records nothing and ends no session.
    'revoke_openppwr_identity_token',
  ],
  // Sign-in and credential rotation: the two operations that read or replace a credential verifier, held
  // away from the role that answers requests. Sign-in verifies the presented credential and issues the
  // resulting session in one call, so there is no half of the operation for another principal to hold;
  // rotation resolves the actor from the credential presented and mints the replacement itself, so there is
  // no hash for a caller to choose.
  openppwr_auth: ['authenticate_openppwr_demo_login', 'openppwr_demo_login_salt', 'rotate_openppwr_identity_credential'],
  // Migration 035. Rotation alone, on a principal a production deployment may load — which `openppwr_auth`
  // above is not, because sign-in is a demonstration capability and the API refuses to start holding it.
  // This list being exactly one entry is the entire argument for that: EXECUTE on the rotation function is
  // not authority by itself, since the function resolves the actor from the credential presented, whereas
  // the two entries above hand a caller a password verifier and a session for the asking.
  openppwr_rotation: ['rotate_openppwr_identity_credential'],
  // Migration 075. The supplier account functions, on a principal of its own. They are NOT on the rotation principal
  // above, whose list must stay exactly one entry: that is the argument for loading it in production.
  openppwr_supplier_access: ['block_openppwr_supplier_identity', 'provision_openppwr_supplier_identity', 'renew_openppwr_supplier_identity'],
  // Migration 098. The named staff account functions, on a principal of their own, like the supplier ones above.
  openppwr_staff_access: ['block_openppwr_staff_identity', 'provision_openppwr_staff_identity', 'renew_openppwr_staff_identity'],
  // Migrations 099 and 100. The assessor claims queued runs across tenants, purges old chunks and records its audit events.
  // Migration 115 took the claim of freeze runs from it (the verifier claims them) and gave it the planning of the chunks of its own run.
  openppwr_assessor: ['append_openppwr_audit_event', 'claim_openppwr_assessment_run', 'plan_openppwr_run_chunks', 'purge_openppwr_assessment_run_chunks'],
  // Migration 115. The verifier recomputes what the assessor proposed and is the only principal that completes a run: it claims verification work and the freeze
  // runs, promotes proposals and returns a chunk, and records its audit events.
  openppwr_verifier: ['append_openppwr_audit_event', 'claim_openppwr_review_freeze_run', 'claim_openppwr_verification', 'confirm_openppwr_assessments', 'openppwr_current_register_records', 'promote_openppwr_assessment_proposals', 'return_openppwr_chunk_for_recomputation', 'update_openppwr_gaps'],
  // The reset, and the right to record that it happened — nothing else. The append function refuses any
  // action other than `demo.reset` from this principal.
  openppwr_maintenance: ['append_openppwr_audit_event', 'openppwr_demo_reset_available', 'reset_openppwr_demo_tenant'],
  // Migration 022. The worker is a separate service and therefore a separate identity: the retention
  // state machine was callable from the request-serving process for as long as both shared
  // openppwr_app, which is why moving it behind functions made the boundary worse rather than better.
  openppwr_worker: [
    'append_openppwr_audit_event',
    'authenticate_openppwr_token',
    'claim_openppwr_retention',
    'complete_openppwr_retention',
    'mark_openppwr_retention_uncertain',
    // Migration 029. The worker's own startup tenancy guard (assertSingleTenantDeployment) calls this,
    // and the grant was never extended to the worker's own principal when migration 022 split it out.
    'openppwr_tenant_count',
    'reclaim_openppwr_retention',
    'release_openppwr_retention',
    'renew_openppwr_retention_lease',
  ],
});

test('the schema defines exactly the expected SECURITY DEFINER functions', async () => {
  const functions = await definerFunctions();
  assert.deepEqual(
    functions.map((row) => row.name).sort(),
    [...EXPECTED_DEFINER_FUNCTIONS].sort(),
    'the set of owner-privileged functions changed; each addition needs its grants and search_path reviewed',
  );
});

// The property, over every function rather than the two the finding named.
test('no SECURITY DEFINER function is executable by PUBLIC', async () => {
  const functions = await definerFunctions();
  const exposed = functions.filter((row) => row.default_acl || row.acl.split(',').some((entry) => entry.startsWith('=')));
  assert.deepEqual(
    exposed.map((row) => `${row.name}(${row.args})`),
    [],
    'these run with their owner\'s rights and anything that can connect may call them',
  );
});

// A fixed search_path is what stops a caller resolving an unqualified name to an object of their own. Without
// it, SECURITY DEFINER is a privilege-escalation primitive rather than a boundary.
test('every SECURITY DEFINER function fixes its search_path', async () => {
  const functions = await definerFunctions();
  const unfixed = functions.filter((row) => !(row.config || []).some((entry) => entry.startsWith('search_path=')));
  assert.deepEqual(unfixed.map((row) => row.name), [], 'a SECURITY DEFINER function without a fixed search_path is not a boundary');

  for (const row of functions) {
    const setting = (row.config || []).find((entry) => entry.startsWith('search_path='));
    // `public, pg_temp` is the shipped value. `pg_temp` must be last: a temporary object shadows a permanent
    // one when its schema is searched first, which is the classic escalation this setting exists to prevent.
    assert.match(setting, /^search_path=/u);
    const value = setting.slice('search_path='.length).split(',').map((part) => part.trim());
    assert.ok(!value.includes('"$user"'), `${row.name} searches "$user", which a caller controls`);
    if (value.includes('pg_temp')) {
      assert.equal(value.at(-1), 'pg_temp', `${row.name} searches pg_temp before a permanent schema`);
    }
  }
});

// Migration 115, reviewed function by function (not only listed): the owner is the security owner, the search_path is fixed, the body refuses any session
// user but the one it is meant for, and EXECUTE is held by that one role only (PUBLIC was revoked, which the test above this one asserts for all of them).
const REVIEWED_115 = Object.freeze({
  claim_openppwr_verification: 'openppwr_verifier',
  promote_openppwr_assessment_proposals: 'openppwr_verifier',
  return_openppwr_chunk_for_recomputation: 'openppwr_verifier',
  plan_openppwr_run_chunks: 'openppwr_assessor',
});

// Migration 125. It must run with the rights of the security owner: the freeze is written by a role that holds no INSERT on review_snapshot_basis, so that
// no application role can write or leave out a line of the record. It is a trigger function, nobody holds EXECUTE on it, and its search_path is fixed.
test('the function of migration 125 is reviewed: a trigger of the security owner that no role can execute', async () => {
  const row = (await definerFunctions()).find((item) => item.name === 'review_snapshot_record_infringements');
  assert.ok(row, 'the function exists');
  assert.equal(row.owner, 'openppwr_security_owner');
  assert.ok((row.config || []).includes('search_path=public, pg_temp'));
  const holders = row.acl.split(',').map((entry) => entry.split('=')[0]).filter((grantee) => grantee !== 'openppwr_security_owner');
  assert.deepEqual(holders, [], 'no other role holds EXECUTE');
  const facts = (await database.admin.query(`SELECT pg_get_function_result(p.oid) AS result,
      (SELECT count(*)::int FROM pg_trigger t WHERE t.tgfoid = p.oid AND t.tgrelid = 'review_snapshots'::regclass) AS triggers,
      (SELECT count(*)::int FROM pg_roles r WHERE r.rolname LIKE 'openppwr\\_%' AND r.rolname <> 'openppwr_security_owner' AND NOT r.rolsuper
          AND has_table_privilege(r.oid, 'review_snapshot_basis', 'INSERT')) AS writers
    FROM pg_proc p WHERE p.proname = 'review_snapshot_record_infringements'`)).rows[0];
  assert.deepEqual(facts, { result: 'trigger', triggers: 1, writers: 0 });
});

test('the functions of migration 115 are each reviewed: owner, fixed search_path, session user checked in the body, EXECUTE for one role only', async () => {
  const functions = await definerFunctions();
  for (const [name, role] of Object.entries(REVIEWED_115)) {
    const row = functions.find((item) => item.name === name);
    assert.ok(row, `${name} exists`);
    assert.equal(row.owner, 'openppwr_security_owner', `${name} is owned by the security owner`);
    assert.ok((row.config || []).includes('search_path=public, pg_temp'), `${name} fixes search_path to public, pg_temp`);
    assert.ok(row.source.includes(`session_user <> '${role}'`), `${name} refuses every session user but ${role}`);
    const holders = row.acl.split(',').map((entry) => entry.split('=')[0]).filter((grantee) => grantee !== '' && grantee !== 'openppwr_security_owner');
    assert.deepEqual(holders, [role], `${name} is executable by ${role} only`);
  }
});

test('control: a function without the session user check, or executable by another role, would not pass the review', () => {
  const unchecked = { source: 'BEGIN RETURN 1; END', acl: 'openppwr_verifier=X/openppwr_security_owner' };
  assert.ok(!unchecked.source.includes("session_user <> 'openppwr_verifier'"));
  const holders = 'openppwr_verifier=X/o,openppwr_assessor=X/o'.split(',').map((entry) => entry.split('=')[0]);
  assert.notDeepEqual(holders, ['openppwr_verifier']);
});

// The runtime role must hold exactly the EXECUTE it needs. Two functions are deliberately callable by nobody
// but the owner: the audit trigger guards, which PostgreSQL invokes as triggers without consulting EXECUTE.
test('each role holds EXECUTE on exactly the definer functions its job requires', async () => {
  const functions = await definerFunctions();
  for (const [role, expected] of Object.entries(EXECUTE_BY_ROLE)) {
    const granted = functions.filter((row) => row.acl.includes(`${role}=X`)).map((row) => row.name).sort();
    // Asserted as a set rather than a subset. A subset check passes against a role that has been granted
    // more than it needs, which is the condition being tested for.
    assert.deepEqual(granted, [...expected].sort(), `${role} does not hold exactly its intended EXECUTE grants`);
  }
});

// Stated separately and positively, because these are the two capabilities whose presence on the request
// role was the finding. A reader should not have to derive them from the table above.
test('the request-serving role can neither mint a session nor reset a tenant', async () => {
  const functions = await definerFunctions();
  // The two primitives that made the split possible are gone from the schema entirely, which is stronger
  // than being unreachable: a revoked grant is one GRANT away from returning.
  for (const name of ['issue_openppwr_session', 'lookup_openppwr_demo_user']) {
    assert.equal(functions.find((entry) => entry.name === name), undefined, `${name} still exists and can be granted back`);
  }
  for (const name of ['reset_openppwr_demo_tenant', 'authenticate_openppwr_demo_login', 'openppwr_demo_login_salt']) {
    const row = functions.find((entry) => entry.name === name);
    assert.ok(row, `${name} is missing from the schema`);
    assert.ok(!row.acl.includes('openppwr_app=X'), `openppwr_app can still call ${name}`);
  }
});

// `openppwr_current_tenant` is SECURITY INVOKER, not DEFINER — a fact this suite established by failing.
// Migration 011 revoked its default PUBLIC grant anyway, which is correct hardening and was described
// inaccurately at the time. It must stay callable by the application role, because every row-level-security
// policy in the schema calls it and policy expressions are evaluated as the querying role: without EXECUTE,
// every policy fails on a permission error, which is an outage rather than a safeguard.
test('the RLS helper is not owner-privileged, is not public, and is still callable by the application role', async () => {
  const row = (await database.admin.query(`
    SELECT p.prosecdef AS definer, coalesce(array_to_string(p.proacl, ','), '') AS acl
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'openppwr_current_tenant'`)).rows[0];
  assert.ok(row, 'openppwr_current_tenant is missing');
  assert.equal(row.definer, false, 'the RLS helper does not need owner rights and must not have them');
  assert.ok(!row.acl.split(',').some((entry) => entry.startsWith('=')), 'it must not be executable by PUBLIC');

  const may = (await database.admin.query(
    `SELECT has_function_privilege('openppwr_app', 'openppwr_current_tenant()', 'EXECUTE') AS ok`,
  )).rows[0];
  assert.equal(may.ok, true, 'every RLS policy calls this; without EXECUTE the application cannot read anything');
});

// The audit trigger guards are also SECURITY INVOKER. PostgreSQL checks EXECUTE when a trigger is created,
// not when it fires, so revoking afterwards removes a direct call nobody needs while the guards keep working.
test('the audit trigger guards are not executable by anyone but their owner', async () => {
  const rows = (await database.admin.query(`
    SELECT p.proname AS name, coalesce(array_to_string(p.proacl, ','), '<default>') AS acl
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname IN ('reject_audit_mutation', 'reject_audit_truncate')
     ORDER BY p.proname`)).rows;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.notEqual(row.acl, '<default>', `${row.name} still has the default PUBLIC grant`);
    assert.ok(!row.acl.split(',').some((entry) => entry.startsWith('=')), `${row.name} is executable by PUBLIC`);
    assert.ok(!row.acl.includes('openppwr_app=X'), `${row.name} is a trigger guard and needs no direct EXECUTE`);
  }
});

// Dynamic SQL inside a definer function is where an injected identifier becomes an owner-privileged
// statement. None is expected; this asserts it rather than trusting a reading.
test('no SECURITY DEFINER function builds dynamic SQL from its arguments', async () => {
  const functions = await definerFunctions();
  const dynamic = functions.filter((row) => /\bEXECUTE\s+(?:format\(|'|"|\|\|)/iu.test(row.source));
  assert.deepEqual(dynamic.map((row) => row.name), [], 'dynamic SQL in a definer function runs with the owner\'s rights');
});

// The one-tenant rule must live inside the function, not in a caller trusted to have counted. Migration 008
// moved it there precisely because the tenants registry now has a self-only policy that would make a caller's
// count always return zero.
test('the one-tenant rule is enforced inside create_openppwr_tenant', async () => {
  const functions = await definerFunctions();
  const create = functions.find((row) => row.name === 'create_openppwr_tenant');
  assert.ok(create, 'create_openppwr_tenant is missing');
  assert.match(create.source, /pg_advisory_xact_lock/u, 'tenant creation must serialise, or two callers race the count');
  assert.match(create.source, /count\(\*\)|openppwr_tenant_count/u, 'the rule must consult the registry inside the function');

  // And the application role must not be able to reach the table directly.
  const insert = await database.admin.query(
    `SELECT has_table_privilege('openppwr_app', 'tenants', 'INSERT') AS may_insert`,
  );
  assert.equal(insert.rows[0].may_insert, false, 'the application role can insert a tenant without the function');
});

// RLS on the registry itself. A tenant row readable by every tenant is a directory of deployments.
test('the tenants registry carries RLS and FORCE RLS', async () => {
  const row = (await database.admin.query(
    `SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE relname = 'tenants'`,
  )).rows[0];
  assert.equal(row.rls, true);
  assert.equal(row.force, true);
});

// Every tenant-scoped table, not only the ones a finding named. FORCE matters because without it the table
// owner bypasses the policy, and the owner is the role migrations run as.
test('every tenant-scoped table carries RLS and FORCE RLS', async () => {
  const rows = (await database.admin.query(`
    SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS force
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN information_schema.columns col ON col.table_name = c.relname AND col.column_name = 'tenant_id'
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY c.relname`)).rows;
  assert.ok(rows.length >= 12, `expected many tenant-scoped tables, found ${rows.length}`);
  const missing = rows.filter((row) => !row.rls || !row.force);
  assert.deepEqual(missing.map((row) => row.name), [], 'a tenant-scoped table without RLS and FORCE RLS is isolated by convention only');
});

// The guard that makes migration 011's assertion meaningful for the future: a new definer function added by a
// later migration must be caught here even if nobody re-reads 011.
test('a hypothetical new definer function would be caught by this suite', async () => {
  const name = `probe_${randomUUID().replaceAll('-', '')}`;
  await database.admin.query(`CREATE FUNCTION ${name}() RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$`);
  try {
    const functions = await definerFunctions();
    const probe = functions.find((row) => row.name === name);
    assert.ok(probe, 'the enumeration does not see a newly created function');
    assert.equal(probe.default_acl, true, 'a new function defaults to PUBLIC EXECUTE, which is the hazard');
    assert.ok(!(probe.config || []).some((entry) => entry.startsWith('search_path=')), 'and defaults to no fixed search_path');
  } finally {
    await database.admin.query(`DROP FUNCTION ${name}()`);
  }
});
