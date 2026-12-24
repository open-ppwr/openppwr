-- SPDX-License-Identifier: Apache-2.0
-- 106 - a gap is about a subject, and one gap exists for one cause of one subject
--
-- Not an Article item. Migration 105 gave every assessment a subject. A gap is created by an assessment and has to name the same thing:
-- a missing registration of a producer in one Member State is one gap of the subject (operator, country), however many packagings of
-- that producer are on that market.
--
-- What it adds, and nothing else (the same columns as on `assessments`, same meaning):
--
--   * `gaps.subject_kind`, `gaps.subject`, `gaps.subject_key`, and `gaps.packaging_id` that may be NULL for the kinds that are not
--     about a packaging.
--   * The uniqueness of a gap: (tenant, subject kind, subject key, rule, deduplication key) replaces (tenant, packaging, rule,
--     deduplication key). For every existing row (all of kind packaging, whose key is the packaging identifier) the two are the
--     same statement, so no existing row can collide; the migration checks that with a query before it replaces the constraint and
--     stops if it finds a collision.
--
-- What it does not do. No gap changes value or identifier; the migration counts the rows and hashes the text of every old column
-- of every row before and after. The table `evidence_requirements` is not changed: no rule about a subject other than a packaging asks
-- for a file, and a rule that did would have no packaging to ask the file for (the analysis is in the release notes).
--
-- The identifier of a gap of a packaging is derived as before (`GAP-` and the first 24 hex digits of the hash of tenant, packaging,
-- rule and cause). A gap of another subject adds the kind and the key to that text, so that the same cause of two subjects is two gaps.

BEGIN;

DO $guard$
DECLARE
  v_exempt boolean;
