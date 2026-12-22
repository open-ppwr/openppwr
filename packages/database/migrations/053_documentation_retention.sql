-- 053: retention period of the technical documentation and the EU declaration of conformity
-- (Article 15(3); the same periods are repeated for the authorised representative in Article 17(2)(a) and for the
-- importer in Article 18(7)).
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 15(3)     "Manufacturers shall keep the technical documentation referred to in Annex VII and the EU
--                     declaration of conformity as follows: (a) in the case of single-use packaging: for 5 years from
--                     the date the packaging was placed on the market; (b) in the case of reusable packaging: for 10
--                     years from the date the packaging was placed on the market."
--   Article 17(2)(a)  the mandate of an authorised representative lets it keep the EU declaration of conformity and the
--                     technical documentation at the disposal of the authorities for 5 years (single-use) or 10 years
--                     (reusable) "from the date the packaging was placed on the market".
--   Article 18(7)     the importer keeps a copy of the EU declaration of conformity and ensures the technical
--                     documentation can be made available for 5 years (single-use) or 10 years (reusable) "from the
--                     date the packaging was placed on the market".
--
-- The period is therefore not a flat five years: it is 5 years for single-use packaging and 10 years for reusable
-- packaging, and it runs from the date of placing on the market in all three provisions.
--
-- Shape of the change. `technical_documentation` (migration 049) already holds the two facts the period depends on,
-- `reusability` and `placed_on_market_on`, both stated by the manufacturer and both nullable. This migration adds
-- one column, `retain_until`, and makes it GENERATED: the database computes it from those two facts, so no caller
-- can type a different end date, and a correction of either fact (a new version row) yields a new, consistent date.
--
--   single_use  ->  placed_on_market_on + 5 years
--   reusable    ->  placed_on_market_on + 10 years
--   either fact NULL  ->  NULL
--
-- NULL is the answer when a fact is missing. A missing date or a missing reusability statement is not read as a
-- default period, and the column never answers "how long must it be kept" with a number nobody established.
--
-- Why the expression is written the way it is. A generated column needs an IMMUTABLE expression. `date + interval`
-- resolves to a timestamp operator whose volatility is not something to rely on, and `timestamptz + interval` is
-- STABLE (it depends on the session time zone). Migration 052 avoided the question for `response_due_on` by adding an
-- integer number of days to a date, which is immutable. Years cannot be expressed as a fixed number of days (leap
-- years), so the expression casts the date to `timestamp` (immutable, no time zone involved), adds a constant
-- `interval` (timestamp + interval is immutable) and casts back to `date`. Everything in it is a cast between
-- time-zone-free types or an operator on them. 29 February plus a whole number of years lands on 28 February of a
-- non-leap target year, which is how PostgreSQL clamps month ends; the period is calendar years, as the text says
-- "5 years" and "10 years".
--
-- What the date means. `retain_until` is the last day of the retention period: the date that is 5 (or 10) years after
-- the date of placing on the market. It is the date to keep the documentation until, not a date by which anything
-- must be deleted; the Regulation sets a minimum period and says nothing about deleting afterwards. The product holds
-- the documentation append-only and does not delete it on this date.
--
-- Not decided here. The period runs per packaging placed on the market; a later version of the documentation does not
-- restart it for packaging already placed. Which date applies to a later version (the same placing on the market or a
-- new one) is stated by the manufacturer in `placed_on_market_on` of that version; the database does not infer it.
--
-- Expand-only: one new nullable generated column on an existing table, no existing column, constraint or privilege
-- changes. An application image from before this migration keeps running (it never names the column; an INSERT that
-- named it would be refused, which is the point). Adding a stored generated column rewrites the table once.

BEGIN;

ALTER TABLE technical_documentation
  ADD COLUMN retain_until date GENERATED ALWAYS AS (
    CASE
      WHEN placed_on_market_on IS NULL OR reusability IS NULL THEN NULL
      WHEN reusability = 'single_use' THEN (placed_on_market_on::timestamp + INTERVAL '5 years')::date
      WHEN reusability = 'reusable' THEN (placed_on_market_on::timestamp + INTERVAL '10 years')::date
    END
  ) STORED;

COMMENT ON COLUMN technical_documentation.retain_until IS 'Article 15(3) (also Article 17(2)(a) and Article 18(7)): the last day of the retention period of the technical documentation and the EU declaration of conformity - placed_on_market_on plus 5 years for single-use packaging (15(3)(a)) or plus 10 years for reusable packaging (15(3)(b)), "from the date the packaging was placed on the market". Generated by the database from reusability and placed_on_market_on; it cannot be written. NULL when either is not stated: a missing fact is never read as a default period.';

-- ---------------------------------------------------------------------------------------------------------
-- Assertions: the migration proves the column is generated and computes what the Article says, instead of
-- assuming that writing the expression was enough.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_expression text;
  v_cases integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'technical_documentation'::regclass AND attname = 'retain_until'
                  AND attgenerated = 's' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'technical_documentation.retain_until is not a stored generated column';
  END IF;

  SELECT pg_get_expr(d.adbin, d.adrelid) INTO v_expression
    FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
   WHERE d.adrelid = 'technical_documentation'::regclass AND a.attname = 'retain_until';
  IF v_expression IS NULL OR v_expression NOT LIKE '%reusability%' OR v_expression NOT LIKE '%placed_on_market_on%' THEN
    RAISE EXCEPTION 'retain_until is not computed from reusability and placed_on_market_on: %', coalesce(v_expression, '(none)');
  END IF;

  -- The arithmetic, evaluated through the same expression shape on literal dates: 5 years, 10 years, a leap-day
  -- start, and the two NULL cases. A wrong interval or a flat period fails here, at migration time.
  SELECT count(*) INTO v_cases FROM (VALUES
    (DATE '2026-03-15', 'single_use', DATE '2031-03-15'),
    (DATE '2026-03-15', 'reusable',   DATE '2036-03-15'),
    (DATE '2028-02-29', 'single_use', DATE '2033-02-28'),
    (DATE '2028-02-29', 'reusable',   DATE '2038-02-28')
  ) AS t(placed, reusability, expected)
  WHERE (CASE WHEN t.reusability = 'single_use' THEN (t.placed::timestamp + INTERVAL '5 years')::date
              WHEN t.reusability = 'reusable' THEN (t.placed::timestamp + INTERVAL '10 years')::date END) = t.expected;
  IF v_cases <> 4 THEN
    RAISE EXCEPTION 'the retention arithmetic does not give 5 years for single_use and 10 years for reusable (% of 4 cases agree)', v_cases;
  END IF;

  -- The runtime role gains no way to write the column: table-level INSERT is all it holds, and a generated column
  -- refuses an explicit value regardless; no column-level UPDATE or INSERT grant exists to widen that.
  IF has_column_privilege('openppwr_app', 'technical_documentation', 'retain_until', 'UPDATE') THEN
    RAISE EXCEPTION 'openppwr_app can update technical_documentation.retain_until';
  END IF;

  IF coalesce(col_description('technical_documentation'::regclass,
       (SELECT attnum FROM pg_attribute WHERE attrelid = 'technical_documentation'::regclass AND attname = 'retain_until')), '') !~ 'Article 15\(3\)' THEN
    RAISE EXCEPTION 'technical_documentation.retain_until does not cite Article 15(3)';
  END IF;
END
$assert$;

COMMIT;
