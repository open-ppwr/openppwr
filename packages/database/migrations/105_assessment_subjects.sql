-- SPDX-License-Identifier: Apache-2.0
-- 105 - an assessment is about a subject: a packaging, a packaging on a market, an operator, an operator on a market, an operator on a market in a year
--
-- Not an Article item. Until this migration every result was about one packaging, so an obligation of a producer in one Member
-- State (registration, the annual report) became one finding for each packaging of that producer. A result now names what it is about.
--
-- What it adds, and nothing else:
--
--   * `assessments.subject_kind`   one of packaging, packaging_market, operator, operator_market, operator_market_year, plant_year.
--   * `assessments.subject`        the fields of the subject, a JSON object whose fields are fixed by the kind (see
--                                  `openppwr_subject_is_valid`): {packagingId}, {packagingId, country}, {operatorId},
--                                  {operatorId, country}, {operatorId, country, year}, {operatorId, plantCode, year}.
--   * `assessments.subject_key`    generated from the two above by `openppwr_subject_key`: the fields in the fixed order of the
--                                  kind joined by U+001F. For a packaging it is the packaging identifier, byte for byte. The key
--                                  never leaves the service; the API shows the object.
--   * `assessments.packaging_id`   may be NULL. It is NOT NULL for a packaging and a packaging on a market (and then equal to the
--                                  identifier in `subject`) and NULL for every other kind.
--   * `rule_versions.subject_kind` what a rule version is about; every existing version is a rule about a packaging.
--
-- What it does not do. Every existing assessment gets the subject {"packagingId": <its packaging_id>} of kind packaging, and
-- nothing else of it changes: the migration counts the rows and hashes the text of every old column of every row (the input
-- snapshot, the evidence snapshot, the time stamps, the identifiers) before and after, and stops if they differ. No audit event is
-- written (audit events are written by code, never by a migration; the migration counts them before and after as well).
--
-- Why a rewrite and not a trigger: `assessments` has no immutability trigger, so the backfill is one ordinary UPDATE of the new
-- column. The statement lists no old column; the proof below is what shows that none moved.
--
-- The index `assessments_one_per_run_pair` (migration 099) keeps its name and is rebuilt on the subject: with `packaging_id` NULL
-- for the producer kinds, the old index would let a chunk repeated after a crash write the same operator result twice.

BEGIN;

DO $guard$
DECLARE
  v_exempt boolean;
BEGIN
  -- The before-and-after proof reads every tenant's rows; the tables carry FORCE ROW LEVEL SECURITY, and a role that is neither
  -- superuser nor BYPASSRLS would read zero rows twice and "prove" nothing (the same dependency as migrations 056 and 107).
  SELECT rolsuper OR rolbypassrls INTO v_exempt FROM pg_roles WHERE rolname = current_user;
  IF NOT coalesce(v_exempt, false) THEN
    RAISE EXCEPTION 'migration 105 proves that no assessment changes and must see every tenant''s rows; role % is neither superuser nor BYPASSRLS', current_user;
  END IF;
END
$guard$;

CREATE TEMPORARY TABLE openppwr_subjects_before ON COMMIT DROP AS
  SELECT (SELECT count(*) FROM assessments)::bigint AS assessments_n,
         (SELECT md5(coalesce(string_agg(r::text, E'\n' ORDER BY r.tenant_id, r.id), ''))
            FROM (SELECT tenant_id, id, packaging_id, rule_id, rule_version, supersedes_id, status, input_snapshot, evidence_snapshot, evaluated_by, evaluated_at, recorded_at, run_id FROM assessments) r) AS assessments_digest,
         (SELECT count(*) FROM audit_events)::bigint AS audit_n,
         (SELECT count(*) FROM rule_versions)::bigint AS rules_n,
         (SELECT md5(coalesce(string_agg(r::text, E'\n' ORDER BY r.tenant_id, r.rule_id, r.version), ''))
            FROM (SELECT tenant_id, rule_id, version, source_reference, lifecycle_status, required_inputs, required_evidence, applicability, checks FROM rule_versions) r) AS rules_digest;

-- The fields of each kind, in the order the key is built. IMMUTABLE so that the key can be a generated column.
CREATE FUNCTION openppwr_subject_key(p_kind text, p_subject jsonb)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE p_kind
    WHEN 'packaging'            THEN p_subject ->> 'packagingId'
    WHEN 'packaging_market'     THEN (p_subject ->> 'packagingId') || chr(31) || (p_subject ->> 'country')
    WHEN 'operator'             THEN p_subject ->> 'operatorId'
    WHEN 'operator_market'      THEN (p_subject ->> 'operatorId') || chr(31) || (p_subject ->> 'country')
    WHEN 'operator_market_year' THEN (p_subject ->> 'operatorId') || chr(31) || (p_subject ->> 'country') || chr(31) || (p_subject ->> 'year')
    WHEN 'plant_year'           THEN (p_subject ->> 'operatorId') || chr(31) || (p_subject ->> 'plantCode') || chr(31) || (p_subject ->> 'year')
  END