BEGIN
  SELECT rolsuper OR rolbypassrls INTO v_exempt FROM pg_roles WHERE rolname = current_user;
  IF NOT coalesce(v_exempt, false) THEN
    RAISE EXCEPTION 'migration 106 proves that no gap changes and must see every tenant''s rows; role % is neither superuser nor BYPASSRLS', current_user;
  END IF;
  IF to_regprocedure('openppwr_subject_key(text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'migration 106 needs migration 105';
  END IF;
END
$guard$;

CREATE TEMPORARY TABLE openppwr_gap_subjects_before ON COMMIT DROP AS
  SELECT (SELECT count(*) FROM gaps)::bigint AS gaps_n,
         (SELECT md5(coalesce(string_agg(r::text, E'\n' ORDER BY r.tenant_id, r.id), ''))
            FROM (SELECT tenant_id, id, packaging_id, rule_id, rule_version, deduplication_key, current_assessment_id, status, owner_id, remediation_notes, remediation_evidence_ids, history, created_at, updated_at FROM gaps) r) AS gaps_digest,
         (SELECT count(*) FROM audit_events)::bigint AS audit_n;

-- A collision under the new key is impossible for rows that are all of kind packaging; this is the check that says so.
DO $collision$
BEGIN
  IF EXISTS (SELECT 1 FROM gaps GROUP BY tenant_id, packaging_id, rule_id, deduplication_key HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'migration 106: two gaps share a packaging, a rule and a cause';
  END IF;
END
$collision$;

ALTER TABLE gaps
  ADD COLUMN subject_kind text NOT NULL DEFAULT 'packaging'
    CONSTRAINT gaps_subject_kind_values CHECK (subject_kind IN ('packaging', 'packaging_market', 'operator', 'operator_market', 'operator_market_year', 'plant_year')),
  ADD COLUMN subject jsonb;

UPDATE gaps SET subject = jsonb_build_object('packagingId', packaging_id) WHERE subject IS NULL;

ALTER TABLE gaps ALTER COLUMN subject SET NOT NULL;
CREATE TRIGGER gaps_subject_default BEFORE INSERT ON gaps FOR EACH ROW EXECUTE FUNCTION openppwr_subject_default();
ALTER TABLE gaps ADD COLUMN subject_key text GENERATED ALWAYS AS (openppwr_subject_key(subject_kind, subject)) STORED;
ALTER TABLE gaps ALTER COLUMN subject_key SET NOT NULL;
ALTER TABLE gaps ALTER COLUMN packaging_id DROP NOT NULL;

ALTER TABLE gaps
  ADD CONSTRAINT gaps_subject_valid CHECK (openppwr_subject_is_valid(subject_kind, subject)),
  ADD CONSTRAINT gaps_subject_packaging CHECK (
    CASE WHEN subject_kind IN ('packaging', 'packaging_market') THEN packaging_id IS NOT NULL AND packaging_id = subject ->> 'packagingId'
         ELSE packaging_id IS NULL END);

-- The unnamed UNIQUE of migration 001 is found by what it constrains.
DO $replace$
DECLARE
  v_name text;
BEGIN
  FOR v_name IN
    SELECT c.conname FROM pg_constraint c
     WHERE c.conrelid = 'gaps'::regclass AND c.contype = 'u'
       AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k)
           = ARRAY['deduplication_key', 'packaging_id', 'rule_id', 'tenant_id']
  LOOP
    EXECUTE format('ALTER TABLE gaps DROP CONSTRAINT %I', v_name);
  END LOOP;
END
$replace$;

ALTER TABLE gaps ADD CONSTRAINT gaps_one_per_subject_rule_cause UNIQUE (tenant_id, subject_kind, subject_key, rule_id, deduplication_key);

COMMENT ON COLUMN gaps.subject_kind IS 'Not an Article item. What the gap is about, the same kinds as assessments.subject_kind. Every gap written before this column existed is about a packaging.';
COMMENT ON COLUMN gaps.subject IS 'Not an Article item. The fields of the subject, fixed by its kind (openppwr_subject_is_valid).';
COMMENT ON COLUMN gaps.subject_key IS 'Not an Article item. The fields of the subject in the fixed order of its kind, joined by U+001F; internal.';

DO $assert$
DECLARE
  v_before record;
  v_after record;
BEGIN
  SELECT * INTO v_before FROM openppwr_gap_subjects_before;
  SELECT count(*)::bigint AS n,
         md5(coalesce(string_agg(r::text, E'\n' ORDER BY r.tenant_id, r.id), '')) AS digest
    INTO v_after
    FROM (SELECT tenant_id, id, packaging_id, rule_id, rule_version, deduplication_key, current_assessment_id, status, owner_id, remediation_notes, remediation_evidence_ids, history, created_at, updated_at FROM gaps) r;
  IF v_after.n <> v_before.gaps_n THEN
    RAISE EXCEPTION 'migration 106 changed the number of gaps: % before, % after', v_before.gaps_n, v_after.n;
  END IF;
  IF v_after.digest <> v_before.gaps_digest THEN
    RAISE EXCEPTION 'migration 106 changed the text of an existing gap';
  END IF;
  IF (SELECT count(*) FROM audit_events) <> v_before.audit_n THEN
    RAISE EXCEPTION 'migration 106 wrote or removed an audit event';
  END IF;
  IF EXISTS (SELECT 1 FROM gaps WHERE subject_kind <> 'packaging' OR subject <> jsonb_build_object('packagingId', packaging_id) OR subject_key <> packaging_id) THEN
    RAISE EXCEPTION 'migration 106 wrote a subject other than the packaging into an existing gap';
  END IF;
  IF (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = 'gaps'::regclass AND c.contype = 'u') <> 1 THEN
    RAISE EXCEPTION 'gaps must hold exactly one uniqueness constraint besides its key, found %', (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = 'gaps'::regclass AND c.contype = 'u');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'gaps'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'row-level security is not enabled and forced on gaps';
  END IF;
  IF has_table_privilege('public', 'gaps', 'SELECT') THEN
    RAISE EXCEPTION 'PUBLIC can read gaps';
  END IF;
END
$assert$;

-- The review freeze run verifies the audit chain with the principal that executes it, and the verification recomputes each hash with this function.
-- Without the privilege a freeze job ends in permission denied after its last attempt and no snapshot is made.
GRANT EXECUTE ON FUNCTION openppwr_audit_canonical_hash_v2(uuid, uuid, uuid, text, text, text, jsonb, timestamptz, text) TO openppwr_assessor;

COMMIT;
