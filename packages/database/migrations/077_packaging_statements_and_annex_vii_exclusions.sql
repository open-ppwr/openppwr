-- SPDX-License-Identifier: Apache-2.0
-- 077 - Statements per provision, Annex VII elements marked not applicable, Article 24(5) exemption grounds
--
-- Not an Article item. Three additions to the facts the K1 rules read, all append-only like migrations 050 to 066:
--
--   1. exemption_facts.ground_kind gains the two grounds of Article 24(5): sales packaging used as e-commerce packaging, and
--      reusable packaging used within a system of re-use. The check constraint is replaced; every existing value stays valid.
--   2. packaging_statements: one yes-or-no statement per packaging and provision (24(4) minimum empty space, 15(7) and 18(4)
--      legibility, 12(8) marks review, 12(1) deposit-system packaging, 35 method reliability, 36(2) accredited testing, 39(2)
--      declaration languages). A statement is the operator's own; nothing is concluded from material or measurement.
--   3. annex_vii_element_exclusions: an Annex VII element the manufacturer states does not apply to the packaging, with the
--      justification. Annex VII lists its elements "wherever applicable, at least", so an element that does not apply is not missing,
--      and only a justified exclusion counts.

BEGIN;

ALTER TABLE exemption_facts DROP CONSTRAINT exemption_facts_ground_kind_check;
ALTER TABLE exemption_facts ADD CONSTRAINT exemption_facts_ground_kind_check CHECK (ground_kind IN (
  'art_6_11_a_immediate_packaging_medicinal', 'art_6_11_b_contact_sensitive_medical_device', 'art_6_11_c_contact_sensitive_in_vitro_diagnostic', 'art_6_11_d_outer_packaging_medicinal_quality', 'art_6_11_e_contact_sensitive_infant_formula_and_baby_food', 'art_6_11_f_dangerous_goods_transport', 'art_6_11_g_sales_packaging_lightweight_wood_cork_textile_rubber_ceramic_porcelain_wax',
  'art_7_4_a_immediate_packaging_medicinal', 'art_7_4_b_contact_sensitive_plastic_medical_device', 'art_7_4_c_contact_sensitive_plastic_in_vitro_diagnostic', 'art_7_4_d_outer_packaging_medicinal_quality', 'art_7_4_e_compostable_plastic', 'art_7_4_f_dangerous_goods_transport', 'art_7_4_g_contact_sensitive_infant_food', 'art_7_4_h_medicinal_product_manufacturing_supplies',
  'art_7_5_a_food_contact_recycled_content_threatens_health',
  'art_12_11_a_no_space_due_to_other_labelling_requirements', 'art_12_11_b_labelling_could_jeopardise_safe_use',
  'art_15_9_reusable_placed_on_market_before_11_february_2025', 'art_15_11_custom_made_transport_packaging_configurable_medical_devices', 'art_15_12_micro_enterprise_designer_with_union_supplier',
  'art_29_4_a_dangerous_goods_transport', 'art_29_4_b_custom_designed_large_scale_machinery', 'art_29_4_c_flexible_food_contact_transport', 'art_29_4_d_cardboard_boxes',
  'art_24_5_sales_packaging_used_as_ecommerce_packaging', 'art_24_5_reusable_packaging_within_system_of_re_use'));
COMMENT ON COLUMN exemption_facts.ground_kind IS 'Articles 6(11), 7(4), 7(5), 12(11), 15(9), 15(11), 15(12), 24(5), 29(4): the ground, named by article, paragraph and point; the words after the point are reminders, not the text.';

