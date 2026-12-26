-- SPDX-License-Identifier: Apache-2.0
-- 133 - The registers of migrations 120 to 129 enter a frozen review, its dossier and the working report, as records of the operator.
--
-- Nothing here assesses anything. A register is attached by its description (`openppwr_attach_dossier_register`): its table, its titles and the
-- columns that hold personal data. The rows in force (nothing replaces them) are read by one function for both callers (the freeze and the record
-- of the freeze), so what a review says and what the database recorded have one shape, and the dossier compares them as it compares every section.
--
-- Personal data: a column listed as withheld never leaves the register this way. The record carries only the names of the withheld fields that are filled.
--
-- No function with owner rights builds SQL at run time: the view over the attached registers is rebuilt by the attaching function, which only a migration calls.

BEGIN;

CREATE TABLE openppwr_dossier_registers (
  register text PRIMARY KEY CHECK (register ~ '^[a-z][a-z0-9_]{0,62}$'),
  table_name text NOT NULL UNIQUE,
  title_en text NOT NULL,
  title_pl text NOT NULL,
  title_de text NOT NULL,
  withheld text[] NOT NULL DEFAULT '{}'
);
COMMENT ON TABLE openppwr_dossier_registers IS 'Not an Article item. The registers whose records in force enter a frozen review and the working report; written by migrations only.';
REVOKE ALL ON openppwr_dossier_registers FROM PUBLIC;
GRANT SELECT ON openppwr_dossier_registers TO openppwr_security_owner;

-- Attach an append-only register: a table with tenant_id, id, supersedes_id and created_at. Call it from a migration and nowhere else.
CREATE FUNCTION openppwr_attach_dossier_register(p_register text, p_table regclass, p_title_en text, p_title_pl text, p_title_de text, p_withheld text[] DEFAULT '{}')
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_table text := (SELECT c.relname FROM pg_class c WHERE c.oid = p_table);
  v_column text;
  v_view text;
BEGIN
  FOREACH v_column IN ARRAY ARRAY['tenant_id', 'id', 'supersedes_id', 'created_at'] || p_withheld LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = p_table AND a.attname = v_column AND NOT a.attisdropped) THEN
      RAISE EXCEPTION 'register % has no column %', v_table, v_column;
    END IF;
  END LOOP;
  INSERT INTO openppwr_dossier_registers (register, table_name, title_en, title_pl, title_de, withheld)
    VALUES (p_register, v_table, p_title_en, p_title_pl, p_title_de, p_withheld);
  EXECUTE format('GRANT SELECT ON %I TO openppwr_security_owner', v_table);
  SELECT string_agg(format(
      'SELECT t.tenant_id, %L::text AS register, t.id, t.created_at, to_jsonb(t) AS facts FROM %I t '
      'WHERE NOT EXISTS (SELECT 1 FROM %I s WHERE s.tenant_id = t.tenant_id AND s.supersedes_id = t.id)', r.register, r.table_name, r.table_name), ' UNION ALL ' ORDER BY r.register)
    INTO v_view FROM openppwr_dossier_registers r;
  EXECUTE 'CREATE OR REPLACE VIEW openppwr_dossier_register_rows WITH (security_invoker = true) AS ' || v_view;
  REVOKE ALL ON openppwr_dossier_register_rows FROM PUBLIC;
  GRANT SELECT ON openppwr_dossier_register_rows TO openppwr_security_owner;
END $$;
REVOKE ALL ON FUNCTION openppwr_attach_dossier_register(text, regclass, text, text, text, text[]) FROM PUBLIC;

SELECT openppwr_attach_dossier_register('substance_report_links', 'substance_result_report_links',
  'Test reports behind substance results', 'Sprawozdania z badań stojące za wynikami substancji', 'Prüfberichte zu Stoffergebnissen');
SELECT openppwr_attach_dossier_register('language_records', 'packaging_language_records', 'Languages', 'Języki', 'Sprachen');
SELECT openppwr_attach_dossier_register('innovative_decisions', 'innovative_packaging_authority_decisions',
  'Decisions on the innovative status', 'Decyzje o statusie opakowania innowacyjnego', 'Entscheidungen zum innovativen Status');
SELECT openppwr_attach_dossier_register('packaging_marks', 'packaging_marks', 'Marks on the packaging', 'Oznaczenia na opakowaniu', 'Kennzeichnungen der Verpackung');
SELECT openppwr_attach_dossier_register('recycling_design_statements', 'packaging_recycling_design_statements',
  'Design for recycling: elements of the packaging (Annex II, Table 4)', 'Projektowanie pod kątem recyklingu: elementy opakowania (załącznik II, tabela 4)', 'Recyclinggerechte Gestaltung: Elemente der Verpackung (Anhang II, Tabelle 4)');
