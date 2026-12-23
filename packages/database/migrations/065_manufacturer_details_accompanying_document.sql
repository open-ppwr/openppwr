-- Article 15(6), second sentence: where the manufacturer's name and address cannot be given on the packaging or in a
-- data carrier, "the required information shall be provided ... in a document accompanying the packaged product".
-- Migration 045 allowed only 'on_packaging' and 'in_code'; this adds the third place (the importer has had it since 062).
-- Existing rows keep their values. Nothing is defaulted: NULL stays "not stated".
BEGIN;

DO $$
DECLARE
  v_name text;
BEGIN
  SELECT c.conname INTO v_name
    FROM pg_constraint c
   WHERE c.conrelid = 'packaging_operators'::regclass AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%manufacturer_details_location%on_packaging%'
     AND pg_get_constraintdef(c.oid) NOT LIKE '%designation_basis%'
     AND pg_get_constraintdef(c.oid) NOT LIKE '%role%';
  IF v_name IS NULL THEN RAISE EXCEPTION 'check constraint on manufacturer_details_location not found'; END IF;
  EXECUTE format('ALTER TABLE packaging_operators DROP CONSTRAINT %I', v_name);
END $$;

ALTER TABLE packaging_operators
  ADD CONSTRAINT packaging_operators_manufacturer_details_location_check
  CHECK (manufacturer_details_location IS NULL OR manufacturer_details_location IN ('on_packaging', 'in_code', 'accompanying_document'));

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'packaging_operators'::regclass AND conname = 'packaging_operators_manufacturer_details_location_check') <> 1 THEN
    RAISE EXCEPTION 'migration 065 incomplete';
  END IF;
END $$;

COMMIT;
