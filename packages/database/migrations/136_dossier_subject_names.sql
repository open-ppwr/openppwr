-- SPDX-License-Identifier: Apache-2.0
-- 136 - A review whose results, gaps or stated infringements are about an operator carries the legal name of that operator.
--
-- The dossier draws its PDF from dossier.json alone and compares that file with the record of the freeze, so the names are part of both.
-- Such a review is frozen in dossier schema 2.3.0.

BEGIN;

ALTER TABLE review_snapshot_basis DROP CONSTRAINT review_snapshot_basis_kind_check;
ALTER TABLE review_snapshot_basis ADD CONSTRAINT review_snapshot_basis_kind_check
  CHECK (kind IN ('assessment', 'gap', 'organization', 'packaging', 'assessment_time', 'packaging_line', 'rule', 'rule_in_force', 'evidence', 'annex', 'recorded_infringement', 'register_record', 'subject_name'));

GRANT SELECT ON economic_operators TO openppwr_security_owner;

-- The operators the review names are read from the review; their names from the register of operators, never from the review.
CREATE FUNCTION review_snapshot_record_subject_names() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'subject_name', o.id::text, jsonb_build_object('id', o.id::text, 'name', o.legal_name)
    FROM economic_operators o
   WHERE o.tenant_id = NEW.tenant_id AND o.id::text IN (
     SELECT item -> 'subject' ->> 'operatorId'
       FROM jsonb_array_elements(coalesce(NEW.snapshot -> 'assessments', '[]'::jsonb) || coalesce(NEW.snapshot -> 'gaps', '[]'::jsonb)
                                 || coalesce(NEW.snapshot -> 'recordedInfringements', '[]'::jsonb)) AS item);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION review_snapshot_record_subject_names() FROM PUBLIC;
ALTER FUNCTION review_snapshot_record_subject_names() OWNER TO openppwr_security_owner;
CREATE TRIGGER review_snapshots_record_subject_names AFTER INSERT ON review_snapshots
  FOR EACH ROW EXECUTE FUNCTION review_snapshot_record_subject_names();

-- As in migration 135, with one change: a review with subject names is frozen in dossier schema 2.3.0.
CREATE OR REPLACE FUNCTION openppwr_review_snapshots_gate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_block text;
BEGIN
  IF session_user NOT IN ('openppwr_app', 'openppwr_verifier') THEN RETURN NEW; END IF;
  IF session_user = 'openppwr_verifier' THEN
    IF NEW.snapshot ->> 'schemaVersion' IS DISTINCT FROM (CASE WHEN NEW.snapshot ? 'subjectNames' THEN '2.3.0' WHEN NEW.snapshot ? 'operatorRecords' THEN '2.2.0' ELSE '2.0.0' END) OR NEW.snapshot ->> 'locale' IS DISTINCT FROM NEW.locale
       OR abs(extract(epoch FROM (now() - NEW.frozen_at))) > 3600 OR (NEW.snapshot ->> 'frozenAt')::timestamptz IS DISTINCT FROM NEW.frozen_at
       OR NEW.snapshot ->> 'generatedAt' IS DISTINCT FROM NEW.snapshot ->> 'frozenAt' THEN
      RAISE EXCEPTION 'a review of the freeze is in schema 2.0.0, 2.2.0 with operator records or 2.3.0 with subject names, in its language and of this instant' USING ERRCODE = 'insufficient_privilege';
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
