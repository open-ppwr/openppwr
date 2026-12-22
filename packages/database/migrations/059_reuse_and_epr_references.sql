-- SPDX-License-Identifier: Apache-2.0
-- 059 — Article 11(1): the facts behind "reusable packaging"; Article 12(9): the reference to the extended producer
-- responsibility registration; and the single-use beverage bottle fact that Article 7(1) needs
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040,
-- Official Journal L, 2025/40, 22.1.2025, English):
--
--   Article 11(1)  "Packaging placed on the market from 11 February 2025 shall be considered to be reusable where it
--                  fulfils all of the following requirements: (a) it has been conceived, designed and placed on the
--                  market with the objective to be re-used multiple times; (b) it has been conceived and designed to
--                  accomplish as many rotations as possible under normally predictable conditions of use; (c) it
--                  fulfils applicable requirements regarding consumer health, safety and hygiene; (d) it can be
--                  emptied or unloaded without being damaged in a way that would prevent its further function and
--                  re-use; (e) it is capable of being emptied, unloaded, refilled or reloaded while maintaining the
--                  quality and safety of the packaged product [...]; (f) it is capable of being reconditioned in
--                  accordance with Part B of Annex VI, while maintaining its ability to perform its intended
--                  function; (g) it allows for affixing of labels and the provision of information [...]; (h) it can
--                  be emptied, unloaded, refilled or reloaded without risk to the health and safety of those
--                  responsible for doing so; and (i) it fulfils the requirements specific to recyclable packaging set
--                  out in Article 6, so that it can be recycled when it becomes waste."
--   Article 11(2)  the Commission is to adopt, by 12 February 2027, a delegated act "establishing a minimum number for
--                  the rotations for reusable packaging, for the purpose of paragraph 1, point (b)". Not adopted as of
--                  2026-12-21.
--   Article 11(3)  "Compliance with the requirements set out in paragraph 1 of this Article shall be demonstrated in
--                  the technical information concerning the packaging referred to in Annex VII."
--   Article 12(9)  "By 12 February 2027, packaging included in an extended producer responsibility scheme may be
--                  identified throughout the territory of the Member States in which that scheme or system applies.
--                  Such identification shall be achieved only by means of a corresponding symbol in a QR code or other
--                  standardised, open, digital-marking technology in order to indicate that the producer fulfils its
--                  extended producer responsibility obligations. [...]"
--   Article 7(1)   the minimum recycled content differs for "single-use plastic beverage bottles" (30 % in 7(1)(c), 65 %
--                  in 7(2)(c)); Article 3 defines them as "beverage bottles listed in Part F of the Annex to Directive
--                  (EU) 2019/904".
--
-- What the text fixes and what it leaves open:
--
--   * "Reusable" is a conjunction of nine requirements, (a) to (i). Each is a separate fact with its own date, its
--     own evidence and its own correction history, so the register can show which of the nine is stated, which is
--     stated as not met and which is silent. A single "reusable" flag, which is what `packaging.reusable` (migration
--     042) is, cannot. The database does not conclude "reusable" from the nine rows; that is a rule's job, and
--     `packaging.reusable` is untouched.
--   * Requirement (b) asks for "as many rotations as possible". No number is set: the minimum of Article 11(2) is
--     a delegated act that does not exist yet. The table stores the number of rotations the operator declares and
--     compares it with nothing. It does not store a minimum, and the day the act exists the minimum belongs in a rule
--     package, not in a column. The declared number has no stated basis in the text (design target, measurement or
--     average estimate); no basis column is invented.
--   * Requirement (i) points to Article 6; the table holds the operator's statement of it and does not check
--     recyclability.
--   * Article 11(3) puts the demonstration in the Annex VII technical information. Each condition row can point at the
--     stored file that documents it; the Regulation names no other form of proof.
--   * The re-use system is a defined term (Article 3: "the organisational, technical or financial arrangements,
--     together with incentives, that allow re-use either in a closed loop or open loop system, such as a deposit and
--     return system") and Annex VI defines closed loop, open loop and system operator. Article 11(1) itself names no
--     system, but Article 12(2) and the rotation count both presuppose one, so a packaging is linked to the system it
--     circulates in. The register states only what Annex VI defines: the loop type and the system operator, both
--     nullable.
--   * Article 12(9) is permissive ("may be identified") and its register is national: the producer registers in each
--     Member State where it first makes packaging available (Article 44(2)), and the scheme applies "throughout the
--     territory of the Member States in which that scheme or system applies". The reference is therefore per packaging
--     and per Member State, and hangs from the packaging's market (migration 056). The format of the registration
--     number is for an implementing act under Article 44(14) that had not been adopted when this was written, so the
--     reference is free text, bounded in length, and not unique (the same position migration 045 takes for
--     `economic_operators.producer_registry_number`). The symbol itself is the Commission's to define under
--     Article 12(6); the table records only whether the packaging carries identification of this kind.
--   * The single-use beverage bottle fact is a nullable boolean on `packaging`, next to `reusable` (042), `food_contact`
--     (047) and `contact_sensitivity` (043). NULL = not stated, which is neither "is a bottle" nor "is not". The
--     definition points at Directive (EU) 2019/904, Part F; this schema holds the statement, not the list.
--
-- Missing data is NULL and never a default. A condition has no "unknown" value: an unstated condition has no row.
-- `condition_met` is NOT NULL because a row exists only when the operator stated the condition one way or the other.
--
-- Shape: the same as migrations 050, 052, 054 and 056. The four new tables are append-only: a correction is a new row
-- naming the row it replaces (`supersedes_id`), a unique index lets a row be replaced once, `openppwr_app` holds SELECT
-- and INSERT and nothing else. Where the Article implies a single current answer (one declaration per packaging, one
-- statement per condition, one reference per Member State) a partial unique index allows exactly one ORIGINAL row,
-- which with the supersede key leaves exactly one row that has not been replaced.
--
-- Existing objects. `packaging` gains one nullable column and nothing else changes. No default, no constraint, no
-- privilege change: `openppwr_app` already holds table-level INSERT and UPDATE on `packaging`, which covers the new
-- column. An application image from before this migration never names it and keeps running.
--
-- Foreign keys into `packaging` cascade on delete (migration 045: only the demonstration reset deletes packaging).
-- `reuse_systems` is not packaging data and is not deleted by that reset.
--
-- Rollback of the image needs no schema action. To remove the objects: drop the views, then the tables in reverse
-- order, then the `packaging` column.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. The single-use beverage bottle fact (Article 7(1)(c) and 7(2)(c)).
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE packaging ADD COLUMN single_use_beverage_bottle boolean;

COMMENT ON COLUMN packaging.single_use_beverage_bottle IS 'Article 7(1)(c) and 7(2)(c), Article 3: whether the packaging is a "single-use plastic beverage bottle", that is a beverage bottle listed in Part F of the Annex to Directive (EU) 2019/904. It selects the 30 % (2030) and 65 % (2040) recycled-content category over the other plastic categories. Stated by the operator; NULL = not stated, which is neither true nor false, and no category that depends on it can then be decided.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. Re-use systems (Article 3 definition; Annex VI definitions of closed loop, open loop and system operator).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE reuse_systems (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  system_name text NOT NULL CHECK (length(btrim(system_name)) BETWEEN 1 AND 300),
  loop_type text CHECK (loop_type IS NULL OR loop_type IN ('closed_loop', 'open_loop')),
  system_operator_id uuid,
  description text CHECK (description IS NULL OR length(btrim(description)) BETWEEN 1 AND 2000),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, system_operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT reuse_systems_supersedes_same_tenant FOREIGN KEY (tenant_id, supersedes_id) REFERENCES reuse_systems (tenant_id, id),
  CONSTRAINT reuse_systems_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX reuse_systems_supersedes_once ON reuse_systems (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX reuse_systems_by_seq ON reuse_systems (tenant_id, seq);

COMMENT ON TABLE reuse_systems IS 'Article 3 ("re-use system": "the organisational, technical or financial arrangements, together with incentives, that allow re-use either in a closed loop or open loop system, such as a deposit and return system") and Annex VI (definitions of closed loop system, open loop system and system operator). The system a reusable packaging circulates in. Append-only; a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN reuse_systems.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN reuse_systems.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN reuse_systems.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN reuse_systems.system_name IS 'Article 3 ("re-use system"): the name by which the system is known. Free text.';
COMMENT ON COLUMN reuse_systems.loop_type IS 'Annex VI, definitions (b) and (c): closed_loop = "reusable packaging is circulated by a system operator or a co-operating group of system participants without the change of the ownership of packaging"; open_loop = "reusable packaging circulates amongst an unspecified number of system participants, and the ownership of the packaging changes at one or more points". NULL = not stated.';
COMMENT ON COLUMN reuse_systems.system_operator_id IS 'Annex VI, definition (d): the "system operator", "any natural or legal person who is a system participant and manages a re-use system". NULL = not stated; Article 12(3) treats open loop systems "which do not have a system operator" differently, so NULL is not read as "has none".';
COMMENT ON COLUMN reuse_systems.description IS 'Article 3 ("re-use system"): the arrangements and incentives, in the operator''s words. Free text.';
COMMENT ON COLUMN reuse_systems.evidence_id IS 'Article 3 ("re-use system"): the stored file that documents the system (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN reuse_systems.supersedes_id IS 'Not an Article item. The system record this row corrects. NULL for an original record.';
COMMENT ON COLUMN reuse_systems.recorded_by IS 'Not an Article item. Identity that recorded the system.';
COMMENT ON COLUMN reuse_systems.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 3. Declaration of the system and the rotations (Article 11(1)(b); the minimum of Article 11(2) is not adopted).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_reuse_declarations (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  reuse_system_id uuid,
  rotations_declared integer CHECK (rotations_declared IS NULL OR rotations_declared BETWEEN 1 AND 1000000),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, reuse_system_id) REFERENCES reuse_systems (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  -- A declaration that states neither a system nor a number says nothing.
  CONSTRAINT packaging_reuse_declarations_states_something CHECK (reuse_system_id IS NOT NULL OR rotations_declared IS NOT NULL),
  CONSTRAINT packaging_reuse_declarations_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT packaging_reuse_declarations_supersedes_same_packaging
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES packaging_reuse_declarations (tenant_id, id, packaging_id),
  CONSTRAINT packaging_reuse_declarations_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_reuse_declarations_one_original ON packaging_reuse_declarations (tenant_id, packaging_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_reuse_declarations_supersedes_once ON packaging_reuse_declarations (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_reuse_declarations_by_packaging ON packaging_reuse_declarations (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_reuse_declarations IS 'Article 11(1)(b) and Article 12(2): the re-use system a reusable packaging circulates in and the number of rotations the operator declares for it. The minimum number of rotations of Article 11(2) is a delegated act that does not exist yet, and nothing here is compared with it. One current declaration per packaging; append-only, a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN packaging_reuse_declarations.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_reuse_declarations.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_reuse_declarations.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_reuse_declarations.packaging_id IS 'Article 11(1): the packaging that is to be "considered to be reusable".';
COMMENT ON COLUMN packaging_reuse_declarations.reuse_system_id IS 'Article 12(2) and Article 3 ("re-use system"): the re-use system the packaging circulates in. NULL = not stated.';
COMMENT ON COLUMN packaging_reuse_declarations.rotations_declared IS 'Article 11(1)(b): the number of rotations the operator declares the packaging has been conceived and designed to accomplish "under normally predictable conditions of use". Stated by the operator. The text sets no number and gives no basis; the minimum of Article 11(2) is not yet adopted. NULL = not stated, never 0.';
COMMENT ON COLUMN packaging_reuse_declarations.evidence_id IS 'Article 11(3): the stored file in which the declaration is demonstrated (the technical information referred to in Annex VII). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN packaging_reuse_declarations.supersedes_id IS 'Not an Article item. The declaration this row corrects, which must concern the same packaging. NULL for an original; at most one original exists per packaging.';
COMMENT ON COLUMN packaging_reuse_declarations.recorded_by IS 'Not an Article item. Identity that recorded the declaration.';
COMMENT ON COLUMN packaging_reuse_declarations.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 4. The nine requirements of Article 11(1), one fact each.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_reuse_conditions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  condition_kind text NOT NULL CHECK (condition_kind IN (
    'art_11_1_a_reuse_objective',
    'art_11_1_b_rotations_designed',
    'art_11_1_c_health_safety_hygiene',
    'art_11_1_d_emptied_without_damage',
    'art_11_1_e_refill_keeps_quality_and_safety',
    'art_11_1_f_reconditioning_annex_vi_part_b',
    'art_11_1_g_labels_and_information',
    'art_11_1_h_handling_without_risk',
    'art_11_1_i_recyclable_art_6')),
  -- true or false as stated; there is no default and no "unknown" value. An unstated condition has no row.
  condition_met boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_reuse_conditions_identity UNIQUE (tenant_id, id, packaging_id, condition_kind),
  -- A correction names a statement of the same packaging and the same requirement.
  CONSTRAINT packaging_reuse_conditions_supersedes_same_condition
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id, condition_kind)
    REFERENCES packaging_reuse_conditions (tenant_id, id, packaging_id, condition_kind),
  CONSTRAINT packaging_reuse_conditions_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_reuse_conditions_one_original ON packaging_reuse_conditions (tenant_id, packaging_id, condition_kind) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_reuse_conditions_supersedes_once ON packaging_reuse_conditions (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_reuse_conditions_by_packaging ON packaging_reuse_conditions (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_reuse_conditions IS 'Article 11(1)(a) to (i): one requirement of reusable packaging, stated met or not met by the operator, with the date and the evidence. The nine are cumulative ("all of the following"); the database does not conclude "reusable" from them. One current statement per packaging and requirement; append-only, a correction is a new row naming the row it replaces. No row means not stated.';
COMMENT ON COLUMN packaging_reuse_conditions.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_reuse_conditions.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_reuse_conditions.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_reuse_conditions.packaging_id IS 'Article 11(1): the packaging that "shall be considered to be reusable where it fulfils all of the following requirements".';
COMMENT ON COLUMN packaging_reuse_conditions.condition_kind IS 'Article 11(1)(a) to (i), named by the letter: a_reuse_objective (conceived, designed and placed on the market to be re-used multiple times), b_rotations_designed (as many rotations as possible under normally predictable conditions), c_health_safety_hygiene (applicable consumer health, safety and hygiene requirements), d_emptied_without_damage (emptied or unloaded without damage that prevents further function and re-use), e_refill_keeps_quality_and_safety (emptied, unloaded, refilled or reloaded while maintaining quality and safety of the packaged product), f_reconditioning_annex_vi_part_b (capable of being reconditioned in accordance with Part B of Annex VI), g_labels_and_information (allows affixing of labels and provision of information), h_handling_without_risk (emptied, unloaded, refilled or reloaded without risk to those responsible), i_recyclable_art_6 (fulfils the requirements specific to recyclable packaging of Article 6). The word after the letter is a reminder, not the text.';
COMMENT ON COLUMN packaging_reuse_conditions.condition_met IS 'Article 11(1): true when the operator states the requirement is fulfilled, false when it states it is not. No default; an unstated requirement has no row.';
COMMENT ON COLUMN packaging_reuse_conditions.stated_on IS 'Article 11(1): the date the operator made the statement. The Article sets no date; this is the date of the statement, not of the design.';
COMMENT ON COLUMN packaging_reuse_conditions.evidence_id IS 'Article 11(3): the stored file in which compliance with the requirement is demonstrated (the technical information referred to in Annex VII). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN packaging_reuse_conditions.supersedes_id IS 'Not an Article item. The statement this row corrects, which must concern the same packaging and the same requirement. NULL for an original; at most one original exists per packaging and requirement.';
COMMENT ON COLUMN packaging_reuse_conditions.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_reuse_conditions.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 5. The reference to the extended producer responsibility registration (Article 12(9), Article 44(2)), per Member State.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_epr_references (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  market_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  producer_operator_id uuid,
  registration_reference text CHECK (registration_reference IS NULL OR length(btrim(registration_reference)) BETWEEN 1 AND 128),
  -- NULL = not stated. true = the packaging is identified as included in the scheme by a symbol in a data carrier.
  identified_by_data_carrier boolean,
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  -- The reference belongs to a market of this packaging, in the country it names. Any version of the market row
  -- identifies the same packaging and country (a correction cannot change them, migration 056).
  FOREIGN KEY (tenant_id, market_id, packaging_id, country_code) REFERENCES packaging_markets (tenant_id, id, packaging_id, country_code) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, producer_operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  -- A row that states neither a registration nor an identification says nothing.
  CONSTRAINT packaging_epr_references_states_something CHECK (registration_reference IS NOT NULL OR identified_by_data_carrier IS NOT NULL),
  CONSTRAINT packaging_epr_references_identity UNIQUE (tenant_id, id, packaging_id, country_code),
  CONSTRAINT packaging_epr_references_supersedes_same_market
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id, country_code)
    REFERENCES packaging_epr_references (tenant_id, id, packaging_id, country_code),
  CONSTRAINT packaging_epr_references_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_epr_references_one_original ON packaging_epr_references (tenant_id, packaging_id, country_code) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_epr_references_supersedes_once ON packaging_epr_references (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_epr_references_by_packaging ON packaging_epr_references (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_epr_references IS 'Article 12(9) and Article 44(2): the extended producer responsibility registration under which a packaging is made available in one Member State, and whether the packaging is identified as included in the scheme by a symbol in a data carrier. Per packaging and Member State, hanging from the market (056). Optional by the text ("may be identified"). One current reference per packaging and country; append-only, a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN packaging_epr_references.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_epr_references.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_epr_references.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_epr_references.packaging_id IS 'Article 12(9): "packaging included in an extended producer responsibility scheme".';
COMMENT ON COLUMN packaging_epr_references.market_id IS 'Article 12(9) and Article 44(2): the market (a row of packaging_markets, 056) of the Member State "in which that scheme or system applies". Must be a market of this packaging in country_code.';
COMMENT ON COLUMN packaging_epr_references.country_code IS 'Article 12(9) and Article 44(2): the Member State whose scheme and register apply (ISO 3166-1 alpha-2, shape checked only).';
COMMENT ON COLUMN packaging_epr_references.producer_operator_id IS 'Article 12(9) and Article 44(2): the producer "that fulfils its extended producer responsibility obligations" and is registered. NULL = not stated. Where a producer responsibility organisation fulfils the obligations on its behalf (Article 44(2)), who is named here is the operator''s statement; the text does not settle which of the two a symbol refers to.';
COMMENT ON COLUMN packaging_epr_references.registration_reference IS 'Article 44(2): the registration number granted by the register of this Member State. Free text, bounded only in length: the format is for an implementing act under Article 44(14) that had not been adopted on 2026-12-21. Not unique. NULL = not stated.';
COMMENT ON COLUMN packaging_epr_references.identified_by_data_carrier IS 'Article 12(9): whether the packaging is identified as included in the scheme "by means of a corresponding symbol in a QR code or other standardised, open, digital-marking technology". The identification is optional ("may"); false is a statement that it is not used here, NULL is not stated.';
COMMENT ON COLUMN packaging_epr_references.evidence_id IS 'Article 44(2): the stored file that documents the registration (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN packaging_epr_references.supersedes_id IS 'Not an Article item. The reference this row corrects, which must concern the same packaging and the same country. NULL for an original; at most one original exists per packaging and country.';
COMMENT ON COLUMN packaging_epr_references.recorded_by IS 'Not an Article item. Identity that recorded the reference.';
COMMENT ON COLUMN packaging_epr_references.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 6. Row-level security and grants.
-- ---------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['reuse_systems', 'packaging_reuse_declarations', 'packaging_reuse_conditions', 'packaging_epr_references']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

-- ---------------------------------------------------------------------------------------------------------
-- 7. Reading what still stands.
-- ---------------------------------------------------------------------------------------------------------

CREATE VIEW reuse_systems_current WITH (security_invoker = true) AS
  SELECT r.* FROM reuse_systems r WHERE NOT EXISTS (SELECT 1 FROM reuse_systems s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);
CREATE VIEW packaging_reuse_declarations_current WITH (security_invoker = true) AS
  SELECT d.* FROM packaging_reuse_declarations d WHERE NOT EXISTS (SELECT 1 FROM packaging_reuse_declarations s WHERE s.tenant_id = d.tenant_id AND s.supersedes_id = d.id);
CREATE VIEW packaging_reuse_conditions_current WITH (security_invoker = true) AS
  SELECT c.* FROM packaging_reuse_conditions c WHERE NOT EXISTS (SELECT 1 FROM packaging_reuse_conditions s WHERE s.tenant_id = c.tenant_id AND s.supersedes_id = c.id);
CREATE VIEW packaging_epr_references_current WITH (security_invoker = true) AS
  SELECT e.* FROM packaging_epr_references e WHERE NOT EXISTS (SELECT 1 FROM packaging_epr_references s WHERE s.tenant_id = e.tenant_id AND s.supersedes_id = e.id);

COMMENT ON VIEW reuse_systems_current IS 'Re-use systems not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW packaging_reuse_declarations_current IS 'Re-use declarations not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW packaging_reuse_conditions_current IS 'Article 11(1) statements not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW packaging_epr_references_current IS 'EPR references not replaced by a correction. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON reuse_systems_current, packaging_reuse_declarations_current, packaging_reuse_conditions_current, packaging_epr_references_current FROM PUBLIC;
GRANT SELECT ON reuse_systems_current, packaging_reuse_declarations_current, packaging_reuse_conditions_current, packaging_epr_references_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 8. Audit actions.
-- ---------------------------------------------------------------------------------------------------------

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('reuse_system.recorded', 'openppwr_app'),
  ('reuse_system.corrected', 'openppwr_app'),
  ('packaging.reuse_declaration_recorded', 'openppwr_app'),
  ('packaging.reuse_declaration_corrected', 'openppwr_app'),
  ('packaging.reuse_condition_recorded', 'openppwr_app'),
  ('packaging.reuse_condition_corrected', 'openppwr_app'),
  ('packaging.epr_reference_recorded', 'openppwr_app'),
  ('packaging.epr_reference_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------
-- 9. Assertions.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_tables text[] := ARRAY['reuse_systems', 'packaging_reuse_declarations', 'packaging_reuse_conditions', 'packaging_epr_references'];
  v_views text[] := ARRAY['reuse_systems_current', 'packaging_reuse_declarations_current', 'packaging_reuse_conditions_current', 'packaging_epr_references_current'];
  v_once text[] := ARRAY['reuse_systems_supersedes_once', 'packaging_reuse_declarations_supersedes_once', 'packaging_reuse_conditions_supersedes_once', 'packaging_epr_references_supersedes_once'];
  v_supersede_fks text[] := ARRAY['reuse_systems_supersedes_same_tenant', 'packaging_reuse_declarations_supersedes_same_packaging', 'packaging_reuse_conditions_supersedes_same_condition', 'packaging_epr_references_supersedes_same_market'];
  v_supersede_widths integer[] := ARRAY[2, 3, 4, 4];
  v_originals text[] := ARRAY['packaging_reuse_declarations_one_original', 'packaging_reuse_conditions_one_original', 'packaging_epr_references_one_original'];
  v_name text;
  v_index integer;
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
  END LOOP;

  FOR v_index IN 1 .. cardinality(v_once)
  LOOP
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_once[v_index]
       AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "replace only once" index % is missing or is not unique and partial', v_once[v_index];
    END IF;
    SELECT count(*) INTO v_count FROM pg_constraint
     WHERE conname = v_supersede_fks[v_index] AND contype = 'f' AND cardinality(conkey) = v_supersede_widths[v_index];
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the supersede foreign key % is missing or does not cover % columns', v_supersede_fks[v_index], v_supersede_widths[v_index];
    END IF;
  END LOOP;

  FOREACH v_name IN ARRAY v_originals
  LOOP
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_name AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "one original" index % is missing or is not unique and partial', v_name;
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

  -- Every reference into `packaging` or `packaging_markets` cascades, otherwise the demonstration reset (046) fails.
  SELECT string_agg(DISTINCT c.conname, ', ') INTO v_problem
    FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conrelid = ANY (ARRAY['packaging_reuse_declarations'::regclass, 'packaging_reuse_conditions'::regclass, 'packaging_epr_references'::regclass])
     AND c.confrelid = ANY (ARRAY['packaging'::regclass, 'packaging_markets'::regclass]) AND c.confdeltype <> 'c';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference packaging or its markets without cascade: %', v_problem;
  END IF;

  -- The new packaging column is nullable and has no default: an unstated bottle fact must not read as "no bottle".
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'packaging'
              AND column_name = 'single_use_beverage_bottle' AND (is_nullable = 'NO' OR column_default IS NOT NULL)) THEN
    RAISE EXCEPTION 'packaging.single_use_beverage_bottle is NOT NULL or has a default';
  END IF;
  IF NOT has_column_privilege('openppwr_app', 'packaging', 'single_use_beverage_bottle', 'INSERT') THEN
    RAISE EXCEPTION 'openppwr_app cannot write packaging.single_use_beverage_bottle';
  END IF;
  IF coalesce(col_description('packaging'::regclass,
       (SELECT attnum FROM pg_attribute WHERE attrelid = 'packaging'::regclass AND attname = 'single_use_beverage_bottle')), '') !~ 'Article 7\(1\)' THEN
    RAISE EXCEPTION 'packaging.single_use_beverage_bottle does not cite Article 7(1)';
  END IF;

  -- Nine requirements, as many as the Article lists.
  IF (SELECT count(*) FROM regexp_matches(pg_get_constraintdef((SELECT oid FROM pg_constraint
        WHERE conrelid = 'packaging_reuse_conditions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%art_11_1_a_reuse_objective%')), 'art_11_1_[a-i]_', 'g')) <> 9 THEN
    RAISE EXCEPTION 'the requirement kinds are not exactly the nine of Article 11(1)';
  END IF;

  IF (SELECT count(*) FROM audit_action_registry
       WHERE allowed_principal = 'openppwr_app'
         AND action_pattern IN ('reuse_system.recorded', 'reuse_system.corrected',
                                'packaging.reuse_declaration_recorded', 'packaging.reuse_declaration_corrected',
                                'packaging.reuse_condition_recorded', 'packaging.reuse_condition_corrected',
                                'packaging.epr_reference_recorded', 'packaging.epr_reference_corrected')) <> 8 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
