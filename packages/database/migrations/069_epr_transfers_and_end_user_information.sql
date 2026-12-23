-- SPDX-License-Identifier: Apache-2.0
-- 069 - Extended producer responsibility, part 3: the information a producer hands to online platforms and to fulfilment
-- service providers, and the information it makes available to end users
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040,
-- Official Journal L, 2025/40, 22.1.2025, English):
--
--   Article 45(4)    providers of online platforms "shall obtain the following information from producers that offer
--                    packaging or packaged products to consumers located in the Union prior to allowing those producers to use
--                    their services: (a) information on the registration of the producers referred to in Article 44 [...] in
--                    the Member State where the consumer is located and the registration number(s) of the producer in that
--                    register; (b) a self-certification by the producer confirming that it only offers packaging with regard
--                    to which the extended producer responsibility requirements referred to in paragraphs 1, 2 and 3 of this
--                    Article are complied with in the Member State where the consumer is located."
--   Article 45(7)    "Producers offering packaging or packaged products to consumers located in the Union shall provide
--                    fulfilment service providers with the information referred to in paragraph 4, points (a) and (b), of
--                    this Article at the moment of the conclusion of the contract between the fulfilment service provider
--                    and the producer".
--   Article 45(8)    "producers shall be responsible for the accuracy of the information provided".
--   Article 55(1)    "producers or, where entrusted with carrying out extended producer responsibility obligations in
--                    accordance with Article 46(1) [...], producer responsibility organisations, or public authorities
--                    appointed by Member States [...], shall make available to end users, in particular consumers, the
--                    following information regarding the prevention and management of packaging waste with respect to the
--                    packaging that the producers supply on the territory of a Member State: (a) the role of end users in
--                    contributing to waste prevention [...]; (b) re-use arrangements available for packaging; (c) the role
--                    of end users in contributing to the separate collection of packaging waste materials [...]; (d) the
--                    meaning of the labels and symbols [...]; (e) the impact of inappropriate discarding of packaging
--                    waste [...]; (f) the composting properties and appropriate waste management options for compostable
--                    packaging". Obligations under point (d) "shall apply from 12 August 2028 or from the date of
--                    application of the relevant provision of Article 12, whichever is the latest."
--   Article 55(2)    the information "shall be up to date and provided by means of: (a) a website or other means of
--                    electronic communication; (b) public information; (c) education programmes and campaigns; (d) signposting
--                    in one or more languages which can be easily understood by end users and consumers."
--
-- The text gives no model of the self-certification; the table records WHO signed it and WHEN, not its wording. The number
-- handed over "in that register" cannot come from a register that does not exist yet (Article 44(14) is not adopted), so a
-- platform may accept a national number or none: the table records what was handed over, not what was accepted.
--
-- Append-only, as 056-061.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. What a producer handed over, and to whom.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE epr_data_transfers (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  recipient_kind text NOT NULL CHECK (recipient_kind IN ('online_platform', 'fulfilment_service_provider')),
  recipient_name text NOT NULL CHECK (length(btrim(recipient_name)) BETWEEN 1 AND 300),
  recipient_operator_id uuid,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  transferred_on date NOT NULL CHECK (transferred_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  contract_reference text CHECK (contract_reference IS NULL OR length(btrim(contract_reference)) BETWEEN 1 AND 500),
  registration_reference text CHECK (registration_reference IS NULL OR length(btrim(registration_reference)) BETWEEN 1 AND 128),
  self_certified_on date CHECK (self_certified_on IS NULL OR self_certified_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  self_certified_by text CHECK (self_certified_by IS NULL OR length(btrim(self_certified_by)) BETWEEN 1 AND 300),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, recipient_operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  -- The self-certification is a date and a signatory together, or neither.
  CONSTRAINT epr_data_transfers_self_certification_whole CHECK ((self_certified_on IS NULL) = (self_certified_by IS NULL)),
  -- A row that hands over neither a registration number nor a self-certification says nothing.
  CONSTRAINT epr_data_transfers_states_something CHECK (registration_reference IS NOT NULL OR self_certified_on IS NOT NULL),
  -- A contract is concluded with a fulfilment service provider; a platform is not a party to one in the sense of 45(7).
  CONSTRAINT epr_data_transfers_contract_is_fulfilment CHECK (contract_reference IS NULL OR recipient_kind = 'fulfilment_service_provider'),
  CONSTRAINT epr_data_transfers_not_to_self CHECK (recipient_operator_id IS NULL OR recipient_operator_id <> operator_id),
  CONSTRAINT epr_data_transfers_identity UNIQUE (tenant_id, id, operator_id, recipient_kind, country_code),
  CONSTRAINT epr_data_transfers_supersedes_same_transfer
    FOREIGN KEY (tenant_id, supersedes_id, operator_id, recipient_kind, country_code)
    REFERENCES epr_data_transfers (tenant_id, id, operator_id, recipient_kind, country_code),
  CONSTRAINT epr_data_transfers_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX epr_data_transfers_supersedes_once ON epr_data_transfers (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX epr_data_transfers_by_operator ON epr_data_transfers (tenant_id, operator_id, country_code, seq);

COMMENT ON TABLE epr_data_transfers IS 'Article 45(4), 45(7) and 45(8): what a producer handed over to an online platform (45(4)) or to a fulfilment service provider (45(7)) - the registration number of the Member State where the consumer is located, and the self-certification of Article 45(4)(b) with its date and signatory. It records what was handed over, not what the recipient accepted. Append-only; a correction is a new row naming the row it replaces, and the producer answers for the accuracy of what it handed over.';
COMMENT ON COLUMN epr_data_transfers.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN epr_data_transfers.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN epr_data_transfers.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN epr_data_transfers.operator_id IS 'Article 45(4) and 45(7): the producer that hands the information over.';
COMMENT ON COLUMN epr_data_transfers.recipient_kind IS 'Article 45(4) and 45(7): online_platform = "providers of online platforms" (45(4)); fulfilment_service_provider = "fulfilment service providers" (45(7)). The two recipients the text names, and no others.';
COMMENT ON COLUMN epr_data_transfers.recipient_name IS 'Article 45(4) and 45(7): the name of the platform or of the fulfilment service provider. Free text stated by the operator.';
COMMENT ON COLUMN epr_data_transfers.recipient_operator_id IS 'Article 45(7): the fulfilment service provider as an economic operator of this tenant, when it is recorded as one. NULL = not linked.';
COMMENT ON COLUMN epr_data_transfers.country_code IS 'Article 45(4)(a) and (b): "the Member State where the consumer is located" for which the information is handed over (ISO 3166-1 alpha-2, shape checked only).';
COMMENT ON COLUMN epr_data_transfers.transferred_on IS 'Article 45(4) and 45(7): the date the information was handed over - "prior to allowing those producers to use their services" for a platform, "at the moment of the conclusion of the contract" for a fulfilment service provider. Not in the future.';
COMMENT ON COLUMN epr_data_transfers.contract_reference IS 'Article 45(7): the contract between the fulfilment service provider and the producer at whose conclusion the information is handed over. Only for a fulfilment service provider. NULL = not stated.';
COMMENT ON COLUMN epr_data_transfers.registration_reference IS 'Article 45(4)(a): the registration number of the producer in the register of the Member State where the consumer is located, as handed over. Free text; the register and its format do not exist until the act of Article 44(14) does. NULL = none handed over.';
COMMENT ON COLUMN epr_data_transfers.self_certified_on IS 'Article 45(4)(b): the date of the self-certification by the producer. The text gives no model of it. Recorded with its signatory or not at all.';
COMMENT ON COLUMN epr_data_transfers.self_certified_by IS 'Article 45(4)(b): the person who signed the self-certification for the producer. Free text. Recorded with its date or not at all.';
COMMENT ON COLUMN epr_data_transfers.evidence_id IS 'Article 45(4) and 45(8): the stored file that holds what was handed over, such as the signed self-certification. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN epr_data_transfers.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same producer, the same kind of recipient and the same Member State. NULL for an original record.';
COMMENT ON COLUMN epr_data_transfers.recorded_by IS 'Not an Article item. Identity that recorded the transfer.';
COMMENT ON COLUMN epr_data_transfers.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. The information made available to end users.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE epr_end_user_information (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  item text NOT NULL CHECK (item IN (
    'art_55_1_a_prevention_role', 'art_55_1_b_reuse_arrangements', 'art_55_1_c_separate_collection',
    'art_55_1_d_label_meaning', 'art_55_1_e_discarding_impact', 'art_55_1_f_compostable_packaging')),
  state text NOT NULL CHECK (state IN ('provided', 'not_provided')),
  provided_by text CHECK (provided_by IS NULL OR provided_by IN ('producer', 'producer_responsibility_organisation', 'public_authority')),
  channel text CHECK (channel IS NULL OR channel IN ('electronic_communication', 'public_information', 'education_programmes_and_campaigns', 'signposting')),
  information_url text CHECK (information_url IS NULL OR (length(information_url) <= 2048 AND information_url ~ '^https?://[^[:space:]/?#]+([/?#][^[:space:]]*)?$')),
  information_updated_on date CHECK (information_updated_on IS NULL OR information_updated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  -- The means, the address and the date of the last update describe information that is made available.
  CONSTRAINT epr_end_user_information_provided_fields CHECK (
    state = 'provided' OR (channel IS NULL AND information_url IS NULL AND information_updated_on IS NULL)),
  -- "Provided" names the means of Article 55(2).
  CONSTRAINT epr_end_user_information_provided_names_channel CHECK (state <> 'provided' OR channel IS NOT NULL),
  CONSTRAINT epr_end_user_information_identity UNIQUE (tenant_id, id, operator_id, country_code, item),
  CONSTRAINT epr_end_user_information_supersedes_same_item
    FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code, item)
    REFERENCES epr_end_user_information (tenant_id, id, operator_id, country_code, item),
  CONSTRAINT epr_end_user_information_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

-- One original per producer, State, item and means: an item may be made available by several means at once.
CREATE UNIQUE INDEX epr_end_user_information_one_original ON epr_end_user_information
  (tenant_id, operator_id, country_code, item, (coalesce(channel, ''))) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX epr_end_user_information_supersedes_once ON epr_end_user_information (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX epr_end_user_information_by_operator ON epr_end_user_information (tenant_id, operator_id, country_code, seq);

COMMENT ON TABLE epr_end_user_information IS 'Article 55(1) and 55(2): whether the information of points (a) to (f) is made available to end users in one Member State, by whom, by which means and where. A point is stated provided or not provided; no row means not recorded. Where the duty rests with a producer responsibility organisation (Article 46(1)) the producer need not state it. Append-only; a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN epr_end_user_information.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN epr_end_user_information.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN epr_end_user_information.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN epr_end_user_information.operator_id IS 'Article 55(1): the producer, "with respect to the packaging that the producers supply on the territory of a Member State".';
COMMENT ON COLUMN epr_end_user_information.country_code IS 'Article 55(1): the Member State whose territory the information concerns (ISO 3166-1 alpha-2, shape checked only).';
COMMENT ON COLUMN epr_end_user_information.item IS 'Article 55(1), points (a) to (f): art_55_1_a_prevention_role, art_55_1_b_reuse_arrangements, art_55_1_c_separate_collection, art_55_1_d_label_meaning (applies from 12 August 2028 at the earliest), art_55_1_e_discarding_impact, art_55_1_f_compostable_packaging (compostable packaging only). The six the text names, and no others.';
COMMENT ON COLUMN epr_end_user_information.state IS 'Article 55(1): provided = the information is made available; not_provided = the operator states that it is not. A statement by a person; the product does not check the page.';
COMMENT ON COLUMN epr_end_user_information.provided_by IS 'Article 55(1): who makes the information available - producer, producer_responsibility_organisation ("where entrusted [...] in accordance with Article 46(1)") or public_authority ("appointed by Member States"). NULL = not stated.';
COMMENT ON COLUMN epr_end_user_information.channel IS 'Article 55(2), points (a) to (d): electronic_communication = "a website or other means of electronic communication"; public_information; education_programmes_and_campaigns; signposting = "signposting in one or more languages which can be easily understood by end users and consumers". Required when the information is provided.';
COMMENT ON COLUMN epr_end_user_information.information_url IS 'Article 55(2), point (a): the web address of the information. http or https only. NULL = not stated.';
COMMENT ON COLUMN epr_end_user_information.information_updated_on IS 'Article 55(2): the date the information was last brought "up to date". NULL = not stated.';
COMMENT ON COLUMN epr_end_user_information.evidence_id IS 'Article 55(1): the stored file that documents the information, such as a capture of the page. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN epr_end_user_information.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same producer, State and item. NULL for an original record.';
COMMENT ON COLUMN epr_end_user_information.recorded_by IS 'Not an Article item. Identity that recorded the information.';
COMMENT ON COLUMN epr_end_user_information.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 3. Row-level security, grants and views.
-- ---------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['epr_data_transfers', 'epr_end_user_information']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

CREATE VIEW epr_data_transfers_current WITH (security_invoker = true) AS
  SELECT t.* FROM epr_data_transfers t
   WHERE NOT EXISTS (SELECT 1 FROM epr_data_transfers s WHERE s.tenant_id = t.tenant_id AND s.supersedes_id = t.id);

CREATE VIEW epr_end_user_information_current WITH (security_invoker = true) AS
  SELECT i.* FROM epr_end_user_information i
   WHERE NOT EXISTS (SELECT 1 FROM epr_end_user_information s WHERE s.tenant_id = i.tenant_id AND s.supersedes_id = i.id);

COMMENT ON VIEW epr_data_transfers_current IS 'Transfers not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW epr_end_user_information_current IS 'End-user information statements not replaced by a correction. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON epr_data_transfers_current, epr_end_user_information_current FROM PUBLIC;
GRANT SELECT ON epr_data_transfers_current, epr_end_user_information_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 4. Audit actions.
-- ---------------------------------------------------------------------------------------------------------

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('economic_operator.epr_data_transfer_recorded', 'openppwr_app'),
  ('economic_operator.epr_data_transfer_corrected', 'openppwr_app'),
  ('economic_operator.epr_end_user_information_recorded', 'openppwr_app'),
  ('economic_operator.epr_end_user_information_corrected', 'openppwr_app')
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
  v_tables text[] := ARRAY['epr_data_transfers', 'epr_end_user_information'];
  v_views text[] := ARRAY['epr_data_transfers_current', 'epr_end_user_information_current'];
  v_once text[] := ARRAY['epr_data_transfers_supersedes_once', 'epr_end_user_information_supersedes_once'];
  v_supersede_fks text[] := ARRAY['epr_data_transfers_supersedes_same_transfer', 'epr_end_user_information_supersedes_same_item'];
  v_supersede_widths integer[] := ARRAY[5, 5];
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
    SELECT count(*) INTO v_count FROM pg_constraint
     WHERE conname = v_supersede_fks[v_index] AND contype = 'f' AND cardinality(conkey) = v_supersede_widths[v_index];
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the supersede foreign key % is missing or does not cover % columns', v_supersede_fks[v_index], v_supersede_widths[v_index];
    END IF;
  END LOOP;

  SELECT count(*) INTO v_count FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'epr_end_user_information_one_original'
     AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'the "one original per producer, State, item and means" index is missing or is not unique and partial';
  END IF;

  FOREACH v_name IN ARRAY v_views
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_name::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '% is not security_invoker: it would bypass row-level security', v_name;
    END IF;
    IF has_table_privilege('public', v_name, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_name;
    END IF;
  END LOOP;

  -- The six items of Article 55(1) and no others.
  IF (SELECT count(*) FROM regexp_matches(pg_get_constraintdef((SELECT oid FROM pg_constraint
        WHERE conrelid = 'epr_end_user_information'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%art_55_1_a_prevention_role%')), 'art_55_1_[a-f]_', 'g')) <> 6 THEN
    RAISE EXCEPTION 'the items are not exactly points (a) to (f) of Article 55(1)';
  END IF;

  IF (SELECT count(*) FROM audit_action_registry
       WHERE allowed_principal = 'openppwr_app'
         AND action_pattern IN ('economic_operator.epr_data_transfer_recorded', 'economic_operator.epr_data_transfer_corrected',
                                'economic_operator.epr_end_user_information_recorded', 'economic_operator.epr_end_user_information_corrected')) <> 4 THEN
    RAISE EXCEPTION 'the four audit actions of migration 069 are not all registered for openppwr_app';
  END IF;
END
$assert$;

COMMIT;