SELECT openppwr_attach_dossier_register('recycling_process_statements', 'packaging_recycling_process_statements',
  'Recycling installations and technologies (Article 7)', 'Instalacje i technologie recyklingu (art. 7)', 'Recyclinganlagen und -technologien (Artikel 7)');
SELECT openppwr_attach_dossier_register('beverage_sales_parts', 'beverage_sales_part_annual',
  'Parts of the beverage sales per year (Article 29)', 'Części sprzedaży napojów w roku (art. 29)', 'Anteile des Getränkeabsatzes je Jahr (Artikel 29)');
SELECT openppwr_attach_dossier_register('distributor_pools', 'distributor_pools',
  'Pools of final distributors (Article 29(12))', 'Pule dystrybutorów końcowych (art. 29 ust. 12)', 'Zusammenschlüsse von Endvertreibern (Artikel 29 Absatz 12)', ARRAY['contact_point']);
SELECT openppwr_attach_dossier_register('distributor_pool_members', 'distributor_pool_members',
  'Members of the pools of final distributors', 'Członkowie pul dystrybutorów końcowych', 'Mitglieder der Zusammenschlüsse von Endvertreibern');
SELECT openppwr_attach_dossier_register('reuse_report_submissions', 'reuse_report_submissions',
  'Submitted re-use reports (Article 31)', 'Złożone sprawozdania o ponownym użyciu (art. 31)', 'Eingereichte Wiederverwendungsberichte (Artikel 31)');
SELECT openppwr_attach_dossier_register('producer_draft_particulars', 'producer_draft_particulars',
  'Particulars of a producer (published draft of the act of Article 44(14))', 'Dane producenta (opublikowany projekt aktu z art. 44 ust. 14)', 'Angaben zum Hersteller (veröffentlichter Entwurf des Rechtsakts nach Artikel 44 Absatz 14)',
  ARRAY['first_name', 'last_name', 'street_name', 'street_number', 'province', 'other_identification', 'contact_person_first_name', 'contact_person_last_name',
        'contact_person_phone', 'contact_person_email', 'contact_person_street_name', 'contact_person_street_number', 'contact_person_postal_code', 'contact_person_city', 'contact_person_country']);
SELECT openppwr_attach_dossier_register('draft_report_categories', 'packaging_draft_report_categories',
  'Reporting categories (published draft of the act of Article 44(14))', 'Kategorie sprawozdawcze (opublikowany projekt aktu z art. 44 ust. 14)', 'Berichtskategorien (veröffentlichter Entwurf des Rechtsakts nach Artikel 44 Absatz 14)');

