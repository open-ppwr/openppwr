-- SPDX-License-Identifier: Apache-2.0
-- 046 — the demonstration reset could not delete packaging once a hierarchy existed
--
-- Migration 042 introduced `packaging_composition`, the parent/child hierarchy that `derived.emptySpaceRatio`
-- and `derived.containmentRatio` are computed from. It carries two foreign keys into `packaging` and neither
-- names `ON DELETE CASCADE`, which is correct for a hierarchy: deleting a packaging record should not silently
-- destroy the structure referencing it.
--
-- The reset function was never taught about the table. `DELETE FROM packaging` therefore raises
-- foreign_key_violation (SQLSTATE 23503) for any tenant that has recorded a hierarchy, and the operator sees a
-- 500 from the reset button. Measured on the working tree: the function recreated by migration 033 deletes
-- sixteen tables and `packaging_composition` is not among them, while migration 042 creates it with two plain
-- references to `packaging`.
--
-- This is the third time this shape of defect has shipped. Migration 006 fixed the order of `gaps` against
-- `assessments`; migration 044 withdrew a rule whose absence the reset had never been told about. The pattern
-- is the same each time: a migration adds a table that references packaging data, and the reset function —
-- written earlier, in a different file — keeps its own list. The list is the single point that has to be
-- updated and the only thing that notices is a reset on a tenant that happens to hold the new rows.
--
-- The demonstration environment is exactly such a tenant: the shipped rule package exercises empty space and
-- containment, so a demonstration that has been used at all holds composition rows and cannot be reset.
--
-- What this does
--
--   * Recreates the function with `packaging_composition` deleted before `packaging`, leaving every other pair
--     in the order of migrations 012 and 033 untouched. Reordering the rest is how a reset starts failing
--     halfway through, and nothing else about referential integrity changed.
--   * Keeps the signature, the return shape, the owner and the grants exactly as migration 033 left them, so
--     callers and the privilege boundary are unaffected. The function is recreated rather than replaced
--     because PostgreSQL will not change the return type of a set-returning function in place, and the body is
--     reproduced in full rather than patched for the same reason.
--
-- What it refuses to do
--
--   * It does not add `ON DELETE CASCADE` to `packaging_composition`. Cascading from `packaging` would mean an
--     ordinary delete of one packaging record silently removing hierarchy rows that describe its relationship
--     to others — a data-loss path opened to fix a reset path. The reset is the caller that wants the rows
--     gone, so the reset is where it is said.
--   * It does not touch the rows themselves. The function is the only thing this migration changes.

BEGIN;

