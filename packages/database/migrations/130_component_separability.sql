-- SPDX-License-Identifier: Apache-2.0
-- 130 - Article 6(9), second subparagraph: whether an integrated component can become separated under mechanical stress.
-- Text read from the official source (publications.europa.eu/resource/celex/32025R0040). The tables hold what a person states. No rule reads them,
-- no threshold is applied to them, and the assessor and the verifier have no privilege on them.
-- Append-only: a correction is a new row that names the row it replaces; openppwr_app holds SELECT and INSERT only.

BEGIN;

CREATE TABLE packaging_component_separability_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  component_id text NOT NULL,
  separable_under_stress boolean NOT NULL,
  separable_in_transport boolean,
  separable_in_sorting boolean,
  separates_from_component_id text,
  basis_description text CHECK (basis_description IS NULL OR length(btrim(basis_description)) BETWEEN 1 AND 1000),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT component_separability_stages_apply CHECK (separable_under_stress OR (separable_in_transport IS NULL AND separable_in_sorting IS NULL AND separates_from_component_id IS NULL)),
  CONSTRAINT component_separability_some_stage CHECK (NOT (separable_under_stress AND separable_in_transport IS FALSE AND separable_in_sorting IS FALSE)),
  CONSTRAINT component_separability_other_component CHECK (separates_from_component_id IS NULL OR separates_from_component_id <> component_id),
  CONSTRAINT component_separability_identity UNIQUE (tenant_id, id, packaging_id, component_id),
  CONSTRAINT component_separability_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, component_id) REFERENCES packaging_component_separability_statements (tenant_id, id, packaging_id, component_id),
  CONSTRAINT component_separability_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX component_separability_one_original ON packaging_component_separability_statements (tenant_id, packaging_id, component_id) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX component_separability_supersedes_once ON packaging_component_separability_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX component_separability_by_subject ON packaging_component_separability_statements (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_component_separability_statements IS 'Article 6(9), second subparagraph: whether an integrated component of a packaging can become separated from the others as a result of mechanical stress during transportation or sorting. The assessment against design for recycling criteria waits for acts; nothing is judged and no component is reclassified. Append-only.';
COMMENT ON COLUMN packaging_component_separability_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_component_separability_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_component_separability_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_component_separability_statements.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN packaging_component_separability_statements.component_id IS 'Article 6(9): the component of a bill of materials of the packaging the statement is about.';
COMMENT ON COLUMN packaging_component_separability_statements.separable_under_stress IS 'Article 6(9): whether it can become separated as a result of mechanical stress.';
COMMENT ON COLUMN packaging_component_separability_statements.separable_in_transport IS 'Article 6(9): that this can happen during transportation.';
COMMENT ON COLUMN packaging_component_separability_statements.separable_in_sorting IS 'Article 6(9): that this can happen during sorting.';
COMMENT ON COLUMN packaging_component_separability_statements.separates_from_component_id IS 'Article 6(9): the other integrated component it can become separated from, when stated.';
COMMENT ON COLUMN packaging_component_separability_statements.basis_description IS 'Not an Article item. What the statement rests on.';
COMMENT ON COLUMN packaging_component_separability_statements.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN packaging_component_separability_statements.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN packaging_component_separability_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN packaging_component_separability_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_component_separability_statements.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE packaging_component_separability_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_component_separability_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_component_separability_statements USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON packaging_component_separability_statements FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_component_separability_statements TO openppwr_app;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.component_separability_recorded', 'openppwr_app'),
  ('packaging.component_separability_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_component_separability_statements'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = v_table::regclass) THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') THEN
      RAISE EXCEPTION 'openppwr_app must not change %: the records are append-only', v_table; END IF;
    IF has_table_privilege('openppwr_assessor', v_table, 'SELECT') OR has_table_privilege('openppwr_verifier', v_table, 'SELECT') THEN RAISE EXCEPTION 'no rule reads %; the assessor and the verifier must not', v_table; END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read %', v_table; END IF;
  END LOOP;
END
$assert$;

COMMIT;
