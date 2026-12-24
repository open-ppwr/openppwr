-- SPDX-License-Identifier: Apache-2.0
-- 111 — a queued review freeze can be cancelled
--
-- A freeze is executed by the assessor in ONE transaction, so a running freeze cannot be interrupted half way: it ends by itself in a
-- snapshot, a refusal or a failure. What a person can still do is withdraw a request that no one has started. This migration adds the
-- status `cancelled` (a final one, reached only from `queued`) and lets the request-serving role make exactly that step: it may update
-- `status` and `finished_at` of a queued job and nothing else, and the guard below refuses every other change made by that role.
--
-- The assessor claims `queued` jobs under a row lock (`claim_openppwr_review_freeze_run`), so a cancellation and a claim of the same job
-- are serialised: one of them finds the job in the state the other left. A cancelled job leaves the "one active job per tenant" index,
-- so the tenant can ask again at once. The guard is the one of migration 100 with `cancelled` added to the final states and the rule for
-- the request-serving role.

BEGIN;

ALTER TABLE review_freeze_runs DROP CONSTRAINT IF EXISTS review_freeze_runs_status_check;
ALTER TABLE review_freeze_runs ADD CONSTRAINT review_freeze_runs_status_check
  CHECK (status IN ('queued', 'running', 'succeeded', 'refused', 'failed', 'cancelled'));

GRANT UPDATE (status, finished_at) ON review_freeze_runs TO openppwr_app;

CREATE OR REPLACE FUNCTION review_freeze_runs_guard() RETURNS trigger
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
  IF OLD.status IN ('succeeded', 'refused', 'failed', 'cancelled') THEN
    RAISE EXCEPTION 'a finished review freeze run does not change' USING ERRCODE = 'check_violation';
  END IF;
  -- The request-serving role withdraws a queued job and does nothing else to it.
  IF current_user = 'openppwr_app' AND NOT (
       OLD.status = 'queued' AND NEW.status = 'cancelled' AND NEW.finished_at IS NOT NULL
       AND NEW.started_at IS NOT DISTINCT FROM OLD.started_at AND NEW.snapshot_id IS NOT DISTINCT FROM OLD.snapshot_id
       AND NEW.refusal_code IS NOT DISTINCT FROM OLD.refusal_code AND NEW.attempts = OLD.attempts) THEN
    RAISE EXCEPTION 'the request-serving role can only cancel a queued review freeze run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'queued' AND NEW.status IN ('running', 'failed', 'cancelled'))
    OR (OLD.status = 'running' AND NEW.status IN ('queued', 'succeeded', 'refused', 'failed'))) THEN
    RAISE EXCEPTION 'review freeze run cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION review_freeze_runs_guard() FROM PUBLIC;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES ('review_freeze_run.cancelled', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_problem text;
BEGIN
  IF NOT has_column_privilege('openppwr_app', 'review_freeze_runs', 'status', 'UPDATE') THEN
    v_problem := 'the request role cannot cancel a freeze run';
  ELSIF has_column_privilege('openppwr_app', 'review_freeze_runs', 'snapshot_id', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'review_freeze_runs', 'refusal_code', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'review_freeze_runs', 'attempts', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'review_freeze_runs', 'request', 'UPDATE') THEN
    v_problem := 'the request role can change more than the status of a freeze run';
  ELSIF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'review_freeze_runs'::regclass) THEN
    v_problem := 'row level security is not forced on review_freeze_runs';
  ELSIF NOT EXISTS (SELECT 1 FROM audit_action_registry WHERE action_pattern = 'review_freeze_run.cancelled' AND allowed_principal = 'openppwr_app') THEN
    v_problem := 'the cancellation is not registered for the audit chain';
  END IF;
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'migration 111: %', v_problem; END IF;
END $assert$;

COMMIT;
