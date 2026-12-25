-- SPDX-License-Identifier: Apache-2.0
-- 126 - Annex II, Table 4 (Article 6(4)): what a packaging is made of, along the parameters the design for recycling criteria will be set on.
--
-- Text read from the official source (publications.europa.eu/resource/celex/32025R0040). The tables hold what a person states. No rule reads them,
-- no threshold and no method of an act that is not adopted is applied to them, and the assessor and the verifier have no privilege on them.
-- Append-only: a correction is a new row that names the row it replaces; openppwr_app holds SELECT and INSERT only.

BEGIN;

CREATE TABLE packaging_recycling_design_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  parameter text NOT NULL CHECK (parameter IN ('additives', 'labels', 'sleeves', 'closures_small_components', 'adhesives', 'colours', 'material_composition', 'barriers_coatings', 'inks_lacquers_printing_coding', 'product_residues_ease_of_emptying', 'ease_of_dismantling')),
  item_reference text NOT NULL CHECK (length(btrim(item_reference)) BETWEEN 1 AND 128),
  present boolean NOT NULL,
  component_id text,
  description text CHECK (description IS NULL OR length(btrim(description)) BETWEEN 1 AND 1000),
  material_description text CHECK (material_description IS NULL OR length(btrim(material_description)) BETWEEN 1 AND 300),
  adhesive_type text CHECK (adhesive_type IS NULL OR length(btrim(adhesive_type)) BETWEEN 1 AND 300),
  coverage_percent numeric(5,2) CHECK (coverage_percent IS NULL OR coverage_percent BETWEEN 0 AND 100),
  separable_by_end_user boolean,
  separable_in_processing boolean,
  firmly_attached boolean,
  washable_adhesive boolean,
  contains_substances_of_concern boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, component_id) REFERENCES components (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT design_parameters_material_description_applies CHECK (material_description IS NULL OR parameter IN ('labels', 'sleeves', 'closures_small_components', 'adhesives', 'material_composition', 'barriers_coatings')),
  CONSTRAINT design_parameters_adhesive_type_applies CHECK (adhesive_type IS NULL OR parameter IN ('labels')),
  CONSTRAINT design_parameters_coverage_percent_applies CHECK (coverage_percent IS NULL OR parameter IN ('labels', 'sleeves')),
  CONSTRAINT design_parameters_separable_by_end_user_applies CHECK (separable_by_end_user IS NULL OR parameter IN ('labels', 'sleeves', 'closures_small_components', 'adhesives', 'material_composition', 'ease_of_dismantling')),
  CONSTRAINT design_parameters_separable_in_processing_applies CHECK (separable_in_processing IS NULL OR parameter IN ('labels', 'sleeves', 'closures_small_components', 'adhesives', 'material_composition', 'ease_of_dismantling')),
  CONSTRAINT design_parameters_firmly_attached_applies CHECK (firmly_attached IS NULL OR parameter IN ('closures_small_components', 'ease_of_dismantling')),
  CONSTRAINT design_parameters_washable_adhesive_applies CHECK (washable_adhesive IS NULL OR parameter IN ('adhesives')),
  CONSTRAINT design_parameters_contains_substances_of_concern_applies CHECK (contains_substances_of_concern IS NULL OR parameter IN ('inks_lacquers_printing_coding')),
  CONSTRAINT recycling_design_statements_identity UNIQUE (tenant_id, id, packaging_id, parameter, item_reference),
  CONSTRAINT recycling_design_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, parameter, item_reference) REFERENCES packaging_recycling_design_statements (tenant_id, id, packaging_id, parameter, item_reference),
  CONSTRAINT recycling_design_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX recycling_design_statements_one_original ON packaging_recycling_design_statements (tenant_id, packaging_id, parameter, item_reference) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX recycling_design_statements_supersedes_once ON packaging_recycling_design_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX recycling_design_statements_by_subject ON packaging_recycling_design_statements (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_recycling_design_statements IS 'Annex II, Table 4: facts about one element of a packaging under one parameter of the non-exhaustive list. The criteria and grades are for the delegated act of Article 6(4), which is not adopted; nothing is judged. Append-only.';
COMMENT ON COLUMN packaging_recycling_design_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_recycling_design_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_recycling_design_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_recycling_design_statements.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN packaging_recycling_design_statements.parameter IS 'Annex II, Table 4: the parameter the statement is filed under.';
COMMENT ON COLUMN packaging_recycling_design_statements.item_reference IS 'Not an Article item. The reference the operator gives the element, for example a label.';
COMMENT ON COLUMN packaging_recycling_design_statements.present IS 'Annex II, Table 4: whether the packaging has such an element.';
COMMENT ON COLUMN packaging_recycling_design_statements.component_id IS 'Article 6(9): the component of the packaging the element is, or belongs to. NULL = not stated.';
COMMENT ON COLUMN packaging_recycling_design_statements.description IS 'Annex II, Table 4: what the element is, in the words of the operator.';
COMMENT ON COLUMN packaging_recycling_design_statements.material_description IS 'Annex II, Table 4: the material of the label, sleeve, closure, adhesive, barrier, coating or body.';
COMMENT ON COLUMN packaging_recycling_design_statements.adhesive_type IS 'Annex II, Table 4, Labels: the type of glue or adhesive.';
COMMENT ON COLUMN packaging_recycling_design_statements.coverage_percent IS 'Annex II, Table 4, Labels and Sleeves: the coverage rate, in per cent, as measured by the operator. No method is set.';
COMMENT ON COLUMN packaging_recycling_design_statements.separable_by_end_user IS 'Annex II, Table 4: whether the component can be separated manually by end users.';
COMMENT ON COLUMN packaging_recycling_design_statements.separable_in_processing IS 'Annex II, Table 4: whether the component can be separated in processing plants.';
COMMENT ON COLUMN packaging_recycling_design_statements.firmly_attached IS 'Annex II, Table 4, Closures and Ease of dismantling: whether the element is firmly attached.';
COMMENT ON COLUMN packaging_recycling_design_statements.washable_adhesive IS 'Annex II, Table 4, Adhesives: whether the adhesive is washable, as the operator states it.';
COMMENT ON COLUMN packaging_recycling_design_statements.contains_substances_of_concern IS 'Annex II, Table 4, Inks and lacquers: whether the ink or lacquer contains substances of concern.';
COMMENT ON COLUMN packaging_recycling_design_statements.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN packaging_recycling_design_statements.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN packaging_recycling_design_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN packaging_recycling_design_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_recycling_design_statements.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE packaging_recycling_design_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_recycling_design_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_recycling_design_statements USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON packaging_recycling_design_statements FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_recycling_design_statements TO openppwr_app;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.recycling_design_recorded', 'openppwr_app'),
  ('packaging.recycling_design_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_recycling_design_statements'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = v_table::regclass) THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') THEN
      RAISE EXCEPTION 'openppwr_app must not change %: the records are append-only', v_table; END IF;
    IF has_table_privilege('openppwr_assessor', v_table, 'SELECT') OR has_table_privilege('openppwr_verifier', v_table, 'SELECT') THEN RAISE EXCEPTION 'no rule reads %; the assessor and the verifier must not', v_table; END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read %', v_table; END IF;
  END LOOP;
END
$assert$;

COMMIT;
