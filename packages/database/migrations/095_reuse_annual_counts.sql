-- SPDX-License-Identifier: Apache-2.0
-- 095 - Article 29(1), 29(5), 29(6), 29(10) and Article 30(1), 30(2): the counts a re-use target is measured on
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 30(1)  "the economic operator using the packaging shall calculate, for each target separately [...] (a) the number of
--                  equivalent units of any of the packaging formats listed in Article 29(1) or (5), as applicable, constituting
--                  reusable packaging within a re-use system that it used in a calendar year; (b) the number of equivalent units of
--                  any of the packaging formats [...] other than those indicated in point (a) [...] that it used in a calendar year".
--   Article 30(2)  the final distributor calculates "(a) the total number of sales units or total volume of beverages in reusable
--                  packaging within a re-use system made available on the territory of a Member State in a calendar year; (b) the
--                  total number of sales units or total volume of beverages made available [...] in packaging other than that
--                  referred to in point (a)".
--   Article 29(10) a final distributor with a sales area of not more than 100 m2 in a calendar year is exempt from the targets of
--                  paragraph 6 in that year.
--
-- "Equivalent units" has no definition in the text; Article 30(3) leaves the methodology to an implementing act that is not
-- adopted. The tables therefore hold PIECES, sales units and litres as the operator counts them, the reading sums them exactly, and
-- no share is computed or compared with 40 % or 10 %. A year, Member State or class with no row is unknown, never zero.
-- (`packages/packaging-master/src/reuse-counts.mjs`.)
--
-- Append-only registers like 056-061 and 073, with the change-tracking trigger of migration 085. The packaging-scoped table cascades
-- from packaging and the operator-scoped ones from economic_operators, so `reset_openppwr_demo_tenant()` needs no change.

BEGIN;

