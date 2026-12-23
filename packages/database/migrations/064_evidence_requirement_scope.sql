-- SPDX-License-Identifier: Apache-2.0
-- 064 — an evidence requirement is identified by its supplier as well as by packaging, type, rule and version
--
-- Until now the unique key of `evidence_requirements` was (packaging, evidence type, rule, rule version). It had room
-- for one supplier per packaging and type, which is the packaging's own supplier. Article 16 asks every supplier of a
-- component for information, and a packaging can hold components of several suppliers, so a requirement for the
-- second supplier could not be stored and the second supplier could never upload the file the rule asks for.
--
-- The key now includes `supplier_id`. Nothing is removed and no row changes: every existing row satisfies the wider
-- key, because it satisfied the narrower one. Reconciliation (`apps/api/src/evidence-requirements-service.mjs`) relies on
-- it and inserts with ON CONFLICT DO NOTHING, so it can be run again without producing a duplicate.
--
-- Expand-only. `openppwr_app` keeps SELECT, INSERT and UPDATE on the table as before; no grant changes here.

BEGIN;

DO $swap$
DECLARE
  v_name text;
BEGIN
  SELECT c.conname INTO v_name
    FROM pg_constraint c
   WHERE c.conrelid = 'evidence_requirements'::regclass
     AND c.contype = 'u'
     AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
            FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey))
         = ARRAY['evidence_type', 'packaging_id', 'rule_id', 'rule_version', 'tenant_id'];
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'migration 064: the unique key of evidence_requirements was not found';
  END IF;
  EXECUTE format('ALTER TABLE evidence_requirements DROP CONSTRAINT %I', v_name);
END
$swap$;

ALTER TABLE evidence_requirements
  ADD CONSTRAINT evidence_requirements_scope_key UNIQUE (tenant_id, packaging_id, supplier_id, evidence_type, rule_id, rule_version);

COMMENT ON CONSTRAINT evidence_requirements_scope_key ON evidence_requirements IS 'One requirement per packaging, supplier, evidence type, rule and rule version. Article 16 raises one per supplier of a component, so the supplier is part of the key.';

DO $assert$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'evidence_requirements_scope_key' AND conrelid = 'evidence_requirements'::regclass AND contype = 'u') THEN
    RAISE EXCEPTION 'migration 064: the widened unique key is missing';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'evidence_requirements'::regclass AND contype = 'u') <> 1 THEN
    RAISE EXCEPTION 'migration 064: evidence_requirements must carry exactly one unique key besides the primary key';
  END IF;
  IF NOT has_table_privilege('openppwr_app', 'evidence_requirements', 'INSERT') THEN
    RAISE EXCEPTION 'migration 064: openppwr_app can no longer insert requirements';
  END IF;
END
$assert$;

COMMIT;
