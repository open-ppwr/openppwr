-- Migration 066: statements of derogations and exemptions, and the role in which an operator acts on a finding or a request.
--
-- 1. heavy_metal_derogation_facts: Decisions 2001/171/EC and 2009/292/EC remain in force under Article 70(3) of
--    Regulation (EU) 2025/40 until repealed by a delegated act under Article 5(8). Their conditions are recorded as facts of
--    the packaging; nothing is concluded here (the K1 rule reads them).
-- 2. exemption_facts: the closed lists of grounds in Articles 6(11), 7(4), 7(5)(a), 12(11), 15(9), 15(11), 15(12), 29(4).
-- 3. corrective_measures.acting_role and authority_requests.acting_role: Article 15(8), 17(2)(d), 18(6), 18(8), 19(5), 19(6).
--
-- Append-only registers in the pattern of migrations 060 and 072: tenant_id in the key, FORCE ROW LEVEL SECURITY, SELECT and
-- INSERT only for openppwr_app, a correction is a new row naming the row it replaces.
BEGIN;

CREATE TABLE heavy_metal_derogation_facts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  fact_kind text NOT NULL CHECK (fact_kind IN ('glass_2001_171_reliance', 'glass_art4_no_intentional_introduction', 'glass_art4_excess_only_from_recycled_material', 'glass_art5_average_exceeds_200_ppm', 'glass_art5_report_submitted', 'crates_2009_292_reliance', 'crates_art2_closed_controlled_loop', 'crates_art3_controlled_recycling_process', 'crates_art3_input_only_from_crates_pallets_max_20_percent', 'crates_art3_no_intentional_introduction', 'crates_art3_excess_only_from_recycling', 'crates_art4_permanent_visible_identification', 'crates_art4_at_least_90_percent_returned', 'crates_art4_unsuitable_returns_disposed_or_recycled', 'crates_art5_inventory_and_record_keeping', 'crates_art5_annual_declaration_and_report', 'crates_art5_documentation_kept_4_years')),
  fact_value boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT heavy_metal_derogation_facts_identity UNIQUE (tenant_id, id, packaging_id, fact_kind),
  CONSTRAINT heavy_metal_derogation_facts_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, fact_kind) REFERENCES heavy_metal_derogation_facts (tenant_id, id, packaging_id, fact_kind),
  CONSTRAINT heavy_metal_derogation_facts_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX heavy_metal_derogation_facts_one_original ON heavy_metal_derogation_facts (tenant_id, packaging_id, fact_kind) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX heavy_metal_derogation_facts_supersedes_once ON heavy_metal_derogation_facts (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX heavy_metal_derogation_facts_by_packaging ON heavy_metal_derogation_facts (tenant_id, packaging_id, seq);

COMMENT ON TABLE heavy_metal_derogation_facts IS 'Article 70(3) and Article 5(4): the operator''s statements about the conditions of Decision 2001/171/EC (glass packaging, Articles 3 to 5, extended without an end date by Decision 2006/340/EC) and Decision 2009/292/EC (plastic crates and plastic pallets, Articles 2 to 5), which Article 70(3) keeps in force until repealed by a delegated act under Article 5(8). One row per packaging and statement; a statement that is not recorded is not made.';
COMMENT ON COLUMN heavy_metal_derogation_facts.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN heavy_metal_derogation_facts.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN heavy_metal_derogation_facts.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN heavy_metal_derogation_facts.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN heavy_metal_derogation_facts.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and subject. NULL for an original record.';
COMMENT ON COLUMN heavy_metal_derogation_facts.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN heavy_metal_derogation_facts.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN heavy_metal_derogation_facts.packaging_id IS 'Article 5(4) and Article 70(3): the packaging whose heavy-metal limit the statement concerns.';
COMMENT ON COLUMN heavy_metal_derogation_facts.fact_kind IS 'Article 70(3): the statement, named by decision and article; *_reliance rows state that the operator relies on the derogation, the others mirror one condition of the decision (the *_exceeds_200_ppm row states that the average of twelve consecutive monthly controls exceeds 200 ppm, so a true value there is the fact that makes a report to the authority necessary).';
COMMENT ON COLUMN heavy_metal_derogation_facts.fact_value IS 'Article 70(3): true or false as stated by the operator. There is no "unknown" value: an unstated condition has no row.';
COMMENT ON COLUMN heavy_metal_derogation_facts.stated_on IS 'Article 70(3): the date the operator made the statement.';

CREATE VIEW heavy_metal_derogation_facts_current WITH (security_invoker = true) AS
  SELECT r.* FROM heavy_metal_derogation_facts r
   WHERE NOT EXISTS (SELECT 1 FROM heavy_metal_derogation_facts s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);


CREATE TABLE exemption_facts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  ground_kind text NOT NULL CHECK (ground_kind IN ('art_6_11_a_immediate_packaging_medicinal', 'art_6_11_b_contact_sensitive_medical_device', 'art_6_11_c_contact_sensitive_in_vitro_diagnostic', 'art_6_11_d_outer_packaging_medicinal_quality', 'art_6_11_e_contact_sensitive_infant_formula_and_baby_food', 'art_6_11_f_dangerous_goods_transport', 'art_6_11_g_sales_packaging_lightweight_wood_cork_textile_rubber_ceramic_porcelain_wax', 'art_7_4_a_immediate_packaging_medicinal', 'art_7_4_b_contact_sensitive_plastic_medical_device', 'art_7_4_c_contact_sensitive_plastic_in_vitro_diagnostic', 'art_7_4_d_outer_packaging_medicinal_quality', 'art_7_4_e_compostable_plastic', 'art_7_4_f_dangerous_goods_transport', 'art_7_4_g_contact_sensitive_infant_food', 'art_7_4_h_medicinal_product_manufacturing_supplies', 'art_7_5_a_food_contact_recycled_content_threatens_health', 'art_12_11_a_no_space_due_to_other_labelling_requirements', 'art_12_11_b_labelling_could_jeopardise_safe_use', 'art_15_9_reusable_placed_on_market_before_11_february_2025', 'art_15_11_custom_made_transport_packaging_configurable_medical_devices', 'art_15_12_micro_enterprise_designer_with_union_supplier', 'art_29_4_a_dangerous_goods_transport', 'art_29_4_b_custom_designed_large_scale_machinery', 'art_29_4_c_flexible_food_contact_transport', 'art_29_4_d_cardboard_boxes')),
  applies boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT exemption_facts_identity UNIQUE (tenant_id, id, packaging_id, ground_kind),
  CONSTRAINT exemption_facts_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, ground_kind) REFERENCES exemption_facts (tenant_id, id, packaging_id, ground_kind),
  CONSTRAINT exemption_facts_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX exemption_facts_one_original ON exemption_facts (tenant_id, packaging_id, ground_kind) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX exemption_facts_supersedes_once ON exemption_facts (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX exemption_facts_by_packaging ON exemption_facts (tenant_id, packaging_id, seq);

COMMENT ON TABLE exemption_facts IS 'Articles 6(11), 7(4), 7(5) point (a), 12(11), 15(9), 15(11), 15(12) and 29(4): the operator''s statement, per packaging, that one ground the Regulation names for leaving the packaging out of an obligation does or does not apply. The grounds are the literal lists of each paragraph; the lists are not identical and the table does not merge them.';
COMMENT ON COLUMN exemption_facts.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN exemption_facts.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN exemption_facts.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN exemption_facts.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN exemption_facts.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and subject. NULL for an original record.';
COMMENT ON COLUMN exemption_facts.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN exemption_facts.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN exemption_facts.packaging_id IS 'Articles 6(11), 7(4), 7(5), 12(11), 15(9), 15(11), 15(12) and 29(4): the packaging the statement concerns.';
COMMENT ON COLUMN exemption_facts.ground_kind IS 'Articles 6(11), 7(4), 7(5), 12(11), 15(9), 15(11), 15(12), 29(4): the ground, named by article, paragraph and point; the words after the point are reminders, not the text.';
COMMENT ON COLUMN exemption_facts.applies IS 'Articles 6(11), 7(4), 7(5), 12(11), 15(9), 15(11), 15(12), 29(4): true when the operator states that the ground applies to the packaging, false when it states that it does not.';
COMMENT ON COLUMN exemption_facts.stated_on IS 'Articles 6(11), 7(4), 7(5), 12(11), 15(9), 15(11), 15(12), 29(4): the date the operator made the statement.';

CREATE VIEW exemption_facts_current WITH (security_invoker = true) AS
  SELECT r.* FROM exemption_facts r
   WHERE NOT EXISTS (SELECT 1 FROM exemption_facts s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

DO $rls$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['heavy_metal_derogation_facts', 'exemption_facts']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

REVOKE ALL ON heavy_metal_derogation_facts_current, exemption_facts_current FROM PUBLIC;
GRANT SELECT ON heavy_metal_derogation_facts_current, exemption_facts_current TO openppwr_app;

-- The role in which the operator that took a measure or received a request acts. NULL = not stated. Article 15(8) manufacturer,
-- 17(2)(b)-(d) authorised representative, 18(6) and 18(8) importer, 19(5) and 19(6) distributor.
ALTER TABLE corrective_measures ADD COLUMN acting_role text
  CHECK (acting_role IS NULL OR acting_role IN ('manufacturer', 'authorised_representative', 'importer', 'distributor'));
ALTER TABLE authority_requests ADD COLUMN acting_role text
  CHECK (acting_role IS NULL OR acting_role IN ('manufacturer', 'authorised_representative', 'importer', 'distributor'));
COMMENT ON COLUMN corrective_measures.acting_role IS 'Articles 15(8), 18(6) and 19(5): the role in which the operator acts: the manufacturer (15(8)), the importer (18(6)), the distributor (19(5)) or the authorised representative (17(2)(b)). NULL = not stated.';
COMMENT ON COLUMN authority_requests.acting_role IS 'Articles 15(10), 17(2)(c) and (d), 18(8) and 19(6): the role that receives the request. Manufacturer, importer and representative answer within 10 days; Article 19(6) sets no period for a distributor. NULL = not stated.';

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.heavy_metal_derogation_fact_recorded', 'openppwr_app'),
  ('packaging.heavy_metal_derogation_fact_corrected', 'openppwr_app'),
  ('packaging.exemption_fact_recorded', 'openppwr_app'),
  ('packaging.exemption_fact_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text; v_flags record; v_count integer; v_problem text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['heavy_metal_derogation_facts', 'exemption_facts']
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
  IF (SELECT count(*) FROM audit_action_registry WHERE action_pattern IN ('packaging.heavy_metal_derogation_fact_recorded', 'packaging.heavy_metal_derogation_fact_corrected', 'packaging.exemption_fact_recorded', 'packaging.exemption_fact_corrected')) <> 4 THEN
    RAISE EXCEPTION 'audit actions of migration 066 are not registered'; END IF;
END
$assert$;

COMMIT;
