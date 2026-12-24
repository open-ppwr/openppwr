-- SPDX-License-Identifier: Apache-2.0
-- 114: what the background assessor may write is limited to the job it works in, and what it may read to the tenant of a running job.
--
-- The assessor holds a database credential. A process that is taken over with that credential must not be able to write a result, a gap or an
-- evidence reference that the product then treats as valid. Migration 113 bound its writes to a running job of the tenant. This migration binds them
-- to the CONTENT of the job. The database refuses, for the session user `openppwr_assessor`:
--   * an assessment of a subject that is in none of the chunks of the run, of a rule version that is not in force at the instant the run is based on,
--     of another run, or one that carries an evidence reference whose identifier, version or checksum is not the one of an evidence file of the tenant;
--   * any change to a written assessment other than the move `completed` -> `superseded` and the confirmation instant of the run;
--   * a result row of an assessment of another run, or one that names evidence the assessment does not carry;
--   * a gap whose cause is not a failed check of the assessment it points at, a closure of a gap whose cause still fails in that assessment, a
--     change of the owner, the notes, the evidence of a remediation, the identity of a gap, or of what its history already says.
--   * a read of any tenant table while the tenant has no running job.
-- NOT closed here, and stated: a false VALUE of an assessment inside the chunk (PASS where the rule gives FAIL) is not a thing the database can see.
-- Only a second computation by another identity can; that is the verifier (design: `_robocze/W20-A2.md`), not part of this migration.
-- The freeze job still writes `review_snapshots` as the assessor; that moves to the verifier with it.

BEGIN;

CREATE FUNCTION openppwr_assessor_bound_run() RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT substring(current_setting('openppwr.assessor_run', true) from '^assessment:([0-9a-f-]{36})$')::uuid
$$;
REVOKE ALL ON FUNCTION openppwr_assessor_bound_run() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_assessor_bound_run() TO openppwr_assessor;

-- The key of a failed check of a result, the way `planGapChanges` names the cause of a gap.
CREATE FUNCTION openppwr_result_fails(p_explanation jsonb, p_key text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_explanation) = 'array' THEN p_explanation ELSE '[]'::jsonb END) AS e
     WHERE e ->> 'passed' = 'false'
       AND coalesce(nullif(e ->> 'checkId', ''), nullif(e ->> 'field', ''), nullif(e ->> 'evidenceType', ''), nullif(e ->> 'code', '')) = p_key)
