-- SPDX-License-Identifier: Apache-2.0
-- 123 - Article 12(8): the inventory of the labels, marks, symbols and inscriptions of a packaging.

BEGIN;

CREATE TABLE packaging_marks (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  mark_reference text NOT NULL CHECK (length(btrim(mark_reference)) BETWEEN 1 AND 128),
  mark_kind text NOT NULL CHECK (mark_kind IN ('label', 'mark', 'symbol', 'inscription')),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1000),
  concerns text NOT NULL CHECK (concerns IN ('sustainability_requirements', 'packaging_characteristics', 'waste_management_options', 'other')),
  present boolean NOT NULL,
  likely_to_mislead boolean,
  evidence_id uuid,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_marks_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT packaging_marks_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES packaging_marks (tenant_id, id, packaging_id),
  CONSTRAINT packaging_marks_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_marks_one_original ON packaging_marks (tenant_id, packaging_id, mark_reference) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_marks_supersedes_once ON packaging_marks (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_marks_by_packaging ON packaging_marks (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_marks IS 'Article 12(8): one label, mark, symbol or inscription on a packaging, as a person records it. A mark that is removed is corrected with present false. Append-only.';
COMMENT ON COLUMN packaging_marks.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_marks.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_marks.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_marks.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN packaging_marks.mark_reference IS 'Article 12(8): the reference under which the operator keeps this label, mark, symbol or inscription.';
COMMENT ON COLUMN packaging_marks.mark_kind IS 'Article 12(8): label, mark, symbol or inscription.';
COMMENT ON COLUMN packaging_marks.description IS 'Article 12(8): what it shows.';
COMMENT ON COLUMN packaging_marks.concerns IS 'Article 12(8): what it is about: the sustainability requirements, other packaging characteristics, the waste management options, or something else.';
COMMENT ON COLUMN packaging_marks.present IS 'Article 12(8): whether it is provided or displayed; false when it was removed.';
COMMENT ON COLUMN packaging_marks.likely_to_mislead IS 'Article 12(8): the judgement of the person on whether it is likely to mislead or confuse; NULL while not judged.';
COMMENT ON COLUMN packaging_marks.evidence_id IS 'Not an Article item. The stored file that documents the record; set to NULL when that file is deleted.';
COMMENT ON COLUMN packaging_marks.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN packaging_marks.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same packaging. NULL for an original record.';
COMMENT ON COLUMN packaging_marks.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_marks.created_at IS 'Not an Article item. When the row was recorded.';

CREATE VIEW packaging_marks_current WITH (security_invoker = true) AS
  SELECT r.* FROM packaging_marks r
   WHERE NOT EXISTS (SELECT 1 FROM packaging_marks s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

ALTER TABLE packaging_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_marks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_marks USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
-- The assessor and the verifier read the register only inside a job of the tenant, as every other input of an assessment (114, 115).
CREATE POLICY assessor_reads_need_job ON packaging_marks AS RESTRICTIVE FOR SELECT TO openppwr_assessor USING (tenant_id = (SELECT openppwr_assessor_job_tenant()));
CREATE POLICY verifier_reads_need_job ON packaging_marks AS RESTRICTIVE FOR SELECT TO openppwr_verifier USING (tenant_id = (SELECT openppwr_verifier_job_tenant()));
CREATE TRIGGER track_assessment_input_change AFTER INSERT OR UPDATE OR DELETE ON packaging_marks FOR EACH ROW EXECUTE FUNCTION track_assessment_input_change();
REVOKE ALL ON packaging_marks, packaging_marks_current FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_marks TO openppwr_app;
GRANT SELECT ON packaging_marks_current TO openppwr_app;
GRANT SELECT ON packaging_marks, packaging_marks_current TO openppwr_assessor, openppwr_verifier;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.mark_recorded', 'openppwr_app'),
  ('packaging.mark_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_flags record;
BEGIN
  SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = 'packaging_marks'::regclass;
  IF NOT v_flags.enabled OR NOT v_flags.forced THEN RAISE EXCEPTION 'row-level security is not enabled and forced on packaging_marks'; END IF;
  IF has_table_privilege('openppwr_app', 'packaging_marks', 'UPDATE') OR has_table_privilege('openppwr_app', 'packaging_marks', 'DELETE')
     OR has_table_privilege('openppwr_app', 'packaging_marks', 'TRUNCATE') THEN RAISE EXCEPTION 'openppwr_app must not change packaging_marks: the records are append-only'; END IF;
  IF has_table_privilege('openppwr_assessor', 'packaging_marks', 'INSERT') OR has_table_privilege('openppwr_verifier', 'packaging_marks', 'INSERT') THEN
     RAISE EXCEPTION 'the assessor and the verifier must not write packaging_marks'; END IF;
  IF has_table_privilege('public', 'packaging_marks', 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read packaging_marks'; END IF;
END
$assert$;

COMMIT;
