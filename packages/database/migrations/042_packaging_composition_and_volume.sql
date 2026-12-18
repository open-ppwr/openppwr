-- 042 — packaging contains packaging, and both have a volume
--
-- Empty space is a ratio of volumes, and the volume that is not used is the difference between what a
-- packaging encloses and what is inside it. For a grouped or transport packaging, what is inside it is
-- other packaging — so the quantity is a relation between records, not an attribute of one. That is the
-- argument that settles the design, and it comes from the obligation rather than from schema taste: an
-- attribute cannot hold "how many of the smaller one fit in the larger one", and without that number the
-- occupied volume cannot be computed at all.
--
-- Three groups of columns and one table:
--
--   * volume and outer dimensions, so the denominator exists and can be checked against the box;
--   * `content_volume_cm3` for a sales packaging, whose content is a product rather than more packaging;
--   * `packaging_level` and `reusable`, which are orthogonal — a reusable crate is a transport packaging
--     that happens to be reusable, and forcing one field to carry both is what makes `packaging_type`
--     ambiguous today. `packaging_type` is left exactly as it is: it is part of the released 1.0 contract,
--     it is read by `/v1/catalog`, and renaming or re-meaning it would break every existing deployment.
--
-- Everything is nullable and nothing carries a default, for the same reason as migration 041: a default
-- would invent a measurement for packaging nobody has measured. A rule's `requiredInputs` decides what is
-- mandatory, and produces UNKNOWN with a gap when it is missing.
--
-- What this migration does NOT add:
--
--   * `empty_space_ratio` — a result, not a component. Storing it would let a stored number disagree with
--     the data it was derived from, and the whole product exists to make a result reconstructible.
--   * `recyclable` — a claim with no legal basis as of 2026-09-14, since the delegated acts for Article 6
--     do not exist. The product does not make claims it cannot support.
--   * a density on materials — not needed for the obligations in scope, and a column nobody fills that a
--     computation then depends on is worse than an absent one.

BEGIN;

ALTER TABLE packaging
  ADD COLUMN packaging_level text CHECK (packaging_level IS NULL OR packaging_level IN ('sales', 'grouped', 'transport', 'ecommerce')),
  ADD COLUMN reusable boolean,
  ADD COLUMN volume_cm3 numeric(16,6) CHECK (volume_cm3 IS NULL OR volume_cm3 > 0),
  ADD COLUMN volume_source_unit text,
  -- Zero is a true state: an empty packaging encloses nothing. The other measurements cannot be zero,
  -- because a packaging with no height is not a measurement, it is a missing one.
  ADD COLUMN content_volume_cm3 numeric(16,6) CHECK (content_volume_cm3 IS NULL OR content_volume_cm3 >= 0),
  ADD COLUMN content_volume_basis text CHECK (content_volume_basis IS NULL OR content_volume_basis IN ('declared', 'computed_from_composition')),
  ADD COLUMN length_mm numeric(12,3) CHECK (length_mm IS NULL OR length_mm > 0),
  ADD COLUMN width_mm numeric(12,3) CHECK (width_mm IS NULL OR width_mm > 0),
  ADD COLUMN height_mm numeric(12,3) CHECK (height_mm IS NULL OR height_mm > 0);

COMMENT ON COLUMN packaging.volume_cm3 IS 'Volume the packaging encloses, in cubic centimetres. The denominator of an empty-space ratio.';
COMMENT ON COLUMN packaging.content_volume_cm3 IS 'Volume of the content for a packaging whose content is a product. For a packaging that contains other packaging the occupied volume is computed from packaging_composition instead; content_volume_basis says which applies.';

CREATE TABLE packaging_composition (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  parent_packaging_id text NOT NULL,
  child_packaging_id text NOT NULL,
  -- Whole pieces. `bom_lines.quantity` is numeric(14,6) and that is right for a bill of materials, where a
  -- line can be a mass; here it would be a false flexibility that admits "2.5 boxes" and breaks the
  -- volume arithmetic that this table exists to make possible.
  quantity integer NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_packaging_id) REFERENCES packaging(tenant_id, id),
  FOREIGN KEY (tenant_id, child_packaging_id) REFERENCES packaging(tenant_id, id),
  UNIQUE (tenant_id, parent_packaging_id, child_packaging_id),
  -- The one cycle a table constraint can express. Longer ones need the trigger below.
  CONSTRAINT packaging_composition_not_self CHECK (parent_packaging_id <> child_packaging_id)
);

CREATE INDEX packaging_composition_child ON packaging_composition (tenant_id, child_packaging_id);

