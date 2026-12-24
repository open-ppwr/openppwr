-- SPDX-License-Identifier: Apache-2.0
-- 115: the assessor proposes, the verifier confirms.
--
-- A process taken over with the credential of the assessor must not be able to leave a result that the product treats as valid. Migrations 113 and 114 bound what
-- the assessor writes to the content of its job; a false VALUE inside that content (PASS where the rule gives FAIL) stayed invisible to the database. This
-- migration adds a second identity that computes every chunk again on its own and is the only one that makes a result valid.
--
--   openppwr_assessor   computes and PROPOSES: it inserts assessments of the status `proposed` (and their results) for the subjects of the chunks of its running job.
--                       It no longer writes gaps, evidence requirements or review snapshots, changes no assessment and sets no confirmation instant.
--                       A `proposed` assessment is not read by any reader of the product (they read `completed`), and it does not supersede the one in force.
--   openppwr_verifier   reads what the assessor reads, computes each chunk again from the data, and promotes a proposal only when its own result is identical:
--                       `proposed -> completed` (the assessment in force becomes `superseded`) or `proposed -> rejected`, through ONE function only. It writes the
--                       gaps and requirements of what it promoted, confirms the pairs it found unchanged, and is the only writer of `review_snapshots`.
--   A run that the assessor has computed is `verifying` until the verifier ends it: `succeeded`, `failed` (a proposal differed) or `cancelled`.
--
-- What this closes: a false result written by a taken-over assessor is never valid, because the verifier computes another value and the proposal is rejected and the
-- run fails with an audit event. What stays open, and is stated: a taken-over VERIFIER alone cannot create an assessment (it holds no INSERT on `assessments`), but
-- it can promote what the assessor proposed without computing, and write gaps that the checks of the assessment it points at justify. Both identities taken over
-- together can make a false result valid. The two credentials, processes and containers share nothing.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openppwr_verifier') THEN
    CREATE ROLE openppwr_verifier NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO openppwr_verifier;

-- ---- state of a run and of a chunk -------------------------------------------------------------------------------------------
ALTER TABLE assessment_runs DROP CONSTRAINT assessment_runs_status_check;
ALTER TABLE assessment_runs ADD CONSTRAINT assessment_runs_status_check CHECK (status IN ('queued', 'running', 'verifying', 'succeeded', 'incomplete', 'failed', 'cancelled'));
ALTER TABLE assessment_runs
  ADD COLUMN verifier_heartbeat_at timestamptz,
  ADD COLUMN verifier_attempts integer NOT NULL DEFAULT 0 CHECK (verifier_attempts >= 0),
  ADD COLUMN verified_chunks integer NOT NULL DEFAULT 0 CHECK (verified_chunks >= 0),
  ADD COLUMN rejected_chunks integer NOT NULL DEFAULT 0 CHECK (rejected_chunks >= 0),
  ADD COLUMN verification_counts jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(verification_counts) = 'object'),
  ADD COLUMN verification_error_code text;
DROP INDEX assessment_runs_one_active_per_tenant;
CREATE UNIQUE INDEX assessment_runs_one_active_per_tenant ON assessment_runs (tenant_id) WHERE status IN ('queued', 'running', 'verifying');
CREATE INDEX assessment_runs_verify_claim ON assessment_runs (requested_at) WHERE status = 'verifying';

ALTER TABLE assessment_run_chunks
  ADD COLUMN verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'rejected', 'stale')),
  ADD COLUMN verified_at timestamptz,
  ADD COLUMN recomputes integer NOT NULL DEFAULT 0 CHECK (recomputes >= 0),
  ADD COLUMN pairs integer NOT NULL DEFAULT 0 CHECK (pairs >= 0),
  ADD COLUMN counts jsonb NOT NULL DEFAULT '{}'::jsonb;

-- A proposal that was returned for a new computation is rejected; the pair is proposed again in the same run.
DROP INDEX assessments_one_per_run_pair;
CREATE UNIQUE INDEX assessments_one_per_run_pair ON assessments (tenant_id, run_id, subject_kind, subject_key, rule_id, rule_version) WHERE run_id IS NOT NULL AND status <> 'rejected';
GRANT UPDATE (pairs, counts) ON assessment_run_chunks TO openppwr_assessor;

ALTER TABLE assessments DROP CONSTRAINT assessments_status_check;
ALTER TABLE assessments ADD CONSTRAINT assessments_status_check CHECK (status IN ('completed', 'superseded', 'proposed', 'rejected'));

CREATE INDEX assessments_current_by_subject ON assessments (tenant_id, subject_kind, subject_key, rule_id, evaluated_at DESC, id DESC) WHERE status = 'completed';
CREATE INDEX assessments_proposed_by_run ON assessments (tenant_id, run_id) WHERE status = 'proposed';

-- ---- what the verifier reads: what the assessor reads ------------------------------------------------------------------------
DO $reads$
DECLARE
  v_table text;
  v_function record;
BEGIN
  FOR v_table IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v') AND has_table_privilege('openppwr_assessor', c.oid, 'SELECT')
     ORDER BY c.relname
  LOOP
    EXECUTE format('GRANT SELECT ON %I TO openppwr_verifier', v_table);
  END LOOP;
  GRANT SELECT (tenant_id, id, display_name, role, supplier_id, active, created_at, token_expires_at) ON identities TO openppwr_verifier;
  -- The functions the assessor was granted by name, except the ones that are its own.
  FOR v_function IN
    SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proacl IS NOT NULL
       AND EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 'openppwr_assessor'::regrole AND a.privilege_type = 'EXECUTE')
       AND p.proname NOT IN ('claim_openppwr_assessment_run', 'claim_openppwr_review_freeze_run', 'purge_openppwr_assessment_run_chunks')
       AND p.proname NOT LIKE 'openppwr\_assessor\_%'
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO openppwr_verifier', v_function.signature);
  END LOOP;
END $reads$;

-- ---- what the assessor loses -------------------------------------------------------------------------------------------------
REVOKE INSERT, UPDATE ON gaps FROM openppwr_assessor;
REVOKE INSERT, UPDATE ON evidence_requirements FROM openppwr_assessor;
REVOKE INSERT ON review_snapshots FROM openppwr_assessor;
REVOKE UPDATE ON assessments FROM openppwr_assessor;
REVOKE UPDATE (status, started_at, finished_at, snapshot_id, refusal_code, refusal_details, attempts, heartbeat_at, last_error_code, correlation_id) ON review_freeze_runs FROM openppwr_assessor;
REVOKE EXECUTE ON FUNCTION claim_openppwr_review_freeze_run(integer) FROM openppwr_assessor;

-- ---- what the verifier writes ------------------------------------------------------------------------------------------------
GRANT INSERT, UPDATE ON gaps TO openppwr_verifier;
GRANT INSERT, UPDATE ON evidence_requirements TO openppwr_verifier;
GRANT INSERT ON review_snapshots TO openppwr_verifier;
GRANT UPDATE (confirmed_at) ON assessments TO openppwr_verifier;
GRANT UPDATE (status, finished_at, last_error_code, verifier_heartbeat_at, verifier_attempts, verified_chunks, rejected_chunks, verification_counts, verification_error_code)
  ON assessment_runs TO openppwr_verifier;
GRANT UPDATE (verification_status, verified_at) ON assessment_run_chunks TO openppwr_verifier;
GRANT UPDATE (status, started_at, finished_at, snapshot_id, refusal_code, refusal_details, attempts, heartbeat_at, last_error_code, correlation_id) ON review_freeze_runs TO openppwr_verifier;
GRANT SELECT, UPDATE ON assessments TO openppwr_security_owner;
GRANT SELECT, UPDATE ON assessment_run_chunks TO openppwr_security_owner;

-- ---- bindings ----------------------------------------------------------------------------------------------------------------
CREATE FUNCTION openppwr_verifier_bound_run() RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT substring(current_setting('openppwr.assessor_run', true) from '^verification:([0-9a-f-]{36})$')::uuid
$$;
REVOKE ALL ON FUNCTION openppwr_verifier_bound_run() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_verifier_bound_run() TO openppwr_verifier, openppwr_security_owner;

