-- SPDX-License-Identifier: Apache-2.0
-- 104 - whether the demonstration reset can run on this deployment
--
-- `GET /v1/demo/accounts` told the workbench that the reset exists whenever the maintenance credential was loaded. The reset
-- function itself refuses unless `deployment_metadata` says the deployment is a demonstration with a synthetic tenant, so a
-- deployment with the credential and without that declaration showed a destructive button that answered 404.
--
-- This function answers the one question the signal needs, with the condition `reset_openppwr_demo_tenant()` uses and nothing
-- more: a boolean. It returns no metadata, no tenant identifier and no mode. EXECUTE belongs to the principal that performs the
-- reset (openppwr_maintenance) and to nobody else, so asking costs no more authority than the reset itself already holds.
-- Read-only: STABLE, no write, no audit event.

BEGIN;

CREATE FUNCTION openppwr_demo_reset_available()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM deployment_metadata d
     WHERE d.singleton
       AND d.deployment_mode = 'demo'
       AND d.synthetic_tenant = true
       AND d.tenant_id IS NOT NULL
  );
$$;

ALTER FUNCTION openppwr_demo_reset_available() OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION openppwr_demo_reset_available() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_demo_reset_available() TO openppwr_maintenance;

DO $assert$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['openppwr_app', 'openppwr_auth', 'openppwr_worker', 'openppwr_rotation', 'openppwr_supplier_access',
                                'openppwr_staff_access', 'openppwr_assessor'] LOOP
    IF has_function_privilege(v_role, 'openppwr_demo_reset_available()', 'EXECUTE') THEN
      RAISE EXCEPTION 'demo reset availability assertion failed: % may execute the function', v_role;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('openppwr_maintenance', 'openppwr_demo_reset_available()', 'EXECUTE') THEN
    RAISE EXCEPTION 'demo reset availability assertion failed: the maintenance principal cannot execute the function';
  END IF;
END
$assert$;

COMMIT;
