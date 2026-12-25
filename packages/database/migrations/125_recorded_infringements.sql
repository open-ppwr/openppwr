-- SPDX-License-Identifier: Apache-2.0
-- 125: a shortfall of recycled content in an ended year can be recorded as a stated infringement (Article 7(1) and 7(2), decision D-AI-113).
--
-- The result of an ended year stays FAIL: past production cannot be changed. Without this record such a result holds back every later review. A person who
-- manages compliance records the year as a stated infringement, with a note and the actions taken. The result, the gap and the data are not changed. The record
-- only takes that one FAIL, and the gaps of that very assessment, out of what blocks a review, and the review and its dossier show the record openly.
--
-- What the database holds, whoever writes:
--   * only a plant in a year (`plant_year`) under a rule of Article 7, only a year that has ended, only a current result that is FAIL with no missing input and no
--     missing evidence: no UNKNOWN and no other FAIL can be recorded this way;
--   * the record is bound to the rule version and to the whole input of the result it was made about. A new rule version or other figures end its effect;
--   * the columns that bind it are taken from the database, not from the writer. The record is append-only; only the application role inserts (not the assessor,
--     not the verifier);
--   * what the record held when a review was frozen is copied into the record of the freeze, so the dossier refuses a review that leaves it out or changes it.

BEGIN;

CREATE TABLE recorded_infringements (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  subject_kind text NOT NULL CHECK (subject_kind = 'plant_year'),
  subject jsonb NOT NULL,
  subject_key text NOT NULL,
  rule_id text NOT NULL,
  rule_version text NOT NULL,
  assessment_id uuid NOT NULL,
  input_snapshot jsonb NOT NULL,
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
  actions text NOT NULL CHECK (length(btrim(actions)) BETWEEN 1 AND 2000),
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX recorded_infringements_by_subject ON recorded_infringements (tenant_id, subject_key, rule_id, seq);

COMMENT ON TABLE recorded_infringements IS 'Article 7(1) and 7(2): a shortfall of recycled content of a plant in an ended year, recorded by the operator as a stated infringement. The result stays FAIL; append-only; the latest record of a plant, year and rule stands.';
COMMENT ON COLUMN recorded_infringements.tenant_id IS 'Not an Article item. Tenant that owns the row; part of the primary key and of the row-level security predicate.';
COMMENT ON COLUMN recorded_infringements.id IS 'Not an Article item. Identifier of this record.';
COMMENT ON COLUMN recorded_infringements.seq IS 'Not an Article item. Insertion order, strictly increasing.';
COMMENT ON COLUMN recorded_infringements.subject_kind IS 'Article 7(1) and 7(2): always a manufacturing plant in a calendar year.';
COMMENT ON COLUMN recorded_infringements.subject IS 'Article 7(1) and 7(2): the operator, the plant and the year of the shortfall.';
COMMENT ON COLUMN recorded_infringements.subject_key IS 'Not an Article item. The key of the subject, taken from the result.';
COMMENT ON COLUMN recorded_infringements.rule_id IS 'Not an Article item. The rule whose FAIL is recorded.';
COMMENT ON COLUMN recorded_infringements.rule_version IS 'Not an Article item. The version of that rule; another version ends the effect of the record.';
COMMENT ON COLUMN recorded_infringements.assessment_id IS 'Not an Article item. The result the record was made about.';
COMMENT ON COLUMN recorded_infringements.input_snapshot IS 'Article 7(1) and 7(2): the figures the result was decided from; other figures end the effect of the record.';
COMMENT ON COLUMN recorded_infringements.note IS 'Not an Article item. What the operator states about the shortfall.';
COMMENT ON COLUMN recorded_infringements.actions IS 'Not an Article item. What the operator did or will do.';
COMMENT ON COLUMN recorded_infringements.recorded_by IS 'Not an Article item. Identity that recorded the statement.';
COMMENT ON COLUMN recorded_infringements.recorded_at IS 'Not an Article item. When the row was recorded.';

ALTER TABLE recorded_infringements ENABLE ROW LEVEL SECURITY;
ALTER TABLE recorded_infringements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recorded_infringements USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());
REVOKE ALL ON recorded_infringements FROM PUBLIC;
GRANT SELECT, INSERT ON recorded_infringements TO openppwr_app;
GRANT SELECT ON recorded_infringements TO openppwr_verifier, openppwr_security_owner;

-- The conditions of a record, and the columns that bind it to the result in force. SQLSTATE 23514 carries the reason as the message.
CREATE FUNCTION recorded_infringements_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v record;
BEGIN
  SELECT a.id, a.subject, a.rule_version, a.input_snapshot, r.outcome, r.missing_inputs, r.missing_evidence, x.legal_basis ->> 'article' AS article
    INTO v
    FROM assessments a
    JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
    JOIN rule_versions x ON x.tenant_id = a.tenant_id AND x.rule_id = a.rule_id AND x.version = a.rule_version
   WHERE a.tenant_id = NEW.tenant_id AND a.status = 'completed' AND a.subject_kind = 'plant_year' AND a.subject_key = NEW.subject_key AND a.rule_id = NEW.rule_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_RESULT' USING ERRCODE = 'check_violation'; END IF;
  IF v.article IS NULL OR v.article !~ '^Article 7([^0-9]|$)' THEN RAISE EXCEPTION 'RULE_NOT_ELIGIBLE' USING ERRCODE = 'check_violation'; END IF;
  IF (v.subject ->> 'year')::int >= extract(year FROM now() AT TIME ZONE 'UTC')::int THEN RAISE EXCEPTION 'YEAR_NOT_ENDED' USING ERRCODE = 'check_violation'; END IF;
  IF v.outcome <> 'FAIL' OR v.missing_inputs <> '[]'::jsonb OR v.missing_evidence <> '[]'::jsonb THEN RAISE EXCEPTION 'RESULT_NOT_FAIL' USING ERRCODE = 'check_violation'; END IF;
  NEW.subject_kind := 'plant_year';
  NEW.subject := v.subject;
  NEW.rule_version := v.rule_version;
  NEW.assessment_id := v.id;
  NEW.input_snapshot := v.input_snapshot;
  NEW.recorded_at := clock_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION recorded_infringements_guard() FROM PUBLIC;