CREATE FUNCTION openppwr_camel_case(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT string_agg(CASE WHEN n = 1 THEN part ELSE upper(left(part, 1)) || substr(part, 2) END, '' ORDER BY n)
    FROM unnest(string_to_array(p_name, '_')) WITH ORDINALITY AS t(part, n)
$$;
REVOKE ALL ON FUNCTION openppwr_camel_case(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_camel_case(text) TO openppwr_security_owner;

-- The items of the section of a review, in one shape for the freeze and for the record of the freeze.
CREATE FUNCTION openppwr_register_items(p_tenant uuid, p_locale text) RETURNS TABLE (register text, id uuid, item jsonb)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT v.register, v.id, jsonb_build_object(
      'register', v.register,
      'title', CASE p_locale WHEN 'pl' THEN r.title_pl WHEN 'de' THEN r.title_de ELSE r.title_en END,
      'record', (SELECT jsonb_object_agg(openppwr_camel_case(f.key), f.value) FROM jsonb_each(v.facts) f
                  WHERE f.key NOT IN ('tenant_id', 'seq', 'created_at') AND NOT f.key = ANY (r.withheld))
                || jsonb_build_object('recordedAt', to_char(v.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
    || CASE WHEN cardinality(r.withheld) = 0 THEN '{}'::jsonb ELSE jsonb_build_object('withheldFields',
         (SELECT coalesce(jsonb_agg(openppwr_camel_case(w) ORDER BY w COLLATE "C"), '[]'::jsonb) FROM unnest(r.withheld) w WHERE v.facts ->> w IS NOT NULL)) END
    FROM openppwr_dossier_register_rows v
    JOIN openppwr_dossier_registers r ON r.register = v.register
   WHERE v.tenant_id = p_tenant
$$;
REVOKE ALL ON FUNCTION openppwr_register_items(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_register_items(uuid, text) TO openppwr_security_owner;

-- What the freeze (and the working report) reads: the items of the tenant of the transaction, never of a tenant named by the caller. It has owner rights
-- because the verifier, which writes a review, holds no right on these registers; the verifier reads them only inside its job of that tenant.
CREATE FUNCTION openppwr_current_register_records(p_locale text) RETURNS TABLE (item jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF session_user = 'openppwr_verifier' AND openppwr_verifier_job_tenant() IS DISTINCT FROM openppwr_current_tenant() THEN
    RAISE EXCEPTION 'the verifier reads the registers only inside its job' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT i.item FROM openppwr_register_items(openppwr_current_tenant(), p_locale) i ORDER BY i.register COLLATE "C", i.id;
END $$;
REVOKE ALL ON FUNCTION openppwr_current_register_records(text) FROM PUBLIC;
ALTER FUNCTION openppwr_current_register_records(text) OWNER TO openppwr_security_owner;
GRANT EXECUTE ON FUNCTION openppwr_current_register_records(text) TO openppwr_app, openppwr_verifier;
GRANT EXECUTE ON FUNCTION openppwr_current_tenant() TO openppwr_security_owner;

-- ---- the record of the freeze ----------------------------------------------------------------------------------------------------
ALTER TABLE review_snapshot_basis DROP CONSTRAINT review_snapshot_basis_kind_check;
ALTER TABLE review_snapshot_basis ADD CONSTRAINT review_snapshot_basis_kind_check
  CHECK (kind IN ('assessment', 'gap', 'organization', 'packaging', 'assessment_time', 'packaging_line', 'rule', 'rule_in_force', 'evidence', 'annex', 'recorded_infringement', 'register_record'));

CREATE FUNCTION review_snapshot_record_registers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'register_record', i.register || chr(31) || i.id::text, i.item
    FROM openppwr_register_items(NEW.tenant_id, NEW.locale) i;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION review_snapshot_record_registers() FROM PUBLIC;
ALTER FUNCTION review_snapshot_record_registers() OWNER TO openppwr_security_owner;
CREATE TRIGGER review_snapshots_record_registers AFTER INSERT ON review_snapshots
  FOR EACH ROW EXECUTE FUNCTION review_snapshot_record_registers();

-- ---- the gate of a review ------------------------------------------------------------------------------------------------------
-- As in migration 119, with one change: a review with operator records is in dossier schema 2.1.0, one without in 2.0.0.
CREATE OR REPLACE FUNCTION openppwr_review_snapshots_gate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_block text;
BEGIN
  IF session_user NOT IN ('openppwr_app', 'openppwr_verifier') THEN RETURN NEW; END IF;
  IF session_user = 'openppwr_verifier' THEN
    IF NEW.snapshot ->> 'schemaVersion' IS DISTINCT FROM (CASE WHEN NEW.snapshot ? 'operatorRecords' THEN '2.1.0' ELSE '2.0.0' END) OR NEW.snapshot ->> 'locale' IS DISTINCT FROM NEW.locale
       OR abs(extract(epoch FROM (now() - NEW.frozen_at))) > 3600 OR (NEW.snapshot ->> 'frozenAt')::timestamptz IS DISTINCT FROM NEW.frozen_at
       OR NEW.snapshot ->> 'generatedAt' IS DISTINCT FROM NEW.snapshot ->> 'frozenAt' THEN
      RAISE EXCEPTION 'a review of the freeze is in schema 2.0.0, or 2.1.0 with operator records, in its language and of this instant' USING ERRCODE = 'insufficient_privilege';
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

DO $assert$
DECLARE
  v_role text;
BEGIN
  IF (SELECT count(*) FROM openppwr_dossier_registers) <> 12 THEN RAISE EXCEPTION 'the registers of migrations 120 to 129 are not all attached'; END IF;
  FOREACH v_role IN ARRAY ARRAY['openppwr_app', 'openppwr_assessor', 'openppwr_verifier', 'openppwr_worker'] LOOP
    IF has_table_privilege(v_role, 'openppwr_dossier_registers', 'SELECT') OR has_table_privilege(v_role, 'openppwr_dossier_register_rows', 'SELECT') THEN
      RAISE EXCEPTION '% must not read the register catalogue or the view over the registers', v_role; END IF;
    IF has_function_privilege(v_role, 'openppwr_register_items(uuid, text)', 'EXECUTE') THEN RAISE EXCEPTION '% must not name a tenant', v_role; END IF;
  END LOOP;
  IF has_function_privilege('openppwr_assessor', 'openppwr_current_register_records(text)', 'EXECUTE') THEN RAISE EXCEPTION 'no rule reads the registers through this function'; END IF;
END
$assert$;

COMMIT;
