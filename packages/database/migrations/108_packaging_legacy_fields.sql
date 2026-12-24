-- SPDX-License-Identifier: Apache-2.0
-- 108 - the old fields of a packaging may be empty on a new row: `packaging_type` and `country`
--
-- Not an Article item. Version 1.0 described a packaging with one type (`packaging_type`: sales, grouped, transport,
-- ecommerce, reusable) and one country (`packaging.country`). Both have a successor since migrations 042 and 056: the level
-- and the reusability of the packaging (`packaging_level`, `reusable`) and the table of the Member States where it is made
-- available (`packaging_markets`). The 2.0.0 import takes the successors and refuses the old names (`FIELD_REMOVED`), so a
-- packaging that arrives that way has no value to put in the old columns.
--
-- What it does:
--
--   * `packaging.packaging_type` and `packaging.country` accept NULL. The list of values of `packaging_type` and everything
--     else about both columns stays as it is: a NULL passes a CHECK, and a value is checked as before. No existing row
--     is touched, so every packaging that has a value keeps it, and the old routes keep writing them.
--   * For a packaging with a `country` and no market row for that country, one market row is added, marked
--     `origin = 'backfilled_from_legacy_country_2_0_0'`, stating the country and nothing else (no role, no date, no author). The
--     value is its own, not the one of migration 056: the row of 056 stood in 1.4.0 and was read as a market; this one is a
--     supposition of the upgrade, not a record of a person, and the rules that need a recorded market do not take it for one. Migration 056 copied the country of every packaging that existed
--     then; a packaging imported afterwards by the catalogue import has no market row and was read through `country`
--     alone. Nothing is guessed: the row says only what the packaging already said.
--
-- What it refuses to do:
--
--   * It does not give an old packaging a `packaging_level` or `reusable` it never had. A packaging whose type is
--     `reusable` and whose level is empty stays that way: the type was never a level, and deriving one would decide the
--     packaging's conformity route on the operator's behalf (migration 042 says so).
--   * It does not remove, rename or rewrite a value. `legacy` in the 2.0.0 API is a read-only block that shows these
--     columns as they are.
--
-- What it proves before it commits (and stops if it cannot):
--
--   * the text of every packaging row is the same before and after, and the text of every market row that existed is
--     the same before and after;
--   * the set of countries each packaging is on the market in, as the assessment reads it (its country and its active
--     markets together), is the same before and after for every packaging.
--
-- The market rows are inserted by this migration. The trigger that records a change of assessment input
-- (track_assessment_input_change) is switched off on the market table for that one INSERT, inside this transaction, and
-- switched on again before the proofs, which check that it is. Reason: the row only states the country the packaging already
-- named, so for a packaging whose set of markets is the same before and after (the proof below) nothing the rules read has
-- changed, and recording "changed now" would make every assessment of an upgraded deployment look out of date and block the
-- next freeze. Where the set of markets of a packaging is NOT the same afterwards, the change is recorded exactly as the
-- trigger would have recorded it, so that assessment is out of date and says so. No audit event is written and the audit
-- chain is untouched.

BEGIN;

DO $guard$
DECLARE
  v_exempt boolean;
BEGIN
  -- The proofs below read every tenant's rows under FORCE ROW LEVEL SECURITY (the same dependency as migration 056).
  SELECT rolsuper OR rolbypassrls INTO v_exempt FROM pg_roles WHERE rolname = current_user;
  IF NOT coalesce(v_exempt, false) THEN
    RAISE EXCEPTION 'migration 108 proves that no packaging or market row changes and must see every tenant''s rows; role % is neither superuser nor BYPASSRLS', current_user;
  END IF;
END
$guard$;

-- The state to compare with. Markets are compared as the engine reads them: the country of the packaging and the countries
-- of its current, not withdrawn market rows, as one sorted list.
CREATE TEMPORARY TABLE openppwr_packaging_before ON COMMIT DROP AS
  SELECT p.tenant_id, p.id,
         md5(p::text) AS row_digest,
         (SELECT coalesce(array_agg(DISTINCT c ORDER BY c), ARRAY[]::text[])
            FROM (SELECT p.country AS c WHERE p.country IS NOT NULL
                  UNION
                  SELECT a.country_code FROM packaging_markets_active a WHERE a.tenant_id = p.tenant_id AND a.packaging_id = p.id) s) AS markets
    FROM packaging p;

