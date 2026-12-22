-- SPDX-License-Identifier: Apache-2.0
-- 047 — source data for the K1 rule package: substances, food contact, environmental claims, identification
--
-- The K1 rule package (`docs/examples/ppwr-k1-rule-package.json`) reads eleven inputs that the product did not
-- compute. A rule whose input is never computed can only ever answer UNKNOWN, which is the honest answer but
-- not coverage. This migration stores the source data those inputs are calculated from; the calculations live
-- in `packages/packaging-master/src/index.mjs` and the wiring in `apps/api/src/assessment-service.mjs`.
--
-- What it adds
--
--   packaging_heavy_metal_results    lead, cadmium, mercury, hexavalent chromium per packaging component
--   packaging_pfas_results           PFAS results per laboratory sample (single, targeted sum, total/organic fluorine)
--   packaging_environmental_claims   the register of environmental claims of a packaging (Article 14)
--   packaging_claims_reviews         the attestation that the register was reviewed, including "no claims"
--   packaging_identification         the Article 15(5) identification element and the medium that carries it
--   packaging (5 new columns)        food contact (three-valued) and the crystal glass facts
--
-- Decisions that look arbitrary and are not
--
--   * `packaging.food_contact` is a nullable boolean with NO default. NULL means "not established" and is a
--     different statement from false. A default of false would turn every packaging that nobody has classified
--     into "does not touch food", which is exactly the assumption the PFAS limits of Article 5(5) must not make:
--     the rules read it as an input, and the data layer emits null for the PFAS figures unless it is true.
--   * Results are append-only (SELECT and INSERT, no UPDATE, no DELETE for the runtime principal), the shape of
--     migration 045. A laboratory result corrected by overwriting is a record that can no longer say what it said
--     on the day it was assessed. A correction is a new row whose `supersedes_id` names the row it replaces; the
--     composite foreign key forces the replacement to describe the same packaging, component and metal (or the
--     same packaging, sample and analysis type), so a result cannot be "corrected" by a row about something else.
--   * A result below the detection limit has no value, only a limit. Storing the limit in `value` would make
--     "less than 5" indistinguishable from "exactly 5", and the sum of four metals would be computed from a
--     number nobody measured. The CHECK constraints make the two shapes mutually exclusive.
--   * The unit travels with the number and is converted in code, never assumed. Laboratories report mg/kg, ppm,
--     ug/kg, ppb, g/kg and percent by mass; the rules compare in mg/kg (heavy metals), ppb (PFAS limits (a) and
--     (b)) and ppm (limit (c)). The conversion is tested; the stored value is never rewritten.
--   * Total fluorine is stored as a result of its own type and is NOT PFAS. Article 5(5)(c) asks for proof of the
--     fluorine quantity on request when total fluorine exceeds 50 mg/kg; it is not an exceedance. The code uses a
--     total-fluorine result only as an upper bound for PFAS and never feeds a value above 50 mg/kg into a rule.
--   * The identification table records the MEDIUM. A QR code or other data carrier satisfies Article 15(6) and
--     does not satisfy Article 15(5), which lists no carrier. The medium is stored so the distinction is data,
--     not a convention in code. `packaging_operators.type_number` (045) carries no medium and is not read for
--     Article 15(5).
--   * Every foreign key into `packaging` cascades. The runtime principal cannot delete packaging; only the
--     demonstration reset can (`reset_openppwr_demo_tenant`), tenant-wide. Without the cascade a demonstration
--     tenant that recorded one result could not be reset, which is the defect migrations 006, 044 and 046 each
--     fixed once. Because the foreign keys cascade, the reset function needs no change and migration 046's
--     assertion (no non-cascading reference to `packaging` outside the reset body) holds. The reference to
--     `components` does not cascade and does not need to: the reset deletes `packaging` before `components`,
--     and these rows go with `packaging`. The reference to `evidence_files` is SET NULL, because the reset
--     deletes evidence BEFORE packaging and a restricting reference would stop it.
--
-- What it refuses to do
--
--   * It does not decide compliance and encodes no threshold. The limits live in the rule package.
--   * It does not apply measurement uncertainty. `expanded_uncertainty` is stored and not used: Article 5 states
--     no margin and no rounding rule (see docs/regulatory/K1_RULE_PACK.md, open point 3).
--   * It does not store whether a crystal glass derogation applies on a date. It stores the facts (crystal glass
--     entirely, partly or not at all; the conditions of Articles 5b and 5c of Decision 2001/171/EC met or not;
--     the manufacture date) and the code decides for the assessment date.
--
-- Expand-only: five new tables, five new nullable columns on `packaging`. No existing column, constraint,
-- table or function is changed. An application image from before this migration keeps running.
-- Rollback of the image needs no schema action. To remove the objects, drop the five tables in reverse order of
-- creation and the five columns.

