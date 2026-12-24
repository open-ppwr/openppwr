-- SPDX-License-Identifier: Apache-2.0
-- 099 — assessment runs in the background: the job tables, the assessor principal and the run marker on assessments
--
-- A run over a large catalogue no longer holds one request open. The API records a job (`assessment_runs`), the `assessor` service
-- claims it and works through it in chunks of at most 25 packagings, each chunk in its own short transaction
-- (`assessment_run_chunks`). A job interrupted at any point is resumed from the first chunk not yet done.
--
-- The principal `openppwr_assessor` (NOLOGIN here; `prepareRuntime` gives it a credential):
--   writes   assessments, assessment_results, gaps, evidence_requirements (what a run writes today as `openppwr_app`),
--            assessment_runs (state columns only), assessment_run_chunks, review_snapshots (the freeze of migration 100);
--   reads    every tenant table that feeds an assessment or a review, and `identities` without `token_hash`;
--   never    reads credentials (`identities.token_hash`, `auth_sessions`), the demonstration markers or the deployment record,
--            and cannot append an audit event outside the registry or without a running job (migration 100 adds the branch of
--            `append_openppwr_audit_event`; see the header of that file).
-- It claims work across tenants through one SECURITY DEFINER function and nothing else crosses a tenant boundary.
--
-- The demonstration reset is replaced once, in migration 100, which creates the last of the three tables.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openppwr_assessor') THEN
    CREATE ROLE openppwr_assessor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO openppwr_assessor;
GRANT EXECUTE ON FUNCTION openppwr_current_tenant() TO openppwr_assessor;

-- ---------------------------------------------------------------------------------------------------
-- 1. The job
CREATE TABLE assessment_runs (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('full', 'incremental', 'selection')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  -- {packagingIds: [...], ruleIds: [...]}; empty for full and incremental runs over everything.
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The instant every chunk of the run evaluates at: rules in force, expiry of files and operator links all read it.
  basis_at timestamptz NOT NULL DEFAULT now(),
  total_pairs integer,
  done_pairs integer NOT NULL DEFAULT 0 CHECK (done_pairs >= 0),
  outcome_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  heartbeat_at timestamptz,
  last_error_code text,
  correlation_id uuid,
  cancel_requested boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES identities (tenant_id, id),
  CHECK (jsonb_typeof(scope) = 'object' AND jsonb_typeof(outcome_counts) = 'object')
);
-- At most one job per tenant that is queued or running: a second request is answered 409, not queued behind the first.
CREATE UNIQUE INDEX assessment_runs_one_active_per_tenant ON assessment_runs (tenant_id) WHERE status IN ('queued', 'running');
CREATE INDEX assessment_runs_claim ON assessment_runs (requested_at) WHERE status IN ('queued', 'running');
CREATE INDEX assessment_runs_by_tenant ON assessment_runs (tenant_id, requested_at DESC);

CREATE TABLE assessment_run_chunks (
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq >= 0),
  subject_keys text[] NOT NULL CHECK (cardinality(subject_keys) BETWEEN 1 AND 25),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  finished_at timestamptz,
  PRIMARY KEY (tenant_id, run_id, seq),
  FOREIGN KEY (tenant_id, run_id) REFERENCES assessment_runs (tenant_id, id) ON DELETE CASCADE
);