CREATE TABLE transport_packaging_annual_units (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  target text NOT NULL CHECK (target IN ('art_29_1', 'art_29_5')),
  reusable_in_system_units bigint NOT NULL CHECK (reusable_in_system_units >= 0),
  other_units bigint NOT NULL CHECK (other_units >= 0),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT transport_packaging_annual_units_identity UNIQUE (tenant_id, id, packaging_id, country_code, calendar_year, target),
  CONSTRAINT transport_packaging_annual_units_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, country_code, calendar_year, target) REFERENCES transport_packaging_annual_units (tenant_id, id, packaging_id, country_code, calendar_year, target),
  CONSTRAINT transport_packaging_annual_units_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX transport_packaging_annual_units_one_original ON transport_packaging_annual_units (tenant_id, packaging_id, country_code, calendar_year, target) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX transport_packaging_annual_units_supersedes_once ON transport_packaging_annual_units (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX transport_packaging_annual_units_by_subject ON transport_packaging_annual_units (tenant_id, packaging_id, seq);

COMMENT ON TABLE transport_packaging_annual_units IS 'Article 30(1), points (a) and (b): the pieces of a transport packaging used in a calendar year in a Member State, split into reusable packaging within a re-use system and other packaging, for the target of Article 29(1) or Article 29(5). Pieces, not equivalent units: the definition of equivalent units is for the implementing act of Article 30(3). Append-only; one current row per packaging, Member State, year and target.';
COMMENT ON COLUMN transport_packaging_annual_units.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN transport_packaging_annual_units.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN transport_packaging_annual_units.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN transport_packaging_annual_units.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN transport_packaging_annual_units.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN transport_packaging_annual_units.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN transport_packaging_annual_units.packaging_id IS 'Article 30(1): the packaging the statement is about.';
COMMENT ON COLUMN transport_packaging_annual_units.country_code IS 'Article 30(1): the Member State in which the packaging was used (ISO 3166-1 alpha-2).';
COMMENT ON COLUMN transport_packaging_annual_units.calendar_year IS 'Article 29(17): the calendar year of the count ("Targets [...] shall be calculated for the period of a calendar year").';
COMMENT ON COLUMN transport_packaging_annual_units.target IS 'Article 30(1): "for each target separately"; art_29_1 = the formats of Article 29(1); art_29_5 = the grouped packaging in the form of boxes of Article 29(5).';
COMMENT ON COLUMN transport_packaging_annual_units.reusable_in_system_units IS 'Article 30(1), point (a): the number of pieces constituting reusable packaging within a re-use system that the operator used in the calendar year. Pieces; not equivalent units.';
COMMENT ON COLUMN transport_packaging_annual_units.other_units IS 'Article 30(1), point (b): the number of pieces of the same formats, other than those of point (a), that the operator used in the calendar year. Pieces; not equivalent units.';
COMMENT ON COLUMN transport_packaging_annual_units.evidence_id IS 'Article 30(1): The stored file that documents the statement (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';

CREATE TABLE beverage_sales_annual (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  beverage_class text NOT NULL CHECK (beverage_class IN ('alcoholic', 'non_alcoholic')),
  measure text NOT NULL CHECK (measure IN ('sales_units', 'volume_litres')),
  reusable_in_system_quantity numeric(18,3) NOT NULL CHECK (reusable_in_system_quantity >= 0),
  other_quantity numeric(18,3) NOT NULL CHECK (other_quantity >= 0),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT beverage_sales_annual_identity UNIQUE (tenant_id, id, operator_id, country_code, calendar_year, beverage_class, measure),
  CONSTRAINT beverage_sales_annual_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code, calendar_year, beverage_class, measure) REFERENCES beverage_sales_annual (tenant_id, id, operator_id, country_code, calendar_year, beverage_class, measure),
  CONSTRAINT beverage_sales_annual_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX beverage_sales_annual_one_original ON beverage_sales_annual (tenant_id, operator_id, country_code, calendar_year, beverage_class, measure) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX beverage_sales_annual_supersedes_once ON beverage_sales_annual (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX beverage_sales_annual_by_subject ON beverage_sales_annual (tenant_id, operator_id, seq);

COMMENT ON TABLE beverage_sales_annual IS 'Article 30(2), points (a) and (b): the sales units or the volume of beverages that a final distributor made available in a Member State in a calendar year, in reusable packaging within a re-use system and in other packaging, for alcoholic and non-alcoholic beverages (Article 29(6)). Quantities are exact decimals; the two measures are never added to each other. Append-only; one current row per distributor, Member State, year, class and measure.';
COMMENT ON COLUMN beverage_sales_annual.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN beverage_sales_annual.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN beverage_sales_annual.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN beverage_sales_annual.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN beverage_sales_annual.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN beverage_sales_annual.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN beverage_sales_annual.operator_id IS 'Article 30(2): the final distributor whose sales are stated.';
COMMENT ON COLUMN beverage_sales_annual.country_code IS 'Article 30(2): the Member State on whose territory the beverages were made available (ISO 3166-1 alpha-2).';
COMMENT ON COLUMN beverage_sales_annual.calendar_year IS 'Article 29(17): the calendar year of the sales.';
COMMENT ON COLUMN beverage_sales_annual.beverage_class IS 'Article 29(6): "alcoholic and non-alcoholic beverages in sales packaging".';
COMMENT ON COLUMN beverage_sales_annual.measure IS 'Article 30(2), points (a) and (b): "the total number of sales units or total volume of beverages"; the unit of the volume is litres.';
COMMENT ON COLUMN beverage_sales_annual.reusable_in_system_quantity IS 'Article 30(2), point (a): the total in reusable packaging within a re-use system made available in the calendar year.';
COMMENT ON COLUMN beverage_sales_annual.other_quantity IS 'Article 30(2), point (b): the total in packaging other than that of point (a) made available in the calendar year.';
COMMENT ON COLUMN beverage_sales_annual.evidence_id IS 'Article 30(2): The stored file that documents the statement (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';

CREATE TABLE final_distributor_facts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  sales_area_at_most_100_m2 boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT final_distributor_facts_identity UNIQUE (tenant_id, id, operator_id, calendar_year),
  CONSTRAINT final_distributor_facts_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, calendar_year) REFERENCES final_distributor_facts (tenant_id, id, operator_id, calendar_year),
  CONSTRAINT final_distributor_facts_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX final_distributor_facts_one_original ON final_distributor_facts (tenant_id, operator_id, calendar_year) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX final_distributor_facts_supersedes_once ON final_distributor_facts (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX final_distributor_facts_by_subject ON final_distributor_facts (tenant_id, operator_id, seq);

COMMENT ON TABLE final_distributor_facts IS 'Article 29(10): whether a final distributor had a sales area of not more than 100 m2 in a calendar year, which exempts it from the target of Article 29(6) in that year. The operator states the fact; nothing is concluded here. Append-only; one current row per distributor and year.';
COMMENT ON COLUMN final_distributor_facts.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN final_distributor_facts.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN final_distributor_facts.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN final_distributor_facts.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same subject. NULL for an original record.';
COMMENT ON COLUMN final_distributor_facts.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN final_distributor_facts.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN final_distributor_facts.operator_id IS 'Article 29(10): the final distributor whose sales area is stated.';
COMMENT ON COLUMN final_distributor_facts.calendar_year IS 'Article 29(10): the calendar year ("in a given calendar year").';
COMMENT ON COLUMN final_distributor_facts.sales_area_at_most_100_m2 IS 'Article 29(10): true = "a sales area of not more than 100 m 2"; false = a larger sales area.';
COMMENT ON COLUMN final_distributor_facts.stated_on IS 'Article 29(10): the date the operator made the statement.';

-- Row-level security, forced, and the grants of an append-only register: SELECT and INSERT for the request-serving role.
DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['transport_packaging_annual_units', 'beverage_sales_annual', 'final_distributor_facts']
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
CREATE VIEW transport_packaging_annual_units_current WITH (security_invoker = true) AS
  SELECT r.* FROM transport_packaging_annual_units r
   WHERE NOT EXISTS (SELECT 1 FROM transport_packaging_annual_units s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON transport_packaging_annual_units_current FROM PUBLIC;
GRANT SELECT ON transport_packaging_annual_units_current TO openppwr_app;

CREATE VIEW beverage_sales_annual_current WITH (security_invoker = true) AS
  SELECT r.* FROM beverage_sales_annual r
   WHERE NOT EXISTS (SELECT 1 FROM beverage_sales_annual s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON beverage_sales_annual_current FROM PUBLIC;
GRANT SELECT ON beverage_sales_annual_current TO openppwr_app;

CREATE VIEW final_distributor_facts_current WITH (security_invoker = true) AS
  SELECT r.* FROM final_distributor_facts r
   WHERE NOT EXISTS (SELECT 1 FROM final_distributor_facts s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON final_distributor_facts_current FROM PUBLIC;
GRANT SELECT ON final_distributor_facts_current TO openppwr_app;

-- The audit actions the routes write; an action that is not registered rolls the whole write back.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.transport_annual_units_recorded', 'openppwr_app'),
  ('packaging.transport_annual_units_corrected', 'openppwr_app'),
  ('operator.beverage_sales_recorded', 'openppwr_app'),
  ('operator.beverage_sales_corrected', 'openppwr_app'),
  ('operator.final_distributor_fact_recorded', 'openppwr_app'),
  ('operator.final_distributor_fact_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_tables text[] := ARRAY['transport_packaging_annual_units', 'beverage_sales_annual', 'final_distributor_facts'];
  v_views text[] := ARRAY['transport_packaging_annual_units_current', 'beverage_sales_annual_current', 'final_distributor_facts_current'];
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

  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern IN ('packaging.transport_annual_units_recorded', 'packaging.transport_annual_units_corrected', 'operator.beverage_sales_recorded', 'operator.beverage_sales_corrected', 'operator.final_distributor_fact_recorded', 'operator.final_distributor_fact_corrected')) <> 6 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