CREATE FUNCTION openppwr_verifier_job_running() RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN b ~ '^verification:[0-9a-f-]{36}$' THEN EXISTS (
      SELECT 1 FROM assessment_runs r WHERE r.id = substring(b from '^verification:([0-9a-f-]{36})$')::uuid AND r.status IN ('running', 'verifying')
         AND r.tenant_id = openppwr_current_tenant() AND r.verifier_heartbeat_at > now() - interval '15 minutes')
    WHEN b ~ '^freeze:[0-9a-f-]{36}$' THEN EXISTS (
      SELECT 1 FROM review_freeze_runs r WHERE r.id = substring(b from '^freeze:([0-9a-f-]{36})$')::uuid AND r.status = 'running'
         AND r.tenant_id = openppwr_current_tenant() AND r.heartbeat_at > now() - interval '15 minutes')
    ELSE false
  END FROM (SELECT current_setting('openppwr.assessor_run', true) AS b) AS setting
$$;
REVOKE ALL ON FUNCTION openppwr_verifier_job_running() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_verifier_job_running() TO openppwr_verifier, openppwr_security_owner;
-- the gap guard names both bindings in one expression; reading a binding setting is harmless
GRANT EXECUTE ON FUNCTION openppwr_assessor_bound_run() TO openppwr_verifier;

DO $policies$
DECLARE
  v_table text;
BEGIN
  FOR v_table IN SELECT DISTINCT tablename FROM pg_policies WHERE schemaname = 'public' AND policyname = 'assessor_reads_need_job' LOOP
    EXECUTE format('CREATE POLICY verifier_reads_need_job ON %I AS RESTRICTIVE FOR SELECT TO openppwr_verifier USING ((SELECT openppwr_verifier_job_running()))', v_table);
  END LOOP;
  FOREACH v_table IN ARRAY ARRAY['gaps', 'evidence_requirements', 'review_snapshots'] LOOP
    EXECUTE format('CREATE POLICY verifier_writes_need_job_insert ON %I AS RESTRICTIVE FOR INSERT TO openppwr_verifier WITH CHECK ((SELECT openppwr_verifier_job_running()))', v_table);
  END LOOP;
  FOREACH v_table IN ARRAY ARRAY['gaps', 'evidence_requirements', 'assessments'] LOOP
    EXECUTE format('CREATE POLICY verifier_writes_need_job_update ON %I AS RESTRICTIVE FOR UPDATE TO openppwr_verifier USING ((SELECT openppwr_verifier_job_running())) WITH CHECK ((SELECT openppwr_verifier_job_running()))', v_table);
  END LOOP;
END $policies$;

-- ---- the run guard: who moves a run where ------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assessment_runs_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_caller text := session_user;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user <> 'openppwr_security_owner' THEN
      RAISE EXCEPTION 'assessment runs are kept' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.started_at IS NOT NULL OR NEW.finished_at IS NOT NULL OR NEW.attempts <> 0
       OR NEW.done_pairs <> 0 OR NEW.cancel_requested OR NEW.verifier_attempts <> 0 OR NEW.verified_chunks <> 0 OR NEW.rejected_chunks <> 0 THEN
      RAISE EXCEPTION 'an assessment run starts queued and untouched' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.id <> OLD.id OR NEW.kind <> OLD.kind OR NEW.requested_by <> OLD.requested_by
     OR NEW.requested_at <> OLD.requested_at OR NEW.scope <> OLD.scope OR NEW.basis_at <> OLD.basis_at THEN
    RAISE EXCEPTION 'the identity and scope of an assessment run do not change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('succeeded', 'incomplete', 'failed', 'cancelled') THEN
    RAISE EXCEPTION 'a finished assessment run does not change' USING ERRCODE = 'check_violation';
  END IF;
  IF v_caller = 'openppwr_assessor' THEN
    IF NEW.cancel_requested <> OLD.cancel_requested THEN
      RAISE EXCEPTION 'the assessor does not request cancellation' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- The assessor computes. It hands the run on to verification and never ends it as a success or a cancellation.
    IF NEW.status <> OLD.status AND NOT (
         (OLD.status = 'queued' AND NEW.status = 'running')
      OR (OLD.status = 'running' AND NEW.status IN ('queued', 'verifying', 'failed'))
      OR (OLD.status = 'queued' AND NEW.status = 'failed')) THEN
      RAISE EXCEPTION 'assessment run cannot go from % to % by the assessor', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF v_caller = 'openppwr_verifier' THEN
    IF NEW.cancel_requested <> OLD.cancel_requested THEN
      RAISE EXCEPTION 'the verifier does not request cancellation' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status <> OLD.status AND NOT (OLD.status = 'verifying' AND (NEW.status IN ('succeeded', 'incomplete', 'failed', 'cancelled') OR (NEW.status = 'queued' AND current_user = 'openppwr_security_owner')))
       AND NOT (current_user = 'openppwr_security_owner' AND NEW.status = 'failed' AND OLD.status IN ('running', 'verifying')) THEN
      RAISE EXCEPTION 'assessment run cannot go from % to % by the verifier', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF NEW.status = OLD.status AND NEW.cancel_requested IS NOT DISTINCT FROM OLD.cancel_requested THEN
      RETURN NEW;
    END IF;
    IF NEW.cancel_requested = false AND OLD.cancel_requested = true THEN
      RAISE EXCEPTION 'a cancellation request is not withdrawn' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> OLD.status AND NOT (OLD.status = 'queued' AND NEW.status = 'cancelled') THEN
      RAISE EXCEPTION 'only a queued assessment run is cancelled directly' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ---- the claim of verification work -------------------------------------------------------------------------------------------
CREATE FUNCTION claim_openppwr_verification(p_stale_seconds integer DEFAULT 300)
RETURNS TABLE (tenant_id uuid, run_id uuid, requested_by uuid, kind text, attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_run assessment_runs%ROWTYPE;
BEGIN
  IF session_user <> 'openppwr_verifier' THEN
    RAISE EXCEPTION 'only the verifier claims verification work' USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    SELECT r.* INTO v_run FROM assessment_runs r
     WHERE (r.status = 'verifying' OR (r.status = 'running' AND EXISTS (SELECT 1 FROM assessment_run_chunks c WHERE c.run_id = r.id AND c.tenant_id = r.tenant_id AND c.status = 'done' AND c.verification_status = 'pending')))
       AND (r.verifier_heartbeat_at IS NULL OR r.verifier_heartbeat_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 300), 30)))
     ORDER BY r.requested_at, r.id
     FOR UPDATE SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    IF v_run.verifier_attempts >= 5 THEN
      UPDATE assessment_runs SET status = 'failed', finished_at = now(), last_error_code = 'VERIFICATION_ATTEMPTS_EXHAUSTED', total_pairs = 0, done_pairs = 0, outcome_counts = '{}'::jsonb, verification_error_code = coalesce(v_run.verification_error_code, 'VERIFICATION_ATTEMPTS_EXHAUSTED')
       WHERE assessment_runs.tenant_id = v_run.tenant_id AND assessment_runs.id = v_run.id;
      UPDATE assessments SET status = 'rejected' WHERE assessments.tenant_id = v_run.tenant_id AND assessments.run_id = v_run.id AND assessments.status = 'proposed';
      CONTINUE;
    END IF;
    UPDATE assessment_runs SET verifier_attempts = v_run.verifier_attempts + 1, verifier_heartbeat_at = now()
     WHERE assessment_runs.tenant_id = v_run.tenant_id AND assessment_runs.id = v_run.id;
    RETURN QUERY SELECT v_run.tenant_id, v_run.id, v_run.requested_by, v_run.kind, v_run.verifier_attempts + 1;
    RETURN;
  END LOOP;