-- Which job wrote an assessment. NULL for everything written by the synchronous route.
ALTER TABLE assessments ADD COLUMN run_id uuid;
ALTER TABLE assessments ADD CONSTRAINT assessments_run_fk FOREIGN KEY (tenant_id, run_id) REFERENCES assessment_runs (tenant_id, id);
-- A chunk repeated after a crash cannot write a pair twice.
CREATE UNIQUE INDEX assessments_one_per_run_pair ON assessments (tenant_id, run_id, packaging_id, rule_id, rule_version) WHERE run_id IS NOT NULL;
-- `assessments` had no index but its primary key, and two questions that every run and every reader asks of it are asked of the whole history: "is this
-- assessment the current one" (nothing supersedes it) and "what was the latest assessment of this pair". Measured on 35 packagings and 82 rules after six
-- runs, the first alone exceeded a 20 second statement limit; with 1000 packagings the history of one run is 82 000 rows.
CREATE INDEX assessments_supersedes ON assessments (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX assessments_pair_recorded ON assessments (tenant_id, packaging_id, rule_id, recorded_at DESC);

DO $rls$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['assessment_runs', 'assessment_run_chunks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
  END LOOP;
END $rls$;

-- The request role records and cancels jobs; the assessor drives them. The guard below is what keeps each to its own columns.
GRANT SELECT, INSERT ON assessment_runs TO openppwr_app;
GRANT UPDATE (status, finished_at, cancel_requested) ON assessment_runs TO openppwr_app;
GRANT SELECT ON assessment_run_chunks TO openppwr_app;

GRANT SELECT ON assessment_runs TO openppwr_assessor;
GRANT UPDATE (status, started_at, finished_at, total_pairs, done_pairs, outcome_counts, attempts, heartbeat_at, last_error_code, correlation_id)
  ON assessment_runs TO openppwr_assessor;
-- No DELETE: chunks of finished runs are removed only by `purge_openppwr_assessment_run_chunks` below.
GRANT SELECT, INSERT ON assessment_run_chunks TO openppwr_assessor;
GRANT UPDATE (status, attempts, finished_at) ON assessment_run_chunks TO openppwr_assessor;

CREATE FUNCTION assessment_runs_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_caller text := session_user;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only the demonstration reset (a function owned by the security owner) removes rows; nothing else does.
    IF current_user <> 'openppwr_security_owner' THEN
      RAISE EXCEPTION 'assessment runs are kept' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.started_at IS NOT NULL OR NEW.finished_at IS NOT NULL OR NEW.attempts <> 0
       OR NEW.done_pairs <> 0 OR NEW.cancel_requested THEN
      RAISE EXCEPTION 'an assessment run starts queued and untouched' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.id <> OLD.id OR NEW.kind <> OLD.kind OR NEW.requested_by <> OLD.requested_by
     OR NEW.requested_at <> OLD.requested_at OR NEW.scope <> OLD.scope OR NEW.basis_at <> OLD.basis_at THEN
    RAISE EXCEPTION 'the identity and scope of an assessment run do not change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('succeeded', 'failed', 'cancelled') THEN
    RAISE EXCEPTION 'a finished assessment run does not change' USING ERRCODE = 'check_violation';
  END IF;
  IF v_caller = 'openppwr_assessor' THEN
    IF NEW.cancel_requested <> OLD.cancel_requested THEN
      RAISE EXCEPTION 'the assessor does not request cancellation' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
         (OLD.status = 'queued' AND NEW.status = 'running')
      OR (OLD.status = 'running' AND NEW.status IN ('queued', 'succeeded', 'failed', 'cancelled'))
      OR (OLD.status = 'queued' AND NEW.status IN ('failed', 'cancelled'))) THEN
      RAISE EXCEPTION 'assessment run cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    -- The request role: ask for cancellation, or cancel a job nobody has claimed. Nothing else.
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
REVOKE ALL ON FUNCTION assessment_runs_guard() FROM PUBLIC;
CREATE TRIGGER assessment_runs_guard BEFORE INSERT OR UPDATE OR DELETE ON assessment_runs
  FOR EACH ROW EXECUTE FUNCTION assessment_runs_guard();

-- ---------------------------------------------------------------------------------------------------
-- 2. What the assessor writes: what a run writes today under the request role, and no more.
GRANT SELECT, INSERT, UPDATE ON assessments TO openppwr_assessor;
GRANT SELECT, INSERT ON assessment_results TO openppwr_assessor;
GRANT SELECT, INSERT, UPDATE ON gaps TO openppwr_assessor;
GRANT SELECT, INSERT, UPDATE ON evidence_requirements TO openppwr_assessor;
GRANT SELECT, INSERT ON review_snapshots TO openppwr_assessor;

-- What it reads: every tenant table and every `_current` view (they are security_invoker, so the rows are the ones the tables allow) except the ones that hold credentials or deployment facts and the records of imports (what a
-- person imported and why a file was refused is not an input of an assessment). A table added later is NOT
-- readable until a migration says so, which is the safe direction; the integration test lists what the assessor can read.
DO $grants$
DECLARE
  v_table text;
  v_denied text[] := ARRAY['identities', 'auth_sessions', 'demo_users', 'deployment_metadata',
                        'import_runs', 'import_row_results', 'bulk_import_runs', 'master_data_import_runs'];
BEGIN
  FOR v_table IN
    SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v') AND NOT (c.relname = ANY (v_denied))
       AND c.relname NOT LIKE 'survey\_%' AND c.relname NOT LIKE 'staff\_%' AND c.relname <> 'rate_limit_buckets'
     ORDER BY c.relname
  LOOP
    EXECUTE format('GRANT SELECT ON %I TO openppwr_assessor', v_table);
  END LOOP;
END $grants$;

-- The one dictionary without a tenant_id that an assessment reads (migration 096): the same for every tenant, no tenant data in it.
GRANT SELECT ON commission_act_references TO openppwr_assessor;
GRANT SELECT (tenant_id, id, display_name, role, supplier_id, active, created_at, token_expires_at) ON identities TO openppwr_assessor;
GRANT SELECT ON tenants TO openppwr_assessor;

-- ---------------------------------------------------------------------------------------------------
-- 3. Claiming work: the one function that crosses tenants.
--
-- Returns the oldest queued job (or a running one whose heartbeat is older than `p_stale_seconds`), marks it running and
-- counts the attempt. A job that has used its fifth attempt is failed with a code instead of being claimed again.
CREATE FUNCTION claim_openppwr_assessment_run(p_stale_seconds integer DEFAULT 300)
RETURNS TABLE (tenant_id uuid, run_id uuid, requested_by uuid, kind text, attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_run assessment_runs%ROWTYPE;
BEGIN
  IF session_user <> 'openppwr_assessor' THEN
    RAISE EXCEPTION 'only the assessor claims assessment runs' USING ERRCODE = 'insufficient_privilege';
  END IF;
  LOOP
    SELECT r.* INTO v_run FROM assessment_runs r
     WHERE r.status = 'queued'
        OR (r.status = 'running' AND r.heartbeat_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 300), 30)))
     ORDER BY r.requested_at, r.id
     FOR UPDATE SKIP LOCKED LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    IF v_run.attempts >= 5 THEN
      UPDATE assessment_runs SET status = 'failed', finished_at = now(), last_error_code = coalesce(v_run.last_error_code, 'RUN_ATTEMPTS_EXHAUSTED')
       WHERE assessment_runs.tenant_id = v_run.tenant_id AND assessment_runs.id = v_run.id;
      CONTINUE;
    END IF;
    UPDATE assessment_runs SET status = 'running', attempts = v_run.attempts + 1, started_at = coalesce(v_run.started_at, now()),
           heartbeat_at = now(), correlation_id = gen_random_uuid()
     WHERE assessment_runs.tenant_id = v_run.tenant_id AND assessment_runs.id = v_run.id;
    RETURN QUERY SELECT v_run.tenant_id, v_run.id, v_run.requested_by, v_run.kind, v_run.attempts + 1;
    RETURN;
  END LOOP;
