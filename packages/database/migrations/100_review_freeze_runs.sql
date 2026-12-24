-- SPDX-License-Identifier: Apache-2.0
-- 100 — the review freeze as a background job, the assessor's audit attribution and the demonstration reset
--
-- `review_freeze_runs`: a freeze requested through the API is recorded, then executed by the assessor in ONE transaction, so the
-- snapshot is atomic (a freeze is either complete or absent). At most one freeze per tenant is queued or running, and the freeze
-- is refused (status `refused`, with a code and details) while an assessment run of the tenant is queued or running, or when the
-- data changed after the assessments (the readiness check of the synchronous freeze, unchanged).
--
-- Where the actor of an assessor event comes from. `append_openppwr_audit_event` derives the actor only from a presented credential
-- (identity token or session). The assessor has none and a verifier stored in a job row would break the rule that possession is the
-- proof, so the function gains one branch: for the session user `openppwr_assessor` the actor is the `requested_by` of the job named by
-- the transaction setting `openppwr.assessor_run`, accepted only while that job is `running`, has a heartbeat younger than 15 minutes
-- and belongs to the tenant of the transaction. The body is the one of migration 037 with that branch added; nothing else changes.
-- Residual risk: a compromised assessor can attribute registered actions to the requester of any running job of the tenant it works for.
--
-- The demonstration reset (last replaced in 092) also deletes the new tables: run tables after assessments, freeze runs before
-- the snapshots they point at. Streams that replace the function later must start from this version.

BEGIN;

CREATE TABLE review_freeze_runs (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'refused', 'failed')),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  request jsonb NOT NULL DEFAULT '{}'::jsonb,
  snapshot_id uuid,
  refusal_code text,
  refusal_details jsonb,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  heartbeat_at timestamptz,
  last_error_code text,
  correlation_id uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES identities (tenant_id, id),
  FOREIGN KEY (tenant_id, snapshot_id) REFERENCES review_snapshots (tenant_id, id),
  CHECK (jsonb_typeof(request) = 'object'),
  CHECK ((status = 'succeeded') = (snapshot_id IS NOT NULL)),
  CHECK ((status = 'refused') = (refusal_code IS NOT NULL))
);
CREATE UNIQUE INDEX review_freeze_runs_one_active_per_tenant ON review_freeze_runs (tenant_id) WHERE status IN ('queued', 'running');
CREATE INDEX review_freeze_runs_claim ON review_freeze_runs (requested_at) WHERE status IN ('queued', 'running');

ALTER TABLE review_freeze_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_freeze_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON review_freeze_runs USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON review_freeze_runs FROM PUBLIC;
GRANT SELECT, INSERT ON review_freeze_runs TO openppwr_app;
GRANT SELECT ON review_freeze_runs TO openppwr_assessor;
GRANT UPDATE (status, started_at, finished_at, snapshot_id, refusal_code, refusal_details, attempts, heartbeat_at, last_error_code, correlation_id)
  ON review_freeze_runs TO openppwr_assessor;
GRANT SELECT, UPDATE ON review_freeze_runs TO openppwr_security_owner;
GRANT SELECT, DELETE ON review_freeze_runs, assessment_runs, assessment_run_chunks TO openppwr_security_owner;

CREATE FUNCTION review_freeze_runs_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only the demonstration reset (a function owned by the security owner) removes rows; nothing else does.
    IF current_user <> 'openppwr_security_owner' THEN
      RAISE EXCEPTION 'review freeze runs are kept' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.snapshot_id IS NOT NULL OR NEW.attempts <> 0 OR NEW.refusal_code IS NOT NULL THEN
      RAISE EXCEPTION 'a review freeze run starts queued and untouched' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.id <> OLD.id OR NEW.requested_by <> OLD.requested_by
     OR NEW.requested_at <> OLD.requested_at OR NEW.request <> OLD.request THEN
    RAISE EXCEPTION 'the identity and request of a review freeze run do not change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('succeeded', 'refused', 'failed') THEN
    RAISE EXCEPTION 'a finished review freeze run does not change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'queued' AND NEW.status IN ('running', 'failed'))
    OR (OLD.status = 'running' AND NEW.status IN ('queued', 'succeeded', 'refused', 'failed'))) THEN
    RAISE EXCEPTION 'review freeze run cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION review_freeze_runs_guard() FROM PUBLIC;