CREATE TEMPORARY TABLE openppwr_markets_before ON COMMIT DROP AS
  SELECT m.tenant_id, m.id, md5(m::text) AS row_digest FROM packaging_markets m;

ALTER TABLE packaging ALTER COLUMN packaging_type DROP NOT NULL;
ALTER TABLE packaging ALTER COLUMN country DROP NOT NULL;

COMMENT ON COLUMN packaging.packaging_type IS 'Not an Article item. The type of version 1.0 (sales, grouped, transport, ecommerce, reusable). NULL on a packaging that arrived through the 2.0.0 import, which states packaging_level and reusable instead. Read-only in the 2.0.0 API (the legacy block).';
COMMENT ON COLUMN packaging.country IS 'Not an Article item. The main market of version 1.0. NULL on a packaging that arrived through the 2.0.0 import, which records its markets in packaging_markets. Read-only in the 2.0.0 API (the legacy block).';

-- The value of the origin of the rows below. The list of migration 056 gets one more value; the row that states nothing more than the country
-- stays one that states nothing more.
ALTER TABLE packaging_markets DROP CONSTRAINT packaging_markets_origin_check;
ALTER TABLE packaging_markets ADD CONSTRAINT packaging_markets_origin_check CHECK (origin IN ('recorded', 'backfilled_from_packaging_country', 'backfilled_from_legacy_country_2_0_0'));
ALTER TABLE packaging_markets DROP CONSTRAINT packaging_markets_backfill_states_nothing_more;
ALTER TABLE packaging_markets ADD CONSTRAINT packaging_markets_backfill_states_nothing_more CHECK (
  origin NOT IN ('backfilled_from_packaging_country', 'backfilled_from_legacy_country_2_0_0')
  OR (market_role IS NULL AND first_made_available_on IS NULL AND withdrawn_on IS NULL AND supersedes_id IS NULL AND recorded_by IS NULL));
COMMENT ON COLUMN packaging_markets.origin IS 'Not an Article item. recorded = stated by an operator through the API; backfilled_from_packaging_country = copied from packaging.country by migration 056, with no other fact stated; backfilled_from_legacy_country_2_0_0 = copied from packaging.country by the upgrade to 2.0.0 (migration 108), a supposition and not a record: the registration rules do not take it for a recorded market.';

-- One market row for a country the packaging names and the market table does not know. A row of any state (current,
-- replaced, withdrawn) counts as "knows", because a second original for the same packaging and country is refused by the
-- unique index and a replaced row must not be resurrected beside its replacement.
DO $off$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'packaging_markets'::regclass AND tgname = 'track_assessment_input_change' AND NOT tgisinternal) THEN
    ALTER TABLE packaging_markets DISABLE TRIGGER track_assessment_input_change;
  END IF;
END
$off$;

INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, market_role, first_made_available_on, withdrawn_on, origin, supersedes_id, recorded_by)
SELECT p.tenant_id, gen_random_uuid(), p.id, p.country, NULL, NULL, NULL, 'backfilled_from_legacy_country_2_0_0', NULL, NULL
  FROM packaging p
 WHERE p.country IS NOT NULL AND p.country ~ '^[A-Z]{2}$'
   AND NOT EXISTS (SELECT 1 FROM packaging_markets m WHERE m.tenant_id = p.tenant_id AND m.packaging_id = p.id AND m.country_code = p.country);

DO $on$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'packaging_markets'::regclass AND tgname = 'track_assessment_input_change' AND NOT tgisinternal AND tgenabled = 'D') THEN
    ALTER TABLE packaging_markets ENABLE TRIGGER track_assessment_input_change;
  END IF;
END
$on$;

-- A packaging whose set of markets differs afterwards is recorded as changed now, as the trigger would have done.
INSERT INTO assessment_input_changes (tenant_id, packaging_id, changed_at, source)
SELECT b.tenant_id, b.id, clock_timestamp(), 'packaging_markets'
  FROM openppwr_packaging_before b
 WHERE b.markets IS DISTINCT FROM (
   SELECT coalesce(array_agg(DISTINCT c ORDER BY c), ARRAY[]::text[])
     FROM (SELECT p.country AS c FROM packaging p WHERE p.tenant_id = b.tenant_id AND p.id = b.id AND p.country IS NOT NULL
           UNION
           SELECT a.country_code FROM packaging_markets_active a WHERE a.tenant_id = b.tenant_id AND a.packaging_id = b.id) s)