END $$;
ALTER FUNCTION claim_openppwr_verification(integer) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION claim_openppwr_verification(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_openppwr_verification(integer) TO openppwr_verifier;

-- The freeze moves to the verifier: it is the only writer of review snapshots.
CREATE OR REPLACE FUNCTION claim_openppwr_review_freeze_run(p_stale_seconds integer DEFAULT 300)
RETURNS TABLE (tenant_id uuid, run_id uuid, requested_by uuid, request jsonb, attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_run review_freeze_runs%ROWTYPE;
BEGIN
  IF session_user <> 'openppwr_verifier' THEN
    RAISE EXCEPTION 'only the verifier claims freeze runs' USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    SELECT r.* INTO v_run FROM review_freeze_runs r
     WHERE r.status = 'queued'
        OR (r.status = 'running' AND r.heartbeat_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 300), 30)))
     ORDER BY r.requested_at, r.id
     FOR UPDATE SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    IF v_run.attempts >= 5 THEN
      UPDATE review_freeze_runs SET status = 'failed', finished_at = now(), last_error_code = 'RUN_ATTEMPTS_EXHAUSTED'
       WHERE review_freeze_runs.tenant_id = v_run.tenant_id AND review_freeze_runs.id = v_run.id;
      CONTINUE;
    END IF;
    UPDATE review_freeze_runs SET status = 'running', attempts = v_run.attempts + 1, started_at = coalesce(v_run.started_at, now()),
           heartbeat_at = now(), correlation_id = gen_random_uuid()
     WHERE review_freeze_runs.tenant_id = v_run.tenant_id AND review_freeze_runs.id = v_run.id;
    RETURN QUERY SELECT v_run.tenant_id, v_run.id, v_run.requested_by, v_run.request, v_run.attempts + 1;
    RETURN;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION claim_openppwr_review_freeze_run(integer) TO openppwr_verifier;

-- ---- the promotion: the one way out of `proposed` ---------------------------------------------------------------------------
-- `p_decisions` is [{id, decision}] with decision `completed` or `rejected`. For `completed` the assessment in force of the same subject and rule becomes
-- `superseded` and the proposal points at it, which is what the writer of a synchronous run did when it inserted the row. Only the verifier calls it, only
-- inside the verification of the run it names, and only for proposals of that run.
CREATE FUNCTION promote_openppwr_assessment_proposals(p_run uuid, p_decisions jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := openppwr_current_tenant();
  v_count integer := 0;
  v_decision record;
  v_proposal assessments%ROWTYPE;
  v_prior uuid;
BEGIN
  IF session_user <> 'openppwr_verifier' THEN
    RAISE EXCEPTION 'only the verifier promotes proposals' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_tenant IS NULL OR openppwr_verifier_bound_run() IS DISTINCT FROM p_run OR NOT openppwr_verifier_job_running() THEN
    RAISE EXCEPTION 'proposals are promoted inside the verification of their run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_decisions) <> 'array' THEN
    RAISE EXCEPTION 'decisions are an array' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR v_decision IN
    SELECT (e ->> 'id')::uuid AS id, e ->> 'decision' AS decision FROM jsonb_array_elements(p_decisions) AS e ORDER BY (e ->> 'id')::uuid
  LOOP
    IF v_decision.decision NOT IN ('completed', 'rejected') THEN
      RAISE EXCEPTION 'a proposal is completed or rejected' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    SELECT * INTO v_proposal FROM assessments a WHERE a.tenant_id = v_tenant AND a.id = v_decision.id AND a.run_id = p_run AND a.status = 'proposed' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'no proposal % in the run', v_decision.id USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_decision.decision = 'rejected' THEN
      UPDATE assessments SET status = 'rejected' WHERE tenant_id = v_tenant AND id = v_proposal.id;
    ELSE
      SELECT a.id INTO v_prior FROM assessments a
       WHERE a.tenant_id = v_tenant AND a.subject_kind = v_proposal.subject_kind AND a.subject_key = v_proposal.subject_key AND a.rule_id = v_proposal.rule_id AND a.status = 'completed'
       ORDER BY a.evaluated_at DESC, a.id DESC LIMIT 1 FOR UPDATE;
      IF v_prior IS NOT NULL THEN
        UPDATE assessments SET status = 'superseded' WHERE tenant_id = v_tenant AND id = v_prior;
      END IF;
      UPDATE assessments SET status = 'completed', supersedes_id = v_prior WHERE tenant_id = v_tenant AND id = v_proposal.id;
    END IF;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END $$;
ALTER FUNCTION promote_openppwr_assessment_proposals(uuid, jsonb) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION promote_openppwr_assessment_proposals(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION promote_openppwr_assessment_proposals(uuid, jsonb) TO openppwr_verifier;

-- ---- the status of an assessment: who may move it ----------------------------------------------------------------------------
CREATE FUNCTION openppwr_assessments_status_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'proposed' AND session_user <> 'openppwr_assessor' THEN
      RAISE EXCEPTION 'only the assessor proposes an assessment' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'rejected' THEN
      RAISE EXCEPTION 'an assessment is rejected after it was proposed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'rejected' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'a rejected assessment does not change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'proposed' THEN
      RAISE EXCEPTION 'an assessment does not go back to proposed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.status = 'proposed' AND (current_user <> 'openppwr_security_owner' OR NEW.status NOT IN ('completed', 'rejected')) THEN
      RAISE EXCEPTION 'a proposal is completed or rejected by the promotion function and in no other way' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_assessments_status_guard() FROM PUBLIC;
CREATE TRIGGER assessments_status_guard BEFORE INSERT OR UPDATE ON assessments
  FOR EACH ROW EXECUTE FUNCTION openppwr_assessments_status_guard();

-- ---- the guards of 114 for the proposals ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION openppwr_assessments_assessor_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid;
  v_basis timestamptz;
  v_requester uuid;
BEGIN
  IF session_user <> 'openppwr_assessor' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'the assessor writes proposals and changes none' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_run := openppwr_assessor_bound_run();
  IF v_run IS NULL THEN
    RAISE EXCEPTION 'an assessment is proposed inside an assessment run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT basis_at, requested_by INTO v_basis, v_requester FROM assessment_runs WHERE id = v_run AND tenant_id = openppwr_current_tenant();
  IF v_basis IS NULL THEN
    RAISE EXCEPTION 'the run of this transaction is not a run of this tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.run_id IS DISTINCT FROM v_run THEN
    RAISE EXCEPTION 'an assessment carries the run it is written in' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status <> 'proposed' OR NEW.supersedes_id IS NOT NULL OR NEW.confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'the assessor proposes: status proposed, nothing superseded, nothing confirmed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.recorded_at IS DISTINCT FROM now() OR date_trunc('milliseconds', NEW.evaluated_at) IS DISTINCT FROM date_trunc('milliseconds', v_basis) OR NEW.evaluated_by IS DISTINCT FROM v_requester THEN
    RAISE EXCEPTION 'a proposal is recorded now, evaluated at the instant the run is based on, for the requester of the run' USING ERRCODE = 'insufficient_privilege';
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

CREATE OR REPLACE FUNCTION openppwr_results_assessor_guard() RETURNS trigger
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
     WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.assessment_id AND a.run_id = v_run AND a.status = 'proposed'
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(NEW.evidence_ids) AS ref
                        WHERE ref NOT IN (SELECT s ->> 'id' FROM jsonb_array_elements(a.evidence_snapshot) AS s))) THEN
    RAISE EXCEPTION 'a result belongs to a proposal of this run and names only the evidence of that assessment' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

-- The gap guard applies to the verifier too: a gap names a failed check of the assessment of its run it points at; a gap whose cause still fails is not closed.
CREATE OR REPLACE FUNCTION openppwr_gaps_assessor_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid;
  v_basis timestamptz;
  v_explanation jsonb;
  v_fails boolean;
  v_judged boolean;
  v_withdrawn boolean;
