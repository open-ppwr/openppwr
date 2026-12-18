-- 040 — rules arrive as a package, and more than one rule can be in force at once
--
-- `rule_versions` has been keyed on (tenant_id, rule_id, version) since 001, and `assessments` has always
-- carried its own (rule_id, rule_version) — the schema could hold many rules from the first day. What it
-- could not hold was where a rule came from, and nothing could get a second rule in: the only writer was a
-- literal INSERT in the installer, and both readers took `LIMIT 1`.
--
-- This migration adds the missing half. `rule_packages` records the unit a deployment actually receives
-- and can point at afterwards: who issued it, when, for which jurisdiction, which digest it had, and
-- whether its signature verified. `rule_versions` gains the article it derives from and a back-reference
-- to the package that carried it.
--
-- Three decisions worth stating, because each of them is a refusal:
--
-- 1. Rule content is immutable once loaded. `openppwr_app` receives UPDATE on exactly one column,
--    `lifecycle_status`, and on nothing else. An assessment stores (rule_id, rule_version) and its result
--    is reconstructed from them years later; a principal that could rewrite `checks` on a version already
--    referenced could change what a past assessment is understood to have decided, without touching the
--    assessment. Taking a rule out of force is withdrawal, which is a lifecycle change and stays possible.
--
-- 2. Packages are append-only. No UPDATE and no DELETE for the runtime principal. `rule_versions` rows are
--    referenced by `assessments`, `evidence_requirements` and `gaps` through foreign keys, so deleting a
--    package would either fail or orphan the provenance of records that outlive it.
--
-- 3. `legal_basis` is nullable, and stays nullable. The one rule that existing deployments carry was
--    written before the field existed; backfilling it here would mean this migration inventing an article
--    reference for a rule it did not author. Packages loaded through the new path are validated before
--    insert and cannot omit it, so the column is enforced where the fact is actually known.

BEGIN;

ALTER TABLE rule_versions
  ADD COLUMN precedence integer NOT NULL DEFAULT 0,
  ADD COLUMN legal_basis jsonb,
  ADD COLUMN package_id text,
  ADD COLUMN package_version text;

-- Ordering is resolved in the application, which is where the tie-breaks are tested, but the read that
-- feeds it is "every rule in force on a date" over a whole tenant and runs on every assessment pass.
CREATE INDEX rule_versions_in_force ON rule_versions (tenant_id, rule_id, effective_from DESC, version DESC);

CREATE TABLE rule_packages (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  package_id text NOT NULL,
  package_version text NOT NULL,
  schema_version text NOT NULL,
  issuer text NOT NULL,
  jurisdiction text NOT NULL,
  issued_at timestamptz NOT NULL,
  -- Null means "no maintenance window was declared", which is the honest state for a package a deployment
  -- wrote itself. A date in the past disables nothing: it is reported, so that a dossier can say whether
  -- the content it was produced from was still maintained on the day it ran.
  supported_until timestamptz,
  digest text NOT NULL,
  signature_state text NOT NULL CHECK (signature_state IN ('unsigned', 'verified')),
  signature_key_sha256 text,
  rule_count integer NOT NULL CHECK (rule_count > 0),
  imported_by uuid NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, package_id, package_version),
  -- A verified state without a key fingerprint would be unfalsifiable afterwards: nothing in the row would
  -- say what it verified against.
  CONSTRAINT rule_packages_verified_names_its_key CHECK (signature_state <> 'verified' OR signature_key_sha256 IS NOT NULL)
);

ALTER TABLE rule_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE rule_packages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON rule_packages
  USING (tenant_id = openppwr_current_tenant())
  WITH CHECK (tenant_id = openppwr_current_tenant());

GRANT SELECT, INSERT ON rule_packages TO openppwr_app;
GRANT UPDATE (lifecycle_status) ON rule_versions TO openppwr_app;

-- The two acts this path performs, registered against the principal that performs them. Both run on the
-- request-serving pool: loading content and withdrawing a rule are operator actions through the API, never
-- background work, so `openppwr_worker` is deliberately not listed. Without these entries
-- `append_openppwr_audit_event` refuses the append — and because recording is inside the same transaction
-- as the write, an unregistered action means the import fails rather than succeeding unrecorded.
INSERT INTO audit_action_registry (action_pattern, allowed_principal) VALUES
  ('rule_package.imported', 'openppwr_app'),
  ('rule.withdrawn', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $$
DECLARE
  v_problem text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'rule_packages' AND relrowsecurity AND relforcerowsecurity
  ) THEN
    v_problem := 'rule_packages does not force row level security, so a tenant could read another tenant regulatory content';
  ELSIF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'rule_packages' AND policyname = 'tenant_isolation') THEN
    v_problem := 'rule_packages has no tenant isolation policy';
  ELSIF has_table_privilege('openppwr_app', 'rule_packages', 'UPDATE')
     OR has_table_privilege('openppwr_app', 'rule_packages', 'DELETE') THEN
    v_problem := 'the runtime principal can rewrite or remove the record of which rule package a deployment loaded';
  -- Column-level UPDATE makes `has_table_privilege(... 'UPDATE')` true for the table, so the check that
  -- matters is the one on the columns that must stay immutable.
  ELSIF has_column_privilege('openppwr_app', 'rule_versions', 'checks', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'rule_versions', 'version', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'rule_versions', 'effective_from', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'rule_versions', 'required_inputs', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'rule_versions', 'required_evidence', 'UPDATE')
     OR has_column_privilege('openppwr_app', 'rule_versions', 'legal_basis', 'UPDATE') THEN
    v_problem := 'the runtime principal can rewrite the content of a rule version that past assessments were decided under';
  ELSIF NOT has_column_privilege('openppwr_app', 'rule_versions', 'lifecycle_status', 'UPDATE') THEN
    v_problem := 'the runtime principal cannot withdraw a rule, so a rule in force could never be taken out of force';
  ELSIF (SELECT count(*) FROM audit_action_registry
         WHERE action_pattern IN ('rule_package.imported', 'rule.withdrawn') AND allowed_principal = 'openppwr_app') <> 2 THEN
    v_problem := 'loading or withdrawing regulatory content would not be recorded in the audit chain';
  END IF;

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem;
  END IF;
END $$;

COMMIT;
