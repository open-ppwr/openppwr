-- Regulation (EU) 2025/40, Article 44(7) and (8) and Annex IX, Part B, read from the official text (Cellar, English).
--   44(7): the producer submits "the information set out in Part B, point 1, of Annex IX [...] by 1 June for each full preceding
--          calendar year".
--   44(8): below 10 tonnes in a calendar year the producer submits the information of Part B, point 2.
-- epr_report_submissions stores the statement of a person that the report of one producer, Member State and calendar year was
-- submitted (and on which day, by whom) or was not. The content of the report is not stored here: the quantities are those of
-- packaging_market_quantities (067) and the annual statement computes them. No national format is kept, and a recorded submission is
-- the person's statement, not an acceptance by a register.
-- This migration also tracks the three new tables as assessment inputs and recreates the demonstration reset with them.

BEGIN;

CREATE TABLE epr_report_submissions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  reporting_year integer NOT NULL CHECK (reporting_year BETWEEN 2000 AND 2100),
  report_kind text NOT NULL CHECK (report_kind IN ('annex_ix_part_b_point_1', 'annex_ix_part_b_point_2')),
  submission_state text NOT NULL CHECK (submission_state IN ('submitted', 'not_submitted')),
  submitted_on date CHECK (submitted_on IS NULL OR submitted_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  submitted_by text CHECK (submitted_by IS NULL OR submitted_by IN ('producer', 'authorised_representative', 'producer_responsibility_organisation')),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  -- A report for a calendar year cannot be submitted before that year has ended.
  CONSTRAINT epr_report_submissions_state_matches_fields CHECK (
    (submission_state = 'submitted' AND submitted_on IS NOT NULL AND submitted_by IS NOT NULL AND submitted_on >= make_date(reporting_year + 1, 1, 1))
    OR (submission_state = 'not_submitted' AND submitted_on IS NULL AND submitted_by IS NULL)),
  CONSTRAINT epr_report_submissions_identity UNIQUE (tenant_id, id, operator_id, country_code, reporting_year, report_kind),
  CONSTRAINT epr_report_submissions_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code, reporting_year, report_kind) REFERENCES epr_report_submissions (tenant_id, id, operator_id, country_code, reporting_year, report_kind),
  CONSTRAINT epr_report_submissions_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX epr_report_submissions_one_original ON epr_report_submissions (tenant_id, operator_id, country_code, reporting_year, report_kind) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX epr_report_submissions_supersedes_once ON epr_report_submissions (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX epr_report_submissions_by_operator ON epr_report_submissions (tenant_id, operator_id, seq);

COMMENT ON TABLE epr_report_submissions IS 'Article 44(7) and (8), Annex IX, Part B: the statement of a person that the annual report of a producer to the competent authority of a Member State was submitted, or was not, for a calendar year. The content is not stored here. Not an answer of a register.';
COMMENT ON COLUMN epr_report_submissions.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN epr_report_submissions.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN epr_report_submissions.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN epr_report_submissions.operator_id IS 'Article 44(7): the producer whose report this is.';
COMMENT ON COLUMN epr_report_submissions.country_code IS 'Article 44(7): the Member State of the competent authority responsible for the register.';
COMMENT ON COLUMN epr_report_submissions.reporting_year IS 'Annex IX, Part B, points 1(b) and 2(b): the reporting period, a full preceding calendar year.';
COMMENT ON COLUMN epr_report_submissions.report_kind IS 'Article 44(7) and (8): annex_ix_part_b_point_1 = the information of Part B, point 1; annex_ix_part_b_point_2 = the simplified information of Part B, point 2 (under 10 tonnes).';
COMMENT ON COLUMN epr_report_submissions.submission_state IS 'Article 44(7): submitted = the report was submitted; not_submitted = the person states that it was not.';
COMMENT ON COLUMN epr_report_submissions.submitted_on IS 'Article 44(7): the day the report was submitted, to compare with "1 June". Required when submitted; not before the end of the reporting year.';
COMMENT ON COLUMN epr_report_submissions.submitted_by IS 'Article 44(7): who submitted it as national law stipulates - the producer, its authorised representative or a producer responsibility organisation. The product does not decide who must.';
COMMENT ON COLUMN epr_report_submissions.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN epr_report_submissions.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same producer, Member State, year and kind. NULL for an original record.';
COMMENT ON COLUMN epr_report_submissions.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN epr_report_submissions.created_at IS 'Not an Article item. When the row was recorded.';

GRANT SELECT, DELETE ON epr_report_submissions TO openppwr_security_owner;

DO $rls$
BEGIN
  ALTER TABLE epr_report_submissions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE epr_report_submissions FORCE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON epr_report_submissions USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
  REVOKE ALL ON epr_report_submissions FROM PUBLIC;
  GRANT SELECT, INSERT ON epr_report_submissions TO openppwr_app;
  CREATE VIEW epr_report_submissions_current WITH (security_invoker = true) AS
    SELECT r.* FROM epr_report_submissions r WHERE NOT EXISTS (SELECT 1 FROM epr_report_submissions s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);
  REVOKE ALL ON epr_report_submissions_current FROM PUBLIC;
  GRANT SELECT ON epr_report_submissions_current TO openppwr_app;
  CREATE TRIGGER track_assessment_input_change AFTER INSERT OR UPDATE OR DELETE ON epr_report_submissions FOR EACH ROW EXECUTE FUNCTION track_assessment_input_change();
END
$rls$;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('economic_operator.epr_report_submission_recorded', 'openppwr_app'),
  ('economic_operator.epr_report_submission_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- The demonstration reset: the function of 085 with the three tables of 090 and 092 added. The report submissions name operators and are
-- deleted ahead of economic_operators; the two facts of 090 name no operator.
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

  DELETE FROM epr_registration_change_notifications WHERE tenant_id = v_tenant;
  DELETE FROM epr_data_transfers               WHERE tenant_id = v_tenant;
  DELETE FROM epr_end_user_information         WHERE tenant_id = v_tenant;
  DELETE FROM epr_representative_mandates      WHERE tenant_id = v_tenant;
  DELETE FROM producer_epr_status              WHERE tenant_id = v_tenant;
  DELETE FROM epr_report_submissions           WHERE tenant_id = v_tenant;
  DELETE FROM national_producer_register_facts WHERE tenant_id = v_tenant;
  DELETE FROM epr_simplified_threshold_facts   WHERE tenant_id = v_tenant;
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
  DELETE FROM assessment_input_changes WHERE tenant_id = v_tenant;

  RETURN QUERY SELECT count(*)::integer, v_tenant, v_evidence_keys, v_dossier_keys FROM packaging WHERE tenant_id = v_tenant;
END;
$$;

ALTER FUNCTION reset_openppwr_demo_tenant() OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION reset_openppwr_demo_tenant() FROM PUBLIC;
REVOKE ALL ON FUNCTION reset_openppwr_demo_tenant() FROM openppwr_app;
GRANT EXECUTE ON FUNCTION reset_openppwr_demo_tenant() TO openppwr_maintenance;

DO $assert$
DECLARE
  v_flags record;
  v_problem text;
BEGIN
  SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = 'epr_report_submissions'::regclass;
  IF NOT v_flags.enabled OR NOT v_flags.forced THEN RAISE EXCEPTION 'row-level security is not enabled and forced on epr_report_submissions'; END IF;
  IF has_table_privilege('openppwr_app', 'epr_report_submissions', 'UPDATE') OR has_table_privilege('openppwr_app', 'epr_report_submissions', 'DELETE') THEN
    RAISE EXCEPTION 'epr_report_submissions is append-only: the application role must not hold UPDATE or DELETE';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgname = 'track_assessment_input_change'
        AND tgrelid IN ('epr_report_submissions'::regclass, 'national_producer_register_facts'::regclass, 'epr_simplified_threshold_facts'::regclass)) <> 3 THEN
    RAISE EXCEPTION 'a new table of migrations 090 to 092 does not record its changes as assessment inputs';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE proname = 'reset_openppwr_demo_tenant' AND prosrc LIKE '%epr_report_submissions%' AND prosrc LIKE '%national_producer_register_facts%' AND prosrc LIKE '%epr_simplified_threshold_facts%') <> 1 THEN
    RAISE EXCEPTION 'the demonstration reset does not delete the tables of migrations 090 to 092';
  END IF;
  SELECT string_agg(a.attname, ', ') INTO v_problem
    FROM pg_attribute a
   WHERE a.attrelid = 'epr_report_submissions'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+|Annex [IVX]+|Not an Article item)';
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'columns of epr_report_submissions without a reference to the provision they come from: %', v_problem; END IF;
END;
$assert$;

COMMIT;