BEGIN
  IF session_user NOT IN ('openppwr_assessor', 'openppwr_verifier') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  v_run := CASE session_user WHEN 'openppwr_verifier' THEN openppwr_verifier_bound_run() ELSE openppwr_assessor_bound_run() END;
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
      RAISE EXCEPTION 'the identity, owner and remediation of a gap are not the service''s to change' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.history IS DISTINCT FROM (SELECT coalesce(jsonb_agg(e ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(NEW.history) WITH ORDINALITY AS t(e, o) WHERE o <= jsonb_array_length(OLD.history)) THEN
      RAISE EXCEPTION 'the history of a gap only grows' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('open', 'closed', 'reopened', 'superseded') THEN
      RAISE EXCEPTION 'a gap is assigned and remediated by people, not by a service' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.current_assessment_id IS NOT DISTINCT FROM OLD.current_assessment_id THEN
      RETURN NEW;
    END IF;
    IF NEW.status = 'superseded' THEN
      -- What this run judged says which kind the rule in force judges: the rule is selected by precedence, date and version, which the database does not repeat; the run's own
      -- promoted assessments are the evidence. The new subject has to be assessed in this run, and the old one must not be.
      v_judged := EXISTS (SELECT 1 FROM assessments a WHERE a.run_id = v_run AND a.tenant_id = NEW.tenant_id AND a.rule_id = NEW.rule_id AND a.status = 'completed' AND a.subject_kind = NEW.subject_kind AND NOT EXISTS (SELECT 1 FROM assessment_results x WHERE x.tenant_id = a.tenant_id AND x.assessment_id = a.id AND x.explanation @> '[{"code":"subject_unassigned"}]'::jsonb));
      -- A gap is superseded when the rule in force judges another kind of subject, or when the market it is about was withdrawn (the record says so) and stands
      -- no longer: the subject has ended, nobody can close its gap, and it is not counted as resolved.
      v_withdrawn := (NEW.subject_kind = 'packaging_market'
          AND EXISTS (SELECT 1 FROM packaging_markets_current m WHERE m.tenant_id = NEW.tenant_id AND m.origin <> 'backfilled_from_legacy_country_2_0_0' AND m.packaging_id = NEW.subject ->> 'packagingId'
                         AND m.country_code = NEW.subject ->> 'country' AND m.withdrawn_on IS NOT NULL AND m.withdrawn_on <= (v_basis AT TIME ZONE 'UTC')::date)
          AND NOT EXISTS (SELECT 1 FROM packaging_markets_active m WHERE m.tenant_id = NEW.tenant_id AND m.packaging_id = NEW.subject ->> 'packagingId' AND m.country_code = NEW.subject ->> 'country'))
        OR (NEW.subject_kind IN ('operator_market', 'operator_market_year')
          AND EXISTS (SELECT 1 FROM packaging_markets_current m WHERE m.tenant_id = NEW.tenant_id AND m.origin <> 'backfilled_from_legacy_country_2_0_0'
                         AND m.country_code = NEW.subject ->> 'country' AND m.withdrawn_on IS NOT NULL AND m.withdrawn_on <= (v_basis AT TIME ZONE 'UTC')::date));
      IF NOT v_withdrawn AND (v_judged OR NOT EXISTS (SELECT 1 FROM assessments a WHERE a.run_id = v_run AND a.tenant_id = NEW.tenant_id AND a.rule_id = NEW.rule_id AND a.status = 'completed' AND a.subject_kind <> NEW.subject_kind AND NOT EXISTS (SELECT 1 FROM assessment_results x WHERE x.tenant_id = a.tenant_id AND x.assessment_id = a.id AND x.explanation @> '[{"code":"subject_unassigned"}]'::jsonb))) THEN
        RAISE EXCEPTION 'a gap is superseded only when the rule in force judges another kind of subject or the market of its subject was withdrawn' USING ERRCODE = 'insufficient_privilege';
      END IF;
      RETURN NEW;
    END IF;
  ELSIF NEW.status <> 'open' THEN
    RAISE EXCEPTION 'a new gap is open' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT r.explanation INTO v_explanation
    FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.current_assessment_id AND a.run_id = v_run AND a.status = 'completed'
     AND a.rule_id = NEW.rule_id AND a.subject_kind = NEW.subject_kind AND a.subject_key = openppwr_subject_key(NEW.subject_kind, NEW.subject);
  IF v_explanation IS NULL THEN
    RAISE EXCEPTION 'a gap points at a valid assessment of this run, of its rule and of its subject' USING ERRCODE = 'insufficient_privilege';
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
GRANT EXECUTE ON FUNCTION openppwr_result_fails(jsonb, text) TO openppwr_verifier;
GRANT EXECUTE ON FUNCTION openppwr_subject_key(text, jsonb) TO openppwr_verifier;

-- The confirmation instant: the verifier sets it to the basis of the run, on a valid assessment, and changes nothing else of an assessment.
CREATE FUNCTION openppwr_assessments_verifier_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_basis timestamptz;
BEGIN
  IF session_user <> 'openppwr_verifier' OR current_user = 'openppwr_security_owner' THEN
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'the verifier creates no assessment; it promotes proposals' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT basis_at INTO v_basis FROM assessment_runs WHERE id = openppwr_verifier_bound_run() AND tenant_id = openppwr_current_tenant();
  IF v_basis IS NULL OR OLD.status <> 'completed' OR (to_jsonb(NEW) - 'confirmed_at' - 'subject_key') IS DISTINCT FROM (to_jsonb(OLD) - 'confirmed_at' - 'subject_key')
     OR NEW.confirmed_at IS DISTINCT FROM date_trunc('milliseconds', v_basis) THEN
    RAISE EXCEPTION 'a valid assessment is confirmed for the instant the run is based on and changes in no other way' USING ERRCODE = 'insufficient_privilege', DETAIL = format('basis=%s old_status=%s new_confirmed=%s other_same=%s', v_basis, OLD.status, NEW.confirmed_at, (to_jsonb(NEW) - 'confirmed_at' - 'subject_key') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'confirmed_at' - 'subject_key'));
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_assessments_verifier_guard() FROM PUBLIC;
CREATE TRIGGER assessments_verifier_guard BEFORE INSERT OR UPDATE ON assessments
  FOR EACH ROW EXECUTE FUNCTION openppwr_assessments_verifier_guard();

-- A review is frozen only when nothing awaits verification and no run is under way.
CREATE FUNCTION openppwr_review_snapshots_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user = 'openppwr_verifier' AND (
       EXISTS (SELECT 1 FROM assessment_runs r WHERE r.tenant_id = NEW.tenant_id AND r.status IN ('queued', 'running', 'verifying'))) THEN
    RAISE EXCEPTION 'a review is not frozen while results await verification or a run is under way' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION openppwr_review_snapshots_guard() FROM PUBLIC;
CREATE TRIGGER review_snapshots_verifier_guard BEFORE INSERT ON review_snapshots
  FOR EACH ROW EXECUTE FUNCTION openppwr_review_snapshots_guard();

-- ---- audit ---------------------------------------------------------------------------------------------------------------------
DELETE FROM audit_action_registry WHERE allowed_principal = 'openppwr_assessor'
   AND action_pattern IN ('assessment_run.completed', 'assessment_run.cancelled', 'assessment.completed', 'gap.superseded_by_subject',
                          'review_freeze_run.completed', 'review_freeze_run.refused', 'review_freeze_run.failed', 'review_snapshot.frozen');
INSERT INTO audit_action_registry (action_pattern, allowed_principal) VALUES
  ('assessment_run.completed', 'openppwr_verifier'),
  ('assessment_run.cancelled', 'openppwr_verifier'),
  ('assessment_run.failed', 'openppwr_verifier'),
  ('assessment_run.verification_failed', 'openppwr_verifier'),
  ('assessment.completed', 'openppwr_verifier'),
  ('gap.superseded_by_subject', 'openppwr_verifier'),
  ('review_freeze_run.completed', 'openppwr_verifier'),
  ('review_freeze_run.refused', 'openppwr_verifier'),
  ('review_freeze_run.failed', 'openppwr_verifier'),
  ('review_snapshot.frozen', 'openppwr_verifier')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;


-- The audit append (migration 100) with the branch of the verifier.
CREATE OR REPLACE FUNCTION append_openppwr_audit_event(
  p_actor_token_hash text, p_action text, p_entity_type text, p_entity_id text, p_payload jsonb
) RETURNS TABLE (event_id uuid, event_hash text, previous_hash text, tenant uuid, actor uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_caller text := session_user;
  v_tenant uuid;
  v_actor uuid;
  v_event_id uuid := gen_random_uuid();
  v_previous text;
  v_hash text;
  v_occurred timestamptz := now();
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_binding text;
  v_kind text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('openppwr-audit-chain'));

  IF p_action IS NULL OR length(p_action) = 0 OR p_entity_type IS NULL THEN
    RAISE EXCEPTION 'audit event is incomplete' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM audit_action_registry r
     WHERE r.allowed_principal = v_caller AND p_action LIKE r.action_pattern
  ) THEN
    RAISE EXCEPTION 'action % is not registered for %', p_action, v_caller
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_actor_token_hash IS NOT NULL THEN
    SELECT i.tenant_id, i.id INTO v_tenant, v_actor
      FROM identities i
     WHERE i.token_hash = p_actor_token_hash AND i.active = true
       AND (i.token_expires_at IS NULL OR i.token_expires_at > now());
    IF v_actor IS NULL THEN
      SELECT i.tenant_id, i.id INTO v_tenant, v_actor
        FROM auth_sessions s
        JOIN identities i ON i.tenant_id = s.tenant_id AND i.id = s.identity_id
       WHERE s.token_hash = p_actor_token_hash AND s.revoked_at IS NULL
         AND s.expires_at > now() AND i.active = true;
    END IF;
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'audit actor credential is not valid' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF v_caller = 'openppwr_maintenance'
        AND p_action IN ('demo.reset', 'demo.reset.completed')
        AND p_entity_type = 'tenant'
        AND p_entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_tenant := p_entity_id::uuid;
    IF NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = v_tenant) THEN
      RAISE EXCEPTION 'maintenance audit tenant does not exist' USING ERRCODE = 'foreign_key_violation';
    END IF;
    v_actor := md5('openppwr_maintenance')::uuid;
    v_payload := v_payload || jsonb_build_object('servicePrincipal', v_caller);
  ELSIF v_caller = 'openppwr_assessor' THEN
    -- The background principal holds no credential, and a verifier must not be stored in a job row. Its events are attributed to the
    -- person who requested the job it is executing, only while that job is running, fresh and in the tenant of the transaction.
    v_binding := current_setting('openppwr.assessor_run', true);
    IF v_binding ~ '^assessment:[0-9a-f-]{36}$' THEN
      v_kind := 'assessment';
      SELECT r.tenant_id, r.requested_by INTO v_tenant, v_actor
        FROM assessment_runs r
       WHERE r.id = substr(v_binding, 12)::uuid AND r.status = 'running'
         AND r.tenant_id = openppwr_current_tenant() AND r.heartbeat_at > now() - interval '15 minutes';
    ELSIF v_binding ~ '^freeze:[0-9a-f-]{36}$' THEN
      v_kind := 'freeze';
      SELECT r.tenant_id, r.requested_by INTO v_tenant, v_actor
        FROM review_freeze_runs r
       WHERE r.id = substr(v_binding, 8)::uuid AND r.status = 'running'
         AND r.tenant_id = openppwr_current_tenant() AND r.heartbeat_at > now() - interval '15 minutes';
    END IF;
    IF v_actor IS NULL OR NOT EXISTS (SELECT 1 FROM identities i WHERE i.tenant_id = v_tenant AND i.id = v_actor AND i.active = true) THEN
      RAISE EXCEPTION 'an assessor audit event requires a running job' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- What the principal may say is bound to the job it is executing, so that a compromised assessor cannot put words in the mouth of the
    -- person who requested the job: an event about a run is about THIS run, an event of the other kind is refused, and every event carries,
    -- stamped here and never taken from the caller, who performed it (servicePrincipal) and in which run (runKind, runId). The actor of the
    -- event is the person who requested the run; the stamp says it was the service that acted for them.
    IF (p_action LIKE 'assessment\_run.%' OR p_action = 'assessment.completed') AND v_kind <> 'assessment' THEN
      RAISE EXCEPTION 'action % belongs to an assessment run', p_action USING ERRCODE = 'insufficient_privilege';
    ELSIF (p_action LIKE 'review\_freeze\_run.%' OR p_action = 'review_snapshot.frozen') AND v_kind <> 'freeze' THEN
      RAISE EXCEPTION 'action % belongs to a review freeze run', p_action USING ERRCODE = 'insufficient_privilege';
    ELSIF (p_action LIKE 'assessment\_run.%' OR p_action LIKE 'review\_freeze\_run.%')
          AND (p_entity_type <> CASE v_kind WHEN 'freeze' THEN 'review_freeze_run' ELSE 'assessment_run' END OR p_entity_id IS DISTINCT FROM substr(v_binding, length(v_kind) + 2)) THEN
      RAISE EXCEPTION 'a run event is about the run it is executed in' USING ERRCODE = 'insufficient_privilege';
    END IF;
    v_payload := v_payload - 'servicePrincipal' - 'runKind' - 'runId'
                 || jsonb_build_object('servicePrincipal', v_caller, 'runKind', v_kind, 'runId', substr(v_binding, length(v_kind) + 2));
  ELSIF v_caller = 'openppwr_verifier' THEN
    -- The verifier holds no credential either. Its events are attributed to the requester of the run it verifies (status verifying, fresh heartbeat of the
    -- verifier) or of the freeze it executes, in the tenant of the transaction; the stamp says the service acted.
    v_binding := current_setting('openppwr.assessor_run', true);
    IF v_binding ~ '^verification:[0-9a-f-]{36}$' THEN
      v_kind := 'verification';
      SELECT r.tenant_id, r.requested_by INTO v_tenant, v_actor
        FROM assessment_runs r
       WHERE r.id = substr(v_binding, 14)::uuid AND r.status IN ('running', 'verifying')
         AND r.tenant_id = openppwr_current_tenant() AND r.verifier_heartbeat_at > now() - interval '15 minutes';
    ELSIF v_binding ~ '^freeze:[0-9a-f-]{36}$' THEN
      v_kind := 'freeze';
      SELECT r.tenant_id, r.requested_by INTO v_tenant, v_actor
        FROM review_freeze_runs r
       WHERE r.id = substr(v_binding, 8)::uuid AND r.status = 'running'
         AND r.tenant_id = openppwr_current_tenant() AND r.heartbeat_at > now() - interval '15 minutes';
    END IF;
    IF v_actor IS NULL OR NOT EXISTS (SELECT 1 FROM identities i WHERE i.tenant_id = v_tenant AND i.id = v_actor AND i.active = true) THEN
      RAISE EXCEPTION 'a verifier audit event requires a running job' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (p_action LIKE 'assessment\_run.%' OR p_action IN ('assessment.completed', 'gap.superseded_by_subject')) AND v_kind <> 'verification' THEN
      RAISE EXCEPTION 'action % belongs to the verification of an assessment run', p_action USING ERRCODE = 'insufficient_privilege';
    ELSIF (p_action LIKE 'review\_freeze\_run.%' OR p_action = 'review_snapshot.frozen') AND v_kind <> 'freeze' THEN
      RAISE EXCEPTION 'action % belongs to a review freeze run', p_action USING ERRCODE = 'insufficient_privilege';
    ELSIF (p_action LIKE 'assessment\_run.%' OR p_action LIKE 'review\_freeze\_run.%')
          AND (p_entity_type <> CASE v_kind WHEN 'freeze' THEN 'review_freeze_run' ELSE 'assessment_run' END OR p_entity_id IS DISTINCT FROM substr(v_binding, length(v_kind) + 2)) THEN
      RAISE EXCEPTION 'a run event is about the run it is executed in' USING ERRCODE = 'insufficient_privilege';
    END IF;
    v_payload := v_payload - 'servicePrincipal' - 'runKind' - 'runId'
                 || jsonb_build_object('servicePrincipal', v_caller, 'runKind', v_kind, 'runId', substr(v_binding, length(v_kind) + 2));
  ELSE
    RAISE EXCEPTION 'an audit event requires an actor credential' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- The one changed line. `v_tenant` is derived above from the presented credential or from the registered
  -- maintenance callsite, never from an argument, so the chain a caller extends is not a caller's choice.
  v_previous := openppwr_audit_chain_head(v_tenant);
  v_hash := openppwr_audit_canonical_hash_v2(
    v_event_id, v_tenant, v_actor, p_action, p_entity_type, p_entity_id,
    v_payload, v_occurred, v_previous);

  INSERT INTO audit_events (tenant_id, event_id, actor_id, action, entity_type, entity_id,
                            payload, occurred_at, previous_hash, event_hash, hash_algorithm)
  VALUES (v_tenant, v_event_id, v_actor, p_action, p_entity_type, p_entity_id,
          v_payload, v_occurred, v_previous, v_hash, 'sql-canonical-v2');

  RETURN QUERY SELECT v_event_id, v_hash, v_previous, v_tenant, v_actor;
