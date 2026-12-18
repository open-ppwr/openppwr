-- SPDX-License-Identifier: Apache-2.0
-- 044 — retire the bootstrap demonstration rule that has no basis in Regulation (EU) 2025/40
--
-- Bootstrap up to 1.1.0 installed `OPENPPWR-DEMO-RC` v1.0.0 into every deployment: one 30 % recycled-content
-- threshold for sales, grouped and reusable packaging, effective from 2025-01-01. Article 7(1) of the
-- Regulation says otherwise — the minimum applies to the plastic parts of packaging, with thresholds of
-- 30 / 10 / 30 / 35 % by packaging kind, from 1 January 2030 or three years after the implementing act of
-- Article 7(8), whichever is later. The rule was labelled draft and non-authoritative, but it was the only
-- rule in force on a fresh installation, so every deployment produced PASS/FAIL results with no legal
-- basis. Release 1.1.1 stops installing it; this migration takes it out of force where it already exists.
--
-- What it does, and what it refuses to do
--
--   * It withdraws the rule (`lifecycle_status = 'withdrawn'`) — the same lifecycle change the product's own
--     withdraw operation makes, and the only mutation `rule_versions` allows. Rule content is untouched, so
--     every assessment decided under the rule stays reconstructible and every audit hash stays valid.
--   * It does so ONLY while the rule is byte-for-byte what bootstrap wrote: same text, dates, inputs,
--     evidence, applicability, checks, no package, no legal basis, precedence 0, and still `draft`. A rule an
--     operator approved, withdrew, replaced or otherwise changed is the operator's decision and is left alone.
--     The literals below are compared with `LEGACY_BOOTSTRAP_RULE` in `apps/api/src/bootstrap-rule.mjs` by a
--     unit test, so the two cannot drift apart.
--   * It is reversible. The previous state of every rule it retires is recorded in
--     `rule_bootstrap_retirements`; `docs/release/rollback/044_restore_bootstrap_rule.sql` restores it.
--   * It deletes nothing. Historical assessments, gaps and dossiers are not modified.
--
-- Expand-only: one new table, no existing column or constraint changed. An application image from before
-- this migration keeps running against the migrated schema; it will report that no rule is in force.
--
-- The audit event, and why this departs from migration 039
--
-- Migration 039 deliberately appended no audit event: `append_openppwr_audit_event` resolves its actor from a
-- presented credential, a migration presents none, and an invented actor is the caller-chosen-actor defect
-- migration 020 removed. That reasoning holds for the function and this migration does not call it.
--
-- The difference is what is being recorded. 039 removed rows that granted access; the record that it
-- happened is `openppwr_schema_migrations`. This migration changes what an assessment will decide for a
-- tenant, and an operator reading that tenant's audit history later must be able to see that the rule
-- stopped applying and why, in the same chain that records the assessments it governed. So it writes the
-- event directly, as the schema owner, using the two functions the chain is built from
-- (`openppwr_audit_chain_head`, `openppwr_audit_canonical_hash_v2`), with an actor that is not an identity
-- and says so: a fixed service-principal UUID derived from the string 'openppwr_migration_044' and the
-- payload field `servicePrincipal`. The same pattern `append_openppwr_audit_event` uses for the maintenance
-- principal. The chain verifier recomputes the hash with the same function, and the block at the end of this
-- file recomputes every event it wrote and fails the migration if one does not match.

BEGIN;

-- ---------------------------------------------------------------------------------------------------
-- 0. The authority this migration needs, stated rather than assumed (as in 039)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'migration 044 must be applied by a credential that can see every tenant''s rows: % can neither bypass row-level security nor is it a superuser, so the retirement below would silently affect nothing', current_user;
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 1. What was retired, so it can be undone
CREATE TABLE rule_bootstrap_retirements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  rule_id text NOT NULL,
  version text NOT NULL,
  previous_lifecycle_status text NOT NULL,
  retired_at timestamptz NOT NULL DEFAULT now(),
  migration text NOT NULL,
  audit_event_id uuid NOT NULL,
  -- Set by the rollback script and by nothing else; the runtime principal cannot write this table at all.
  restored_at timestamptz,
  PRIMARY KEY (tenant_id, rule_id, version)
);

ALTER TABLE rule_bootstrap_retirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE rule_bootstrap_retirements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON rule_bootstrap_retirements
  USING (tenant_id = openppwr_current_tenant())
  WITH CHECK (tenant_id = openppwr_current_tenant());

-- Read only: an operator can ask the API what was retired, nobody at runtime can rewrite the record.
GRANT SELECT ON rule_bootstrap_retirements TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------
-- 2. Retire the rule where it is still exactly what bootstrap wrote, and record it in the audit chain
DO $$
DECLARE
  r record;
  v_actor constant uuid := md5('openppwr_migration_044')::uuid;
  v_event uuid;
  v_previous text;
  v_hash text;
  v_occurred timestamptz;
  v_payload jsonb;
