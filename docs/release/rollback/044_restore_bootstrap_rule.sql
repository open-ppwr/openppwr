-- SPDX-License-Identifier: Apache-2.0
-- Rollback for migration 044: put back into force the bootstrap rule that 044 retired.
--
-- Not a migration: it lives outside `packages/database/migrations/` so the migration runner never applies it.
-- Run it by hand, as the schema owner or a superuser, after deciding that the 30 % legacy rule must apply
-- again (the rule has no basis in Regulation (EU) 2025/40 Article 7(1); see docs/release/UPGRADE_NOTES_1.1.1.md).
--
--   psql "$OPENPPWR_MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/release/rollback/044_restore_bootstrap_rule.sql
--
-- It restores only what 044 recorded in `rule_bootstrap_retirements`, only where the rule is still
-- `withdrawn`, and writes one audit event per restoration. Nothing else is touched. The table stays (expand-only).
BEGIN;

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
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'rollback of 044 must run as a credential that can see every tenant''s rows';
  END IF;

  -- Same global lock the audit append function takes (migration 037): no append can interleave with the
  -- read of the chain head and the insert below.
  PERFORM pg_advisory_xact_lock(hashtext('openppwr-audit-chain'));

  FOR r IN
    SELECT t.tenant_id, t.rule_id, t.version, t.previous_lifecycle_status
      FROM rule_bootstrap_retirements t
      JOIN rule_versions v ON v.tenant_id = t.tenant_id AND v.rule_id = t.rule_id AND v.version = t.version
     WHERE t.restored_at IS NULL AND v.lifecycle_status = 'withdrawn'
     ORDER BY t.tenant_id
       FOR UPDATE OF t
  LOOP
    UPDATE rule_versions SET lifecycle_status = r.previous_lifecycle_status
     WHERE tenant_id = r.tenant_id AND rule_id = r.rule_id AND version = r.version;

    v_event := gen_random_uuid();
    v_occurred := now();
    v_previous := openppwr_audit_chain_head(r.tenant_id);
    v_payload := jsonb_build_object('ruleId', r.rule_id, 'version', r.version,
      'restoredLifecycleStatus', r.previous_lifecycle_status, 'migration', '044', 'servicePrincipal', 'openppwr_migration');
    v_hash := openppwr_audit_canonical_hash_v2(v_event, r.tenant_id, v_actor, 'rule.restored_by_rollback', 'rule_version',
      r.rule_id || '@' || r.version, v_payload, v_occurred, v_previous);
    INSERT INTO audit_events (tenant_id, event_id, actor_id, action, entity_type, entity_id,
                              payload, occurred_at, previous_hash, event_hash, hash_algorithm)
    VALUES (r.tenant_id, v_event, v_actor, 'rule.restored_by_rollback', 'rule_version', r.rule_id || '@' || r.version,
            v_payload, v_occurred, v_previous, v_hash, 'sql-canonical-v2');
    UPDATE rule_bootstrap_retirements SET restored_at = v_occurred
     WHERE tenant_id = r.tenant_id AND rule_id = r.rule_id AND version = r.version;
  END LOOP;
END $$;

COMMIT;
