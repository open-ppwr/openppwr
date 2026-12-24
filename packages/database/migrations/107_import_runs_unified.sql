-- SPDX-License-Identifier: Apache-2.0
-- 107 - one record of an import for every kind of file: `import_runs` gains the kind, the mode and the row counts
--
-- Not an Article item. Until this migration an import left its trace in one of three tables, by the route it came in by:
-- `import_runs` (the catalogue import), `master_data_import_runs` (the update of master data) and `bulk_import_runs` (the
-- registers). The one import route of the 2.0.0 API (`POST /v2/imports?kind=...&mode=validate|apply`) records every run
-- in `import_runs`, so that a person asks one question ("what did I import, and why was it refused?") of one table.
--
-- What it adds, and nothing else:
--
--   * `kind`        what was imported: master-data, market-quantities or register:<key>. NULL for the rows written before
--                   this migration, which are catalogue imports of the old route.
--   * `mode`        validate (nothing was written but this row) or apply. NULL for the same old rows.
--   * `row_counts`  {checked, accepted, rejected, errorsTotal, errorsTruncated}. NULL for the same old rows.
--   * the status    `validated` joins `accepted` and `rejected`: a file that passed every check in validate mode.
--
-- The column `errors` exists already (jsonb, default '[]'). For a row with a `kind` it holds a list of
-- {row, source, column, code, message} (at most 500 entries; `row_counts.errorsTotal` says how many there were); for an
-- old row it holds what the old route wrote, and the two are told apart by `kind`.
--
-- What it does not do. No existing column changes its value, nothing is deleted, nothing is rewritten: the migration counts
-- the rows and hashes the text of every one of them before and after, and stops if they differ. The old routes keep
-- writing the rows they wrote (kind, mode and row_counts stay NULL there), and the unique key (tenant_id,
-- idempotency_key) is unchanged. A validate run and a rejected run are written under a key of their own
-- (`validate:<id>`, `rejected:<id>`), so that they never spend the key the person sends with a file that is applied.
--
-- `openppwr_app` keeps SELECT and INSERT on the table and gets nothing more: a run is a record, it is never changed.

BEGIN;

DO $guard$
DECLARE
  v_exempt boolean;
BEGIN
  -- The before-and-after proof below reads every tenant's rows; the tables carry FORCE ROW LEVEL SECURITY, and a role that
  -- is neither superuser nor BYPASSRLS would read zero rows twice and "prove" nothing (the same dependency as migration 056).
  SELECT rolsuper OR rolbypassrls INTO v_exempt FROM pg_roles WHERE rolname = current_user;
  IF NOT coalesce(v_exempt, false) THEN
    RAISE EXCEPTION 'migration 107 proves that no import run changes and must see every tenant''s rows; role % is neither superuser nor BYPASSRLS', current_user;
  END IF;
END
$guard$;

CREATE TEMPORARY TABLE openppwr_import_runs_before ON COMMIT DROP AS
  SELECT count(*)::bigint AS n, md5(coalesce(string_agg(r::text, E'\n' ORDER BY r.tenant_id, r.id), '')) AS digest FROM import_runs r;

ALTER TABLE import_runs
  ADD COLUMN kind text,
  ADD COLUMN mode text,
  ADD COLUMN row_counts jsonb;

ALTER TABLE import_runs
  ADD CONSTRAINT import_runs_kind_shape CHECK (kind IS NULL OR kind ~ '^(master-data|market-quantities|register:[a-z][a-z0-9-]{1,62})$'),
  ADD CONSTRAINT import_runs_mode_values CHECK (mode IS NULL OR mode IN ('validate', 'apply')),
  ADD CONSTRAINT import_runs_row_counts_shape CHECK (row_counts IS NULL OR jsonb_typeof(row_counts) = 'object'),
  -- The three new columns are all stated or all absent: an old row has none, a unified row has all three.
  ADD CONSTRAINT import_runs_unified_all_or_none CHECK ((kind IS NULL) = (mode IS NULL) AND (kind IS NULL) = (row_counts IS NULL));

-- The status list of migration 001 is an unnamed CHECK; find it by what it constrains and replace it with a list that
-- also holds `validated`. The old values stay valid, so no existing row can fail the new constraint.
DO $status$
DECLARE
  v_name text;
BEGIN
  FOR v_name IN
    SELECT c.conname FROM pg_constraint c
     WHERE c.conrelid = 'import_runs'::regclass AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%status%' AND pg_get_constraintdef(c.oid) LIKE '%accepted%'
  LOOP
    EXECUTE format('ALTER TABLE import_runs DROP CONSTRAINT %I', v_name);
  END LOOP;
END
$status$;

