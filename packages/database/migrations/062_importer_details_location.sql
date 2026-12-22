-- SPDX-License-Identifier: Apache-2.0
-- 062 — Article 18(3): where the importer's own details are given
--
--   "Importers shall indicate on the packaging their name and their registered trade name or registered trademark as
--    well as the postal address [...]. Where it is not possible to indicate that information on the packaging, it shall
--    be provided via standardised, open, digital data carrier as referred to in Article 12 or in a document
--    accompanying the packaged product."
--
-- Migration 045 lets only a manufacturer link say where the details appear (manufacturer_details_location, Article
-- 15(6)). An importer had nowhere to state it, so the rule for Article 18(3) could report a missing detail and could
-- never report a complete one.
--
-- A column of its own and not a wider use of the existing one: the two provisions allow different media, and the
-- existing column says "manufacturer" in its name, in its comment and in the API.
--
-- What it does not decide: whether indicating the details on the packaging was impossible, which is the condition for
-- the other two media, and whether the details are clear and legible (Article 18(4)).
--
-- Expand-only: one nullable column without a default. Existing links stay as they are and read as "not stated".

BEGIN;

ALTER TABLE packaging_operators
  ADD COLUMN importer_details_location text
    CHECK (importer_details_location IS NULL OR importer_details_location IN ('on_packaging', 'digital_data_carrier', 'accompanying_document')),
  ADD CONSTRAINT packaging_operators_importer_details_are_the_importers CHECK (role = 'importer' OR importer_details_location IS NULL);

COMMENT ON COLUMN packaging_operators.importer_details_location IS 'Article 18(3): where the importer name, trade name or trademark and postal address are given - on the packaging, via the digital data carrier of Article 12, or in a document accompanying the packaged product. NULL when not stated; only an importer link may state it.';

DO $assert$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'packaging_operators_importer_details_are_the_importers'
                    AND conrelid = 'packaging_operators'::regclass AND convalidated) THEN
    RAISE EXCEPTION 'migration 062: the importer details location is not limited to importer links';
  END IF;
  IF NOT has_column_privilege('openppwr_app', 'packaging_operators', 'importer_details_location', 'INSERT') THEN
    RAISE EXCEPTION 'migration 062: openppwr_app cannot write packaging_operators.importer_details_location';
  END IF;
  IF has_column_privilege('openppwr_app', 'packaging_operators', 'importer_details_location', 'UPDATE') THEN
    RAISE EXCEPTION 'migration 062: openppwr_app must not be able to rewrite packaging_operators.importer_details_location';
  END IF;
END
$assert$;

COMMIT;
