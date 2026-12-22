-- 054: verifications an importer makes before placing packaging on the market (Article 18(2)) and a distributor makes
-- before making it available (Article 19(2)).
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 18(2)  "Before placing packaging on the market, importers shall ensure that:
--                  (a) the conformity assessment procedure referred to in Article 38 has been carried out by the
--                      manufacturer and that the manufacturer has drawn up the technical documentation referred to in
--                      Annex VII and required under or pursuant to Articles 5 to 11;
--                  (b) the packaging is labelled in accordance with Article 12;
--                  (c) the packaging is accompanied by the required documents; and
--                  (d) the manufacturer has complied with the requirements set out in Article 15(5) and (6)."
--   Article 19(2)  "Before making packaging available on the market, distributors shall verify that:
--                  (a) the producer that is subject to the obligations on extended producer responsibility for the
--                      packaging is registered in the register of producers referred to in Article 44;
--                  (b) the packaging is labelled in accordance with Article 12; and
--                  (c) the manufacturer and the importer have complied with the requirements set out in Article 15(5)
--                      and (6) and Article 18(3), respectively."
--
-- What the text fixes and what it leaves open:
--
--   * The two lists are different and not interchangeable. Importers have four items (a) to (d); distributors have
--     three items (a) to (c), and only one of them (labelling) has the same subject. A distributor verification of an
--     importer item, or the reverse, is not a record of anything the Regulation asks for, so the database refuses it
--     (CHECK `operator_verifications_kind_matches_role`), not the application alone.
--   * Each kind is named by the paragraph and the letter, so the letter of the provision stays readable in the data:
--     `art_18_2_a_assessment_and_documentation`, and so on. The word after the letter is a reminder, not the text.
--   * The role is stored with the operator and joined to `economic_operator_roles` (migration 045) through a composite
--     foreign key, as migrations 045 and 049 do for the manufacturer: the party recorded as the importer must hold the
--     importer role in this tenant, and a distributor the distributor role.
--   * The text says "ensure" (importer) and "verify" (distributor) and sets no period and no form of proof. The record
--     holds the date of the verification, the outcome the operator states and a pointer to evidence. It does not
--     decide whether the verification was sufficient and it infers no outcome from other data.
--   * Article 18(2), second subparagraph, and Article 19(3): where the operator considers or has reason to believe that
--     the packaging is not in conformity, it "shall not place the packaging on the market until it has been brought
--     into conformity" (importer) or "shall not make the packaging available [...] until it has been brought into
--     conformity or until the manufacturer or importer complies" (distributor). The outcome `not_confirmed` records
--     such a finding. The consequence (a hold) is the operator's duty; this table does not block anything.
--
-- Missing data is null here and never a default. An unperformed verification has no row; there is no outcome meaning
-- "not done". `outcome` is NOT NULL because a row exists only when a verification was recorded, and it has no default.
--
-- Shape: the same as migrations 050 and 052, and for the same reason. The table is append-only. A correction is a new
-- row naming the row it replaces (`supersedes_id`); a unique index lets a row be replaced once; `openppwr_app` holds
-- SELECT and INSERT and nothing else. A record of what an importer or distributor checked, and when, is worth something
-- to an authority only if it cannot be quietly rewritten. A correction must concern the same packaging, the same
-- operator and the same kind of verification, so a record of one check cannot be "corrected" into another.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. Operator verifications (Article 18(2) and Article 19(2)).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE operator_verifications (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  -- Insertion order, strictly increasing. A timestamp can tie inside one transaction; this cannot.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  operator_id uuid NOT NULL,
  operator_role text NOT NULL CHECK (operator_role IN ('importer', 'distributor')),
  verification_kind text NOT NULL CHECK (verification_kind IN (
    'art_18_2_a_assessment_and_documentation',
    'art_18_2_b_labelling',
    'art_18_2_c_accompanying_documents',
    'art_18_2_d_manufacturer_marking',
    'art_19_2_a_producer_registered',
    'art_19_2_b_labelling',
    'art_19_2_c_manufacturer_and_importer_marking')),
  verified_on date NOT NULL CHECK (verified_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  outcome text NOT NULL CHECK (outcome IN ('confirmed', 'not_confirmed')),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  -- The party must hold the role it is recorded under.
  FOREIGN KEY (tenant_id, operator_id, operator_role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  -- Importer items belong to importers and distributor items to distributors; nothing else is a record of Article
  -- 18(2) or 19(2).
  CONSTRAINT operator_verifications_kind_matches_role CHECK (
    (operator_role = 'importer' AND verification_kind IN (
       'art_18_2_a_assessment_and_documentation', 'art_18_2_b_labelling',
       'art_18_2_c_accompanying_documents', 'art_18_2_d_manufacturer_marking'))
    OR
    (operator_role = 'distributor' AND verification_kind IN (
       'art_19_2_a_producer_registered', 'art_19_2_b_labelling', 'art_19_2_c_manufacturer_and_importer_marking'))),
  CONSTRAINT operator_verifications_identity UNIQUE (tenant_id, id, packaging_id, operator_id, verification_kind),
  -- A correction names a verification of the same packaging, by the same operator, of the same kind.
  CONSTRAINT operator_verifications_supersedes_same_check
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id, operator_id, verification_kind)
    REFERENCES operator_verifications (tenant_id, id, packaging_id, operator_id, verification_kind),
  CONSTRAINT operator_verifications_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX operator_verifications_supersedes_once ON operator_verifications (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX operator_verifications_by_packaging ON operator_verifications (tenant_id, packaging_id, seq);
CREATE INDEX operator_verifications_by_operator ON operator_verifications (tenant_id, operator_id, seq);

COMMENT ON TABLE operator_verifications IS 'Article 18(2) (importer, items (a) to (d)) and Article 19(2) (distributor, items (a) to (c)): a verification the operator made before placing packaging on the market or making it available, by the item of the provision. Append-only; a correction is a new row naming the row it replaces. No row means not recorded, which is not "not verified" and not "verified".';
COMMENT ON COLUMN operator_verifications.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN operator_verifications.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN operator_verifications.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN operator_verifications.packaging_id IS 'Article 18(2) and Article 19(2): "the packaging" that the importer places on the market or the distributor makes available.';
COMMENT ON COLUMN operator_verifications.operator_id IS 'Article 18(2): "importers" - or Article 19(2): "distributors" - the party that made the verification. Must hold the role in operator_role (045).';
COMMENT ON COLUMN operator_verifications.operator_role IS 'Article 18(2) (importer) or Article 19(2) (distributor): the role the verification is made under. Carries the composite foreign key that forces the party to hold that role, and selects which list of items applies.';
COMMENT ON COLUMN operator_verifications.verification_kind IS 'Article 18(2)(a) to (d) for an importer: art_18_2_a_assessment_and_documentation (conformity assessment procedure carried out and Annex VII technical documentation drawn up), art_18_2_b_labelling (labelled in accordance with Article 12), art_18_2_c_accompanying_documents (accompanied by the required documents), art_18_2_d_manufacturer_marking (manufacturer complied with Article 15(5) and (6)). Article 19(2)(a) to (c) for a distributor: art_19_2_a_producer_registered (producer registered in the Article 44 register), art_19_2_b_labelling (labelled in accordance with Article 12), art_19_2_c_manufacturer_and_importer_marking (manufacturer complied with Article 15(5) and (6), importer with Article 18(3)). A kind of the other role is refused.';
COMMENT ON COLUMN operator_verifications.verified_on IS 'Article 18(2) "Before placing packaging on the market" and Article 19(2) "Before making packaging available on the market": the date the verification was made. The text sets no period; whether the date precedes the placing on the market is read from the packaging record, not enforced here.';
COMMENT ON COLUMN operator_verifications.outcome IS 'Article 18(2), second subparagraph, and Article 19(3): confirmed when the operator found the item satisfied; not_confirmed when it considers or has reason to believe it is not, in which case it "shall not place the packaging on the market until it has been brought into conformity" (importer) or "shall not make the packaging available" until the manufacturer or importer complies (distributor). Stated by the operator; no default, and no outcome means "not done" - an unperformed verification has no row.';
COMMENT ON COLUMN operator_verifications.evidence_id IS 'Article 18(2) and Article 19(2): the stored file that documents the verification (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN operator_verifications.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging, the same operator and the same kind of verification. NULL for an original record.';
COMMENT ON COLUMN operator_verifications.recorded_by IS 'Not an Article item. Identity that recorded the verification.';
COMMENT ON COLUMN operator_verifications.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. Row-level security and grants: the same statements as on every append-only table.
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE operator_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE operator_verifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON operator_verifications
  USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON operator_verifications FROM PUBLIC;
GRANT SELECT, INSERT ON operator_verifications TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 3. Reading what still stands: one definition for every reader, as in migrations 050 and 052.
-- ---------------------------------------------------------------------------------------------------------

CREATE VIEW operator_verifications_current WITH (security_invoker = true) AS
  SELECT v.* FROM operator_verifications v
   WHERE NOT EXISTS (SELECT 1 FROM operator_verifications s WHERE s.tenant_id = v.tenant_id AND s.supersedes_id = v.id);

COMMENT ON VIEW operator_verifications_current IS 'Operator verifications not replaced by a correction. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON operator_verifications_current FROM PUBLIC;
GRANT SELECT ON operator_verifications_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Assertions: the migration proves the protection is in place instead of assuming that writing it was enough.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text := 'operator_verifications';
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
   WHERE schemaname = 'public' AND indexname = 'operator_verifications_supersedes_once'
     AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the "replace only once" unique index is missing or is not unique and partial';
  END IF;
  -- The supersede key covers tenant, parent, packaging, operator and kind, so a correction cannot change any of them.
  SELECT count(*) INTO v_count FROM pg_constraint
   WHERE conname = 'operator_verifications_supersedes_same_check' AND contype = 'f' AND cardinality(conkey) = 5;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the supersede foreign key does not cover (tenant_id, supersedes_id, packaging_id, operator_id, verification_kind)';
  END IF;
  -- The role foreign key exists: the party must hold the role it is recorded under.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_table::regclass AND contype = 'f'
                  AND confrelid = 'economic_operator_roles'::regclass AND cardinality(conkey) = 3) THEN
    RAISE EXCEPTION 'operator_verifications does not reference economic_operator_roles on (tenant_id, operator_id, role)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_table::regclass AND conname = 'operator_verifications_kind_matches_role' AND contype = 'c') THEN
    RAISE EXCEPTION 'the check tying each kind of verification to the role it belongs to is missing';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'operator_verifications_current'::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
    RAISE EXCEPTION 'operator_verifications_current is not security_invoker: it would bypass row-level security';
  END IF;
  IF has_table_privilege('public', 'operator_verifications_current', 'SELECT') THEN
    RAISE EXCEPTION 'PUBLIC can read operator_verifications_current';
  END IF;

  -- Every column says which paragraph of the regulation it comes from, or that it is not an Article item.
  SELECT string_agg(c.relname || '.' || a.attname, ', ') INTO v_problem
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relname = v_table AND c.relnamespace = 'public'::regnamespace
     AND coalesce(col_description(c.oid, a.attnum), '') !~ '(Article 18\(2\)|Article 19\(2\)|Not an Article item)';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'columns without a reference to the paragraph they come from: %', v_problem;
  END IF;

  -- Every reference into `packaging` cascades, otherwise the demonstration reset (migration 046) fails.
  SELECT string_agg(DISTINCT c.conname, ', ') INTO v_problem
    FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conrelid = v_table::regclass AND c.confrelid = 'packaging'::regclass AND c.confdeltype <> 'c';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'operator_verifications references packaging without cascade: %', v_problem;
  END IF;
END
$assert$;

COMMIT;