END $$;
ALTER FUNCTION claim_openppwr_assessment_run(integer) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION claim_openppwr_assessment_run(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_openppwr_assessment_run(integer) TO openppwr_assessor;
GRANT SELECT, UPDATE ON assessment_runs TO openppwr_security_owner;

-- Retention: the chunks of a finished run are working data, kept 30 days for diagnosis and then removed; the run row stays.
-- A function, because the sweep crosses tenants and the assessor has no right to delete chunks under row level security.
CREATE FUNCTION purge_openppwr_assessment_run_chunks(p_days integer DEFAULT 30)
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
       AND r.status IN ('succeeded', 'failed', 'cancelled')
       AND r.finished_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 1))
     RETURNING 1)
  SELECT count(*)::integer INTO v_deleted FROM gone;
  RETURN v_deleted;
END $$;
ALTER FUNCTION purge_openppwr_assessment_run_chunks(integer) OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION purge_openppwr_assessment_run_chunks(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_openppwr_assessment_run_chunks(integer) TO openppwr_assessor;
GRANT SELECT, DELETE ON assessment_run_chunks TO openppwr_security_owner;

-- The guard checks `session_user`, so the claim (executed under the owner but called by the assessor) passes as the assessor.

-- ---------------------------------------------------------------------------------------------------
-- 4. Audit actions. `assessment.completed` already belongs to the request role; the assessor gets its own entry.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('assessment_run.requested', 'openppwr_app'),
  ('assessment_run.cancelled', 'openppwr_app'),
  ('assessment_run.completed', 'openppwr_assessor'),
  ('assessment_run.failed', 'openppwr_assessor'),
  ('assessment_run.cancelled', 'openppwr_assessor'),
  ('assessment.completed', 'openppwr_assessor')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------
-- 5. Assertions, written as the attacker's questions.
DO $assert$
DECLARE
  v_problem text;
BEGIN
  IF has_column_privilege('openppwr_assessor', 'identities', 'token_hash', 'SELECT') THEN
    v_problem := 'the assessor can read credential verifiers';
  ELSIF has_table_privilege('openppwr_assessor', 'auth_sessions', 'SELECT') THEN
    v_problem := 'the assessor can read sessions';
  ELSIF has_table_privilege('openppwr_assessor', 'audit_events', 'INSERT') THEN
    v_problem := 'the assessor can write audit events directly';
  ELSIF has_table_privilege('openppwr_assessor', 'rule_versions', 'INSERT') OR has_table_privilege('openppwr_assessor', 'packaging', 'UPDATE') THEN
    v_problem := 'the assessor can change rules or packaging';
  ELSIF has_function_privilege('openppwr_app', 'claim_openppwr_assessment_run(integer)', 'EXECUTE') THEN
    v_problem := 'the request role can claim runs';
  ELSIF has_table_privilege('openppwr_app', 'assessment_run_chunks', 'INSERT') THEN
    v_problem := 'the request role can write chunks';
  ELSIF has_column_privilege('openppwr_app', 'assessment_runs', 'done_pairs', 'UPDATE') THEN
    v_problem := 'the request role can move the progress of a run';
  ELSIF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'assessment_runs'::regclass)
     OR NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'assessment_run_chunks'::regclass) THEN
    v_problem := 'row level security is not forced on the run tables';
  END IF;
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'migration 099: %', v_problem; END IF;
END $assert$;

COMMIT;
