-- SPDX-License-Identifier: Apache-2.0
-- 060 — Article 5(1): the assessment that the presence and concentration of substances of concern in a packaging is
-- minimised
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040,
-- Official Journal L, 2025/40, 22.1.2025, English):
--
--   Article 5(1)  "Packaging placed on the market shall be so manufactured that the presence and concentration of
--                 substances of concern as constituents of the packaging material or of any of the packaging
--                 components is minimised, including with regard to their presence in emissions and any outcomes of
--                 waste management, such as secondary raw materials, ashes or other material for final disposal, and to
--                 the adverse impact on the environment due to microplastics."
--   Article 5(2)  the Commission "shall monitor the presence of substances of concern in packaging" and, assisted by the
--                 European Chemicals Agency, report by 31 December 2026; Member States that consider a substance
--                 hinders re-use or recycling "shall, by 31 December 2025, supply such information to the Commission
--                 and the European Chemicals Agency".
--   Article 5(3)  "Member States may request the Commission to consider restricting [...] the use of substances of
--                 concern that potentially negatively affect the re-use and recycling of materials".
--   Article 3     "The definitions of 'substance of concern' and 'data carrier' in Article 2, points (27) and (29),
--                 respectively, of Regulation (EU) 2024/1781 apply."
--   Annex VII     the manufacturer's technical documentation "shall make it possible to assess the packaging's
--                 conformity with the applicable requirements, and shall include an adequate analysis and assessment of
--                 the risks of non-conformity" (point 2), and the manufacturer declares that the packaging "satisfies
--                 the requirements of Articles 5 to 12" (point 1).
--
-- What the text fixes and what it leaves open:
--
--   * Article 5(1) is a duty of result without a number: substances of concern are to be "minimised". It sets no
--     concentration, no list of substances, no method and no frequency. This register therefore stores no limit and
--     compares nothing with one; the lead, cadmium, mercury and hexavalent chromium sum of Article 5(4) and the PFAS
--     limits of Article 5(5) are different duties and keep their tables (migration 047).
--   * Articles 5(2) and 5(3) bind the Commission and the Member States, not the operator. They give an operator nothing
--     to record, and nothing is stored for them.
--   * "Substance of concern" is defined by Regulation (EU) 2024/1781, not here. The register records which substances
--     the operator names as such, not whether a substance is one; the list belongs to that Regulation and to the
--     Commission report of Article 5(2), which had not been published when this was written.
--   * The Regulation names no person who performs the assessment and no form of proof. The register names the party
--     (an economic operator, optional) and the identity that recorded it, and points to a stored file whose evidence
--     type is `SUBSTANCES_OF_CONCERN_ASSESSMENT`. Whether the assessment is sufficient to show "minimised" is a
--     judgement for the manufacturer and the authority; the database does not make it.
--   * "Minimised" is not a yes-or-no: the register stores what the operator concluded (substances identified or none
--     identified) and, in the operator's words, what it did about it. No outcome means no assessment is recorded,
--     which is not "none identified".
--
-- Shape. Two tables, both append-only.
--
--   substances_of_concern_assessments        who assessed which packaging when, with what conclusion and which evidence
--   substances_of_concern_assessment_items   the substances the assessment names, each with its location and amount
--
-- A correction is a new row naming the row it replaces (`supersedes_id`); a unique index lets a row be replaced once;
-- `openppwr_app` holds SELECT and INSERT and nothing else. A substance entry belongs to one assessment and one
-- packaging (a composite foreign key), and a correction of an entry must name an entry of the same assessment. Because
-- an entry added to an assessment later changes what that assessment said, a trigger refuses an entry for an
-- assessment that has been replaced by a correction, and an entry for an assessment whose outcome is
-- `none_identified`; to change either, record a new assessment.
--
-- Evidence typing. The evidence link is a composite foreign key on (tenant, file, evidence type) with the type fixed
-- to `SUBSTANCES_OF_CONCERN_ASSESSMENT` by a CHECK (PostgreSQL refuses ON DELETE SET NULL on a key that contains a
-- generated column, so the fixed type is an ordinary column with a default), so a file of another type cannot be attached. The key
-- needs a unique constraint on `evidence_files (tenant_id, id, evidence_type)`; that is the one change to an existing
-- table in this migration. It adds no column and removes nothing; `id` is already unique within a tenant, so no
-- existing row can violate it.
--
-- Missing data is NULL and never a default. A concentration needs its unit and a unit needs its concentration (both or
-- neither). A CAS or EC number has a shape check only (no check digit, no list).
--
-- Foreign keys into `packaging` cascade on delete (migration 045); the entries cascade from their assessment, so the
-- chain ends in `packaging`.
--
-- Rollback of the image needs no schema action. To remove the objects: drop the two views, the trigger and its
-- function, the two tables, and the unique constraint on `evidence_files`.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. The key the typed evidence link needs.
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE evidence_files ADD CONSTRAINT evidence_files_tenant_id_type_key UNIQUE (tenant_id, id, evidence_type);

