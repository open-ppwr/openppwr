-- 055: change log of packaging design and characteristics, and of the standards and specifications conformity rests
-- on (Article 15(4)), with the manufacturer's decision on whether conformity could be affected and the re-assessment
-- that follows.
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 15(4)  "Manufacturers shall ensure that procedures are in place for series production of packaging to
--                  remain in conformity with this Regulation. Manufacturers shall adequately take into account changes
--                  in packaging design or in characteristics, as well as changes in harmonised standards, common
--                  technical specifications or other technical specifications by reference to which conformity is
--                  declared or by application of which its conformity is verified. Where the manufacturers find that
--                  the packaging's conformity could be affected, they shall carry out a re-assessment in accordance
--                  with the conformity assessment procedure referred to in Article 38, or have it carried out on their
--                  behalf."
--
-- What the text fixes and what it leaves open:
--
--   * Five kinds of change are named, not four: a change in the packaging DESIGN, a change in its CHARACTERISTICS, and
--     a change in a HARMONISED STANDARD, in COMMON TECHNICAL SPECIFICATIONS or in OTHER TECHNICAL SPECIFICATIONS "by
--     reference to which conformity is declared or by application of which its conformity is verified". Common and
--     other specifications are different things in the Regulation (Article 37 against the other specifications of
--     Annex VII point 2(d)(iii)), so they are kept apart and not folded into one "specification" value.
--   * The trigger of the duty is the manufacturer's own finding: "Where the manufacturers find that the packaging's
--     conformity could be affected". The text sets no test for that finding and no period for the re-assessment. The
--     finding is therefore a boolean the operator states (`conformity_may_be_affected`), with no default; the database
--     does not infer it from the kind of change or from assessment results.
--   * What the text does fix is the consequence of that finding: a re-assessment "shall" be carried out. So a change
--     recorded as one that may affect conformity cannot be recorded as needing no re-assessment
--     (`packaging_change_log_reassessment_follows_finding`). The reverse is open: a manufacturer may re-assess although
--     it did not find that conformity could be affected, so `reassessment_required` may be true when the finding is
--     false.
--   * What that CHECK does not decide, and the product does not either: whether the finding was right (whether the
--     change really could affect conformity); whether a re-assessment, once recorded, was carried out "in accordance
--     with the conformity assessment procedure referred to in Article 38" (which also covers the technical
--     documentation and the EU declaration, not only the product's assessment run); and when it had to be done.
--     `reassessment_assessment_id` points at an assessment run of the same packaging as the link the operator makes
--     between the change and the re-assessment. The link is the operator's statement, not a proof that the run
--     satisfies Article 38.
--   * `changed_at` is a calendar date. The text speaks of a change, not a moment, and an operator rarely knows the hour;
--     a timestamp would force an invented time of day.
--
-- Missing data is null here and never a default: no column answers "was conformity affected" or "was it re-assessed"
-- with false for want of an answer. An unlinked re-assessment is NULL, and a change whose finding was not made has no
-- row.
--
-- Shape: the same as migrations 050, 052 and 054. The table is append-only. A correction is a new row naming the row it
-- replaces (`supersedes_id`), a unique index lets a row be replaced once, and `openppwr_app` holds SELECT and INSERT and
-- nothing else. The re-assessment is typically known after the change was logged: it is recorded by a correction that
-- carries the link, not by updating the earlier row.
--
-- One addition to an existing table, and why. The same-packaging rule for the linked assessment needs a key
-- `(tenant_id, id, packaging_id)` on `assessments`. The primary key is `(tenant_id, id)`, so the new unique constraint
-- is implied by it, adds no restriction and changes no row. The foreign key sets the link to NULL when the assessment
-- is deleted: the demonstration reset (migration 046) deletes assessments before packaging.

BEGIN;

ALTER TABLE assessments ADD CONSTRAINT assessments_identity UNIQUE (tenant_id, id, packaging_id);

