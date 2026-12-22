-- SPDX-License-Identifier: Apache-2.0
-- 058 — Article 22: how long an economic operator must be able to name who supplied it and whom it supplied
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040,
-- Official Journal L, 2025/40, 22.1.2025, English):
--
--   Article 22(1)  "Economic operators shall, upon request, provide information to the market surveillance
--                  authorities on the following: (a) the identity of any economic operator that has supplied them
--                  with packaging or packaged products; (b) the identity of any economic operator to which they have
--                  supplied packaging or packaged products."
--   Article 22(2)  "Economic operators shall be able to provide the information referred to in paragraph 1, point (a),
--                  as follows: (a) as regards single use packaging: for 5 years from the date they supplied or were
--                  supplied with the packaging; (b) as regards reusable packaging: for 10 years from the date they
--                  have supplied or been supplied with the reusable packaging."
--
-- What the text fixes:
--
--   * The period is not a flat five years. It is 5 years for single-use packaging and 10 years for reusable packaging
--     (the same split as Article 15(3), migration 053).
--   * It runs from "the date they supplied or were supplied with the packaging". For a transfer that is the date of
--     the transfer, `packaging_chain_of_custody.transferred_on` (migration 045). It is not the date of placing on the
--     market, which is what Article 15(3) uses for the technical documentation.
--   * "single-use packaging" is defined as "packaging which is not reusable packaging" (Article 3), so a packaging
--     stated not to be reusable is single-use by definition; `packaging.reusable` (migration 042) carries that
--     statement and is nullable.
--
-- What the text leaves open, and what this migration therefore does not decide:
--
--   * Article 22(2) names "paragraph 1, point (a)" only, while its time clause says "supplied or were supplied". The
--     table stores one edge per transfer, which is point (a) for the receiving party and point (b) for the supplying
--     party, and computes one date per edge. `retain_until` is a date to keep the record until, never a date by which
--     anything is deleted; it therefore errs towards keeping the (b) side, which the Regulation does not forbid. The
--     product does not delete custody rows on this date.
--   * Article 22(1) covers "packaging or packaged products". The period of 22(2) is stated for "packaging" only. The
--     edge table is per packaging; it holds no period for packaged products and none is invented.
--   * Whether a missing reusability statement means single-use is not answered by the text. It is NULL here and the
--     period is NULL with it.
--
-- Shape of the change. A generated column cannot read another table, so the fact the period depends on has to sit on
-- the row: `reusability` ('single_use' or 'reusable', the two words migration 049 uses for the same distinction),
-- nullable, stated per transfer. `retain_until` is then GENERATED from `transferred_on` and `reusability`:
--
--   single_use  ->  transferred_on + 5 years
--   reusable    ->  transferred_on + 10 years
--   reusability NULL  ->  NULL
--
-- The expression is the one migration 053 proved immutable: the date is cast to `timestamp` (no time zone), a constant
-- `interval` is added, and the result is cast back to `date`. 29 February plus whole years lands on 28 February of a
-- non-leap target year, which is how PostgreSQL clamps month ends; the Regulation counts calendar years.
--
-- Backfill. Rows written before this migration have no `reusability`. The migration copies it once from
-- `packaging.reusable`, which is the operator's own statement, and only where that statement exists:
-- true -> 'reusable', false -> 'single_use' (single-use is the complement by definition), NULL stays NULL. It writes
-- no other column and invents nothing for a packaging whose reusability was never stated; the assertions below count
-- both sides. New rows are written by the application, which states `reusability` itself when it records a transfer.
--
-- Existing object changes, both justified: `packaging_chain_of_custody` gains two nullable columns, one of them
-- generated. No existing column, constraint, index or privilege changes. The table stays append-only for
-- `openppwr_app`: it holds SELECT and INSERT and the generated column refuses an explicit value regardless.
--
-- Rollback of the image needs no schema action (an image that never names the new columns keeps working: both are
-- nullable and one is generated). To remove the objects: drop `retain_until`, then `reusability`.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 0. The backfill writes through FORCE ROW LEVEL SECURITY and must see every tenant's rows.
-- ---------------------------------------------------------------------------------------------------------

DO $guard$
DECLARE
  v_exempt boolean;
BEGIN
  SELECT rolsuper OR rolbypassrls INTO v_exempt FROM pg_roles WHERE rolname = current_user;
  IF NOT coalesce(v_exempt, false) THEN
    RAISE EXCEPTION 'migration 058 copies packaging.reusable into packaging_chain_of_custody and must see every tenant''s rows; role % is neither superuser nor BYPASSRLS, so row-level security would hide them', current_user;
  END IF;
END
$guard$;

-- ---------------------------------------------------------------------------------------------------------
-- 1. The fact the period depends on, and the backfill from the operator's own statement.
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE packaging_chain_of_custody
  ADD COLUMN reusability text CHECK (reusability IS NULL OR reusability IN ('single_use', 'reusable'));

UPDATE packaging_chain_of_custody c
   SET reusability = CASE WHEN p.reusable THEN 'reusable' ELSE 'single_use' END
  FROM packaging p
 WHERE p.tenant_id = c.tenant_id AND p.id = c.packaging_id AND p.reusable IS NOT NULL;