-- ---------------------------------------------------------------------------------------------------------
-- 2. The assessment.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE substances_of_concern_assessments (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  assessed_on date NOT NULL CHECK (assessed_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  assessor_operator_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('substances_identified', 'none_identified')),
  measures_description text CHECK (measures_description IS NULL OR length(btrim(measures_description)) BETWEEN 1 AND 4000),
  evidence_id uuid,
  -- Fixed by CHECK and carried by DEFAULT so the typed key below needs no help from the writer. It is not a finding.
  evidence_type text NOT NULL DEFAULT 'SUBSTANCES_OF_CONCERN_ASSESSMENT' CHECK (evidence_type = 'SUBSTANCES_OF_CONCERN_ASSESSMENT'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, assessor_operator_id) REFERENCES economic_operators (tenant_id, id),
  -- The file must be of this evidence type; only evidence_id is set to NULL when the file is deleted.
  FOREIGN KEY (tenant_id, evidence_id, evidence_type) REFERENCES evidence_files (tenant_id, id, evidence_type) ON DELETE SET NULL (evidence_id),
  CONSTRAINT substances_of_concern_assessments_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT substances_of_concern_assessments_supersedes_same_packaging
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES substances_of_concern_assessments (tenant_id, id, packaging_id),
  CONSTRAINT substances_of_concern_assessments_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX substances_of_concern_assessments_supersedes_once ON substances_of_concern_assessments (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX substances_of_concern_assessments_by_packaging ON substances_of_concern_assessments (tenant_id, packaging_id, seq);

COMMENT ON TABLE substances_of_concern_assessments IS 'Article 5(1): the operator''s assessment that the presence and concentration of substances of concern in a packaging is minimised - who assessed it, when, the conclusion, what was done, and the evidence. The Article sets no limit, list or method, and none is stored. Append-only; a correction is a new row naming the row it replaces. No row means no assessment is recorded, which is not "none identified".';
COMMENT ON COLUMN substances_of_concern_assessments.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN substances_of_concern_assessments.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN substances_of_concern_assessments.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN substances_of_concern_assessments.packaging_id IS 'Article 5(1): the "packaging placed on the market" that is to be manufactured so that substances of concern are minimised.';
COMMENT ON COLUMN substances_of_concern_assessments.assessed_on IS 'Article 5(1) and Annex VII point 2: the date the assessment was made. The Article sets no date or frequency.';
COMMENT ON COLUMN substances_of_concern_assessments.assessor_operator_id IS 'Article 5(1) and Annex VII point 2: the economic operator that made the assessment (the manufacturer, in the usual case). The Regulation names no assessor; NULL = not stated. The identity of the person who recorded it is in recorded_by.';
COMMENT ON COLUMN substances_of_concern_assessments.outcome IS 'Article 5(1): substances_identified = the operator names substances of concern present in the packaging (entries in the items table); none_identified = it states it found none. The conclusion as stated, not a finding that the presence is minimised. No default.';
COMMENT ON COLUMN substances_of_concern_assessments.measures_description IS 'Article 5(1): what was done to minimise "the presence and concentration" of the substances, in the operator''s words, including as regards emissions, waste management outcomes and microplastics. Free text; NULL = not stated.';
COMMENT ON COLUMN substances_of_concern_assessments.evidence_id IS 'Annex VII point 2 and Article 5(1): the stored file that documents the assessment, of evidence type SUBSTANCES_OF_CONCERN_ASSESSMENT. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN substances_of_concern_assessments.evidence_type IS 'Article 5(1): the evidence type the linked file must have, SUBSTANCES_OF_CONCERN_ASSESSMENT. Constant (CHECK) and defaulted; it makes the evidence key a typed one.';
COMMENT ON COLUMN substances_of_concern_assessments.supersedes_id IS 'Not an Article item. The assessment this row corrects, which must concern the same packaging. NULL for an original assessment.';
COMMENT ON COLUMN substances_of_concern_assessments.recorded_by IS 'Not an Article item. Identity that recorded the assessment.';
COMMENT ON COLUMN substances_of_concern_assessments.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 3. The substances an assessment names.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE substances_of_concern_assessment_items (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  assessment_id uuid NOT NULL,
  packaging_id text NOT NULL,
  substance_name text NOT NULL CHECK (length(btrim(substance_name)) BETWEEN 1 AND 300),
  cas_number text CHECK (cas_number IS NULL OR cas_number ~ '^[0-9]{2,7}-[0-9]{2}-[0-9]$'),
  ec_number text CHECK (ec_number IS NULL OR ec_number ~ '^[0-9]{3}-[0-9]{3}-[0-9]$'),
  component_id text,
  concentration_value numeric(18,6) CHECK (concentration_value IS NULL OR concentration_value >= 0),
  concentration_unit text CHECK (concentration_unit IS NULL OR concentration_unit IN ('mg/kg', 'ppm', 'ug/kg', 'ppb', 'g/kg', 'percent_mass')),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  -- The entry belongs to one assessment of one packaging; the entries go with the assessment.
  FOREIGN KEY (tenant_id, assessment_id, packaging_id) REFERENCES substances_of_concern_assessments (tenant_id, id, packaging_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, component_id) REFERENCES components (tenant_id, id),
  -- A concentration needs its unit and a unit needs its concentration.
  CONSTRAINT substances_of_concern_items_amount_complete CHECK ((concentration_value IS NULL) = (concentration_unit IS NULL)),
  CONSTRAINT substances_of_concern_items_identity UNIQUE (tenant_id, id, assessment_id, packaging_id),
  -- A correction names an entry of the same assessment.
  CONSTRAINT substances_of_concern_items_supersedes_same_assessment
    FOREIGN KEY (tenant_id, supersedes_id, assessment_id, packaging_id)
    REFERENCES substances_of_concern_assessment_items (tenant_id, id, assessment_id, packaging_id),
  CONSTRAINT substances_of_concern_items_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX substances_of_concern_items_supersedes_once ON substances_of_concern_assessment_items (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX substances_of_concern_items_by_assessment ON substances_of_concern_assessment_items (tenant_id, assessment_id, seq);

COMMENT ON TABLE substances_of_concern_assessment_items IS 'Article 5(1): a substance the assessment names as a substance of concern present in the packaging, with where and how much when stated. "Substance of concern" is the term defined in Regulation (EU) 2024/1781, Article 2(27) (Article 3 of this Regulation). Append-only; a correction is a new row naming the row it replaces. No concentration limit is stored.';
COMMENT ON COLUMN substances_of_concern_assessment_items.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN substances_of_concern_assessment_items.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN substances_of_concern_assessment_items.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN substances_of_concern_assessment_items.assessment_id IS 'Article 5(1): the assessment that names the substance. Must be an assessment of the same packaging that has not been replaced.';
COMMENT ON COLUMN substances_of_concern_assessment_items.packaging_id IS 'Article 5(1): the packaging the substance is a constituent of (kept beside assessment_id so the composite key forces both to agree).';
COMMENT ON COLUMN substances_of_concern_assessment_items.substance_name IS 'Article 5(1): the substance of concern named by the operator. Free text; whether it is one is for Regulation (EU) 2024/1781, not this schema.';
COMMENT ON COLUMN substances_of_concern_assessment_items.cas_number IS 'Article 5(1): the CAS registry number of the substance, when stated. Shape checked only (digits-two digits-check digit), no check-digit verification and no list.';
COMMENT ON COLUMN substances_of_concern_assessment_items.ec_number IS 'Article 5(1): the EC number of the substance, when stated. Shape checked only.';
COMMENT ON COLUMN substances_of_concern_assessment_items.component_id IS 'Article 5(1): the "packaging component" of which the substance is a constituent (the Article speaks of "constituents of the packaging material or of any of the packaging components"). NULL = the whole packaging, or not stated.';
COMMENT ON COLUMN substances_of_concern_assessment_items.concentration_value IS 'Article 5(1): the "concentration" in concentration_unit, when stated. The Article sets no limit. NULL = not stated, never 0.';
COMMENT ON COLUMN substances_of_concern_assessment_items.concentration_unit IS 'Article 5(1): the unit of concentration_value (the closed set migration 047 uses for heavy metals). Present exactly when the value is.';
COMMENT ON COLUMN substances_of_concern_assessment_items.supersedes_id IS 'Not an Article item. The entry this row corrects, which must belong to the same assessment. NULL for an original entry.';
COMMENT ON COLUMN substances_of_concern_assessment_items.recorded_by IS 'Not an Article item. Identity that recorded the entry.';
COMMENT ON COLUMN substances_of_concern_assessment_items.created_at IS 'Not an Article item. When the row was recorded.';

-- An entry changes what its assessment says, so it may be added only to an assessment that stands and that names
-- substances. Not SECURITY DEFINER: it runs with the caller's rights, so row-level security applies to the read.
CREATE FUNCTION substances_of_concern_item_requires_live_assessment() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_outcome text;
BEGIN
  SELECT a.outcome INTO v_outcome
    FROM substances_of_concern_assessments a
   WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.assessment_id;
  IF v_outcome IS NULL THEN
    -- The composite foreign key reports a missing assessment; this trigger does not pre-empt it.
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM substances_of_concern_assessments s WHERE s.tenant_id = NEW.tenant_id AND s.supersedes_id = NEW.assessment_id) THEN
    RAISE EXCEPTION 'assessment % has been replaced by a correction; record the entry on the current assessment', NEW.assessment_id
      USING ERRCODE = '23514';
  END IF;
  IF v_outcome <> 'substances_identified' THEN
    RAISE EXCEPTION 'assessment % states that no substance of concern was identified; it cannot name one', NEW.assessment_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER substances_of_concern_items_live_assessment
  BEFORE INSERT ON substances_of_concern_assessment_items
  FOR EACH ROW EXECUTE FUNCTION substances_of_concern_item_requires_live_assessment();

-- ---------------------------------------------------------------------------------------------------------
-- 4. Row-level security and grants.
-- ---------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['substances_of_concern_assessments', 'substances_of_concern_assessment_items']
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
-- 5. Reading what still stands.
-- ---------------------------------------------------------------------------------------------------------

CREATE VIEW substances_of_concern_assessments_current WITH (security_invoker = true) AS
  SELECT a.* FROM substances_of_concern_assessments a
   WHERE NOT EXISTS (SELECT 1 FROM substances_of_concern_assessments s WHERE s.tenant_id = a.tenant_id AND s.supersedes_id = a.id);

CREATE VIEW substances_of_concern_assessment_items_current WITH (security_invoker = true) AS
  SELECT i.* FROM substances_of_concern_assessment_items i
   WHERE NOT EXISTS (SELECT 1 FROM substances_of_concern_assessment_items s WHERE s.tenant_id = i.tenant_id AND s.supersedes_id = i.id);

COMMENT ON VIEW substances_of_concern_assessments_current IS 'Substance-of-concern assessments not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW substances_of_concern_assessment_items_current IS 'Substance entries not replaced by a correction. Entries of an assessment that has itself been replaced are still listed here; join to substances_of_concern_assessments_current to keep only the standing assessment. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON substances_of_concern_assessments_current, substances_of_concern_assessment_items_current FROM PUBLIC;
GRANT SELECT ON substances_of_concern_assessments_current, substances_of_concern_assessment_items_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 6. Audit actions.
-- ---------------------------------------------------------------------------------------------------------

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.substances_assessment_recorded', 'openppwr_app'),
  ('packaging.substances_assessment_corrected', 'openppwr_app'),
  ('packaging.substance_of_concern_recorded', 'openppwr_app'),
  ('packaging.substance_of_concern_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------
-- 7. Assertions.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_tables text[] := ARRAY['substances_of_concern_assessments', 'substances_of_concern_assessment_items'];
  v_views text[] := ARRAY['substances_of_concern_assessments_current', 'substances_of_concern_assessment_items_current'];
  v_once text[] := ARRAY['substances_of_concern_assessments_supersedes_once', 'substances_of_concern_items_supersedes_once'];
  v_supersede_fks text[] := ARRAY['substances_of_concern_assessments_supersedes_same_packaging', 'substances_of_concern_items_supersedes_same_assessment'];
  v_supersede_widths integer[] := ARRAY[3, 4];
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

  FOREACH v_name IN ARRAY v_views
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_name::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '% is not security_invoker: it would bypass row-level security', v_name;
    END IF;
    IF has_table_privilege('public', v_name, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_name;
    END IF;
  END LOOP;

  -- The evidence link is typed: a composite key on three columns into evidence_files, with a constant type.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'substances_of_concern_assessments'::regclass AND contype = 'f'
                  AND confrelid = 'evidence_files'::regclass AND cardinality(conkey) = 3) THEN
    RAISE EXCEPTION 'the evidence link of substances_of_concern_assessments is not a typed three-column key';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'substances_of_concern_assessments'::regclass AND contype = 'c'
                  AND pg_get_constraintdef(oid) LIKE '%evidence_type%SUBSTANCES_OF_CONCERN_ASSESSMENT%') THEN
    RAISE EXCEPTION 'substances_of_concern_assessments.evidence_type is not fixed to SUBSTANCES_OF_CONCERN_ASSESSMENT';
  END IF;

  -- Every reference into `packaging` or the parent assessment cascades, otherwise the demonstration reset (046) fails.
  SELECT string_agg(DISTINCT c.conname, ', ') INTO v_problem
    FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conrelid = ANY (ARRAY['substances_of_concern_assessments'::regclass, 'substances_of_concern_assessment_items'::regclass])
     AND c.confrelid = ANY (ARRAY['packaging'::regclass, 'substances_of_concern_assessments'::regclass]) AND c.confdeltype <> 'c'
     AND c.conname NOT LIKE '%supersedes%';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference packaging or their assessment without cascade: %', v_problem;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'substances_of_concern_assessment_items'::regclass
                  AND tgname = 'substances_of_concern_items_live_assessment' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'the trigger that refuses entries for a replaced or negative assessment is missing or disabled';
  END IF;

  IF (SELECT count(*) FROM audit_action_registry
       WHERE allowed_principal = 'openppwr_app'
         AND action_pattern IN ('packaging.substances_assessment_recorded', 'packaging.substances_assessment_corrected',
                                'packaging.substance_of_concern_recorded', 'packaging.substance_of_concern_corrected')) <> 4 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