CREATE OR REPLACE FUNCTION reset_openppwr_demo_tenant()
RETURNS TABLE (
  packaging_remaining integer, demo_tenant_id uuid,
  evidence_storage_keys text[], dossier_storage_keys text[]
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
  v_evidence_keys text[];
  v_dossier_keys text[];
BEGIN
  SELECT d.tenant_id INTO v_tenant
    FROM deployment_metadata d
   WHERE d.singleton
     AND d.deployment_mode = 'demo'
     AND d.synthetic_tenant = true
     AND d.tenant_id IS NOT NULL;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'this deployment has no synthetic demonstration tenant'
      USING ERRCODE = 'no_data_found',
            HINT = 'deployment_mode must be demo, set by the installer, and bootstrap must have run.';
  END IF;

  PERFORM set_config('openppwr.tenant_id', v_tenant::text, true);

  -- The deletion order of migrations 012 and 033, unchanged except for `packaging_composition`, which is new
  -- here and must precede `packaging`: gaps reference assessments, and the rest follow referential integrity.
  -- Reordering this is how a reset starts failing halfway through.
  --
  -- `dossier_artifacts` and `evidence_files` capture their storage keys via `RETURNING` in the same statement
  -- that deletes them, rather than a `SELECT` beforehand — the set returned is therefore exactly the set of
  -- rows this call removed, with no window in which a row could be deleted without its key ever having been
  -- captured.
  WITH deleted AS (DELETE FROM dossier_artifacts WHERE tenant_id = v_tenant RETURNING storage_key)
    SELECT coalesce(array_agg(storage_key), '{}') INTO v_dossier_keys FROM deleted;

  DELETE FROM review_snapshots  WHERE tenant_id = v_tenant;
  DELETE FROM assessment_results WHERE tenant_id = v_tenant;
  DELETE FROM gaps              WHERE tenant_id = v_tenant;
  DELETE FROM assessments       WHERE tenant_id = v_tenant;
  DELETE FROM scan_jobs         WHERE tenant_id = v_tenant;

  WITH deleted AS (DELETE FROM evidence_files WHERE tenant_id = v_tenant RETURNING storage_key)
    SELECT coalesce(array_agg(storage_key), '{}') INTO v_evidence_keys FROM deleted;

  DELETE FROM evidence_requirements WHERE tenant_id = v_tenant;
  DELETE FROM bom_lines         WHERE tenant_id = v_tenant;
  DELETE FROM boms              WHERE tenant_id = v_tenant;
  -- Before `packaging`: both foreign keys of this table reference it and neither cascades.
  DELETE FROM packaging_composition WHERE tenant_id = v_tenant;
  DELETE FROM packaging         WHERE tenant_id = v_tenant;
  DELETE FROM components        WHERE tenant_id = v_tenant;
  DELETE FROM materials         WHERE tenant_id = v_tenant;
  DELETE FROM suppliers         WHERE tenant_id = v_tenant;
  DELETE FROM import_row_results WHERE tenant_id = v_tenant;
  DELETE FROM import_runs       WHERE tenant_id = v_tenant;

  RETURN QUERY SELECT count(*)::integer, v_tenant, v_evidence_keys, v_dossier_keys FROM packaging WHERE tenant_id = v_tenant;
END;
$$;

ALTER FUNCTION reset_openppwr_demo_tenant() OWNER TO openppwr_security_owner;
REVOKE ALL ON FUNCTION reset_openppwr_demo_tenant() FROM PUBLIC;
REVOKE ALL ON FUNCTION reset_openppwr_demo_tenant() FROM openppwr_app;
GRANT EXECUTE ON FUNCTION reset_openppwr_demo_tenant() TO openppwr_maintenance;

-- The function is SECURITY DEFINER and owned by `openppwr_security_owner`, which holds SELECT and DELETE on
-- exactly the sixteen tables migration 017 enumerated — the same sixteen the function deleted. Naming a
-- seventeenth table in the body without granting the privilege turns the reset into `permission denied for
-- table packaging_composition`, which is how the first version of this migration failed its integration test.
-- The grant is deliberately narrow: SELECT and DELETE, no INSERT or UPDATE, because the reset removes rows and
-- never writes them.
GRANT SELECT, DELETE ON packaging_composition TO openppwr_security_owner;       -- reset_openppwr_demo_tenant

-- Assertions. Two of them, because the defect has two halves and each can ship without the other.
--
--   (1) Every table referencing `packaging` without cascade must be named in the function body. Otherwise the
--       next hierarchy-style table reopens this defect in exactly the same way — this is its third occurrence.
--   (2) Every table named in the body must actually be deletable by the function owner. The body and the grant
--       list are maintained in different migrations, so they drift, and the drift is invisible until someone
--       resets a tenant that holds rows in the table that was missed.
DO $assert$
DECLARE
  v_problem text;
  v_body text;
  v_table text;
BEGIN
  SELECT prosrc INTO v_body FROM pg_proc WHERE proname = 'reset_openppwr_demo_tenant';

  SELECT string_agg(DISTINCT cl.relname, ', ') INTO v_problem
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_class ref ON ref.oid = c.confrelid
   WHERE c.contype = 'f'
     AND ref.relname = 'packaging'
     AND c.confdeltype = 'a'
     AND cl.relname <> 'packaging'
     AND position(cl.relname in v_body) = 0;

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference packaging without cascade and are not deleted by the reset: %', v_problem;
  END IF;

  FOR v_table IN
    SELECT cl.relname
      FROM pg_class cl
      JOIN pg_namespace n ON n.oid = cl.relnamespace
     WHERE n.nspname = 'public'
       AND cl.relkind = 'r'
       AND v_body LIKE '%DELETE FROM ' || cl.relname || '%'
  LOOP
    IF NOT has_table_privilege('openppwr_security_owner', v_table, 'DELETE') THEN
      RAISE EXCEPTION 'the reset deletes from % but its owner cannot: grant SELECT, DELETE to openppwr_security_owner', v_table;
    END IF;
  END LOOP;
END;
$assert$;

COMMIT;
