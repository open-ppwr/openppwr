-- SPDX-License-Identifier: Apache-2.0
-- 073 - Article 29: the classification of transport packaging and of the flow it serves
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 29(1)  from 1 January 2030, operators that use transport packaging, or sales packaging used for transporting
--                  products, "in the form of pallets, foldable-plastic boxes, boxes, trays, plastic crates, intermediate bulk
--                  containers, pails, drums and canisters of any size or material, including flexible formats or pallet wrappings
--                  or straps for stabilisation and protection of products put on pallets during transport" shall ensure that at
--                  least 40 % of such packaging in total is reusable packaging within a re-use system.
--   Article 29(2)  "between different sites on which the operator performs its activity, or between any of the sites [...] and the
--                  sites of any other linked enterprise or partner enterprise": "shall ensure that such packaging is reusable
--                  within a re-use system".
--   Article 29(3)  to deliver products "to another economic operator within the same Member State": the same.
--   Article 29(4)  paragraphs 1, 2 and 3 do not apply to packaging (a) used for dangerous goods under Directive 2008/68/EC; (b) for
--                  large-scale machinery, equipment and commodities custom-designed to the order; (c) in flexible format in direct
--                  contact with food and feed; (d) in the form of cardboard boxes.
--   Decision (EU) 2026/429 (Article 29(18), point (a); in force 26 May 2026): operators that use pallet wrappings or straps for
--                  stabilisation and protection of products put on pallets during transport are exempt from the requirements of
--                  Article 29(2) and (3).
--
-- One append-only register like 056-061: a row states what an operator said, a correction is a new row that names the row it
-- replaces (`supersedes_id`), `openppwr_app` holds SELECT and INSERT only. The result read from it is information only; the 40 %
-- and 10 % shares are not computed, because "equivalent units" are defined by the implementing act of Article 30(3), which has not
-- been adopted.

BEGIN;

