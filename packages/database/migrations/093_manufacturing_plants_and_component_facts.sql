-- SPDX-License-Identifier: Apache-2.0
-- 093 - Article 7 and Article 6(9): manufacturing plants, the pieces a plant made, the kind of a component and the origin of
-- the recycled content
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 7(1)   "any plastic part of packaging placed on the market shall contain the following minimum percentage of recycled
--                  content recovered from post-consumer plastic waste [...], calculated as an average per manufacturing plant and
--                  year": 30 %, 10 %, 30 %, 35 % from 1 January 2030 or 3 years from the entry into force of the act of Article 7(8),
--                  whichever is the latest.
--   Article 7(2)   the same, by 1 January 2040: 50 %, 25 %, 65 %, 65 %.
--   Article 7(3)   the recovered waste "has been collected within the Union [...] or in a third country" and, where applicable,
--                  "has been recycled in an installation located within the Union [...] or in a third country".
--   Article 6(9)   integrated components are assessed with the unit; integrated components that can become separated, and separate
--                  components, are assessed separately.
--
-- The tables hold what the operator states: which plants it runs, how many pieces of a packaging a plant made in a year, whether a
-- component is integrated or separate, and where the waste of the recycled content was collected and recycled. The average per
-- plant and year is a working calculation over these rows (`packages/packaging-master/src/plant-average.mjs`); the methodology
-- that verifies it is the implementing act of Article 7(8), which is not adopted, so a rule built on the average answers UNKNOWN
-- before the date that act sets and never a verdict.
--
-- The four tables are append-only registers like 056-061 and 073: a correction is a new row that names the row it replaces,
-- `openppwr_app` holds SELECT and INSERT only. Every one has the change-tracking trigger of migration 085. None needs a change to
-- `reset_openppwr_demo_tenant()`: each references packaging, an economic operator or a component with ON DELETE CASCADE, and the
-- reset deletes those (the assertion of migration 079 runs the same computation).

BEGIN;

