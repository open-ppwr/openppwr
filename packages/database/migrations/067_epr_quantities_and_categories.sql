-- SPDX-License-Identifier: Apache-2.0
-- 067 - Extended producer responsibility, part 1: the Annex II category of a packaging, and the quantities placed on a
-- market per packaging, Member State and period
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040,
-- Official Journal L, 2025/40, 22.1.2025, English):
--
--   Article 44(7)    "The producer or [...] authorised representative for the extended producer responsibility or the
--                    producer responsibility organisation [...] shall submit the information set out in Part B, point 1, of
--                    Annex IX to the competent authority responsible for the register, by 1 June for each full preceding
--                    calendar year."
--   Annex IX, Part B, point 1(c)   "quantities by weight of packaging categories as set out in Table 1 of Annex II that the
--                    producer makes available on the territory of the Member State for the first time or that the producer
--                    unpacks without being an end user".
--   Article 44(8)    a producer whose quantity is "less than 10 tonnes during one calendar year" reports under Part B,
--                    point 2 (seven materials); a Member State may set a lower threshold for a specific calendar year.
--   Annex II, Table 1  the 22 categories (number, predominant material, packaging type).
--   Article 44(14)   the implementing act that fixes the format, the granularity and the packaging types and material
--                    categories. NOT ADOPTED as of 2026-12-22: this is a working format; national registers remain separate.
--
-- What is stored, and what is not:
--
--   * `packaging_epr_categories`: the category of Table 1 of Annex II that the operator assigns to a packaging. A number
--     from 1 to 22. A packaging without a row has no category stated, which is not a category.
--   * `packaging_market_quantities`: how many units of one packaging were made available in one Member State in one period.
--     The unit is `piece` (a count) or `kg` (a net mass already known, for instance from a producer responsibility
--     organisation invoice). The mass per material is computed from the approved bill of materials by a pure function and
--     is never stored: a stored mass would go stale the moment the bill of materials changes.
--   * A period lies within one calendar year (the reports are annual) and two standing rows of the same packaging and
--     State never share a day: a correction REPLACES a row, an overlapping addition would count the same units twice. The
--     service refuses the overlap with a code of its own; the trigger below is the backstop.
--   * Append-only. A correction is a new row naming the row it replaces (`supersedes_id`), as in 056-061.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. The category of Annex II, Table 1.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_epr_categories (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  annex_ii_category smallint NOT NULL CHECK (annex_ii_category BETWEEN 1 AND 22),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_epr_categories_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT packaging_epr_categories_supersedes_same_packaging
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES packaging_epr_categories (tenant_id, id, packaging_id),
  CONSTRAINT packaging_epr_categories_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_epr_categories_one_original ON packaging_epr_categories (tenant_id, packaging_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_epr_categories_supersedes_once ON packaging_epr_categories (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_epr_categories_by_packaging ON packaging_epr_categories (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_epr_categories IS 'Annex II, Table 1 and Annex IX, Part B, point 1(c): the packaging category an operator assigns to one packaging, the basis of the annual quantities by category. Append-only; a correction is a new row naming the row it replaces. No row means no category stated, which is not a category.';
COMMENT ON COLUMN packaging_epr_categories.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_epr_categories.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_epr_categories.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_epr_categories.packaging_id IS 'Annex IX, Part B, point 1(c): the packaging that is assigned to a category.';
COMMENT ON COLUMN packaging_epr_categories.annex_ii_category IS 'Annex II, Table 1: the "Category No", 1 to 22. The operator states it; it is not derived from the materials. The categories may be changed by the delegated acts under Article 6(4).';
COMMENT ON COLUMN packaging_epr_categories.evidence_id IS 'Annex II, Table 1: the stored file that documents the assignment (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN packaging_epr_categories.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging. NULL for an original record.';
COMMENT ON COLUMN packaging_epr_categories.recorded_by IS 'Not an Article item. Identity that recorded the category.';
COMMENT ON COLUMN packaging_epr_categories.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. The quantities.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_market_quantities (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  period_start date NOT NULL CHECK (period_start BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  period_end date NOT NULL CHECK (period_end BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  -- A zero is a statement ("none were made available"); a missing quantity is no row at all.
  quantity numeric(18,3) NOT NULL CHECK (quantity >= 0),
  quantity_unit text NOT NULL CHECK (quantity_unit IN ('piece', 'kg')),
  source text NOT NULL CHECK (source IN ('erp_extract', 'sales_records', 'supplier_statement', 'customs_declaration', 'pro_invoice', 'estimate', 'other_recorded')),
  source_reference text CHECK (source_reference IS NULL OR length(btrim(source_reference)) BETWEEN 1 AND 500),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_market_quantities_period_ordered CHECK (period_end >= period_start),
  -- The reports are annual, so a period never straddles two reporting years.
  CONSTRAINT packaging_market_quantities_one_calendar_year CHECK (extract(year FROM period_start) = extract(year FROM period_end)),
  CONSTRAINT packaging_market_quantities_identity UNIQUE (tenant_id, id, packaging_id, country_code),
  CONSTRAINT packaging_market_quantities_supersedes_same_market
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id, country_code)
    REFERENCES packaging_market_quantities (tenant_id, id, packaging_id, country_code),
  CONSTRAINT packaging_market_quantities_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_market_quantities_supersedes_once ON packaging_market_quantities (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_market_quantities_by_packaging ON packaging_market_quantities (tenant_id, packaging_id, country_code, period_start);
CREATE INDEX packaging_market_quantities_by_year ON packaging_market_quantities (tenant_id, country_code, period_start);

COMMENT ON TABLE packaging_market_quantities IS 'Article 44(7), 44(8) and Annex IX, Part B: the quantity of one packaging that was made available in one Member State in one period, the input of the annual quantities by weight. The mass per material and category is computed from the approved bill of materials and is not stored. Append-only; a correction is a new row naming the row it replaces. Two standing rows of the same packaging and State never share a day. No row means no quantity stated, which is not zero.';
COMMENT ON COLUMN packaging_market_quantities.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_market_quantities.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_market_quantities.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_market_quantities.packaging_id IS 'Annex IX, Part B, point 1(c): the packaging whose quantity is stated.';
COMMENT ON COLUMN packaging_market_quantities.country_code IS 'Article 44(2) and Annex IX, Part B: the Member State "on the territory" of which the packaging was made available (ISO 3166-1 alpha-2, shape checked only).';
COMMENT ON COLUMN packaging_market_quantities.period_start IS 'Article 44(7): the first day of the period; the report covers "each full preceding calendar year" and Article 44(9) allows a Member State to require quarters. Within one calendar year.';
COMMENT ON COLUMN packaging_market_quantities.period_end IS 'Article 44(7): the last day of the period, inclusive. In the same calendar year as period_start.';
COMMENT ON COLUMN packaging_market_quantities.quantity IS 'Annex IX, Part B, point 1(c): the quantity made available in the period, in the unit of quantity_unit. 0 is a statement; an unstated quantity is no row.';
COMMENT ON COLUMN packaging_market_quantities.quantity_unit IS 'Annex IX, Part B, point 1(c): piece = a number of packaging units, multiplied by the mass of the approved bill of materials; kg = a net mass, split over the materials by the shares of the bill of materials. The Annex asks for quantities "by weight".';
COMMENT ON COLUMN packaging_market_quantities.source IS 'Article 56(8): where the figure comes from (the Member State may demand "accurate and reliable data"): erp_extract, sales_records, supplier_statement, customs_declaration, pro_invoice, estimate or other_recorded. An estimate is flagged in every statement that uses it.';
COMMENT ON COLUMN packaging_market_quantities.source_reference IS 'Article 56(8): a pointer to the document or system the figure comes from. Free text stated by the operator. NULL = not stated.';
COMMENT ON COLUMN packaging_market_quantities.evidence_id IS 'Article 44(7): the stored file that documents the figure; a Member State may require the information to be "audited and certified by independent auditors". Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN packaging_market_quantities.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and the same State; the period and the quantity may change. NULL for an original record.';
COMMENT ON COLUMN packaging_market_quantities.recorded_by IS 'Not an Article item. Identity that recorded the quantity.';
COMMENT ON COLUMN packaging_market_quantities.created_at IS 'Not an Article item. When the row was recorded.';

-- Two standing rows of the same packaging and State never share a day. Not SECURITY DEFINER: it runs with the caller's
-- rights, so row-level security applies to the read. The advisory lock serialises two concurrent writers of one pair;
-- the service takes the same lock (same key) before its own check, so the refusal it gives is the one a person reads.
CREATE FUNCTION packaging_market_quantities_no_overlap() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || ':' || NEW.packaging_id || ':' || NEW.country_code, 0));
  IF EXISTS (
    SELECT 1 FROM packaging_market_quantities o
     WHERE o.tenant_id = NEW.tenant_id AND o.packaging_id = NEW.packaging_id AND o.country_code = NEW.country_code
       AND o.id IS DISTINCT FROM NEW.supersedes_id
       AND o.period_start <= NEW.period_end AND NEW.period_start <= o.period_end
       AND NOT EXISTS (SELECT 1 FROM packaging_market_quantities s WHERE s.tenant_id = o.tenant_id AND s.supersedes_id = o.id)
  ) THEN
    RAISE EXCEPTION 'the period of this quantity overlaps a standing quantity of the same packaging and Member State; correct that row instead'
      USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER packaging_market_quantities_no_overlap BEFORE INSERT ON packaging_market_quantities
  FOR EACH ROW EXECUTE FUNCTION packaging_market_quantities_no_overlap();

-- ---------------------------------------------------------------------------------------------------------
-- 3. Row-level security and grants.
-- ---------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_epr_categories', 'packaging_market_quantities']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Reading what still stands.
-- ---------------------------------------------------------------------------------------------------------

CREATE VIEW packaging_epr_categories_current WITH (security_invoker = true) AS
  SELECT c.* FROM packaging_epr_categories c
   WHERE NOT EXISTS (SELECT 1 FROM packaging_epr_categories s WHERE s.tenant_id = c.tenant_id AND s.supersedes_id = c.id);

CREATE VIEW packaging_market_quantities_current WITH (security_invoker = true) AS
  SELECT q.* FROM packaging_market_quantities q
   WHERE NOT EXISTS (SELECT 1 FROM packaging_market_quantities s WHERE s.tenant_id = q.tenant_id AND s.supersedes_id = q.id);

COMMENT ON VIEW packaging_epr_categories_current IS 'Annex II categories not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW packaging_market_quantities_current IS 'Quantities not replaced by a correction. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON packaging_epr_categories_current, packaging_market_quantities_current FROM PUBLIC;
GRANT SELECT ON packaging_epr_categories_current, packaging_market_quantities_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 5. Audit actions.
-- ---------------------------------------------------------------------------------------------------------

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.epr_category_recorded', 'openppwr_app'),
  ('packaging.epr_category_corrected', 'openppwr_app'),
  ('packaging.epr_quantity_recorded', 'openppwr_app'),
  ('packaging.epr_quantity_corrected', 'openppwr_app'),
  ('packaging.epr_quantity_import_completed', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------
-- 6. Assertions.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_index integer;
  v_tables text[] := ARRAY['packaging_epr_categories', 'packaging_market_quantities'];
  v_views text[] := ARRAY['packaging_epr_categories_current', 'packaging_market_quantities_current'];
  v_once text[] := ARRAY['packaging_epr_categories_supersedes_once', 'packaging_market_quantities_supersedes_once'];
  v_supersede_fks text[] := ARRAY['packaging_epr_categories_supersedes_same_packaging', 'packaging_market_quantities_supersedes_same_market'];
  v_supersede_widths integer[] := ARRAY[3, 4];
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
  END LOOP;

  FOR v_index IN 1 .. cardinality(v_once)
  LOOP
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_once[v_index]
       AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "replace only once" index % is missing or is not unique and partial', v_once[v_index];
    END IF;
    SELECT count(*) INTO v_count FROM pg_constraint
     WHERE conname = v_supersede_fks[v_index] AND contype = 'f' AND cardinality(conkey) = v_supersede_widths[v_index];
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the supersede foreign key % is missing or does not cover % columns', v_supersede_fks[v_index], v_supersede_widths[v_index];
    END IF;
  END LOOP;

  SELECT count(*) INTO v_count FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'packaging_epr_categories_one_original'
     AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the "one original category per packaging" index is missing or is not unique and partial';
  END IF;

  FOREACH v_name IN ARRAY v_views
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_name::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '% is not security_invoker: it would bypass row-level security', v_name;
    END IF;
    IF has_table_privilege('public', v_name, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_name;
    END IF;
  END LOOP;

  -- Every reference into `packaging` cascades, otherwise the demonstration reset (046) fails.
  SELECT string_agg(DISTINCT c.conname, ', ') INTO v_problem
    FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conrelid = ANY (ARRAY['packaging_epr_categories'::regclass, 'packaging_market_quantities'::regclass])
     AND c.confrelid = 'packaging'::regclass AND c.confdeltype <> 'c';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference packaging without cascade: %', v_problem;
  END IF;

  -- The overlap trigger exists and fires before insert, for each row.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'packaging_market_quantities'::regclass
                  AND t.tgname = 'packaging_market_quantities_no_overlap' AND NOT t.tgisinternal
                  AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4) THEN
    RAISE EXCEPTION 'the BEFORE INSERT FOR EACH ROW overlap trigger of packaging_market_quantities is missing';
  END IF;

  -- The category is one of the 22 of Annex II, Table 1 and nothing else.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'packaging_epr_categories'::regclass AND contype = 'c'
                  AND pg_get_constraintdef(oid) LIKE '%annex_ii_category >= 1%' AND pg_get_constraintdef(oid) LIKE '%annex_ii_category <= 22%') THEN
    RAISE EXCEPTION 'the category is not limited to 1..22';
  END IF;

  IF (SELECT count(*) FROM audit_action_registry
       WHERE allowed_principal = 'openppwr_app'
         AND action_pattern IN ('packaging.epr_category_recorded', 'packaging.epr_category_corrected', 'packaging.epr_quantity_recorded',
                                'packaging.epr_quantity_corrected', 'packaging.epr_quantity_import_completed')) <> 5 THEN
    RAISE EXCEPTION 'the five audit actions of migration 067 are not all registered for openppwr_app';
  END IF;
END
$assert$;

COMMIT;