-- ---------------------------------------------------------------------------------------------------------
-- 1. Packaging change log (Article 15(4)).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE packaging_change_log (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  -- Insertion order, strictly increasing. A timestamp can tie inside one transaction; this cannot.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  changed_at date NOT NULL CHECK (changed_at BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  change_kind text NOT NULL CHECK (change_kind IN (
    'design', 'characteristics', 'harmonised_standard', 'common_specification', 'other_technical_specification')),
  change_description text NOT NULL CHECK (length(btrim(change_description)) BETWEEN 1 AND 4000),
  conformity_may_be_affected boolean NOT NULL,
  reassessment_required boolean NOT NULL,
  reassessment_assessment_id uuid,
  recorded_by uuid NOT NULL,
  supersedes_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  -- The re-assessment is an assessment of the same packaging.
  CONSTRAINT packaging_change_log_assessment_same_packaging
    FOREIGN KEY (tenant_id, reassessment_assessment_id, packaging_id) REFERENCES assessments (tenant_id, id, packaging_id)
    ON DELETE SET NULL (reassessment_assessment_id),
  CONSTRAINT packaging_change_log_identity UNIQUE (tenant_id, id, packaging_id),
  -- A correction names a change entry of the same packaging.
  CONSTRAINT packaging_change_log_supersedes_same_packaging
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES packaging_change_log (tenant_id, id, packaging_id),
  CONSTRAINT packaging_change_log_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id),
  -- Article 15(4): where the manufacturer finds conformity could be affected, it "shall carry out a re-assessment".
  CONSTRAINT packaging_change_log_reassessment_follows_finding CHECK (NOT conformity_may_be_affected OR reassessment_required),
  -- A re-assessment is only linked where one is required.
  CONSTRAINT packaging_change_log_link_needs_requirement CHECK (reassessment_assessment_id IS NULL OR reassessment_required)
);