END $$;

ALTER FUNCTION append_openppwr_audit_event(text, text, text, text, jsonb) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION append_openppwr_audit_event(text, text, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION append_openppwr_audit_event(text, text, text, text, jsonb) FROM openppwr_auth;
GRANT EXECUTE ON FUNCTION append_openppwr_audit_event(text, text, text, text, jsonb) TO openppwr_app, openppwr_maintenance, openppwr_worker, openppwr_assessor, openppwr_verifier;
GRANT SELECT ON assessment_runs, review_freeze_runs TO openppwr_security_owner;


-- ---- set-based guards and promotion (the cost of a run is in the database: a trigger per row and a function per row in a policy were the bulk of it) -----------------
-- A policy that calls a function evaluates it once per statement when the call is wrapped in a sub-select; the policies of 113 are rewritten that way.
DO $wrap$
DECLARE
  v_policy record;
BEGIN
  FOR v_policy IN SELECT schemaname, tablename, policyname, cmd FROM pg_policies WHERE schemaname = 'public' AND policyname IN ('assessor_writes_need_job_insert', 'assessor_writes_need_job_update') LOOP
    IF v_policy.cmd = 'INSERT' THEN
      EXECUTE format('ALTER POLICY %I ON %I WITH CHECK ((SELECT openppwr_assessor_job_running()))', v_policy.policyname, v_policy.tablename);
    ELSE
      EXECUTE format('ALTER POLICY %I ON %I USING ((SELECT openppwr_assessor_job_running())) WITH CHECK ((SELECT openppwr_assessor_job_running()))', v_policy.policyname, v_policy.tablename);
    END IF;
  END LOOP;
END $wrap$;

-- The assessor changes and deletes no assessment: a row trigger that runs for the assessor only.
DROP TRIGGER assessments_assessor_guard ON assessments;
DROP TRIGGER assessment_results_assessor_guard ON assessment_results;
DROP FUNCTION openppwr_assessments_assessor_guard();
DROP FUNCTION openppwr_results_assessor_guard();

CREATE FUNCTION openppwr_assessments_assessor_refuse() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'the assessor writes proposals and changes none' USING ERRCODE = 'insufficient_privilege';
END $$;
REVOKE ALL ON FUNCTION openppwr_assessments_assessor_refuse() FROM PUBLIC;
CREATE TRIGGER assessments_assessor_refuse BEFORE UPDATE OR DELETE ON assessments
  FOR EACH ROW WHEN (session_user = 'openppwr_assessor') EXECUTE FUNCTION openppwr_assessments_assessor_refuse();

-- The proposals of one statement are checked together, against the run of the transaction.
CREATE FUNCTION openppwr_assessments_assessor_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid;
  v_basis timestamptz;
  v_requester uuid;
BEGIN
  IF session_user <> 'openppwr_assessor' THEN
    RETURN NULL;
  END IF;
  v_run := openppwr_assessor_bound_run();
  IF v_run IS NULL THEN
    RAISE EXCEPTION 'an assessment is proposed inside an assessment run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT basis_at, requested_by INTO v_basis, v_requester FROM assessment_runs WHERE id = v_run AND tenant_id = openppwr_current_tenant();
  IF v_basis IS NULL THEN
    RAISE EXCEPTION 'the run of this transaction is not a run of this tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM new_rows n WHERE n.run_id IS DISTINCT FROM v_run) THEN
    RAISE EXCEPTION 'an assessment carries the run it is written in' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM new_rows n WHERE n.status <> 'proposed' OR n.supersedes_id IS NOT NULL OR n.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the assessor proposes: status proposed, nothing superseded, nothing confirmed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM new_rows n WHERE n.recorded_at IS DISTINCT FROM now() OR date_trunc('milliseconds', n.evaluated_at) IS DISTINCT FROM date_trunc('milliseconds', v_basis)
                                           OR n.evaluated_by IS DISTINCT FROM v_requester) THEN
    RAISE EXCEPTION 'a proposal is recorded now, evaluated at the instant the run is based on, for the requester of the run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (
    SELECT 1 FROM new_rows n
     WHERE (CASE WHEN n.subject_kind IN ('packaging', 'packaging_market') THEN n.packaging_id ELSE n.subject_kind || chr(31) || openppwr_subject_key(n.subject_kind, n.subject) END)
           NOT IN (SELECT unnest(c.subject_keys) FROM assessment_run_chunks c WHERE c.run_id = v_run AND c.tenant_id = n.tenant_id)) THEN
    RAISE EXCEPTION 'the subject of an assessment is in a chunk of its run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (
    SELECT 1 FROM new_rows n
     WHERE NOT EXISTS (SELECT 1 FROM rule_versions r
                        WHERE r.tenant_id = n.tenant_id AND r.rule_id = n.rule_id AND r.version = n.rule_version AND r.lifecycle_status IN ('draft', 'approved')
                          AND r.effective_from <= (v_basis AT TIME ZONE 'UTC')::date AND (r.effective_to IS NULL OR r.effective_to >= (v_basis AT TIME ZONE 'UTC')::date))) THEN
    RAISE EXCEPTION 'the rule version of an assessment is in force at the instant the run is based on' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM new_rows n WHERE jsonb_typeof(n.evidence_snapshot) <> 'array') OR EXISTS (
    SELECT 1 FROM new_rows n CROSS JOIN LATERAL jsonb_array_elements(n.evidence_snapshot) AS s
     WHERE jsonb_typeof(n.evidence_snapshot) = 'array'
       AND NOT EXISTS (SELECT 1 FROM evidence_files f WHERE f.tenant_id = n.tenant_id AND f.id::text = s ->> 'id' AND f.version::text = s ->> 'version' AND f.sha256 = s ->> 'sha256')) THEN
    RAISE EXCEPTION 'every evidence reference of an assessment names an evidence file of the tenant with the same version and checksum' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION openppwr_assessments_assessor_insert_guard() FROM PUBLIC;
