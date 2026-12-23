-- SPDX-License-Identifier: Apache-2.0
-- 071 - Article 10 and Annex IV: the assessment of packaging minimisation
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 10(1)  "By 1 January 2030, the manufacturer or importer shall ensure that the packaging placed on the market is
--                  designed so that its weight and volume is reduced to the minimum necessary to ensure its functionality
--                  [...]"
--   Article 10(2)  packaging "which does not comply with the performance criteria set out in Annex IV [...] and packaging with
--                  characteristics that aim only to increase the perceived volume of the product, including double walls, false
--                  bottoms and unnecessary layers, is not placed on the market, unless: (a) the packaging design is protected
--                  [by a Community design, design rights or a trademark], the design rights and trademarks are protected before
--                  11 February 2025, and the application of the requirements would alter its novelty or its individual
--                  character [...]; or (b) the packaged product or beverage benefits from a geographical indication protected
--                  under Union law [...] or is covered by a quality scheme as referred to in Regulation (EU) 2024/1143."
--   Article 10(4)  compliance is demonstrated in the technical documentation: (a) the specifications, standards and conditions
--                  used; (b) per performance criterion, the design requirements that prevent further reduction; (c) test
--                  results, studies or other sources. For reusable packaging the assessment takes Article 11 into account.
--   Annex IV       Part A: eight performance criteria. Part B: the assessment and the determination of the minimum packaging
--                  volume and weight: (a) the outcome and "the details of the calculation of the minimum necessary weight and
--                  volume", with the variations between production batches; (b) per criterion the design requirement that
--                  prevents further reduction, the method used to identify it, the reasons; "all reduction opportunities with a
--                  given packaging material shall be investigated"; "substitution of one packaging material with another shall
--                  not be considered sufficient"; (c) test results, market research or studies.
--
-- The text gives no limit: the harmonised standards of Article 10(3) may. Nothing here compares a weight or a volume with a
-- limit. The date from which Article 10(2) applies is not clear from the text (paragraph 1 says "By 1 January 2030", paragraph
-- 2 names no date); the rule that reads this register gives no failure before 1 January 2030.
--
-- Two append-only registers like 056-061: a row states what an operator said, a correction is a new row that names the row it
-- replaces (`supersedes_id`), `openppwr_app` holds SELECT and INSERT only.

BEGIN;

