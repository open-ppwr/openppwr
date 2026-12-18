-- 043 — which material is plastic, which polymer it is, and where a recycled share came from
--
-- Article 7 states its obligation as a mass share **of the plastic part**, differentiated by packaging
-- category and by polymer. The model could express none of those three: `components.mass_g` exists but
-- nothing separates plastic from non-plastic, `materials.family` is free text with no dictionary, and the
-- polymer is absent entirely. `materials.recycled_content_pct` has existed since 001 and is read by
-- nothing at all.
--
-- What this migration does **not** do, and this is the important half:
--
-- **It does not make a computed recycled share authoritative, and adds no column to store one.** The
-- methodology for calculating and verifying that share is the subject of an implementing act, and as of
-- 2026-09-14 that act does not exist. We do not know whether the denominator is the polymer mass, the
-- plastic part including additives, or the packaging mass, nor how multi-layer laminates are treated.
-- A column holding "the recycled share of this packaging" would therefore be a number computed under an
-- assumption the law has not made, frozen into the record, and indistinguishable afterwards from a fact.
--
-- So `packaging.recycled_content_pct` stays exactly what it is: a declared figure, backed by a supplier
-- document. These columns add the ability to **recompute it independently** from the bill of materials
-- when the methodology arrives, and to compare the two in the meantime as a data-quality signal — which is
-- a statement about the data, never about compliance.
--
-- `recycled_content_basis` becomes semantically mandatory for that reason: without it an assessment cannot
-- tell whether a person typed the number or a system derived it.
--
-- No CHECK on `polymer_code` or `contact_sensitivity`. Closing either with a dictionary would encode a
-- criterion the delegated acts have not established; the vocabulary belongs to a rule package, which can
-- be replaced without a migration.

BEGIN;

ALTER TABLE materials
  ADD COLUMN polymer_code text,
  -- Deliberately separate from `family`, which is free text a deployment may have filled with its own
  -- names. Deriving "is this plastic" from that text would be guessing, and the guess would sit in the
  -- denominator of the one figure Article 7 is about.
  ADD COLUMN is_plastic boolean;

ALTER TABLE components
  -- The numerator may legitimately be known per component rather than per material: two components of the
  -- same material can come from different suppliers with different recycled input. Null means "not stated
  -- at this level", and the material's share applies.
  ADD COLUMN recycled_content_pct numeric(5,2) CHECK (recycled_content_pct IS NULL OR (recycled_content_pct >= 0 AND recycled_content_pct <= 100));

ALTER TABLE packaging
  ADD COLUMN recycled_content_basis text CHECK (recycled_content_basis IS NULL OR recycled_content_basis IN ('declared', 'computed_from_bom')),
  ADD COLUMN contact_sensitivity text;

COMMENT ON COLUMN packaging.recycled_content_basis IS 'Whether recycled_content_pct was declared by a person or derived by a system. Without it an assessment cannot tell a statement from a computation.';
COMMENT ON COLUMN materials.is_plastic IS 'Whether this material counts towards the plastic part. Kept apart from family, which is free text, so the denominator of an Article 7 share is never guessed from a label.';

-- Existing rows are left alone. A deployment that has been running since 001 has materials whose plastic
-- status nobody has stated, and `is_plastic = false` would be a guess that silently removes mass from a
-- denominator. Null reads as "not stated", which is what it is, and the share computed from it comes out
-- indeterminate rather than wrong.

DO $$
DECLARE
  v_problem text;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'materials' AND column_name IN ('is_plastic','polymer_code')
               AND (is_nullable = 'NO' OR column_default IS NOT NULL)) THEN
    v_problem := 'a material whose plastic status nobody stated would claim one, and that claim sits in the denominator of the Article 7 share';
  ELSIF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_name = 'packaging' AND column_name = 'recycled_content_basis' AND column_default IS NOT NULL) THEN
    v_problem := 'recycled_content_basis carries a default, so a figure of unknown provenance would claim one';
  ELSIF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_name = 'packaging' AND column_name IN ('recycled_share_computed','recycled_content_computed_pct')) THEN
    v_problem := 'a computed recycled share is stored in a column, under a methodology no implementing act has established';
  ELSIF EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
                WHERE t.relname = 'materials' AND c.contype = 'c' AND pg_get_constraintdef(c.oid) ILIKE '%polymer_code%') THEN
    v_problem := 'polymer_code is closed with a dictionary, which encodes a criterion the delegated acts have not established';
  ELSIF NOT has_column_privilege('openppwr_app', 'materials', 'is_plastic', 'INSERT')
     OR NOT has_column_privilege('openppwr_app', 'components', 'recycled_content_pct', 'INSERT') THEN
    v_problem := 'the runtime principal cannot write the new columns, so imports would keep discarding them';
  END IF;

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem;
  END IF;
END $$;

COMMIT;