CREATE TRIGGER assessments_assessor_insert_guard AFTER INSERT ON assessments
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION openppwr_assessments_assessor_insert_guard();

CREATE FUNCTION openppwr_results_assessor_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_run uuid;
BEGIN
  IF session_user <> 'openppwr_assessor' THEN
    RETURN NULL;
  END IF;
  v_run := openppwr_assessor_bound_run();
  -- every result of the statement belongs to a proposal of this run: one anti-join for the statement
  IF v_run IS NULL OR EXISTS (
    SELECT 1 FROM new_rows n
     WHERE NOT EXISTS (SELECT 1 FROM assessments a WHERE a.tenant_id = n.tenant_id AND a.id = n.assessment_id AND a.run_id = v_run AND a.status = 'proposed')) THEN
    RAISE EXCEPTION 'a result belongs to a proposal of this run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- a result that names evidence names only the evidence of its assessment; most results name none and are not looked at again
  IF EXISTS (
    SELECT 1 FROM new_rows n
     WHERE jsonb_array_length(n.evidence_ids) > 0
       AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(n.evidence_ids) AS ref
                    WHERE ref NOT IN (SELECT s ->> 'id' FROM assessments a CROSS JOIN LATERAL jsonb_array_elements(a.evidence_snapshot) AS s
                                       WHERE a.tenant_id = n.tenant_id AND a.id = n.assessment_id))) THEN
    RAISE EXCEPTION 'a result names only the evidence of the assessment it belongs to' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION openppwr_results_assessor_insert_guard() FROM PUBLIC;
CREATE TRIGGER assessment_results_assessor_insert_guard AFTER INSERT ON assessment_results
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION openppwr_results_assessor_insert_guard();

