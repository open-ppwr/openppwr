-- SPDX-License-Identifier: Apache-2.0
-- 094 - Article 9(1) and 9(4): the formats, the industrial and home composting statements, and the Member State requirement
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 9(1)   "By way of derogation from Article 6(1), by 12 February 2028, where packaging referred to in Article 3(1), point
--                  (1)(f), and sticky labels affixed to fruit and vegetables are placed on the market, that packaging and sticky
--                  labels shall be compatible with the standard for composting in industrially controlled conditions in bio-waste
--                  treatment facilities and shall be compatible, where required by the Member States, with the home-composting
--                  standards referred to in paragraph 6 of this Article."
--   Article 9(4)   "Compliance with the requirements set out in paragraphs 1, 2 and 3, of this Article shall be demonstrated in the
--                  technical information concerning the packaging referred to in Annex VII."
--
-- The operator states which of the two formats a packaging is (or that it is neither), the name of the standard and the file for
-- the industrial statement, and per Member State whether home composting is required and, if so, the same for the home statement.
-- Nothing is derived: a format that is not stated is unknown (the rule answers UNKNOWN from 2028-02-12), and a statement of "not
-- compatible" is read without a file. The calculation is `packages/packaging-master/src/compostability.mjs`.
--
-- Append-only registers like 056-061 and 073, with the change-tracking trigger of migration 085. All four cascade from packaging,
-- so `reset_openppwr_demo_tenant()` needs no change.

BEGIN;

