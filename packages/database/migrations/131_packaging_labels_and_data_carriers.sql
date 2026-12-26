-- SPDX-License-Identifier: Apache-2.0
-- 131 - Article 12(1), 12(2), 12(4) and 12(5): facts about the labels and data carriers of a packaging that the text states without the implementing act.
-- Text read from the official source (publications.europa.eu/resource/celex/32025R0040). The tables hold what a person states. No rule reads them,
-- no threshold is applied to them, and the assessor and the verifier have no privilege on them.
-- Append-only: a correction is a new row that names the row it replaces; openppwr_app holds SELECT and INSERT only.

BEGIN;

CREATE TABLE packaging_label_statements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  label_kind text NOT NULL CHECK (label_kind IN ('material_composition', 'reusable', 'recycled_content_share', 'biobased_plastic_share')),
  present boolean NOT NULL,
  placement text CHECK (placement IN ('packaging', 'grouped_packaging', 'single_readable_code')),
  placement_reason text CHECK (placement_reason IS NULL OR length(btrim(placement_reason)) BETWEEN 1 AND 1000),
  visibly_legibly_firmly boolean,
  available_before_online_purchase boolean,
  language_codes text CHECK (language_codes IS NULL OR language_codes ~ '^[a-z]{2}(,[a-z]{2}){0,29}$'),
  distinguished_at_point_of_sale boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT label_statements_presence CHECK (present OR (placement IS NULL AND placement_reason IS NULL AND visibly_legibly_firmly IS NULL)),
  CONSTRAINT label_statements_placement_reason_applies CHECK (placement_reason IS NULL OR (placement IS NOT NULL AND placement <> 'packaging')),
  CONSTRAINT label_statements_point_of_sale_applies CHECK (distinguished_at_point_of_sale IS NULL OR label_kind = 'reusable'),
  CONSTRAINT label_statements_identity UNIQUE (tenant_id, id, packaging_id, label_kind),
  CONSTRAINT label_statements_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, label_kind) REFERENCES packaging_label_statements (tenant_id, id, packaging_id, label_kind),
  CONSTRAINT label_statements_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX label_statements_one_original ON packaging_label_statements (tenant_id, packaging_id, label_kind) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX label_statements_supersedes_once ON packaging_label_statements (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX label_statements_by_subject ON packaging_label_statements (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_label_statements IS 'Article 12(1), (2), (4) and (5): what a person states about one kind of label on a packaging. The harmonised label and its specifications are for the implementing act of Article 12(6); the content of a label is not examined. The deposit label of Article 12(1), fourth subparagraph, is in packaging_statements. Append-only.';
COMMENT ON COLUMN packaging_label_statements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_label_statements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_label_statements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_label_statements.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN packaging_label_statements.label_kind IS 'Article 12(1), 12(2) and 12(4): which information the label gives.';
COMMENT ON COLUMN packaging_label_statements.present IS 'Article 12: whether the packaging, or the place of placement, bears it.';
COMMENT ON COLUMN packaging_label_statements.placement IS 'Article 12(5): affixed to the packaging, to the grouped packaging, or provided by a single electronically readable code or other data carrier.';
COMMENT ON COLUMN packaging_label_statements.placement_reason IS 'Article 12(5): why it is not on the packaging itself (not possible or not warranted, or access for vulnerable groups).';
COMMENT ON COLUMN packaging_label_statements.visibly_legibly_firmly IS 'Article 12(5): affixed, printed or engraved visibly, legibly and firmly, so that it cannot be easily erased.';
COMMENT ON COLUMN packaging_label_statements.available_before_online_purchase IS 'Article 12(5): the information is available to end users before the purchase through online sales.';
COMMENT ON COLUMN packaging_label_statements.language_codes IS 'Article 12(5): the languages of the information, ISO 639-1 codes separated by commas.';
COMMENT ON COLUMN packaging_label_statements.distinguished_at_point_of_sale IS 'Article 12(2): reusable sales packaging is identified and distinguished from single-use packaging at the point of sale.';
COMMENT ON COLUMN packaging_label_statements.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN packaging_label_statements.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN packaging_label_statements.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN packaging_label_statements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_label_statements.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE packaging_label_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_label_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_label_statements USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON packaging_label_statements FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_label_statements TO openppwr_app;

CREATE TABLE packaging_data_carriers (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  carrier_reference text NOT NULL CHECK (length(btrim(carrier_reference)) BETWEEN 1 AND 128),
  carrier_type text NOT NULL CHECK (carrier_type IN ('qr_code', 'other_digital_carrier', 'electronically_readable_code')),
  present boolean NOT NULL,
  placement text CHECK (placement IN ('packaging', 'grouped_packaging')),
  encoded_address text CHECK (encoded_address IS NULL OR length(btrim(encoded_address)) BETWEEN 1 AND 500),
  component_destination_information boolean,
  reuse_system_information boolean,
  collection_point_information boolean,
  label_information boolean,
  trip_tracking boolean,
  trip_calculation text CHECK (trip_calculation IN ('trips_and_rotations', 'average_estimation', 'not_calculated')),
  visibly_legibly_firmly boolean,
  shared_with_product_information boolean,
  easily_distinguishable boolean,
  shown_with_marketing boolean,
  personal_data_limited_to_access boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT data_carriers_presence CHECK (present OR (placement IS NULL AND visibly_legibly_firmly IS NULL)),
  CONSTRAINT data_carriers_distinguishable_applies CHECK (easily_distinguishable IS NULL OR shared_with_product_information IS TRUE),
  CONSTRAINT data_carriers_identity UNIQUE (tenant_id, id, packaging_id, carrier_reference),
  CONSTRAINT data_carriers_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, carrier_reference) REFERENCES packaging_data_carriers (tenant_id, id, packaging_id, carrier_reference),
  CONSTRAINT data_carriers_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX data_carriers_one_original ON packaging_data_carriers (tenant_id, packaging_id, carrier_reference) NULLS NOT DISTINCT WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX data_carriers_supersedes_once ON packaging_data_carriers (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX data_carriers_by_subject ON packaging_data_carriers (tenant_id, packaging_id, seq);

COMMENT ON TABLE packaging_data_carriers IS 'Article 12(1), third subparagraph, 12(2) and 12(5): one QR code or other data carrier of a packaging and what it gives access to, as a person states it. Append-only.';
COMMENT ON COLUMN packaging_data_carriers.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN packaging_data_carriers.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN packaging_data_carriers.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN packaging_data_carriers.packaging_id IS 'Not an Article item. The packaging the record concerns.';
COMMENT ON COLUMN packaging_data_carriers.carrier_reference IS 'Not an Article item. The reference under which the operator keeps this data carrier.';
COMMENT ON COLUMN packaging_data_carriers.carrier_type IS 'Article 12(1), (2) and (5): a QR code, another standardised, open, digital data carrier, or an electronically readable code.';
COMMENT ON COLUMN packaging_data_carriers.present IS 'Article 12: whether it is on the packaging; false when it was removed.';
COMMENT ON COLUMN packaging_data_carriers.placement IS 'Article 12(5): on the packaging or on the grouped packaging.';
COMMENT ON COLUMN packaging_data_carriers.encoded_address IS 'Not an Article item. The address or identifier the carrier holds.';
COMMENT ON COLUMN packaging_data_carriers.component_destination_information IS 'Article 12(1), third subparagraph: information on the destination of each separate component.';
COMMENT ON COLUMN packaging_data_carriers.reuse_system_information IS 'Article 12(2): information on reusability, including the availability of a re-use system.';
COMMENT ON COLUMN packaging_data_carriers.collection_point_information IS 'Article 12(2): information on collection points.';
COMMENT ON COLUMN packaging_data_carriers.label_information IS 'Article 12(5): the information of the labels of Article 12(1), (2) and (4).';
COMMENT ON COLUMN packaging_data_carriers.trip_tracking IS 'Article 12(2): the carrier facilitates the tracking of the packaging.';
COMMENT ON COLUMN packaging_data_carriers.trip_calculation IS 'Article 12(2): calculation of trips and rotations, or an average estimation where that calculation is not feasible.';
COMMENT ON COLUMN packaging_data_carriers.visibly_legibly_firmly IS 'Article 12(5): affixed, printed or engraved visibly, legibly and firmly.';
COMMENT ON COLUMN packaging_data_carriers.shared_with_product_information IS 'Article 12(5): one data carrier serves the information required for the product and for the packaging.';
COMMENT ON COLUMN packaging_data_carriers.easily_distinguishable IS 'Article 12(5): where the carrier is shared, the two sets of information are easily distinguishable.';
COMMENT ON COLUMN packaging_data_carriers.shown_with_marketing IS 'Article 12(5)(b): the information is displayed with other information intended for sales or marketing purposes.';
COMMENT ON COLUMN packaging_data_carriers.personal_data_limited_to_access IS 'Article 12(5)(a): personal data is collected only for giving access to the compliance information.';
COMMENT ON COLUMN packaging_data_carriers.stated_on IS 'Not an Article item. The date the operator made the statement.';
COMMENT ON COLUMN packaging_data_carriers.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN packaging_data_carriers.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same subject. NULL for an original record.';
COMMENT ON COLUMN packaging_data_carriers.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN packaging_data_carriers.created_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE packaging_data_carriers ENABLE ROW LEVEL SECURITY;
ALTER TABLE packaging_data_carriers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON packaging_data_carriers USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON packaging_data_carriers FROM PUBLIC;
GRANT SELECT, INSERT ON packaging_data_carriers TO openppwr_app;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.label_statement_recorded', 'openppwr_app'),
  ('packaging.label_statement_corrected', 'openppwr_app'),
  ('packaging.data_carrier_recorded', 'openppwr_app'),
  ('packaging.data_carrier_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packaging_label_statements', 'packaging_data_carriers'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = v_table::regclass) THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') THEN
      RAISE EXCEPTION 'openppwr_app must not change %: the records are append-only', v_table; END IF;
    IF has_table_privilege('openppwr_assessor', v_table, 'SELECT') OR has_table_privilege('openppwr_verifier', v_table, 'SELECT') THEN RAISE EXCEPTION 'no rule reads %; the assessor and the verifier must not', v_table; END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read %', v_table; END IF;
  END LOOP;
END
$assert$;

COMMIT;