-- The promotion in two statements for the whole list: the proposals named must all be proposals of this run, then one UPDATE promotes or rejects them all.
CREATE OR REPLACE FUNCTION promote_openppwr_assessment_proposals(p_run uuid, p_decisions jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := openppwr_current_tenant();
  v_count integer;
  v_named integer;
  v_ids uuid[];
BEGIN
  IF session_user <> 'openppwr_verifier' THEN
    RAISE EXCEPTION 'only the verifier promotes proposals' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_tenant IS NULL OR openppwr_verifier_bound_run() IS DISTINCT FROM p_run OR NOT openppwr_verifier_job_running() THEN
    RAISE EXCEPTION 'proposals are promoted inside the verification of their run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_decisions) <> 'array' THEN
    RAISE EXCEPTION 'decisions are an array' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_decisions) AS d(id uuid, decision text) WHERE d.id IS NULL OR d.decision IS NULL OR d.decision NOT IN ('completed', 'rejected')) THEN
    RAISE EXCEPTION 'a proposal is completed or rejected' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT array_agg(DISTINCT d.id), count(DISTINCT d.id) INTO v_ids, v_named FROM jsonb_to_recordset(p_decisions) AS d(id uuid, decision text);
  SELECT count(*) INTO v_count FROM assessments a WHERE a.tenant_id = v_tenant AND a.id = ANY (v_ids) AND a.run_id = p_run AND a.status = 'proposed';
  IF v_count <> v_named THEN
    RAISE EXCEPTION 'every proposal named is a proposal of the run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Every lookup goes through the primary key or the index of current assessments with an explicit list or probe, so the plan does not depend on the statistics of a table
  -- that was just filled (a plan that scans the tenant for each of the proposals is quadratic). The ordered LIMIT 1 is an aggregate on purpose: an ordered index
  -- scan over the tenant looks cheap to the planner while the table has no statistics and walks all of it when the pair has no current assessment.
  WITH named AS MATERIALIZED (SELECT DISTINCT d.id, d.decision FROM jsonb_to_recordset(p_decisions) AS d(id uuid, decision text)),
       sel AS MATERIALIZED (
         SELECT n.id, n.decision, pr.prior
           FROM named n
           CROSS JOIN LATERAL (SELECT p.subject_kind, p.subject_key, p.rule_id FROM assessments p WHERE p.tenant_id = v_tenant AND p.id = n.id) p
           CROSS JOIN LATERAL (
             SELECT CASE WHEN n.decision = 'completed' THEN (
               SELECT (array_agg(a.id ORDER BY a.evaluated_at DESC, a.id DESC))[1] FROM assessments a
                WHERE a.tenant_id = v_tenant AND a.subject_kind = p.subject_kind AND a.subject_key = p.subject_key AND a.rule_id = p.rule_id AND a.status = 'completed') END AS prior) pr),
       flipped AS (UPDATE assessments a SET status = 'superseded' WHERE a.tenant_id = v_tenant AND a.id = ANY (SELECT prior FROM sel WHERE prior IS NOT NULL) RETURNING a.id)
  UPDATE assessments a SET status = sel.decision, supersedes_id = sel.prior FROM sel WHERE a.tenant_id = v_tenant AND a.id = ANY (v_ids) AND a.id = sel.id;
  RETURN v_named;
