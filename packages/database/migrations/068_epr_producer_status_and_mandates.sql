-- SPDX-License-Identifier: Apache-2.0
-- 068 - Extended producer responsibility, part 2: the status of a producer in a Member State, and the written mandate of
-- an authorised representative for the extended producer responsibility
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040,
-- Official Journal L, 2025/40, 22.1.2025, English):
--
--   Article 3(1), point (15)  'producer': a manufacturer, importer or distributor to whom one of (a) to (e) applies - (a) and
--                    (b): established in a Member State, making available for the first time from within and on that
--                    territory (transport, service or primary production packaging in (a); products packaged in other
--                    packaging in (b)); (c) and (d): established in a Member State or a third country, making available
--                    for the first time on the territory of ANOTHER Member State directly to end users (the same two kinds
--                    of packaging); (e): established in a Member State and unpacking packaged products without being an
--                    end user. Which point applies is a statement a PERSON makes; this table stores it and decides nothing.
--   Article 3(1), point (20)  'authorised representative for the extended producer responsibility': "established in the
--                    Member State where the producer makes packaging or packaged products available [...] for the first
--                    time [...] other than the Member State or the third country where the producer is established".
--   Article 44(2)    registration "in each Member State where they make packaging or packaged products available [...] for
--                    the first time"; where a producer has entrusted a producer responsibility organisation (Article 46(1))
--                    "the obligations set out in this Article shall be met by that organisation, unless otherwise specified
--                    by the Member State".
--   Article 44(5)    the application "shall include the information to be provided in accordance with Part A of Annex IX".
--   Annex IX, Part A, point 1: (a) name and brand names, address, a single contact point; (b) the authorised representative
--                    for EPR, if any; (c) "national identification code of the producer, including its trade register
--                    number or equivalent official registration number and the European or national tax identification
--                    number"; (d) "a declaration on how the producer meets its responsibilities under Article 45, including
--                    a certificate issued by the producer responsibility organisation where Article 46(1) applies".
--   Annex IX, Part A, point 2: where a producer responsibility organisation is entrusted: its name, contact details and
--                    national identification code.
--   Article 45(3)    "A producer referred to in Article 3(1), point (15)(c) and (d), shall appoint, by written mandate, an
--                    authorised representative for the extended producer responsibility in each Member State where the
--                    producer makes packaging or packaged products available for the first time, other than the Member State
--                    where the producer is established." A regulation suspending this for producers established in the Union
--                    that make available less than one tonne per State and year is ADOPTED BUT NOT PUBLISHED in the Official
--                    Journal as of 2026-12-22. It is not modelled: nothing below treats a small producer as exempt.
--   Article 44(14)   the implementing act on the format of registration and reporting is not adopted: a registration number
--                    is free text, not a pattern, and no registry is queried.
--
-- Append-only, as 056-061: a correction is a new row naming the row it replaces (`supersedes_id`). A status or a mandate
-- that is absent is not recorded; it is not "none".

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. The status of a producer in one Member State.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE producer_epr_status (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  basis text NOT NULL CHECK (basis IN ('art_3_1_15_a', 'art_3_1_15_b', 'art_3_1_15_c', 'art_3_1_15_d', 'art_3_1_15_e')),
  brand_names text CHECK (brand_names IS NULL OR length(btrim(brand_names)) BETWEEN 1 AND 1000),
  national_identification_code text CHECK (national_identification_code IS NULL OR length(btrim(national_identification_code)) BETWEEN 1 AND 128),
  tax_identification_number text CHECK (tax_identification_number IS NULL OR length(btrim(tax_identification_number)) BETWEEN 1 AND 64),
  registration_number text CHECK (registration_number IS NULL OR length(btrim(registration_number)) BETWEEN 1 AND 128),
  registered_on date CHECK (registered_on IS NULL OR registered_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  fulfilment_mode text CHECK (fulfilment_mode IS NULL OR fulfilment_mode IN ('individual', 'producer_responsibility_organisation')),
  pro_name text CHECK (pro_name IS NULL OR length(btrim(pro_name)) BETWEEN 1 AND 300),
  pro_national_identification_code text CHECK (pro_national_identification_code IS NULL OR length(btrim(pro_national_identification_code)) BETWEEN 1 AND 128),
  pro_agreement_valid_from date CHECK (pro_agreement_valid_from IS NULL OR pro_agreement_valid_from BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  pro_agreement_valid_to date CHECK (pro_agreement_valid_to IS NULL OR pro_agreement_valid_to BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT producer_epr_status_registered_needs_number CHECK (registered_on IS NULL OR registration_number IS NOT NULL),
  -- The details of an organisation belong to a producer that entrusted one, and to nobody else.
  CONSTRAINT producer_epr_status_pro_fields CHECK (
    fulfilment_mode = 'producer_responsibility_organisation'
    OR (pro_name IS NULL AND pro_national_identification_code IS NULL AND pro_agreement_valid_from IS NULL AND pro_agreement_valid_to IS NULL)),
  CONSTRAINT producer_epr_status_pro_period_ordered CHECK (pro_agreement_valid_to IS NULL OR pro_agreement_valid_from IS NULL OR pro_agreement_valid_to >= pro_agreement_valid_from),
  CONSTRAINT producer_epr_status_identity UNIQUE (tenant_id, id, operator_id, country_code),
  CONSTRAINT producer_epr_status_supersedes_same_state
    FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code) REFERENCES producer_epr_status (tenant_id, id, operator_id, country_code),
  CONSTRAINT producer_epr_status_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX producer_epr_status_one_original ON producer_epr_status (tenant_id, operator_id, country_code) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX producer_epr_status_supersedes_once ON producer_epr_status (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX producer_epr_status_by_operator ON producer_epr_status (tenant_id, operator_id, seq);

COMMENT ON TABLE producer_epr_status IS 'Article 3(1), point (15), Article 44(2), (5) and Annex IX, Part A: what an operator states about its position as a producer in one Member State - the point of Article 3(1)(15) it relies on, the registration it holds, and how it meets Article 45 (individually or through a producer responsibility organisation). The basis is the statement of a person; nothing is inferred. Append-only; a correction is a new row naming the row it replaces. No row means not recorded.';
COMMENT ON COLUMN producer_epr_status.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN producer_epr_status.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN producer_epr_status.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN producer_epr_status.operator_id IS 'Article 3(1), point (15): the manufacturer, importer or distributor whose position as a producer is stated.';
COMMENT ON COLUMN producer_epr_status.country_code IS 'Article 44(2): the Member State in which the producer makes packaging available for the first time and in which it registers (ISO 3166-1 alpha-2, shape checked only).';
COMMENT ON COLUMN producer_epr_status.basis IS 'Article 3(1), point (15)(a) to (e): the point the operator relies on - art_3_1_15_a, art_3_1_15_b, art_3_1_15_c, art_3_1_15_d or art_3_1_15_e. Stated by a person, never derived: which point applies depends on the kind of packaging, on direct sales to end users and on where the operator is established.';
COMMENT ON COLUMN producer_epr_status.brand_names IS 'Annex IX, Part A, point 1(a): the brand names "under which the producer makes its packaging [...] available" on the territory. Free text stated by the operator. NULL = not stated.';
COMMENT ON COLUMN producer_epr_status.national_identification_code IS 'Annex IX, Part A, point 1(c): the producer''s "national identification code", including its trade register number or equivalent official registration number. Free text; no format is checked. NULL = not stated.';
COMMENT ON COLUMN producer_epr_status.tax_identification_number IS 'Annex IX, Part A, point 1(c): "the European or national tax identification number". Free text; no format is checked. NULL = not stated.';
COMMENT ON COLUMN producer_epr_status.registration_number IS 'Article 44(11)(b): the registration number the competent authority granted. Free text: the format is for the implementing act of Article 44(14), which is not adopted. NULL = not stated, which is not "not registered".';
COMMENT ON COLUMN producer_epr_status.registered_on IS 'Article 44(11)(b): the date the registration was granted. NULL = not stated. Needs registration_number.';
COMMENT ON COLUMN producer_epr_status.fulfilment_mode IS 'Annex IX, Part A, point 1(d): "how the producer meets its responsibilities under Article 45" - individual, or producer_responsibility_organisation where Article 46(1) applies. NULL = not stated.';
COMMENT ON COLUMN producer_epr_status.pro_name IS 'Annex IX, Part A, point 2: the name of the producer responsibility organisation entrusted under Article 46(1). Only with fulfilment_mode producer_responsibility_organisation.';
COMMENT ON COLUMN producer_epr_status.pro_national_identification_code IS 'Annex IX, Part A, point 2: the national identification code of the producer responsibility organisation. Only with fulfilment_mode producer_responsibility_organisation.';
COMMENT ON COLUMN producer_epr_status.pro_agreement_valid_from IS 'Article 46(1): the first day of the agreement by which the producer entrusted the organisation. Only with a producer responsibility organisation. NULL = not stated.';
COMMENT ON COLUMN producer_epr_status.pro_agreement_valid_to IS 'Article 46(1): the last day of that agreement. NULL = no end stated; the rule inputs treat an agreement without an end as holding on the day of the assessment.';
COMMENT ON COLUMN producer_epr_status.evidence_id IS 'Annex IX, Part A, point 1(d): the stored file that documents the status, such as the certificate of the organisation. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN producer_epr_status.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same operator and the same Member State. NULL for an original record.';
COMMENT ON COLUMN producer_epr_status.recorded_by IS 'Not an Article item. Identity that recorded the status.';
COMMENT ON COLUMN producer_epr_status.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. The written mandate for the extended producer responsibility.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE epr_representative_mandates (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  representative_operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  written_mandate_reference text NOT NULL CHECK (length(btrim(written_mandate_reference)) BETWEEN 1 AND 500),
  valid_from date NOT NULL CHECK (valid_from BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  valid_to date CHECK (valid_to IS NULL OR valid_to BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, representative_operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT epr_representative_mandates_two_parties CHECK (operator_id <> representative_operator_id),
  CONSTRAINT epr_representative_mandates_period_ordered CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT epr_representative_mandates_identity UNIQUE (tenant_id, id, operator_id, country_code, representative_operator_id),
  CONSTRAINT epr_representative_mandates_supersedes_same_mandate
    FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code, representative_operator_id)
    REFERENCES epr_representative_mandates (tenant_id, id, operator_id, country_code, representative_operator_id),
  CONSTRAINT epr_representative_mandates_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX epr_representative_mandates_one_original ON epr_representative_mandates (tenant_id, operator_id, country_code, representative_operator_id, valid_from) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX epr_representative_mandates_supersedes_once ON epr_representative_mandates (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX epr_representative_mandates_by_operator ON epr_representative_mandates (tenant_id, operator_id, country_code, seq);

COMMENT ON TABLE epr_representative_mandates IS 'Article 45(3), Article 3(1), point (20) and Article 44(3): the written mandate by which a producer appoints an authorised representative for the extended producer responsibility in one Member State. Not the mandate of Article 17 (045), which is another instrument for another purpose. Append-only; a correction is a new row naming the row it replaces. The suspension of Article 45(3) for small producers is adopted but not published as of 2026-12-22 and is not modelled.';
COMMENT ON COLUMN epr_representative_mandates.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN epr_representative_mandates.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN epr_representative_mandates.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN epr_representative_mandates.operator_id IS 'Article 45(3): the producer that "shall appoint" the representative, the party represented.';
COMMENT ON COLUMN epr_representative_mandates.representative_operator_id IS 'Article 3(1), point (20): the authorised representative for the extended producer responsibility, "established in the Member State" of the mandate. A different operator from the producer.';
COMMENT ON COLUMN epr_representative_mandates.country_code IS 'Article 45(3): "each Member State where the producer makes packaging or packaged products available for the first time, other than the Member State where the producer is established" (ISO 3166-1 alpha-2, shape checked only).';
COMMENT ON COLUMN epr_representative_mandates.written_mandate_reference IS 'Article 45(3): where the "written mandate" can be found (a document number, a contract reference). The Article requires writing; this pointer makes the claim checkable. Free text stated by the operator.';
COMMENT ON COLUMN epr_representative_mandates.valid_from IS 'Article 45(3): the first day the mandate holds.';
COMMENT ON COLUMN epr_representative_mandates.valid_to IS 'Article 45(3): the last day the mandate holds. NULL = no end stated.';
COMMENT ON COLUMN epr_representative_mandates.evidence_id IS 'Article 45(3): the stored file that holds the written mandate. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN epr_representative_mandates.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same producer, the same Member State and the same representative. NULL for an original record.';
COMMENT ON COLUMN epr_representative_mandates.recorded_by IS 'Not an Article item. Identity that recorded the mandate.';
COMMENT ON COLUMN epr_representative_mandates.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 3. Row-level security and grants.
-- ---------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['producer_epr_status', 'epr_representative_mandates']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

CREATE VIEW producer_epr_status_current WITH (security_invoker = true) AS
  SELECT p.* FROM producer_epr_status p
   WHERE NOT EXISTS (SELECT 1 FROM producer_epr_status s WHERE s.tenant_id = p.tenant_id AND s.supersedes_id = p.id);

CREATE VIEW epr_representative_mandates_current WITH (security_invoker = true) AS
  SELECT m.* FROM epr_representative_mandates m
   WHERE NOT EXISTS (SELECT 1 FROM epr_representative_mandates s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id);

COMMENT ON VIEW producer_epr_status_current IS 'Producer statuses not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW epr_representative_mandates_current IS 'EPR mandates not replaced by a correction. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON producer_epr_status_current, epr_representative_mandates_current FROM PUBLIC;
GRANT SELECT ON producer_epr_status_current, epr_representative_mandates_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Audit actions.
-- ---------------------------------------------------------------------------------------------------------

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('economic_operator.epr_status_recorded', 'openppwr_app'),
  ('economic_operator.epr_status_corrected', 'openppwr_app'),
  ('economic_operator.epr_mandate_recorded', 'openppwr_app'),
  ('economic_operator.epr_mandate_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------
-- 5. Assertions.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_index integer;
  v_tables text[] := ARRAY['producer_epr_status', 'epr_representative_mandates'];
  v_views text[] := ARRAY['producer_epr_status_current', 'epr_representative_mandates_current'];
  v_once text[] := ARRAY['producer_epr_status_supersedes_once', 'epr_representative_mandates_supersedes_once'];
  v_originals text[] := ARRAY['producer_epr_status_one_original', 'epr_representative_mandates_one_original'];
  v_supersede_fks text[] := ARRAY['producer_epr_status_supersedes_same_state', 'epr_representative_mandates_supersedes_same_mandate'];
  v_supersede_widths integer[] := ARRAY[4, 5];
BEGIN
  FOREACH v_table IN ARRAY v_tables
  LOOP
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = v_table::regclass;
    IF NOT v_flags.enabled OR NOT v_flags.forced THEN
      RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = v_table AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'no tenant_isolation policy on %', v_table;
    END IF;
    IF NOT has_table_privilege('openppwr_app', v_table, 'SELECT') OR NOT has_table_privilege('openppwr_app', v_table, 'INSERT') THEN
      RAISE EXCEPTION 'openppwr_app cannot read and insert %', v_table;
    END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE')
       OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') OR has_any_column_privilege('openppwr_app', v_table, 'UPDATE') THEN
      RAISE EXCEPTION 'openppwr_app must not update, delete or truncate %: the records are append-only', v_table;
    END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_table;
    END IF;
    IF has_table_privilege('openppwr_worker', v_table, 'SELECT') OR has_table_privilege('openppwr_auth', v_table, 'SELECT')
       OR has_table_privilege('openppwr_maintenance', v_table, 'SELECT') OR has_table_privilege('openppwr_rotation', v_table, 'SELECT') THEN
      RAISE EXCEPTION 'a principal other than the request-serving one can read %', v_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.conrelid = v_table::regclass AND c.contype = 'p' AND a.attname = 'tenant_id') THEN
      RAISE EXCEPTION 'tenant_id is not part of the primary key of %', v_table;
    END IF;
    SELECT string_agg(a.attname, ', ') INTO v_problem
      FROM pg_attribute a
     WHERE a.attrelid = v_table::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+|Annex [IVX]+|Not an Article item)';
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'columns of % without a reference to the provision they come from: %', v_table, v_problem;
    END IF;
  END LOOP;

  FOR v_index IN 1 .. cardinality(v_once)
  LOOP
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_once[v_index]
       AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "replace only once" index % is missing or is not unique and partial', v_once[v_index];
    END IF;
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_originals[v_index]
       AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "one original" index % is missing or is not unique and partial', v_originals[v_index];
    END IF;
    SELECT count(*) INTO v_count FROM pg_constraint
     WHERE conname = v_supersede_fks[v_index] AND contype = 'f' AND cardinality(conkey) = v_supersede_widths[v_index];
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the supersede foreign key % is missing or does not cover % columns', v_supersede_fks[v_index], v_supersede_widths[v_index];
    END IF;
  END LOOP;

  FOREACH v_name IN ARRAY v_views
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_name::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '% is not security_invoker: it would bypass row-level security', v_name;
    END IF;
    IF has_table_privilege('public', v_name, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_name;
    END IF;
  END LOOP;

  -- The five points of Article 3(1), point (15), and no others.
  IF (SELECT count(*) FROM regexp_matches(pg_get_constraintdef((SELECT oid FROM pg_constraint
        WHERE conrelid = 'producer_epr_status'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%art_3_1_15_a%')), 'art_3_1_15_[a-e]', 'g')) <> 5 THEN
    RAISE EXCEPTION 'the basis is not exactly the five points (a) to (e) of Article 3(1), point (15)';
  END IF;

  IF (SELECT count(*) FROM audit_action_registry
       WHERE allowed_principal = 'openppwr_app'
         AND action_pattern IN ('economic_operator.epr_status_recorded', 'economic_operator.epr_status_corrected',
                                'economic_operator.epr_mandate_recorded', 'economic_operator.epr_mandate_corrected')) <> 4 THEN
    RAISE EXCEPTION 'the four audit actions of migration 068 are not all registered for openppwr_app';
  END IF;
END
$assert$;

COMMIT;
