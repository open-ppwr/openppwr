-- SPDX-License-Identifier: Apache-2.0
-- 122 - Article 6(10): what the competent authority decided about the innovative status of a packaging, a refusal included.

BEGIN;

CREATE TABLE innovative_packaging_authority_decisions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  decision text NOT NULL CHECK (decision IN ('considered_innovative', 'considered_not_innovative', 'no_decision_received')),
  decided_on date CHECK (decided_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT innovative_packaging_authority_decisions_date CHECK ((decision = 'no_decision_received') = (decided_on IS NULL)),
  CONSTRAINT innovative_packaging_authority_decisions_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT innovative_packaging_authority_decisions_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES innovative_packaging_authority_decisions (tenant_id, id, packaging_id),
  CONSTRAINT innovative_packaging_authority_decisions_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX innovative_packaging_authority_decisions_one_original ON innovative_packaging_authority_decisions (tenant_id, packaging_id, country_code) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX innovative_packaging_authority_decisions_supersedes_once ON innovative_packaging_authority_decisions (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX innovative_packaging_authority_decisions_by_packaging ON innovative_packaging_authority_decisions (tenant_id, packaging_id, seq);

COMMENT ON TABLE innovative_packaging_authority_decisions IS 'Article 6(10): the decision of the competent authority of one Member State on whether a packaging is innovative packaging, or the statement that none was received. Append-only; a change is a new row.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.country_code IS 'Article 6(10): the Member State of the competent authority.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.decision IS 'Article 6(10): whether the authority considers the packaging innovative, considers it not innovative, or no decision was received.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.decided_on IS 'Article 6(10): the date of the decision; NULL when none was received.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same packaging. NULL for an original record.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN innovative_packaging_authority_decisions.created_at IS 'Not an Article item. When the row was recorded.';

CREATE VIEW innovative_packaging_authority_decisions_current WITH (security_invoker = true) AS
  SELECT r.* FROM innovative_packaging_authority_decisions r
   WHERE NOT EXISTS (SELECT 1 FROM innovative_packaging_authority_decisions s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

ALTER TABLE innovative_packaging_authority_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE innovative_packaging_authority_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON innovative_packaging_authority_decisions USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
-- The assessor and the verifier read the register only inside a job of the tenant, as every other input of an assessment (114, 115).
CREATE POLICY assessor_reads_need_job ON innovative_packaging_authority_decisions AS RESTRICTIVE FOR SELECT TO openppwr_assessor USING (tenant_id = (SELECT openppwr_assessor_job_tenant()));
CREATE POLICY verifier_reads_need_job ON innovative_packaging_authority_decisions AS RESTRICTIVE FOR SELECT TO openppwr_verifier USING (tenant_id = (SELECT openppwr_verifier_job_tenant()));
CREATE TRIGGER track_assessment_input_change AFTER INSERT OR UPDATE OR DELETE ON innovative_packaging_authority_decisions FOR EACH ROW EXECUTE FUNCTION track_assessment_input_change();
REVOKE ALL ON innovative_packaging_authority_decisions, innovative_packaging_authority_decisions_current FROM PUBLIC;
GRANT SELECT, INSERT ON innovative_packaging_authority_decisions TO openppwr_app;
GRANT SELECT ON innovative_packaging_authority_decisions_current TO openppwr_app;
GRANT SELECT ON innovative_packaging_authority_decisions, innovative_packaging_authority_decisions_current TO openppwr_assessor, openppwr_verifier;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.innovative_decision_recorded', 'openppwr_app'),
  ('packaging.innovative_decision_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_flags record;
BEGIN
  SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = 'innovative_packaging_authority_decisions'::regclass;
  IF NOT v_flags.enabled OR NOT v_flags.forced THEN RAISE EXCEPTION 'row-level security is not enabled and forced on innovative_packaging_authority_decisions'; END IF;
  IF has_table_privilege('openppwr_app', 'innovative_packaging_authority_decisions', 'UPDATE') OR has_table_privilege('openppwr_app', 'innovative_packaging_authority_decisions', 'DELETE')
     OR has_table_privilege('openppwr_app', 'innovative_packaging_authority_decisions', 'TRUNCATE') THEN RAISE EXCEPTION 'openppwr_app must not change innovative_packaging_authority_decisions: the records are append-only'; END IF;
  IF has_table_privilege('openppwr_assessor', 'innovative_packaging_authority_decisions', 'INSERT') OR has_table_privilege('openppwr_verifier', 'innovative_packaging_authority_decisions', 'INSERT') THEN
     RAISE EXCEPTION 'the assessor and the verifier must not write innovative_packaging_authority_decisions'; END IF;
  IF has_table_privilege('public', 'innovative_packaging_authority_decisions', 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read innovative_packaging_authority_decisions'; END IF;
END
$assert$;

COMMIT;
