-- SPDX-License-Identifier: Apache-2.0
-- 127 - Article 7(1), 7(3) and 7(9): where and how the post-consumer plastic waste of a component was recycled.
--
-- Text read from the official source (publications.europa.eu/resource/celex/32025R0040). The tables hold what a person states. No rule reads them,
-- no threshold and no method of an act that is not adopted is applied to them, and the assessor and the verifier have no privilege on them.
-- Append-only: a correction is a new row that names the row it replaces; openppwr_app holds SELECT and INSERT only.

BEGIN;

CREATE TABLE packaging_recycling_process_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  component_id text NOT NULL,
  post_consumer boolean,
  installation_name text CHECK (installation_name IS NULL OR length(btrim(installation_name)) BETWEEN 1 AND 300),
  installation_reference text CHECK (installation_reference IS NULL OR length(btrim(installation_reference)) BETWEEN 1 AND 128),
  installation_country text CHECK (installation_country IS NULL OR installation_country ~ '^[A-Z]{2}$'),
  industrial_emissions_directive_applies boolean,
  third_country_emission_rules_equivalent boolean,
  collection_standard_equivalent boolean,
  recycling_technology text CHECK (recycling_technology IS NULL OR length(btrim(recycling_technology)) BETWEEN 1 AND 500),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, component_id) REFERENCES components (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT recycling_process_statements_ied_in_union CHECK (industrial_emissions_directive_applies IS NULL OR installation_country IN ('AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE')),
  CONSTRAINT recycling_process_statements_third_country CHECK (third_country_emission_rules_equivalent IS NULL OR installation_country NOT IN ('AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE')),
  CONSTRAINT recycling_process_statements_identity UNIQUE (tenant_id, id, packaging_id, component_id),
  CONSTRAINT recycling_process_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, component_id) REFERENCES packaging_recycling_process_statements (tenant_id, id, packaging_id, component_id),
  CONSTRAINT recycling_process_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX recycling_process_statements_one_original ON packaging_recycling_process_statements (tenant_id, packaging_id, component_id) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX recycling_process_statements_supersedes_once ON packaging_recycling_process_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX recycling_process_statements_by_subject ON packaging_recycling_process_statements (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_recycling_process_statements IS 'Article 7(3) and 7(9): the installation, the technology and the statements about equivalence behind the recycled content of one component of a packaging. The countries are in recycled_content_origin_statements. The sustainability criteria (7(9)) and the method of equivalence (7(10)) are for acts that are not adopted; nothing is judged. Append-only.';
COMMENT ON COLUMN packaging_recycling_process_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_recycling_process_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_recycling_process_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_recycling_process_statements.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN packaging_recycling_process_statements.component_id IS 'Article 7(1): the plastic component of the packaging the statement is about.';
COMMENT ON COLUMN packaging_recycling_process_statements.post_consumer IS 'Article 7(1): whether the recycled content is recovered from post-consumer plastic waste.';
COMMENT ON COLUMN packaging_recycling_process_statements.installation_name IS 'Article 7(3)(b): the name of the installation that recycled the waste.';
COMMENT ON COLUMN packaging_recycling_process_statements.installation_reference IS 'Article 7(3)(b): a permit or other reference of the installation.';
COMMENT ON COLUMN packaging_recycling_process_statements.installation_country IS 'Article 7(3)(b): the country of the installation (ISO 3166-1 alpha-2).';
COMMENT ON COLUMN packaging_recycling_process_statements.industrial_emissions_directive_applies IS 'Article 7(3)(b): whether Directive 2010/75/EU applies to the installation located within the Union.';
COMMENT ON COLUMN packaging_recycling_process_statements.third_country_emission_rules_equivalent IS 'Article 7(3)(b): whether the emission rules applying to an installation in a third country are equivalent, as the operator states it.';
COMMENT ON COLUMN packaging_recycling_process_statements.collection_standard_equivalent IS 'Article 7(3)(a): for waste collected in a third country, whether the standard of separate collection is equivalent, as the operator states it.';
COMMENT ON COLUMN packaging_recycling_process_statements.recycling_technology IS 'Article 7(9): the recycling technology used.';
COMMENT ON COLUMN packaging_recycling_process_statements.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN packaging_recycling_process_statements.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN packaging_recycling_process_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN packaging_recycling_process_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_recycling_process_statements.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE packaging_recycling_process_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_recycling_process_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_recycling_process_statements USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON packaging_recycling_process_statements FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_recycling_process_statements TO openppwr_app;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.recycling_process_recorded', 'openppwr_app'),
  ('packaging.recycling_process_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_recycling_process_statements'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = v_table::regclass) THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') THEN
      RAISE EXCEPTION 'openppwr_app must not change %: the records are append-only', v_table; END IF;
    IF has_table_privilege('openppwr_assessor', v_table, 'SELECT') OR has_table_privilege('openppwr_verifier', v_table, 'SELECT') THEN RAISE EXCEPTION 'no rule reads %; the assessor and the verifier must not', v_table; END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read %', v_table; END IF;
  END LOOP;
END
$assert$;

COMMIT;
