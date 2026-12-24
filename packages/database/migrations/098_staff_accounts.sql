-- SPDX-License-Identifier: Apache-2.0
-- 098 - Staff accounts: a tenant administrator creates, blocks and renews the named accounts of the people who work in the product
--
-- Not an Article item. Until now the people of an organisation shared the few identities the one-time bootstrap created, so
-- two people acting in the same role left the same `actor_id` in the audit chain and one lost credential could not be
-- withdrawn without cutting everybody off. This migration adds the three operations that make a named account an
-- administrative act of the tenant:
--
--   provision_openppwr_staff_identity   creates an identity in one of the six staff roles
--   block_openppwr_staff_identity       switches the identity off and ends every session it holds, at once
--   renew_openppwr_staff_identity       replaces the credential (and switches a blocked identity back on)
--
-- The six staff roles are the roles a person works in: tenant_admin, compliance_manager, packaging_editor,
-- evidence_contributor, evidence_reviewer, read_only_auditor. A supplier account (`supplier_user`, migration 075) and the two
-- machine roles (`service_account`, `worker`) are not reachable through these functions.
--
-- The design follows `075_supplier_access.sql` point by point, because it is the same kind of act:
--
--   * the actor is NEVER a parameter. It is resolved from the credential presented (operator bearer first, then an
--     interactive session) and must be an active `tenant_admin`; the tenant is the actor's tenant;
--   * the role IS a parameter, and that is the one difference from 075, so it is held to a list written in the body of the
--     function: the six literals above, compared by equality (no case folding, no pattern, no table). Any other value is
--     answered exactly as a caller without the right is answered (`no_data_found`);
--   * the credential is minted inside the function with `gen_random_bytes`, returned once, and stored only as its SHA-256
--     digest. The audit event carries identifiers, the role, a count and a boolean; it never carries a credential, a
--     digest or the display name (free text is not copied into the immutable chain);
--   * a target that does not exist, belongs to another tenant, is not in one of the six roles, or is reached by an actor who
--     is not a tenant administrator gets one refusal (`no_data_found`): different answers would be an oracle;
--   * at most 500 active staff accounts per tenant. This bounds what a leaked administrator credential can be turned into;
--     it is a security ceiling and not a limit of the edition;
--   * the last usable tenant administrator cannot be blocked. The administrators are counted under a row lock, so two
--     administrators who block each other at the same moment cannot both succeed.
--
-- Who may call them. EXECUTE goes to a principal of its own, `openppwr_staff_access`, and to nobody else. It is not
-- given to `openppwr_rotation` (035: one function and nothing else) or to `openppwr_supplier_access` (075: three functions
-- and nothing else); a principal that accumulates capabilities is `openppwr_auth` under another name. It follows 035 and 075:
--
--   * NOLOGIN and without a password; `packages/database/src/prepare.mjs` gives it LOGIN when
--     OPENPPWR_STAFF_ACCESS_DATABASE_PASSWORD is set and retires it when it is not, so a deployment that does not want
--     named accounts has a credential that cannot log in;
--   * USAGE on the schema and EXECUTE on these three functions, no table, no sequence, no other function;
--   * no membership in any role, and no role is a member of it;
--   * its audit actions are registered for it alone (the rule of 024: a principal claims only what it has a callsite for).
--
-- EXECUTE is not authority by itself: a caller that cannot present the live credential of a tenant administrator can do
-- nothing with it, and none of the three returns a digest.

BEGIN;

-- ---------------------------------------------------------------------------------------------------
-- 0. The principal (as migration 075 creates openppwr_supplier_access)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openppwr_staff_access') THEN
    CREATE ROLE openppwr_staff_access NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO openppwr_staff_access;

-- ---------------------------------------------------------------------------------------------------
-- 1. The actions, registered for the principal that has a callsite
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('staff_identity.provisioned', 'openppwr_staff_access'),
  ('staff_identity.blocked', 'openppwr_staff_access'),
  ('staff_identity.renewed', 'openppwr_staff_access')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------