ON CONFLICT (tenant_id, packaging_id) DO UPDATE SET changed_at = excluded.changed_at, source = excluded.source;

DO $assert$
DECLARE
  v_count bigint;
  v_examples text;
BEGIN
  IF (SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'packaging' AND column_name = 'packaging_type') <> 'YES'
     OR (SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'packaging' AND column_name = 'country') <> 'YES' THEN
    RAISE EXCEPTION 'packaging.packaging_type and packaging.country must accept NULL';
  END IF;

  -- The text of every packaging row, unchanged.
  SELECT count(*), (array_agg(b.tenant_id::text || '/' || b.id ORDER BY b.tenant_id, b.id))[1:20]::text INTO v_count, v_examples
    FROM openppwr_packaging_before b
    LEFT JOIN packaging p ON p.tenant_id = b.tenant_id AND p.id = b.id
   WHERE p.id IS NULL OR md5(p::text) <> b.row_digest;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'migration 108 changed or lost % packaging row(s) (first 20 as tenant/id: %)', v_count, v_examples;
  END IF;
  IF (SELECT count(*) FROM packaging) <> (SELECT count(*) FROM openppwr_packaging_before) THEN
    RAISE EXCEPTION 'migration 108 changed the number of packaging rows';
  END IF;

  -- The text of every market row that existed, unchanged.
  SELECT count(*) INTO v_count
    FROM openppwr_markets_before b
    LEFT JOIN packaging_markets m ON m.tenant_id = b.tenant_id AND m.id = b.id
   WHERE m.id IS NULL OR md5(m::text) <> b.row_digest;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'migration 108 changed or lost % existing market row(s)', v_count;
  END IF;

  -- The set of markets of each packaging, as the assessment reads it, unchanged.
  SELECT count(*), (array_agg(b.tenant_id::text || '/' || b.id ORDER BY b.tenant_id, b.id))[1:20]::text INTO v_count, v_examples
    FROM openppwr_packaging_before b
   WHERE b.markets IS DISTINCT FROM (
     SELECT coalesce(array_agg(DISTINCT c ORDER BY c), ARRAY[]::text[])
       FROM (SELECT p.country AS c FROM packaging p WHERE p.tenant_id = b.tenant_id AND p.id = b.id AND p.country IS NOT NULL
             UNION
             SELECT a.country_code FROM packaging_markets_active a WHERE a.tenant_id = b.tenant_id AND a.packaging_id = b.id) s);
  IF v_count <> 0 THEN
    RAISE NOTICE 'migration 108: the markets of % packaging row(s) differ afterwards and are recorded as changed input (first 20 as tenant/id: %)', v_count, v_examples;
  END IF;

  -- The input trigger works again on the market table.
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'packaging_markets'::regclass AND tgname = 'track_assessment_input_change' AND NOT tgisinternal AND tgenabled <> 'O') THEN
    RAISE EXCEPTION 'the assessment input trigger of packaging_markets is not enabled after migration 108';
  END IF;

  -- Every packaging that names a country now has a market row for it, of whatever state.
  SELECT count(*) INTO v_count FROM packaging p
   WHERE p.country IS NOT NULL AND p.country ~ '^[A-Z]{2}$'
     AND NOT EXISTS (SELECT 1 FROM packaging_markets m WHERE m.tenant_id = p.tenant_id AND m.packaging_id = p.id AND m.country_code = p.country);
  IF v_count <> 0 THEN
    RAISE EXCEPTION '% packaging row(s) name a country with no market row after the backfill', v_count;
  END IF;

  -- Rows this migration added state the country and nothing more (the CHECK of migration 056 holds that too).
  SELECT count(*) INTO v_count FROM packaging_markets m
   WHERE m.origin IN ('backfilled_from_packaging_country', 'backfilled_from_legacy_country_2_0_0')
     AND (m.market_role IS NOT NULL OR m.first_made_available_on IS NOT NULL OR m.withdrawn_on IS NOT NULL OR m.supersedes_id IS NOT NULL OR m.recorded_by IS NOT NULL);
  IF v_count <> 0 THEN
    RAISE EXCEPTION '% copied market row(s) state more than the country', v_count;
  END IF;
END
$assert$;

COMMIT;