END $$;
ALTER FUNCTION promote_openppwr_assessment_proposals(uuid, jsonb) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION promote_openppwr_assessment_proposals(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION promote_openppwr_assessment_proposals(uuid, jsonb) TO openppwr_verifier;

-- ---- the data changed while the run was computed: the chunk is computed again, a limited number of times -----------------------------------------------
-- The verifier computes its own input of every pair. The same input and another result is a falsification (the run fails). Another input means the data changed (or an assessor
-- that claims it did): nothing of the chunk is promoted, its proposals are rejected and the chunk goes back to the assessor, p_limit times; then the pairs stay as they were
-- (stale), the run succeeds with their number, and the next incremental run takes them. What the assessor says about the data never approves anything.
CREATE FUNCTION return_openppwr_chunk_for_recomputation(p_run uuid, p_seq integer, p_stale_pairs integer, p_limit integer DEFAULT 2)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := openppwr_current_tenant();
  v_chunk assessment_run_chunks%ROWTYPE;
  v_status text;
BEGIN
  IF session_user <> 'openppwr_verifier' THEN
    RAISE EXCEPTION 'only the verifier returns a chunk' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_tenant IS NULL OR openppwr_verifier_bound_run() IS DISTINCT FROM p_run OR NOT openppwr_verifier_job_running() THEN
    RAISE EXCEPTION 'a chunk is returned inside the verification of its run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_chunk FROM assessment_run_chunks WHERE tenant_id = v_tenant AND run_id = p_run AND seq = p_seq AND status = 'done' AND verification_status = 'pending' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'only a computed chunk that is not verified is returned' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE assessments a SET status = 'rejected'
   WHERE a.tenant_id = v_tenant AND a.run_id = p_run AND a.status = 'proposed'
     AND (CASE WHEN a.subject_kind IN ('packaging', 'packaging_market') THEN a.packaging_id ELSE a.subject_kind || chr(31) || openppwr_subject_key(a.subject_kind, a.subject) END) = ANY (v_chunk.subject_keys);
  SELECT status INTO v_status FROM assessment_runs WHERE tenant_id = v_tenant AND id = p_run FOR UPDATE;
  IF v_chunk.recomputes < least(greatest(p_limit, 0), 5) THEN
    UPDATE assessment_run_chunks SET status = 'pending', recomputes = recomputes + 1, finished_at = NULL WHERE tenant_id = v_tenant AND run_id = p_run AND seq = p_seq;
    IF v_status = 'verifying' THEN
      -- the assessor has handed the run on: it takes it back; neither side loses an attempt to this
      UPDATE assessment_runs SET status = 'queued', attempts = greatest(attempts - 1, 0), verifier_attempts = greatest(verifier_attempts - 1, 0), verifier_heartbeat_at = NULL
       WHERE tenant_id = v_tenant AND id = p_run;
    END IF;
    RETURN 'returned';
  END IF;
  UPDATE assessment_run_chunks SET verification_status = 'stale', verified_at = now() WHERE tenant_id = v_tenant AND run_id = p_run AND seq = p_seq;
  UPDATE assessment_runs SET verification_counts = verification_counts || jsonb_build_object('stalePairs', coalesce((verification_counts ->> 'stalePairs')::int, 0) + greatest(p_stale_pairs, 0))
   WHERE tenant_id = v_tenant AND id = p_run;
  RETURN 'stale';
END $$;
ALTER FUNCTION return_openppwr_chunk_for_recomputation(uuid, integer, integer, integer) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION return_openppwr_chunk_for_recomputation(uuid, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION return_openppwr_chunk_for_recomputation(uuid, integer, integer, integer) TO openppwr_verifier;
GRANT SELECT, UPDATE ON assessment_runs TO openppwr_security_owner;

-- ==== Review S20b: what a taken-over assessor or verifier could still do ================================================================
-- (a) The run's chunks are planned through one function, once; the assessor has no INSERT on `assessment_run_chunks`. The verifier computes the set of subjects of the run
--     itself and compares it with the chunks (a missing or an extra subject fails the run).
-- (b) The verifier ends a run with the numbers it computed itself: total, done and the counts of results. A run with pairs that were not brought up to date ends `incomplete`.
-- (c) `evidence_requirements`: the verifier may insert one and changes none; the assessor writes none.
-- (d) A freeze job is taken only through the claim function; a snapshot is written only into a freeze job that is running and bound.
-- (e) The conditions "I have a running job" compare the tenant of the ROW with the tenant of the job, so a statement that changes its tenant midway reads nothing of another one.
REVOKE INSERT ON assessment_run_chunks FROM openppwr_assessor;
GRANT INSERT ON assessment_run_chunks TO openppwr_security_owner;

CREATE FUNCTION plan_openppwr_run_chunks(p_run uuid, p_chunks jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := openppwr_current_tenant();
  v_n integer;
BEGIN
  IF session_user <> 'openppwr_assessor' OR openppwr_assessor_bound_run() IS DISTINCT FROM p_run THEN
    RAISE EXCEPTION 'chunks are planned by the assessor of the run it is bound to' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM assessment_runs r WHERE r.tenant_id = v_tenant AND r.id = p_run AND r.status = 'running' AND r.heartbeat_at > now() - interval '15 minutes') THEN
    RAISE EXCEPTION 'chunks are planned for a running run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM assessment_run_chunks c WHERE c.tenant_id = v_tenant AND c.run_id = p_run) THEN
    RAISE EXCEPTION 'the chunks of a run are planned once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_chunks) <> 'array' OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_chunks) c WHERE jsonb_typeof(c -> 'keys') <> 'array' OR jsonb_array_length(c -> 'keys') > 100) THEN
    RAISE EXCEPTION 'a chunk names at most 100 subjects' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO assessment_run_chunks (tenant_id, run_id, seq, subject_keys)
  SELECT v_tenant, p_run, t.seq, ARRAY(SELECT jsonb_array_elements_text(t.keys)) FROM jsonb_to_recordset(p_chunks) AS t(seq int, keys jsonb);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
ALTER FUNCTION plan_openppwr_run_chunks(uuid, jsonb) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION plan_openppwr_run_chunks(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plan_openppwr_run_chunks(uuid, jsonb) TO openppwr_assessor;
GRANT EXECUTE ON FUNCTION openppwr_assessor_bound_run() TO openppwr_security_owner;

-- (b) the numbers of a run are the verifier's
GRANT UPDATE (total_pairs, done_pairs, outcome_counts) ON assessment_runs TO openppwr_verifier;

-- (c) evidence requirements: a service may insert one (the requirement of a pair that has none yet) and may not change or delete any. The status of a requirement is changed by
-- people's actions in the application (a replaced supplier supersedes the file of the old one); a service that could set it back would make the file of a previous supplier count again.
REVOKE INSERT, UPDATE ON evidence_requirements FROM openppwr_assessor;
REVOKE UPDATE ON evidence_requirements FROM openppwr_verifier;
CREATE FUNCTION openppwr_evidence_requirements_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user NOT IN ('openppwr_assessor', 'openppwr_verifier') THEN RETURN COALESCE(NEW, OLD); END IF;
  RAISE EXCEPTION 'a requirement is not changed or deleted by a service' USING ERRCODE = 'insufficient_privilege';
END $$;
REVOKE ALL ON FUNCTION openppwr_evidence_requirements_guard() FROM PUBLIC;
CREATE TRIGGER evidence_requirements_service_guard BEFORE UPDATE OR DELETE ON evidence_requirements FOR EACH ROW EXECUTE FUNCTION openppwr_evidence_requirements_guard();

-- (d) freeze jobs
CREATE FUNCTION openppwr_verifier_bound_freeze() RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT substring(current_setting('openppwr.assessor_run', true) from '^freeze:([0-9a-f-]{36})$')::uuid
$$;
REVOKE ALL ON FUNCTION openppwr_verifier_bound_freeze() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_verifier_bound_freeze() TO openppwr_verifier, openppwr_security_owner;

CREATE FUNCTION review_freeze_runs_verifier_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user <> 'openppwr_verifier' OR current_user = 'openppwr_security_owner' THEN RETURN NEW; END IF;
  IF OLD.status <> 'running' THEN
    RAISE EXCEPTION 'a freeze job is taken through the claim function only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.id IS DISTINCT FROM openppwr_verifier_bound_freeze() OR NEW.attempts IS DISTINCT FROM OLD.attempts OR NEW.started_at IS DISTINCT FROM OLD.started_at THEN
    RAISE EXCEPTION 'a freeze job is changed inside its own binding, and its attempts are the claim''s' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION review_freeze_runs_verifier_guard() FROM PUBLIC;
CREATE TRIGGER review_freeze_runs_verifier_guard BEFORE UPDATE ON review_freeze_runs FOR EACH ROW EXECUTE FUNCTION review_freeze_runs_verifier_guard();

CREATE OR REPLACE FUNCTION openppwr_review_snapshots_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user = 'openppwr_verifier' THEN
    IF EXISTS (SELECT 1 FROM assessment_runs r WHERE r.tenant_id = NEW.tenant_id AND r.status IN ('queued', 'running', 'verifying')) THEN
      RAISE EXCEPTION 'a review is not frozen while results await verification or a run is under way' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM review_freeze_runs f WHERE f.id = openppwr_verifier_bound_freeze() AND f.tenant_id = NEW.tenant_id AND f.status = 'running' AND f.attempts > 0
                     AND f.heartbeat_at > now() - interval '15 minutes') THEN
      RAISE EXCEPTION 'a snapshot is written into a freeze job that is running and was taken by the claim' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- (e) the tenant of the row against the tenant of the job
CREATE FUNCTION openppwr_assessor_job_tenant() RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN b ~ '^assessment:[0-9a-f-]{36}$' THEN (SELECT r.tenant_id FROM assessment_runs r WHERE r.id = substring(b from '^assessment:([0-9a-f-]{36})$')::uuid AND r.status = 'running'
         AND r.tenant_id = openppwr_current_tenant() AND r.heartbeat_at > now() - interval '15 minutes')
    WHEN b ~ '^freeze:[0-9a-f-]{36}$' THEN (SELECT r.tenant_id FROM review_freeze_runs r WHERE r.id = substring(b from '^freeze:([0-9a-f-]{36})$')::uuid AND r.status = 'running'
         AND r.tenant_id = openppwr_current_tenant() AND r.heartbeat_at > now() - interval '15 minutes')
  END FROM (SELECT current_setting('openppwr.assessor_run', true) AS b) AS setting
$$;
REVOKE ALL ON FUNCTION openppwr_assessor_job_tenant() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_assessor_job_tenant() TO openppwr_assessor;
CREATE FUNCTION openppwr_verifier_job_tenant() RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN b ~ '^verification:[0-9a-f-]{36}$' THEN (SELECT r.tenant_id FROM assessment_runs r WHERE r.id = substring(b from '^verification:([0-9a-f-]{36})$')::uuid AND r.status IN ('running', 'verifying')
         AND r.tenant_id = openppwr_current_tenant() AND r.verifier_heartbeat_at > now() - interval '15 minutes')
    WHEN b ~ '^freeze:[0-9a-f-]{36}$' THEN (SELECT r.tenant_id FROM review_freeze_runs r WHERE r.id = substring(b from '^freeze:([0-9a-f-]{36})$')::uuid AND r.status = 'running'
         AND r.tenant_id = openppwr_current_tenant() AND r.heartbeat_at > now() - interval '15 minutes')
  END FROM (SELECT current_setting('openppwr.assessor_run', true) AS b) AS setting
$$;
REVOKE ALL ON FUNCTION openppwr_verifier_job_tenant() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_verifier_job_tenant() TO openppwr_verifier, openppwr_security_owner;

DO $tenant_policies$
DECLARE
  v_policy record;
  v_expr text;
BEGIN
  FOR v_policy IN
    SELECT p.tablename, p.policyname, p.cmd, p.roles::text AS roles_text
      FROM pg_policies p WHERE p.schemaname = 'public'
       AND p.policyname IN ('assessor_reads_need_job', 'assessor_writes_need_job_insert', 'assessor_writes_need_job_update', 'verifier_reads_need_job', 'verifier_writes_need_job_insert', 'verifier_writes_need_job_update')
  LOOP
    v_expr := CASE WHEN v_policy.policyname LIKE 'assessor%' THEN 'openppwr_assessor_job_tenant()' ELSE 'openppwr_verifier_job_tenant()' END;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = v_policy.tablename AND c.column_name = 'tenant_id') THEN CONTINUE; END IF;
    EXECUTE format('DROP POLICY %I ON %I', v_policy.policyname, v_policy.tablename);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR %s TO %s %s',
      v_policy.policyname, v_policy.tablename, v_policy.cmd, CASE WHEN v_policy.policyname LIKE 'assessor%' THEN 'openppwr_assessor' ELSE 'openppwr_verifier' END,
      CASE v_policy.cmd WHEN 'SELECT' THEN format('USING (tenant_id = (SELECT %s))', v_expr)
                        WHEN 'INSERT' THEN format('WITH CHECK (tenant_id = (SELECT %s))', v_expr)
                        ELSE format('USING (tenant_id = (SELECT %s)) WITH CHECK (tenant_id = (SELECT %s))', v_expr, v_expr) END);
  END LOOP;
END $tenant_policies$;

-- the chunks of an incomplete run are kept for the same time as those of any ended run
CREATE OR REPLACE FUNCTION purge_openppwr_assessment_run_chunks(p_days integer DEFAULT 30)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_deleted integer;
BEGIN
  IF session_user <> 'openppwr_assessor' THEN
    RAISE EXCEPTION 'only the assessor purges assessment run chunks' USING ERRCODE = 'insufficient_privilege';
  END IF;
  WITH gone AS (
    DELETE FROM assessment_run_chunks c USING assessment_runs r
     WHERE r.tenant_id = c.tenant_id AND r.id = c.run_id
       AND r.status IN ('succeeded', 'incomplete', 'failed', 'cancelled')
       AND r.finished_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 1))
     RETURNING 1)
  SELECT count(*)::integer INTO v_deleted FROM gone;
  RETURN v_deleted;
END $$;

COMMIT;
