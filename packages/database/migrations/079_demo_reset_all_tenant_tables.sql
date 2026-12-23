-- SPDX-License-Identifier: Apache-2.0
-- 079 — the demonstration reset left every table of migrations 059 to 076 that does not cascade from packaging
--
-- The reset function (migrations 012, 033, 046) keeps its own list of tables. Since migration 046 the registers of the
-- later migrations were added without teaching it: economic operators and their roles and mandates, the re-use systems and
-- their facts, markets, requirements and confirmations, the EPR producer status, mandates, transfers and end user
-- information, distribution sites and site duty statements, the micro-enterprise statements, and the two import run
-- tables (074 and 076). Everything that references packaging with ON DELETE CASCADE goes with the packaging row, which is
-- why the reset still returned `packaging_remaining = 0` and the canonical demonstration numbers still held. What stayed
-- was every row that references only an operator, a re-use system or nothing: a tenant that had been used was not
-- reset, and the next demonstration started with the previous one's operators, mandates and import records.
--
-- The tables are listed here in the order their references allow, after `DELETE FROM packaging` (the packaging rows take
-- their dependants with them first, which is what makes this order safe: a mandate that a technical documentation row
-- points at is deleted after that row is gone).
--
-- What stays, deliberately, and is named in the assertion below and in `apps/api/test/demo-reset-tables.integration.test.mjs`:
--   audit_events              the chain is append-only and is never deleted, by the reset least of all
--   auth_sessions, identities, demo_users, deployment_metadata
--                             who may sign in and what this deployment is; the reset resets data, not the installation
--   rule_packages, rule_versions, rule_bootstrap_retirements
--                             the regulatory content in force; the reset does not unload rules
--
-- The function keeps its signature, return shape, owner and grants (see 046), so callers and the privilege boundary are
-- unaffected. It is recreated in full for the reason 046 gives: a patch of the body is how a reset starts failing halfway.
--
-- It is migration 079 and not 076 because it names `master_data_import_runs`, which migration 076 creates; the grant to the
-- function owner cannot precede the table.

BEGIN;

-- The owner of the function needs SELECT and DELETE on exactly the tables it deletes from, no more (046).
GRANT SELECT, DELETE ON
  authorised_representative_mandates, bulk_import_runs, distribution_sites, economic_operator_contact_points,
  economic_operator_roles, economic_operators, epr_data_transfers, epr_end_user_information, epr_representative_mandates,
  epr_registration_change_notifications, master_data_import_runs, operator_micro_enterprise_statements, producer_epr_status, reuse_system_confirmations,
  reuse_system_facts, reuse_system_markets, reuse_system_requirements, reuse_systems, site_duty_statements
  TO openppwr_security_owner;