BEGIN;

-- ---------------------------------------------------------------------------------------------------
-- 1. Facts about the packaging itself
ALTER TABLE packaging
  ADD COLUMN food_contact boolean,
  ADD COLUMN food_contact_basis text CHECK (food_contact_basis IS NULL OR food_contact_basis IN ('intended_use_record', 'supplier_declaration', 'producer_declaration')),
  ADD COLUMN crystal_glass text CHECK (crystal_glass IS NULL OR crystal_glass IN ('none', 'partial', 'entire')),
  ADD COLUMN crystal_glass_conditions_met boolean,
  ADD COLUMN crystal_glass_manufactured_on date;

ALTER TABLE packaging
  ADD CONSTRAINT packaging_food_contact_basis_needs_value CHECK (food_contact_basis IS NULL OR food_contact IS NOT NULL),
  ADD CONSTRAINT packaging_crystal_glass_facts_need_crystal CHECK (
    (crystal_glass_conditions_met IS NULL AND crystal_glass_manufactured_on IS NULL) OR crystal_glass IN ('partial', 'entire'));

COMMENT ON COLUMN packaging.food_contact IS 'Whether the packaging comes into contact with food. Three states: true, false, and NULL (not established). There is no default on purpose: NULL is not "false", and the PFAS limits of Article 5(5) are read only when this is true.';
COMMENT ON COLUMN packaging.food_contact_basis IS 'Where the food-contact statement comes from. Only present when food_contact is stated.';
COMMENT ON COLUMN packaging.crystal_glass IS 'Whether the packaging is made of crystal glass (Annex I to Directive 69/493/EEC): none, partially, or entirely. NULL means it is not recorded, which is not "none": the crystal glass derogation of Decision (EU) 2026/1948 then cannot be ruled out.';
COMMENT ON COLUMN packaging.crystal_glass_conditions_met IS 'Whether the conditions of Articles 5b and 5c of Decision 2001/171/EC are met (lead only as far as necessary, surface barrier, producer marking, free return, closed-loop records). NULL = not established; the derogation then cannot be relied on and the limit result stays UNKNOWN.';
COMMENT ON COLUMN packaging.crystal_glass_manufactured_on IS 'Date of manufacture. Crystal glass packaging with lead may be manufactured only until 2028-12-31 under the derogation.';

