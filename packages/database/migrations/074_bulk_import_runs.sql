-- SPDX-License-Identifier: Apache-2.0
-- 074 - Bulk CSV import into the registers: the record of an import that was accepted, keyed by the caller's idempotency key
--
-- Not an Article item. The registers an import writes (packaging operators, identification, operator verifications, chain of
-- custody, packaging markets; migrations 045 to 056) are unchanged: an imported row is recorded by the same service function
-- as a row entered by hand, with the same validation, permission and audit event. This table holds only what an import
-- adds to that: which file (by SHA-256) was accepted under which key, and which records it created, so that a repeated
-- request with the same key and the same file answers with the first result and writes nothing.
--
-- Only an ACCEPTED import is recorded. A rejected file rolls back as a whole, including any row of this table, so a key
-- is never spent by a file that wrote nothing: the person corrects the file and sends it again under the same key.
--
-- Append-only like the registers it serves: `openppwr_app` holds SELECT and INSERT, nothing else.

BEGIN;

CREATE TABLE bulk_import_runs (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  register text NOT NULL CHECK (register ~ '^[a-z][a-z-]{1,62}$'),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  total_rows integer NOT NULL CHECK (total_rows >= 1),
  imported_rows integer NOT NULL,
  records jsonb NOT NULL CHECK (jsonb_typeof(records) = 'array'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT bulk_import_runs_all_rows CHECK (imported_rows = total_rows),
  CONSTRAINT bulk_import_runs_key_once UNIQUE (tenant_id, register, idempotency_key)
);

COMMENT ON TABLE bulk_import_runs IS 'Not an Article item. One accepted bulk CSV import: the register, the idempotency key, the SHA-256 of the file and the records it created. Append-only.';
COMMENT ON COLUMN bulk_import_runs.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN bulk_import_runs.id IS 'Not an Article item. Identifier of this import run.';
COMMENT ON COLUMN bulk_import_runs.register IS 'Not an Article item. Key of the register the file was imported into (for example packaging-markets).';
COMMENT ON COLUMN bulk_import_runs.idempotency_key IS 'Not an Article item. The key the caller sent; a second request with the same key and the same file answers with this run.';
COMMENT ON COLUMN bulk_import_runs.checksum IS 'Not an Article item. SHA-256 of the file bytes; the same key with another file is refused with a conflict.';
COMMENT ON COLUMN bulk_import_runs.total_rows IS 'Not an Article item. Number of data rows in the file.';
COMMENT ON COLUMN bulk_import_runs.imported_rows IS 'Not an Article item. Number of rows recorded; equal to total_rows, because an import is all or nothing.';
COMMENT ON COLUMN bulk_import_runs.records IS 'Not an Article item. Array of {row, id}: the file row and the identifier of the register record it created.';
COMMENT ON COLUMN bulk_import_runs.created_by IS 'Not an Article item. Identity that ran the import.';
COMMENT ON COLUMN bulk_import_runs.created_at IS 'Not an Article item. When the import was recorded.';

ALTER TABLE bulk_import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE bulk_import_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON bulk_import_runs
  USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON bulk_import_runs FROM PUBLIC;
GRANT SELECT, INSERT ON bulk_import_runs TO openppwr_app;

-- The two actions this feature writes, both by a person through the API, so both belong to the request-serving principal.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('bulk_import.completed', 'openppwr_app'),
  ('bulk_export.generated', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_role text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'bulk_import_runs'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'row-level security is not enabled and forced on bulk_import_runs';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bulk_import_runs' AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'no tenant_isolation policy on bulk_import_runs';
  END IF;
  IF NOT has_table_privilege('openppwr_app', 'bulk_import_runs', 'SELECT') OR NOT has_table_privilege('openppwr_app', 'bulk_import_runs', 'INSERT') THEN
    RAISE EXCEPTION 'openppwr_app cannot read and insert bulk_import_runs';
  END IF;
  IF has_table_privilege('openppwr_app', 'bulk_import_runs', 'UPDATE') OR has_table_privilege('openppwr_app', 'bulk_import_runs', 'DELETE')
     OR has_table_privilege('openppwr_app', 'bulk_import_runs', 'TRUNCATE') OR has_any_column_privilege('openppwr_app', 'bulk_import_runs', 'UPDATE') THEN
    RAISE EXCEPTION 'openppwr_app must not update, delete or truncate bulk_import_runs: the records are append-only';
  END IF;
  IF has_table_privilege('public', 'bulk_import_runs', 'SELECT') THEN
    RAISE EXCEPTION 'PUBLIC can read bulk_import_runs';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['openppwr_worker', 'openppwr_auth', 'openppwr_maintenance', 'openppwr_rotation']
  LOOP
    IF has_table_privilege(v_role, 'bulk_import_runs', 'SELECT') OR has_table_privilege(v_role, 'bulk_import_runs', 'INSERT') THEN
      RAISE EXCEPTION 'a principal other than the request-serving one can reach bulk_import_runs: %', v_role;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern IN ('bulk_import.completed', 'bulk_export.generated')) <> 2 THEN
    RAISE EXCEPTION 'the bulk import and export audit actions are not registered for openppwr_app';
  END IF;
END
$assert$;

COMMIT;