CREATE UNIQUE INDEX packaging_change_log_supersedes_once ON packaging_change_log (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_change_log_by_packaging ON packaging_change_log (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_change_log IS 'Article 15(4): a change in packaging design or characteristics, or in a harmonised standard, common technical specification or other technical specification by reference to which conformity is declared or verified; the manufacturer''s finding on whether conformity could be affected; and the re-assessment that follows such a finding. Append-only; a correction is a new row naming the row it replaces. The CHECKs bind a finding to the duty it triggers; they do not decide whether the finding was right or whether a re-assessment satisfied Article 38.';
COMMENT ON COLUMN packaging_change_log.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_change_log.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_change_log.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_change_log.packaging_id IS 'Article 15(4): "series production of packaging" - the packaging whose design, characteristics or reference standards changed.';
COMMENT ON COLUMN packaging_change_log.changed_at IS 'Article 15(4): when the change took place ("changes in packaging design or in characteristics", "changes in harmonised standards"). A calendar date; the text names no moment and sets no period for taking the change into account.';
COMMENT ON COLUMN packaging_change_log.change_kind IS 'Article 15(4), second sentence: design ("changes in packaging design"), characteristics ("or in characteristics"), harmonised_standard ("changes in harmonised standards"), common_specification ("common technical specifications"), other_technical_specification ("or other technical specifications by reference to which conformity is declared or by application of which its conformity is verified").';
COMMENT ON COLUMN packaging_change_log.change_description IS 'Article 15(4): what changed, in the operator''s words ("shall adequately take into account changes").';
COMMENT ON COLUMN packaging_change_log.conformity_may_be_affected IS 'Article 15(4), third sentence: "Where the manufacturers find that the packaging''s conformity could be affected". The manufacturer''s own finding; the text sets no test for it. No default, and never inferred from the kind of change or from assessment results.';
COMMENT ON COLUMN packaging_change_log.reassessment_required IS 'Article 15(4), third sentence: "they shall carry out a re-assessment in accordance with the conformity assessment procedure referred to in Article 38". Must be true when conformity_may_be_affected is true (CHECK); may be true when it is false, because the text does not forbid a re-assessment without such a finding. No default.';
COMMENT ON COLUMN packaging_change_log.reassessment_assessment_id IS 'Article 15(4): "carry out a re-assessment [...] or have it carried out on their behalf" - the assessment run of the same packaging the operator links to this change as the re-assessment. NULL until the re-assessment is carried out and recorded; the link is the operator''s statement and does not prove that the run satisfies Article 38. Set to NULL when the assessment is deleted.';
COMMENT ON COLUMN packaging_change_log.recorded_by IS 'Not an Article item. Identity that recorded the change.';
COMMENT ON COLUMN packaging_change_log.supersedes_id IS 'Not an Article item. The change entry this row corrects (for example to link the re-assessment once it exists), which must concern the same packaging. NULL for an original record.';
COMMENT ON COLUMN packaging_change_log.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. Row-level security and grants: the same statements as on every append-only table.
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE packaging_change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_change_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_change_log
  USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON packaging_change_log FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_change_log TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 3. Reading what still stands.
-- ---------------------------------------------------------------------------------------------------------

CREATE VIEW packaging_change_log_current WITH (security_invoker = true) AS
  SELECT l.* FROM packaging_change_log l
   WHERE NOT EXISTS (SELECT 1 FROM packaging_change_log s WHERE s.tenant_id = l.tenant_id AND s.supersedes_id = l.id);

COMMENT ON VIEW packaging_change_log_current IS 'Change entries not replaced by a correction. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON packaging_change_log_current FROM PUBLIC;
GRANT SELECT ON packaging_change_log_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Assertions: the migration proves the protection is in place instead of assuming that writing it was enough.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text := 'packaging_change_log';
  v_problem text;
  v_flags record;
  v_count integer;
BEGIN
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

  SELECT count(*) INTO v_count FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'packaging_change_log_supersedes_once'
     AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the "replace only once" unique index is missing or is not unique and partial';
  END IF;
  SELECT count(*) INTO v_count FROM pg_constraint
   WHERE conname = 'packaging_change_log_supersedes_same_packaging' AND contype = 'f' AND cardinality(conkey) = 3;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the supersede foreign key does not cover (tenant_id, supersedes_id, packaging_id)';
  END IF;
  SELECT count(*) INTO v_count FROM pg_constraint
   WHERE conname = 'packaging_change_log_assessment_same_packaging' AND contype = 'f' AND cardinality(conkey) = 3
     AND confrelid = 'assessments'::regclass AND confdeltype = 'n';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the re-assessment foreign key does not tie the assessment to the same packaging with SET NULL';
  END IF;
  -- Both CHECKs that bind the finding to the duty exist.
  SELECT count(*) INTO v_count FROM pg_constraint
   WHERE conrelid = v_table::regclass AND contype = 'c'
     AND conname IN ('packaging_change_log_reassessment_follows_finding', 'packaging_change_log_link_needs_requirement');
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'the checks binding a finding to a required re-assessment are missing';
  END IF;
  -- No column hides "not stated" behind a default.
  IF EXISTS (SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
              WHERE d.adrelid = v_table::regclass AND a.attname IN ('conformity_may_be_affected', 'reassessment_required', 'reassessment_assessment_id')) THEN
    RAISE EXCEPTION 'a default stands in for a stated finding on %', v_table;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'packaging_change_log_current'::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
    RAISE EXCEPTION 'packaging_change_log_current is not security_invoker: it would bypass row-level security';
  END IF;
  IF has_table_privilege('public', 'packaging_change_log_current', 'SELECT') THEN
    RAISE EXCEPTION 'PUBLIC can read packaging_change_log_current';
  END IF;

  SELECT string_agg(c.relname || '.' || a.attname, ', ') INTO v_problem
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relname = v_table AND c.relnamespace = 'public'::regnamespace
     AND coalesce(col_description(c.oid, a.attnum), '') !~ '(Article 15\(4\)|Not an Article item)';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'columns without a reference to the paragraph they come from: %', v_problem;
  END IF;

  -- Every reference into `packaging` cascades, otherwise the demonstration reset (migration 046) fails.
  SELECT string_agg(DISTINCT c.conname, ', ') INTO v_problem
    FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conrelid = v_table::regclass AND c.confrelid = 'packaging'::regclass AND c.confdeltype <> 'c';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'packaging_change_log references packaging without cascade: %', v_problem;
  END IF;
END
$assert$;

COMMIT;
