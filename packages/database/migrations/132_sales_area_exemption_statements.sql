-- SPDX-License-Identifier: Apache-2.0
-- 132 - Article 29(11): the facts behind the exemptions a Member State may give to a final distributor for a sales area.
-- Text read from the official source (publications.europa.eu/resource/celex/32025R0040). The tables hold what a person states. No rule reads them,
-- no threshold is applied to them, and the assessor and the verifier have no privilege on them.
-- Append-only: a correction is a new row that names the row it replaces; openppwr_app holds SELECT and INSERT only.

BEGIN;

CREATE TABLE sales_area_exemption_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  sales_area_reference text NOT NULL CHECK (length(btrim(sales_area_reference)) BETWEEN 1 AND 128),
  on_island boolean,
  island_population integer CHECK (island_population IS NULL OR island_population >= 0),
  municipality_population_density numeric(10,2) CHECK (municipality_population_density IS NULL OR municipality_population_density >= 0),
  in_population_centre_over_5000 boolean,
  exempted_by_member_state boolean,
  exemption_reference text CHECK (exemption_reference IS NULL OR length(btrim(exemption_reference)) BETWEEN 1 AND 300),
  reusable_beverages_sold boolean,
  take_back_arranged boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT sales_area_exemption_island_applies CHECK (island_population IS NULL OR on_island IS TRUE),
  CONSTRAINT sales_area_exemption_exemption_reference_applies CHECK (exemption_reference IS NULL OR exempted_by_member_state IS TRUE),
  CONSTRAINT sales_area_exemption_reusable_applies CHECK (reusable_beverages_sold IS NULL OR exempted_by_member_state IS TRUE),
  CONSTRAINT sales_area_exemption_take_back_applies CHECK (take_back_arranged IS NULL OR reusable_beverages_sold IS TRUE),
  CONSTRAINT sales_area_exemption_identity UNIQUE (tenant_id, id, operator_id, country_code, calendar_year, sales_area_reference),
  CONSTRAINT sales_area_exemption_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code, calendar_year, sales_area_reference) REFERENCES sales_area_exemption_statements (tenant_id, id, operator_id, country_code, calendar_year, sales_area_reference),
  CONSTRAINT sales_area_exemption_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX sales_area_exemption_one_original ON sales_area_exemption_statements (tenant_id, operator_id, country_code, calendar_year, sales_area_reference) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX sales_area_exemption_supersedes_once ON sales_area_exemption_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX sales_area_exemption_by_subject ON sales_area_exemption_statements (tenant_id, operator_id, seq);

COMMENT ON TABLE sales_area_exemption_statements IS 'Article 29(11): per final distributor, Member State, calendar year and sales area, the facts about the location, the exemption as the Member State granted it, and the take-back of the third subparagraph. The product compares no figure with the limits of the text and decides no exemption. Append-only.';
COMMENT ON COLUMN sales_area_exemption_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN sales_area_exemption_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN sales_area_exemption_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN sales_area_exemption_statements.operator_id IS 'Article 29(11): the final distributor.';
COMMENT ON COLUMN sales_area_exemption_statements.country_code IS 'Article 29(11): the Member State.';
COMMENT ON COLUMN sales_area_exemption_statements.calendar_year IS 'Article 29(17): the calendar year.';
COMMENT ON COLUMN sales_area_exemption_statements.sales_area_reference IS 'Not an Article item. The reference under which the operator keeps this sales area.';
COMMENT ON COLUMN sales_area_exemption_statements.on_island IS 'Article 29(11), first subparagraph: whether the sales area is located on an island.';
COMMENT ON COLUMN sales_area_exemption_statements.island_population IS 'Article 29(11), first subparagraph: the population of that island.';
COMMENT ON COLUMN sales_area_exemption_statements.municipality_population_density IS 'Article 29(11), second subparagraph: inhabitants per square kilometre of the municipality.';
COMMENT ON COLUMN sales_area_exemption_statements.in_population_centre_over_5000 IS 'Article 29(11), second subparagraph: whether the sales area is in a population centre with more than 5 000 inhabitants.';
COMMENT ON COLUMN sales_area_exemption_statements.exempted_by_member_state IS 'Article 29(11): whether the Member State exempts the final distributor for this sales area.';
COMMENT ON COLUMN sales_area_exemption_statements.exemption_reference IS 'Not an Article item. The national act or decision that gives the exemption.';
COMMENT ON COLUMN sales_area_exemption_statements.reusable_beverages_sold IS 'Article 29(11), third subparagraph: whether the exempted distributor sells products of Article 29(6) in reusable packaging.';
COMMENT ON COLUMN sales_area_exemption_statements.take_back_arranged IS 'Article 29(11), third subparagraph: whether a take-back in accordance with Article 29(9) is arranged.';
COMMENT ON COLUMN sales_area_exemption_statements.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN sales_area_exemption_statements.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN sales_area_exemption_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN sales_area_exemption_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN sales_area_exemption_statements.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE sales_area_exemption_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_area_exemption_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_area_exemption_statements USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON sales_area_exemption_statements FROM PUBLIC;
GRANT SELECT, INSERT ON sales_area_exemption_statements TO openppwr_app;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('operator.sales_area_exemption_recorded', 'openppwr_app'),
  ('operator.sales_area_exemption_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['sales_area_exemption_statements'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = v_table::regclass) THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') THEN
      RAISE EXCEPTION 'openppwr_app must not change %: the records are append-only', v_table; END IF;
    IF has_table_privilege('openppwr_assessor', v_table, 'SELECT') OR has_table_privilege('openppwr_verifier', v_table, 'SELECT') THEN RAISE EXCEPTION 'no rule reads %; the assessor and the verifier must not', v_table; END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read %', v_table; END IF;
  END LOOP;
END
$assert$;

COMMIT;