-- 2. Create
CREATE OR REPLACE FUNCTION provision_openppwr_staff_identity(
  p_actor_credential text, p_role text, p_display_name text, p_valid_days integer DEFAULT 90
) RETURNS TABLE (identity_id uuid, new_credential text, credential_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor_id uuid;
  v_actor_tenant uuid;
  v_actor_role text;
  v_name text := btrim(coalesce(p_display_name, ''));
  v_id uuid := gen_random_uuid();
  v_token text;
  v_expires timestamptz;
  v_active integer;
BEGIN
  IF p_valid_days IS NULL OR p_valid_days < 1 OR p_valid_days > 365 THEN
    RAISE EXCEPTION 'credential validity must be between 1 and 365 days' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF length(v_name) < 1 OR length(v_name) > 120 OR v_name ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'the display name must be 1 to 120 characters without control characters' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_actor_credential IS NULL OR length(p_actor_credential) = 0 THEN
    RAISE EXCEPTION 'staff access requires the credential of the identity performing it' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT i.id, i.tenant_id, i.role INTO v_actor_id, v_actor_tenant, v_actor_role
    FROM identities i
   WHERE i.token_hash = p_actor_credential AND i.active = true AND i.token_expires_at > now();
  IF v_actor_id IS NULL THEN
    SELECT i.id, i.tenant_id, i.role INTO v_actor_id, v_actor_tenant, v_actor_role
      FROM auth_sessions s
      JOIN identities i ON i.tenant_id = s.tenant_id AND i.id = s.identity_id
     WHERE s.token_hash = p_actor_credential AND s.revoked_at IS NULL AND s.expires_at > now() AND i.active = true;
  END IF;
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'the acting credential is not valid' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- One refusal for "not an administrator" and for "not one of the six roles": the second must not be an oracle for the first.
  IF v_actor_role <> 'tenant_admin'
     OR p_role IS NULL
     OR p_role NOT IN ('tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor') THEN
    RAISE EXCEPTION 'no staff account available' USING ERRCODE = 'no_data_found';
  END IF;

  -- The ceiling is counted under a lock of the tenant, so two creations at the limit cannot both pass.
  PERFORM pg_advisory_xact_lock(hashtextextended('openppwr.staff_access:' || v_actor_tenant::text, 0));
  SELECT count(*) INTO v_active FROM identities i
   WHERE i.tenant_id = v_actor_tenant AND i.active = true
     AND i.role IN ('tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor');
  IF v_active >= 500 THEN
    RAISE EXCEPTION 'the tenant already has the maximum number of active staff accounts' USING ERRCODE = 'program_limit_exceeded';
  END IF;

  v_expires := now() + make_interval(days => p_valid_days);
  v_token := 'opp_stf_' || encode(gen_random_bytes(24), 'hex');

  PERFORM append_openppwr_audit_event(
    p_actor_credential, 'staff_identity.provisioned', 'identity', v_id::text,
    jsonb_build_object('identityId', v_id, 'role', p_role, 'validDays', p_valid_days)
  );

  -- The role is one of the six literals checked above; no supplier is attached.
  INSERT INTO identities (tenant_id, id, display_name, role, supplier_id, token_hash, active, token_expires_at, token_rotated_at)
  VALUES (v_actor_tenant, v_id, v_name, p_role, NULL, encode(digest(v_token, 'sha256'), 'hex'), true, v_expires, now());

  RETURN QUERY SELECT v_id, v_token, v_expires;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 3. Block: the account stops working at once, and so does every session it holds
CREATE OR REPLACE FUNCTION block_openppwr_staff_identity(p_actor_credential text, p_identity_id uuid)
RETURNS TABLE (blocked boolean, revoked_sessions integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor_id uuid;
  v_actor_tenant uuid;
  v_actor_role text;
  v_target_role text;
  v_target_active boolean;
  v_other_admins integer;
  v_revoked integer := 0;
BEGIN
  IF p_actor_credential IS NULL OR length(p_actor_credential) = 0 THEN
    RAISE EXCEPTION 'staff access requires the credential of the identity performing it' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT i.id, i.tenant_id, i.role INTO v_actor_id, v_actor_tenant, v_actor_role
    FROM identities i
   WHERE i.token_hash = p_actor_credential AND i.active = true AND i.token_expires_at > now();
  IF v_actor_id IS NULL THEN
    SELECT i.id, i.tenant_id, i.role INTO v_actor_id, v_actor_tenant, v_actor_role
      FROM auth_sessions s
      JOIN identities i ON i.tenant_id = s.tenant_id AND i.id = s.identity_id
     WHERE s.token_hash = p_actor_credential AND s.revoked_at IS NULL AND s.expires_at > now() AND i.active = true;
  END IF;
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'the acting credential is not valid' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_actor_role = 'tenant_admin' THEN
    SELECT i.role, i.active INTO v_target_role, v_target_active
      FROM identities i
     WHERE i.tenant_id = v_actor_tenant AND i.id = p_identity_id
       AND i.role IN ('tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor');
  END IF;
  IF v_target_role IS NULL THEN
    RAISE EXCEPTION 'no staff account available' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_target_active = false THEN
    RETURN QUERY SELECT false, 0;
    RETURN;
  END IF;

  IF v_target_role = 'tenant_admin' THEN
    -- Every usable administrator of the tenant is locked, in a fixed order, before any of them is counted. Two blocks that
    -- cross each other queue here; the second one then reads the state the first left and finds no administrator but itself.
    PERFORM 1 FROM identities i
     WHERE i.tenant_id = v_actor_tenant AND i.role = 'tenant_admin' AND i.active = true AND i.token_expires_at > now()
     ORDER BY i.id FOR UPDATE;
    -- The target may have been switched off while this call waited.
    SELECT i.active INTO v_target_active FROM identities i WHERE i.tenant_id = v_actor_tenant AND i.id = p_identity_id;
    IF v_target_active = false THEN
      RETURN QUERY SELECT false, 0;
      RETURN;
    END IF;
    SELECT count(*) INTO v_other_admins FROM identities i
     WHERE i.tenant_id = v_actor_tenant AND i.role = 'tenant_admin' AND i.active = true AND i.token_expires_at > now() AND i.id <> p_identity_id;
    IF v_other_admins = 0 THEN
      RAISE EXCEPTION 'the last usable tenant administrator cannot be blocked' USING ERRCODE = 'object_in_use';
    END IF;
  END IF;

  -- The sessions are locked and counted before the audit event, so that the event states the number the UPDATE will end.
  SELECT count(*) INTO v_revoked FROM (
    SELECT 1 FROM auth_sessions s
     WHERE s.tenant_id = v_actor_tenant AND s.identity_id = p_identity_id AND s.revoked_at IS NULL AND s.expires_at > now()
     FOR UPDATE
  ) locked_sessions;

  PERFORM append_openppwr_audit_event(
    p_actor_credential, 'staff_identity.blocked', 'identity', p_identity_id::text,
    jsonb_build_object('identityId', p_identity_id, 'role', v_target_role, 'revokedSessions', v_revoked)
  );

  UPDATE identities SET active = false
   WHERE tenant_id = v_actor_tenant AND id = p_identity_id;

  UPDATE auth_sessions SET revoked_at = now()
   WHERE tenant_id = v_actor_tenant AND identity_id = p_identity_id AND revoked_at IS NULL AND expires_at > now();

  RETURN QUERY SELECT true, v_revoked;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 4. Renew: a new credential, shown once; a blocked account is switched back on by it
CREATE OR REPLACE FUNCTION renew_openppwr_staff_identity(
  p_actor_credential text, p_identity_id uuid, p_valid_days integer DEFAULT 90
) RETURNS TABLE (new_credential text, credential_expires_at timestamptz, was_blocked boolean, revoked_sessions integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor_id uuid;
  v_actor_tenant uuid;
  v_actor_role text;
  v_target_role text;
  v_target_active boolean;
  v_token text;
  v_expires timestamptz;
  v_active integer;
  v_revoked integer := 0;
BEGIN
  IF p_valid_days IS NULL OR p_valid_days < 1 OR p_valid_days > 365 THEN
    RAISE EXCEPTION 'credential validity must be between 1 and 365 days' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_actor_credential IS NULL OR length(p_actor_credential) = 0 THEN
    RAISE EXCEPTION 'staff access requires the credential of the identity performing it' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT i.id, i.tenant_id, i.role INTO v_actor_id, v_actor_tenant, v_actor_role
    FROM identities i
   WHERE i.token_hash = p_actor_credential AND i.active = true AND i.token_expires_at > now();
  IF v_actor_id IS NULL THEN
    SELECT i.id, i.tenant_id, i.role INTO v_actor_id, v_actor_tenant, v_actor_role
      FROM auth_sessions s
      JOIN identities i ON i.tenant_id = s.tenant_id AND i.id = s.identity_id
     WHERE s.token_hash = p_actor_credential AND s.revoked_at IS NULL AND s.expires_at > now() AND i.active = true;
  END IF;
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'the acting credential is not valid' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_actor_role = 'tenant_admin' THEN
    SELECT i.role, i.active INTO v_target_role, v_target_active
      FROM identities i
     WHERE i.tenant_id = v_actor_tenant AND i.id = p_identity_id
       AND i.role IN ('tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor');
  END IF;
  IF v_target_role IS NULL THEN
    RAISE EXCEPTION 'no staff account available' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_target_active = false THEN
    -- Switching an account back on counts against the ceiling, under the same lock as a creation.
    PERFORM pg_advisory_xact_lock(hashtextextended('openppwr.staff_access:' || v_actor_tenant::text, 0));
    SELECT count(*) INTO v_active FROM identities i
     WHERE i.tenant_id = v_actor_tenant AND i.active = true
       AND i.role IN ('tenant_admin', 'compliance_manager', 'packaging_editor', 'evidence_contributor', 'evidence_reviewer', 'read_only_auditor');
    IF v_active >= 500 THEN
      RAISE EXCEPTION 'the tenant already has the maximum number of active staff accounts' USING ERRCODE = 'program_limit_exceeded';
    END IF;
  END IF;

  v_expires := now() + make_interval(days => p_valid_days);
  v_token := 'opp_stf_' || encode(gen_random_bytes(24), 'hex');

  SELECT count(*) INTO v_revoked FROM (
    SELECT 1 FROM auth_sessions s
     WHERE s.tenant_id = v_actor_tenant AND s.identity_id = p_identity_id AND s.revoked_at IS NULL AND s.expires_at > now()
     FOR UPDATE
  ) locked_sessions;

  PERFORM append_openppwr_audit_event(
    p_actor_credential, 'staff_identity.renewed', 'identity', p_identity_id::text,
    jsonb_build_object('identityId', p_identity_id, 'role', v_target_role, 'wasBlocked', (v_target_active = false), 'revokedSessions', v_revoked, 'validDays', p_valid_days)
  );

  UPDATE identities
     SET token_hash = encode(digest(v_token, 'sha256'), 'hex'), token_expires_at = v_expires, token_rotated_at = now(), active = true
   WHERE tenant_id = v_actor_tenant AND id = p_identity_id;

  UPDATE auth_sessions SET revoked_at = now()
   WHERE tenant_id = v_actor_tenant AND identity_id = p_identity_id AND revoked_at IS NULL AND expires_at > now();

  RETURN QUERY SELECT v_token, v_expires, (v_target_active = false), v_revoked;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 5. Owner and grants
ALTER FUNCTION provision_openppwr_staff_identity(text, text, text, integer) OWNER TO openppwr_security_owner;
ALTER FUNCTION block_openppwr_staff_identity(text, uuid) OWNER TO openppwr_security_owner;
ALTER FUNCTION renew_openppwr_staff_identity(text, uuid, integer) OWNER TO openppwr_security_owner;

REVOKE ALL ON FUNCTION provision_openppwr_staff_identity(text, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION block_openppwr_staff_identity(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION renew_openppwr_staff_identity(text, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION provision_openppwr_staff_identity(text, text, text, integer) FROM openppwr_app, openppwr_auth, openppwr_maintenance, openppwr_worker, openppwr_rotation, openppwr_supplier_access;
REVOKE ALL ON FUNCTION block_openppwr_staff_identity(text, uuid) FROM openppwr_app, openppwr_auth, openppwr_maintenance, openppwr_worker, openppwr_rotation, openppwr_supplier_access;
REVOKE ALL ON FUNCTION renew_openppwr_staff_identity(text, uuid, integer) FROM openppwr_app, openppwr_auth, openppwr_maintenance, openppwr_worker, openppwr_rotation, openppwr_supplier_access;

GRANT EXECUTE ON FUNCTION provision_openppwr_staff_identity(text, text, text, integer) TO openppwr_staff_access;
GRANT EXECUTE ON FUNCTION block_openppwr_staff_identity(text, uuid) TO openppwr_staff_access;
GRANT EXECUTE ON FUNCTION renew_openppwr_staff_identity(text, uuid, integer) TO openppwr_staff_access;

-- ---------------------------------------------------------------------------------------------------
-- 6. Assertions, written as the reviewer's questions
DO $assert$
DECLARE
  v_signature text;
  v_role text;
  v_problem text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'provision_openppwr_staff_identity(text,text,text,integer)',
    'block_openppwr_staff_identity(text,uuid)',
    'renew_openppwr_staff_identity(text,uuid,integer)'
  ]
  LOOP
    IF pg_get_userbyid((SELECT proowner FROM pg_proc WHERE oid = v_signature::regprocedure)) <> 'openppwr_security_owner' THEN
      v_problem := format('%s is not owned by the security owner', v_signature);
    ELSIF NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_signature::regprocedure) THEN
      v_problem := format('%s is not SECURITY DEFINER', v_signature);
    ELSIF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_signature::regprocedure AND coalesce(p.proconfig, '{}') @> ARRAY['search_path=public, pg_temp']) THEN
      v_problem := format('%s does not fix its search_path', v_signature);
    ELSIF has_function_privilege('public', v_signature::regprocedure, 'EXECUTE') THEN
      v_problem := format('PUBLIC may execute %s', v_signature);
    ELSIF NOT has_function_privilege('openppwr_staff_access', v_signature::regprocedure, 'EXECUTE') THEN
      v_problem := format('the staff access principal cannot execute %s', v_signature);
    END IF;
    -- The rotation and supplier access principals are in this list on purpose: 035 and 075 give each of them a fixed set of
    -- functions, and this is where that stays true.
    FOREACH v_role IN ARRAY ARRAY['openppwr_app', 'openppwr_auth', 'openppwr_maintenance', 'openppwr_worker', 'openppwr_rotation', 'openppwr_supplier_access']
    LOOP
      IF has_function_privilege(v_role, v_signature::regprocedure, 'EXECUTE') THEN
        v_problem := format('%s may execute %s', v_role, v_signature);
      END IF;
    END LOOP;
  END LOOP;

  -- The principal holds these three functions and nothing else.
  IF v_problem IS NULL THEN
    SELECT format('the staff access principal may execute %s', p.oid::regprocedure::text) INTO v_problem
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege('openppwr_staff_access', p.oid, 'EXECUTE')
       AND p.proname NOT IN ('provision_openppwr_staff_identity', 'block_openppwr_staff_identity', 'renew_openppwr_staff_identity')
     LIMIT 1;
  END IF;
  IF v_problem IS NULL AND EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
       AND (has_table_privilege('openppwr_staff_access', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
  ) THEN
    v_problem := 'the staff access principal holds a privilege on a table';
  END IF;
  IF v_problem IS NULL AND (pg_has_role('openppwr_app', 'openppwr_staff_access', 'USAGE') OR pg_has_role('openppwr_app', 'openppwr_staff_access', 'MEMBER')) THEN
    v_problem := 'the request-serving role can assume the staff access principal';
  END IF;
  IF v_problem IS NULL AND EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles r ON r.oid = m.member
     WHERE g.rolname = 'openppwr_staff_access' OR r.rolname = 'openppwr_staff_access'
  ) THEN
    v_problem := 'the staff access principal is entangled in a role membership';
  END IF;
  IF v_problem IS NULL AND (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_staff_access'
        AND action_pattern IN ('staff_identity.provisioned', 'staff_identity.blocked', 'staff_identity.renewed')) <> 3 THEN
    v_problem := 'the staff access audit actions are not registered for the staff access principal';
  END IF;
  IF v_problem IS NULL AND EXISTS (SELECT 1 FROM audit_action_registry WHERE action_pattern LIKE 'staff_identity.%' AND allowed_principal <> 'openppwr_staff_access') THEN
    v_problem := 'a principal with no staff access callsite may claim that a staff account changed';
  END IF;
  IF v_problem IS NULL AND has_table_privilege('openppwr_rotation', 'identities', 'INSERT') THEN
    v_problem := 'the rotation principal may create an identity outside the function';
  END IF;
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'staff access assertion failed: %', v_problem;
  END IF;
END
$assert$;

COMMIT;
