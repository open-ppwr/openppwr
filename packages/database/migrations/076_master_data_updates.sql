-- SPDX-License-Identifier: Apache-2.0
-- 076 - Master data updates: the grants and the record that let an import CHANGE the catalogue, not only create it
--
-- Not an Article item. Until this migration the request-serving principal could INSERT suppliers, materials, components and
-- bills of materials and could not UPDATE any of them, so a change of mass, material, supplier or bill of materials after a
-- design change (the case Article 15(4) of Regulation (EU) 2025/40 is about) could not be entered at all. The grants below are
-- the narrowest that make the update mode of the import possible:
--
--   * suppliers, materials, components: UPDATE on the descriptive columns only. Keys and `tenant_id` are never updatable;
--   * boms: UPDATE on `status` only, and a trigger lets that column move in one direction only, approved to superseded.
--     A bill of materials is never edited in place: a changed bill is a NEW version and the old one becomes `superseded`,
--     so what an earlier assessment was computed from stays readable. Lines (`bom_lines`) stay insert-only;
--   * packaging already carried UPDATE (migration 001).
--
-- `master_data_import_runs` records an accepted update import under the caller's idempotency key with its summary, so a repeated
-- request with the same key and the same file answers with the first result and writes nothing. Append-only, like the other
-- run tables (074).

BEGIN;

GRANT UPDATE (name, status) ON suppliers TO openppwr_app;
GRANT UPDATE (name, family, recycled_content_pct, polymer_code, is_plastic) ON materials TO openppwr_app;
GRANT UPDATE (name, material_id, supplier_id, mass_g, recycled_content_pct) ON components TO openppwr_app;
GRANT UPDATE (status) ON boms TO openppwr_app;

CREATE OR REPLACE FUNCTION boms_status_one_way() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.id IS DISTINCT FROM OLD.id OR NEW.packaging_id IS DISTINCT FROM OLD.packaging_id
     OR NEW.version IS DISTINCT FROM OLD.version OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a bill of materials is immutable except for its status' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status IN ('draft', 'approved') AND NEW.status = 'superseded') THEN
    RAISE EXCEPTION 'a bill of materials status may only move to superseded (% to %)', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS boms_status_one_way ON boms;
CREATE TRIGGER boms_status_one_way BEFORE UPDATE ON boms FOR EACH ROW EXECUTE FUNCTION boms_status_one_way();

CREATE TABLE master_data_import_runs (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  mode text NOT NULL CHECK (mode IN ('update')),
  summary jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT master_data_import_runs_key_once UNIQUE (tenant_id, idempotency_key)
);

COMMENT ON TABLE master_data_import_runs IS 'Not an Article item. One accepted master data import in update mode: the idempotency key, the SHA-256 of the request and the summary returned to the caller. Append-only.';
COMMENT ON COLUMN master_data_import_runs.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN master_data_import_runs.id IS 'Not an Article item. Identifier of this import run.';
COMMENT ON COLUMN master_data_import_runs.idempotency_key IS 'Not an Article item. The key the caller sent; a second request with the same key and the same request answers with this run.';
COMMENT ON COLUMN master_data_import_runs.checksum IS 'Not an Article item. SHA-256 of the request; the same key with another request is refused with a conflict.';
COMMENT ON COLUMN master_data_import_runs.mode IS 'Not an Article item. The import mode; update is the only value written here (create mode keeps using import_runs).';
COMMENT ON COLUMN master_data_import_runs.summary IS 'Not an Article item. Counts and the field-by-field differences that were applied, as returned to the caller.';
COMMENT ON COLUMN master_data_import_runs.created_by IS 'Not an Article item. Identity that ran the import.';
COMMENT ON COLUMN master_data_import_runs.created_at IS 'Not an Article item. When the import was recorded.';

ALTER TABLE master_data_import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_data_import_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON master_data_import_runs
  USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON master_data_import_runs FROM PUBLIC;
GRANT SELECT, INSERT ON master_data_import_runs TO openppwr_app;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('master_data.import_applied', 'openppwr_app'),
  ('master_data.record_changed', 'openppwr_app'),
  ('master_data.bom_version_created', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_role text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'master_data_import_runs'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'row-level security is not enabled and forced on master_data_import_runs';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'master_data_import_runs' AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'no tenant_isolation policy on master_data_import_runs';
  END IF;
  IF has_table_privilege('openppwr_app', 'master_data_import_runs', 'UPDATE') OR has_table_privilege('openppwr_app', 'master_data_import_runs', 'DELETE')
     OR has_table_privilege('openppwr_app', 'master_data_import_runs', 'TRUNCATE') OR has_any_column_privilege('openppwr_app', 'master_data_import_runs', 'UPDATE') THEN
    RAISE EXCEPTION 'openppwr_app must not update, delete or truncate master_data_import_runs: the records are append-only';
  END IF;
  IF has_table_privilege('public', 'master_data_import_runs', 'SELECT') THEN
    RAISE EXCEPTION 'PUBLIC can read master_data_import_runs';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['openppwr_worker', 'openppwr_auth', 'openppwr_maintenance', 'openppwr_rotation']
  LOOP
    IF has_table_privilege(v_role, 'master_data_import_runs', 'SELECT') OR has_table_privilege(v_role, 'master_data_import_runs', 'INSERT') THEN
      RAISE EXCEPTION 'a principal other than the request-serving one can reach master_data_import_runs: %', v_role;
    END IF;
  END LOOP;
  -- Key columns and bill-of-materials lines stay immutable for the request-serving principal.
  IF has_column_privilege('openppwr_app', 'components', 'id', 'UPDATE') OR has_column_privilege('openppwr_app', 'components', 'tenant_id', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'boms', 'version', 'UPDATE') OR has_column_privilege('openppwr_app', 'boms', 'packaging_id', 'UPDATE')
     OR has_table_privilege('openppwr_app', 'bom_lines', 'UPDATE') OR has_any_column_privilege('openppwr_app', 'bom_lines', 'UPDATE') THEN
    RAISE EXCEPTION 'a key column or a bill of materials line became updatable';
  END IF;
  IF NOT has_column_privilege('openppwr_app', 'boms', 'status', 'UPDATE') OR NOT has_column_privilege('openppwr_app', 'components', 'mass_g', 'UPDATE') THEN
    RAISE EXCEPTION 'the runtime principal cannot update the master data columns';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'boms_status_one_way' AND tgrelid = 'boms'::regclass AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'the one-way status trigger on boms is missing';
  END IF;
  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app'
        AND action_pattern IN ('master_data.import_applied', 'master_data.record_changed', 'master_data.bom_version_created')) <> 3 THEN
    RAISE EXCEPTION 'the master data audit actions are not registered for openppwr_app';
  END IF;
END
$assert$;

COMMIT;
