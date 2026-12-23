-- Regulation (EU) 2025/40, Article 47, read from the official text (Cellar, English).
--   47(1): "The producer, in the case of individual fulfilment of extended producer responsibility obligations, or the producer
--           responsibility organisation entrusted with carrying out those obligations, in the case of collective fulfilment ...,
--           shall apply for an authorisation on fulfilment of extended producer responsibility from the competent authority."
--   47(4): "The producer or the producer responsibility organisation shall notify the competent authority without undue delay of any
--           changes to the information contained in the application for an authorisation, of any changes that concern the terms of
--           the authorisation, or of the permanent cessation of operations."
-- epr_authorisations stores the producer's statement per Member State: not applied for, applied for, or granted. Whether the producer
-- fulfils individually or through an organisation is the statement of producer_epr_status (068); this table is read only for the
-- individual case. epr_authorisation_change_notifications stores a change and the state of its notification. "Without undue delay"
-- sets no number of days and none is invented: a notification not yet made is open (pending), and only the producer's own statement
-- that it was not and will not be made (not_made) is a recorded failure.

BEGIN;

CREATE TABLE epr_authorisations (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  authorisation_status text NOT NULL CHECK (authorisation_status IN ('not_applied', 'applied', 'granted')),
  authority_name text CHECK (authority_name IS NULL OR length(btrim(authority_name)) BETWEEN 1 AND 300),
  authorisation_reference text CHECK (authorisation_reference IS NULL OR length(btrim(authorisation_reference)) BETWEEN 1 AND 128),
  applied_on date CHECK (applied_on IS NULL OR applied_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  granted_on date CHECK (granted_on IS NULL OR granted_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  valid_until date CHECK (valid_until IS NULL OR valid_until BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),

  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  CONSTRAINT epr_authorisations_dates_match_status CHECK (
    (authorisation_status = 'not_applied' AND applied_on IS NULL AND granted_on IS NULL AND valid_until IS NULL AND authorisation_reference IS NULL)
    OR (authorisation_status = 'applied' AND applied_on IS NOT NULL AND granted_on IS NULL AND valid_until IS NULL AND authorisation_reference IS NULL)
    OR (authorisation_status = 'granted' AND granted_on IS NOT NULL AND (applied_on IS NULL OR applied_on <= granted_on) AND (valid_until IS NULL OR valid_until >= granted_on))),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT epr_authorisations_identity UNIQUE (tenant_id, id, operator_id, country_code),
  CONSTRAINT epr_authorisations_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code) REFERENCES epr_authorisations (tenant_id, id, operator_id, country_code),
  CONSTRAINT epr_authorisations_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX epr_authorisations_one_original ON epr_authorisations (tenant_id, operator_id, country_code) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX epr_authorisations_supersedes_once ON epr_authorisations (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX epr_authorisations_by_operator ON epr_authorisations (tenant_id, operator_id, seq);

COMMENT ON TABLE epr_authorisations IS 'Article 47(1): the producer''s statement, per Member State, whether it has applied for the authorisation on fulfilment of extended producer responsibility from the competent authority, and whether it was granted. Read for individual fulfilment only.';
COMMENT ON COLUMN epr_authorisations.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN epr_authorisations.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN epr_authorisations.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN epr_authorisations.operator_id IS 'Article 47(1): "the producer" that applies for the authorisation.';
COMMENT ON COLUMN epr_authorisations.country_code IS 'Article 47(1): the Member State of "the competent authority".';
COMMENT ON COLUMN epr_authorisations.authorisation_status IS 'Article 47(1): not_applied = the producer states it has not applied; applied = it applied; granted = the authority granted it.';
COMMENT ON COLUMN epr_authorisations.authority_name IS 'Article 47(1): the competent authority applied to. Free text.';
COMMENT ON COLUMN epr_authorisations.authorisation_reference IS 'Article 47(1): the reference of the granted authorisation. Granted only.';
COMMENT ON COLUMN epr_authorisations.applied_on IS 'Article 47(1): the day the application was submitted.';
COMMENT ON COLUMN epr_authorisations.granted_on IS 'Article 47(1): the day the authorisation was granted.';
COMMENT ON COLUMN epr_authorisations.valid_until IS 'Article 47(1): the last day the authorisation holds, where it states one. NULL = none stated.';
COMMENT ON COLUMN epr_authorisations.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN epr_authorisations.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same producer and country. NULL for an original record.';
COMMENT ON COLUMN epr_authorisations.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN epr_authorisations.created_at IS 'Not an Article item. When the row was recorded.';

CREATE TABLE epr_authorisation_change_notifications (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  operator_id uuid NOT NULL,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  change_kind text NOT NULL CHECK (change_kind IN ('application_information', 'authorisation_terms', 'permanent_cessation')),
  changed_on date NOT NULL CHECK (changed_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  notification_state text NOT NULL CHECK (notification_state IN ('notified', 'pending', 'not_made')),
  notified_on date CHECK (notified_on IS NULL OR notified_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),

  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  CONSTRAINT epr_authorisation_change_notifications_date_matches_state CHECK (
    (notification_state = 'notified' AND notified_on IS NOT NULL AND notified_on >= changed_on)
    OR (notification_state IN ('pending', 'not_made') AND notified_on IS NULL)),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT epr_authorisation_change_notifications_identity UNIQUE (tenant_id, id, operator_id, country_code),
  CONSTRAINT epr_authorisation_change_notifications_supersedes_same_subject FOREIGN KEY (tenant_id, supersedes_id, operator_id, country_code) REFERENCES epr_authorisation_change_notifications (tenant_id, id, operator_id, country_code),
  CONSTRAINT epr_authorisation_change_notifications_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX epr_authorisation_change_notifications_one_original ON epr_authorisation_change_notifications (tenant_id, operator_id, country_code, change_kind, changed_on) WHERE supersedes_id IS NULL;
CREATE UNIQUE INDEX epr_authorisation_change_notifications_supersedes_once ON epr_authorisation_change_notifications (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX epr_authorisation_change_notifications_by_operator ON epr_authorisation_change_notifications (tenant_id, operator_id, seq);

COMMENT ON TABLE epr_authorisation_change_notifications IS 'Article 47(4): a change to the information in the application for an authorisation, to the terms of the authorisation, or the permanent cessation of operations, as stated by the producer, with the state of the notification of the competent authority.';
COMMENT ON COLUMN epr_authorisation_change_notifications.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN epr_authorisation_change_notifications.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN epr_authorisation_change_notifications.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN epr_authorisation_change_notifications.operator_id IS 'Article 47(4): "the producer" that notifies.';
COMMENT ON COLUMN epr_authorisation_change_notifications.country_code IS 'Article 47(4): the Member State whose competent authority is notified.';
COMMENT ON COLUMN epr_authorisation_change_notifications.change_kind IS 'Article 47(4): application_information = "changes to the information contained in the application"; authorisation_terms = "changes that concern the terms of the authorisation"; permanent_cessation = "the permanent cessation of operations".';
COMMENT ON COLUMN epr_authorisation_change_notifications.changed_on IS 'Article 47(4): the day the change occurred, as stated by the producer.';
COMMENT ON COLUMN epr_authorisation_change_notifications.notification_state IS 'Article 47(4): notified = the authority was notified (notified_on); pending = not yet notified, "without undue delay" sets no number of days; not_made = the producer states it did not and will not notify.';
COMMENT ON COLUMN epr_authorisation_change_notifications.notified_on IS 'Article 47(4): the day the competent authority was notified. NULL unless the state is notified.';
COMMENT ON COLUMN epr_authorisation_change_notifications.evidence_id IS 'Not an Article item. The stored file that documents the statement; set to NULL when that file is deleted.';
COMMENT ON COLUMN epr_authorisation_change_notifications.supersedes_id IS 'Not an Article item. The record this row corrects, which concerns the same producer and country. NULL for an original record.';
COMMENT ON COLUMN epr_authorisation_change_notifications.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN epr_authorisation_change_notifications.created_at IS 'Not an Article item. When the row was recorded.';
-- The demonstration reset (079) deletes these two tables by name, ahead of economic_operators; the packaging-scoped tables of 082 and 083 go with the packaging rows.
GRANT SELECT, DELETE ON epr_authorisations, epr_authorisation_change_notifications TO openppwr_security_owner;

-- Row-level security, grants, the standing-rows view and audit actions: the same statements as on every append-only register.
DO $rls$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['epr_authorisations', 'epr_authorisation_change_notifications']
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
  ('packaging.epr_authorisation_recorded', 'openppwr_app'),
  ('packaging.epr_authorisation_corrected', 'openppwr_app'),
  ('packaging.epr_authorisation_change_recorded', 'openppwr_app'),
  ('packaging.epr_authorisation_change_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- Assertions: the migration proves the protection is in place instead of assuming that writing it was enough.
DO $assert$
DECLARE
  v_table text;
  v_flags record;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['epr_authorisations', 'epr_authorisation_change_notifications']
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
