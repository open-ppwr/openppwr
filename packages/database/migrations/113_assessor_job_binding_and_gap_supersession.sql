-- SPDX-License-Identifier: Apache-2.0
-- 113: what the background assessor may write is bound to a running job of its tenant; a gap can be superseded; a supplier account names a supplier.
--
-- 1. The assessor holds INSERT and UPDATE on the tables it writes (migration 099) and sets the tenant of its transaction itself. Its audit events are bound to
--    the running job it names (migration 100); its data was not. From now on a row of `assessments`, `assessment_results`, `gaps`, `evidence_requirements` or
--    `review_snapshots` is written by the assessor only while the transaction names a job (`openppwr.assessor_run`) that is running, has a heartbeat younger than
--    15 minutes and belongs to the tenant of the transaction: the same test the audit function applies. The policies are RESTRICTIVE, so they narrow the tenant
--    policy that is there and cannot widen it, and they name the assessor only; no other role is touched.
--    Residual risk, stated: a compromised assessor can still write anything to a tenant WHILE a job of that tenant runs, because the binding names the job and
--    not the packagings of the chunk. It can no longer write to a tenant without a running job, nor with a job that is finished, stale or another tenant's.
-- 2. A gap has a fifth way of ending besides `closed`: `superseded`, for a gap about a subject that the rule in force no longer judges (the assessor sets it at the
--    end of a full run, with the reason in the history of the gap and one audit event; see `assessor.mjs`). The audit action is registered for the assessor.
-- 3. An account of the role `supplier_user` names a supplier. Rows that exist and do not are left as they are (NOT VALID): the check applies to every row written
--    from now on, and a database that has such a row can say so and fix it, then validate.

BEGIN;

-- 1 ---------------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION openppwr_assessor_job_running() RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN b ~ '^assessment:[0-9a-f-]{36}$' THEN EXISTS (
      SELECT 1 FROM assessment_runs r WHERE r.id = substring(b from '^assessment:([0-9a-f-]{36})$')::uuid AND r.status = 'running'
         AND r.tenant_id = openppwr_current_tenant() AND r.heartbeat_at > now() - interval '15 minutes')
    WHEN b ~ '^freeze:[0-9a-f-]{36}$' THEN EXISTS (
      SELECT 1 FROM review_freeze_runs r WHERE r.id = substring(b from '^freeze:([0-9a-f-]{36})$')::uuid AND r.status = 'running'
         AND r.tenant_id = openppwr_current_tenant() AND r.heartbeat_at > now() - interval '15 minutes')
    ELSE false
  END FROM (SELECT current_setting('openppwr.assessor_run', true) AS b) AS setting
$$;
REVOKE ALL ON FUNCTION openppwr_assessor_job_running() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_assessor_job_running() TO openppwr_assessor;

DO $bind$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['assessments', 'assessment_results', 'gaps', 'evidence_requirements', 'review_snapshots'] LOOP
    EXECUTE format('CREATE POLICY assessor_writes_need_job_insert ON %I AS RESTRICTIVE FOR INSERT TO openppwr_assessor WITH CHECK (openppwr_assessor_job_running())', v_table);
    IF v_table IN ('assessments', 'gaps', 'evidence_requirements') THEN
      EXECUTE format('CREATE POLICY assessor_writes_need_job_update ON %I AS RESTRICTIVE FOR UPDATE TO openppwr_assessor USING (openppwr_assessor_job_running()) WITH CHECK (openppwr_assessor_job_running())', v_table);
    END IF;
  END LOOP;
END $bind$;

-- 2 ---------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE gaps DROP CONSTRAINT gaps_status_check;
ALTER TABLE gaps ADD CONSTRAINT gaps_status_check CHECK (status IN ('open', 'assigned', 'remediated', 'closed', 'reopened', 'superseded'));
INSERT INTO audit_action_registry (action_pattern, allowed_principal) VALUES ('gap.superseded_by_subject', 'openppwr_assessor') ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- 3 ---------------------------------------------------------------------------------------------------------------------------------
ALTER TABLE identities ADD CONSTRAINT identities_supplier_user_names_supplier CHECK (role <> 'supplier_user' OR supplier_id IS NOT NULL) NOT VALID;

COMMIT;