ALTER TABLE packaging_composition ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_composition FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_composition
  USING (tenant_id = openppwr_current_tenant())
  WITH CHECK (tenant_id = openppwr_current_tenant());

-- Cycles, in the database rather than in the application.
--
-- A cycle in a composition makes the occupied volume non-terminating: the computation that walks the
-- children never finishes, so "detect it when reading" means "hang the assessment". The application could
-- check it before writing, but a check the database does not enforce is not enforced — the same reasoning
-- that puts row-level security in this schema rather than in a service layer.
--
-- A depth limit rides along as the second guard. Pallet to carton to shrink-wrap to sales unit is four
-- levels; anything nested deeper than eight is a data error, and a bound also stops a pathological chain
-- from making every assessment walk it.
CREATE OR REPLACE FUNCTION reject_packaging_composition_cycle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_depth_below integer;
  v_depth_above integer;
BEGIN
  IF EXISTS (
    WITH RECURSIVE descendants(id, depth) AS (
      SELECT NEW.child_packaging_id, 1
      UNION ALL
      SELECT c.child_packaging_id, d.depth + 1
      FROM packaging_composition c
      JOIN descendants d ON c.parent_packaging_id = d.id
      WHERE c.tenant_id = NEW.tenant_id AND d.depth < 32
    )
    SELECT 1 FROM descendants WHERE id = NEW.parent_packaging_id
  ) THEN
    RAISE EXCEPTION 'packaging composition would form a cycle: % already contains %', NEW.child_packaging_id, NEW.parent_packaging_id
      USING ERRCODE = '23514';
  END IF;

  WITH RECURSIVE descendants(id, depth) AS (
    SELECT NEW.child_packaging_id, 1
    UNION ALL
    SELECT c.child_packaging_id, d.depth + 1
    FROM packaging_composition c
    JOIN descendants d ON c.parent_packaging_id = d.id
    WHERE c.tenant_id = NEW.tenant_id AND d.depth < 32
  )
  SELECT max(depth) INTO v_depth_below FROM descendants;

  WITH RECURSIVE ancestors(id, depth) AS (
    SELECT NEW.parent_packaging_id, 1
    UNION ALL
    SELECT c.parent_packaging_id, a.depth + 1
    FROM packaging_composition c
    JOIN ancestors a ON c.child_packaging_id = a.id
    WHERE c.tenant_id = NEW.tenant_id AND a.depth < 32
  )
  SELECT max(depth) INTO v_depth_above FROM ancestors;

  IF coalesce(v_depth_below, 1) + coalesce(v_depth_above, 1) > 8 THEN
    RAISE EXCEPTION 'packaging composition would nest deeper than 8 levels'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER packaging_composition_acyclic
  BEFORE INSERT OR UPDATE ON packaging_composition
  FOR EACH ROW EXECUTE FUNCTION reject_packaging_composition_cycle();

-- SELECT, INSERT and UPDATE, deliberately without DELETE: no table in this schema grants DELETE to the
-- runtime principal, and a composition row is referenced by nothing, so removing one is a data-lifecycle
-- decision an operator makes deliberately rather than a routine write. UPDATE is granted because a
-- quantity legitimately changes when a pallet pattern changes.
GRANT SELECT, INSERT, UPDATE ON packaging_composition TO openppwr_app;

DO $$
DECLARE
  v_problem text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = 'packaging_composition' AND relrowsecurity AND relforcerowsecurity) THEN
    v_problem := 'packaging_composition does not force row level security, so one tenant could read another tenant packaging structure';
  ELSIF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'packaging_composition' AND policyname = 'tenant_isolation') THEN
    v_problem := 'packaging_composition has no tenant isolation policy';
  ELSIF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'packaging_composition_acyclic') THEN
    v_problem := 'nothing stops a composition cycle, which would make the occupied volume non-terminating';
  ELSIF has_table_privilege('openppwr_app', 'packaging_composition', 'DELETE') THEN
    v_problem := 'the runtime principal can delete composition rows, which no other table in this schema permits';
  ELSIF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_name = 'packaging' AND column_name IN ('volume_cm3','content_volume_cm3','length_mm','width_mm','height_mm','packaging_level','reusable')
                  AND (is_nullable = 'NO' OR column_default IS NOT NULL)) THEN
    v_problem := 'a measurement column carries a default, so packaging nobody has measured would claim a measurement';
  ELSIF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'packaging' AND column_name = 'empty_space_ratio') THEN
    v_problem := 'empty space is stored rather than derived, so a stored number could disagree with the data it came from';
  END IF;

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem;
  END IF;
END $$;

COMMIT;
