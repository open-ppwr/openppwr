-- 041 — the packaging carries a mass, and a bill-of-materials line carries a unit
--
-- `components.mass_g` has existed since 001 and is `NOT NULL CHECK (mass_g > 0)`. What was missing was the
-- other side of the comparison: a packaging record had no mass of its own, so nothing could be checked
-- against anything. `packaging-master`'s `massBalance` summed the lines, had no parameter for a declared
-- mass, and returned `variance: 0` written into the source — a control named after a check that always
-- answered "consistent". It shipped in 1.0.0 and was harmless only because nothing calls it.
--
-- The second half is the unit. The import contract has accepted and validated `bom.lines[].unit` since 1.0
-- and then discarded it, because there was no column: `quantity numeric(14,6)` carries a number whose
-- meaning is "pieces, we assume". A component supplied by mass — adhesive, lacquer, ink, whose "piece"
-- does not exist — could not be expressed at all, and a balance that multiplied its quantity by a per-unit
-- mass would be arithmetic on two different kinds of number.
--
-- What this migration deliberately does not do:
--
--   * No `NOT NULL`, and no `DEFAULT`. Every column is added empty. `mass_g NOT NULL DEFAULT 0` would be
--     worse than no column: zero is a mass, it compares, and it would make an unweighed packaging look
--     balanced. Completeness is enforced where it belongs — a rule's `requiredInputs` — which yields
--     UNKNOWN and a gap, the way `recycled_content_pct` has behaved since 001.
--   * No rewrite of any row. `ADD COLUMN` without a default does not rewrite the table, so this applies in
--     constant time on a deployment of any size.
--   * No backfill of `quantity_unit` for existing lines. Those rows were written under a contract that
--     accepted only `piece`, so `piece` would be the correct guess — and a guess written into a column is
--     indistinguishable afterwards from a fact an operator supplied. `quantity_kind IS NULL` reads as
--     "not stated", which is what it is. The import path fills all three columns for everything it writes
--     from now on, and the balance treats an unstated kind as a reason to be indeterminate rather than as
--     a licence to assume.
--
-- `packaging.mass_g` is the mass of the packaging itself, without its contents. Stated here because it is
-- the only protection against the meaning drifting between deployments: a "full" mass is derivable from
-- a composition and must not occupy a column.

BEGIN;

ALTER TABLE packaging
  ADD COLUMN mass_g numeric(14,6) CHECK (mass_g IS NULL OR mass_g > 0),
  -- What the operator actually wrote, kept beside the normalised value. Normalising without recording the
  -- source unit makes a reported figure unverifiable against the document it came from.
  ADD COLUMN mass_source_unit text;

COMMENT ON COLUMN packaging.mass_g IS 'Mass of the packaging itself in grams, excluding contents. Normalised on import; the operator-supplied unit is in mass_source_unit.';

ALTER TABLE bom_lines
  ADD COLUMN quantity_unit text CHECK (quantity_unit IS NULL OR quantity_unit IN ('piece','mg','g','kg','ml','l','cm3','m3')),
  -- The quantity normalised to the base of its kind: pieces, grams or cubic centimetres. `quantity` keeps
  -- the value as written, because a figure an operator recognises is what makes a report checkable.
  ADD COLUMN quantity_base numeric(16,6) CHECK (quantity_base IS NULL OR quantity_base > 0),
  ADD COLUMN quantity_kind text CHECK (quantity_kind IS NULL OR quantity_kind IN ('count','mass','volume')),
  -- All three or none. A base without a kind cannot be interpreted, and a kind without a base cannot be
  -- summed; either alone would be a row that looks complete to a query and is not.
  ADD CONSTRAINT bom_lines_unit_triplet_complete CHECK (
    (quantity_unit IS NULL AND quantity_base IS NULL AND quantity_kind IS NULL)
    OR (quantity_unit IS NOT NULL AND quantity_base IS NOT NULL AND quantity_kind IS NOT NULL)
  );

COMMENT ON COLUMN bom_lines.quantity_base IS 'quantity normalised to the base unit of quantity_kind: pieces (count), grams (mass), cubic centimetres (volume).';

DO $$
DECLARE
  v_problem text;
BEGIN
  -- A default would have rewritten the table and, worse, invented a mass for every packaging record that
  -- has never been weighed.
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'packaging' AND column_name = 'mass_g'
               AND (is_nullable = 'NO' OR column_default IS NOT NULL)) THEN
    v_problem := 'packaging.mass_g carries a default or a NOT NULL, so an unweighed packaging would claim a mass it does not have';
  ELSIF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_name = 'bom_lines' AND column_name IN ('quantity_unit','quantity_base','quantity_kind')
                  AND (is_nullable = 'NO' OR column_default IS NOT NULL)) THEN
    v_problem := 'a bill-of-materials unit column carries a default, so a line written before units existed would claim one';
  ELSIF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bom_lines_unit_triplet_complete') THEN
    v_problem := 'a bill-of-materials line could carry a normalised quantity with no kind to interpret it by';
  -- The columns must be writable by the principal that serves imports, or the import path would silently
  -- keep discarding the unit exactly as it did before this migration.
  ELSIF NOT has_column_privilege('openppwr_app', 'bom_lines', 'quantity_unit', 'INSERT')
     OR NOT has_column_privilege('openppwr_app', 'packaging', 'mass_g', 'INSERT') THEN
    v_problem := 'the runtime principal cannot write the new columns, so imports would keep discarding mass and unit';
  END IF;

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem;
  END IF;
END $$;

COMMIT;