CREATE TRIGGER review_freeze_runs_guard BEFORE INSERT OR UPDATE OR DELETE ON review_freeze_runs
  FOR EACH ROW EXECUTE FUNCTION review_freeze_runs_guard();

CREATE FUNCTION claim_openppwr_review_freeze_run(p_stale_seconds integer DEFAULT 300)
RETURNS TABLE (tenant_id uuid, run_id uuid, requested_by uuid, request jsonb, attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_run review_freeze_runs%ROWTYPE;
BEGIN
  IF session_user <> 'openppwr_assessor' THEN
    RAISE EXCEPTION 'only the assessor claims freeze runs' USING ERRCODE = 'insufficient_privilege';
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
ALTER FUNCTION claim_openppwr_review_freeze_run(integer) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION claim_openppwr_review_freeze_run(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_openppwr_review_freeze_run(integer) TO openppwr_assessor;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('review_freeze_run.requested', 'openppwr_app'),
  ('review_freeze_run.completed', 'openppwr_assessor'),
  ('review_freeze_run.refused', 'openppwr_assessor'),
  ('review_freeze_run.failed', 'openppwr_assessor'),
  ('review_snapshot.frozen', 'openppwr_assessor')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- The assessor's branch of the canonical append (body of migration 037 plus one branch).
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
GRANT EXECUTE ON FUNCTION append_openppwr_audit_event(text, text, text, text, jsonb) TO openppwr_app, openppwr_maintenance, openppwr_worker, openppwr_assessor;
GRANT SELECT ON assessment_runs, review_freeze_runs TO openppwr_security_owner;

-- The demonstration reset: the function of 092 with the run tables added.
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

  DELETE FROM review_freeze_runs WHERE tenant_id = v_tenant;
  DELETE FROM review_snapshots  WHERE tenant_id = v_tenant;
  DELETE FROM assessment_results WHERE tenant_id = v_tenant;
  DELETE FROM gaps              WHERE tenant_id = v_tenant;
  DELETE FROM assessments       WHERE tenant_id = v_tenant;
  DELETE FROM assessment_run_chunks WHERE tenant_id = v_tenant;
  DELETE FROM assessment_runs   WHERE tenant_id = v_tenant;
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
  v_problem text;
BEGIN
  IF has_function_privilege('openppwr_app', 'claim_openppwr_review_freeze_run(integer)', 'EXECUTE') THEN
    v_problem := 'the request role can claim freeze runs';
  ELSIF has_function_privilege('openppwr_auth', 'append_openppwr_audit_event(text,text,text,text,jsonb)', 'EXECUTE') THEN
    v_problem := 'the authentication role can append audit events';
  ELSIF NOT has_function_privilege('openppwr_assessor', 'append_openppwr_audit_event(text,text,text,text,jsonb)', 'EXECUTE') THEN
    v_problem := 'the assessor cannot append audit events';
  ELSIF has_table_privilege('openppwr_assessor', 'review_freeze_runs', 'INSERT') THEN
    v_problem := 'the assessor can create freeze runs';
  ELSIF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'review_freeze_runs'::regclass) THEN
    v_problem := 'row level security is not forced on review_freeze_runs';
  ELSIF pg_get_functiondef('reset_openppwr_demo_tenant()'::regprocedure) NOT LIKE '%assessment_runs%'
     OR pg_get_functiondef('reset_openppwr_demo_tenant()'::regprocedure) NOT LIKE '%review_freeze_runs%' THEN
    v_problem := 'the demonstration reset does not delete the run tables';
  ELSIF pg_get_functiondef('append_openppwr_audit_event(text,text,text,text,jsonb)'::regprocedure) NOT LIKE '%openppwr.assessor_run%' THEN
    v_problem := 'the audit function lost the assessor branch';
  END IF;
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'migration 100: %', v_problem; END IF;
END $assert$;

COMMIT;
