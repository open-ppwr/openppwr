-- SPDX-License-Identifier: Apache-2.0
-- 075 - Supplier access: a tenant administrator creates, blocks and renews the accounts of one existing supplier
--
-- Not an Article item. Until now a `supplier_user` identity existed only because the one-time bootstrap created it, tied to
-- one fixed supplier. A second supplier could not be given access to the system at all. This migration adds the three
-- operations that make supplier access an administrative act of the tenant:
--
--   provision_openppwr_supplier_identity   creates an identity with the role `supplier_user` for an existing, active supplier
--   block_openppwr_supplier_identity       switches the identity off and ends every session it holds, at once
--   renew_openppwr_supplier_identity       replaces the credential (and switches a blocked identity back on)
--
-- The design follows `rotate_openppwr_identity_credential` (034) point by point, because it is the same kind of act:
--
--   * the actor is NEVER a parameter. It is resolved from the credential presented (operator bearer first, then an
--     interactive session) and must be an active `tenant_admin`; the tenant is the actor's tenant;
--   * the role is NOT a parameter. The INSERT names the literal `supplier_user`. There is no argument, no branch and no
--     column list through which another role could be written, so granting a stronger role by this route is impossible by
--     construction and not by review;
--   * the credential is minted inside the function with `gen_random_bytes`, returned once, and stored only as its SHA-256
--     digest. The audit event carries identifiers, a count and a boolean; it never carries a credential, a digest or the
--     display name (free text is not copied into the immutable chain);
--   * a target that does not exist, belongs to another tenant, is not a `supplier_user`, or is reached by an actor who is
--     not a tenant administrator gets one refusal (`no_data_found`): three different answers would be three oracles;
--   * the supplier must exist in the actor's tenant and be `active`; a supplier of another tenant reads like one that does
--     not exist;
--   * at most 25 active accounts per supplier, so that a leaked administrator credential cannot be turned into an unbounded
--     number of working credentials.
--
-- Who may call them. EXECUTE goes to a principal of its own, `openppwr_supplier_access`, and to nobody else. It is NOT
-- granted to `openppwr_rotation`: migration 035 states that role holds the one rotation function and nothing else
-- ("exactly one EXECUTE", asserted by `credential-rotation-production.integration.test.mjs`), and a role that accumulates
-- capabilities is `openppwr_auth` under another name. The new role follows 035 point by point:
--
--   * NOLOGIN and without a password; `packages/database/src/prepare.mjs` gives it LOGIN when
--     OPENPPWR_SUPPLIER_ACCESS_DATABASE_PASSWORD is set and retires it when it is not, so a deployment that does not want
--     supplier accounts has a credential that cannot log in;
--   * USAGE on the schema and EXECUTE on these three functions, no table, no sequence, no other function;
--   * no membership in any role, and no role is a member of it (NOINHERIT stops inheritance, only the absence of
--     membership stops SET ROLE);
--   * its audit actions are registered for it alone (the rule of 024: a principal claims only what it has a callsite for).
--
-- EXECUTE is not authority by itself: a caller that cannot present the live credential of a tenant administrator can do
-- nothing with it, and none of the three returns a digest or lets the caller name a role.

BEGIN;

-- ---------------------------------------------------------------------------------------------------
-- 0. The principal (as migration 035 creates openppwr_rotation)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openppwr_supplier_access') THEN
    CREATE ROLE openppwr_supplier_access NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO openppwr_supplier_access;

-- ---------------------------------------------------------------------------------------------------
-- 1. The actions, registered for the principal that has a callsite
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('supplier_access.created', 'openppwr_supplier_access'),
  ('supplier_access.blocked', 'openppwr_supplier_access'),
  ('supplier_access.renewed', 'openppwr_supplier_access')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------