CREATE TABLE minimisation_assessments (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  assessed_on date NOT NULL CHECK (assessed_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  minimum_weight_g numeric(14,3) CHECK (minimum_weight_g IS NULL OR minimum_weight_g > 0),
  minimum_volume_cm3 numeric(14,3) CHECK (minimum_volume_cm3 IS NULL OR minimum_volume_cm3 > 0),
  calculation_description text CHECK (calculation_description IS NULL OR length(btrim(calculation_description)) BETWEEN 1 AND 4000),
  batch_variation_description text CHECK (batch_variation_description IS NULL OR length(btrim(batch_variation_description)) BETWEEN 1 AND 4000),
  assessment_method_description text CHECK (assessment_method_description IS NULL OR length(btrim(assessment_method_description)) BETWEEN 1 AND 4000),
  test_results_description text CHECK (test_results_description IS NULL OR length(btrim(test_results_description)) BETWEEN 1 AND 4000),
  perceived_volume_feature boolean,
  perceived_volume_feature_description text CHECK (perceived_volume_feature_description IS NULL OR length(btrim(perceived_volume_feature_description)) BETWEEN 1 AND 1000),
  design_or_trademark_protected boolean,
  design_or_trademark_reference text CHECK (design_or_trademark_reference IS NULL OR length(btrim(design_or_trademark_reference)) BETWEEN 1 AND 500),
  design_or_trademark_protected_on date CHECK (design_or_trademark_protected_on IS NULL OR design_or_trademark_protected_on BETWEEN DATE '1900-01-01' AND DATE '2100-12-31'),
  requirements_would_alter_design_or_trademark boolean,
  geographical_indication_or_quality_scheme boolean,
  geographical_indication_reference text CHECK (geographical_indication_reference IS NULL OR length(btrim(geographical_indication_reference)) BETWEEN 1 AND 500),
  reusable_art_11_taken_into_account boolean,
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT minimisation_assessments_feature_description_needs_feature CHECK (perceived_volume_feature_description IS NULL OR perceived_volume_feature IS TRUE),
  CONSTRAINT minimisation_assessments_design_facts_need_protection CHECK (design_or_trademark_protected IS TRUE OR (design_or_trademark_reference IS NULL AND design_or_trademark_protected_on IS NULL AND requirements_would_alter_design_or_trademark IS NULL)),
  CONSTRAINT minimisation_assessments_indication_reference_needs_indication CHECK (geographical_indication_reference IS NULL OR geographical_indication_or_quality_scheme IS TRUE),
  CONSTRAINT minimisation_assessments_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT minimisation_assessments_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES minimisation_assessments (tenant_id, id, packaging_id),
  CONSTRAINT minimisation_assessments_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX minimisation_assessments_one_original ON minimisation_assessments (tenant_id, packaging_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX minimisation_assessments_supersedes_once ON minimisation_assessments (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX minimisation_assessments_by_subject ON minimisation_assessments (tenant_id, packaging_id, seq);

COMMENT ON TABLE minimisation_assessments IS 'Article 10 and Annex IV, Part B: the outcome of the minimisation assessment of a packaging - the minimum necessary weight and volume with the calculation, the variation between production batches, the method, the facts about a feature that only increases the perceived volume and the two exceptions of Article 10(2). One current row per packaging; append-only, a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN minimisation_assessments.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN minimisation_assessments.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN minimisation_assessments.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN minimisation_assessments.packaging_id IS 'Article 10(1): the packaging whose weight and volume are assessed.';
COMMENT ON COLUMN minimisation_assessments.assessed_on IS 'Article 10(4): the date of the assessment.';
COMMENT ON COLUMN minimisation_assessments.minimum_weight_g IS 'Annex IV, Part B, point (a): the minimum necessary weight of the packaging in grams, as the operator calculated it. The raw number; the text sets no limit. NULL = not stated, never 0.';
COMMENT ON COLUMN minimisation_assessments.minimum_volume_cm3 IS 'Annex IV, Part B, point (a): the minimum necessary volume of the packaging in cubic centimetres, as the operator calculated it. NULL = not stated, never 0.';
COMMENT ON COLUMN minimisation_assessments.calculation_description IS 'Annex IV, Part B, point (a): "the details of the calculation of the minimum necessary weight and volume". Free text.';
COMMENT ON COLUMN minimisation_assessments.batch_variation_description IS 'Annex IV, Part B, point (a): "possible variations between production batches for a same packaging [...] taken into account and documented". Free text.';
COMMENT ON COLUMN minimisation_assessments.assessment_method_description IS 'Article 10(4), point (a): "an explanation of the technical specifications, standards and conditions used to assess the packaging against the performance criteria and methodology set out in Annex IV". Free text.';
COMMENT ON COLUMN minimisation_assessments.test_results_description IS 'Article 10(4), point (c), and Annex IV, Part B, point (c): "test results, studies or other relevant sources, such as modelling and simulations", market research. Free text.';
COMMENT ON COLUMN minimisation_assessments.perceived_volume_feature IS 'Article 10(2): whether the packaging has "characteristics that aim only to increase the perceived volume of the product, including double walls, false bottoms and unnecessary layers". NULL = not stated.';
COMMENT ON COLUMN minimisation_assessments.perceived_volume_feature_description IS 'Article 10(2): the feature, in the operator''s words. Only with perceived_volume_feature true.';
COMMENT ON COLUMN minimisation_assessments.design_or_trademark_protected IS 'Article 10(2), point (a): whether the packaging design is protected by a Community design or design rights, or its shape is a trademark. NULL = not stated.';
COMMENT ON COLUMN minimisation_assessments.design_or_trademark_reference IS 'Article 10(2), point (a): the number or reference of the design right or trademark. Only with design_or_trademark_protected true.';
COMMENT ON COLUMN minimisation_assessments.design_or_trademark_protected_on IS 'Article 10(2), point (a): the date from which the design right or trademark is protected; the exception requires protection "before 11 February 2025". Only with design_or_trademark_protected true.';
COMMENT ON COLUMN minimisation_assessments.requirements_would_alter_design_or_trademark IS 'Article 10(2), point (a): whether applying the requirements "would alter its novelty or its individual character" or make the trademark no longer capable of distinguishing the product. Only with design_or_trademark_protected true.';
COMMENT ON COLUMN minimisation_assessments.geographical_indication_or_quality_scheme IS 'Article 10(2), point (b): whether the packaged product benefits from a geographical indication protected under Union law or is covered by a quality scheme under Regulation (EU) 2024/1143. NULL = not stated.';
COMMENT ON COLUMN minimisation_assessments.geographical_indication_reference IS 'Article 10(2), point (b): the geographical indication or quality scheme. Only with geographical_indication_or_quality_scheme true.';
COMMENT ON COLUMN minimisation_assessments.reusable_art_11_taken_into_account IS 'Article 10(4), last subparagraph: for reusable packaging, whether the assessment takes into account "the requirements set out in Article 11". NULL = not stated.';
COMMENT ON COLUMN minimisation_assessments.evidence_id IS 'Article 10(4): the stored file in which the assessment is demonstrated (the technical information of Annex VII). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN minimisation_assessments.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging. NULL for an original record.';
COMMENT ON COLUMN minimisation_assessments.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN minimisation_assessments.created_at IS 'Not an Article item. When the row was recorded.';

CREATE TABLE minimisation_assessment_criteria (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  criterion text NOT NULL CHECK (criterion IN ('product_protection', 'manufacturing_processes', 'logistics', 'packaging_functionality', 'information_requirements', 'hygiene_and_safety', 'legal_requirements', 'recycled_content_recyclability_reuse')),
  design_requirement_description text CHECK (design_requirement_description IS NULL OR length(btrim(design_requirement_description)) BETWEEN 1 AND 2000),
  identification_method_description text CHECK (identification_method_description IS NULL OR length(btrim(identification_method_description)) BETWEEN 1 AND 2000),
  reasons_description text CHECK (reasons_description IS NULL OR length(btrim(reasons_description)) BETWEEN 1 AND 2000),
  reduction_opportunities_investigated boolean,
  relies_on_material_substitution_only boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT minimisation_assessment_criteria_states_something CHECK (design_requirement_description IS NOT NULL OR identification_method_description IS NOT NULL OR reasons_description IS NOT NULL OR reduction_opportunities_investigated IS NOT NULL OR relies_on_material_substitution_only IS NOT NULL),
  CONSTRAINT minimisation_assessment_criteria_identity UNIQUE (tenant_id, id, packaging_id, criterion),
  CONSTRAINT minimisation_assessment_criteria_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, criterion) REFERENCES minimisation_assessment_criteria (tenant_id, id, packaging_id, criterion),
  CONSTRAINT minimisation_assessment_criteria_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX minimisation_assessment_criteria_one_original ON minimisation_assessment_criteria (tenant_id, packaging_id, criterion) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX minimisation_assessment_criteria_supersedes_once ON minimisation_assessment_criteria (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX minimisation_assessment_criteria_by_subject ON minimisation_assessment_criteria (tenant_id, packaging_id, seq);

COMMENT ON TABLE minimisation_assessment_criteria IS 'Annex IV, Parts A and B: for each of the eight performance criteria, the design requirement that prevents further reduction of the packaging weight or volume, the method used to identify it and the reasons, with the statements that all reduction opportunities were investigated and that the reduction did not rest on a substitution of material alone. Append-only; a correction is a new row naming the row it replaces; one current row per packaging and criterion.';
COMMENT ON COLUMN minimisation_assessment_criteria.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN minimisation_assessment_criteria.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN minimisation_assessment_criteria.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN minimisation_assessment_criteria.packaging_id IS 'Annex IV, Part B, point (b): the packaging whose performance criterion is explained.';
COMMENT ON COLUMN minimisation_assessment_criteria.criterion IS 'Annex IV, Part A, points 1 to 8, named: product_protection (1), manufacturing_processes (2), logistics (3), packaging_functionality (4), information_requirements (5), hygiene_and_safety (6), legal_requirements (7), recycled_content_recyclability_reuse (8).';
COMMENT ON COLUMN minimisation_assessment_criteria.design_requirement_description IS 'Annex IV, Part B, point (b): "the design requirement that prevents further reduction of the packaging weight or volume without endangering the packaging functionality". Free text.';
COMMENT ON COLUMN minimisation_assessment_criteria.identification_method_description IS 'Annex IV, Part B, point (b): "the method used for the identification of these design requirements". Free text.';
COMMENT ON COLUMN minimisation_assessment_criteria.reasons_description IS 'Annex IV, Part B, point (b): "the reasons preventing further reduction of the packaging weight or volume". Free text.';
COMMENT ON COLUMN minimisation_assessment_criteria.reduction_opportunities_investigated IS 'Annex IV, Part B, point (b): whether "all reduction opportunities with a given packaging material" were investigated, "such as the reduction of any superfluous layer". NULL = not stated.';
COMMENT ON COLUMN minimisation_assessment_criteria.relies_on_material_substitution_only IS 'Annex IV, Part B, point (b): whether the reduction considered rests on substituting one packaging material for another, which "shall not be considered sufficient". NULL = not stated.';
COMMENT ON COLUMN minimisation_assessment_criteria.stated_on IS 'Annex IV, Part B: the date the operator stated the criterion.';
COMMENT ON COLUMN minimisation_assessment_criteria.evidence_id IS 'Article 10(4), point (c): the stored file with the test results or studies for the criterion. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN minimisation_assessment_criteria.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and criterion. NULL for an original record.';
COMMENT ON COLUMN minimisation_assessment_criteria.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN minimisation_assessment_criteria.created_at IS 'Not an Article item. When the row was recorded.';

-- Row-level security, forced, and the grants of an append-only register: SELECT and INSERT for the request-serving role.
DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['minimisation_assessments', 'minimisation_assessment_criteria']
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
CREATE VIEW minimisation_assessments_current WITH (security_invoker = true) AS
  SELECT r.* FROM minimisation_assessments r
   WHERE NOT EXISTS (SELECT 1 FROM minimisation_assessments s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

CREATE VIEW minimisation_assessment_criteria_current WITH (security_invoker = true) AS
  SELECT r.* FROM minimisation_assessment_criteria r
   WHERE NOT EXISTS (SELECT 1 FROM minimisation_assessment_criteria s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON minimisation_assessments_current, minimisation_assessment_criteria_current FROM PUBLIC;
GRANT SELECT ON minimisation_assessments_current, minimisation_assessment_criteria_current TO openppwr_app;

-- The audit actions the routes write; an action that is not registered rolls the whole write back.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.minimisation_assessment_recorded', 'openppwr_app'),
  ('packaging.minimisation_assessment_corrected', 'openppwr_app'),
  ('packaging.minimisation_criterion_recorded', 'openppwr_app'),
  ('packaging.minimisation_criterion_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_tables text[] := ARRAY['minimisation_assessments', 'minimisation_assessment_criteria'];
  v_views text[] := ARRAY['minimisation_assessments_current', 'minimisation_assessment_criteria_current'];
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

  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern IN ('packaging.minimisation_assessment_recorded', 'packaging.minimisation_assessment_corrected', 'packaging.minimisation_criterion_recorded', 'packaging.minimisation_criterion_corrected')) <> 4 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