CREATE TRIGGER recorded_infringements_conditions BEFORE INSERT ON recorded_infringements FOR EACH ROW EXECUTE FUNCTION recorded_infringements_guard();

-- The records that have effect at an instant, with the result in force each of them covers.
CREATE FUNCTION openppwr_effective_infringements(p_tenant uuid, p_at timestamptz)
RETURNS TABLE (infringement_id uuid, assessment_id uuid)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT i.id, a.id
    FROM (SELECT DISTINCT ON (n.subject_key, n.rule_id) n.* FROM recorded_infringements n WHERE n.tenant_id = p_tenant ORDER BY n.subject_key, n.rule_id, n.seq DESC) i
    JOIN assessments a ON a.tenant_id = p_tenant AND a.status = 'completed' AND a.subject_kind = 'plant_year' AND a.subject_key = i.subject_key AND a.rule_id = i.rule_id
      AND a.rule_version = i.rule_version AND a.input_snapshot = i.input_snapshot
    JOIN assessment_results r ON r.tenant_id = p_tenant AND r.assessment_id = a.id
   WHERE r.outcome = 'FAIL' AND r.missing_inputs = '[]'::jsonb AND r.missing_evidence = '[]'::jsonb
     AND (i.subject ->> 'year')::int < extract(year FROM p_at AT TIME ZONE 'UTC')::int
$$;
REVOKE ALL ON FUNCTION openppwr_effective_infringements(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_effective_infringements(uuid, timestamptz) TO openppwr_app, openppwr_verifier, openppwr_security_owner;

-- What blocks a review (migration 119): the FAIL of a covered result and the gaps of that result no longer do. Everything else is left as it was.
DO $blockers$
DECLARE
  v_definition text := pg_get_functiondef('openppwr_review_blockers(uuid, timestamptz)'::regprocedure);
  v_outcome text := 'WHERE r.outcome IN (''FAIL'', ''UNKNOWN'')';
  v_gap text := 'FROM gaps g WHERE g.tenant_id = p_tenant AND g.status NOT IN (''closed'', ''superseded'')';
BEGIN
  IF position(v_outcome IN v_definition) = 0 OR position(v_gap IN v_definition) = 0 THEN RAISE EXCEPTION 'the blockers of migration 119 are not as expected'; END IF;
  v_definition := replace(v_definition, v_outcome, v_outcome || ' AND NOT EXISTS (SELECT 1 FROM openppwr_effective_infringements(p_tenant, p_at) k WHERE k.assessment_id = c.id)');
  v_definition := replace(v_definition, v_gap, v_gap || ' AND NOT EXISTS (SELECT 1 FROM openppwr_effective_infringements(p_tenant, p_at) k WHERE k.assessment_id = g.current_assessment_id)');
  EXECUTE v_definition;
END $blockers$;

-- ---- the record of the freeze ----------------------------------------------------------------------------------------------------
ALTER TABLE review_snapshot_basis DROP CONSTRAINT review_snapshot_basis_kind_check;
ALTER TABLE review_snapshot_basis ADD CONSTRAINT review_snapshot_basis_kind_check
  CHECK (kind IN ('assessment', 'gap', 'organization', 'packaging', 'assessment_time', 'packaging_line', 'rule', 'rule_in_force', 'evidence', 'annex', 'recorded_infringement'));

CREATE FUNCTION review_snapshot_record_infringements() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'recorded_infringement', i.id::text, jsonb_build_object(
      'id', i.id, 'subject', jsonb_build_object('kind', i.subject_kind) || i.subject, 'ruleId', i.rule_id, 'ruleVersion', i.rule_version, 'assessmentId', e.assessment_id,
      'note', i.note, 'actions', i.actions, 'recordedBy', i.recorded_by, 'recordedAt', i.recorded_at)
    FROM openppwr_effective_infringements(NEW.tenant_id, NEW.frozen_at) e
    JOIN recorded_infringements i ON i.tenant_id = NEW.tenant_id AND i.id = e.infringement_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION review_snapshot_record_infringements() FROM PUBLIC;
ALTER FUNCTION review_snapshot_record_infringements() OWNER TO openppwr_security_owner;
CREATE TRIGGER review_snapshots_record_infringements AFTER INSERT ON review_snapshots
  FOR EACH ROW EXECUTE FUNCTION review_snapshot_record_infringements();

-- ---- the demonstration reset and the audit action -------------------------------------------------------------------------------
GRANT SELECT, DELETE ON recorded_infringements TO openppwr_security_owner;
DO $reset$
DECLARE
  v_definition text := pg_get_functiondef('reset_openppwr_demo_tenant()'::regprocedure);
  v_from text := 'DELETE FROM assessment_results WHERE tenant_id = v_tenant;';
BEGIN
  IF position(v_from IN v_definition) = 0 THEN RAISE EXCEPTION 'the demonstration reset is not as expected'; END IF;
  EXECUTE replace(v_definition, v_from, 'DELETE FROM recorded_infringements WHERE tenant_id = v_tenant;' || chr(10) || '  ' || v_from);
END $reset$;

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES ('recorded_infringement.recorded', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

COMMIT;