BEGIN
  -- Serialise with every audit append. The chain head is read below and an event is inserted after it; an append
  -- committing in between would leave two events with the same previous_hash and fork the tenant's chain. The
  -- append function takes this same global lock (migration 037), so the two cannot interleave.
  PERFORM pg_advisory_xact_lock(hashtext('openppwr-audit-chain'));

  FOR r IN
    SELECT tenant_id, rule_id, version, lifecycle_status
      FROM rule_versions
     WHERE rule_id = 'OPENPPWR-DEMO-RC'
       AND version = '1.0.0'
       AND lifecycle_status = 'draft'
       AND source_reference = 'Regulation (EU) 2025/40 demonstration subset; non-authoritative'
       AND publication_date = DATE '2025-02-28'
       AND effective_from = DATE '2025-01-01'
       AND effective_to IS NULL
       AND reviewer_status = 'requires_human_regulatory_review'
       AND required_inputs = '["recycledContentPct"]'::jsonb
       AND required_evidence = '["RECYCLED_CONTENT_DECLARATION"]'::jsonb
       AND applicability = '{"countries":[],"packagingTypes":["sales","grouped","reusable"]}'::jsonb
       AND checks = '[{"id":"minimum-recycled-content","input":"recycledContentPct","operator":"gte","value":30,"explanationKey":"assessment.recycled_content.minimum"}]'::jsonb
       AND explanation_keys = '["assessment.recycled_content.minimum"]'::jsonb
       AND precedence = 0
       AND legal_basis IS NULL
       AND package_id IS NULL
       AND package_version IS NULL
     ORDER BY tenant_id
       FOR UPDATE
  LOOP
    UPDATE rule_versions
       SET lifecycle_status = 'withdrawn'
     WHERE tenant_id = r.tenant_id AND rule_id = r.rule_id AND version = r.version;

    v_event := gen_random_uuid();
    v_occurred := now();
    v_previous := openppwr_audit_chain_head(r.tenant_id);
    v_payload := jsonb_build_object(
      'ruleId', r.rule_id,
      'version', r.version,
      'previousLifecycleStatus', r.lifecycle_status,
      'reason', 'bootstrap rule without basis in Regulation (EU) 2025/40 Article 7(1); retired unchanged-by-user',
      'migration', '044',
      'servicePrincipal', 'openppwr_migration');
    v_hash := openppwr_audit_canonical_hash_v2(
      v_event, r.tenant_id, v_actor, 'rule.retired_by_migration', 'rule_version', r.rule_id || '@' || r.version,
      v_payload, v_occurred, v_previous);

    INSERT INTO audit_events (tenant_id, event_id, actor_id, action, entity_type, entity_id,
                              payload, occurred_at, previous_hash, event_hash, hash_algorithm)
    VALUES (r.tenant_id, v_event, v_actor, 'rule.retired_by_migration', 'rule_version', r.rule_id || '@' || r.version,
            v_payload, v_occurred, v_previous, v_hash, 'sql-canonical-v2');

    INSERT INTO rule_bootstrap_retirements (tenant_id, rule_id, version, previous_lifecycle_status, retired_at, migration, audit_event_id)
    VALUES (r.tenant_id, r.rule_id, r.version, r.lifecycle_status, v_occurred, '044', v_event);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 3. Assertions: fail the migration rather than report a retirement that did not happen
DO $$
DECLARE
  v_problem text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = 'rule_bootstrap_retirements' AND relrowsecurity AND relforcerowsecurity) THEN
    v_problem := 'rule_bootstrap_retirements does not force row level security';
  ELSIF has_table_privilege('openppwr_app', 'rule_bootstrap_retirements', 'INSERT')
     OR has_table_privilege('openppwr_app', 'rule_bootstrap_retirements', 'UPDATE')
     OR has_table_privilege('openppwr_app', 'rule_bootstrap_retirements', 'DELETE') THEN
    v_problem := 'the runtime principal can rewrite the record of which rules were retired';
  ELSIF EXISTS (
    -- every retired rule really is withdrawn
    SELECT 1 FROM rule_bootstrap_retirements t
      JOIN rule_versions v ON v.tenant_id = t.tenant_id AND v.rule_id = t.rule_id AND v.version = t.version
     WHERE v.lifecycle_status <> 'withdrawn') THEN
    v_problem := 'a retired bootstrap rule is not withdrawn';
  ELSIF EXISTS (
    -- every retirement has its audit event, and the stored hash is the one the canonical function computes
    SELECT 1 FROM rule_bootstrap_retirements t
     WHERE NOT EXISTS (
       SELECT 1 FROM audit_events a
        WHERE a.tenant_id = t.tenant_id AND a.event_id = t.audit_event_id
          AND a.hash_algorithm = 'sql-canonical-v2'
          AND a.event_hash = openppwr_audit_canonical_hash_v2(
                a.event_id, a.tenant_id, a.actor_id, a.action, a.entity_type, a.entity_id,
                a.payload, a.occurred_at, a.previous_hash))) THEN
    v_problem := 'a retirement is not recorded in the audit chain with a hash the canonical function reproduces';
  ELSIF EXISTS (
    -- an unchanged bootstrap rule that is still in force would mean the retirement skipped a tenant
    SELECT 1 FROM rule_versions
     WHERE rule_id = 'OPENPPWR-DEMO-RC' AND version = '1.0.0' AND lifecycle_status = 'draft'
       AND source_reference = 'Regulation (EU) 2025/40 demonstration subset; non-authoritative'
       AND checks = '[{"id":"minimum-recycled-content","input":"recycledContentPct","operator":"gte","value":30,"explanationKey":"assessment.recycled_content.minimum"}]'::jsonb
       AND package_id IS NULL AND legal_basis IS NULL AND precedence = 0) THEN
    v_problem := 'an unchanged bootstrap rule is still in force after the retirement';
  END IF;

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem;
  END IF;
END $$;

COMMIT;
