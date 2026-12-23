-- SPDX-License-Identifier: Apache-2.0
-- 086 — a new supplier of a packaging sees its results and gaps from its own change onward (R2-09)
--
-- `packaging.supplier_since` is when the current supplier took over: set on insert and whenever `supplier_id` changes. A row that
-- existed before this migration keeps `-infinity` (the supplier it has always had sees what it has always seen): the column is added
-- with a constant default, which rewrites nothing and fires no trigger, and only then is the default for new rows changed.
-- The supplier-facing routes show assessments evaluated, and gaps touched, at or after this time, and no notes, history entries or
-- evidence identifiers older than it.

BEGIN;

ALTER TABLE packaging ADD COLUMN supplier_since timestamptz NOT NULL DEFAULT '-infinity';
ALTER TABLE packaging ALTER COLUMN supplier_since SET DEFAULT clock_timestamp();
COMMENT ON COLUMN packaging.supplier_since IS 'When the current supplier of this packaging took over (-infinity: since before this was recorded). A supplier account sees results and gaps from this time onward.';

CREATE FUNCTION set_packaging_supplier_since() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.supplier_since IS NULL THEN NEW.supplier_since := clock_timestamp(); END IF;
  ELSIF NEW.supplier_id IS DISTINCT FROM OLD.supplier_id THEN
    NEW.supplier_since := clock_timestamp();
  ELSE
    NEW.supplier_since := OLD.supplier_since;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION set_packaging_supplier_since() FROM PUBLIC;
CREATE TRIGGER set_packaging_supplier_since BEFORE INSERT OR UPDATE ON packaging FOR EACH ROW EXECUTE FUNCTION set_packaging_supplier_since();

COMMIT;
