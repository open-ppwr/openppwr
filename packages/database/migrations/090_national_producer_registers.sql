-- Regulation (EU) 2025/40, Article 44, read from the official text (Cellar, English).
--   44(1): "Each Member State shall, within 18 months of the date of entry into force of first implementing act adopted pursuant to
--           paragraph 14, establish a national register" of producers. Whether the register of a Member State works, and from which
--           day, is not known to this product and is not inferred from any list: a person states it, with the source and the date
--           of the source. A country without such a statement is "not recorded", never "no register".
--   44(8): a producer that makes available less than 10 tonnes of packaging in a calendar year submits the simplified information of
--           Annex IX, Part B, point 2; a Member State "may, for a specific calendar year, set a lower maximum threshold". The lower
--           threshold is a fact a person states per Member State and year. It can only be below the 10 tonnes of the text.
-- Both tables are append-only registers of the tenant: a correction is a new row naming the row it replaces. The product does not
-- query a register and does not assume that a register accepted anything.

BEGIN;

CREATE TABLE national_producer_register_facts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  country_code text NOT NULL CHECK (country_code IN ('AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE')),
  register_established boolean NOT NULL,
  operational_from date CHECK (operational_from IS NULL OR operational_from BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  source_description text NOT NULL CHECK (length(btrim(source_description)) BETWEEN 1 AND 1000),
  source_dated_on date NOT NULL CHECK (source_dated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  -- A register that works has a first day; a register recorded as not working has none.
  CONSTRAINT national_producer_register_facts_day_matches_state CHECK (
    (register_established AND operational_from IS NOT NULL) OR (NOT register_established AND operational_from IS NULL)),
  CONSTRAINT national_producer_register_facts_identity UNIQUE (tenant_id, id, country_code),
  CONSTRAINT national_producer_register_facts_supersedes_same_country FOREIGN KEY (tenant_id, supersedes_id, country_code) REFERENCES national_producer_register_facts (tenant_id, id, country_code),
  CONSTRAINT national_producer_register_facts_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX national_producer_register_facts_one_original ON national_producer_register_facts (tenant_id, country_code) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX national_producer_register_facts_supersedes_once ON national_producer_register_facts (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX national_producer_register_facts_by_country ON national_producer_register_facts (tenant_id, country_code, seq);

COMMENT ON TABLE national_producer_register_facts IS 'Article 44(1): the statement of a person, per Member State, whether the national register of producers works and from which day, with the source of the statement and its date. No row means not recorded, which is not "no register". The product does not query a register.';
COMMENT ON COLUMN national_producer_register_facts.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN national_producer_register_facts.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN national_producer_register_facts.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN national_producer_register_facts.country_code IS 'Article 44(1): the Member State whose national register is described (ISO 3166-1 alpha-2, Greece as GR).';
COMMENT ON COLUMN national_producer_register_facts.register_established IS 'Article 44(1): true = the register of the Member State works; false = the person states that it does not work (yet).';
COMMENT ON COLUMN national_producer_register_facts.operational_from IS 'Article 44(1): the first day on which the register accepts applications. Required when the register works, empty when it does not.';
COMMENT ON COLUMN national_producer_register_facts.source_description IS 'Not an Article item. Where the statement comes from (a publication, an authority notice); free text, never a national format.';
COMMENT ON COLUMN national_producer_register_facts.source_dated_on IS 'Not an Article item. The date of that source.';
COMMENT ON COLUMN national_producer_register_facts.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same Member State. NULL for an original record.';
COMMENT ON COLUMN national_producer_register_facts.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN national_producer_register_facts.created_at IS 'Not an Article item. When the row was recorded.';

CREATE TABLE epr_simplified_threshold_facts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  country_code text NOT NULL CHECK (country_code IN ('AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE')),
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  threshold_tonnes numeric(12, 3) NOT NULL CHECK (threshold_tonnes > 0 AND threshold_tonnes < 10),
  source_description text NOT NULL CHECK (length(btrim(source_description)) BETWEEN 1 AND 1000),
  source_dated_on date NOT NULL CHECK (source_dated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT epr_simplified_threshold_facts_identity UNIQUE (tenant_id, id, country_code, calendar_year),
  CONSTRAINT epr_simplified_threshold_facts_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, country_code, calendar_year) REFERENCES epr_simplified_threshold_facts (tenant_id, id, country_code, calendar_year),
  CONSTRAINT epr_simplified_threshold_facts_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX epr_simplified_threshold_facts_one_original ON epr_simplified_threshold_facts (tenant_id, country_code, calendar_year) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX epr_simplified_threshold_facts_supersedes_once ON epr_simplified_threshold_facts (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX epr_simplified_threshold_facts_by_country ON epr_simplified_threshold_facts (tenant_id, country_code, calendar_year, seq);

COMMENT ON TABLE epr_simplified_threshold_facts IS 'Article 44(8): a lower maximum threshold than 10 tonnes that a Member State set for a specific calendar year, as stated by a person with its source. No row means the figure of the text (10 tonnes) applies.';
COMMENT ON COLUMN epr_simplified_threshold_facts.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN epr_simplified_threshold_facts.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN epr_simplified_threshold_facts.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN epr_simplified_threshold_facts.country_code IS 'Article 44(8): the Member State that set the threshold.';
COMMENT ON COLUMN epr_simplified_threshold_facts.calendar_year IS 'Article 44(8): the specific calendar year for which the threshold was set.';
COMMENT ON COLUMN epr_simplified_threshold_facts.threshold_tonnes IS 'Article 44(8): the lower maximum threshold, in tonnes. Above 0 and below the 10 tonnes of the text; a threshold can only be lower.';
COMMENT ON COLUMN epr_simplified_threshold_facts.source_description IS 'Not an Article item. Where the statement comes from; free text.';
COMMENT ON COLUMN epr_simplified_threshold_facts.source_dated_on IS 'Not an Article item. The date of that source.';
COMMENT ON COLUMN epr_simplified_threshold_facts.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same Member State and year. NULL for an original record.';
COMMENT ON COLUMN epr_simplified_threshold_facts.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN epr_simplified_threshold_facts.created_at IS 'Not an Article item. When the row was recorded.';

-- The demonstration reset (092) deletes both tables by name.
GRANT SELECT, DELETE ON national_producer_register_facts, epr_simplified_threshold_facts TO openppwr_security_owner;

DO $rls$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['national_producer_register_facts', 'epr_simplified_threshold_facts']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
    EXECUTE format('CREATE VIEW %I WITH (security_invoker = true) AS SELECT r.* FROM %I r WHERE NOT EXISTS (SELECT 1 FROM %I s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id)', v_table || '_current', v_table, v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table || '_current');
    EXECUTE format('GRANT SELECT ON %I TO openppwr_app', v_table || '_current');
    -- A change of a fact can change an assessment; the freeze reads this register (migration 085).
    EXECUTE format('CREATE TRIGGER track_assessment_input_change AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION track_assessment_input_change()', v_table);
  END LOOP;
END
$rls$;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('tenant.national_producer_register_recorded', 'openppwr_app'),
  ('tenant.national_producer_register_corrected', 'openppwr_app'),
  ('tenant.epr_simplified_threshold_recorded', 'openppwr_app'),
  ('tenant.epr_simplified_threshold_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
  v_flags record;
  v_problem text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['national_producer_register_facts', 'epr_simplified_threshold_facts']
  LOOP
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = v_table::regclass;
    IF NOT v_flags.enabled OR NOT v_flags.forced THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') THEN
      RAISE EXCEPTION '% is append-only: the application role must not hold UPDATE or DELETE', v_table;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = v_table::regclass AND tgname = 'track_assessment_input_change') THEN
      RAISE EXCEPTION '% does not record a change as an assessment input', v_table;
    END IF;
    SELECT string_agg(a.attname, ', ') INTO v_problem
      FROM pg_attribute a
     WHERE a.attrelid = v_table::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+|Annex [IVX]+|Not an Article item)';
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'columns of % without a reference to the provision they come from: %', v_table, v_problem;
    END IF;
  END LOOP;
END;
$assert$;

COMMIT;
