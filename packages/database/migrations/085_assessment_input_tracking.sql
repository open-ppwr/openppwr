-- SPDX-License-Identifier: Apache-2.0
-- 085 — a review cannot be frozen on a result computed from data that has changed since (R2-02)
--
-- The freeze checked that every packaging record has a current assessment for every rule in force. It did not check that the
-- assessment still describes the data: change the recycled content of an assessed packaging from 40 % to 1 % (or a mass, a
-- bill of materials line, an evidence file, a register entry, a market), and the old PASS froze unchanged.
--
-- Every table that feeds an assessment now records, in `assessment_input_changes`, when it last changed for which packaging
-- (a row of a table without a packaging reference, such as a component, a material, a supplier or an evidence file, is recorded
-- for the whole tenant, which makes every packaging stale: coarser than necessary and never too fine). An assessment stores
-- when it was recorded (`assessments.recorded_at`, the database clock at the start of its transaction); the freeze refuses
-- while a current assessment is older than a change that reaches its packaging.
--
-- The tables that are NOT inputs are named below and in `apps/api/test/assessment-input-tracking.integration.test.mjs`, which
-- fails for any tenant table that is neither tracked nor named: a register added by a later migration cannot be forgotten.
--
-- Why triggers and not a recomputation of the inputs at the freeze: the inputs are assembled in `assessment-service.mjs` from
-- some thirty queries; a second copy would drift, and an exported single function would put the whole assessment inside the
-- freeze transaction. A change record is cheap, complete by construction (it needs no knowledge of what the rules read), and
-- errs towards "run the assessment again".

BEGIN;

CREATE TABLE assessment_input_changes (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  -- '' means the whole tenant.
  packaging_id text NOT NULL,
  changed_at timestamptz NOT NULL,
  source text NOT NULL,
  PRIMARY KEY (tenant_id, packaging_id)
);
ALTER TABLE assessment_input_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessment_input_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assessment_input_changes USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
COMMENT ON TABLE assessment_input_changes IS 'When the data that feeds an assessment last changed, per packaging (packaging_id empty: the whole tenant). Written by triggers; read by the freeze.';

GRANT SELECT, INSERT, UPDATE ON assessment_input_changes TO openppwr_app, openppwr_worker, openppwr_maintenance;
GRANT SELECT, INSERT, UPDATE, DELETE ON assessment_input_changes TO openppwr_security_owner;

ALTER TABLE assessments ADD COLUMN recorded_at timestamptz NOT NULL DEFAULT now();
COMMENT ON COLUMN assessments.recorded_at IS 'Database time at which the assessment was recorded (start of the transaction): the freeze compares it with assessment_input_changes.';

CREATE FUNCTION track_assessment_input_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_row jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  v_packaging text := CASE TG_TABLE_NAME
    WHEN 'packaging' THEN v_row ->> 'id'
    ELSE coalesce(v_row ->> 'packaging_id', v_row ->> 'parent_packaging_id', '') END;
BEGIN
  INSERT INTO assessment_input_changes (tenant_id, packaging_id, changed_at, source)
  VALUES ((v_row ->> 'tenant_id')::uuid, v_packaging, clock_timestamp(), TG_TABLE_NAME)
  ON CONFLICT (tenant_id, packaging_id) DO UPDATE SET changed_at = excluded.changed_at, source = excluded.source;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION track_assessment_input_change() FROM PUBLIC;

-- Every tenant table except the ones that are not inputs of an assessment.
DO $track$
DECLARE
  v_table text;
  v_not_inputs text[] := ARRAY['assessment_input_changes', 'assessment_results', 'assessments', 'audit_events', 'auth_sessions',
    'bulk_import_runs', 'demo_users', 'deployment_metadata', 'dossier_artifacts', 'evidence_requirements', 'gaps', 'identities',
    'import_row_results', 'import_runs', 'master_data_import_runs', 'review_snapshots', 'rule_bootstrap_retirements',
    'rule_packages', 'rule_versions', 'scan_jobs'];
BEGIN
  FOR v_table IN
    SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT (c.relname = ANY (v_not_inputs))
     ORDER BY c.relname
  LOOP
    EXECUTE format('CREATE TRIGGER track_assessment_input_change AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION track_assessment_input_change()', v_table);
  END LOOP;
END;
$track$;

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
  -- New in 085: the change register that the freeze reads (a reset leaves no record that a past change made anything stale).
  DELETE FROM assessment_input_changes WHERE tenant_id = v_tenant;

  RETURN QUERY SELECT count(*)::integer, v_tenant, v_evidence_keys, v_dossier_keys FROM packaging WHERE tenant_id = v_tenant;
END;
$$;

ALTER FUNCTION reset_openppwr_demo_tenant() OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION reset_openppwr_demo_tenant() FROM PUBLIC;
REVOKE ALL ON FUNCTION reset_openppwr_demo_tenant() FROM openppwr_app;
GRANT EXECUTE ON FUNCTION reset_openppwr_demo_tenant() TO openppwr_maintenance;

COMMIT;