$$;
REVOKE ALL ON FUNCTION openppwr_result_fails(jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_result_fails(jsonb, text) TO openppwr_assessor;

-- ---- assessments ------------------------------------------------------------------------------------------------------------
CREATE FUNCTION openppwr_assessments_assessor_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid;
  v_basis timestamptz;
BEGIN
  IF session_user <> 'openppwr_assessor' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  v_run := openppwr_assessor_bound_run();
  IF v_run IS NULL THEN
    RAISE EXCEPTION 'an assessment is written inside an assessment run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT basis_at INTO v_basis FROM assessment_runs WHERE id = v_run AND tenant_id = openppwr_current_tenant();
  IF v_basis IS NULL THEN
    RAISE EXCEPTION 'the run of this transaction is not a run of this tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an assessment is not deleted' USING ERRCODE = 'insufficient_privilege';
  ELSIF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'status' - 'confirmed_at' - 'subject_key') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'confirmed_at' - 'subject_key') THEN
      RAISE EXCEPTION 'a written assessment does not change, except its confirmation' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'completed' AND NEW.status = 'superseded') THEN
      RAISE EXCEPTION 'an assessment goes from completed to superseded and no other way' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at AND NEW.confirmed_at IS DISTINCT FROM date_trunc('milliseconds', v_basis) THEN
      RAISE EXCEPTION 'an assessment is confirmed for the instant the run is based on' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- INSERT
  IF NEW.run_id IS DISTINCT FROM v_run THEN
    RAISE EXCEPTION 'an assessment carries the run it is written in' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status <> 'completed' THEN
    RAISE EXCEPTION 'a new assessment is completed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM assessment_run_chunks c
     WHERE c.run_id = v_run AND c.tenant_id = NEW.tenant_id
       AND (CASE WHEN NEW.subject_kind IN ('packaging', 'packaging_market') THEN NEW.packaging_id ELSE NEW.subject_kind || chr(31) || openppwr_subject_key(NEW.subject_kind, NEW.subject) END) = ANY (c.subject_keys)) THEN
    RAISE EXCEPTION 'the subject of an assessment is in a chunk of its run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM rule_versions r
     WHERE r.tenant_id = NEW.tenant_id AND r.rule_id = NEW.rule_id AND r.version = NEW.rule_version
       AND r.lifecycle_status IN ('draft', 'approved')
       AND r.effective_from <= (v_basis AT TIME ZONE 'UTC')::date AND (r.effective_to IS NULL OR r.effective_to >= (v_basis AT TIME ZONE 'UTC')::date)) THEN
    RAISE EXCEPTION 'the rule version of an assessment is in force at the instant the run is based on' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(NEW.evidence_snapshot) <> 'array' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.evidence_snapshot) AS s
     WHERE NOT EXISTS (SELECT 1 FROM evidence_files f
                        WHERE f.tenant_id = NEW.tenant_id AND f.id::text = s ->> 'id' AND f.version::text = s ->> 'version' AND f.sha256 = s ->> 'sha256')) THEN
    RAISE EXCEPTION 'every evidence reference of an assessment names an evidence file of the tenant with the same version and checksum' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_assessments_assessor_guard() FROM PUBLIC;
CREATE TRIGGER assessments_assessor_guard BEFORE INSERT OR UPDATE OR DELETE ON assessments
  FOR EACH ROW EXECUTE FUNCTION openppwr_assessments_assessor_guard();

-- ---- results ----------------------------------------------------------------------------------------------------------------
CREATE FUNCTION openppwr_results_assessor_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid;
BEGIN
  IF session_user <> 'openppwr_assessor' THEN
    RETURN NEW;
  END IF;
  v_run := openppwr_assessor_bound_run();
  IF v_run IS NULL OR NOT EXISTS (
    SELECT 1 FROM assessments a
     WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.assessment_id AND a.run_id = v_run
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(NEW.evidence_ids) AS ref
                        WHERE ref NOT IN (SELECT s ->> 'id' FROM jsonb_array_elements(a.evidence_snapshot) AS s))) THEN
    RAISE EXCEPTION 'a result belongs to an assessment of this run and names only the evidence of that assessment' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_results_assessor_guard() FROM PUBLIC;
CREATE TRIGGER assessment_results_assessor_guard BEFORE INSERT ON assessment_results
  FOR EACH ROW EXECUTE FUNCTION openppwr_results_assessor_guard();

-- ---- gaps -------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION openppwr_gaps_assessor_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid;
  v_basis timestamptz;
  v_explanation jsonb;
  v_fails boolean;
  v_judged boolean;