CREATE TABLE packaging_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  statement_kind text NOT NULL CHECK (statement_kind IN ('art_24_4_empty_space_minimum_necessary', 'art_15_7_information_clear_legible_not_confusable', 'art_18_4_importer_information_clear_legible_not_confusable', 'art_12_8_marks_reviewed_not_misleading', 'art_12_1_deposit_system_packaging', 'art_35_test_methods_reliable_reproducible', 'art_36_2_tests_by_accredited_body', 'art_39_2_declaration_languages_cover_markets_of_placing', 'art_4_4_shown_at_trade_fair_or_similar_event', 'art_4_4_visible_sign_and_not_for_sale_until_conformity', 'art_5_5c_fluorine_proof_requested', 'art_5_5c_fluorine_proof_provided_on_request', 'art_5_6_metals_and_pfas_compliance_in_technical_documentation', 'art_7_6_recycled_content_demonstrated_in_technical_information', 'art_16_2_contact_sensitive_union_act_documentation_provided', 'art_19_3_distributor_doubts_conformity_before_making_available', 'art_19_3_distributor_withheld_until_conformity')),
  statement_value boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_statements_identity UNIQUE (tenant_id, id, packaging_id, statement_kind),
  CONSTRAINT packaging_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, statement_kind) REFERENCES packaging_statements (tenant_id, id, packaging_id, statement_kind),
  CONSTRAINT packaging_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_statements_one_original ON packaging_statements (tenant_id, packaging_id, statement_kind) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_statements_supersedes_once ON packaging_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_statements_by_packaging ON packaging_statements (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_statements IS 'Articles 4(4), 5(5), 5(6), 7(6), 12(1), 12(8), 15(7), 16(2), 18(4), 19(3), 24(4), 35, 36(2) and 39(2): the operator''s own yes-or-no statement, per packaging and provision. Nothing is concluded from the packaging; a missing statement is unknown, never false. Append-only; a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN packaging_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_statements.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN packaging_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and subject. NULL for an original record.';
COMMENT ON COLUMN packaging_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_statements.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN packaging_statements.packaging_id IS 'Articles 4(4), 5(5), 5(6), 7(6), 12(1), 12(8), 15(7), 16(2), 18(4), 19(3), 24(4), 35, 36(2) and 39(2): the packaging the statement concerns.';
COMMENT ON COLUMN packaging_statements.statement_kind IS 'Articles 4(4), 5(5), 5(6), 7(6), 12(1), 12(8), 15(7), 16(2), 18(4), 19(3), 24(4), 35, 36(2) and 39(2): the statement, named by article and paragraph.';
COMMENT ON COLUMN packaging_statements.statement_value IS 'Articles 4(4), 5(5), 5(6), 7(6), 12(1), 12(8), 15(7), 16(2), 18(4), 19(3), 24(4), 35, 36(2) and 39(2): true or false as stated by the operator. There is no unknown value: an unstated statement has no row.';
COMMENT ON COLUMN packaging_statements.stated_on IS 'Articles 4(4), 5(5), 5(6), 7(6), 12(1), 12(8), 15(7), 16(2), 18(4), 19(3), 24(4), 35, 36(2) and 39(2): the date the operator made the statement.';

CREATE VIEW packaging_statements_current WITH (security_invoker = true) AS
  SELECT r.* FROM packaging_statements r
   WHERE NOT EXISTS (SELECT 1 FROM packaging_statements s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

CREATE TABLE annex_vii_element_exclusions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  element text NOT NULL CHECK (element IN ('applicable_requirements', 'risk_analysis', 'general_description', 'intended_use', 'conceptual_design', 'manufacturing_drawings', 'materials_of_components', 'drawings_explanations', 'specifications_list', 'assessments_description', 'test_reports', 'manufacturing_control')),
  justification text NOT NULL CHECK (length(btrim(justification)) BETWEEN 1 AND 4000),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT annex_vii_element_exclusions_identity UNIQUE (tenant_id, id, packaging_id, element),
  CONSTRAINT annex_vii_element_exclusions_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, element) REFERENCES annex_vii_element_exclusions (tenant_id, id, packaging_id, element),
  CONSTRAINT annex_vii_element_exclusions_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX annex_vii_element_exclusions_one_original ON annex_vii_element_exclusions (tenant_id, packaging_id, element) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX annex_vii_element_exclusions_supersedes_once ON annex_vii_element_exclusions (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX annex_vii_element_exclusions_by_packaging ON annex_vii_element_exclusions (tenant_id, packaging_id, seq);

COMMENT ON TABLE annex_vii_element_exclusions IS 'Annex VII: an element of the technical documentation that the manufacturer states does not apply to the packaging ("wherever applicable, at least"), with the reason. Append-only; a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN annex_vii_element_exclusions.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN annex_vii_element_exclusions.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN annex_vii_element_exclusions.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN annex_vii_element_exclusions.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN annex_vii_element_exclusions.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and subject. NULL for an original record.';
COMMENT ON COLUMN annex_vii_element_exclusions.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN annex_vii_element_exclusions.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN annex_vii_element_exclusions.packaging_id IS 'Annex VII: the packaging whose technical documentation the exclusion concerns.';
COMMENT ON COLUMN annex_vii_element_exclusions.element IS 'Annex VII: the documentation element that does not apply; one of the twelve elements the completeness check reads.';
COMMENT ON COLUMN annex_vii_element_exclusions.justification IS 'Annex VII ("wherever applicable"): why the element does not apply to this packaging. Required: an exclusion without a reason is not recorded.';
COMMENT ON COLUMN annex_vii_element_exclusions.stated_on IS 'Annex VII: the date the manufacturer made the statement.';

CREATE VIEW annex_vii_element_exclusions_current WITH (security_invoker = true) AS
  SELECT r.* FROM annex_vii_element_exclusions r
   WHERE NOT EXISTS (SELECT 1 FROM annex_vii_element_exclusions s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

DO $rls$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_statements', 'annex_vii_element_exclusions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

REVOKE ALL ON packaging_statements_current, annex_vii_element_exclusions_current FROM PUBLIC;
GRANT SELECT ON packaging_statements_current, annex_vii_element_exclusions_current TO openppwr_app;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.statement_recorded', 'openppwr_app'),
  ('packaging.statement_corrected', 'openppwr_app'),
  ('packaging.annex_vii_exclusion_recorded', 'openppwr_app'),
  ('packaging.annex_vii_exclusion_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text; v_flags record; v_count integer; v_problem text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_statements', 'annex_vii_element_exclusions']
  LOOP
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = v_table::regclass;
    IF NOT v_flags.enabled OR NOT v_flags.forced THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF NOT has_table_privilege('openppwr_app', v_table, 'SELECT') OR NOT has_table_privilege('openppwr_app', v_table, 'INSERT') THEN
      RAISE EXCEPTION 'openppwr_app cannot read and insert %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE')
       OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') OR has_any_column_privilege('openppwr_app', v_table, 'UPDATE') THEN
      RAISE EXCEPTION 'openppwr_app must not update, delete or truncate %: the records are append-only', v_table; END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read %', v_table; END IF;
    SELECT count(*) INTO v_count FROM pg_indexes WHERE schemaname = 'public' AND indexname = v_table || '_supersedes_once' AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
    IF v_count <> 1 THEN RAISE EXCEPTION 'the "replace only once" index of % is missing', v_table; END IF;
    SELECT count(*) INTO v_count FROM pg_indexes WHERE schemaname = 'public' AND indexname = v_table || '_one_original' AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
    IF v_count <> 1 THEN RAISE EXCEPTION 'the "one original" index of % is missing', v_table; END IF;
    SELECT string_agg(a.attname, ', ') INTO v_problem FROM pg_attribute a
     WHERE a.attrelid = v_table::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+|Annex [IVX]+|Not an Article item)';
    IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'columns of % without a provision reference: %', v_table, v_problem; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = (v_table || '_current')::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '%_current is not security_invoker', v_table; END IF;
  END LOOP;
  IF (SELECT count(*) FROM audit_action_registry WHERE action_pattern IN ('packaging.statement_recorded', 'packaging.statement_corrected', 'packaging.annex_vii_exclusion_recorded', 'packaging.annex_vii_exclusion_corrected')) <> 4 THEN
    RAISE EXCEPTION 'audit actions of migration 077 are not registered'; END IF;
END
$assert$;

COMMIT;
