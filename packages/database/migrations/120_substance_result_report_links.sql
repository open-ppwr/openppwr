-- SPDX-License-Identifier: Apache-2.0
-- 120 - Article 5(6): which test report of the technical documentation (Annex VII point 2(f)) a heavy-metal or PFAS result comes from.
-- The report is named by its reference in the technical documentation; the link does not pin one version of the documentation.

BEGIN;

CREATE TABLE substance_result_report_links (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  result_kind text NOT NULL CHECK (result_kind IN ('heavy_metal', 'pfas')),
  result_id uuid NOT NULL,
  report_reference text NOT NULL CHECK (length(btrim(report_reference)) BETWEEN 1 AND 500),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT substance_result_report_links_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT substance_result_report_links_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES substance_result_report_links (tenant_id, id, packaging_id),
  CONSTRAINT substance_result_report_links_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX substance_result_report_links_one_original ON substance_result_report_links (tenant_id, packaging_id, result_kind, result_id) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX substance_result_report_links_supersedes_once ON substance_result_report_links (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX substance_result_report_links_by_packaging ON substance_result_report_links (tenant_id, packaging_id, seq);

COMMENT ON TABLE substance_result_report_links IS 'Article 5(6): compliance with paragraphs 4 and 5 is demonstrated in the technical documentation. One row per substance result, naming the test report of Annex VII point 2(f) it comes from. Append-only; a correction is a new row.';
COMMENT ON COLUMN substance_result_report_links.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN substance_result_report_links.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN substance_result_report_links.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN substance_result_report_links.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN substance_result_report_links.result_kind IS 'Article 5(4) and 5(5): whether the result is a heavy-metal result or a PFAS result.';
COMMENT ON COLUMN substance_result_report_links.result_id IS 'Article 5(4) and 5(5): identifier of the result, in packaging_heavy_metal_results or packaging_pfas_results according to result_kind.';
COMMENT ON COLUMN substance_result_report_links.report_reference IS 'Annex VII point 2(f): the reference of the test report as listed in the technical documentation.';
COMMENT ON COLUMN substance_result_report_links.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN substance_result_report_links.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same packaging. NULL for an original record.';
COMMENT ON COLUMN substance_result_report_links.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN substance_result_report_links.created_at IS 'Not an Article item. When the row was recorded.';

CREATE VIEW substance_result_report_links_current WITH (security_invoker = true) AS
  SELECT r.* FROM substance_result_report_links r
   WHERE NOT EXISTS (SELECT 1 FROM substance_result_report_links s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

ALTER TABLE substance_result_report_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE substance_result_report_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON substance_result_report_links USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
-- The assessor and the verifier read the register only inside a job of the tenant, as every other input of an assessment (114, 115).
CREATE POLICY assessor_reads_need_job ON substance_result_report_links AS RESTRICTIVE FOR SELECT TO openppwr_assessor USING (tenant_id = (SELECT openppwr_assessor_job_tenant()));
CREATE POLICY verifier_reads_need_job ON substance_result_report_links AS RESTRICTIVE FOR SELECT TO openppwr_verifier USING (tenant_id = (SELECT openppwr_verifier_job_tenant()));
CREATE TRIGGER track_assessment_input_change AFTER INSERT OR UPDATE OR DELETE ON substance_result_report_links FOR EACH ROW EXECUTE FUNCTION track_assessment_input_change();
REVOKE ALL ON substance_result_report_links, substance_result_report_links_current FROM PUBLIC;
GRANT SELECT, INSERT ON substance_result_report_links TO openppwr_app;
GRANT SELECT ON substance_result_report_links_current TO openppwr_app;
GRANT SELECT ON substance_result_report_links, substance_result_report_links_current TO openppwr_assessor, openppwr_verifier;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.substance_report_link_recorded', 'openppwr_app'),
  ('packaging.substance_report_link_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_flags record;
BEGIN
  SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = 'substance_result_report_links'::regclass;
  IF NOT v_flags.enabled OR NOT v_flags.forced THEN RAISE EXCEPTION 'row-level security is not enabled and forced on substance_result_report_links'; END IF;
  IF has_table_privilege('openppwr_app', 'substance_result_report_links', 'UPDATE') OR has_table_privilege('openppwr_app', 'substance_result_report_links', 'DELETE')
     OR has_table_privilege('openppwr_app', 'substance_result_report_links', 'TRUNCATE') THEN RAISE EXCEPTION 'openppwr_app must not change substance_result_report_links: the records are append-only'; END IF;
  IF has_table_privilege('openppwr_assessor', 'substance_result_report_links', 'INSERT') OR has_table_privilege('openppwr_verifier', 'substance_result_report_links', 'INSERT') THEN
     RAISE EXCEPTION 'the assessor and the verifier must not write substance_result_report_links'; END IF;
  IF has_table_privilege('public', 'substance_result_report_links', 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read substance_result_report_links'; END IF;
END
$assert$;

COMMIT;