ALTER TABLE import_runs
  ADD CONSTRAINT import_runs_status_values CHECK (status IN ('accepted', 'rejected', 'validated')),
  -- A file that was only validated says so, and only a validate run can be `validated`; a validate run is never `accepted`.
  ADD CONSTRAINT import_runs_validated_by_validate CHECK (status <> 'validated' OR mode = 'validate'),
  ADD CONSTRAINT import_runs_validate_never_accepted CHECK (mode IS DISTINCT FROM 'validate' OR status IN ('validated', 'rejected'));

CREATE INDEX import_runs_unified_by_time ON import_runs (tenant_id, created_at DESC, id DESC) WHERE kind IS NOT NULL;

COMMENT ON COLUMN import_runs.kind IS 'Not an Article item. What the file was: master-data, market-quantities or register:<key>. NULL on the rows of the old catalogue import route.';
COMMENT ON COLUMN import_runs.mode IS 'Not an Article item. validate = every check ran and nothing but this row was written; apply = the file was recorded or refused as a whole. NULL on the rows of the old catalogue import route.';
COMMENT ON COLUMN import_runs.row_counts IS 'Not an Article item. {checked, accepted, rejected, errorsTotal, errorsTruncated}: rows read, rows that would be (or were) recorded, rows with at least one error, errors found, and whether errors holds fewer than errorsTotal. NULL on the rows of the old catalogue import route.';

DO $assert$
DECLARE
  v_before record;
  v_after record;
  v_role text;
  v_status_constraints integer;
BEGIN
  SELECT * INTO v_before FROM openppwr_import_runs_before;
  SELECT count(*)::bigint AS n,
         md5(coalesce(string_agg(r::text, E'\n' ORDER BY r.tenant_id, r.id), '')) AS digest
    INTO v_after
    FROM (SELECT tenant_id, id, idempotency_key, checksum, schema_version, status, total_rows, accepted_rows, rejected_rows, errors, created_by, created_at FROM import_runs) r;
  -- The text of the old columns of every row, in the same order as before: the new columns are NULL on those rows and are
  -- not part of this comparison, so a changed byte in an old column is what it finds.
  IF v_after.n <> v_before.n THEN
    RAISE EXCEPTION 'migration 107 changed the number of import runs: % before, % after', v_before.n, v_after.n;
  END IF;
  IF v_after.digest <> v_before.digest THEN
    RAISE EXCEPTION 'migration 107 changed the text of an existing import run';
  END IF;
  IF EXISTS (SELECT 1 FROM import_runs WHERE kind IS NOT NULL OR mode IS NOT NULL OR row_counts IS NOT NULL) THEN
    RAISE EXCEPTION 'migration 107 wrote a unified value into an existing import run';
  END IF;

  SELECT count(*) INTO v_status_constraints FROM pg_constraint c
   WHERE c.conrelid = 'import_runs'::regclass AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%status%' AND pg_get_constraintdef(c.oid) LIKE '%accepted%'
     AND c.conname NOT IN ('import_runs_validated_by_validate', 'import_runs_validate_never_accepted');
  IF v_status_constraints <> 1 THEN
    RAISE EXCEPTION 'import_runs must hold exactly one list of status values, found %', v_status_constraints;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'import_runs'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
    RAISE EXCEPTION 'row-level security is not enabled and forced on import_runs';
  END IF;
  IF NOT has_table_privilege('openppwr_app', 'import_runs', 'SELECT') OR NOT has_table_privilege('openppwr_app', 'import_runs', 'INSERT') THEN
    RAISE EXCEPTION 'openppwr_app cannot read and insert import_runs';
  END IF;
  IF has_table_privilege('openppwr_app', 'import_runs', 'UPDATE') OR has_table_privilege('openppwr_app', 'import_runs', 'DELETE')
     OR has_table_privilege('openppwr_app', 'import_runs', 'TRUNCATE') OR has_any_column_privilege('openppwr_app', 'import_runs', 'UPDATE') THEN
    RAISE EXCEPTION 'openppwr_app must not update, delete or truncate import_runs: a run is a record';
  END IF;
  IF has_table_privilege('public', 'import_runs', 'SELECT') THEN
    RAISE EXCEPTION 'PUBLIC can read import_runs';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['openppwr_worker', 'openppwr_auth', 'openppwr_rotation', 'openppwr_supplier_access', 'openppwr_staff_access', 'openppwr_assessor'] LOOP
    IF has_table_privilege(v_role, 'import_runs', 'SELECT') OR has_table_privilege(v_role, 'import_runs', 'INSERT') THEN
      RAISE EXCEPTION 'a principal other than the request-serving one can reach import_runs: %', v_role;
    END IF;
  END LOOP;
END
$assert$;

COMMIT;