-- 2. Create
CREATE OR REPLACE FUNCTION provision_openppwr_supplier_identity(
  p_actor_credential text, p_supplier_id text, p_display_name text, p_valid_days integer DEFAULT 90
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
  IF p_supplier_id IS NULL OR length(p_supplier_id) < 1 OR length(p_supplier_id) > 128 THEN
    RAISE EXCEPTION 'the supplier identifier is not valid' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_actor_credential IS NULL OR length(p_actor_credential) = 0 THEN
    RAISE EXCEPTION 'supplier access requires the credential of the identity performing it' USING ERRCODE = 'insufficient_privilege';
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

  IF v_actor_role <> 'tenant_admin'
     OR NOT EXISTS (SELECT 1 FROM suppliers s WHERE s.tenant_id = v_actor_tenant AND s.id = p_supplier_id AND s.status = 'active') THEN
    RAISE EXCEPTION 'no supplier available for access' USING ERRCODE = 'no_data_found';
  END IF;

  SELECT count(*) INTO v_active FROM identities i
   WHERE i.tenant_id = v_actor_tenant AND i.role = 'supplier_user' AND i.supplier_id = p_supplier_id AND i.active = true;
  IF v_active >= 25 THEN
    RAISE EXCEPTION 'the supplier already has the maximum number of active accounts' USING ERRCODE = 'program_limit_exceeded';
  END IF;

  v_expires := now() + make_interval(days => p_valid_days);
  v_token := 'opp_sup_' || encode(gen_random_bytes(24), 'hex');

  PERFORM append_openppwr_audit_event(
    p_actor_credential, 'supplier_access.created', 'identity', v_id::text,
    jsonb_build_object('identityId', v_id, 'supplierId', p_supplier_id, 'validDays', p_valid_days)
  );

  -- The role is a literal. Nothing the caller sends can reach this column.
  INSERT INTO identities (tenant_id, id, display_name, role, supplier_id, token_hash, active, token_expires_at, token_rotated_at)
  VALUES (v_actor_tenant, v_id, v_name, 'supplier_user', p_supplier_id, encode(digest(v_token, 'sha256'), 'hex'), true, v_expires, now());

  RETURN QUERY SELECT v_id, v_token, v_expires;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 3. Block: the account stops working at once, and so does every session it holds
CREATE OR REPLACE FUNCTION block_openppwr_supplier_identity(p_actor_credential text, p_identity_id uuid)
RETURNS TABLE (blocked boolean, revoked_sessions integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor_id uuid;
  v_actor_tenant uuid;
  v_actor_role text;
  v_target_supplier text;
  v_target_active boolean;
  v_revoked integer := 0;
BEGIN
  IF p_actor_credential IS NULL OR length(p_actor_credential) = 0 THEN
    RAISE EXCEPTION 'supplier access requires the credential of the identity performing it' USING ERRCODE = 'insufficient_privilege';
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
    SELECT i.supplier_id, i.active INTO v_target_supplier, v_target_active
      FROM identities i
     WHERE i.tenant_id = v_actor_tenant AND i.id = p_identity_id AND i.role = 'supplier_user';
  END IF;
  IF v_target_supplier IS NULL THEN
    RAISE EXCEPTION 'no supplier account available' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_target_active = false THEN
    RETURN QUERY SELECT false, 0;
    RETURN;
  END IF;

  PERFORM append_openppwr_audit_event(
    p_actor_credential, 'supplier_access.blocked', 'identity', p_identity_id::text,
    jsonb_build_object('identityId', p_identity_id, 'supplierId', v_target_supplier)
  );

  UPDATE identities SET active = false
   WHERE tenant_id = v_actor_tenant AND id = p_identity_id AND role = 'supplier_user';

  UPDATE auth_sessions SET revoked_at = now()
   WHERE tenant_id = v_actor_tenant AND identity_id = p_identity_id AND revoked_at IS NULL AND expires_at > now();
  GET DIAGNOSTICS v_revoked = ROW_COUNT;

  RETURN QUERY SELECT true, v_revoked;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 4. Renew: a new credential, shown once; a blocked account is switched back on by it
CREATE OR REPLACE FUNCTION renew_openppwr_supplier_identity(
  p_actor_credential text, p_identity_id uuid, p_valid_days integer DEFAULT 90
) RETURNS TABLE (new_credential text, credential_expires_at timestamptz, was_blocked boolean, revoked_sessions integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor_id uuid;
  v_actor_tenant uuid;
  v_actor_role text;
  v_target_supplier text;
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
    RAISE EXCEPTION 'supplier access requires the credential of the identity performing it' USING ERRCODE = 'insufficient_privilege';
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
    SELECT i.supplier_id, i.active INTO v_target_supplier, v_target_active
      FROM identities i
     WHERE i.tenant_id = v_actor_tenant AND i.id = p_identity_id AND i.role = 'supplier_user';
  END IF;
  -- The supplier must still be there and active: access is not renewed for a supplier that has been switched off.
  IF v_target_supplier IS NULL
     OR NOT EXISTS (SELECT 1 FROM suppliers s WHERE s.tenant_id = v_actor_tenant AND s.id = v_target_supplier AND s.status = 'active') THEN
    RAISE EXCEPTION 'no supplier account available' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_target_active = false THEN
    SELECT count(*) INTO v_active FROM identities i
     WHERE i.tenant_id = v_actor_tenant AND i.role = 'supplier_user' AND i.supplier_id = v_target_supplier AND i.active = true;
    IF v_active >= 25 THEN
      RAISE EXCEPTION 'the supplier already has the maximum number of active accounts' USING ERRCODE = 'program_limit_exceeded';
    END IF;
  END IF;

  v_expires := now() + make_interval(days => p_valid_days);
  v_token := 'opp_sup_' || encode(gen_random_bytes(24), 'hex');

  PERFORM append_openppwr_audit_event(
    p_actor_credential, 'supplier_access.renewed', 'identity', p_identity_id::text,
    jsonb_build_object('identityId', p_identity_id, 'supplierId', v_target_supplier, 'wasBlocked', (v_target_active = false), 'validDays', p_valid_days)
  );

  UPDATE identities
     SET token_hash = encode(digest(v_token, 'sha256'), 'hex'), token_expires_at = v_expires, token_rotated_at = now(), active = true
   WHERE tenant_id = v_actor_tenant AND id = p_identity_id AND role = 'supplier_user';

  UPDATE auth_sessions SET revoked_at = now()
   WHERE tenant_id = v_actor_tenant AND identity_id = p_identity_id AND revoked_at IS NULL AND expires_at > now();
  GET DIAGNOSTICS v_revoked = ROW_COUNT;

  RETURN QUERY SELECT v_token, v_expires, (v_target_active = false), v_revoked;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 5. Owner and grants
ALTER FUNCTION provision_openppwr_supplier_identity(text, text, text, integer) OWNER TO openppwr_security_owner;
ALTER FUNCTION block_openppwr_supplier_identity(text, uuid) OWNER TO openppwr_security_owner;
ALTER FUNCTION renew_openppwr_supplier_identity(text, uuid, integer) OWNER TO openppwr_security_owner;

REVOKE ALL ON FUNCTION provision_openppwr_supplier_identity(text, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION block_openppwr_supplier_identity(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION renew_openppwr_supplier_identity(text, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION provision_openppwr_supplier_identity(text, text, text, integer) FROM openppwr_app, openppwr_auth, openppwr_maintenance, openppwr_worker, openppwr_rotation;
REVOKE ALL ON FUNCTION block_openppwr_supplier_identity(text, uuid) FROM openppwr_app, openppwr_auth, openppwr_maintenance, openppwr_worker, openppwr_rotation;
REVOKE ALL ON FUNCTION renew_openppwr_supplier_identity(text, uuid, integer) FROM openppwr_app, openppwr_auth, openppwr_maintenance, openppwr_worker, openppwr_rotation;

GRANT EXECUTE ON FUNCTION provision_openppwr_supplier_identity(text, text, text, integer) TO openppwr_supplier_access;
GRANT EXECUTE ON FUNCTION block_openppwr_supplier_identity(text, uuid) TO openppwr_supplier_access;
GRANT EXECUTE ON FUNCTION renew_openppwr_supplier_identity(text, uuid, integer) TO openppwr_supplier_access;

-- ---------------------------------------------------------------------------------------------------
-- 6. Assertions, written as the reviewer's questions
DO $assert$
DECLARE
  v_signature text;
  v_role text;
  v_problem text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'provision_openppwr_supplier_identity(text,text,text,integer)',
    'block_openppwr_supplier_identity(text,uuid)',
    'renew_openppwr_supplier_identity(text,uuid,integer)'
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
    ELSIF NOT has_function_privilege('openppwr_supplier_access', v_signature::regprocedure, 'EXECUTE') THEN
      v_problem := format('the supplier access principal cannot execute %s', v_signature);
    END IF;
    -- The rotation principal is in this list on purpose: 035 gives it one function, and this is where that stays true.
    FOREACH v_role IN ARRAY ARRAY['openppwr_app', 'openppwr_auth', 'openppwr_maintenance', 'openppwr_worker', 'openppwr_rotation']
    LOOP
      IF has_function_privilege(v_role, v_signature::regprocedure, 'EXECUTE') THEN
        v_problem := format('%s may execute %s', v_role, v_signature);
      END IF;
    END LOOP;
  END LOOP;

  -- The principal holds these three functions and nothing else.
  IF v_problem IS NULL THEN
    SELECT format('the supplier access principal may execute %s', p.oid::regprocedure::text) INTO v_problem
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege('openppwr_supplier_access', p.oid, 'EXECUTE')
       AND p.proname NOT IN ('provision_openppwr_supplier_identity', 'block_openppwr_supplier_identity', 'renew_openppwr_supplier_identity')
       AND p.pronamespace = n.oid
     LIMIT 1;
  END IF;
  IF v_problem IS NULL AND EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
       AND (has_table_privilege('openppwr_supplier_access', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
  ) THEN
    v_problem := 'the supplier access principal holds a privilege on a table';
  END IF;
  IF v_problem IS NULL AND (pg_has_role('openppwr_app', 'openppwr_supplier_access', 'USAGE') OR pg_has_role('openppwr_app', 'openppwr_supplier_access', 'MEMBER')) THEN
    v_problem := 'the request-serving role can assume the supplier access principal';
  END IF;
  IF v_problem IS NULL AND EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles r ON r.oid = m.member
     WHERE g.rolname = 'openppwr_supplier_access' OR r.rolname = 'openppwr_supplier_access'
  ) THEN
    v_problem := 'the supplier access principal is entangled in a role membership';
  END IF;
  IF v_problem IS NULL AND (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_supplier_access'
        AND action_pattern IN ('supplier_access.created', 'supplier_access.blocked', 'supplier_access.renewed')) <> 3 THEN
    v_problem := 'the supplier access audit actions are not registered for the supplier access principal';
  END IF;
  IF v_problem IS NULL AND EXISTS (SELECT 1 FROM audit_action_registry WHERE action_pattern LIKE 'supplier_access.%' AND allowed_principal <> 'openppwr_supplier_access') THEN
    v_problem := 'a principal with no supplier access callsite may claim that supplier access changed';
  END IF;
  IF v_problem IS NULL AND has_table_privilege('openppwr_rotation', 'identities', 'INSERT') THEN
    v_problem := 'the rotation principal may create an identity outside the function';
  END IF;
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'supplier access assertion failed: %', v_problem;
  END IF;
END
$assert$;

COMMIT;
