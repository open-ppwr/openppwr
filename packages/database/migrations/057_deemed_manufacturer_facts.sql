-- SPDX-License-Identifier: Apache-2.0
-- 057 — Article 21: the facts that make an importer or a distributor a manufacturer, and the micro-enterprise status
-- that moves the manufacturer duty to the supplier
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040,
-- Official Journal L, 2025/40, 22.1.2025, English):
--
--   Article 21, first subparagraph
--       "Where an importer or a distributor places packaging on the market under its own name or trademark or
--       modifies packaging already placed on the market in a way that could affect compliance with the relevant
--       requirements of this Regulation, that importer or distributor shall be considered to be a manufacturer for
--       the purposes of this Regulation and shall be subject to the obligations of the manufacturer under
--       Article 15."
--   Article 21, second subparagraph
--       "Where an importer or a distributor as referred to in the first subparagraph falls within the definition of
--       micro-enterprise set out in Recommendation 2003/361/EC as applicable on 11 February 2025, and the natural or
--       legal person that supplies the packaging to the importer or distributor is located in the Union, the
--       natural or legal person that supplies the packaging shall be considered to be the manufacturer for the
--       purposes of Article 15."
--
-- What the text fixes and what it leaves open:
--
--   * There are exactly two triggers: placing on the market under the operator's own name or trademark, and
--     modifying packaging already placed on the market "in a way that could affect compliance". The CHECK on
--     `trigger_kind` closes the set to those two words, so no third reason can be written down as if it were the
--     Regulation's.
--   * Migration 045 recorded the trigger only as `packaging_operators.designation_basis`, and its CHECK
--     (`packaging_operators_marking_is_the_manufacturers`) lets that column be set on a manufacturer link only. An
--     importer or a distributor that places packaging under its own name therefore had nowhere to say so unless it
--     was first given a manufacturer link, which is the conclusion Article 21 draws, not the fact it starts from.
--     This register holds the fact itself, per packaging and per operator, under the role the operator already
--     holds (importer or distributor). 045's column is untouched and keeps its meaning for the manufacturer link.
--   * Whether the modification "could affect compliance" is a judgement the Regulation leaves to the operator and to
--     the authority. The register stores what the operator states (`modification_could_affect_compliance`), NULL
--     when nothing is stated, and never derives it. It also does not conclude "is considered to be a manufacturer":
--     that is a consequence the rule package draws from these facts, and it can be replaced without a migration.
--   * The second subparagraph needs three facts: that the importer or distributor is a micro-enterprise, that the
--     supplier is located in the Union, and who the supplier is. The third is already the chain of custody (045);
--     the second is the supplier's `economic_operators.country_code`, and whether a country is in the Union is a
--     legal status that changes, so it is not hard-coded here (migration 056 takes the same position). Only the
--     first has no home yet, and it is added here.
--   * "micro-enterprise" is defined by reference to Recommendation 2003/361/EC "as applicable on 11 February 2025".
--     This register stores no headcount, turnover or balance-sheet limit: those are the Recommendation's, not this
--     schema's, and a number written here would be a copy that can drift. It stores the operator's statement, the
--     dates it holds for, and a pointer to the document it rests on. Status changes with the business, so a
--     statement has a validity period, not a single yes or no.
--   * The text does not say who states micro-enterprise status or how it is proved. The register names who recorded
--     it and points to evidence; it does not decide that the statement is sufficient.
--
-- Missing data is NULL and never a default. `occurred_on` can be NULL (the text gives no date and the product does not
-- invent one); `modification_could_affect_compliance` is NULL until stated; `valid_to` is NULL while no end is stated,
-- which is not the same as "still valid" and is not read as such by anything in this migration.
--
-- Shape: the same as migrations 050, 052, 054 and 056. Both tables are append-only. A correction is a new row naming
-- the row it replaces (`supersedes_id`); a unique index lets a row be replaced once; `openppwr_app` holds SELECT and
-- INSERT and nothing else. A correction cannot change the packaging, the operator or the kind of trigger of the
-- record it replaces (the supersede key covers them), so a record of one fact cannot be rewritten into another.
--
-- Existing objects. No existing table, column or constraint changes. The only existing object written to is
-- `audit_action_registry`, which gains the acts below. Three of them (`operator_verification_*`,
-- `change_log_entry_*`, `market_*`) belong to migrations 054, 055 and 056; the services that write those tables
-- already name the acts, and without a registry row the audit chain would refuse them.
--
-- Foreign keys into `packaging` cascade on delete, for the reason stated in migration 045: only the demonstration
-- reset deletes packaging, and without the cascade a demonstration tenant that holds one of these rows could never be
-- reset. `economic_operators` and its roles are not removed by that reset (see 045), so the micro-enterprise table,
-- which hangs from an operator and not from a packaging, needs no cascade.
--
-- Rollback of the image needs no schema action. To remove the objects: drop the two views, then the two tables.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. Facts that make an importer or a distributor a manufacturer (Article 21, first subparagraph).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE deemed_manufacturer_facts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  -- Insertion order, strictly increasing. A timestamp can tie inside one transaction; this cannot.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  operator_id uuid NOT NULL,
  operator_role text NOT NULL CHECK (operator_role IN ('importer', 'distributor')),
  trigger_kind text NOT NULL CHECK (trigger_kind IN ('own_name_or_trademark', 'modification_of_placed_packaging')),
  -- NULL = not stated. The text sets no date and none is invented.
  occurred_on date CHECK (occurred_on IS NULL OR occurred_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  modification_description text CHECK (modification_description IS NULL OR length(btrim(modification_description)) BETWEEN 1 AND 2000),
  -- NULL = not stated, which is neither "could" nor "could not".
  modification_could_affect_compliance boolean,
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  -- The party must hold the role it is recorded under: importer or distributor, as the Article says.
  FOREIGN KEY (tenant_id, operator_id, operator_role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  -- A description and a compliance judgement belong to the modification trigger; the own-name trigger has neither.
  CONSTRAINT deemed_manufacturer_facts_modification_fields CHECK (
    trigger_kind = 'modification_of_placed_packaging'
    OR (modification_description IS NULL AND modification_could_affect_compliance IS NULL)),
  CONSTRAINT deemed_manufacturer_facts_identity UNIQUE (tenant_id, id, packaging_id, operator_id, trigger_kind),
  -- A correction names a record of the same packaging, by the same operator, of the same trigger.
  CONSTRAINT deemed_manufacturer_facts_supersedes_same_fact
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id, operator_id, trigger_kind)
    REFERENCES deemed_manufacturer_facts (tenant_id, id, packaging_id, operator_id, trigger_kind),
  CONSTRAINT deemed_manufacturer_facts_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX deemed_manufacturer_facts_supersedes_once ON deemed_manufacturer_facts (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX deemed_manufacturer_facts_by_packaging ON deemed_manufacturer_facts (tenant_id, packaging_id, seq);
CREATE INDEX deemed_manufacturer_facts_by_operator ON deemed_manufacturer_facts (tenant_id, operator_id, seq);

COMMENT ON TABLE deemed_manufacturer_facts IS 'Article 21, first subparagraph: a fact that makes an importer or a distributor "be considered to be a manufacturer" - it places packaging on the market under its own name or trademark, or it modifies packaging already placed on the market in a way that could affect compliance. Records the fact stated by the operator, not the conclusion. Append-only; a correction is a new row naming the row it replaces. No row means not recorded, which is not "no such fact".';
COMMENT ON COLUMN deemed_manufacturer_facts.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN deemed_manufacturer_facts.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN deemed_manufacturer_facts.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN deemed_manufacturer_facts.packaging_id IS 'Article 21: "packaging" that the importer or distributor places on the market under its own name or trademark, or modifies.';
COMMENT ON COLUMN deemed_manufacturer_facts.operator_id IS 'Article 21: "an importer or a distributor" whose act is recorded. Must hold the role in operator_role (045).';
COMMENT ON COLUMN deemed_manufacturer_facts.operator_role IS 'Article 21: importer or distributor - the only two roles the Article names. Carries the composite foreign key that forces the party to hold that role.';
COMMENT ON COLUMN deemed_manufacturer_facts.trigger_kind IS 'Article 21, first subparagraph: own_name_or_trademark = "places packaging on the market under its own name or trademark"; modification_of_placed_packaging = "modifies packaging already placed on the market in a way that could affect compliance". The two triggers the text names, and no others.';
COMMENT ON COLUMN deemed_manufacturer_facts.occurred_on IS 'Article 21: the date the packaging was placed on the market under the operator''s name or trademark, or modified. The Article sets no date; NULL = not stated.';
COMMENT ON COLUMN deemed_manufacturer_facts.modification_description IS 'Article 21: what the importer or distributor changed in packaging already placed on the market. Only for the modification trigger. Free text stated by the operator.';
COMMENT ON COLUMN deemed_manufacturer_facts.modification_could_affect_compliance IS 'Article 21: whether the modification is "in a way that could affect compliance with the relevant requirements of this Regulation". Stated by the operator, never derived; NULL = not stated, which is neither "could" nor "could not". Only for the modification trigger.';
COMMENT ON COLUMN deemed_manufacturer_facts.evidence_id IS 'Article 21: the stored file that documents the fact (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN deemed_manufacturer_facts.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging, the same operator and the same trigger. NULL for an original record.';
COMMENT ON COLUMN deemed_manufacturer_facts.recorded_by IS 'Not an Article item. Identity that recorded the fact.';
COMMENT ON COLUMN deemed_manufacturer_facts.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. Micro-enterprise status of an operator (Article 21, second subparagraph; also Article 25(4)).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE operator_micro_enterprise_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  -- The statement, in both directions: a row saying "not a micro-enterprise" is a statement too. No default.
  is_micro_enterprise boolean NOT NULL,
  valid_from date NOT NULL CHECK (valid_from BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  -- NULL = no end stated.
  valid_to date CHECK (valid_to IS NULL OR valid_to BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  basis_reference text CHECK (basis_reference IS NULL OR length(btrim(basis_reference)) BETWEEN 1 AND 500),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT operator_micro_enterprise_statements_period_ordered CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT operator_micro_enterprise_statements_identity UNIQUE (tenant_id, id, operator_id),
  -- A correction names a statement about the same operator.
  CONSTRAINT operator_micro_enterprise_statements_supersedes_same_operator
    FOREIGN KEY (tenant_id, supersedes_id, operator_id) REFERENCES operator_micro_enterprise_statements (tenant_id, id, operator_id),
  CONSTRAINT operator_micro_enterprise_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

-- One original statement per operator and start date; a different start date is a different statement.
CREATE UNIQUE INDEX operator_micro_enterprise_statements_one_original ON operator_micro_enterprise_statements (tenant_id, operator_id, valid_from) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX operator_micro_enterprise_statements_supersedes_once ON operator_micro_enterprise_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX operator_micro_enterprise_statements_by_operator ON operator_micro_enterprise_statements (tenant_id, operator_id, valid_from, seq);

COMMENT ON TABLE operator_micro_enterprise_statements IS 'Article 21, second subparagraph (and Article 25(4)): the operator''s statement whether it "falls within the definition of micro-enterprise set out in Recommendation 2003/361/EC as applicable on 11 February 2025", and the period it holds for. No headcount or financial limit is stored: those belong to the Recommendation. Append-only; a correction is a new row naming the row it replaces. No row means not stated.';
COMMENT ON COLUMN operator_micro_enterprise_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN operator_micro_enterprise_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN operator_micro_enterprise_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN operator_micro_enterprise_statements.operator_id IS 'Article 21, second subparagraph: "an importer or a distributor" (or, for Article 25(4), the "micro-enterprise" that wants to place packaging on the market) whose status is stated. Any economic operator; the role is not restricted here because Article 25(4) uses the same status for operators of any role.';
COMMENT ON COLUMN operator_micro_enterprise_statements.is_micro_enterprise IS 'Article 21, second subparagraph: whether the operator "falls within the definition of micro-enterprise set out in Recommendation 2003/361/EC as applicable on 11 February 2025". true or false as stated; no default, and no row means not stated.';
COMMENT ON COLUMN operator_micro_enterprise_statements.valid_from IS 'Article 21, second subparagraph: the first day the statement holds. Status can change with the business, so a statement has a period; the Recommendation, not this schema, says on which figures it is judged.';
COMMENT ON COLUMN operator_micro_enterprise_statements.valid_to IS 'Article 21, second subparagraph: the last day the statement holds. NULL = no end stated, which is not read as "still valid".';
COMMENT ON COLUMN operator_micro_enterprise_statements.basis_reference IS 'Article 21, second subparagraph: where the statement is documented (a filing, an accounts extract, a declaration). Free text; the Regulation names no form of proof.';
COMMENT ON COLUMN operator_micro_enterprise_statements.evidence_id IS 'Article 21, second subparagraph: the stored file that documents the statement. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN operator_micro_enterprise_statements.supersedes_id IS 'Not an Article item. The statement this row corrects, which must concern the same operator. NULL for an original statement.';
COMMENT ON COLUMN operator_micro_enterprise_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN operator_micro_enterprise_statements.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 3. Row-level security and grants: the same statements as on every append-only table.
-- ---------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['deemed_manufacturer_facts', 'operator_micro_enterprise_statements']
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
-- 4. Reading what still stands: one definition for every reader, as in migrations 050 and 052.
-- ---------------------------------------------------------------------------------------------------------

CREATE VIEW deemed_manufacturer_facts_current WITH (security_invoker = true) AS
  SELECT f.* FROM deemed_manufacturer_facts f
   WHERE NOT EXISTS (SELECT 1 FROM deemed_manufacturer_facts s WHERE s.tenant_id = f.tenant_id AND s.supersedes_id = f.id);

CREATE VIEW operator_micro_enterprise_statements_current WITH (security_invoker = true) AS
  SELECT m.* FROM operator_micro_enterprise_statements m
   WHERE NOT EXISTS (SELECT 1 FROM operator_micro_enterprise_statements s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id);

COMMENT ON VIEW deemed_manufacturer_facts_current IS 'Article 21 facts not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW operator_micro_enterprise_statements_current IS 'Micro-enterprise statements not replaced by a correction. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON deemed_manufacturer_facts_current, operator_micro_enterprise_statements_current FROM PUBLIC;
GRANT SELECT ON deemed_manufacturer_facts_current, operator_micro_enterprise_statements_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 5. Audit actions. Names state what happened, as migrations 048 and 052 do.
-- ---------------------------------------------------------------------------------------------------------

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.deemed_manufacturer_fact_recorded', 'openppwr_app'),
  ('packaging.deemed_manufacturer_fact_corrected', 'openppwr_app'),
  ('economic_operator.micro_enterprise_statement_recorded', 'openppwr_app'),
  ('economic_operator.micro_enterprise_statement_corrected', 'openppwr_app'),
  -- Registers of migrations 054, 055 and 056, whose write paths already name these acts.
  ('packaging.operator_verification_recorded', 'openppwr_app'),
  ('packaging.operator_verification_corrected', 'openppwr_app'),
  ('packaging.change_log_entry_recorded', 'openppwr_app'),
  ('packaging.change_log_entry_corrected', 'openppwr_app'),
  ('packaging.market_recorded', 'openppwr_app'),
  ('packaging.market_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------
-- 6. Assertions: the migration proves the protection is in place instead of assuming that writing it was enough.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_tables text[] := ARRAY['deemed_manufacturer_facts', 'operator_micro_enterprise_statements'];
  v_views text[] := ARRAY['deemed_manufacturer_facts_current', 'operator_micro_enterprise_statements_current'];
  v_once text[] := ARRAY['deemed_manufacturer_facts_supersedes_once', 'operator_micro_enterprise_statements_supersedes_once'];
  -- constraint name and the number of columns its key must cover
  v_supersede_fks text[] := ARRAY['deemed_manufacturer_facts_supersedes_same_fact', 'operator_micro_enterprise_statements_supersedes_same_operator'];
  v_supersede_widths integer[] := ARRAY[5, 3];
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

    -- Every column says which provision it comes from, or that it is not an Article item.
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

  FOREACH v_name IN ARRAY v_views
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_name::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '% is not security_invoker: it would bypass row-level security', v_name;
    END IF;
    IF has_table_privilege('public', v_name, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_name;
    END IF;
  END LOOP;

  -- The role foreign key exists: the party must hold the role it is recorded under.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'deemed_manufacturer_facts'::regclass AND contype = 'f'
                  AND confrelid = 'economic_operator_roles'::regclass AND cardinality(conkey) = 3) THEN
    RAISE EXCEPTION 'deemed_manufacturer_facts does not reference economic_operator_roles on (tenant_id, operator_id, role)';
  END IF;
  -- One original statement per operator and start date.
  SELECT count(*) INTO v_count FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'operator_micro_enterprise_statements_one_original'
     AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the "one original statement per operator and start date" index is missing or is not unique and partial';
  END IF;

  -- Every reference into `packaging` cascades, otherwise the demonstration reset (migration 046) fails.
  SELECT string_agg(DISTINCT c.conname, ', ') INTO v_problem
    FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conrelid = ANY (ARRAY['deemed_manufacturer_facts'::regclass, 'operator_micro_enterprise_statements'::regclass])
     AND c.confrelid = 'packaging'::regclass AND c.confdeltype <> 'c';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference packaging without cascade: %', v_problem;
  END IF;

  IF (SELECT count(*) FROM audit_action_registry
       WHERE allowed_principal = 'openppwr_app'
         AND action_pattern IN ('packaging.deemed_manufacturer_fact_recorded', 'packaging.deemed_manufacturer_fact_corrected',
                                'economic_operator.micro_enterprise_statement_recorded', 'economic_operator.micro_enterprise_statement_corrected',
                                'packaging.operator_verification_recorded', 'packaging.operator_verification_corrected',
                                'packaging.change_log_entry_recorded', 'packaging.change_log_entry_corrected',
                                'packaging.market_recorded', 'packaging.market_corrected')) <> 10 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
