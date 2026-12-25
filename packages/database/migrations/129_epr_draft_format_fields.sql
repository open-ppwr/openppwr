-- SPDX-License-Identifier: Apache-2.0
-- 129 - Article 44: fields of the PUBLISHED DRAFT of the implementing act of Article 44(14) (Ares(2026)7688068 of 6 August 2026, not adopted), and the kind of a notification of Article 44(12).
--
-- Text read from the official source (publications.europa.eu/resource/celex/32025R0040). The tables hold what a person states. No rule reads them,
-- no threshold and no method of an act that is not adopted is applied to them, and the assessor and the verifier have no privilege on them.
-- Append-only: a correction is a new row that names the row it replaces; openppwr_app holds SELECT and INSERT only.

BEGIN;

CREATE TABLE producer_draft_particulars (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  person_type text CHECK (person_type IS NULL OR person_type IN ('legal_person', 'natural_person')),
  first_name text CHECK (first_name IS NULL OR length(btrim(first_name)) BETWEEN 1 AND 120),
  last_name text CHECK (last_name IS NULL OR length(btrim(last_name)) BETWEEN 1 AND 120),
  street_name text CHECK (street_name IS NULL OR length(btrim(street_name)) BETWEEN 1 AND 200),
  street_number text CHECK (street_number IS NULL OR length(btrim(street_number)) BETWEEN 1 AND 32),
  province text CHECK (province IS NULL OR length(btrim(province)) BETWEEN 1 AND 120),
  other_identification text CHECK (other_identification IS NULL OR length(btrim(other_identification)) BETWEEN 1 AND 128),
  contact_person_first_name text CHECK (contact_person_first_name IS NULL OR length(btrim(contact_person_first_name)) BETWEEN 1 AND 120),
  contact_person_last_name text CHECK (contact_person_last_name IS NULL OR length(btrim(contact_person_last_name)) BETWEEN 1 AND 120),
  contact_person_phone text CHECK (contact_person_phone IS NULL OR length(btrim(contact_person_phone)) BETWEEN 1 AND 64),
  contact_person_email text CHECK (contact_person_email IS NULL OR (length(contact_person_email) <= 254 AND contact_person_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  contact_person_street_name text CHECK (contact_person_street_name IS NULL OR length(btrim(contact_person_street_name)) BETWEEN 1 AND 200),
  contact_person_street_number text CHECK (contact_person_street_number IS NULL OR length(btrim(contact_person_street_number)) BETWEEN 1 AND 32),
  contact_person_postal_code text CHECK (contact_person_postal_code IS NULL OR length(btrim(contact_person_postal_code)) BETWEEN 1 AND 32),
  contact_person_city text CHECK (contact_person_city IS NULL OR length(btrim(contact_person_city)) BETWEEN 1 AND 120),
  contact_person_country text CHECK (contact_person_country IS NULL OR contact_person_country ~ '^[A-Z]{2}$'),
  waste_management_system text CHECK (waste_management_system IS NULL OR length(btrim(waste_management_system)) BETWEEN 1 AND 200),
  draft_reference text NOT NULL DEFAULT 'Ares(2026)7688068' CHECK (draft_reference = 'Ares(2026)7688068'),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT producer_draft_particulars_natural_names CHECK (person_type IS NOT DISTINCT FROM 'natural_person' OR (first_name IS NULL AND last_name IS NULL)),
  CONSTRAINT producer_draft_particulars_identity UNIQUE (tenant_id, id, operator_id, country_code),
  CONSTRAINT producer_draft_particulars_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code) REFERENCES producer_draft_particulars (tenant_id, id, operator_id, country_code),
  CONSTRAINT producer_draft_particulars_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX producer_draft_particulars_one_original ON producer_draft_particulars (tenant_id, operator_id, country_code) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX producer_draft_particulars_supersedes_once ON producer_draft_particulars (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX producer_draft_particulars_by_subject ON producer_draft_particulars (tenant_id, operator_id, seq);

COMMENT ON TABLE producer_draft_particulars IS 'DRAFT, MAY CHANGE. Fields of Annex I of the draft implementing act of Article 44(14) that the product does not hold elsewhere, per operator and Member State. The draft is not adopted; no rule reads them. Append-only.';
COMMENT ON COLUMN producer_draft_particulars.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN producer_draft_particulars.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN producer_draft_particulars.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN producer_draft_particulars.operator_id IS 'DRAFT, MAY CHANGE. Draft Annex I: the producer or the authorised representative.';
COMMENT ON COLUMN producer_draft_particulars.country_code IS 'DRAFT, MAY CHANGE. The Member State of the register.';
COMMENT ON COLUMN producer_draft_particulars.person_type IS 'DRAFT, MAY CHANGE. Annex I Part A and D: legal or natural person.';
COMMENT ON COLUMN producer_draft_particulars.first_name IS 'DRAFT, MAY CHANGE. Annex I: first name of a natural person.';
COMMENT ON COLUMN producer_draft_particulars.last_name IS 'DRAFT, MAY CHANGE. Annex I: last name of a natural person.';
COMMENT ON COLUMN producer_draft_particulars.street_name IS 'DRAFT, MAY CHANGE. Annex I: street name of the legal address.';
COMMENT ON COLUMN producer_draft_particulars.street_number IS 'DRAFT, MAY CHANGE. Annex I: street number of the legal address.';
COMMENT ON COLUMN producer_draft_particulars.province IS 'DRAFT, MAY CHANGE. Annex I Part A: province.';
COMMENT ON COLUMN producer_draft_particulars.other_identification IS 'DRAFT, MAY CHANGE. Annex I Part A: other identification of a producer established in a third country.';
COMMENT ON COLUMN producer_draft_particulars.contact_person_first_name IS 'DRAFT, MAY CHANGE. Annex I: contact person, first name.';
COMMENT ON COLUMN producer_draft_particulars.contact_person_last_name IS 'DRAFT, MAY CHANGE. Annex I: contact person, last name.';
COMMENT ON COLUMN producer_draft_particulars.contact_person_phone IS 'DRAFT, MAY CHANGE. Annex I: contact person, business phone.';
COMMENT ON COLUMN producer_draft_particulars.contact_person_email IS 'DRAFT, MAY CHANGE. Annex I: contact person, business e-mail address.';
COMMENT ON COLUMN producer_draft_particulars.contact_person_street_name IS 'DRAFT, MAY CHANGE. Annex I: contact person, street name.';
COMMENT ON COLUMN producer_draft_particulars.contact_person_street_number IS 'DRAFT, MAY CHANGE. Annex I: contact person, street number.';
COMMENT ON COLUMN producer_draft_particulars.contact_person_postal_code IS 'DRAFT, MAY CHANGE. Annex I: contact person, postal code.';
COMMENT ON COLUMN producer_draft_particulars.contact_person_city IS 'DRAFT, MAY CHANGE. Annex I: contact person, city.';
COMMENT ON COLUMN producer_draft_particulars.contact_person_country IS 'DRAFT, MAY CHANGE. Annex I: contact person, country.';
COMMENT ON COLUMN producer_draft_particulars.waste_management_system IS 'DRAFT, MAY CHANGE. Annex I Part B and Annex II: identification of the separate system for management of packaging waste.';
COMMENT ON COLUMN producer_draft_particulars.draft_reference IS 'DRAFT, MAY CHANGE. The published draft of the implementing act of Article 44(14) the field was taken from; it is not adopted.';
COMMENT ON COLUMN producer_draft_particulars.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN producer_draft_particulars.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN producer_draft_particulars.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN producer_draft_particulars.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE producer_draft_particulars ENABLE ROW LEVEL SECURITY;
ALTER TABLE producer_draft_particulars FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON producer_draft_particulars USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON producer_draft_particulars FROM PUBLIC;
GRANT SELECT, INSERT ON producer_draft_particulars TO openppwr_app;

CREATE TABLE packaging_draft_report_categories (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  component_id text,
  category_code text NOT NULL CHECK (category_code IN ('4.1', '5.1', '10.1', '12.1', '14.1', '15.1', '23')),
  draft_reference text NOT NULL DEFAULT 'Ares(2026)7688068' CHECK (draft_reference = 'Ares(2026)7688068'),
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, component_id) REFERENCES components (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT draft_report_categories_identity UNIQUE (tenant_id, id, packaging_id, component_id),
  CONSTRAINT draft_report_categories_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, component_id) REFERENCES packaging_draft_report_categories (tenant_id, id, packaging_id, component_id),
  CONSTRAINT draft_report_categories_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX draft_report_categories_one_original ON packaging_draft_report_categories (tenant_id, packaging_id, component_id) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX draft_report_categories_supersedes_once ON packaging_draft_report_categories (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX draft_report_categories_by_subject ON packaging_draft_report_categories (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_draft_report_categories IS 'DRAFT, MAY CHANGE. Annex II of the draft implementing act of Article 44(14): the reporting categories the draft adds to those of Table 1 of Annex II (single-use beverage containers and other materials), per packaging or separate component. The draft is not adopted; no statement is computed from them. Append-only.';
COMMENT ON COLUMN packaging_draft_report_categories.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_draft_report_categories.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_draft_report_categories.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_draft_report_categories.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN packaging_draft_report_categories.component_id IS 'DRAFT, MAY CHANGE. Draft Article 2(3): the separate component reported on its own; NULL = the packaging unit.';
COMMENT ON COLUMN packaging_draft_report_categories.category_code IS 'DRAFT, MAY CHANGE. Annex II Part A: the category number of the draft.';
COMMENT ON COLUMN packaging_draft_report_categories.draft_reference IS 'DRAFT, MAY CHANGE. The published draft of the implementing act of Article 44(14) the field was taken from; it is not adopted.';
COMMENT ON COLUMN packaging_draft_report_categories.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN packaging_draft_report_categories.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN packaging_draft_report_categories.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_draft_report_categories.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE packaging_draft_report_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_draft_report_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_draft_report_categories USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON packaging_draft_report_categories FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_draft_report_categories TO openppwr_app;
ALTER TABLE epr_registration_change_notifications ADD COLUMN notification_kind text CHECK (notification_kind IS NULL OR notification_kind IN ('changed_information', 'permanent_cessation'));
COMMENT ON COLUMN epr_registration_change_notifications.notification_kind IS 'Article 44(12): a change to the information of the registration, or the permanent cessation of making available for the first time. NULL = not stated.';


INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('operator.producer_draft_particulars_recorded', 'openppwr_app'),
  ('operator.producer_draft_particulars_corrected', 'openppwr_app'),
  ('packaging.draft_report_category_recorded', 'openppwr_app'),
  ('packaging.draft_report_category_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['producer_draft_particulars', 'packaging_draft_report_categories'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = v_table::regclass) THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') THEN
      RAISE EXCEPTION 'openppwr_app must not change %: the records are append-only', v_table; END IF;
    IF has_table_privilege('openppwr_assessor', v_table, 'SELECT') OR has_table_privilege('openppwr_verifier', v_table, 'SELECT') THEN RAISE EXCEPTION 'no rule reads %; the assessor and the verifier must not', v_table; END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read %', v_table; END IF;
  END LOOP;
END
$assert$;

COMMIT;
