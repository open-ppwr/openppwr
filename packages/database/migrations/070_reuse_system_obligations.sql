-- SPDX-License-Identifier: Apache-2.0
-- 070 - Articles 26 and 27 and Annex VI, Parts A and B: what an operator states about the re-use system its reusable packaging
-- circulates in
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040, Official
-- Journal L, 2025/40, 22.1.2025, English):
--
--   Article 26(1)  "Economic operators who make reusable packaging available on the territory of a Member State for the first
--                  time shall ensure that a system is in place in that Member State for the re-use of that packaging which
--                  includes an incentive to ensure the collection of that packaging and which meets the requirements laid
--                  down in Annex VI. Those economic operators shall be considered to comply with this paragraph where they
--                  make use of existing re-use systems that are already in place in the Member States."
--   Article 26(2)  "The description of the system's compliance with requirements pursuant to paragraph 1 of this Article shall
--                  be drawn up as part of the technical documentation on reusable packaging to be provided pursuant to
--                  Article 11(3). For that purpose, the manufacturer shall request the relevant written confirmations from
--                  system participants set out in Annex VI."
--   Article 27     (1) participate in re-use systems that comply with Part A of Annex VI; (2) reconditioning "in accordance with
--                  Part B of Annex VI prior to offering it again for use by end users"; (4) in closed loop systems, return the
--                  packaging "to one or more of the collection points identified by the system participants".
--   Annex VI       Part A, points 1 (general: (a) to (i), with (b)(i)-(iii) and (d)(i)-(ix)), 2 (closed loop: (a) to (c)) and 3
--                  (open loop: (a) to (c)); "The open loop systems which do not have a system operator shall be exempt from
--                  points (b)(i), (e), (f) and (h). Open loop systems established prior to the entry into force of this
--                  Regulation shall be exempt from the requirements under points (a), (b)(i) and (ii), (e), (f) and (h)."
--                  Part B, points 1, 2(a) to (f), 3 and 4 (reconditioning).
--
-- Four registers, each append-only like 056-061: a row states what an operator said, a correction is a new row that names the
-- row it replaces (`supersedes_id`), `openppwr_app` holds SELECT and INSERT only. They hang from a row of `reuse_systems` (059);
-- a correction of the system is a new row of that table with a new identifier, so a statement belongs to the row it was made
-- against and a reader that wants the whole history follows the `supersedes_id` chain of the system.
--
-- Nothing here decides whether a system meets a point: the operator states it, and a missing statement is not "not met".
-- Point 1(c) of Part A refers to the minimum number of rotations "set out in the delegated act adopted pursuant to Article
-- 11(2)", which has not been adopted; the register accepts a statement for it and no rule reads it.
-- Point 3 of Part B ("Where necessary, cleaning and washing processes shall be carried out at different stages [...] and
-- repeated") is a condition on points 2(d) and is not a separate point of the register.

BEGIN;

CREATE TABLE reuse_system_facts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  reuse_system_id uuid NOT NULL,
  has_system_operator boolean,
  established_before_entry_into_force boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, reuse_system_id) REFERENCES reuse_systems (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT reuse_system_facts_states_something CHECK (has_system_operator IS NOT NULL OR established_before_entry_into_force IS NOT NULL),
  CONSTRAINT reuse_system_facts_identity UNIQUE (tenant_id, id, reuse_system_id),
  CONSTRAINT reuse_system_facts_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, reuse_system_id) REFERENCES reuse_system_facts (tenant_id, id, reuse_system_id),
  CONSTRAINT reuse_system_facts_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX reuse_system_facts_one_original ON reuse_system_facts (tenant_id, reuse_system_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX reuse_system_facts_supersedes_once ON reuse_system_facts (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX reuse_system_facts_by_subject ON reuse_system_facts (tenant_id, reuse_system_id, seq);

COMMENT ON TABLE reuse_system_facts IS 'Annex VI, Part A, point 1, last two subparagraphs: the two facts that exempt an open loop system from points of Part A - whether it has a system operator and whether it was established before the entry into force of the Regulation (11 February 2025). One current row per system; append-only, a correction is a new row naming the row it replaces. A fact that is not stated is NULL and is not read as "no".';
COMMENT ON COLUMN reuse_system_facts.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN reuse_system_facts.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN reuse_system_facts.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN reuse_system_facts.reuse_system_id IS 'Annex VI, Part A, point 1: the re-use system (a row of reuse_systems, 059) the facts are stated about.';
COMMENT ON COLUMN reuse_system_facts.has_system_operator IS 'Annex VI, Part A, point 1: whether the system has a "system operator" (definition (d)); "open loop systems which do not have a system operator" are exempt from points (b)(i), (e), (f) and (h). NULL = not stated, which is not read as "has none".';
COMMENT ON COLUMN reuse_system_facts.established_before_entry_into_force IS 'Annex VI, Part A, point 1: whether the system was established before the entry into force of the Regulation, 11 February 2025; such open loop systems are exempt from points (a), (b)(i) and (ii), (e), (f) and (h). NULL = not stated.';
COMMENT ON COLUMN reuse_system_facts.stated_on IS 'Article 26(1): the date the operator stated the facts.';
COMMENT ON COLUMN reuse_system_facts.evidence_id IS 'Article 26(2): the stored file that documents the facts (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN reuse_system_facts.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same reuse system. NULL for an original record.';
COMMENT ON COLUMN reuse_system_facts.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN reuse_system_facts.created_at IS 'Not an Article item. When the row was recorded.';

CREATE TABLE reuse_system_markets (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  reuse_system_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  uses_existing_system boolean,
  has_collection_incentive boolean,
  incentive_description text CHECK (incentive_description IS NULL OR length(btrim(incentive_description)) BETWEEN 1 AND 2000),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, reuse_system_id) REFERENCES reuse_systems (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT reuse_system_markets_states_something CHECK (uses_existing_system IS NOT NULL OR has_collection_incentive IS NOT NULL),
  CONSTRAINT reuse_system_markets_description_needs_incentive CHECK (incentive_description IS NULL OR has_collection_incentive IS TRUE),
  CONSTRAINT reuse_system_markets_identity UNIQUE (tenant_id, id, reuse_system_id, country_code),
  CONSTRAINT reuse_system_markets_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, reuse_system_id, country_code) REFERENCES reuse_system_markets (tenant_id, id, reuse_system_id, country_code),
  CONSTRAINT reuse_system_markets_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX reuse_system_markets_one_original ON reuse_system_markets (tenant_id, reuse_system_id, country_code) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX reuse_system_markets_supersedes_once ON reuse_system_markets (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX reuse_system_markets_by_subject ON reuse_system_markets (tenant_id, reuse_system_id, seq);

COMMENT ON TABLE reuse_system_markets IS 'Article 26(1): per Member State, whether a system with an incentive to ensure the collection of the packaging is in place, or an existing system is used. Append-only; a correction is a new row naming the row it replaces; one current row per system and State.';
COMMENT ON COLUMN reuse_system_markets.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN reuse_system_markets.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN reuse_system_markets.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN reuse_system_markets.reuse_system_id IS 'Article 26(1): the re-use system (a row of reuse_systems, 059) that is in place in the State named in country_code.';
COMMENT ON COLUMN reuse_system_markets.country_code IS 'Article 26(1): the Member State "in that Member State" refers to, ISO 3166-1 alpha-2 in capitals.';
COMMENT ON COLUMN reuse_system_markets.uses_existing_system IS 'Article 26(1), second sentence: whether the operator makes use of an existing re-use system already in place in that State, by which it "shall be considered to comply with this paragraph". NULL = not stated.';
COMMENT ON COLUMN reuse_system_markets.has_collection_incentive IS 'Article 26(1): whether the system in that State "includes an incentive to ensure the collection of that packaging". NULL = not stated.';
COMMENT ON COLUMN reuse_system_markets.incentive_description IS 'Article 26(1): the incentive, in the operator''s words (a deposit, a refund, a credit). Free text; only with has_collection_incentive true.';
COMMENT ON COLUMN reuse_system_markets.stated_on IS 'Article 26(1): the date the operator stated the system for that State.';
COMMENT ON COLUMN reuse_system_markets.evidence_id IS 'Article 26(2): the stored file that documents the system in that State (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN reuse_system_markets.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same reuse system and Member State. NULL for an original record.';
COMMENT ON COLUMN reuse_system_markets.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN reuse_system_markets.created_at IS 'Not an Article item. When the row was recorded.';

CREATE TABLE reuse_system_requirements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  reuse_system_id uuid NOT NULL,
  requirement_point text NOT NULL CHECK (requirement_point IN ('part_a_1_a_governance_structure', 'part_a_1_b_i_objectives_can_be_met', 'part_a_1_b_ii_equal_access_operators', 'part_a_1_b_iii_equal_access_end_users', 'part_a_1_c_minimum_rotations', 'part_a_1_d_i_packaging_types_and_design', 'part_a_1_d_ii_products_intended', 'part_a_1_d_iii_handling_terms', 'part_a_1_d_iv_reconditioning_requirements', 'part_a_1_d_v_collection_requirements', 'part_a_1_d_vi_storage_requirements', 'part_a_1_d_vii_filling_requirements', 'part_a_1_d_viii_collection_incentives', 'part_a_1_d_ix_fair_access_rules', 'part_a_1_e_system_operator_controls', 'part_a_1_f_reporting_rules', 'part_a_1_g_agreed_specifications', 'part_a_1_h_fair_cost_benefit_distribution', 'part_a_1_i_epr_for_waste', 'part_a_2_a_reverse_logistics', 'part_a_2_b_collection_reconditioning_redistribution', 'part_a_2_c_take_back_from_collection_point', 'part_a_3_a_participant_decides_on_reuse', 'part_a_3_b_collection_reconditioning_redistribution_available', 'part_a_3_c_reconditioning_meets_part_b', 'part_b_1_no_risk_and_minimised_impact', 'part_b_2_a_condition_assessment', 'part_b_2_b_removal_of_damaged_components', 'part_b_2_c_conveyance_to_recovery', 'part_b_2_d_cleaning_and_washing', 'part_b_2_e_repair', 'part_b_2_f_fitness_for_purpose_inspection', 'part_b_4_meets_health_and_safety_requirements', 'art_27_4_return_to_collection_points')),
  is_met boolean NOT NULL,
  basis_description text CHECK (basis_description IS NULL OR length(btrim(basis_description)) BETWEEN 1 AND 2000),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  requirement_part text GENERATED ALWAYS AS (CASE WHEN requirement_point LIKE 'part_a_%' THEN 'part_a' WHEN requirement_point LIKE 'part_b_%' THEN 'part_b' ELSE 'art_27_4' END) STORED,
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, reuse_system_id) REFERENCES reuse_systems (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT reuse_system_requirements_identity UNIQUE (tenant_id, id, reuse_system_id, requirement_point),
  CONSTRAINT reuse_system_requirements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, reuse_system_id, requirement_point) REFERENCES reuse_system_requirements (tenant_id, id, reuse_system_id, requirement_point),
  CONSTRAINT reuse_system_requirements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX reuse_system_requirements_one_original ON reuse_system_requirements (tenant_id, reuse_system_id, requirement_point) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX reuse_system_requirements_supersedes_once ON reuse_system_requirements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX reuse_system_requirements_by_subject ON reuse_system_requirements (tenant_id, reuse_system_id, seq);

COMMENT ON TABLE reuse_system_requirements IS 'Annex VI, Parts A and B, and Article 27(4): the operator''s statement, point by point, that a re-use system meets a requirement of the Annex ("met" or "not met"). The points that apply depend on the type of loop (closed: Part A points 1 and 2; open: points 1 and 3) and some are exempt for an open loop system (see reuse_system_facts). A point with no row is not stated. Append-only; a correction is a new row naming the row it replaces; one current row per system and point.';
COMMENT ON COLUMN reuse_system_requirements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN reuse_system_requirements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN reuse_system_requirements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN reuse_system_requirements.reuse_system_id IS 'Annex VI, Part A: the re-use system (a row of reuse_systems, 059) whose point is stated.';
COMMENT ON COLUMN reuse_system_requirements.requirement_point IS 'Annex VI, Parts A and B, and Article 27(4): the point, named by part, point and letter: part_a_1_* (general), part_a_2_* (closed loop), part_a_3_* (open loop), part_b_* (reconditioning), art_27_4_return_to_collection_points. The words after the letters are reminders, not the text. part_a_1_c_minimum_rotations waits for the delegated act of Article 11(2).';
COMMENT ON COLUMN reuse_system_requirements.is_met IS 'Annex VI: the operator''s statement that the system meets the point (true) or does not (false). Required: a row that states neither is no row.';
COMMENT ON COLUMN reuse_system_requirements.basis_description IS 'Annex VI: where the requirement is laid down in the system (governance guidelines, rules of the system). Free text.';
COMMENT ON COLUMN reuse_system_requirements.stated_on IS 'Annex VI: the date the operator stated the point.';
COMMENT ON COLUMN reuse_system_requirements.requirement_part IS 'Annex VI: the part the point belongs to (part_a, part_b) or art_27_4 for Article 27(4). Generated from requirement_point.';
COMMENT ON COLUMN reuse_system_requirements.evidence_id IS 'Article 26(2): the stored file that documents the point (the governance guidelines of the system, for example). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN reuse_system_requirements.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same reuse system and requirement point. NULL for an original record.';
COMMENT ON COLUMN reuse_system_requirements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN reuse_system_requirements.created_at IS 'Not an Article item. When the row was recorded.';

CREATE TABLE reuse_system_confirmations (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  reuse_system_id uuid NOT NULL,
  participant_operator_id uuid NOT NULL,
  participant_action text NOT NULL CHECK (participant_action IN ('system_operator', 'collects', 'reconditions', 'distributes', 'transports', 'fills', 'packs', 'offers_to_end_users')),
  confirmation_status text NOT NULL CHECK (confirmation_status IN ('requested', 'received', 'refused')),
  requested_on date NOT NULL CHECK (requested_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  confirmed_on date CHECK (confirmed_on IS NULL OR confirmed_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, reuse_system_id) REFERENCES reuse_systems (tenant_id, id),
  FOREIGN KEY (tenant_id, participant_operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT reuse_system_confirmations_received_has_date CHECK (confirmation_status <> 'received' OR confirmed_on IS NOT NULL),
  CONSTRAINT reuse_system_confirmations_only_received_has_date CHECK (confirmation_status = 'received' OR confirmed_on IS NULL),
  CONSTRAINT reuse_system_confirmations_confirmed_not_before_requested CHECK (confirmed_on IS NULL OR confirmed_on >= requested_on),
  CONSTRAINT reuse_system_confirmations_identity UNIQUE (tenant_id, id, reuse_system_id, participant_operator_id, participant_action),
  CONSTRAINT reuse_system_confirmations_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, reuse_system_id, participant_operator_id, participant_action) REFERENCES reuse_system_confirmations (tenant_id, id, reuse_system_id, participant_operator_id, participant_action),
  CONSTRAINT reuse_system_confirmations_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX reuse_system_confirmations_one_original ON reuse_system_confirmations (tenant_id, reuse_system_id, participant_operator_id, participant_action) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX reuse_system_confirmations_supersedes_once ON reuse_system_confirmations (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX reuse_system_confirmations_by_subject ON reuse_system_confirmations (tenant_id, reuse_system_id, seq);

COMMENT ON TABLE reuse_system_confirmations IS 'Article 26(2): the written confirmations "from system participants set out in Annex VI" that the manufacturer shall request. One row per participant and action; the status says whether the confirmation was requested, received or refused. Append-only; a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN reuse_system_confirmations.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN reuse_system_confirmations.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN reuse_system_confirmations.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN reuse_system_confirmations.reuse_system_id IS 'Article 26(2): the re-use system (a row of reuse_systems, 059) whose participant confirmation is recorded.';
COMMENT ON COLUMN reuse_system_confirmations.participant_operator_id IS 'Article 26(2) and Annex VI definition (e): the "system participant" whose confirmation is requested; an economic operator of this tenant.';
COMMENT ON COLUMN reuse_system_confirmations.participant_action IS 'Annex VI, definitions (d) and (e): what the participant does in the system - the system operator, or one of the actions that make a "system participant": collects, reconditions, distributes, transports, fills, packs, offers to end users.';
COMMENT ON COLUMN reuse_system_confirmations.confirmation_status IS 'Article 26(2): requested = the manufacturer asked; received = the written confirmation is held; refused = the participant refused to give it.';
COMMENT ON COLUMN reuse_system_confirmations.requested_on IS 'Article 26(2): the date the manufacturer requested the confirmation.';
COMMENT ON COLUMN reuse_system_confirmations.confirmed_on IS 'Article 26(2): the date of the written confirmation; set when the status is received, NULL otherwise.';
COMMENT ON COLUMN reuse_system_confirmations.evidence_id IS 'Article 26(2): the stored file that holds the written confirmation. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN reuse_system_confirmations.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same reuse system, participant and action. NULL for an original record.';
COMMENT ON COLUMN reuse_system_confirmations.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN reuse_system_confirmations.created_at IS 'Not an Article item. When the row was recorded.';

-- Row-level security, forced, and the grants of an append-only register: SELECT and INSERT for the request-serving role.
DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['reuse_system_facts', 'reuse_system_markets', 'reuse_system_requirements', 'reuse_system_confirmations']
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
CREATE VIEW reuse_system_facts_current WITH (security_invoker = true) AS
  SELECT r.* FROM reuse_system_facts r
   WHERE NOT EXISTS (SELECT 1 FROM reuse_system_facts s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

CREATE VIEW reuse_system_markets_current WITH (security_invoker = true) AS
  SELECT r.* FROM reuse_system_markets r
   WHERE NOT EXISTS (SELECT 1 FROM reuse_system_markets s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

CREATE VIEW reuse_system_requirements_current WITH (security_invoker = true) AS
  SELECT r.* FROM reuse_system_requirements r
   WHERE NOT EXISTS (SELECT 1 FROM reuse_system_requirements s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

CREATE VIEW reuse_system_confirmations_current WITH (security_invoker = true) AS
  SELECT r.* FROM reuse_system_confirmations r
   WHERE NOT EXISTS (SELECT 1 FROM reuse_system_confirmations s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON reuse_system_facts_current, reuse_system_markets_current, reuse_system_requirements_current, reuse_system_confirmations_current FROM PUBLIC;
GRANT SELECT ON reuse_system_facts_current, reuse_system_markets_current, reuse_system_requirements_current, reuse_system_confirmations_current TO openppwr_app;

-- The audit actions the routes write; an action that is not registered rolls the whole write back.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('reuse_system.fact_recorded', 'openppwr_app'),
  ('reuse_system.fact_corrected', 'openppwr_app'),
  ('reuse_system.market_recorded', 'openppwr_app'),
  ('reuse_system.market_corrected', 'openppwr_app'),
  ('reuse_system.requirement_recorded', 'openppwr_app'),
  ('reuse_system.requirement_corrected', 'openppwr_app'),
  ('reuse_system.confirmation_recorded', 'openppwr_app'),
  ('reuse_system.confirmation_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_tables text[] := ARRAY['reuse_system_facts', 'reuse_system_markets', 'reuse_system_requirements', 'reuse_system_confirmations'];
  v_views text[] := ARRAY['reuse_system_facts_current', 'reuse_system_markets_current', 'reuse_system_requirements_current', 'reuse_system_confirmations_current'];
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

  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern IN ('reuse_system.fact_recorded', 'reuse_system.fact_corrected', 'reuse_system.market_recorded', 'reuse_system.market_corrected', 'reuse_system.requirement_recorded', 'reuse_system.requirement_corrected', 'reuse_system.confirmation_recorded', 'reuse_system.confirmation_corrected')) <> 8 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
