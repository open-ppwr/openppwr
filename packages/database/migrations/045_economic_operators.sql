-- SPDX-License-Identifier: Apache-2.0
-- 045 — economic operators: who they are, which role they hold, for which packaging, and who supplied whom
--
-- Regulation (EU) 2025/40 binds its obligations to roles, not to packaging: the manufacturer marks the packaging
-- (Article 15(5) and 15(6)), the authorised representative acts under a written mandate (17), the importer and
-- the distributor each verify what the party before them did (18, 19), a fulfilment service provider answers
-- for storage and dispatch (20), an importer or distributor that trades under its own name or modifies the
-- packaging is treated as the manufacturer (21), and every operator must be able to name, on request, who
-- supplied it and whom it supplied, for five years or ten for reusable packaging (22).
--
-- Until 1.1.1 the product held exactly one relation between a party and a packaging: `packaging.supplier_id`,
-- a label saying whose evidence is expected. It is not a role in the Regulation's sense and cannot carry any of
-- the above. Measured before this migration was written: no migration and no source file under `apps/*/src`
-- mentions `economic_operator` or `operator_role`. Five obligations therefore had nowhere to be recorded, and a
-- rule package that wanted to ask "is the importer named?" had no input to ask it of.
--
-- What it adds: five tables, one helper function and three trigger functions.
--
--   economic_operators                 a party: name, trade name, trademark, postal address, contact, identifiers
--   economic_operator_roles            which of the six roles a party holds (one party may hold several)
--   authorised_representative_mandates Article 17: who represents whom, under which written mandate, from when
--   packaging_operators                which party holds which role for which packaging, and for what period;
--                                      for the manufacturer also the Article 15(5)/15(6) marking data
--   packaging_chain_of_custody         Article 22: the supply edges, from-operator to to-operator, with a date
--
-- What it refuses to do, and why
--
--   * It does not make the producer registration number mandatory, and does not give it a format. Article 44
--     establishes producer registers, but the implementing act that fixes their format (44(14)) had not been
--     adopted as of 2026-12-18, although its deadline of 2026-02-12 has passed. A NOT NULL column, a CHECK on a
--     pattern or a uniqueness rule would encode a format that does not yet exist, and every operator recorded
--     before the act is published would either be refused or carry an invented value. The column is nullable,
--     free text, bounded only in length; the country it was issued in travels with it because the registers
--     are national. A producer registered in several Member States needs one number per State, which this one
--     column cannot hold; that is a child table to add when the format is known, not a guess to make now.
--   * It does not decide compliance. These tables hold what an operator states about itself and about the
--     packaging; whether the marking is sufficient, whether the registration is required, whether a mandate
--     covers a particular obligation is for a rule package, which can be replaced without a migration.
--   * It does not infer Article 21. An importer or distributor treated as the manufacturer holds both roles and
--     says why in `packaging_operators.designation_basis`; the product records that declaration, it does not
--     guess it from a brand name.
--   * It stores no retention date. The five-or-ten-year period of Articles 18 and 22 follows from
--     `packaging.reusable`, which can be corrected, so a stored date could disagree with the data it came from.
--     The API derives the period on read, and says so when `reusable` is not stated.
--   * It gives the runtime principal no UPDATE and no DELETE on any of these tables. A supply relation or a
--     mandate corrected by overwriting is a record that can no longer say what it said on the day an authority
--     asked. A correction is a new row with its own period.
--   * It does not restrict the roles by an enumerated list of countries. A two-letter code is checked for shape;
--     membership in ISO 3166-1 is not, because the list belongs to a standard that changes, not to this schema.
--
-- Expand-only: five new tables and three new functions; no existing column, constraint, table or function is
-- changed. The only existing object written to is `audit_action_registry`, where the five recorded acts are
-- registered against the request-serving principal, exactly as migration 040 does for rules. An application
-- image from before this migration keeps running against the migrated schema and simply never writes them.
--
-- Foreign keys into `packaging` cascade on delete, deliberately. The runtime principal cannot delete packaging;
-- only the demonstration reset can (`reset_openppwr_demo_tenant`), and it deletes packaging rows tenant-wide.
-- Without the cascade a demonstration tenant that had recorded one operator link could never be reset. The
-- cascade removes only the rows that describe the deleted packaging. `economic_operators` and its roles and
-- mandates are not packaging data and are NOT removed by that reset; this migration does not change the reset.
-- `economic_operators.supplier_id` is set to NULL, not deleted, when its supplier row goes.
--
-- Rollback of the image needs no schema action. To remove the tables, drop them in reverse order of creation.