CREATE TABLE transport_packaging_classifications (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  flow_kind text NOT NULL CHECK (flow_kind IN ('between_own_sites', 'to_linked_or_partner_enterprise', 'to_other_operator_same_member_state', 'other_flow')),
  transport_format text NOT NULL CHECK (transport_format IN ('pallet', 'foldable_plastic_box', 'box', 'tray', 'plastic_crate', 'intermediate_bulk_container', 'pail', 'drum', 'canister', 'flexible_format', 'pallet_wrapping_or_strap', 'not_listed_in_art_29_1')),
  transport_use boolean,
  pallet_stabilisation_use boolean,
  dangerous_goods boolean,
  custom_designed_machinery boolean,
  flexible_food_feed_contact boolean,
  cardboard_box boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT transport_packaging_classifications_stabilisation_wrapping_only CHECK (pallet_stabilisation_use IS NULL OR transport_format = 'pallet_wrapping_or_strap'),
  CONSTRAINT transport_packaging_classifications_food_contact_flexible_only CHECK (flexible_food_feed_contact IS NULL OR transport_format = 'flexible_format'),
  CONSTRAINT transport_packaging_classifications_cardboard_box_only CHECK (cardboard_box IS NULL OR transport_format = 'box'),
  CONSTRAINT transport_packaging_classifications_identity UNIQUE (tenant_id, id, packaging_id, flow_kind),
  CONSTRAINT transport_packaging_classifications_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, flow_kind) REFERENCES transport_packaging_classifications (tenant_id, id, packaging_id, flow_kind),
  CONSTRAINT transport_packaging_classifications_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX transport_packaging_classifications_one_original ON transport_packaging_classifications (tenant_id, packaging_id, flow_kind) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX transport_packaging_classifications_supersedes_once ON transport_packaging_classifications (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX transport_packaging_classifications_by_subject ON transport_packaging_classifications (tenant_id, packaging_id, seq);

COMMENT ON TABLE transport_packaging_classifications IS 'Article 29: the form of a transport packaging, the flow it serves (own sites, linked or partner enterprises, another operator in the same Member State, other) and the facts of Article 29(4) that exclude it and of Decision (EU) 2026/429 that exempt it. A packaging may serve more than one flow. Append-only; a correction is a new row naming the row it replaces; one current row per packaging and flow.';
COMMENT ON COLUMN transport_packaging_classifications.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN transport_packaging_classifications.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN transport_packaging_classifications.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN transport_packaging_classifications.packaging_id IS 'Article 29(1): the transport packaging, or sales packaging used for transporting products, that is classified.';
COMMENT ON COLUMN transport_packaging_classifications.flow_kind IS 'Article 29(2) and (3): between_own_sites and to_linked_or_partner_enterprise = Article 29(2); to_other_operator_same_member_state = Article 29(3); other_flow = the remaining use, to which only the share of Article 29(1) applies.';
COMMENT ON COLUMN transport_packaging_classifications.transport_format IS 'Article 29(1): the form of the packaging, as listed ("pallets, foldable-plastic boxes, boxes, trays, plastic crates, intermediate bulk containers, pails, drums and canisters [...] including flexible formats or pallet wrappings or straps"); not_listed_in_art_29_1 = the operator states that no listed form applies.';
COMMENT ON COLUMN transport_packaging_classifications.transport_use IS 'Article 29(1): whether the packaging is used as "transport packaging, or sales packaging used for transporting products". NULL = not stated.';
COMMENT ON COLUMN transport_packaging_classifications.pallet_stabilisation_use IS 'Decision (EU) 2026/429, Article 1, and Article 29(1): whether the wrapping or strap serves "stabilisation and protection of products put on pallets during transport". Only for the form pallet_wrapping_or_strap. NULL = not stated.';
COMMENT ON COLUMN transport_packaging_classifications.dangerous_goods IS 'Article 29(4), point (a): whether the packaging is "used for the transportation of dangerous goods in accordance with Directive 2008/68/EC". NULL = not stated.';
COMMENT ON COLUMN transport_packaging_classifications.custom_designed_machinery IS 'Article 29(4), point (b): whether the packaging is used for "large-scale machinery, equipment and commodities for which packaging is custom-designed to fit the individual requirements of the economic operator that made the order". NULL = not stated.';
COMMENT ON COLUMN transport_packaging_classifications.flexible_food_feed_contact IS 'Article 29(4), point (c): whether the packaging is "in flexible format that is used for transportation and that is in direct contact with food and feed". Only for the form flexible_format. NULL = not stated.';
COMMENT ON COLUMN transport_packaging_classifications.cardboard_box IS 'Article 29(4), point (d): whether the packaging is "in the form of cardboard boxes". Only for the form box. NULL = not stated.';
COMMENT ON COLUMN transport_packaging_classifications.stated_on IS 'Article 29: the date the operator stated the classification.';
COMMENT ON COLUMN transport_packaging_classifications.evidence_id IS 'Article 29: the stored file that documents the classification (the Regulation names no form of proof). Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN transport_packaging_classifications.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and flow. NULL for an original record.';
COMMENT ON COLUMN transport_packaging_classifications.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN transport_packaging_classifications.created_at IS 'Not an Article item. When the row was recorded.';

-- Row-level security, forced, and the grants of an append-only register: SELECT and INSERT for the request-serving role.
DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['transport_packaging_classifications']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

-- The standing state of each register: the rows that no other row replaces.
CREATE VIEW transport_packaging_classifications_current WITH (security_invoker = true) AS
  SELECT r.* FROM transport_packaging_classifications r
   WHERE NOT EXISTS (SELECT 1 FROM transport_packaging_classifications s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

REVOKE ALL ON transport_packaging_classifications_current FROM PUBLIC;
GRANT SELECT ON transport_packaging_classifications_current TO openppwr_app;

-- The audit actions the routes write; an action that is not registered rolls the whole write back.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.transport_classification_recorded', 'openppwr_app'),
  ('packaging.transport_classification_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_name text;
  v_tables text[] := ARRAY['transport_packaging_classifications'];
  v_views text[] := ARRAY['transport_packaging_classifications_current'];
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
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_table || '_supersedes_once'
       AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "replace only once" index of % is missing or is not unique and partial', v_table;
    END IF;
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_table || '_one_original'
       AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "one original per subject" index of % is missing or is not unique and partial', v_table;
    END IF;
    SELECT count(*) INTO v_count FROM pg_constraint WHERE conname = v_table || '_supersedes_same_subject' AND contype = 'f';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the supersede foreign key of % is missing', v_table;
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

  IF (SELECT count(*) FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND action_pattern IN ('packaging.transport_classification_recorded', 'packaging.transport_classification_corrected')) <> 2 THEN
    RAISE EXCEPTION 'recording or correcting one of these records would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
