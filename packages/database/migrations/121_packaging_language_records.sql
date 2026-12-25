-- SPDX-License-Identifier: Apache-2.0
-- 121 - Articles 16(1) and 39(2): languages as data. Which languages the manufacturer understands, which a Member State requires, and in which the
-- information of a supplier, the technical documentation and the EU declaration of conformity are drawn up.

BEGIN;

CREATE TABLE packaging_language_records (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  record_kind text NOT NULL CHECK (record_kind IN ('understood_by_manufacturer', 'required_by_member_state', 'supplier_information', 'technical_documentation', 'declaration_of_conformity')),
  language_code text NOT NULL CHECK (language_code ~ '^[a-z]{2}$'),
  country_code text CHECK (country_code ~ '^[A-Z]{2}$'),
  supplier_id text,
  applies boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers (tenant_id, id),
  CONSTRAINT packaging_language_records_country CHECK ((record_kind = 'required_by_member_state') = (country_code IS NOT NULL)),
  CONSTRAINT packaging_language_records_supplier CHECK ((record_kind = 'supplier_information') = (supplier_id IS NOT NULL)),
  CONSTRAINT packaging_language_records_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT packaging_language_records_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES packaging_language_records (tenant_id, id, packaging_id),
  CONSTRAINT packaging_language_records_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX packaging_language_records_one_original ON packaging_language_records (tenant_id, packaging_id, record_kind, language_code, country_code, supplier_id) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX packaging_language_records_supersedes_once ON packaging_language_records (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX packaging_language_records_by_packaging ON packaging_language_records (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_language_records IS 'Articles 16(1) and 39(2): one statement about one language of one packaging. A language that no longer applies is corrected with applies false. Append-only.';
COMMENT ON COLUMN packaging_language_records.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_language_records.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_language_records.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_language_records.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN packaging_language_records.record_kind IS 'Article 16(1): understood by the manufacturer, or a language of the information of a supplier or of the technical documentation. Article 39(2): required by a Member State, or a language of the EU declaration of conformity.';
COMMENT ON COLUMN packaging_language_records.language_code IS 'Articles 16(1) and 39(2): the language, as an ISO 639-1 code.';
COMMENT ON COLUMN packaging_language_records.country_code IS 'Article 39(2): the Member State that requires the language; only for required_by_member_state.';
COMMENT ON COLUMN packaging_language_records.supplier_id IS 'Article 16(1): the supplier whose information is in the language; only for supplier_information.';
COMMENT ON COLUMN packaging_language_records.applies IS 'Not an Article item. True when the statement holds; false withdraws it.';
COMMENT ON COLUMN packaging_language_records.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN packaging_language_records.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same packaging. NULL for an original record.';
COMMENT ON COLUMN packaging_language_records.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_language_records.created_at IS 'Not an Article item. When the row was recorded.';

CREATE VIEW packaging_language_records_current WITH (security_invoker = true) AS
  SELECT r.* FROM packaging_language_records r
   WHERE NOT EXISTS (SELECT 1 FROM packaging_language_records s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

ALTER TABLE packaging_language_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_language_records FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_language_records USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
-- The assessor and the verifier read the register only inside a job of the tenant, as every other input of an assessment (114, 115).
CREATE POLICY assessor_reads_need_job ON packaging_language_records AS RESTRICTIVE FOR SELECT TO openppwr_assessor USING (tenant_id = (SELECT openppwr_assessor_job_tenant()));
CREATE POLICY verifier_reads_need_job ON packaging_language_records AS RESTRICTIVE FOR SELECT TO openppwr_verifier USING (tenant_id = (SELECT openppwr_verifier_job_tenant()));
CREATE TRIGGER track_assessment_input_change AFTER INSERT OR UPDATE OR DELETE ON packaging_language_records FOR EACH ROW EXECUTE FUNCTION track_assessment_input_change();
REVOKE ALL ON packaging_language_records, packaging_language_records_current FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_language_records TO openppwr_app;
GRANT SELECT ON packaging_language_records_current TO openppwr_app;
GRANT SELECT ON packaging_language_records, packaging_language_records_current TO openppwr_assessor, openppwr_verifier;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.language_record_recorded', 'openppwr_app'),
  ('packaging.language_record_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_flags record;
BEGIN
  SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = 'packaging_language_records'::regclass;
  IF NOT v_flags.enabled OR NOT v_flags.forced THEN RAISE EXCEPTION 'row-level security is not enabled and forced on packaging_language_records'; END IF;
  IF has_table_privilege('openppwr_app', 'packaging_language_records', 'UPDATE') OR has_table_privilege('openppwr_app', 'packaging_language_records', 'DELETE')
     OR has_table_privilege('openppwr_app', 'packaging_language_records', 'TRUNCATE') THEN RAISE EXCEPTION 'openppwr_app must not change packaging_language_records: the records are append-only'; END IF;
  IF has_table_privilege('openppwr_assessor', 'packaging_language_records', 'INSERT') OR has_table_privilege('openppwr_verifier', 'packaging_language_records', 'INSERT') THEN
     RAISE EXCEPTION 'the assessor and the verifier must not write packaging_language_records'; END IF;
  IF has_table_privilege('public', 'packaging_language_records', 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read packaging_language_records'; END IF;
END
$assert$;

COMMIT;
