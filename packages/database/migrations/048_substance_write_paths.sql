-- SPDX-License-Identifier: Apache-2.0
-- 048 — write paths for the substance and claim data of migration 047, and the Article 15(6) single point of contact
--
-- Migration 047 created five tables and five columns that the K1 rules compute their inputs from, and no route
-- wrote to any of them: the data entered through SQL only, so an operator could not provide it from the
-- interface and the rules stayed UNKNOWN for a reason that had nothing to do with the packaging. The routes live
-- in `apps/api/src/substance-service.mjs`. This migration is the database half of that change, and contains two
-- things only.
--
-- 1. The single point of contact (Article 15(6))
--
--   Article 15(6) requires the postal address on the packaging to be the single point at which the manufacturer
--   can be contacted. Nothing recorded that: `economic_operators` stores an address and does not say whether it
--   is that point, so `computeManufacturerDetails` could check that an address exists and could not check what
--   the Article actually asks for. A packaging with a complete address that is not the single point passed.
--
--   Where the statement is stored, and why it is not a column of `economic_operators`:
--
--     * `economic_operators` is append-only for the runtime principal (migration 045). A column added there can
--       only be filled when the operator is created, so a statement made later, or changed later, has nowhere
--       to go. The statement is a fact that changes (a manufacturer opens a service centre and the address
--       stops being the single point), so it is a history, not an attribute.
--     * A history in a new table keeps the same shape as every other record of this family: append-only, one
--       row per statement, the latest one counts, the earlier ones stay as the record of what was said when.
--
--   `single_point_of_contact` is NOT NULL in a row and the absence of any row means "not stated". There is no
--   default and no backfill: an operator recorded before this migration has no statement, and the data layer
--   reads that as null (UNKNOWN), never as true and never as false. Backfilling true would assert, for every
--   existing manufacturer, a fact nobody recorded.
--
--   `economic_operator_contact_point_current` is the one-row-per-operator reading of that history, for the
--   assessment query. It is `security_invoker`: the view runs with the privileges and the row-level security of
--   the caller. A view without it would run as its owner, which bypasses row-level security and would hand one
--   tenant's statements to another.
--
-- 2. The acts the new routes record
--
--   `append_openppwr_audit_event` refuses an action that `audit_action_registry` does not list for the calling
--   principal, and the recording is in the same transaction as the write, so an unregistered action does not
--   write unrecorded data: it fails the write. Seven acts are registered here, one per route that writes.
--
-- What it refuses to do
--
--   * It does not make any result updatable. Results stay append-only; a correction is a new row naming the
--     row it supersedes (047). The routes expose no PUT and no DELETE on a result, and the runtime principal
--     could not perform either if a route did.
--   * It does not touch `reset_openppwr_demo_tenant`. The new table references `economic_operators` and
--     `tenants`, neither of which the reset deletes, and does not reference `packaging`, so the assertion of
--     migration 046 (no non-cascading reference to `packaging` outside the reset body) holds without change.
--     That is asserted again below rather than assumed.
--
-- Expand-only: one new table, one new view, seven registry rows. Nothing existing is changed. An application
-- image from before this migration keeps running. To remove the objects, drop the view, then the table, and
-- delete the seven registry rows.

BEGIN;

CREATE TABLE economic_operator_contact_points (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  -- Insertion order, strictly increasing. A timestamp can tie inside one transaction; this cannot.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  -- Whether the postal address recorded on the operator is the single point at which it can be contacted.
  single_point_of_contact boolean NOT NULL,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id)
);

CREATE INDEX economic_operator_contact_points_by_operator ON economic_operator_contact_points (tenant_id, operator_id, seq);

COMMENT ON TABLE economic_operator_contact_points IS 'Article 15(6): statements that the postal address of an operator is, or is not, the single point at which it can be contacted. Append-only; the row with the highest seq per operator is the current statement. No row means not stated, which is not false.';
COMMENT ON COLUMN economic_operator_contact_points.single_point_of_contact IS 'true: the recorded postal address is the single point of contact. false: it is not. There is no default; the absence of a row is the "not stated" state.';

ALTER TABLE economic_operator_contact_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE economic_operator_contact_points FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON economic_operator_contact_points
  USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON economic_operator_contact_points FROM PUBLIC;
GRANT SELECT, INSERT ON economic_operator_contact_points TO openppwr_app;

CREATE VIEW economic_operator_contact_point_current WITH (security_invoker = true) AS
  SELECT DISTINCT ON (c.tenant_id, c.operator_id)
         c.tenant_id, c.operator_id, c.single_point_of_contact, c.recorded_by, c.created_at
    FROM economic_operator_contact_points c
   ORDER BY c.tenant_id, c.operator_id, c.seq DESC;