BEGIN;

-- ---------------------------------------------------------------------------------------------------
-- 1. The party
CREATE TABLE economic_operators (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  legal_name text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 1 AND 300),
  registered_trade_name text CHECK (registered_trade_name IS NULL OR length(btrim(registered_trade_name)) BETWEEN 1 AND 300),
  trademark text CHECK (trademark IS NULL OR length(btrim(trademark)) BETWEEN 1 AND 300),
  -- A postal address is whole or absent: a street with no country is not an address an authority can write to.
  -- `postal_code` stays optional because not every country has one.
  address_line text CHECK (address_line IS NULL OR length(btrim(address_line)) BETWEEN 1 AND 300),
  postal_code text CHECK (postal_code IS NULL OR length(btrim(postal_code)) BETWEEN 1 AND 32),
  city text CHECK (city IS NULL OR length(btrim(city)) BETWEEN 1 AND 120),
  country_code text CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
  -- Electronic means of contact. Both optional, and independent: an address or a website may exist without the other.
  contact_email text CHECK (contact_email IS NULL OR (length(contact_email) <= 254 AND contact_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  website_url text CHECK (website_url IS NULL OR (length(website_url) <= 2048 AND website_url ~ '^https?://[^[:space:]/?#]+([/?#][^[:space:]]*)?$')),
  -- See the header: Article 44(14) has no implementing act yet, so this is nullable, unformatted and not unique.
  producer_registry_number text CHECK (producer_registry_number IS NULL OR length(btrim(producer_registry_number)) BETWEEN 1 AND 128),
  producer_registry_country text CHECK (producer_registry_country IS NULL OR producer_registry_country ~ '^[A-Z]{2}$'),
  -- The identifier this party carries in a system outside this product (an ERP vendor number, a VAT or EORI
  -- number). The scheme is not stored: write it into the value ("EORI:PL123...") if it matters.
  external_identifier text CHECK (external_identifier IS NULL OR length(btrim(external_identifier)) BETWEEN 1 AND 128),
  -- The bridge to the one relation that existed before this migration. Optional.
  supplier_id text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers (tenant_id, id) ON DELETE SET NULL (supplier_id),
  CONSTRAINT economic_operators_address_is_whole CHECK (
    (address_line IS NULL) = (city IS NULL) AND (city IS NULL) = (country_code IS NULL)),
  CONSTRAINT economic_operators_postal_code_needs_address CHECK (postal_code IS NULL OR address_line IS NOT NULL),
  CONSTRAINT economic_operators_registry_names_its_country CHECK (producer_registry_number IS NULL OR producer_registry_country IS NOT NULL)
);

CREATE UNIQUE INDEX economic_operators_external_identifier ON economic_operators (tenant_id, external_identifier) WHERE external_identifier IS NOT NULL;
CREATE UNIQUE INDEX economic_operators_supplier ON economic_operators (tenant_id, supplier_id) WHERE supplier_id IS NOT NULL;

COMMENT ON TABLE economic_operators IS 'A party named in Regulation (EU) 2025/40 as an economic operator. Append-only for the runtime principal: a correction is a new row.';
COMMENT ON COLUMN economic_operators.producer_registry_number IS 'The producer registration number of Article 44. Nullable and unformatted on purpose: the implementing act that fixes the register format (Article 44(14)) had not been adopted as of 2026-12-18, so any pattern here would be invented. Not unique: the same number may legitimately be entered under two parties until a format exists to compare against.';
COMMENT ON COLUMN economic_operators.producer_registry_country IS 'The Member State whose register issued producer_registry_number. Registers are national; a number without its country cannot be verified by a distributor under Article 19.';
COMMENT ON COLUMN economic_operators.registered_trade_name IS 'Registered trade name as Article 15(6) and 18(3) name it. Distinct from legal_name, which is the name of the legal person.';
COMMENT ON COLUMN economic_operators.external_identifier IS 'Identifier in a system outside this product. Unique per tenant when present, so that re-importing the same party is an idempotent act.';

-- ---------------------------------------------------------------------------------------------------
-- 2. The roles a party holds
--
-- The closed set is written here once. The application validates the same six words for a friendlier answer, but
-- this CHECK is the boundary: a seventh role needs a migration and a decision, not a typo in a request.
CREATE TABLE economic_operator_roles (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  operator_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('manufacturer', 'authorised_representative', 'importer', 'distributor', 'fulfilment_service_provider', 'supplier')),
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, operator_id, role),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id)
);