CREATE TABLE manufacturing_plants (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  plant_code text NOT NULL CHECK (length(btrim(plant_code)) BETWEEN 1 AND 64 AND plant_code = btrim(plant_code)),
  plant_name text CHECK (plant_name IS NULL OR length(btrim(plant_name)) BETWEEN 1 AND 300),
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT manufacturing_plants_identity UNIQUE (tenant_id, id, operator_id, plant_code),
  CONSTRAINT manufacturing_plants_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, plant_code) REFERENCES manufacturing_plants (tenant_id, id, operator_id, plant_code),
  CONSTRAINT manufacturing_plants_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX manufacturing_plants_one_original ON manufacturing_plants (tenant_id, operator_id, plant_code) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX manufacturing_plants_supersedes_once ON manufacturing_plants (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE UNIQUE INDEX manufacturing_plants_code_per_tenant ON manufacturing_plants (tenant_id, plant_code) WHERE supersedes_id IS NULL;
CREATE INDEX manufacturing_plants_by_subject ON manufacturing_plants (tenant_id, operator_id, seq);

COMMENT ON TABLE manufacturing_plants IS 'Article 7(1): a manufacturing plant. The minimum recycled content is "calculated as an average per manufacturing plant and year"; the plant is named by the operator and by a code it chooses. Append-only; a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN manufacturing_plants.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN manufacturing_plants.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN manufacturing_plants.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN manufacturing_plants.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN manufacturing_plants.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN manufacturing_plants.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN manufacturing_plants.operator_id IS 'Article 7(1): the economic operator that runs the manufacturing plant.';
COMMENT ON COLUMN manufacturing_plants.plant_code IS 'Article 7(1): the code of the manufacturing plant, chosen by the operator; production is recorded against it.';
COMMENT ON COLUMN manufacturing_plants.plant_name IS 'Article 7(1): the name of the manufacturing plant. NULL = not stated.';
COMMENT ON COLUMN manufacturing_plants.country_code IS 'Article 7(1): the country in which the manufacturing plant is located (ISO 3166-1 alpha-2).';

CREATE TABLE packaging_plant_production (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  plant_code text NOT NULL CHECK (length(btrim(plant_code)) BETWEEN 1 AND 64 AND plant_code = btrim(plant_code)),
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  units_produced bigint NOT NULL CHECK (units_produced > 0),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_plant_production_identity UNIQUE (tenant_id, id, packaging_id, plant_code, calendar_year),
  CONSTRAINT packaging_plant_production_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, plant_code, calendar_year) REFERENCES packaging_plant_production (tenant_id, id, packaging_id, plant_code, calendar_year),
  CONSTRAINT packaging_plant_production_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_plant_production_one_original ON packaging_plant_production (tenant_id, packaging_id, plant_code, calendar_year) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_plant_production_supersedes_once ON packaging_plant_production (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_plant_production_by_subject ON packaging_plant_production (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_plant_production IS 'Article 7(1): the pieces of a packaging that a manufacturing plant made in a calendar year. The average recycled content per plant and year is weighted by these pieces. A packaging made in a plant and year with no row here is unknown, not zero. Append-only.';
COMMENT ON COLUMN packaging_plant_production.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_plant_production.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_plant_production.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_plant_production.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN packaging_plant_production.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_plant_production.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN packaging_plant_production.packaging_id IS 'Article 7(1): the packaging the statement is about.';
COMMENT ON COLUMN packaging_plant_production.plant_code IS 'Article 7(1): the code of the manufacturing plant that made the packaging; it names a plant recorded for the same tenant (checked on write).';
COMMENT ON COLUMN packaging_plant_production.calendar_year IS 'Article 7(1): the calendar year of the average ("per manufacturing plant and year").';
COMMENT ON COLUMN packaging_plant_production.units_produced IS 'Article 7(1): the number of pieces of this packaging that the plant made in the year. Pieces; no unit conversion.';
COMMENT ON COLUMN packaging_plant_production.evidence_id IS 'Article 7(1): The stored file that documents the statement (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';

CREATE TABLE component_kind_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  component_id text NOT NULL,
  component_kind text NOT NULL CHECK (component_kind IN ('integrated', 'separate')),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, component_id) REFERENCES components (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT component_kind_statements_identity UNIQUE (tenant_id, id, component_id),
  CONSTRAINT component_kind_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, component_id) REFERENCES component_kind_statements (tenant_id, id, component_id),
  CONSTRAINT component_kind_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX component_kind_statements_one_original ON component_kind_statements (tenant_id, component_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX component_kind_statements_supersedes_once ON component_kind_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX component_kind_statements_by_subject ON component_kind_statements (tenant_id, component_id, seq);

COMMENT ON TABLE component_kind_statements IS 'Article 6(9): whether a component of a packaging is an integrated component, assessed together with the unit, or a separate component, assessed on its own. The operator states it; the product derives nothing from the components alone. Append-only.';
COMMENT ON COLUMN component_kind_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN component_kind_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN component_kind_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN component_kind_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN component_kind_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN component_kind_statements.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN component_kind_statements.component_id IS 'Article 6(9): the component the statement is about.';
COMMENT ON COLUMN component_kind_statements.component_kind IS 'Article 6(9): integrated = "integrated components" of a unit of packaging (the assessment includes all integrated components); separate = "separate components" (the assessment is carried out separately for each).';
COMMENT ON COLUMN component_kind_statements.stated_on IS 'Article 6(9): the date the operator stated the kind of the component.';

CREATE TABLE recycled_content_origin_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  component_id text NOT NULL,
  collected_country text CHECK (collected_country IS NULL OR collected_country ~ '^[A-Z]{2}$'),
  recycled_country text CHECK (recycled_country IS NULL OR recycled_country ~ '^[A-Z]{2}$'),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, component_id) REFERENCES components (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT recycled_content_origin_statements_one_country CHECK (collected_country IS NOT NULL OR recycled_country IS NOT NULL),
  CONSTRAINT recycled_content_origin_statements_identity UNIQUE (tenant_id, id, component_id),
  CONSTRAINT recycled_content_origin_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, component_id) REFERENCES recycled_content_origin_statements (tenant_id, id, component_id),
  CONSTRAINT recycled_content_origin_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX recycled_content_origin_statements_one_original ON recycled_content_origin_statements (tenant_id, component_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX recycled_content_origin_statements_supersedes_once ON recycled_content_origin_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX recycled_content_origin_statements_by_subject ON recycled_content_origin_statements (tenant_id, component_id, seq);

COMMENT ON TABLE recycled_content_origin_statements IS 'Article 7(3): where the post-consumer plastic waste of the recycled content of a component was collected, and where it was recycled. The operator states both countries; equivalence of third-country rules is the subject of the implementing act of Article 7(10), which is not adopted, so no conclusion is drawn from the codes. Append-only.';
COMMENT ON COLUMN recycled_content_origin_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN recycled_content_origin_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN recycled_content_origin_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN recycled_content_origin_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN recycled_content_origin_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN recycled_content_origin_statements.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN recycled_content_origin_statements.component_id IS 'Article 7(3): the component the statement is about.';
COMMENT ON COLUMN recycled_content_origin_statements.collected_country IS 'Article 7(3), point (a): the country in which the post-consumer plastic waste was collected (ISO 3166-1 alpha-2). NULL = not stated.';
COMMENT ON COLUMN recycled_content_origin_statements.recycled_country IS 'Article 7(3), point (b): the country of the installation in which the waste was recycled (ISO 3166-1 alpha-2). NULL = not stated.';
COMMENT ON COLUMN recycled_content_origin_statements.stated_on IS 'Article 7(3): the date the operator stated the origin.';

-- Row-level security, forced, and the grants of an append-only register: SELECT and INSERT for the request-serving role.
DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['manufacturing_plants', 'packaging_plant_production', 'component_kind_statements', 'recycled_content_origin_statements']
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
CREATE VIEW manufacturing_plants_current WITH (security_invoker = true) AS
  SELECT r.* FROM manufacturing_plants r
   WHERE NOT EXISTS (SELECT 1 FROM manufacturing_plants s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON manufacturing_plants_current FROM PUBLIC;
GRANT SELECT ON manufacturing_plants_current TO openppwr_app;

CREATE VIEW packaging_plant_production_current WITH (security_invoker = true) AS
  SELECT r.* FROM packaging_plant_production r
   WHERE NOT EXISTS (SELECT 1 FROM packaging_plant_production s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON packaging_plant_production_current FROM PUBLIC;
GRANT SELECT ON packaging_plant_production_current TO openppwr_app;

CREATE VIEW component_kind_statements_current WITH (security_invoker = true) AS
  SELECT r.* FROM component_kind_statements r
   WHERE NOT EXISTS (SELECT 1 FROM component_kind_statements s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON component_kind_statements_current FROM PUBLIC;
GRANT SELECT ON component_kind_statements_current TO openppwr_app;

CREATE VIEW recycled_content_origin_statements_current WITH (security_invoker = true) AS
  SELECT r.* FROM recycled_content_origin_statements r
   WHERE NOT EXISTS (SELECT 1 FROM recycled_content_origin_statements s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON recycled_content_origin_statements_current FROM PUBLIC;
GRANT SELECT ON recycled_content_origin_statements_current TO openppwr_app;

-- The audit actions the routes write; an action that is not registered rolls the whole write back.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('operator.manufacturing_plant_recorded', 'openppwr_app'),
  ('operator.manufacturing_plant_corrected', 'openppwr_app'),
  ('packaging.plant_production_recorded', 'openppwr_app'),
  ('packaging.plant_production_corrected', 'openppwr_app'),
  ('component.kind_statement_recorded', 'openppwr_app'),
  ('component.kind_statement_corrected', 'openppwr_app'),
  ('component.recycled_origin_recorded', 'openppwr_app'),
  ('component.recycled_origin_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_tables text[] := ARRAY['manufacturing_plants', 'packaging_plant_production', 'component_kind_statements', 'recycled_content_origin_statements'];
  v_views text[] := ARRAY['manufacturing_plants_current', 'packaging_plant_production_current', 'component_kind_statements_current', 'recycled_content_origin_statements_current'];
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

  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern IN ('operator.manufacturing_plant_recorded', 'operator.manufacturing_plant_corrected', 'packaging.plant_production_recorded', 'packaging.plant_production_corrected', 'component.kind_statement_recorded', 'component.kind_statement_corrected', 'component.recycled_origin_recorded', 'component.recycled_origin_corrected')) <> 8 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
