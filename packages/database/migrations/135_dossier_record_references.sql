-- SPDX-License-Identifier: Apache-2.0
-- 135 - A register record that points at an operator, a supplier, a packaging or a component carries the name it had when the review was frozen.
--
-- The dossier draws its PDF from dossier.json alone and compares that file with the record of the freeze, so the names have to be part of
-- the item both are made from. `record` is unchanged. A withheld field is never resolved. The function keeps its signature and its grants.

BEGIN;

GRANT SELECT ON economic_operators, suppliers, packaging, components TO openppwr_security_owner;

CREATE OR REPLACE FUNCTION openppwr_register_items(p_tenant uuid, p_locale text) RETURNS TABLE (register text, id uuid, item jsonb)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT v.register, v.id, jsonb_build_object(
      'register', v.register,
      'title', CASE p_locale WHEN 'pl' THEN r.title_pl WHEN 'de' THEN r.title_de ELSE r.title_en END,
      'record', (SELECT jsonb_object_agg(openppwr_camel_case(f.key), f.value) FROM jsonb_each(v.facts) f
                  WHERE f.key NOT IN ('tenant_id', 'seq', 'created_at') AND NOT f.key = ANY (r.withheld))
                || jsonb_build_object('recordedAt', to_char(v.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
    || CASE WHEN cardinality(r.withheld) = 0 THEN '{}'::jsonb ELSE jsonb_build_object('withheldFields',
         (SELECT coalesce(jsonb_agg(openppwr_camel_case(w) ORDER BY w COLLATE "C"), '[]'::jsonb) FROM unnest(r.withheld) w WHERE v.facts ->> w IS NOT NULL)) END
    || coalesce((SELECT jsonb_build_object('references', jsonb_object_agg(n.value, n.name))
         FROM (SELECT f.value, CASE
                   WHEN f.key LIKE '%operator\_id' THEN (SELECT o.legal_name FROM economic_operators o WHERE o.tenant_id = p_tenant AND o.id::text = f.value)
                   WHEN f.key = 'supplier_id' THEN (SELECT s.name FROM suppliers s WHERE s.tenant_id = p_tenant AND s.id::text = f.value)
                   WHEN f.key = 'packaging_id' THEN (SELECT p.name FROM packaging p WHERE p.tenant_id = p_tenant AND p.id::text = f.value)
                   WHEN f.key = 'component_id' THEN (SELECT c.name FROM components c WHERE c.tenant_id = p_tenant AND c.id::text = f.value)
                 END AS name
                 FROM jsonb_each_text(v.facts) f WHERE f.value IS NOT NULL AND NOT f.key = ANY (r.withheld)) n
        WHERE n.name IS NOT NULL HAVING count(*) > 0), '{}'::jsonb)
    FROM openppwr_dossier_register_rows v
    JOIN openppwr_dossier_registers r ON r.register = v.register
   WHERE v.tenant_id = p_tenant
$$;

-- As in migration 133, with one change: a review with operator records is now frozen in dossier schema 2.2.0.
CREATE OR REPLACE FUNCTION openppwr_review_snapshots_gate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_block text;
BEGIN
  IF session_user NOT IN ('openppwr_app', 'openppwr_verifier') THEN RETURN NEW; END IF;
  IF session_user = 'openppwr_verifier' THEN
    IF NEW.snapshot ->> 'schemaVersion' IS DISTINCT FROM (CASE WHEN NEW.snapshot ? 'operatorRecords' THEN '2.2.0' ELSE '2.0.0' END) OR NEW.snapshot ->> 'locale' IS DISTINCT FROM NEW.locale
       OR abs(extract(epoch FROM (now() - NEW.frozen_at))) > 3600 OR (NEW.snapshot ->> 'frozenAt')::timestamptz IS DISTINCT FROM NEW.frozen_at
       OR NEW.snapshot ->> 'generatedAt' IS DISTINCT FROM NEW.snapshot ->> 'frozenAt' THEN
      RAISE EXCEPTION 'a review of the freeze is in schema 2.0.0, or 2.2.0 with operator records, in its language and of this instant' USING ERRCODE = 'insufficient_privilege';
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
