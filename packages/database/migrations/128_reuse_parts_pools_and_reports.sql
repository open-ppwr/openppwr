-- SPDX-License-Identifier: Apache-2.0
-- 128 - Articles 29(6), 29(7), 29(12) and 31(1): parts of the beverage sales, pools of final distributors and submitted re-use reports.
--
-- Text read from the official source (publications.europa.eu/resource/celex/32025R0040). The tables hold what a person states. No rule reads them,
-- no threshold and no method of an act that is not adopted is applied to them, and the assessor and the verifier have no privilege on them.
-- Append-only: a correction is a new row that names the row it replaces; openppwr_app holds SELECT and INSERT only.

BEGIN;

CREATE TABLE beverage_sales_part_annual (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  part text NOT NULL CHECK (part IN ('art_29_7_a', 'art_29_7_b', 'art_29_7_c', 'art_29_7_d', 'art_29_7_e', 'own_brand')),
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
  CONSTRAINT beverage_sales_part_annual_identity UNIQUE (tenant_id, id, operator_id, country_code, calendar_year, part, measure),
  CONSTRAINT beverage_sales_part_annual_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code, calendar_year, part, measure) REFERENCES beverage_sales_part_annual (tenant_id, id, operator_id, country_code, calendar_year, part, measure),
  CONSTRAINT beverage_sales_part_annual_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX beverage_sales_part_annual_one_original ON beverage_sales_part_annual (tenant_id, operator_id, country_code, calendar_year, part, measure) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX beverage_sales_part_annual_supersedes_once ON beverage_sales_part_annual (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX beverage_sales_part_annual_by_subject ON beverage_sales_part_annual (tenant_id, operator_id, seq);

COMMENT ON TABLE beverage_sales_part_annual IS 'Article 29(6) third subparagraph and 29(7): the quantities of one final distributor, Member State and year that are of a category the targets do not apply to (29(7)(a) to (e)) or are manufactured under the own brand. Recorded on their own: the product neither adds them to nor subtracts them from beverage_sales_annual. Append-only.';
COMMENT ON COLUMN beverage_sales_part_annual.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN beverage_sales_part_annual.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN beverage_sales_part_annual.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN beverage_sales_part_annual.operator_id IS 'Article 29(6): the final distributor.';
COMMENT ON COLUMN beverage_sales_part_annual.country_code IS 'Article 29(6): the Member State.';
COMMENT ON COLUMN beverage_sales_part_annual.calendar_year IS 'Article 29(17): the calendar year.';
COMMENT ON COLUMN beverage_sales_part_annual.part IS 'Article 29(7)(a) to (e): the category the targets do not apply to; own_brand: products under the own brand of the final distributor (29(6)).';
COMMENT ON COLUMN beverage_sales_part_annual.measure IS 'Article 30(2): sales units or volume.';
COMMENT ON COLUMN beverage_sales_part_annual.reusable_in_system_quantity IS 'Article 30(2)(a): in reusable packaging within a re-use system.';
COMMENT ON COLUMN beverage_sales_part_annual.other_quantity IS 'Article 30(2)(b): in other packaging.';
COMMENT ON COLUMN beverage_sales_part_annual.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN beverage_sales_part_annual.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN beverage_sales_part_annual.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN beverage_sales_part_annual.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE beverage_sales_part_annual ENABLE ROW LEVEL SECURITY;
ALTER TABLE beverage_sales_part_annual FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON beverage_sales_part_annual USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON beverage_sales_part_annual FROM PUBLIC;
GRANT SELECT, INSERT ON beverage_sales_part_annual TO openppwr_app;

CREATE TABLE distributor_pools (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  pool_code text NOT NULL CHECK (length(btrim(pool_code)) BETWEEN 1 AND 64),
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  beverage_category text NOT NULL CHECK (length(btrim(beverage_category)) BETWEEN 1 AND 200),
  market_share_percent numeric(5,2) CHECK (market_share_percent IS NULL OR market_share_percent BETWEEN 0 AND 100),
  same_brand_name boolean,
  contact_point text CHECK (contact_point IS NULL OR length(btrim(contact_point)) BETWEEN 1 AND 500),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT distributor_pools_identity UNIQUE (tenant_id, id, operator_id, pool_code, country_code, calendar_year, beverage_category),
  CONSTRAINT distributor_pools_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, pool_code, country_code, calendar_year, beverage_category) REFERENCES distributor_pools (tenant_id, id, operator_id, pool_code, country_code, calendar_year, beverage_category),
  CONSTRAINT distributor_pools_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX distributor_pools_one_original ON distributor_pools (tenant_id, operator_id, pool_code, country_code, calendar_year, beverage_category) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX distributor_pools_supersedes_once ON distributor_pools (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX distributor_pools_by_subject ON distributor_pools (tenant_id, operator_id, seq);

COMMENT ON TABLE distributor_pools IS 'Article 29(12): a pool of final distributors, one row per beverage category, under its pool manager. The detailed conditions are for the delegated act; the share and the number of members are stated or counted and never compared. Append-only.';
COMMENT ON COLUMN distributor_pools.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN distributor_pools.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN distributor_pools.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN distributor_pools.operator_id IS 'Article 29(12), third subparagraph, point (b): the final distributor appointed as pool manager.';
COMMENT ON COLUMN distributor_pools.pool_code IS 'Not an Article item. The reference the pool manager gives the pool.';
COMMENT ON COLUMN distributor_pools.country_code IS 'Article 29(12): the Member State that allows the pool.';
COMMENT ON COLUMN distributor_pools.calendar_year IS 'Article 29(17): the calendar year.';
COMMENT ON COLUMN distributor_pools.beverage_category IS 'Article 29(12)(a) and (c): the beverage category, in the words of the operator; the text does not define the categories.';
COMMENT ON COLUMN distributor_pools.market_share_percent IS 'Article 29(12)(a): the market share of the pool in the beverage category, as stated.';
COMMENT ON COLUMN distributor_pools.same_brand_name IS 'Article 29(12), second subparagraph: whether the final distributors of the pool operate under the same brand name.';
COMMENT ON COLUMN distributor_pools.contact_point IS 'Article 29(12), third subparagraph, point (b): the contact point.';
COMMENT ON COLUMN distributor_pools.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN distributor_pools.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN distributor_pools.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN distributor_pools.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE distributor_pools ENABLE ROW LEVEL SECURITY;
ALTER TABLE distributor_pools FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON distributor_pools USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON distributor_pools FROM PUBLIC;
GRANT SELECT, INSERT ON distributor_pools TO openppwr_app;

CREATE TABLE distributor_pool_members (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  pool_code text NOT NULL CHECK (length(btrim(pool_code)) BETWEEN 1 AND 64),
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2000 AND 2100),
  member_operator_id uuid NOT NULL,
  included boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, member_operator_id) REFERENCES economic_operators (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT distributor_pool_members_identity UNIQUE (tenant_id, id, operator_id, pool_code, country_code, calendar_year, member_operator_id),
  CONSTRAINT distributor_pool_members_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, pool_code, country_code, calendar_year, member_operator_id) REFERENCES distributor_pool_members (tenant_id, id, operator_id, pool_code, country_code, calendar_year, member_operator_id),
  CONSTRAINT distributor_pool_members_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX distributor_pool_members_one_original ON distributor_pool_members (tenant_id, operator_id, pool_code, country_code, calendar_year, member_operator_id) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX distributor_pool_members_supersedes_once ON distributor_pool_members (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX distributor_pool_members_by_subject ON distributor_pool_members (tenant_id, operator_id, seq);

COMMENT ON TABLE distributor_pool_members IS 'Article 29(12), third subparagraph, point (a): the final distributors included in a pool. A member that left is corrected with included false. Append-only.';
COMMENT ON COLUMN distributor_pool_members.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN distributor_pool_members.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN distributor_pool_members.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN distributor_pool_members.operator_id IS 'Article 29(12), third subparagraph, point (b): the final distributor appointed as pool manager.';
COMMENT ON COLUMN distributor_pool_members.pool_code IS 'Not an Article item. The reference of the pool.';
COMMENT ON COLUMN distributor_pool_members.country_code IS 'Article 29(12): the Member State.';
COMMENT ON COLUMN distributor_pool_members.calendar_year IS 'Article 29(17): the calendar year.';
COMMENT ON COLUMN distributor_pool_members.member_operator_id IS 'Article 29(12), third subparagraph, point (a): a final distributor of the pool.';
COMMENT ON COLUMN distributor_pool_members.included IS 'Article 29(12)(a): whether the final distributor is included in the pool.';
COMMENT ON COLUMN distributor_pool_members.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN distributor_pool_members.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN distributor_pool_members.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN distributor_pool_members.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE distributor_pool_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE distributor_pool_members FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON distributor_pool_members USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON distributor_pool_members FROM PUBLIC;
GRANT SELECT, INSERT ON distributor_pool_members TO openppwr_app;

CREATE TABLE reuse_report_submissions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  reporting_year integer NOT NULL CHECK (reporting_year BETWEEN 2000 AND 2100),
  submission_state text NOT NULL CHECK (submission_state IN ('submitted', 'not_submitted')),
  submitted_on date CHECK (submitted_on IS NULL OR submitted_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  competent_authority text CHECK (competent_authority IS NULL OR length(btrim(competent_authority)) BETWEEN 1 AND 300),
  submission_reference text CHECK (submission_reference IS NULL OR length(btrim(submission_reference)) BETWEEN 1 AND 128),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT reuse_report_submissions_state CHECK ((submission_state = 'submitted' AND submitted_on IS NOT NULL AND submitted_on >= make_date(reporting_year + 1, 1, 1)) OR (submission_state = 'not_submitted' AND submitted_on IS NULL)),
  CONSTRAINT reuse_report_submissions_identity UNIQUE (tenant_id, id, operator_id, country_code, reporting_year),
  CONSTRAINT reuse_report_submissions_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code, reporting_year) REFERENCES reuse_report_submissions (tenant_id, id, operator_id, country_code, reporting_year),
  CONSTRAINT reuse_report_submissions_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX reuse_report_submissions_one_original ON reuse_report_submissions (tenant_id, operator_id, country_code, reporting_year) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX reuse_report_submissions_supersedes_once ON reuse_report_submissions (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX reuse_report_submissions_by_subject ON reuse_report_submissions (tenant_id, operator_id, seq);

COMMENT ON TABLE reuse_report_submissions IS 'Article 31(1) and (2): whether the report on the re-use targets of a Member State and calendar year was submitted, when and to which competent authority. The format is set by the competent authority (31(4)). Append-only.';
COMMENT ON COLUMN reuse_report_submissions.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN reuse_report_submissions.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN reuse_report_submissions.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN reuse_report_submissions.operator_id IS 'Article 31(1): the economic operator that reports.';
COMMENT ON COLUMN reuse_report_submissions.country_code IS 'Article 31(1): the Member State of the competent authority.';
COMMENT ON COLUMN reuse_report_submissions.reporting_year IS 'Article 31(2) and (3): the reporting year.';
COMMENT ON COLUMN reuse_report_submissions.submission_state IS 'Article 31(1): whether the report was submitted.';
COMMENT ON COLUMN reuse_report_submissions.submitted_on IS 'Article 31(2): the day of submission.';
COMMENT ON COLUMN reuse_report_submissions.competent_authority IS 'Article 31(1): the competent authority of Article 40.';
COMMENT ON COLUMN reuse_report_submissions.submission_reference IS 'Not an Article item. The reference of the submission.';
COMMENT ON COLUMN reuse_report_submissions.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN reuse_report_submissions.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN reuse_report_submissions.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN reuse_report_submissions.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE reuse_report_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE reuse_report_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reuse_report_submissions USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON reuse_report_submissions FROM PUBLIC;
GRANT SELECT, INSERT ON reuse_report_submissions TO openppwr_app;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('operator.beverage_sales_part_recorded', 'openppwr_app'),
  ('operator.beverage_sales_part_corrected', 'openppwr_app'),
  ('operator.distributor_pool_recorded', 'openppwr_app'),
  ('operator.distributor_pool_corrected', 'openppwr_app'),
  ('operator.distributor_pool_member_recorded', 'openppwr_app'),
  ('operator.distributor_pool_member_corrected', 'openppwr_app'),
  ('operator.reuse_report_recorded', 'openppwr_app'),
  ('operator.reuse_report_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['beverage_sales_part_annual', 'distributor_pools', 'distributor_pool_members', 'reuse_report_submissions'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = v_table::regclass) THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') THEN
      RAISE EXCEPTION 'openppwr_app must not change %: the records are append-only', v_table; END IF;
    IF has_table_privilege('openppwr_assessor', v_table, 'SELECT') OR has_table_privilege('openppwr_verifier', v_table, 'SELECT') THEN RAISE EXCEPTION 'no rule reads %; the assessor and the verifier must not', v_table; END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read %', v_table; END IF;
  END LOOP;
END
$assert$;

COMMIT;