$$;

-- A subject is exactly the fields of its kind: no field missing, none extra, a country of two capital letters, a year of four digits
-- (a JSON number), an operator identifier that is a lower case UUID, and text fields that are not empty and do not contain U+001F.
CREATE FUNCTION openppwr_subject_is_valid(p_kind text, p_subject jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p_subject IS NULL OR jsonb_typeof(p_subject) <> 'object' THEN false
    ELSE
      coalesce((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_subject) AS k), ARRAY[]::text[]) =
        CASE p_kind
          WHEN 'packaging'            THEN ARRAY['packagingId']
          WHEN 'packaging_market'     THEN ARRAY['country', 'packagingId']
          WHEN 'operator'             THEN ARRAY['operatorId']
          WHEN 'operator_market'      THEN ARRAY['country', 'operatorId']
          WHEN 'operator_market_year' THEN ARRAY['country', 'operatorId', 'year']
          WHEN 'plant_year'           THEN ARRAY['operatorId', 'plantCode', 'year']
          ELSE ARRAY['<unknown kind>']
        END
      AND (NOT p_subject ? 'packagingId' OR (jsonb_typeof(p_subject -> 'packagingId') = 'string' AND length(p_subject ->> 'packagingId') > 0 AND position(chr(31) IN (p_subject ->> 'packagingId')) = 0))
      AND (NOT p_subject ? 'operatorId'  OR (jsonb_typeof(p_subject -> 'operatorId') = 'string' AND (p_subject ->> 'operatorId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      AND (NOT p_subject ? 'country'     OR (jsonb_typeof(p_subject -> 'country') = 'string' AND (p_subject ->> 'country') ~ '^[A-Z]{2}$'))
      AND (NOT p_subject ? 'plantCode'   OR (jsonb_typeof(p_subject -> 'plantCode') = 'string' AND length(p_subject ->> 'plantCode') > 0 AND position(chr(31) IN (p_subject ->> 'plantCode')) = 0))
      AND (NOT p_subject ? 'year'        OR (jsonb_typeof(p_subject -> 'year') = 'number' AND (p_subject ->> 'year') ~ '^[0-9]{4}$'))
  END
$$;

-- A writer that does not know about subjects (the 1.4.0 code, a script, a test that inserts a row) writes a result about a packaging, and the
-- subject is filled in from `packaging_id`. Any other kind must state its subject.
CREATE FUNCTION openppwr_subject_default() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.subject IS NULL AND NEW.subject_kind = 'packaging' AND NEW.packaging_id IS NOT NULL THEN
    NEW.subject := jsonb_build_object('packagingId', NEW.packaging_id);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION openppwr_subject_default() FROM PUBLIC;

REVOKE ALL ON FUNCTION openppwr_subject_key(text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION openppwr_subject_is_valid(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_subject_key(text, jsonb) TO openppwr_app, openppwr_assessor, openppwr_worker, openppwr_maintenance, openppwr_security_owner;
GRANT EXECUTE ON FUNCTION openppwr_subject_is_valid(text, jsonb) TO openppwr_app, openppwr_assessor, openppwr_worker, openppwr_maintenance, openppwr_security_owner;

-- ---- rule versions ----------------------------------------------------------------------------------------------------------
ALTER TABLE rule_versions
  ADD COLUMN subject_kind text NOT NULL DEFAULT 'packaging'
    CONSTRAINT rule_versions_subject_kind_values CHECK (subject_kind IN ('packaging', 'packaging_market', 'operator', 'operator_market', 'operator_market_year', 'plant_year'));
COMMENT ON COLUMN rule_versions.subject_kind IS 'Not an Article item. What a verdict of this rule version is about. A version stored before subject kinds existed is a rule about a packaging.';

-- ---- assessments ------------------------------------------------------------------------------------------------------------
ALTER TABLE assessments
  ADD COLUMN subject_kind text NOT NULL DEFAULT 'packaging'
    CONSTRAINT assessments_subject_kind_values CHECK (subject_kind IN ('packaging', 'packaging_market', 'operator', 'operator_market', 'operator_market_year', 'plant_year')),
  ADD COLUMN subject jsonb;

UPDATE assessments SET subject = jsonb_build_object('packagingId', packaging_id) WHERE subject IS NULL;

ALTER TABLE assessments ALTER COLUMN subject SET NOT NULL;
CREATE TRIGGER assessments_subject_default BEFORE INSERT ON assessments FOR EACH ROW EXECUTE FUNCTION openppwr_subject_default();
ALTER TABLE assessments ADD COLUMN subject_key text GENERATED ALWAYS AS (openppwr_subject_key(subject_kind, subject)) STORED;
ALTER TABLE assessments ALTER COLUMN subject_key SET NOT NULL;
ALTER TABLE assessments ALTER COLUMN packaging_id DROP NOT NULL;

ALTER TABLE assessments
  ADD CONSTRAINT assessments_subject_valid CHECK (openppwr_subject_is_valid(subject_kind, subject)),
  ADD CONSTRAINT assessments_subject_packaging CHECK (
    CASE WHEN subject_kind IN ('packaging', 'packaging_market') THEN packaging_id IS NOT NULL AND packaging_id = subject ->> 'packagingId'
         ELSE packaging_id IS NULL END);

COMMENT ON COLUMN assessments.subject_kind IS 'Not an Article item. What the result is about: packaging, packaging_market, operator, operator_market, operator_market_year or plant_year. Every result written before this column existed is about a packaging.';
COMMENT ON COLUMN assessments.subject IS 'Not an Article item. The fields of the subject, fixed by its kind (openppwr_subject_is_valid).';
COMMENT ON COLUMN assessments.subject_key IS 'Not an Article item. The fields of the subject in the fixed order of its kind, joined by U+001F; for a packaging the packaging identifier. Internal: the API shows the subject object.';
COMMENT ON COLUMN assessments.packaging_id IS 'The packaging a result is about, for the kinds packaging and packaging_market; NULL for the other kinds (see subject).';

-- "The current assessment and the previous ones of one rule for one subject" is the question every run, every reader and the freeze ask.
CREATE INDEX assessments_subject_recorded ON assessments (tenant_id, subject_kind, subject_key, rule_id, recorded_at DESC);
-- A chunk repeated after a crash cannot write a pair twice, whatever the kind of its subject (same name as in migration 099).
DROP INDEX assessments_one_per_run_pair;
CREATE UNIQUE INDEX assessments_one_per_run_pair ON assessments (tenant_id, run_id, subject_kind, subject_key, rule_id, rule_version) WHERE run_id IS NOT NULL;

DO $assert$
DECLARE
  v_before record;
  v_after record;
BEGIN
  SELECT * INTO v_before FROM openppwr_subjects_before;
  SELECT count(*)::bigint AS n,
         md5(coalesce(string_agg(r::text, E'\n' ORDER BY r.tenant_id, r.id), '')) AS digest
    INTO v_after
    FROM (SELECT tenant_id, id, packaging_id, rule_id, rule_version, supersedes_id, status, input_snapshot, evidence_snapshot, evaluated_by, evaluated_at, recorded_at, run_id FROM assessments) r;
  IF v_after.n <> v_before.assessments_n THEN
    RAISE EXCEPTION 'migration 105 changed the number of assessments: % before, % after', v_before.assessments_n, v_after.n;
  END IF;
  IF v_after.digest <> v_before.assessments_digest THEN
    RAISE EXCEPTION 'migration 105 changed the text of an existing assessment';
  END IF;
  IF (SELECT count(*) FROM audit_events) <> v_before.audit_n THEN
    RAISE EXCEPTION 'migration 105 wrote or removed an audit event';
  END IF;
  IF EXISTS (SELECT 1 FROM assessments WHERE subject_kind <> 'packaging' OR subject <> jsonb_build_object('packagingId', packaging_id) OR subject_key <> packaging_id) THEN
    RAISE EXCEPTION 'migration 105 wrote a subject other than the packaging into an existing assessment';
  END IF;
  SELECT count(*)::bigint AS n,
         md5(coalesce(string_agg(r::text, E'\n' ORDER BY r.tenant_id, r.rule_id, r.version), ''))  AS digest
    INTO v_after
    FROM (SELECT tenant_id, rule_id, version, source_reference, lifecycle_status, required_inputs, required_evidence, applicability, checks FROM rule_versions) r;
  IF v_after.n <> v_before.rules_n OR v_after.digest <> v_before.rules_digest THEN
    RAISE EXCEPTION 'migration 105 changed an existing rule version';
  END IF;
  IF EXISTS (SELECT 1 FROM rule_versions WHERE subject_kind <> 'packaging') THEN
    RAISE EXCEPTION 'migration 105 wrote a subject kind other than packaging into an existing rule version';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'assessments'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'row-level security is not enabled and forced on assessments';
  END IF;
  IF (SELECT is_nullable FROM information_schema.columns WHERE table_name = 'assessments' AND column_name = 'packaging_id') <> 'YES' THEN
    RAISE EXCEPTION 'assessments.packaging_id still refuses NULL';
  END IF;
  IF has_table_privilege('public', 'assessments', 'SELECT') THEN
    RAISE EXCEPTION 'PUBLIC can read assessments';
  END IF;
END
$assert$;

COMMIT;