CREATE OR REPLACE FUNCTION reset_openppwr_demo_tenant()
RETURNS TABLE (
  packaging_remaining integer, demo_tenant_id uuid,
  evidence_storage_keys text[], dossier_storage_keys text[]
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
  v_evidence_keys text[];
  v_dossier_keys text[];
BEGIN
  SELECT d.tenant_id INTO v_tenant
    FROM deployment_metadata d
   WHERE d.singleton
     AND d.deployment_mode = 'demo'
     AND d.synthetic_tenant = true
     AND d.tenant_id IS NOT NULL;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'this deployment has no synthetic demonstration tenant'
      USING ERRCODE = 'no_data_found',
            HINT = 'deployment_mode must be demo, set by the installer, and bootstrap must have run.';
  END IF;

  PERFORM set_config('openppwr.tenant_id', v_tenant::text, true);

  -- Unchanged from migration 046 up to and including `packaging`.
  WITH deleted AS (DELETE FROM dossier_artifacts WHERE tenant_id = v_tenant RETURNING storage_key)
    SELECT coalesce(array_agg(storage_key), '{}') INTO v_dossier_keys FROM deleted;

  DELETE FROM review_snapshots  WHERE tenant_id = v_tenant;
  DELETE FROM assessment_results WHERE tenant_id = v_tenant;
  DELETE FROM gaps              WHERE tenant_id = v_tenant;
  DELETE FROM assessments       WHERE tenant_id = v_tenant;
  DELETE FROM scan_jobs         WHERE tenant_id = v_tenant;

  WITH deleted AS (DELETE FROM evidence_files WHERE tenant_id = v_tenant RETURNING storage_key)
    SELECT coalesce(array_agg(storage_key), '{}') INTO v_evidence_keys FROM deleted;

  DELETE FROM evidence_requirements WHERE tenant_id = v_tenant;
  DELETE FROM bom_lines         WHERE tenant_id = v_tenant;
  DELETE FROM boms              WHERE tenant_id = v_tenant;
  DELETE FROM packaging_composition WHERE tenant_id = v_tenant;
  DELETE FROM packaging         WHERE tenant_id = v_tenant;

  -- New in 080. Everything that references packaging with ON DELETE CASCADE is gone now. What remains references only
  -- operators and re-use systems, so dependants come before what they point at.
  DELETE FROM epr_registration_change_notifications WHERE tenant_id = v_tenant;
  DELETE FROM epr_data_transfers               WHERE tenant_id = v_tenant;
  DELETE FROM epr_end_user_information         WHERE tenant_id = v_tenant;
  DELETE FROM epr_representative_mandates      WHERE tenant_id = v_tenant;
  DELETE FROM producer_epr_status              WHERE tenant_id = v_tenant;
  DELETE FROM reuse_system_confirmations       WHERE tenant_id = v_tenant;
  DELETE FROM reuse_system_facts               WHERE tenant_id = v_tenant;
  DELETE FROM reuse_system_markets             WHERE tenant_id = v_tenant;
  DELETE FROM reuse_system_requirements        WHERE tenant_id = v_tenant;
  DELETE FROM reuse_systems                    WHERE tenant_id = v_tenant;
  DELETE FROM site_duty_statements             WHERE tenant_id = v_tenant;
  DELETE FROM distribution_sites               WHERE tenant_id = v_tenant;
  DELETE FROM epr_authorisation_change_notifications WHERE tenant_id = v_tenant;
  DELETE FROM epr_authorisations                  WHERE tenant_id = v_tenant;
  DELETE FROM operator_micro_enterprise_statements WHERE tenant_id = v_tenant;
  DELETE FROM economic_operator_contact_points WHERE tenant_id = v_tenant;
  DELETE FROM authorised_representative_mandates WHERE tenant_id = v_tenant;
  DELETE FROM economic_operator_roles          WHERE tenant_id = v_tenant;
  DELETE FROM economic_operators               WHERE tenant_id = v_tenant;
  DELETE FROM bulk_import_runs                 WHERE tenant_id = v_tenant;
  DELETE FROM master_data_import_runs          WHERE tenant_id = v_tenant;

  DELETE FROM components        WHERE tenant_id = v_tenant;
  DELETE FROM materials         WHERE tenant_id = v_tenant;
  DELETE FROM suppliers         WHERE tenant_id = v_tenant;
  DELETE FROM import_row_results WHERE tenant_id = v_tenant;
  DELETE FROM import_runs       WHERE tenant_id = v_tenant;

  RETURN QUERY SELECT count(*)::integer, v_tenant, v_evidence_keys, v_dossier_keys FROM packaging WHERE tenant_id = v_tenant;
END;
$$;

ALTER FUNCTION reset_openppwr_demo_tenant() OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION reset_openppwr_demo_tenant() FROM PUBLIC;
REVOKE ALL ON FUNCTION reset_openppwr_demo_tenant() FROM openppwr_app;
GRANT EXECUTE ON FUNCTION reset_openppwr_demo_tenant() TO openppwr_maintenance;

-- Assertions.
--   (1) Every table with a tenant_id column is either deleted by the function, reached from a deleted table through a
--       cascading reference, or on the list of tables that stay. A table added by a later migration and forgotten here
--       fails the migration that follows it in the integration test (`demo-reset-tables.integration.test.mjs`), which
--       runs the same computation over the final schema.
--   (2) Every table named in the body is deletable by the function owner (as in 046).
DO $assert$
DECLARE
  v_body text;
  v_problem text;
  v_table text;
  v_keep text[] := ARRAY['audit_events', 'auth_sessions', 'demo_users', 'deployment_metadata', 'identities',
                         'rule_bootstrap_retirements', 'rule_packages', 'rule_versions'];
BEGIN
  SELECT prosrc INTO v_body FROM pg_proc WHERE proname = 'reset_openppwr_demo_tenant';

  WITH RECURSIVE tenant_tables AS (
    SELECT c.oid, c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  ), cleared AS (
    SELECT t.oid FROM tenant_tables t WHERE v_body ~ ('DELETE FROM ' || t.relname || '[^a-z_]')
    UNION
    SELECT con.conrelid
      FROM cleared
      JOIN pg_constraint con ON con.confrelid = cleared.oid AND con.contype = 'f' AND con.confdeltype = 'c'
  )
  SELECT string_agg(t.relname, ', ' ORDER BY t.relname) INTO v_problem
    FROM tenant_tables t
   WHERE t.oid NOT IN (SELECT oid FROM cleared) AND NOT (t.relname = ANY (v_keep));

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tenant tables the demonstration reset leaves behind: %', v_problem;
  END IF;

  FOR v_table IN
    SELECT cl.relname
      FROM pg_class cl
      JOIN pg_namespace n ON n.oid = cl.relnamespace
     WHERE n.nspname = 'public'
       AND cl.relkind = 'r'
       AND v_body ~ ('DELETE FROM ' || cl.relname || '[^a-z_]')
  LOOP
    IF NOT has_table_privilege('openppwr_security_owner', v_table, 'DELETE') THEN
      RAISE EXCEPTION 'the reset deletes from % but its owner cannot: grant SELECT, DELETE to openppwr_security_owner', v_table;
    END IF;
  END LOOP;
END;
$assert$;

COMMIT;