-- ---------------------------------------------------------------------------------------------------
-- 2. Heavy metals per component (Article 5(4))
CREATE TABLE packaging_heavy_metal_results (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  -- Insertion order, strictly increasing. A timestamp can tie inside one transaction; this cannot.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  component_id text NOT NULL,
  metal text NOT NULL CHECK (metal IN ('lead', 'cadmium', 'mercury', 'hexavalent_chromium')),
  -- The reported number, in `value_unit`. NULL exactly when the result is below the detection limit.
  value numeric(18,6) CHECK (value IS NULL OR value >= 0),
  value_unit text NOT NULL CHECK (value_unit IN ('mg/kg', 'ppm', 'ug/kg', 'ppb', 'g/kg', 'percent_mass')),
  value_qualifier text NOT NULL CHECK (value_qualifier IN ('measured', 'below_detection_limit', 'declared')),
  -- In the same unit as `value_unit`.
  detection_limit numeric(18,6) CHECK (detection_limit IS NULL OR detection_limit > 0),
  evidence_id uuid,
  measured_on date,
  expires_on date,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, component_id) REFERENCES components (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_heavy_metal_results_identity UNIQUE (tenant_id, id, packaging_id, component_id, metal),
  FOREIGN KEY (tenant_id, supersedes_id, packaging_id, component_id, metal)
    REFERENCES packaging_heavy_metal_results (tenant_id, id, packaging_id, component_id, metal),
  CONSTRAINT packaging_heavy_metal_results_shape CHECK (
    (value_qualifier = 'below_detection_limit' AND value IS NULL AND detection_limit IS NOT NULL)
    OR (value_qualifier <> 'below_detection_limit' AND value IS NOT NULL)),
  CONSTRAINT packaging_heavy_metal_results_expiry_ordered CHECK (expires_on IS NULL OR measured_on IS NULL OR expires_on >= measured_on),
  CONSTRAINT packaging_heavy_metal_results_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_heavy_metal_results_supersedes_once ON packaging_heavy_metal_results (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_heavy_metal_results_by_packaging ON packaging_heavy_metal_results (tenant_id, packaging_id, component_id, metal, seq);

COMMENT ON TABLE packaging_heavy_metal_results IS 'Article 5(4): one row per reported result for a metal in a packaging component. Append-only; a correction is a new row naming the row it supersedes.';
COMMENT ON COLUMN packaging_heavy_metal_results.value IS 'Reported value in value_unit. NULL only when value_qualifier is below_detection_limit, in which case detection_limit is the upper bound. Zero is a measurement, not an absence.';

-- ---------------------------------------------------------------------------------------------------
-- 3. PFAS per laboratory sample (Article 5(5))
CREATE TABLE packaging_pfas_results (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  component_id text,
  sample_id text NOT NULL CHECK (length(btrim(sample_id)) BETWEEN 1 AND 128),
  analysis_type text NOT NULL CHECK (analysis_type IN ('single_pfas', 'targeted_sum', 'total_fluorine', 'organic_fluorine')),
  substance_name text CHECK (substance_name IS NULL OR length(btrim(substance_name)) BETWEEN 1 AND 200),
  cas_number text CHECK (cas_number IS NULL OR length(btrim(cas_number)) BETWEEN 1 AND 32),
  value numeric(18,6) CHECK (value IS NULL OR value >= 0),
  value_unit text NOT NULL CHECK (value_unit IN ('mg/kg', 'ppm', 'ug/kg', 'ppb', 'g/kg', 'percent_mass')),
  value_qualifier text NOT NULL CHECK (value_qualifier IN ('measured', 'below_detection_limit', 'declared')),
  detection_limit numeric(18,6) CHECK (detection_limit IS NULL OR detection_limit > 0),
  -- Stored, not applied: Article 5 states no margin and no rounding rule.
  expanded_uncertainty numeric(18,6) CHECK (expanded_uncertainty IS NULL OR expanded_uncertainty >= 0),
  includes_polymeric_pfas boolean,
  laboratory_accredited boolean,
  evidence_id uuid,
  measured_on date,
  expires_on date,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, component_id) REFERENCES components (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_pfas_results_identity UNIQUE (tenant_id, id, packaging_id, sample_id, analysis_type),
  FOREIGN KEY (tenant_id, supersedes_id, packaging_id, sample_id, analysis_type)
    REFERENCES packaging_pfas_results (tenant_id, id, packaging_id, sample_id, analysis_type),
  CONSTRAINT packaging_pfas_results_shape CHECK (
    (value_qualifier = 'below_detection_limit' AND value IS NULL AND detection_limit IS NOT NULL)
    OR (value_qualifier <> 'below_detection_limit' AND value IS NOT NULL)),
  -- A single-PFAS result names its substance; the other three describe a sample as a whole and do not.
  CONSTRAINT packaging_pfas_results_substance_named CHECK (
    (analysis_type = 'single_pfas' AND substance_name IS NOT NULL) OR (analysis_type <> 'single_pfas' AND substance_name IS NULL AND cas_number IS NULL)),
  CONSTRAINT packaging_pfas_results_expiry_ordered CHECK (expires_on IS NULL OR measured_on IS NULL OR expires_on >= measured_on),
  CONSTRAINT packaging_pfas_results_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_pfas_results_supersedes_once ON packaging_pfas_results (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_pfas_results_by_packaging ON packaging_pfas_results (tenant_id, packaging_id, sample_id, analysis_type, seq);

COMMENT ON TABLE packaging_pfas_results IS 'Article 5(5): one row per reported PFAS result for a laboratory sample. analysis_type single_pfas and targeted_sum feed limits (a) and (b); organic_fluorine feeds limit (c); total_fluorine is NOT PFAS and is used only as an upper bound for (c). Append-only.';

-- ---------------------------------------------------------------------------------------------------
-- 4. Environmental claims (Article 14)
CREATE TABLE packaging_environmental_claims (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  packaging_id text NOT NULL,
  claim_text text NOT NULL CHECK (length(btrim(claim_text)) BETWEEN 1 AND 2000),
  characteristic text CHECK (characteristic IS NULL OR length(btrim(characteristic)) BETWEEN 1 AND 200),
  -- Nullable: a claim that does not say what it refers to is a finding for the rule (Article 14, point (b)),
  -- not a reason to refuse the record.
  scope text CHECK (scope IS NULL OR scope IN ('packaging_unit', 'part_of_packaging_unit', 'all_packaging_of_operator')),
  part_reference text CHECK (part_reference IS NULL OR length(btrim(part_reference)) BETWEEN 1 AND 200),
  -- Whether the claim concerns a characteristic going beyond the applicable minimum requirement (point (a)).
  -- Nullable for the same reason; only an explicit true counts as declared.
  declared_beyond_minimum boolean,
  minimum_requirement_reference text CHECK (minimum_requirement_reference IS NULL OR length(btrim(minimum_requirement_reference)) BETWEEN 1 AND 500),
  criterion_or_method_reference text CHECK (criterion_or_method_reference IS NULL OR length(btrim(criterion_or_method_reference)) BETWEEN 1 AND 500),
  evidence_id uuid,
  recorded_by uuid NOT NULL,
  -- clock_timestamp(), not now(): the review attestation compares its time with the time of the latest claim,
  -- and now() is frozen for a whole transaction.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_environmental_claims_part_needs_scope CHECK (part_reference IS NULL OR scope = 'part_of_packaging_unit')
);

CREATE INDEX packaging_environmental_claims_by_packaging ON packaging_environmental_claims (tenant_id, packaging_id, created_at);

COMMENT ON TABLE packaging_environmental_claims IS 'Article 14: the environmental claims made about a packaging. The data layer counts claims that are not declared beyond the minimum or that do not state their scope; it cannot check that a claim is true.';

CREATE TABLE packaging_claims_reviews (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  packaging_id text NOT NULL,
  reviewed_by uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX packaging_claims_reviews_by_packaging ON packaging_claims_reviews (tenant_id, packaging_id, reviewed_at);

COMMENT ON TABLE packaging_claims_reviews IS 'The explicit statement that the claims register of a packaging was reviewed, including a register with no claims. Without a row the register is not reviewed: an empty register that nobody looked at is not "no claims". A claim recorded after the latest review makes the review stale.';

-- ---------------------------------------------------------------------------------------------------
-- 5. Article 15(5) identification
CREATE TABLE packaging_identification (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  packaging_id text NOT NULL,
  element text NOT NULL CHECK (length(btrim(element)) BETWEEN 1 AND 128),
  element_kind text NOT NULL CHECK (element_kind IN ('type_number', 'batch_number', 'serial_number', 'other_identifier')),
  -- Article 15(5) accepts the packaging itself, or an accompanying document when the size or nature of the
  -- packaging does not allow it. A data carrier (a QR code) satisfies Article 15(6), not Article 15(5).
  medium text NOT NULL CHECK (medium IN ('on_packaging', 'data_carrier', 'accompanying_document')),
  -- Why the element could not be borne by the packaging. Only meaningful for an accompanying document.
  accompanying_document_reason text CHECK (accompanying_document_reason IS NULL OR length(btrim(accompanying_document_reason)) BETWEEN 1 AND 500),
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT packaging_identification_reason_needs_document CHECK (accompanying_document_reason IS NULL OR medium = 'accompanying_document')
);

CREATE INDEX packaging_identification_by_packaging ON packaging_identification (tenant_id, packaging_id);

COMMENT ON TABLE packaging_identification IS 'Article 15(5): a type, batch or serial number or other identification element, and the medium that carries it. A data_carrier medium does not satisfy Article 15(5).';

-- ---------------------------------------------------------------------------------------------------
-- 6. Row-level security and the grant: the same shape as every other tenant table, runtime principal only,
-- SELECT and INSERT (append-only, see the header).
DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'packaging_heavy_metal_results', 'packaging_pfas_results', 'packaging_environmental_claims',
    'packaging_claims_reviews', 'packaging_identification'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 7. Assertions: fail the migration rather than ship a table that is isolated by convention only, or a
-- packaging reference that would break the demonstration reset.
DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'packaging_heavy_metal_results', 'packaging_pfas_results', 'packaging_environmental_claims',
    'packaging_claims_reviews', 'packaging_identification'
  ]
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
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') THEN
      RAISE EXCEPTION 'openppwr_app must not update or delete %: results are append-only', v_table;
    END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_table;
    END IF;
  END LOOP;

  -- Every reference into `packaging` from these tables must cascade, otherwise the demonstration reset
  -- (which deletes packaging tenant-wide and does not know these tables) fails with a foreign key violation.
  SELECT string_agg(DISTINCT cl.relname, ', ') INTO v_problem
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_class ref ON ref.oid = c.confrelid
   WHERE c.contype = 'f'
     AND ref.relname = 'packaging'
     AND c.confdeltype <> 'c'
     AND cl.relname IN ('packaging_heavy_metal_results', 'packaging_pfas_results', 'packaging_environmental_claims',
                        'packaging_claims_reviews', 'packaging_identification');
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference packaging without cascade: %', v_problem;
  END IF;
END
$assert$;

COMMIT;