CREATE TABLE art91_format_declarations (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  beverage_bag_or_soft_single_serve_unit boolean,
  sticky_label_fruit_vegetables boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT art91_format_declarations_one_stated CHECK (beverage_bag_or_soft_single_serve_unit IS NOT NULL OR sticky_label_fruit_vegetables IS NOT NULL),
  CONSTRAINT art91_format_declarations_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT art91_format_declarations_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES art91_format_declarations (tenant_id, id, packaging_id),
  CONSTRAINT art91_format_declarations_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX art91_format_declarations_one_original ON art91_format_declarations (tenant_id, packaging_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX art91_format_declarations_supersedes_once ON art91_format_declarations (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX art91_format_declarations_by_subject ON art91_format_declarations (tenant_id, packaging_id, seq);

COMMENT ON TABLE art91_format_declarations IS 'Article 9(1) and Article 3(1), point (1)(f): whether the packaging is one of the two formats the paragraph names. "None" is stated as both flags false; a flag that is not stated is NULL and the format is unknown, never "not applicable". Append-only; one current row per packaging.';
COMMENT ON COLUMN art91_format_declarations.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN art91_format_declarations.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN art91_format_declarations.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN art91_format_declarations.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN art91_format_declarations.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN art91_format_declarations.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN art91_format_declarations.packaging_id IS 'Article 9(1): the packaging the statement is about.';
COMMENT ON COLUMN art91_format_declarations.beverage_bag_or_soft_single_serve_unit IS 'Article 3(1), point (1)(f): "a permeable tea, coffee or other beverage bag, or soft after-use system single-serve unit that contains tea, coffee or another beverage, and which is intended to be used and disposed of together with the product". NULL = not stated.';
COMMENT ON COLUMN art91_format_declarations.sticky_label_fruit_vegetables IS 'Article 9(1): "sticky labels affixed to fruit and vegetables". NULL = not stated.';
COMMENT ON COLUMN art91_format_declarations.stated_on IS 'Article 9(1): the date the operator made the statement.';
COMMENT ON COLUMN art91_format_declarations.evidence_id IS 'Article 9(1): The stored file that documents the statement (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';

CREATE TABLE industrial_compostability_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  compatible boolean NOT NULL,
  standard_reference text CHECK (standard_reference IS NULL OR length(btrim(standard_reference)) BETWEEN 1 AND 300),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT industrial_compostability_statements_standard_when_compatible CHECK (compatible = false OR standard_reference IS NOT NULL),
  CONSTRAINT industrial_compostability_statements_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT industrial_compostability_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES industrial_compostability_statements (tenant_id, id, packaging_id),
  CONSTRAINT industrial_compostability_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX industrial_compostability_statements_one_original ON industrial_compostability_statements (tenant_id, packaging_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX industrial_compostability_statements_supersedes_once ON industrial_compostability_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX industrial_compostability_statements_by_subject ON industrial_compostability_statements (tenant_id, packaging_id, seq);

COMMENT ON TABLE industrial_compostability_statements IS 'Article 9(1): the statement that a packaging is compatible with "the standard for composting in industrially controlled conditions in bio-waste treatment facilities", with the name of the standard and the file. Article 9(4): this is demonstrated in the technical information of Annex VII. Append-only; one current row per packaging.';
COMMENT ON COLUMN industrial_compostability_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN industrial_compostability_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN industrial_compostability_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN industrial_compostability_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN industrial_compostability_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN industrial_compostability_statements.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN industrial_compostability_statements.packaging_id IS 'Article 9(1): the packaging the statement is about.';
COMMENT ON COLUMN industrial_compostability_statements.compatible IS 'Article 9(1): whether the packaging is compatible with the standard for composting in industrially controlled conditions. true = stated compatible; false = stated not compatible.';
COMMENT ON COLUMN industrial_compostability_statements.standard_reference IS 'Article 9(1): the name of the standard against which the packaging is stated to be compatible, as the operator gives it; the harmonised standards of Article 9(6) are not published, so the product holds no list of them. NULL = not stated.';
COMMENT ON COLUMN industrial_compostability_statements.stated_on IS 'Article 9(1): the date the operator made the statement.';
COMMENT ON COLUMN industrial_compostability_statements.evidence_id IS 'Article 9(4): The stored file that documents the statement (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';

CREATE TABLE home_composting_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  compatible boolean NOT NULL,
  standard_reference text CHECK (standard_reference IS NULL OR length(btrim(standard_reference)) BETWEEN 1 AND 300),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT home_composting_statements_standard_when_compatible CHECK (compatible = false OR standard_reference IS NOT NULL),
  CONSTRAINT home_composting_statements_identity UNIQUE (tenant_id, id, packaging_id, country_code),
  CONSTRAINT home_composting_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, country_code) REFERENCES home_composting_statements (tenant_id, id, packaging_id, country_code),
  CONSTRAINT home_composting_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX home_composting_statements_one_original ON home_composting_statements (tenant_id, packaging_id, country_code) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX home_composting_statements_supersedes_once ON home_composting_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX home_composting_statements_by_subject ON home_composting_statements (tenant_id, packaging_id, seq);

COMMENT ON TABLE home_composting_statements IS 'Article 9(1): the statement, per Member State, that a packaging is compatible "where required by the Member States, with the home-composting standards referred to in paragraph 6". Append-only; one current row per packaging and Member State.';
COMMENT ON COLUMN home_composting_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN home_composting_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN home_composting_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN home_composting_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN home_composting_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN home_composting_statements.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN home_composting_statements.packaging_id IS 'Article 9(1): the packaging the statement is about.';
COMMENT ON COLUMN home_composting_statements.country_code IS 'Article 9(1): the Member State whose home-composting requirement the statement answers (ISO 3166-1 alpha-2).';
COMMENT ON COLUMN home_composting_statements.compatible IS 'Article 9(1): whether the packaging is compatible with the home-composting standard. true = stated compatible; false = stated not compatible.';
COMMENT ON COLUMN home_composting_statements.standard_reference IS 'Article 9(1): the name of the standard against which the packaging is stated to be compatible, as the operator gives it; the harmonised standards of Article 9(6) are not published, so the product holds no list of them. NULL = not stated.';
COMMENT ON COLUMN home_composting_statements.stated_on IS 'Article 9(1): the date the operator made the statement.';
COMMENT ON COLUMN home_composting_statements.evidence_id IS 'Article 9(4): The stored file that documents the statement (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';

CREATE TABLE home_composting_requirement_facts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  required boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT home_composting_requirement_facts_identity UNIQUE (tenant_id, id, packaging_id, country_code),
  CONSTRAINT home_composting_requirement_facts_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, country_code) REFERENCES home_composting_requirement_facts (tenant_id, id, packaging_id, country_code),
  CONSTRAINT home_composting_requirement_facts_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX home_composting_requirement_facts_one_original ON home_composting_requirement_facts (tenant_id, packaging_id, country_code) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX home_composting_requirement_facts_supersedes_once ON home_composting_requirement_facts (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX home_composting_requirement_facts_by_subject ON home_composting_requirement_facts (tenant_id, packaging_id, seq);

COMMENT ON TABLE home_composting_requirement_facts IS 'Article 9(1): whether a Member State requires the home-composting compatibility ("where required by the Member States"). The operator states what the Member State requires; the Regulation holds no list. A Member State with no row is unknown, not "not required". Append-only; one current row per packaging and Member State.';
COMMENT ON COLUMN home_composting_requirement_facts.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN home_composting_requirement_facts.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN home_composting_requirement_facts.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN home_composting_requirement_facts.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN home_composting_requirement_facts.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN home_composting_requirement_facts.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN home_composting_requirement_facts.packaging_id IS 'Article 9(1): the packaging the statement is about.';
COMMENT ON COLUMN home_composting_requirement_facts.country_code IS 'Article 9(1): the Member State whose requirement the fact states (ISO 3166-1 alpha-2).';
COMMENT ON COLUMN home_composting_requirement_facts.required IS 'Article 9(1): true = the Member State requires compatibility with the home-composting standard; false = it does not.';
COMMENT ON COLUMN home_composting_requirement_facts.stated_on IS 'Article 9(1): the date the operator made the statement.';
COMMENT ON COLUMN home_composting_requirement_facts.evidence_id IS 'Article 9(1): The stored file that documents the statement (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';

-- Row-level security, forced, and the grants of an append-only register: SELECT and INSERT for the request-serving role.
DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['art91_format_declarations', 'industrial_compostability_statements', 'home_composting_statements', 'home_composting_requirement_facts']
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
CREATE VIEW art91_format_declarations_current WITH (security_invoker = true) AS
  SELECT r.* FROM art91_format_declarations r
   WHERE NOT EXISTS (SELECT 1 FROM art91_format_declarations s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON art91_format_declarations_current FROM PUBLIC;
GRANT SELECT ON art91_format_declarations_current TO openppwr_app;

CREATE VIEW industrial_compostability_statements_current WITH (security_invoker = true) AS
  SELECT r.* FROM industrial_compostability_statements r
   WHERE NOT EXISTS (SELECT 1 FROM industrial_compostability_statements s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON industrial_compostability_statements_current FROM PUBLIC;
GRANT SELECT ON industrial_compostability_statements_current TO openppwr_app;

CREATE VIEW home_composting_statements_current WITH (security_invoker = true) AS
  SELECT r.* FROM home_composting_statements r
   WHERE NOT EXISTS (SELECT 1 FROM home_composting_statements s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON home_composting_statements_current FROM PUBLIC;
GRANT SELECT ON home_composting_statements_current TO openppwr_app;

CREATE VIEW home_composting_requirement_facts_current WITH (security_invoker = true) AS
  SELECT r.* FROM home_composting_requirement_facts r
   WHERE NOT EXISTS (SELECT 1 FROM home_composting_requirement_facts s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON home_composting_requirement_facts_current FROM PUBLIC;
GRANT SELECT ON home_composting_requirement_facts_current TO openppwr_app;

-- The audit actions the routes write; an action that is not registered rolls the whole write back.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.art91_format_recorded', 'openppwr_app'),
  ('packaging.art91_format_corrected', 'openppwr_app'),
  ('packaging.industrial_compostability_recorded', 'openppwr_app'),
  ('packaging.industrial_compostability_corrected', 'openppwr_app'),
  ('packaging.home_composting_recorded', 'openppwr_app'),
  ('packaging.home_composting_corrected', 'openppwr_app'),
  ('packaging.home_composting_requirement_recorded', 'openppwr_app'),
  ('packaging.home_composting_requirement_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_tables text[] := ARRAY['art91_format_declarations', 'industrial_compostability_statements', 'home_composting_statements', 'home_composting_requirement_facts'];
  v_views text[] := ARRAY['art91_format_declarations_current', 'industrial_compostability_statements_current', 'home_composting_statements_current', 'home_composting_requirement_facts_current'];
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

  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern IN ('packaging.art91_format_recorded', 'packaging.art91_format_corrected', 'packaging.industrial_compostability_recorded', 'packaging.industrial_compostability_corrected', 'packaging.home_composting_recorded', 'packaging.home_composting_corrected', 'packaging.home_composting_requirement_recorded', 'packaging.home_composting_requirement_corrected')) <> 8 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
