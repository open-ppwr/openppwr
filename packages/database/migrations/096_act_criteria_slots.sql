-- SPDX-License-Identifier: Apache-2.0
-- 096 - the place for criteria that a Commission act has not yet supplied
--
-- Twelve obligations of Regulation (EU) 2025/40 depend on a criterion, grade, label specification or calculation that an act of the
-- Commission sets: Article 6(3) (the recyclability grade) with 6(4) and 6(5), Article 7(11) with 7(8), Article 12(1), 12(2), 12(4) and
-- 12(5) with 12(6) and 12(7), and Articles 6(1), 6(4), 9(3), 29(12) and 30(1). None of these acts is adopted. The product states no
-- criterion for them.
--
-- What this migration adds is the SLOT: `packaging_act_assessments` records the assessment of a packaging against a criterion, and
-- names the act whose criterion it applies by a foreign key to `commission_act_references`, the dictionary of ADOPTED acts. The
-- dictionary is empty and the application role cannot insert into it, so no assessment can be written in this release (the foreign
-- key refuses any act_id; the test of this migration tries it). When an act is adopted, the migration of that release inserts one
-- row; only then can an assessment under it be recorded.
--
-- `commission_act_references` has no tenant_id: it is the same for every tenant, read-only for the runtime role. The assessment
-- table is an append-only register like 056-061 and 073, with the change-tracking trigger of migration 085; it cascades from
-- packaging, so `reset_openppwr_demo_tenant()` needs no change.

BEGIN;

