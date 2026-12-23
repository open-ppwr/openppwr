-- Regulation (EU) 2025/40, read from the official text (Cellar, English).
--
-- Article 18(7): "Importers shall keep a copy of the EU declaration of conformity at the disposal of the market surveillance
-- authorities and ensure that the technical documentation referred to in Annex VII and required under or pursuant to Articles 5 to 11
-- can be made available to those authorities, upon request, as follows: (a) as regards single-use packaging: for 5 years from the date
-- the packaging was placed on the market; and (b) as regards reusable packaging: for 10 years from the date the packaging was placed
-- on the market."
-- importer_retention_records stores what the importer states: that it holds the copy, that it can make the documentation available,
-- and until when. The period is enforced here: retain_until is GENERATED from the placing date and the reusability, and the date the
-- importer states it keeps the records until cannot be earlier (CHECK). A shorter statement is refused, not recorded.
--
-- Article 22(1), point (b): "the identity of any economic operator to which they have supplied packaging or packaged products".
-- Whether the recorded recipients are ALL the recipients is a fact only the operator knows: chain_recipient_completeness_statements
-- stores that statement. No record means unknown, never complete.

BEGIN;

CREATE TABLE importer_retention_records (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  importer_operator_id uuid NOT NULL,
  operator_role text NOT NULL DEFAULT 'importer' CHECK (operator_role = 'importer'),
  reusability text NOT NULL CHECK (reusability IN ('single_use', 'reusable')),
  placed_on_market_on date NOT NULL CHECK (placed_on_market_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  declaration_copy_held boolean NOT NULL,
  documentation_access_ensured boolean NOT NULL,
  kept_until date NOT NULL CHECK (kept_until BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  retain_until date GENERATED ALWAYS AS (CASE reusability WHEN 'single_use' THEN (placed_on_market_on::timestamp + INTERVAL '5 years')::date ELSE (placed_on_market_on::timestamp + INTERVAL '10 years')::date END) STORED,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),

  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, importer_operator_id, operator_role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  CONSTRAINT importer_retention_records_period_kept CHECK (kept_until >= (CASE reusability WHEN 'single_use' THEN (placed_on_market_on::timestamp + INTERVAL '5 years')::date ELSE (placed_on_market_on::timestamp + INTERVAL '10 years')::date END)),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT importer_retention_records_identity UNIQUE (tenant_id, id, packaging_id, importer_operator_id),
  CONSTRAINT importer_retention_records_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, importer_operator_id) REFERENCES importer_retention_records (tenant_id, id, packaging_id, importer_operator_id),
  CONSTRAINT importer_retention_records_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX importer_retention_records_one_original ON importer_retention_records (tenant_id, packaging_id, importer_operator_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX importer_retention_records_supersedes_once ON importer_retention_records (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX importer_retention_records_by_packaging ON importer_retention_records (tenant_id, packaging_id, seq);

COMMENT ON TABLE importer_retention_records IS 'Article 18(7): the importer''s statement that it keeps a copy of the EU declaration of conformity at the disposal of the market surveillance authorities and ensures the Annex VII technical documentation can be made available, for 5 years (single-use) or 10 years (reusable) from the date the packaging was placed on the market.';
COMMENT ON COLUMN importer_retention_records.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN importer_retention_records.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN importer_retention_records.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN importer_retention_records.packaging_id IS 'Article 18(7): the "packaging" whose declaration copy and documentation the importer keeps.';
COMMENT ON COLUMN importer_retention_records.importer_operator_id IS 'Article 18(7): the "importer". Must hold the importer role (045).';
COMMENT ON COLUMN importer_retention_records.operator_role IS 'Not an Article item. Always importer; carries the composite foreign key that forces the party to hold that role.';
COMMENT ON COLUMN importer_retention_records.reusability IS 'Article 18(7), points (a) and (b): single_use = 5 years, reusable = 10 years from the date the packaging was placed on the market. Stated, never inferred.';
COMMENT ON COLUMN importer_retention_records.placed_on_market_on IS 'Article 18(7): "the date the packaging was placed on the market".';
COMMENT ON COLUMN importer_retention_records.declaration_copy_held IS 'Article 18(7): whether the importer "keep[s] a copy of the EU declaration of conformity at the disposal of the market surveillance authorities". false is a recorded statement that it does not.';
COMMENT ON COLUMN importer_retention_records.documentation_access_ensured IS 'Article 18(7): whether the importer ensures "that the technical documentation referred to in Annex VII ... can be made available to those authorities, upon request". false is a recorded statement that it does not.';
COMMENT ON COLUMN importer_retention_records.kept_until IS 'Article 18(7): the last day to which the importer states it keeps the copy and the access. The database refuses a date earlier than retain_until.';
COMMENT ON COLUMN importer_retention_records.retain_until IS 'Article 18(7): placed_on_market_on plus 5 years (single_use) or 10 years (reusable). Generated; an explicit value is refused.';
COMMENT ON COLUMN importer_retention_records.stated_on IS 'Not an Article item. The day the importer stated the retention.';
COMMENT ON COLUMN importer_retention_records.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN importer_retention_records.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same packaging and importer. NULL for an original record.';
COMMENT ON COLUMN importer_retention_records.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN importer_retention_records.created_at IS 'Not an Article item. When the row was recorded.';

CREATE TABLE chain_recipient_completeness_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  operator_id uuid NOT NULL,
  recipients_complete boolean NOT NULL,
  basis_description text CHECK (basis_description IS NULL OR length(btrim(basis_description)) BETWEEN 1 AND 2000),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),

  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT chain_recipient_completeness_statements_identity UNIQUE (tenant_id, id, packaging_id, operator_id),
  CONSTRAINT chain_recipient_completeness_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, operator_id) REFERENCES chain_recipient_completeness_statements (tenant_id, id, packaging_id, operator_id),
  CONSTRAINT chain_recipient_completeness_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX chain_recipient_completeness_statements_one_original ON chain_recipient_completeness_statements (tenant_id, packaging_id, operator_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX chain_recipient_completeness_statements_supersedes_once ON chain_recipient_completeness_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX chain_recipient_completeness_statements_by_packaging ON chain_recipient_completeness_statements (tenant_id, packaging_id, seq);

COMMENT ON TABLE chain_recipient_completeness_statements IS 'Article 22(1), point (b): the operator''s statement whether the recipients recorded in the chain of custody are all the economic operators to which it supplied the packaging. A person states it; no record means the question is open.';
COMMENT ON COLUMN chain_recipient_completeness_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN chain_recipient_completeness_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN chain_recipient_completeness_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN chain_recipient_completeness_statements.packaging_id IS 'Article 22(1)(b): the "packaging" that was supplied.';
COMMENT ON COLUMN chain_recipient_completeness_statements.operator_id IS 'Article 22(1): the economic operator that supplied the packaging and states which recipients it can name.';
COMMENT ON COLUMN chain_recipient_completeness_statements.recipients_complete IS 'Article 22(1)(b): true = the recorded recipients are all "economic operator[s] to which they have supplied" the packaging; false = at least one is not recorded.';
COMMENT ON COLUMN chain_recipient_completeness_statements.basis_description IS 'Not an Article item. How the operator knows (an invoice review, a delivery register). Free text.';
COMMENT ON COLUMN chain_recipient_completeness_statements.stated_on IS 'Not an Article item. The day the operator stated it.';
COMMENT ON COLUMN chain_recipient_completeness_statements.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN chain_recipient_completeness_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same packaging and operator. NULL for an original record.';
COMMENT ON COLUMN chain_recipient_completeness_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN chain_recipient_completeness_statements.created_at IS 'Not an Article item. When the row was recorded.';

-- Row-level security, grants, the standing-rows view and audit actions: the same statements as on every append-only register.
DO $rls$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['importer_retention_records', 'chain_recipient_completeness_statements']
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
  ('packaging.importer_retention_recorded', 'openppwr_app'),
  ('packaging.importer_retention_corrected', 'openppwr_app'),
  ('packaging.recipient_completeness_recorded', 'openppwr_app'),
  ('packaging.recipient_completeness_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- Assertions: the migration proves the protection is in place instead of assuming that writing it was enough.
DO $assert$
DECLARE
  v_table text;
  v_flags record;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['importer_retention_records', 'chain_recipient_completeness_statements']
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
