-- SPDX-License-Identifier: Apache-2.0
-- 072 - Articles 28, 32 and 33 and Annex VI, Part C: the premises of an operator and its statements about the duties of a
-- final distributor
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 28(1)-(3)  operators that offer refill inform end users of the rules for refill, keep refill stations compliant with
--                      Part C of Annex VI and do not provide containers free of charge unless they meet Annex VI or are part of
--                      a deposit and return system; 28(5): "From 1 January 2030, final distributors with a sales area of more
--                      than 400 m 2 shall endeavour to dedicate 10 % of that sales area to refill stations".
--   Article 32(1)      "By 12 February 2027" final distributors in the HORECA sector that make available beverages (a) or
--                      ready-prepared food (b) in take-away packaging "shall provide a system for consumers to bring their own
--                      container to be filled"; 32(2) at no higher cost, with information boards.
--   Article 33(1)-(3)  "By 12 February 2028" the same distributors give consumers the option of re-useable packaging, with
--                      information and at no higher cost; 33(4) "Final distributors shall be exempt from the application of this
--                      Article if they fall within the definition of a micro-enterprise"; 33(5) "shall endeavour to offer 10 %".
--   Annex VI, Part C   (a) information at the refill station; (b) a measuring device or alternative means; (c) "the price paid
--                      by end users does not include the weight of the container".
--
-- These duties bind a premises, not a packaging, so the registers hang from an operator: `distribution_sites` (the premises and the
-- facts that decide which duty applies) and `site_duty_statements` (the operator's statement per duty). A statement names its
-- premises by the operator's own reference (`site_reference`) and not by a row identifier, so that a correction of the premises
-- does not orphan the statements. The micro-enterprise status is the one stated in `operator_micro_enterprise_statements` (057).
--
-- Append-only like 056-061: a row states what an operator said, a correction is a new row that names the row it replaces
-- (`supersedes_id`), `openppwr_app` holds SELECT and INSERT only.

BEGIN;

CREATE TABLE distribution_sites (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  site_reference text NOT NULL CHECK (length(btrim(site_reference)) BETWEEN 1 AND 200),
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  horeca_sector boolean,
  sales_area_m2 numeric(12,2) CHECK (sales_area_m2 IS NULL OR sales_area_m2 > 0),
  makes_beverages_take_away boolean,
  makes_ready_food_take_away boolean,
  offers_refill boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT distribution_sites_identity UNIQUE (tenant_id, id, operator_id, site_reference),
  CONSTRAINT distribution_sites_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, site_reference) REFERENCES distribution_sites (tenant_id, id, operator_id, site_reference),
  CONSTRAINT distribution_sites_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX distribution_sites_one_original ON distribution_sites (tenant_id, operator_id, site_reference) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX distribution_sites_supersedes_once ON distribution_sites (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX distribution_sites_by_subject ON distribution_sites (tenant_id, operator_id, seq);

COMMENT ON TABLE distribution_sites IS 'Articles 28, 32 and 33: a premises of an operator and the facts that decide which duty applies to it - the State, the HORECA sector, the sales area, take-away beverages and ready-prepared food, refill. Append-only; a correction is a new row naming the row it replaces; one current row per operator and premises reference.';
COMMENT ON COLUMN distribution_sites.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN distribution_sites.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN distribution_sites.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN distribution_sites.operator_id IS 'Article 28(1): the economic operator that runs the premises (a final distributor in the sense of Articles 28, 32 and 33).';
COMMENT ON COLUMN distribution_sites.site_reference IS 'Not an Article item. The operator''s own reference of the premises (a shop code, an address). The statements of site_duty_statements name the premises by it.';
COMMENT ON COLUMN distribution_sites.country_code IS 'Articles 28, 32 and 33: the Member State where the premises is; the obligations are "on the territory of a Member State". ISO 3166-1 alpha-2 in capitals.';
COMMENT ON COLUMN distribution_sites.horeca_sector IS 'Article 32(1) and Article 33(1): whether the operator conducts its business activity at the premises "in the HORECA sector". NULL = not stated.';
COMMENT ON COLUMN distribution_sites.sales_area_m2 IS 'Article 28(5): the sales area of the premises in square metres; "more than 400 m 2" starts the endeavour to dedicate 10 % to refill stations. NULL = not stated, never 0.';
COMMENT ON COLUMN distribution_sites.makes_beverages_take_away IS 'Article 32(1), point (a), and Article 33(1): whether the premises makes available "hot or cold beverages in take-away packaging". NULL = not stated.';
COMMENT ON COLUMN distribution_sites.makes_ready_food_take_away IS 'Article 32(1), point (b), and Article 33(1): whether the premises makes available "ready-prepared food in take-away packaging". NULL = not stated.';
COMMENT ON COLUMN distribution_sites.offers_refill IS 'Article 28(1): whether the premises offers "the possibility to purchase products through refill". NULL = not stated.';
COMMENT ON COLUMN distribution_sites.stated_on IS 'Articles 28, 32 and 33: the date the operator stated the facts of the premises.';
COMMENT ON COLUMN distribution_sites.evidence_id IS 'Articles 28, 32 and 33: the stored file that documents the premises (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN distribution_sites.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same operator and premises. NULL for an original record.';
COMMENT ON COLUMN distribution_sites.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN distribution_sites.created_at IS 'Not an Article item. When the row was recorded.';

CREATE TABLE site_duty_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  site_reference text NOT NULL CHECK (length(btrim(site_reference)) BETWEEN 1 AND 200),
  duty_kind text NOT NULL CHECK (duty_kind IN ('art_28_1_refill_rules_informed', 'art_28_2_refill_station_information', 'art_28_2_refill_measuring_device', 'art_28_2_refill_price_excludes_container_weight', 'art_28_3_containers_not_free_of_charge', 'art_28_5_refill_area_endeavour', 'art_32_1_own_container_beverages', 'art_32_1_own_container_food', 'art_32_2_price_and_conditions', 'art_32_2_information_boards', 'art_33_1_reuse_option', 'art_33_2_information_boards', 'art_33_3_price_and_conditions', 'art_33_5_reuse_share_endeavour')),
  outcome text NOT NULL CHECK (outcome IN ('fulfilled', 'not_fulfilled', 'not_applicable')),
  rules_updated_on date CHECK (rules_updated_on IS NULL OR rules_updated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT site_duty_statements_not_applicable_only_for_containers CHECK (outcome <> 'not_applicable' OR duty_kind = 'art_28_3_containers_not_free_of_charge'),
  CONSTRAINT site_duty_statements_rules_date_only_for_refill_rules CHECK (rules_updated_on IS NULL OR duty_kind = 'art_28_1_refill_rules_informed'),
  CONSTRAINT site_duty_statements_identity UNIQUE (tenant_id, id, operator_id, site_reference, duty_kind),
  CONSTRAINT site_duty_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, site_reference, duty_kind) REFERENCES site_duty_statements (tenant_id, id, operator_id, site_reference, duty_kind),
  CONSTRAINT site_duty_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX site_duty_statements_one_original ON site_duty_statements (tenant_id, operator_id, site_reference, duty_kind) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX site_duty_statements_supersedes_once ON site_duty_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX site_duty_statements_by_subject ON site_duty_statements (tenant_id, operator_id, seq);

COMMENT ON TABLE site_duty_statements IS 'Articles 28, 32 and 33 and Annex VI, Part C: the operator''s statement, per premises and duty, that the duty is fulfilled, not fulfilled or (for the containers of Article 28(3) only) not applicable. The endeavour provisions (28(5), 33(5)) are recorded the same way and never produce a failure. Append-only; a correction is a new row naming the row it replaces; one current row per operator, premises and duty.';
COMMENT ON COLUMN site_duty_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN site_duty_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN site_duty_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN site_duty_statements.operator_id IS 'Articles 28, 32 and 33: the economic operator whose duty is stated.';
COMMENT ON COLUMN site_duty_statements.site_reference IS 'Not an Article item. The operator''s reference of the premises, as in distribution_sites; the API refuses a reference that names no premises of the operator.';
COMMENT ON COLUMN site_duty_statements.duty_kind IS 'Articles 28, 32 and 33 and Annex VI, Part C: the duty, named by article and paragraph; the words after the number are reminders, not the text.';
COMMENT ON COLUMN site_duty_statements.outcome IS 'Articles 28, 32 and 33: the operator''s statement; not_applicable is accepted for Article 28(3) only (no containers are offered at the refill station).';
COMMENT ON COLUMN site_duty_statements.rules_updated_on IS 'Article 28(1): the date the rules for refill were last updated ("regularly updated"). Only for the duty art_28_1_refill_rules_informed.';
COMMENT ON COLUMN site_duty_statements.stated_on IS 'Articles 28, 32 and 33: the date the operator stated the duty.';
COMMENT ON COLUMN site_duty_statements.evidence_id IS 'Articles 28, 32 and 33: the stored file that documents the statement (a photograph of the information board, the published rules). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN site_duty_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same operator, premises and duty. NULL for an original record.';
COMMENT ON COLUMN site_duty_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN site_duty_statements.created_at IS 'Not an Article item. When the row was recorded.';

-- Row-level security, forced, and the grants of an append-only register: SELECT and INSERT for the request-serving role.
DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['distribution_sites', 'site_duty_statements']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

-- The standing state of each register: the rows that no other row replaces.
CREATE VIEW distribution_sites_current WITH (security_invoker = true) AS
  SELECT r.* FROM distribution_sites r
   WHERE NOT EXISTS (SELECT 1 FROM distribution_sites s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

CREATE VIEW site_duty_statements_current WITH (security_invoker = true) AS
  SELECT r.* FROM site_duty_statements r
   WHERE NOT EXISTS (SELECT 1 FROM site_duty_statements s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON distribution_sites_current, site_duty_statements_current FROM PUBLIC;
GRANT SELECT ON distribution_sites_current, site_duty_statements_current TO openppwr_app;

-- The audit actions the routes write; an action that is not registered rolls the whole write back.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('operator.distribution_site_recorded', 'openppwr_app'),
  ('operator.distribution_site_corrected', 'openppwr_app'),
  ('operator.site_duty_statement_recorded', 'openppwr_app'),
  ('operator.site_duty_statement_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_tables text[] := ARRAY['distribution_sites', 'site_duty_statements'];
  v_views text[] := ARRAY['distribution_sites_current', 'site_duty_statements_current'];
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

  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern IN ('operator.distribution_site_recorded', 'operator.distribution_site_corrected', 'operator.site_duty_statement_recorded', 'operator.site_duty_statement_corrected')) <> 4 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
