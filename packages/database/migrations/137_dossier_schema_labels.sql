-- SPDX-License-Identifier: Apache-2.0
-- 137 - A review is frozen in dossier schema 2.4.0, whose PDF words the kinds of subjects, the outcomes and the states of gaps.
--
-- As in migration 136, with one change: one version for every new review. Reviews that exist keep theirs.

BEGIN;

CREATE OR REPLACE FUNCTION openppwr_review_snapshots_gate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_block text;
BEGIN
  IF session_user NOT IN ('openppwr_app', 'openppwr_verifier') THEN RETURN NEW; END IF;
  IF session_user = 'openppwr_verifier' THEN
    IF NEW.snapshot ->> 'schemaVersion' IS DISTINCT FROM '2.4.0' OR NEW.snapshot ->> 'locale' IS DISTINCT FROM NEW.locale
       OR abs(extract(epoch FROM (now() - NEW.frozen_at))) > 3600 OR (NEW.snapshot ->> 'frozenAt')::timestamptz IS DISTINCT FROM NEW.frozen_at
       OR NEW.snapshot ->> 'generatedAt' IS DISTINCT FROM NEW.snapshot ->> 'frozenAt' THEN
      RAISE EXCEPTION 'a review of the freeze is in schema 2.4.0, in its language and of this instant' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.frozen_by IS DISTINCT FROM (SELECT f.requested_by FROM review_freeze_runs f WHERE f.tenant_id = NEW.tenant_id
         AND f.id::text = substring(current_setting('openppwr.assessor_run', true) from '^freeze:(.*)$')) THEN
      RAISE EXCEPTION 'a review is frozen for the person who asked for it' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.snapshot -> 'auditVerification' ->> 'head' IS DISTINCT FROM openppwr_audit_chain_head(NEW.tenant_id) OR NEW.snapshot -> 'auditVerification' -> 'valid' IS DISTINCT FROM 'true'::jsonb
       OR (NEW.snapshot -> 'auditVerification' ->> 'count')::bigint IS DISTINCT FROM (SELECT count(*) FROM audit_events e WHERE e.tenant_id = NEW.tenant_id) THEN
      RAISE EXCEPTION 'a review states the audit chain it was frozen at: its head and length' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  SELECT b.kind || ' ' || coalesce(b.packaging_id, b.subject_key, '') || ' ' || b.rule_id INTO v_block FROM openppwr_review_blockers(NEW.tenant_id, now()) b LIMIT 1;
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION 'a review is not frozen while something blocks it: %', v_block USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
