-- 052: corrective measures (Article 15(8)) and requests from a national authority (Article 15(10)).
--
-- Regulation (EU) 2025/40, text read from the official source (publications.europa.eu/resource/celex/32025R0040):
--
--   Article 15(8)   "Manufacturers who consider or have reason to believe that packaging which they have placed on
--                   the market from the date of entry into force of this Regulation is not in conformity with one or
--                   more of the applicable requirements laid down in or pursuant to Articles 5 to 12 shall
--                   immediately take the corrective measures necessary to bring that packaging into conformity, to
--                   withdraw it or to recall it, as appropriate. Manufacturers shall immediately inform the market
--                   surveillance authority of the Member State in which they made the packaging available of the
--                   suspected non-compliance and of the corrective measures taken."
--   Article 15(10)  "Manufacturers shall, upon a reasoned request from a national authority, provide all the
--                   information and documentation necessary to demonstrate the conformity of the packaging [...] in
--                   one or more languages which can be easily understood by that authority. That information and
--                   documentation shall be provided in electronic form and, on request, in paper form. The relevant
--                   documents shall be made available within 10 days of receipt of the request from the national
--                   authority."
--
-- What the text fixes and what it leaves open, because the model below follows it and not a plan:
--
--   * The period of Article 15(10) is 10 days, counted from receipt. It is stored per request
--     (`response_period_days`, default 10) and the due date is a GENERATED column, so the date an operator reads is
--     computed by the database from the date of receipt and cannot be typed in wrongly. "Days" is not qualified as
--     working days in the text; the due date is received_on + 10 calendar days.
--   * Article 15(8) states no number of days: the duty is "immediately", for both the measure and the notification.
--     No deadline is invented for it. What the record keeps is the date the non-conformity was identified, the date
--     the measure was taken and the date each authority was informed, so the interval is read from facts and not
--     from a threshold the regulation does not contain.
--   * Article 15(8) addresses the market surveillance authority "of the Member State in which they made the packaging
--     available" - one authority per Member State, possibly several. Notifications are therefore their own table, one
--     row per authority informed, and not a flag on the measure.
--   * Article 15(8) says nothing about language. Article 15(10) does ("one or more languages which can be easily
--     understood by that authority"), so languages are recorded on the request and on the response only.
--
-- Missing data is null here and never a default: an unanswered request has no response row, a measure whose date was
-- not stated has a null date, and no column answers "was it on time" with false for want of an answer.
--
-- Shape: the same as migration 050, and for the same reason. Every table is append-only. A correction is a new row
-- naming the row it replaces (`supersedes_id`), a unique index lets a row be replaced once, and `openppwr_app` holds
-- SELECT and INSERT and nothing else. A record of what an operator did about non-conforming packaging, and when, is
-- worth something to an authority only if it cannot be quietly rewritten.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------
-- 1. Corrective measures (Article 15(8)).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE corrective_measures (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  -- Insertion order, strictly increasing. A timestamp can tie inside one transaction; this cannot.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  nonconformity_description text NOT NULL CHECK (length(btrim(nonconformity_description)) BETWEEN 1 AND 4000),
  requirement_reference text CHECK (requirement_reference IS NULL OR length(btrim(requirement_reference)) BETWEEN 1 AND 500),
  nonconformity_identified_on date NOT NULL CHECK (nonconformity_identified_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  measure_kind text NOT NULL CHECK (measure_kind IN ('bring_into_conformity', 'withdrawal', 'recall')),
  measure_description text CHECK (measure_description IS NULL OR length(btrim(measure_description)) BETWEEN 1 AND 4000),
  measure_taken_on date CHECK (measure_taken_on IS NULL OR measure_taken_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  affected_scope_description text CHECK (affected_scope_description IS NULL OR length(btrim(affected_scope_description)) BETWEEN 1 AND 2000),
  acting_operator_id uuid,
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, acting_operator_id) REFERENCES economic_operators (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT corrective_measures_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT corrective_measures_identity_dated UNIQUE (tenant_id, id, packaging_id, nonconformity_identified_on),
  -- A correction names a measure of the same packaging, so it cannot be pointed at another packaging's record.
  CONSTRAINT corrective_measures_supersedes_same_packaging
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES corrective_measures (tenant_id, id, packaging_id),
  CONSTRAINT corrective_measures_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id),
  -- A measure cannot precede the finding that called for it.
  CONSTRAINT corrective_measures_taken_after_identified CHECK (measure_taken_on IS NULL OR measure_taken_on >= nonconformity_identified_on)
);

CREATE UNIQUE INDEX corrective_measures_supersedes_once ON corrective_measures (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX corrective_measures_by_packaging ON corrective_measures (tenant_id, packaging_id, seq);

COMMENT ON TABLE corrective_measures IS 'Article 15(8): a corrective measure taken for packaging the manufacturer considers or has reason to believe is not in conformity - what was found, when, what was done and when. Append-only; a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN corrective_measures.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN corrective_measures.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN corrective_measures.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN corrective_measures.packaging_id IS 'Article 15(8): "that packaging" - the packaging placed on the market that is not in conformity.';
COMMENT ON COLUMN corrective_measures.nonconformity_description IS 'Article 15(8): "suspected non-compliance" - what the manufacturer considers or has reason to believe is not in conformity.';
COMMENT ON COLUMN corrective_measures.requirement_reference IS 'Article 15(8): "one or more of the applicable requirements laid down in or pursuant to Articles 5 to 12" - the requirement concerned. NULL = not stated.';
COMMENT ON COLUMN corrective_measures.nonconformity_identified_on IS 'Article 15(8): the moment the manufacturer "consider[s] or ha[s] reason to believe" the packaging is not in conformity; "immediately" is counted from it. The text sets no number of days.';
COMMENT ON COLUMN corrective_measures.measure_kind IS 'Article 15(8): "bring that packaging into conformity, to withdraw it or to recall it" - the three measures the paragraph names (bring_into_conformity, withdrawal, recall).';
COMMENT ON COLUMN corrective_measures.measure_description IS 'Article 15(8): "the corrective measures taken" - what was done, in the operator''s words. NULL = not stated.';
COMMENT ON COLUMN corrective_measures.measure_taken_on IS 'Article 15(8): when the measure was taken ("immediately"). NULL = not established; it is never read as zero days and never as "on time".';
COMMENT ON COLUMN corrective_measures.affected_scope_description IS 'Article 15(8): which packaging "which they have placed on the market" is affected (batch, type or period). NULL = not stated.';
COMMENT ON COLUMN corrective_measures.acting_operator_id IS 'Article 15(8): the manufacturer that takes the measure ("Manufacturers who consider [...] shall"). NULL = not stated.';
COMMENT ON COLUMN corrective_measures.evidence_id IS 'Article 15(8): the stored file that documents the measure. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN corrective_measures.supersedes_id IS 'Not an Article item. The record this row corrects, which must belong to the same packaging. NULL for an original record.';
COMMENT ON COLUMN corrective_measures.recorded_by IS 'Not an Article item. Identity that recorded the measure.';
COMMENT ON COLUMN corrective_measures.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 2. Notifications to the market surveillance authority (Article 15(8), second sentence).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE corrective_measure_notifications (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  measure_id uuid NOT NULL,
  packaging_id text NOT NULL,
  measure_identified_on date NOT NULL,
  authority_member_state text NOT NULL CHECK (authority_member_state ~ '^[A-Z]{2}$'),
  authority_name text CHECK (authority_name IS NULL OR length(btrim(authority_name)) BETWEEN 1 AND 300),
  notified_on date NOT NULL CHECK (notified_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  notification_reference text CHECK (notification_reference IS NULL OR length(btrim(notification_reference)) BETWEEN 1 AND 500),
  informed_of_non_compliance boolean NOT NULL,
  informed_of_measures boolean NOT NULL,
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  -- The measure, its packaging and its finding date travel with the notification, so the database - not the
  -- handler - refuses a notification that predates the finding and one aimed at another packaging's measure.
  FOREIGN KEY (tenant_id, measure_id, packaging_id, measure_identified_on)
    REFERENCES corrective_measures (tenant_id, id, packaging_id, nonconformity_identified_on) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT corrective_measure_notifications_identity UNIQUE (tenant_id, id, measure_id),
  CONSTRAINT corrective_measure_notifications_supersedes_same_measure
    FOREIGN KEY (tenant_id, supersedes_id, measure_id) REFERENCES corrective_measure_notifications (tenant_id, id, measure_id),
  CONSTRAINT corrective_measure_notifications_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id),
  CONSTRAINT corrective_measure_notifications_after_identified CHECK (notified_on >= measure_identified_on)
);

CREATE UNIQUE INDEX corrective_measure_notifications_supersedes_once
  ON corrective_measure_notifications (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX corrective_measure_notifications_by_measure ON corrective_measure_notifications (tenant_id, measure_id, seq);

COMMENT ON TABLE corrective_measure_notifications IS 'Article 15(8), second sentence: the manufacturer "shall immediately inform the market surveillance authority of the Member State in which they made the packaging available". One row per authority informed. Append-only. No row means not recorded, which is not "not notified".';
COMMENT ON COLUMN corrective_measure_notifications.tenant_id IS 'Not an Article item. Tenant that owns the row.';
COMMENT ON COLUMN corrective_measure_notifications.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN corrective_measure_notifications.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN corrective_measure_notifications.measure_id IS 'Article 15(8): "the corrective measures taken" - the measure the authority was informed about.';
COMMENT ON COLUMN corrective_measure_notifications.packaging_id IS 'Article 15(8): "that packaging" - repeated from the measure so a notification cannot name another packaging''s measure.';
COMMENT ON COLUMN corrective_measure_notifications.measure_identified_on IS 'Article 15(8): date the non-conformity was identified, repeated from the measure so that "immediately inform" cannot be recorded as preceding the finding.';
COMMENT ON COLUMN corrective_measure_notifications.authority_member_state IS 'Article 15(8): "the Member State in which they made the packaging available" - ISO 3166-1 alpha-2 code of the Member State whose authority was informed.';
COMMENT ON COLUMN corrective_measure_notifications.authority_name IS 'Article 15(8): "the market surveillance authority" informed. NULL = not stated.';
COMMENT ON COLUMN corrective_measure_notifications.notified_on IS 'Article 15(8): when the authority was informed ("immediately"). The text sets no number of days.';
COMMENT ON COLUMN corrective_measure_notifications.notification_reference IS 'Article 15(8): the authority''s or the operator''s reference for the notification, where one exists. NULL = not stated.';
COMMENT ON COLUMN corrective_measure_notifications.informed_of_non_compliance IS 'Article 15(8): the notification covered "the suspected non-compliance". Stated by the operator; there is no default.';
COMMENT ON COLUMN corrective_measure_notifications.informed_of_measures IS 'Article 15(8): the notification covered "the corrective measures taken". Stated by the operator; there is no default.';
COMMENT ON COLUMN corrective_measure_notifications.evidence_id IS 'Article 15(8): the stored file that documents the notification. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN corrective_measure_notifications.supersedes_id IS 'Not an Article item. The notification this row corrects, which must belong to the same measure. NULL for an original record.';
COMMENT ON COLUMN corrective_measure_notifications.recorded_by IS 'Not an Article item. Identity that recorded the notification.';
COMMENT ON COLUMN corrective_measure_notifications.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 3. Requests from a national authority (Article 15(10)).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE authority_requests (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  packaging_id text NOT NULL,
  received_on date NOT NULL CHECK (received_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  authority_name text NOT NULL CHECK (length(btrim(authority_name)) BETWEEN 1 AND 300),
  authority_member_state text NOT NULL CHECK (authority_member_state ~ '^[A-Z]{2}$'),
  request_reference text CHECK (request_reference IS NULL OR length(btrim(request_reference)) BETWEEN 1 AND 500),
  subject_description text NOT NULL CHECK (length(btrim(subject_description)) BETWEEN 1 AND 4000),
  request_reasons text CHECK (request_reasons IS NULL OR length(btrim(request_reasons)) BETWEEN 1 AND 4000),
  authority_languages text[] CHECK (authority_languages IS NULL OR (cardinality(authority_languages) BETWEEN 1 AND 24
                                    AND array_to_string(authority_languages, ',') ~ '^[a-z]{2,3}(,[a-z]{2,3})*$')),
  -- The upper bound is the statutory period itself, not a generous range. Article 15(10) says "within 10
  -- days" and provides for no extension, so a longer period has no basis in the text and would let a late
  -- answer read as a timely one. A shorter period is permitted because an operator may hold itself to more
  -- than the law requires; the column is still stored per request so that changing it later cannot rewrite
  -- the deadline of a request already received.
  response_period_days integer NOT NULL DEFAULT 10 CHECK (response_period_days BETWEEN 1 AND 10),
  -- Computed by the database, never typed: the date of receipt plus the period. A column that could be written
  -- would be a second source for a date the regulation already determines.
  response_due_on date GENERATED ALWAYS AS (received_on + response_period_days) STORED,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT authority_requests_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT authority_requests_identity_dated UNIQUE (tenant_id, id, packaging_id, received_on),
  CONSTRAINT authority_requests_supersedes_same_packaging
    FOREIGN KEY (tenant_id, supersedes_id, packaging_id) REFERENCES authority_requests (tenant_id, id, packaging_id),
  CONSTRAINT authority_requests_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

CREATE UNIQUE INDEX authority_requests_supersedes_once ON authority_requests (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX authority_requests_by_packaging ON authority_requests (tenant_id, packaging_id, seq);
CREATE INDEX authority_requests_by_due_date ON authority_requests (tenant_id, response_due_on);

COMMENT ON TABLE authority_requests IS 'Article 15(10): a reasoned request from a national authority for the information and documentation that demonstrate the conformity of the packaging. The response is due within 10 days of receipt. Append-only; a correction is a new row naming the row it replaces.';
COMMENT ON COLUMN authority_requests.tenant_id IS 'Not an Article item. Tenant that owns the row.';
COMMENT ON COLUMN authority_requests.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN authority_requests.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN authority_requests.packaging_id IS 'Article 15(10): "the conformity of the packaging" - the packaging the request concerns. One row per packaging; a request that names several is recorded once for each.';
COMMENT ON COLUMN authority_requests.received_on IS 'Article 15(10): "receipt of the request from the national authority" - the date the 10 days run from.';
COMMENT ON COLUMN authority_requests.authority_name IS 'Article 15(10): "a national authority" - the authority that made the request.';
COMMENT ON COLUMN authority_requests.authority_member_state IS 'Article 15(10): the Member State of that national authority (ISO 3166-1 alpha-2).';
COMMENT ON COLUMN authority_requests.request_reference IS 'Article 15(10): the authority''s own reference for the request, where it gave one. NULL = not stated.';
COMMENT ON COLUMN authority_requests.subject_description IS 'Article 15(10): "all the information and documentation necessary to demonstrate the conformity of the packaging" - what the request asks for.';
COMMENT ON COLUMN authority_requests.request_reasons IS 'Article 15(10): "a reasoned request" - the reasons the authority gave. NULL = no reasons recorded, which is not the same as the request having none.';
COMMENT ON COLUMN authority_requests.authority_languages IS 'Article 15(10): "one or more languages which can be easily understood by that authority" - ISO 639 codes. NULL = not established.';
COMMENT ON COLUMN authority_requests.response_period_days IS 'Article 15(10): "within 10 days of receipt of the request". Capped at 10 by a check constraint, because the text provides for no extension; a shorter self-imposed period is allowed. Stored per request so a later change of the period does not rewrite the deadline of a request already received.';
COMMENT ON COLUMN authority_requests.response_due_on IS 'Article 15(10): computed as received_on + response_period_days (calendar days; the text does not say working days). Generated; it cannot be written.';
COMMENT ON COLUMN authority_requests.supersedes_id IS 'Not an Article item. The request record this row corrects, which must concern the same packaging. NULL for an original record.';
COMMENT ON COLUMN authority_requests.recorded_by IS 'Not an Article item. Identity that recorded the request.';
COMMENT ON COLUMN authority_requests.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 4. Responses to a request (Article 15(10)).
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE authority_request_responses (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  request_id uuid NOT NULL,
  packaging_id text NOT NULL,
  request_received_on date NOT NULL,
  responded_on date NOT NULL CHECK (responded_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  completeness text NOT NULL CHECK (completeness IN ('complete', 'partial')),
  delivery_form text NOT NULL CHECK (delivery_form IN ('electronic', 'paper')),
  response_languages text[] CHECK (response_languages IS NULL OR (cardinality(response_languages) BETWEEN 1 AND 24
                                   AND array_to_string(response_languages, ',') ~ '^[a-z]{2,3}(,[a-z]{2,3})*$')),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 4000),
  evidence_id uuid,
  supersedes_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  -- The request, its packaging and its date of receipt travel with the response, so a response cannot be recorded
  -- as given before the request was received, and cannot answer another packaging's request.
  FOREIGN KEY (tenant_id, request_id, packaging_id, request_received_on)
    REFERENCES authority_requests (tenant_id, id, packaging_id, received_on) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT authority_request_responses_identity UNIQUE (tenant_id, id, request_id),
  CONSTRAINT authority_request_responses_supersedes_same_request
    FOREIGN KEY (tenant_id, supersedes_id, request_id) REFERENCES authority_request_responses (tenant_id, id, request_id),
  CONSTRAINT authority_request_responses_not_self_superseding CHECK (supersedes_id IS NULL OR supersedes_id <> id),
  CONSTRAINT authority_request_responses_after_receipt CHECK (responded_on >= request_received_on)
);

CREATE UNIQUE INDEX authority_request_responses_supersedes_once
  ON authority_request_responses (tenant_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX authority_request_responses_by_request ON authority_request_responses (tenant_id, request_id, seq);

COMMENT ON TABLE authority_request_responses IS 'Article 15(10): what was provided to the national authority and when. Append-only. No row means no response is recorded, which is not a response given in zero days and not a response given late.';
COMMENT ON COLUMN authority_request_responses.tenant_id IS 'Not an Article item. Tenant that owns the row.';
COMMENT ON COLUMN authority_request_responses.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN authority_request_responses.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN authority_request_responses.request_id IS 'Article 15(10): "the request from the national authority" that the documents answer.';
COMMENT ON COLUMN authority_request_responses.packaging_id IS 'Article 15(10): "the packaging" - repeated from the request so a response cannot answer another packaging''s request.';
COMMENT ON COLUMN authority_request_responses.request_received_on IS 'Article 15(10): "receipt of the request" - repeated from the request so a response cannot predate the receipt.';
COMMENT ON COLUMN authority_request_responses.responded_on IS 'Article 15(10): "The relevant documents shall be made available within 10 days" - the date they were made available.';
COMMENT ON COLUMN authority_request_responses.completeness IS 'Article 15(10): "all the information and documentation necessary" - complete when everything requested was provided, partial when it was not. Only a complete response is read as the answer to the request.';
COMMENT ON COLUMN authority_request_responses.delivery_form IS 'Article 15(10): "in electronic form and, on request, in paper form" (electronic, paper).';
COMMENT ON COLUMN authority_request_responses.response_languages IS 'Article 15(10): "in one or more languages which can be easily understood by that authority" - ISO 639 codes of the languages provided. NULL = not recorded.';
COMMENT ON COLUMN authority_request_responses.description IS 'Article 15(10): "the information and documentation" provided, including the technical documentation where it was given.';
COMMENT ON COLUMN authority_request_responses.evidence_id IS 'Article 15(10): the stored file that holds what was provided. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN authority_request_responses.supersedes_id IS 'Not an Article item. The response this row corrects, which must answer the same request. NULL for an original record.';
COMMENT ON COLUMN authority_request_responses.recorded_by IS 'Not an Article item. Identity that recorded the response.';
COMMENT ON COLUMN authority_request_responses.created_at IS 'Not an Article item. When the row was recorded.';

-- ---------------------------------------------------------------------------------------------------------
-- 5. Row-level security and grants: the same four statements on every table.
-- ---------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['corrective_measures', 'corrective_measure_notifications', 'authority_requests', 'authority_request_responses']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END
$rls$;

-- ---------------------------------------------------------------------------------------------------------
-- 6. Reading what still stands: one definition for every reader, as in migration 050.
-- ---------------------------------------------------------------------------------------------------------

CREATE VIEW corrective_measures_current WITH (security_invoker = true) AS
  SELECT m.* FROM corrective_measures m
   WHERE NOT EXISTS (SELECT 1 FROM corrective_measures s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id);

CREATE VIEW corrective_measure_notifications_current WITH (security_invoker = true) AS
  SELECT n.* FROM corrective_measure_notifications n
   WHERE NOT EXISTS (SELECT 1 FROM corrective_measure_notifications s WHERE s.tenant_id = n.tenant_id AND s.supersedes_id = n.id);

CREATE VIEW authority_requests_current WITH (security_invoker = true) AS
  SELECT r.* FROM authority_requests r
   WHERE NOT EXISTS (SELECT 1 FROM authority_requests s WHERE s.tenant_id = r.tenant_id AND s.supersedes_id = r.id);

CREATE VIEW authority_request_responses_current WITH (security_invoker = true) AS
  SELECT p.* FROM authority_request_responses p
   WHERE NOT EXISTS (SELECT 1 FROM authority_request_responses s WHERE s.tenant_id = p.tenant_id AND s.supersedes_id = p.id);

COMMENT ON VIEW corrective_measures_current IS 'Corrective measures not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW corrective_measure_notifications_current IS 'Notifications not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW authority_requests_current IS 'Authority requests not replaced by a correction. security_invoker: runs under the caller''s row-level security.';
COMMENT ON VIEW authority_request_responses_current IS 'Responses not replaced by a correction. security_invoker: runs under the caller''s row-level security.';

REVOKE ALL ON corrective_measures_current, corrective_measure_notifications_current, authority_requests_current, authority_request_responses_current FROM PUBLIC;
GRANT SELECT ON corrective_measures_current, corrective_measure_notifications_current, authority_requests_current, authority_request_responses_current TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------
-- 7. Audit actions.
-- ---------------------------------------------------------------------------------------------------------

-- The registry is the table migration 024 created: columns `action_pattern` and `allowed_principal`, nothing else
-- (see section 4 of migration 050). Names state what happened, as migration 048 does.
INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('packaging.corrective_measure_recorded', 'openppwr_app'),
  ('packaging.corrective_measure_corrected', 'openppwr_app'),
  ('packaging.authority_notification_recorded', 'openppwr_app'),
  ('packaging.authority_notification_corrected', 'openppwr_app'),
  ('packaging.authority_request_recorded', 'openppwr_app'),
  ('packaging.authority_request_corrected', 'openppwr_app'),
  ('packaging.authority_response_recorded', 'openppwr_app'),
  ('packaging.authority_response_corrected', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------
-- 8. Assertions: the migration proves the protection is in place instead of assuming that writing it was enough.
-- ---------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_count integer;
  v_tables text[] := ARRAY['corrective_measures', 'corrective_measure_notifications', 'authority_requests', 'authority_request_responses'];
  v_views text[] := ARRAY['corrective_measures_current', 'corrective_measure_notifications_current', 'authority_requests_current', 'authority_request_responses_current'];
  v_once text[] := ARRAY['corrective_measures_supersedes_once', 'corrective_measure_notifications_supersedes_once',
                         'authority_requests_supersedes_once', 'authority_request_responses_supersedes_once'];
  v_supersede_fks text[] := ARRAY['corrective_measures_supersedes_same_packaging', 'corrective_measure_notifications_supersedes_same_measure',
                                  'authority_requests_supersedes_same_packaging', 'authority_request_responses_supersedes_same_request'];
  v_name text;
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
       OR has_any_column_privilege('openppwr_app', v_table, 'UPDATE') THEN
      RAISE EXCEPTION 'openppwr_app must not update or delete %: the records are append-only', v_table;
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
  END LOOP;

  -- "Replace only once": the unique partial index exists on every table, and the supersede foreign key covers the
  -- identifier, the tenant and the parent the replacement must share.
  FOREACH v_name IN ARRAY v_once
  LOOP
    SELECT count(*) INTO v_count FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = v_name AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%supersedes_id IS NOT NULL%';
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the "replace only once" unique index % is missing or is not unique and partial', v_name;
    END IF;
  END LOOP;
  FOREACH v_name IN ARRAY v_supersede_fks
  LOOP
    SELECT count(*) INTO v_count FROM pg_constraint WHERE conname = v_name AND contype = 'f' AND cardinality(conkey) = 3;
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'the supersede foreign key % does not cover (tenant_id, supersedes_id, parent)', v_name;
    END IF;
  END LOOP;

  -- The deadline is computed, not stored from input.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'authority_requests'::regclass AND attname = 'response_due_on' AND attgenerated = 's') THEN
    RAISE EXCEPTION 'authority_requests.response_due_on is not a generated column';
  END IF;

  -- The current-claims pattern of migration 050: views run under the caller's row-level security and are not public.
  FOREACH v_name IN ARRAY v_views
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = v_name::regclass AND coalesce('security_invoker=true' = ANY (c.reloptions), false)) THEN
      RAISE EXCEPTION '% is not security_invoker: it would bypass row-level security', v_name;
    END IF;
    IF has_table_privilege('public', v_name, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_name;
    END IF;
  END LOOP;

  -- Every column says which paragraph of the regulation it comes from, or that it is not an Article item.
  SELECT string_agg(c.relname || '.' || a.attname, ', ') INTO v_problem
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relname = ANY (v_tables) AND c.relnamespace = 'public'::regnamespace
     AND coalesce(col_description(c.oid, a.attnum), '') !~ '(Article 15\(8\)|Article 15\(10\)|Not an Article item)';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'columns without a reference to the paragraph they come from: %', v_problem;
  END IF;

  -- Every reference into `packaging` cascades, otherwise the demonstration reset (migration 046) fails; the child
  -- tables reference their parent with a cascading key, so the chain ends in packaging.
  SELECT string_agg(DISTINCT cl.relname, ', ') INTO v_problem
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_class ref ON ref.oid = c.confrelid
   WHERE c.contype = 'f' AND c.confdeltype <> 'c' AND cl.relname = ANY (v_tables)
     AND ref.relname IN ('packaging', 'corrective_measures', 'authority_requests') AND c.conname NOT LIKE '%supersedes%';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference packaging or their parent record without cascade: %', v_problem;
  END IF;

  IF (SELECT count(*) FROM audit_action_registry
       WHERE allowed_principal = 'openppwr_app'
         AND action_pattern IN ('packaging.corrective_measure_recorded', 'packaging.corrective_measure_corrected',
                                'packaging.authority_notification_recorded', 'packaging.authority_notification_corrected',
                                'packaging.authority_request_recorded', 'packaging.authority_request_corrected',
                                'packaging.authority_response_recorded', 'packaging.authority_response_corrected')) <> 8 THEN
    RAISE EXCEPTION 'recording or correcting a measure, a notification, a request or a response would not be written to the audit chain';
  END IF;
END
$assert$;

COMMIT;