CREATE TABLE commission_act_references (
  act_id text PRIMARY KEY CHECK (act_id ~ '^ACT-[A-Z0-9-]{3,60}$'),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  provision_citation text NOT NULL CHECK (length(btrim(provision_citation)) BETWEEN 1 AND 200),
  adopted_on date NOT NULL CHECK (adopted_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  entered_into_force_on date NOT NULL CHECK (entered_into_force_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31' AND entered_into_force_on >= adopted_on),
  publication_reference text NOT NULL CHECK (length(btrim(publication_reference)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

COMMENT ON TABLE commission_act_references IS 'Articles 6(4), 6(5), 7(8), 12(6), 12(7), 29(12) and 30(3): the delegated and implementing acts of the Commission that have been ADOPTED. Empty in this release: no such act is adopted, so nothing refers to one. A later release inserts a row in its own migration when an act is published; the application role cannot. Not tenant data: the same dictionary for every tenant.';
COMMENT ON COLUMN commission_act_references.act_id IS 'Not an Article item. Identifier of the act, as the obligations register names it (ACT-...).';
COMMENT ON COLUMN commission_act_references.title IS 'Not an Article item. Title of the act as published.';
COMMENT ON COLUMN commission_act_references.provision_citation IS 'Articles 6(4), 6(5), 7(8), 12(6), 12(7), 29(12) and 30(3): the provision of the Regulation that empowers the act.';
COMMENT ON COLUMN commission_act_references.adopted_on IS 'Not an Article item. Date of adoption of the act.';
COMMENT ON COLUMN commission_act_references.entered_into_force_on IS 'Article 7(1), 7(8) and 7(11): the date the act entered into force. The dates of Article 7(1) ("3 years from the date of entry into force of the implementing act") and Article 7(11) ("24 months") are counted from it.';
COMMENT ON COLUMN commission_act_references.publication_reference IS 'Not an Article item. Where the act is published (Official Journal reference).';
COMMENT ON COLUMN commission_act_references.created_at IS 'Not an Article item. When the row was inserted.';

REVOKE ALL ON commission_act_references FROM PUBLIC;
GRANT SELECT ON commission_act_references TO openppwr_app;

CREATE TABLE packaging_act_assessments (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  act_id text NOT NULL,
  provision text NOT NULL CHECK (provision IN ('art_6_3_recyclability_grade', 'art_7_11_recycled_content_calculation', 'art_12_1_material_label', 'art_12_1_substances_marking', 'art_12_2_reusable_label', 'art_12_4_recycled_content_label', 'art_12_5_label_presentation')),
  criterion_reference text NOT NULL CHECK (length(btrim(criterion_reference)) BETWEEN 1 AND 300),
  criterion_met boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (act_id) REFERENCES commission_act_references (act_id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_act_assessments_identity UNIQUE (tenant_id, id, packaging_id, provision, act_id),
  CONSTRAINT packaging_act_assessments_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, provision, act_id) REFERENCES packaging_act_assessments (tenant_id, id, packaging_id, provision, act_id),
  CONSTRAINT packaging_act_assessments_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_act_assessments_one_original ON packaging_act_assessments (tenant_id, packaging_id, provision, act_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_act_assessments_supersedes_once ON packaging_act_assessments (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_act_assessments_by_subject ON packaging_act_assessments (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_act_assessments IS 'Articles 6(3), 7(11), 12(1), 12(2), 12(4) and 12(5): the assessment of a packaging against a criterion that a Commission act supplies. The act is named by a foreign key to commission_act_references, which is empty until an act is adopted: a row cannot be written before then, so the product holds no criterion that the text does not contain. Append-only; one current row per packaging, provision and act.';
COMMENT ON COLUMN packaging_act_assessments.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_act_assessments.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_act_assessments.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_act_assessments.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN packaging_act_assessments.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_act_assessments.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN packaging_act_assessments.packaging_id IS 'Article 6(3), 7(11) and 12: the packaging the statement is about.';
COMMENT ON COLUMN packaging_act_assessments.act_id IS 'Articles 6(4), 6(5), 7(8), 12(6) and 12(7): the adopted act whose criterion the assessment applies. References commission_act_references.';
COMMENT ON COLUMN packaging_act_assessments.provision IS 'Articles 6(3), 7(11), 12(1), 12(2), 12(4) and 12(5): the obligation the assessment answers.';
COMMENT ON COLUMN packaging_act_assessments.criterion_reference IS 'Articles 6(4), 6(5), 7(8), 12(6) and 12(7): the provision of the act that holds the criterion applied, as the operator cites it.';
COMMENT ON COLUMN packaging_act_assessments.criterion_met IS 'Articles 6(3), 7(11), 12(1), 12(2), 12(4) and 12(5): the operator''s assessment. true = the packaging meets the criterion cited; false = it does not.';
COMMENT ON COLUMN packaging_act_assessments.stated_on IS 'Articles 6(3), 7(11) and 12: the date the operator made the statement.';
COMMENT ON COLUMN packaging_act_assessments.evidence_id IS 'Articles 6(3), 7(11) and 12: The stored file that documents the statement (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';

-- Row-level security, forced, and the grants of an append-only register: SELECT and INSERT for the request-serving role.
DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_act_assessments']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
    EXECUTE format('CREATE TRIGGER track_assessment_input_change AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION track_assessment_input_change()', v_table);
  END LOOP;
END
$rls$;

-- The standing state of each register: the rows that no other row replaces.
CREATE VIEW packaging_act_assessments_current WITH (security_invoker = true) AS
  SELECT r.* FROM packaging_act_assessments r
   WHERE NOT EXISTS (SELECT 1 FROM packaging_act_assessments s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON packaging_act_assessments_current FROM PUBLIC;
GRANT SELECT ON packaging_act_assessments_current TO openppwr_app;

-- The audit actions the routes write; an action that is not registered rolls the whole write back.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.act_assessment_recorded', 'openppwr_app'),
  ('packaging.act_assessment_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_tables text[] := ARRAY['packaging_act_assessments'];
  v_views text[] := ARRAY['packaging_act_assessments_current'];
BEGIN
  FOREACH v_table IN ARRAY v_tables
  LOOP
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = v_table::regclass;
    IF NOT v_flags.enabled OR NOT v_flags.forced THEN
      RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = v_table AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'no tenant_isolation policy on %', v_table;
    END IF;
    IF NOT has_table_privilege('openppwr_app', v_table, 'SELECT') OR NOT has_table_privilege('openppwr_app', v_table, 'INSERT') THEN
      RAISE EXCEPTION 'openppwr_app cannot read and insert %', v_table;
    END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE')
       OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') OR has_any_column_privilege('openppwr_app', v_table, 'UPDATE') THEN
      RAISE EXCEPTION 'openppwr_app must not update, delete or truncate %: the records are append-only', v_table;
    END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_table;
    END IF;
    IF has_table_privilege('openppwr_worker', v_table, 'SELECT') OR has_table_privilege('openppwr_auth', v_table, 'SELECT')
       OR has_table_privilege('openppwr_maintenance', v_table, 'SELECT') OR has_table_privilege('openppwr_rotation', v_table, 'SELECT') THEN
      RAISE EXCEPTION 'a principal other than the request-serving one can read %', v_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.conrelid = v_table::regclass AND c.contype = 'p' AND a.attname = 'tenant_id') THEN
      RAISE EXCEPTION 'tenant_id is not part of the primary key of %', v_table;
    END IF;
    SELECT string_agg(a.attname, ', ') INTO v_problem
      FROM pg_attribute a
     WHERE a.attrelid = v_table::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+|Annex [IVX]+|Not an Article item)';
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'columns of % without a reference to the provision they come from: %', v_table, v_problem;
    END IF;
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_table || '_supersedes_once'
       AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "replace only once" index of % is missing or is not unique and partial', v_table;
    END IF;
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_table || '_one_original'
       AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "one original per subject" index of % is missing or is not unique and partial', v_table;
    END IF;
    SELECT count(*) INTO v_count FROM pg_constraint WHERE conname = v_table || '_supersedes_same_subject' AND contype = 'f';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the supersede foreign key of % is missing', v_table;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = v_table::regclass AND t.tgname = 'track_assessment_input_change' AND NOT t.tgisinternal) THEN
      RAISE EXCEPTION 'the change tracking trigger is missing on %: a change would not make an assessment stale', v_table;
    END IF;
  END LOOP;

  FOREACH v_name IN ARRAY v_views
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_name::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '% is not security_invoker: it would bypass row-level security', v_name;
    END IF;
    IF has_table_privilege('public', v_name, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_name;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern IN ('packaging.act_assessment_recorded', 'packaging.act_assessment_corrected')) <> 2 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;

  -- The dictionary is read-only for every runtime role, and it is empty: an assessment cannot be written.
  IF has_table_privilege('openppwr_app', 'commission_act_references', 'INSERT') OR has_table_privilege('openppwr_app', 'commission_act_references', 'UPDATE')
     OR has_table_privilege('openppwr_app', 'commission_act_references', 'DELETE') OR has_table_privilege('openppwr_app', 'commission_act_references', 'TRUNCATE') THEN
    RAISE EXCEPTION 'openppwr_app must only read commission_act_references';
  END IF;
  IF has_table_privilege('public', 'commission_act_references', 'SELECT') THEN
    RAISE EXCEPTION 'PUBLIC can read commission_act_references';
  END IF;
  IF (SELECT count(*) FROM commission_act_references) <> 0 THEN
    RAISE EXCEPTION 'commission_act_references must be empty until an act is adopted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'packaging_act_assessments'::regclass AND contype = 'f' AND confrelid = 'commission_act_references'::regclass) THEN
    RAISE EXCEPTION 'packaging_act_assessments has no foreign key to commission_act_references';
  END IF;
END
$assert$;

COMMIT;
