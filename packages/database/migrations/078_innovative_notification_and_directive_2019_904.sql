-- SPDX-License-Identifier: Apache-2.0
-- 078 - Innovative packaging notification (Article 6(10)) and Directive (EU) 2019/904 Part B items (Article 67(5))
--
-- Not an Article item. Two further append-only registers.
--
--   0. corrective_measures gains the order basis and deadline of a measure a market surveillance authority ordered (Articles 58 and 60), and epr_registration_change_notifications records the notification of a changed EPR registration (Article 44(12)).
--   1. innovative_packaging_notifications: Article 6(10) lets innovative packaging be made available up to five years from the end
--      of the calendar year in which it was placed on the market, provided the authority was notified before placing it on the
--      market, with a timeline. The register stores the dates and the timeline statement; the end of the period is computed, never
--      stored.
--   2. directive_2019_904_part_b_classifications: Article 67(5) amends Part B of the Annex to Directive (EU) 2019/904 (the items
--      whose restriction sits in Article 5 of that Directive and in national law). The register is a classification the operator
--      states; it is a group of its own and no K1 rule reads it, because the Regulation gives no duty to an economic operator in
--      that paragraph.

BEGIN;

CREATE TABLE innovative_packaging_notifications (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  placed_on_market_on date CHECK (placed_on_market_on IS NULL OR placed_on_market_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  notified_on date CHECK (notified_on IS NULL OR notified_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  timeline_included boolean,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT innovative_packaging_notifications_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT innovative_packaging_notifications_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES innovative_packaging_notifications (tenant_id, id, packaging_id),
  CONSTRAINT innovative_packaging_notifications_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX innovative_packaging_notifications_one_original ON innovative_packaging_notifications (tenant_id, packaging_id) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX innovative_packaging_notifications_supersedes_once ON innovative_packaging_notifications (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX innovative_packaging_notifications_by_packaging ON innovative_packaging_notifications (tenant_id, packaging_id, seq);

COMMENT ON TABLE innovative_packaging_notifications IS 'Article 6(10): the notification of innovative packaging to the competent authority - when it was placed on the market, when the authority was notified and whether the notification included a timeline. One original per packaging; a correction is a new row.';
COMMENT ON COLUMN innovative_packaging_notifications.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN innovative_packaging_notifications.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN innovative_packaging_notifications.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN innovative_packaging_notifications.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN innovative_packaging_notifications.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and subject. NULL for an original record.';
COMMENT ON COLUMN innovative_packaging_notifications.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN innovative_packaging_notifications.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN innovative_packaging_notifications.packaging_id IS 'Article 6(10): the innovative packaging the notification concerns.';
COMMENT ON COLUMN innovative_packaging_notifications.placed_on_market_on IS 'Article 6(10): the date the packaging was placed on the market; the five years run from the end of that calendar year. NULL = not stated.';
COMMENT ON COLUMN innovative_packaging_notifications.notified_on IS 'Article 6(10): the date the competent authority was notified; the text requires it before the packaging is placed on the market. NULL = not stated.';
COMMENT ON COLUMN innovative_packaging_notifications.timeline_included IS 'Article 6(10): whether the notification included a timeline for the period. NULL = not stated.';
COMMENT ON COLUMN innovative_packaging_notifications.stated_on IS 'Article 6(10): the date the operator made the statement.';

CREATE VIEW innovative_packaging_notifications_current WITH (security_invoker = true) AS
  SELECT r.* FROM innovative_packaging_notifications r
   WHERE NOT EXISTS (SELECT 1 FROM innovative_packaging_notifications s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

CREATE TABLE directive_2019_904_part_b_classifications (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  part_b_item text NOT NULL CHECK (part_b_item IN ('point_7_food_containers_eps_xps', 'point_8_beverage_containers_eps_xps', 'point_9_cups_for_beverages_eps_xps', 'point_10_shrink_wrap_for_luggage_airports_train_stations', 'point_11_chips_of_polystyrene_and_other_plastics', 'point_12_multipack_plastic_rings_grouped_packaging')),
  applies boolean NOT NULL,
  stated_on date NOT NULL CHECK (stated_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT directive_2019_904_part_b_classifications_identity UNIQUE (tenant_id, id, packaging_id, part_b_item),
  CONSTRAINT directive_2019_904_part_b_classifications_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, packaging_id, part_b_item) REFERENCES directive_2019_904_part_b_classifications (tenant_id, id, packaging_id, part_b_item),
  CONSTRAINT directive_2019_904_part_b_classifications_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX directive_2019_904_part_b_classifications_one_original ON directive_2019_904_part_b_classifications (tenant_id, packaging_id, part_b_item) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX directive_2019_904_part_b_classifications_supersedes_once ON directive_2019_904_part_b_classifications (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX directive_2019_904_part_b_classifications_by_packaging ON directive_2019_904_part_b_classifications (tenant_id, packaging_id, seq);

COMMENT ON TABLE directive_2019_904_part_b_classifications IS 'Article 67(5): the operator''s statement that a packaging is, or is not, an item listed in Part B of the Annex to Directive (EU) 2019/904 as amended by Article 67(5). Classification only: no rule reads it. Append-only; a correction is a new row.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and subject. NULL for an original record.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.packaging_id IS 'Article 67(5): the packaging the classification concerns.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.part_b_item IS 'Article 67(5): the Part B point (7 to 12 of Part B of the Annex to Directive (EU) 2019/904 as amended by Article 67(5)); the Directive text governs.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.applies IS 'Article 67(5): true when the operator states the packaging is that item, false when it states it is not.';
COMMENT ON COLUMN directive_2019_904_part_b_classifications.stated_on IS 'Article 67(5): the date the operator made the statement.';

CREATE VIEW directive_2019_904_part_b_classifications_current WITH (security_invoker = true) AS
  SELECT r.* FROM directive_2019_904_part_b_classifications r
   WHERE NOT EXISTS (SELECT 1 FROM directive_2019_904_part_b_classifications s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

CREATE TABLE epr_registration_change_notifications (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  changed_on date NOT NULL CHECK (changed_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  notified_on date CHECK (notified_on IS NULL OR notified_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT epr_registration_change_notifications_identity UNIQUE (tenant_id, id, operator_id),
  CONSTRAINT epr_registration_change_notifications_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id) REFERENCES epr_registration_change_notifications (tenant_id, id, operator_id),
  CONSTRAINT epr_registration_change_notifications_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX epr_registration_change_notifications_one_original ON epr_registration_change_notifications (tenant_id, operator_id, country_code, changed_on) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX epr_registration_change_notifications_supersedes_once ON epr_registration_change_notifications (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX epr_registration_change_notifications_by_packaging ON epr_registration_change_notifications (tenant_id, operator_id, seq);

COMMENT ON TABLE epr_registration_change_notifications IS 'Article 44(12): a change to the information in a producer registration in a Member State, as stated by a person: the day the information changed (changed_on) and, once done, the day the competent authority was notified (notified_on, NULL until then). The product does not infer a change from a corrected status row. One row per change; a correction is a new row.';
COMMENT ON COLUMN epr_registration_change_notifications.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN epr_registration_change_notifications.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN epr_registration_change_notifications.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN epr_registration_change_notifications.changed_on IS 'Article 44(12): the day on which the information contained in the registration changed, as stated by the person who made the change.';
COMMENT ON COLUMN epr_registration_change_notifications.notified_on IS 'Article 44(12): the day the competent authority was notified of the change; NULL while the notification is not yet made.';
COMMENT ON COLUMN epr_registration_change_notifications.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN epr_registration_change_notifications.supersedes_id IS 'Not an Article item. The record this row corrects, which must concern the same packaging and subject. NULL for an original record.';
COMMENT ON COLUMN epr_registration_change_notifications.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN epr_registration_change_notifications.created_at IS 'Not an Article item. When the row was recorded.';
COMMENT ON COLUMN epr_registration_change_notifications.operator_id IS 'Article 44(12): the producer whose registration changed.';
COMMENT ON COLUMN epr_registration_change_notifications.country_code IS 'Article 44(12): the Member State whose competent authority was notified.';

CREATE VIEW epr_registration_change_notifications_current WITH (security_invoker = true) AS
  SELECT r.* FROM epr_registration_change_notifications r
   WHERE NOT EXISTS (SELECT 1 FROM epr_registration_change_notifications s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

ALTER TABLE corrective_measures
  ADD COLUMN authority_order_basis text CHECK (authority_order_basis IS NULL OR authority_order_basis IN ('article_58_non_compliance', 'article_60_risk_although_compliant')),
  ADD COLUMN authority_deadline_on date CHECK (authority_deadline_on IS NULL OR authority_deadline_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  ADD CONSTRAINT corrective_measures_deadline_needs_order CHECK (authority_deadline_on IS NULL OR authority_order_basis IS NOT NULL);
COMMENT ON COLUMN corrective_measures.authority_order_basis IS 'Articles 58(1) and 60(1): set when the measure was ORDERED by a market surveillance authority - article_58_non_compliance (non-compliant packaging, 58(1) third subparagraph and 58(4)) or article_60_risk_although_compliant (compliant packaging that presents a risk, 60(1) and 60(3)). NULL = taken on the operator''s own account or not stated.';
COMMENT ON COLUMN corrective_measures.authority_deadline_on IS 'Articles 58(1) and 60(1)(a): the period "prescribed by the market surveillance authorities" for the ordered measure, as the date it ends. NULL = no deadline stated.';
CREATE OR REPLACE VIEW corrective_measures_current WITH (security_invoker = true) AS
  SELECT m.* FROM corrective_measures m
   WHERE NOT EXISTS (SELECT 1 FROM corrective_measures s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id);

-- Migration 066 added authority_requests.acting_role, but the view was created by 052 with its column list frozen, so the role
-- never reached the assessment. Replaced here (new columns only appear at the end, existing ones keep their position).
CREATE OR REPLACE VIEW authority_requests_current WITH (security_invoker = true) AS
  SELECT r.* FROM authority_requests r
   WHERE NOT EXISTS (SELECT 1 FROM authority_requests s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

DO $rls$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['innovative_packaging_notifications', 'directive_2019_904_part_b_classifications', 'epr_registration_change_notifications']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

REVOKE ALL ON innovative_packaging_notifications_current, directive_2019_904_part_b_classifications_current, epr_registration_change_notifications_current FROM PUBLIC;
GRANT SELECT ON innovative_packaging_notifications_current, directive_2019_904_part_b_classifications_current, epr_registration_change_notifications_current TO openppwr_app;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.epr_registration_change_notification_recorded', 'openppwr_app'),
  ('packaging.epr_registration_change_notification_corrected', 'openppwr_app'),
  ('packaging.innovative_notification_recorded', 'openppwr_app'),
  ('packaging.innovative_notification_corrected', 'openppwr_app'),
  ('packaging.directive_2019_904_classification_recorded', 'openppwr_app'),
  ('packaging.directive_2019_904_classification_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

DO $assert$
DECLARE
  v_table text; v_flags record; v_count integer; v_problem text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['innovative_packaging_notifications', 'directive_2019_904_part_b_classifications', 'epr_registration_change_notifications']
  LOOP
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = v_table::regclass;
    IF NOT v_flags.enabled OR NOT v_flags.forced THEN RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table; END IF;
    IF NOT has_table_privilege('openppwr_app', v_table, 'SELECT') OR NOT has_table_privilege('openppwr_app', v_table, 'INSERT') THEN
      RAISE EXCEPTION 'openppwr_app cannot read and insert %', v_table; END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE')
       OR has_table_privilege('openppwr_app', v_table, 'TRUNCATE') OR has_any_column_privilege('openppwr_app', v_table, 'UPDATE') THEN
      RAISE EXCEPTION 'openppwr_app must not update, delete or truncate %: the records are append-only', v_table; END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN RAISE EXCEPTION 'PUBLIC can read %', v_table; END IF;
    SELECT count(*) INTO v_count FROM pg_indexes WHERE schemaname = 'public' AND indexname = v_table || '_supersedes_once' AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
    IF v_count <> 1 THEN RAISE EXCEPTION 'the "replace only once" index of % is missing', v_table; END IF;
    SELECT count(*) INTO v_count FROM pg_indexes WHERE schemaname = 'public' AND indexname = v_table || '_one_original' AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NULL%';
    IF v_count <> 1 THEN RAISE EXCEPTION 'the "one original" index of % is missing', v_table; END IF;
    SELECT string_agg(a.attname, ', ') INTO v_problem FROM pg_attribute a
     WHERE a.attrelid = v_table::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+|Annex [IVX]+|Not an Article item)';
    IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'columns of % without a provision reference: %', v_table, v_problem; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = (v_table || '_current')::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '%_current is not security_invoker', v_table; END IF;
  END LOOP;
  IF (SELECT count(*) FROM audit_action_registry WHERE action_pattern IN ('packaging.epr_registration_change_notification_recorded', 'packaging.epr_registration_change_notification_corrected', 'packaging.innovative_notification_recorded', 'packaging.innovative_notification_corrected', 'packaging.directive_2019_904_classification_recorded', 'packaging.directive_2019_904_classification_corrected')) <> 6 THEN
    RAISE EXCEPTION 'audit actions of migration 078 are not registered'; END IF;
END
$assert$;

COMMIT;
