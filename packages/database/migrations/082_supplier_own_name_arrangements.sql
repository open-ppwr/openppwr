-- Regulation (EU) 2025/40, Article 15(12), read from the official text (Cellar, English):
--   "Where the natural or legal person that has the packaging designed or manufactured under its own name or trademark falls within
--    the definition of micro-enterprise set out in Recommendation 2003/361/EC as applicable on 11 February 2025, and the natural or
--    legal person that supplies the packaging to the natural or legal person that has the packaging designed or manufactured under
--    its own name or trademark is located in the Union, the natural or legal person that supplies the packaging shall be considered
--    to be the manufacturer for the purposes of this Article."
-- Modelled on Article 21 (migration 057): the register stores who stands on each side of the arrangement; the micro-enterprise status
-- is the operator's own statement (operator_micro_enterprise_statements) and the seat of the supplier is the country of its operator
-- record. Nothing here concludes that anybody "is considered to be the manufacturer"; the rule package draws that consequence.
--
-- Divergence recorded for the legal review: Article 3(1), point (13)(b) says the supplier is the manufacturer where it is "located in
-- the same Member State", Article 15(12) says "located in the Union". The product models each provision as written and does not decide
-- which one governs (K1_RULE_PACK.md, legal questions).

BEGIN;

CREATE TABLE packaging_own_name_arrangements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  brand_owner_operator_id uuid NOT NULL,
  supplier_operator_id uuid NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),

  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, brand_owner_operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_operator_id) REFERENCES economic_operators (tenant_id, id),
  CONSTRAINT packaging_own_name_arrangements_two_parties CHECK (brand_owner_operator_id <> supplier_operator_id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT packaging_own_name_arrangements_identity UNIQUE (tenant_id, id, packaging_id, brand_owner_operator_id),
  CONSTRAINT packaging_own_name_arrangements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, brand_owner_operator_id) REFERENCES packaging_own_name_arrangements (tenant_id, id, packaging_id, brand_owner_operator_id),
  CONSTRAINT packaging_own_name_arrangements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_own_name_arrangements_one_original ON packaging_own_name_arrangements (tenant_id, packaging_id, brand_owner_operator_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_own_name_arrangements_supersedes_once ON packaging_own_name_arrangements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_own_name_arrangements_by_packaging ON packaging_own_name_arrangements (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_own_name_arrangements IS 'Article 15(12): the person that has the packaging designed or manufactured under its own name or trademark (brand_owner_operator_id) and the person that supplies the packaging to it (supplier_operator_id), as stated by an operator. The statement is stored, never concluded from.';
COMMENT ON COLUMN packaging_own_name_arrangements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_own_name_arrangements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_own_name_arrangements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_own_name_arrangements.packaging_id IS 'Article 15(12): the "packaging" that is supplied and designed or manufactured under the own name or trademark.';
COMMENT ON COLUMN packaging_own_name_arrangements.brand_owner_operator_id IS 'Article 15(12): "the natural or legal person that has the packaging designed or manufactured under its own name or trademark". Its micro-enterprise status is read from operator_micro_enterprise_statements.';
COMMENT ON COLUMN packaging_own_name_arrangements.supplier_operator_id IS 'Article 15(12): "the natural or legal person that supplies the packaging" to the brand owner. Its seat is the country of its economic operator record.';
COMMENT ON COLUMN packaging_own_name_arrangements.stated_on IS 'Not an Article item. The day the operator stated the arrangement.';
COMMENT ON COLUMN packaging_own_name_arrangements.evidence_id IS 'Not an Article item. The stored file that documents the arrangement; set to NULL when that file is deleted.';
COMMENT ON COLUMN packaging_own_name_arrangements.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same packaging and brand owner. NULL for an original record.';
COMMENT ON COLUMN packaging_own_name_arrangements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_own_name_arrangements.created_at IS 'Not an Article item. When the row was recorded.';

-- Row-level security, grants, the standing-rows view and audit actions: the same statements as on every append-only register.
DO $rls$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_own_name_arrangements']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
    EXECUTE format('CREATE VIEW %I WITH (security_invoker = true) AS SELECT r.* FROM %I r WHERE NOT EXISTS (SELECT 1 FROM %I s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id)', v_table || '_current', v_table, v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table || '_current');
    EXECUTE format('GRANT SELECT ON %I TO openppwr_app', v_table || '_current');
  END LOOP;
END
$rls$;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.own_name_arrangement_recorded', 'openppwr_app'),
  ('packaging.own_name_arrangement_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- Assertions: the migration proves the protection is in place instead of assuming that writing it was enough.
DO $assert$
DECLARE
  v_table text;
  v_flags record;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_own_name_arrangements']
  LOOP
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = v_table::regclass;
    IF NOT v_flags.enabled OR NOT v_flags.forced THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') THEN
      RAISE EXCEPTION '% is append-only: the application role must not hold UPDATE or DELETE', v_table;
    END IF;
  END LOOP;
END;
$assert$;

COMMIT;