COMMENT ON TABLE economic_operator_roles IS 'Which of the six roles of Regulation (EU) 2025/40 a party holds. One party may hold several: Article 21 treats an importer or distributor as the manufacturer in two named cases.';

-- ---------------------------------------------------------------------------------------------------
-- 3. Article 17: the written mandate
--
-- The two role columns look redundant and are the point. They carry a constant, and the composite foreign keys
-- below reference `economic_operator_roles (tenant_id, operator_id, role)` through them, so the database itself
-- refuses a mandate whose represented party is not a manufacturer or whose representative is not an authorised
-- representative — a declarative rule, with no trigger to forget.
CREATE TABLE authorised_representative_mandates (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  represented_operator_id uuid NOT NULL,
  represented_role text NOT NULL DEFAULT 'manufacturer' CHECK (represented_role = 'manufacturer'),
  representative_operator_id uuid NOT NULL,
  representative_role text NOT NULL DEFAULT 'authorised_representative' CHECK (representative_role = 'authorised_representative'),
  scope text NOT NULL CHECK (length(btrim(scope)) BETWEEN 1 AND 2000),
  -- Where the signed mandate can be found (a document number, a contract reference, a storage path). The
  -- Regulation requires the mandate to be in writing; this is the pointer that makes that claim checkable.
  written_mandate_reference text NOT NULL CHECK (length(btrim(written_mandate_reference)) BETWEEN 1 AND 500),
  valid_from date NOT NULL,
  valid_to date,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, represented_operator_id, represented_role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  FOREIGN KEY (tenant_id, representative_operator_id, representative_role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  CONSTRAINT authorised_representative_mandates_two_parties CHECK (represented_operator_id <> representative_operator_id),
  CONSTRAINT authorised_representative_mandates_period_ordered CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT authorised_representative_mandates_unique_start UNIQUE (tenant_id, represented_operator_id, representative_operator_id, valid_from)
);

CREATE INDEX authorised_representative_mandates_representative ON authorised_representative_mandates (tenant_id, representative_operator_id);

COMMENT ON TABLE authorised_representative_mandates IS 'Article 17: a written mandate by which a manufacturer appoints an authorised representative. Refuses a represented party that is not a manufacturer and a representative that is not an authorised representative, through the composite foreign keys.';
COMMENT ON COLUMN authorised_representative_mandates.scope IS 'The tasks the mandate covers, in the words of the mandate. Free text: the Regulation leaves the allocation of tasks to the mandate and a closed list here would encode a choice nobody has made.';

-- ---------------------------------------------------------------------------------------------------
-- 4. Which party holds which role for which packaging
CREATE TABLE packaging_operators (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  packaging_id text NOT NULL,
  operator_id uuid NOT NULL,
  role text NOT NULL,
  valid_from date NOT NULL,
  valid_to date,
  -- Article 21. Only meaningful on a manufacturer link held by a party that is also an importer or distributor;
  -- the application checks that, because it needs the party's other roles.
  designation_basis text CHECK (designation_basis IS NULL OR designation_basis IN ('own_name_or_trademark', 'modification')),
  -- Article 15(5): a type, batch or serial number that identifies the packaging. All optional; absence is a
  -- finding for a rule package, not a reason to refuse the record.
  type_number text CHECK (type_number IS NULL OR length(btrim(type_number)) BETWEEN 1 AND 128),
  batch_number text CHECK (batch_number IS NULL OR length(btrim(batch_number)) BETWEEN 1 AND 128),
  serial_number text CHECK (serial_number IS NULL OR length(btrim(serial_number)) BETWEEN 1 AND 128),
  -- Article 15(6): where the manufacturer's name and address are given, on the packaging itself or in a code.
  manufacturer_details_location text CHECK (manufacturer_details_location IS NULL OR manufacturer_details_location IN ('on_packaging', 'in_code')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  -- The party must hold the role it is linked in. The role set is closed by the table this points at.
  FOREIGN KEY (tenant_id, operator_id, role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  CONSTRAINT packaging_operators_period_ordered CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT packaging_operators_marking_is_the_manufacturers CHECK (
    role = 'manufacturer'
    OR (designation_basis IS NULL AND type_number IS NULL AND batch_number IS NULL AND serial_number IS NULL AND manufacturer_details_location IS NULL)),
  CONSTRAINT packaging_operators_unique_period UNIQUE (tenant_id, packaging_id, operator_id, role, valid_from)
);

-- No uniqueness rule on the manufacturer link, on purpose. The Regulation defines the manufacturer as whoever
-- manufactures the packaging or has it designed or manufactured and places it on the market under its own name,
-- so a contract manufacturer and a brand owner can both be recorded for one packaging. The runtime principal
-- cannot end a link (no UPDATE), so a rule such as "one open manufacturer" would make a change of manufacturer
-- impossible to record. Whether a packaging has more than one manufacturer in force on a date is a finding for a
-- rule package; the API lists every link with its period.
CREATE INDEX packaging_operators_by_packaging ON packaging_operators (tenant_id, packaging_id, role, valid_from);
CREATE INDEX packaging_operators_by_operator ON packaging_operators (tenant_id, operator_id);

COMMENT ON TABLE packaging_operators IS 'The role a party holds for one packaging during a period. A manufacturer link also carries the Article 15(5) identification and the Article 15(6) statement of where the manufacturer details appear.';
COMMENT ON COLUMN packaging_operators.designation_basis IS 'Why a party that is also an importer or distributor is treated as the manufacturer of this packaging (Article 21): it trades the packaging under its own name or trademark, or it modified the packaging already on the market. Declared by the operator, never inferred.';
COMMENT ON COLUMN packaging_operators.manufacturer_details_location IS 'Where the manufacturer name, trade name and postal address are given (Article 15(6)): on the packaging, or in a code on it.';

-- ---------------------------------------------------------------------------------------------------
-- 5. Article 22: from whom, to whom
--
-- An edge, not a pair of columns on the packaging: "who supplied you" and "whom did you supply" are the same fact
-- seen from its two ends, and storing it once cannot disagree with itself. The tenant's own operator is just one
-- party in the graph; the answer for any operator is the edges that end at it and the edges that start from it.
CREATE TABLE packaging_chain_of_custody (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  packaging_id text NOT NULL,
  from_operator_id uuid NOT NULL,
  to_operator_id uuid NOT NULL,
  transferred_on date NOT NULL,
  document_reference text CHECK (document_reference IS NULL OR length(btrim(document_reference)) BETWEEN 1 AND 200),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, from_operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, to_operator_id) REFERENCES economic_operators (tenant_id, id),
  CONSTRAINT packaging_chain_of_custody_two_parties CHECK (from_operator_id <> to_operator_id)
);

-- The same transfer entered twice is one transfer. `document_reference` is part of the identity, so two real
-- deliveries on one day under two delivery notes remain two rows.
CREATE UNIQUE INDEX packaging_chain_of_custody_no_duplicate ON packaging_chain_of_custody
  (tenant_id, packaging_id, from_operator_id, to_operator_id, transferred_on, (coalesce(document_reference, '')));
CREATE INDEX packaging_chain_of_custody_by_packaging ON packaging_chain_of_custody (tenant_id, packaging_id, transferred_on, id);
CREATE INDEX packaging_chain_of_custody_from ON packaging_chain_of_custody (tenant_id, from_operator_id);
CREATE INDEX packaging_chain_of_custody_to ON packaging_chain_of_custody (tenant_id, to_operator_id);

COMMENT ON TABLE packaging_chain_of_custody IS 'Article 22: one row per transfer of a packaging from one economic operator to another. The record an operator answers an authority from, for five years or ten for reusable packaging.';

-- ---------------------------------------------------------------------------------------------------
-- 6. Row-level security, the same shape as every other tenant table, and a grant to the runtime principal only
--
-- SELECT and INSERT, no UPDATE and no DELETE: see the header. Nothing is granted to PUBLIC, to the worker, to the
-- authentication principal or to the maintenance principal.
DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'economic_operators', 'economic_operator_roles', 'authorised_representative_mandates',
    'packaging_operators', 'packaging_chain_of_custody'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 7. Three rules that need more than a column constraint
--
-- None of these is SECURITY DEFINER. They run with the caller's rights, so row-level security applies to every
-- read they make, and they lend nothing. `search_path` is pinned anyway, as in 037.

-- 7.1 A manufacturer, an authorised representative and an importer name themselves on the packaging or in the
-- documents that accompany it (Articles 15(6), 17, 18(3)); a party with no postal address cannot be written to.
-- The application answers this with a stable code; this is the boundary if it is bypassed.
CREATE FUNCTION economic_operator_role_requires_address() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_has_address boolean;
BEGIN
  IF NEW.role IN ('manufacturer', 'authorised_representative', 'importer') THEN
    SELECT (o.address_line IS NOT NULL AND o.city IS NOT NULL AND o.country_code IS NOT NULL)
      INTO v_has_address
      FROM economic_operators o
     WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.operator_id;
    IF v_has_address IS NOT TRUE THEN
      RAISE EXCEPTION 'operator % cannot hold the role % without a postal address', NEW.operator_id, NEW.role
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER economic_operator_roles_address_required
  BEFORE INSERT ON economic_operator_roles
  FOR EACH ROW EXECUTE FUNCTION economic_operator_role_requires_address();

-- 7.2 An authorised representative without a mandate is a name with no authority behind it. The role row has to
-- exist before the mandate that references it, so the check is deferred to the end of the transaction: both are
-- written together or neither is.
CREATE FUNCTION authorised_representative_requires_mandate() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.role = 'authorised_representative' AND NOT EXISTS (
    SELECT 1 FROM authorised_representative_mandates m
     WHERE m.tenant_id = NEW.tenant_id AND m.representative_operator_id = NEW.operator_id
  ) THEN
    RAISE EXCEPTION 'operator % holds the role authorised_representative without a written mandate', NEW.operator_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER economic_operator_roles_representative_has_mandate
  AFTER INSERT ON economic_operator_roles
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION authorised_representative_requires_mandate();

-- 7.3 An authorised representative is linked to a packaging only while a mandate from that packaging's
-- manufacturer covers the whole period. One function answers the question for the trigger and for the
-- application, so the two cannot drift: NULL means covered, otherwise the reason.
--
-- "Covers" is deliberately the strict reading: the mandate must contain the link's entire period, and the
-- manufacturer link it hangs from must overlap that period. It does not check that the mandate's free-text scope
-- mentions this packaging, because the Regulation leaves the allocation of tasks to the mandate.
CREATE FUNCTION packaging_representation_gap(
  p_tenant_id uuid, p_packaging_id text, p_representative_id uuid, p_from date, p_to date
) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  -- An inverted period is refused by the table's own CHECK; building the range here would raise a less useful error first.
  IF p_to IS NOT NULL AND p_to < p_from THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM packaging_operators m
     WHERE m.tenant_id = p_tenant_id AND m.packaging_id = p_packaging_id AND m.role = 'manufacturer'
       AND daterange(m.valid_from, m.valid_to, '[]') && daterange(p_from, p_to, '[]')
  ) THEN
    RETURN 'no_manufacturer';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM packaging_operators m
      JOIN authorised_representative_mandates a
        ON a.tenant_id = m.tenant_id AND a.represented_operator_id = m.operator_id
     WHERE m.tenant_id = p_tenant_id AND m.packaging_id = p_packaging_id AND m.role = 'manufacturer'
       AND a.representative_operator_id = p_representative_id
       AND daterange(m.valid_from, m.valid_to, '[]') && daterange(p_from, p_to, '[]')
       AND daterange(a.valid_from, a.valid_to, '[]') @> daterange(p_from, p_to, '[]')
  ) THEN
    RETURN 'no_mandate';
  END IF;

  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION packaging_representation_gap(uuid, text, uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION packaging_representation_gap(uuid, text, uuid, date, date) TO openppwr_app;

CREATE FUNCTION packaging_operators_check_representation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_gap text;
BEGIN
  IF NEW.role = 'authorised_representative' THEN
    v_gap := packaging_representation_gap(NEW.tenant_id, NEW.packaging_id, NEW.operator_id, NEW.valid_from, NEW.valid_to);
    IF v_gap IS NOT NULL THEN
      RAISE EXCEPTION 'operator % cannot represent packaging %: %', NEW.operator_id, NEW.packaging_id, v_gap
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER packaging_operators_representation_covered
  BEFORE INSERT ON packaging_operators
  FOR EACH ROW EXECUTE FUNCTION packaging_operators_check_representation();

REVOKE ALL ON FUNCTION economic_operator_role_requires_address() FROM PUBLIC;
REVOKE ALL ON FUNCTION authorised_representative_requires_mandate() FROM PUBLIC;
REVOKE ALL ON FUNCTION packaging_operators_check_representation() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------
-- 8. The acts this path records, registered against the principal that performs them
--
-- Every write below is an operator action through the API, never background work, so `openppwr_worker` is not
-- listed. Without these entries `append_openppwr_audit_event` refuses the append, and because the recording is in
-- the same transaction as the write, an unregistered action means the write fails rather than succeeding unrecorded.
INSERT INTO audit_action_registry (action_pattern, allowed_principal) VALUES
  ('economic_operator.created', 'openppwr_app'),
  ('economic_operator.role_assigned', 'openppwr_app'),
  ('economic_operator.mandate_recorded', 'openppwr_app'),
  ('packaging.operator_linked', 'openppwr_app'),
  ('packaging.custody_recorded', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------
-- 9. Assertions: fail the migration rather than ship a table that is isolated by convention only
DO $$
DECLARE
  v_problem text;
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'economic_operators', 'economic_operator_roles', 'authorised_representative_mandates',
    'packaging_operators', 'packaging_chain_of_custody'
  ]
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = v_table AND relrowsecurity AND relforcerowsecurity) THEN
      v_problem := format('%s does not force row level security, so the table owner would bypass tenant isolation', v_table);
    ELSIF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = v_table AND policyname = 'tenant_isolation') THEN
      v_problem := format('%s has no tenant isolation policy', v_table);
    ELSIF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = v_table AND column_name = 'tenant_id' AND is_nullable = 'NO') THEN
      v_problem := format('%s does not carry a non-null tenant_id', v_table);
    ELSIF NOT has_table_privilege('openppwr_app', v_table, 'SELECT') OR NOT has_table_privilege('openppwr_app', v_table, 'INSERT') THEN
      v_problem := format('the runtime principal cannot read and write %s', v_table);
    ELSIF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') THEN
      v_problem := format('the runtime principal can rewrite or remove rows of %s, which are records an authority may ask about', v_table);
    ELSIF has_any_column_privilege('openppwr_app', v_table, 'UPDATE') THEN
      v_problem := format('the runtime principal holds a column-level UPDATE on %s', v_table);
    ELSIF EXISTS (
      SELECT 1 FROM pg_class c, LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
       WHERE c.relname = v_table AND a.grantee = 0
    ) THEN
      v_problem := format('%s is granted to PUBLIC', v_table);
    ELSIF has_table_privilege('openppwr_worker', v_table, 'SELECT') OR has_table_privilege('openppwr_auth', v_table, 'SELECT')
       OR has_table_privilege('openppwr_maintenance', v_table, 'SELECT') OR has_table_privilege('openppwr_rotation', v_table, 'SELECT') THEN
      v_problem := format('a principal other than the request-serving one can read %s', v_table);
    END IF;
    EXIT WHEN v_problem IS NOT NULL;
  END LOOP;

  IF v_problem IS NULL THEN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'economic_operators' AND column_name = 'producer_registry_number'
                 AND (is_nullable = 'NO' OR column_default IS NOT NULL)) THEN
      v_problem := 'the producer registry number is mandatory or defaulted, which would require an invented value while Article 44(14) has no implementing act';
    -- A uniqueness rule, or a CHECK that matches the value against a pattern (the only way a CHECK can state a
    -- format), would encode a register format that no implementing act has established. The length bound and the
    -- "names its country" rule are not patterns and are allowed.
    ELSIF EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
                   WHERE t.relname = 'economic_operators'
                     AND pg_get_constraintdef(c.oid) ILIKE '%producer_registry_number%'
                     AND (c.contype = 'u' OR (c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '% ~ %'))) THEN
      v_problem := 'the producer registry number is constrained by a format or a uniqueness rule that no implementing act has established';
    ELSIF EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'economic_operators' AND indexdef ILIKE '%producer_registry_number%') THEN
      v_problem := 'the producer registry number is indexed as if it were a key';
    ELSIF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'economic_operator_roles_address_required' AND tgenabled = 'O')
       OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'economic_operator_roles_representative_has_mandate' AND tgenabled = 'O')
       OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'packaging_operators_representation_covered' AND tgenabled = 'O') THEN
      v_problem := 'a role rule is not enforced by the database: an importer without an address, a representative without a mandate or an uncovered representation could be recorded';
    ELSIF (SELECT count(*) FROM audit_action_registry
            WHERE allowed_principal = 'openppwr_app'
              AND action_pattern IN ('economic_operator.created', 'economic_operator.role_assigned', 'economic_operator.mandate_recorded',
                                     'packaging.operator_linked', 'packaging.custody_recorded')) <> 5 THEN
      v_problem := 'recording an economic operator, a role, a mandate, a link or a transfer would not be written to the audit chain';
    ELSIF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE n.nspname = 'public' AND p.prosecdef
                     AND p.proname IN ('economic_operator_role_requires_address', 'authorised_representative_requires_mandate',
                                       'packaging_representation_gap', 'packaging_operators_check_representation')) THEN
      v_problem := 'a role rule runs with its owner rights, which would let it read across tenants';
    ELSIF has_function_privilege('public', 'packaging_representation_gap(uuid,text,uuid,date,date)', 'EXECUTE')
       OR NOT has_function_privilege('openppwr_app', 'packaging_representation_gap(uuid,text,uuid,date,date)', 'EXECUTE') THEN
      v_problem := 'the representation check is callable by PUBLIC or not callable by the request-serving principal';
    END IF;
  END IF;

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'economic operator model assertion failed: %', v_problem;
  END IF;
END $$;

COMMIT;