COMMENT ON COLUMN packaging_chain_of_custody.reusability IS 'Article 22(2): single_use (period of 5 years, 22(2)(a)) or reusable (10 years, 22(2)(b)) - the distinction that selects the period. Single-use is "packaging which is not reusable packaging" (Article 3). Stated when the transfer is recorded; copied once from packaging.reusable for rows older than migration 058. NULL = not stated, and the period is then not computed.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. The period, computed by the database.
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE packaging_chain_of_custody
  ADD COLUMN retain_until date GENERATED ALWAYS AS (
    CASE
      WHEN reusability IS NULL THEN NULL
      WHEN reusability = 'single_use' THEN (transferred_on::timestamp + INTERVAL '5 years')::date
      WHEN reusability = 'reusable' THEN (transferred_on::timestamp + INTERVAL '10 years')::date
    END
  ) STORED;

COMMENT ON COLUMN packaging_chain_of_custody.retain_until IS 'Article 22(2): the last day of the period for which the operator must be able to identify who supplied it and whom it supplied - transferred_on plus 5 years for single-use packaging (22(2)(a)) or plus 10 years for reusable packaging (22(2)(b)), "from the date they supplied or were supplied with the packaging". Generated by the database from reusability and transferred_on; it cannot be written. NULL when reusability is not stated: a missing fact is never read as a default period. A date to keep the record until, not a date by which anything is deleted.';

-- ---------------------------------------------------------------------------------------------------------
-- 3. Assertions: the migration proves the column is generated, computes what the Article says, and copied only
--    what was stated.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_expression text;
  v_cases integer;
  v_count bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'packaging_chain_of_custody'::regclass AND attname = 'retain_until'
                  AND attgenerated = 's' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'packaging_chain_of_custody.retain_until is not a stored generated column';
  END IF;

  SELECT pg_get_expr(d.adbin, d.adrelid) INTO v_expression
    FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
   WHERE d.adrelid = 'packaging_chain_of_custody'::regclass AND a.attname = 'retain_until';
  IF v_expression IS NULL OR v_expression NOT LIKE '%reusability%' OR v_expression NOT LIKE '%transferred_on%' THEN
    RAISE EXCEPTION 'retain_until is not computed from reusability and transferred_on: %', coalesce(v_expression, '(none)');
  END IF;

  -- The arithmetic through the same expression shape on literal dates: 5 years, 10 years, a leap-day start.
  SELECT count(*) INTO v_cases FROM (VALUES
    (DATE '2026-03-15', 'single_use', DATE '2031-03-15'),
    (DATE '2026-03-15', 'reusable',   DATE '2036-03-15'),
    (DATE '2028-02-29', 'single_use', DATE '2033-02-28'),
    (DATE '2028-02-29', 'reusable',   DATE '2038-02-28')
  ) AS t(transferred, reusability, expected)
  WHERE (CASE WHEN t.reusability = 'single_use' THEN (t.transferred::timestamp + INTERVAL '5 years')::date
              WHEN t.reusability = 'reusable' THEN (t.transferred::timestamp + INTERVAL '10 years')::date END) = t.expected;
  IF v_cases <> 4 THEN
    RAISE EXCEPTION 'the retention arithmetic does not give 5 years for single_use and 10 years for reusable (% of 4 cases agree)', v_cases;
  END IF;

  IF has_column_privilege('openppwr_app', 'packaging_chain_of_custody', 'retain_until', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'packaging_chain_of_custody', 'reusability', 'UPDATE')
     OR has_table_privilege('openppwr_app', 'packaging_chain_of_custody', 'UPDATE')
     OR has_table_privilege('openppwr_app', 'packaging_chain_of_custody', 'DELETE') THEN
    RAISE EXCEPTION 'openppwr_app can update or delete packaging_chain_of_custody: the records are append-only';
  END IF;

  -- The copy is complete and states nothing it was not given: every row whose packaging states reusability has the
  -- matching value, every other row is still NULL.
  SELECT count(*) INTO v_count FROM packaging_chain_of_custody c JOIN packaging p ON p.tenant_id = c.tenant_id AND p.id = c.packaging_id
   WHERE p.reusable IS NOT NULL AND c.reusability IS DISTINCT FROM CASE WHEN p.reusable THEN 'reusable' ELSE 'single_use' END;
  IF v_count <> 0 THEN
    RAISE EXCEPTION '% custody row(s) do not carry the reusability stated by their packaging', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM packaging_chain_of_custody c JOIN packaging p ON p.tenant_id = c.tenant_id AND p.id = c.packaging_id
   WHERE p.reusable IS NULL AND c.reusability IS NOT NULL;
  IF v_count <> 0 THEN
    RAISE EXCEPTION '% custody row(s) carry a reusability their packaging never stated', v_count;
  END IF;

  FOR v_expression IN SELECT unnest(ARRAY['retain_until', 'reusability'])
  LOOP
    IF coalesce(col_description('packaging_chain_of_custody'::regclass,
         (SELECT attnum FROM pg_attribute WHERE attrelid = 'packaging_chain_of_custody'::regclass AND attname = v_expression)), '') !~ 'Article 22\(2\)' THEN
      RAISE EXCEPTION 'packaging_chain_of_custody.% does not cite Article 22(2)', v_expression;
    END IF;
  END LOOP;
END
$assert$;

COMMIT;