BEGIN
  IF session_user <> 'openppwr_assessor' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  v_run := openppwr_assessor_bound_run();
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a gap is not deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT basis_at INTO v_basis FROM assessment_runs WHERE id = v_run AND tenant_id = openppwr_current_tenant();
  IF v_run IS NULL OR v_basis IS NULL THEN
    RAISE EXCEPTION 'a gap is written inside an assessment run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'status' - 'history' - 'updated_at' - 'current_assessment_id' - 'rule_version' - 'subject_key')
       IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'history' - 'updated_at' - 'current_assessment_id' - 'rule_version' - 'subject_key') THEN
      RAISE EXCEPTION 'the identity, owner and remediation of a gap are not the assessor''s to change' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.history IS DISTINCT FROM (SELECT coalesce(jsonb_agg(e ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(NEW.history) WITH ORDINALITY AS t(e, o) WHERE o <= jsonb_array_length(OLD.history)) THEN
      RAISE EXCEPTION 'the history of a gap only grows' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('open', 'closed', 'reopened', 'superseded') THEN
      RAISE EXCEPTION 'a gap is assigned and remediated by people, not by the assessor' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.current_assessment_id IS NOT DISTINCT FROM OLD.current_assessment_id THEN
      RETURN NEW;
    END IF;
    IF NEW.status = 'superseded' THEN
      -- A rule version in force judges another kind of subject than the gap's, and none judges the gap's.
      v_judged := EXISTS (SELECT 1 FROM rule_versions r WHERE r.tenant_id = NEW.tenant_id AND r.rule_id = NEW.rule_id AND r.lifecycle_status IN ('draft', 'approved')
                            AND r.effective_from <= (v_basis AT TIME ZONE 'UTC')::date AND (r.effective_to IS NULL OR r.effective_to >= (v_basis AT TIME ZONE 'UTC')::date) AND r.subject_kind = NEW.subject_kind);
      IF v_judged OR NOT EXISTS (SELECT 1 FROM rule_versions r WHERE r.tenant_id = NEW.tenant_id AND r.rule_id = NEW.rule_id AND r.lifecycle_status IN ('draft', 'approved')
                            AND r.effective_from <= (v_basis AT TIME ZONE 'UTC')::date AND (r.effective_to IS NULL OR r.effective_to >= (v_basis AT TIME ZONE 'UTC')::date) AND r.subject_kind <> NEW.subject_kind) THEN
        RAISE EXCEPTION 'a gap is superseded only when the rule in force judges another kind of subject' USING ERRCODE = 'insufficient_privilege';
      END IF;
      RETURN NEW;
    END IF;
  ELSIF NEW.status <> 'open' THEN
    RAISE EXCEPTION 'a new gap is open' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The assessment the gap points at: of this run, of the gap's rule and subject.
  SELECT r.explanation INTO v_explanation
    FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.current_assessment_id AND a.run_id = v_run
     AND a.rule_id = NEW.rule_id AND a.subject_kind = NEW.subject_kind AND a.subject_key = openppwr_subject_key(NEW.subject_kind, NEW.subject);
  IF v_explanation IS NULL THEN
    RAISE EXCEPTION 'a gap points at an assessment of this run, of its rule and of its subject' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_fails := openppwr_result_fails(v_explanation, NEW.deduplication_key);
  IF NEW.status = 'closed' THEN
    IF v_fails THEN
      RAISE EXCEPTION 'a gap whose cause still fails is not closed' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NOT v_fails THEN
    RAISE EXCEPTION 'an open gap names a failed check of the assessment it points at' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_gaps_assessor_guard() FROM PUBLIC;
CREATE TRIGGER gaps_assessor_guard BEFORE INSERT OR UPDATE OR DELETE ON gaps
  FOR EACH ROW EXECUTE FUNCTION openppwr_gaps_assessor_guard();

-- ---- reads ------------------------------------------------------------------------------------------------------------------
-- The assessor reads a tenant table only while the tenant of the transaction has a running job in the binding of the transaction. The job tables
-- are left out: it claims and releases jobs through them.
DO $reads$
DECLARE
  v_table text;
BEGIN
  FOR v_table IN
    SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
       AND has_table_privilege('openppwr_assessor', c.oid, 'SELECT')
       AND c.relname NOT IN ('assessment_runs', 'review_freeze_runs', 'assessment_run_chunks')
  LOOP
    EXECUTE format('CREATE POLICY assessor_reads_need_job ON %I AS RESTRICTIVE FOR SELECT TO openppwr_assessor USING ((SELECT openppwr_assessor_job_running()))', v_table);
  END LOOP;
END $reads$;

COMMIT;