REVOKE ALL ON economic_operator_contact_point_current FROM PUBLIC;
GRANT SELECT ON economic_operator_contact_point_current TO openppwr_app;

COMMENT ON VIEW economic_operator_contact_point_current IS 'The latest single-point-of-contact statement per operator. security_invoker: runs under the caller''s row-level security. An operator with no statement has no row, which the data layer reads as null.';

-- ---------------------------------------------------------------------------------------------------
-- The acts the new routes record, registered against the principal that performs them. Every write is an
-- operator action through the API, never background work, so `openppwr_worker` is not listed.
INSERT INTO audit_action_registry (action_pattern, allowed_principal) VALUES
  ('packaging.substance_facts_recorded', 'openppwr_app'),
  ('packaging.heavy_metal_result_recorded', 'openppwr_app'),
  ('packaging.pfas_result_recorded', 'openppwr_app'),
  ('packaging.environmental_claim_recorded', 'openppwr_app'),
  ('packaging.claims_review_recorded', 'openppwr_app'),
  ('packaging.identification_recorded', 'openppwr_app'),
  ('economic_operator.contact_point_recorded', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------
-- Assertions: fail the migration rather than ship a table that is isolated by convention only, a view that
-- bypasses the isolation, or an act the chain would refuse.
DO $assert$
DECLARE
  v_flags record;
  v_problem text;
BEGIN
  SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags
    FROM pg_class WHERE oid = 'economic_operator_contact_points'::regclass;
  IF NOT v_flags.enabled OR NOT v_flags.forced THEN
    RAISE EXCEPTION 'row-level security is not enabled and forced on economic_operator_contact_points';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'economic_operator_contact_points' AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'no tenant_isolation policy on economic_operator_contact_points';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
                  WHERE i.indrelid = 'economic_operator_contact_points'::regclass AND i.indisprimary AND a.attname = 'tenant_id') THEN
    RAISE EXCEPTION 'tenant_id is not part of the primary key of economic_operator_contact_points';
  END IF;
  IF NOT has_table_privilege('openppwr_app', 'economic_operator_contact_points', 'SELECT')
     OR NOT has_table_privilege('openppwr_app', 'economic_operator_contact_points', 'INSERT') THEN
    RAISE EXCEPTION 'openppwr_app cannot read and insert economic_operator_contact_points';
  END IF;
  IF has_table_privilege('openppwr_app', 'economic_operator_contact_points', 'UPDATE')
     OR has_table_privilege('openppwr_app', 'economic_operator_contact_points', 'DELETE')
     OR has_any_column_privilege('openppwr_app', 'economic_operator_contact_points', 'UPDATE') THEN
    RAISE EXCEPTION 'openppwr_app must not update or delete economic_operator_contact_points: statements are append-only';
  END IF;
  IF has_table_privilege('public', 'economic_operator_contact_points', 'SELECT')
     OR has_table_privilege('public', 'economic_operator_contact_point_current', 'SELECT') THEN
    RAISE EXCEPTION 'PUBLIC can read the single point of contact statements';
  END IF;
  IF has_table_privilege('openppwr_worker', 'economic_operator_contact_points', 'SELECT')
     OR has_table_privilege('openppwr_auth', 'economic_operator_contact_points', 'SELECT')
     OR has_table_privilege('openppwr_maintenance', 'economic_operator_contact_points', 'SELECT')
     OR has_table_privilege('openppwr_rotation', 'economic_operator_contact_points', 'SELECT') THEN
    RAISE EXCEPTION 'a principal other than the request-serving one can read economic_operator_contact_points';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'economic_operator_contact_point_current'::regclass
                    AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
    RAISE EXCEPTION 'economic_operator_contact_point_current is not security_invoker: it would bypass row-level security';
  END IF;

  -- The reset (migration 046) must not need to know this table: nothing here references packaging.
  SELECT string_agg(DISTINCT cl.relname, ', ') INTO v_problem
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_class ref ON ref.oid = c.confrelid
   WHERE c.contype = 'f' AND ref.relname = 'packaging' AND cl.relname = 'economic_operator_contact_points';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'economic_operator_contact_points references packaging, which the demonstration reset does not account for';
  END IF;

  IF (SELECT count(*) FROM audit_action_registry
       WHERE allowed_principal = 'openppwr_app'
         AND action_pattern IN ('packaging.substance_facts_recorded', 'packaging.heavy_metal_result_recorded', 'packaging.pfas_result_recorded',
                                'packaging.environmental_claim_recorded', 'packaging.claims_review_recorded', 'packaging.identification_recorded',
                                'economic_operator.contact_point_recorded')) <> 7 THEN
    RAISE EXCEPTION 'recording substance data, a claim, a review, an identification element or a contact point statement would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
