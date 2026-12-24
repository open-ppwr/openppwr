-- SPDX-License-Identifier: Apache-2.0
-- 102 - supplier surveys, part 2: requests, subjects, rounds and answers
--
-- A request puts one published template to one supplier. Its scope is the supplier itself, or a set of that supplier's
-- packaging, or a set of that supplier's components (the subjects of the request); a question is then answered once per
-- subject. A request moves through a fixed set of states (the matrix is in the trigger below and in the transition function of
-- 103); a round is one submission of the answers and the decision on it. A returned round opens the next one, with the
-- previous answers copied in as a working draft.
--
-- Properties held by the database, not only by the routes (each has a negative control in
-- `apps/api/test/surveys-isolation.integration.test.mjs` and `surveys.integration.test.mjs`):
--   * a subject belongs to the supplier of the request, by the same rule the evidence scope uses: a packaging is the
--     supplier's own when `packaging.supplier_id` is that supplier, a component when `components.supplier_id` is. A subject of
--     another supplier is refused, not skipped;
--   * the supplier, the template, the scope and the creator of a request never change;
--   * the answers of a submitted round never change, and no answer is written outside the open round;
--   * a decision on a round is written once and only by a role that is not a supplier account;
--   * a supplier account reads and writes only the requests of the supplier it is assigned to NOW, and none in the states
--     draft and cancelled. The restriction is a restrictive row-level policy on every table of the survey, so it also holds
--     for a statement written directly against the table, and after the account has been moved to another supplier.
--
-- None of these tables is an input of an assessment: no rule reads them, none carries the change-tracking trigger of
-- migration 085, and the demonstration reset needs no change for the requests (they cascade from the supplier).

BEGIN;

-- ---------------------------------------------------------------------------------------------------------------------
-- Requests
-- ---------------------------------------------------------------------------------------------------------------------

CREATE TABLE survey_requests (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  template_id uuid NOT NULL,
  supplier_id text NOT NULL,
  scope_kind text NOT NULL CHECK (scope_kind IN ('supplier', 'packaging', 'component')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'in_progress', 'submitted', 'accepted', 'returned', 'cancelled')),
  round integer NOT NULL DEFAULT 1 CHECK (round >= 1),
  due_on date CHECK (due_on IS NULL OR due_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  note_to_supplier text NOT NULL DEFAULT '' CHECK (char_length(note_to_supplier) <= 1000),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz,
  closed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES survey_templates (tenant_id, id),
  -- Cascade: a supplier is removed only by the demonstration reset, and its requests go with it.
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT survey_requests_sent_follows_status CHECK (status = 'cancelled' OR ((status = 'draft') = (sent_at IS NULL))),
  CONSTRAINT survey_requests_closed_follows_status CHECK ((status IN ('accepted', 'cancelled')) = (closed_at IS NOT NULL))
);

CREATE INDEX survey_requests_by_supplier ON survey_requests (tenant_id, supplier_id, status);
CREATE INDEX survey_requests_by_created ON survey_requests (tenant_id, created_at DESC, id DESC);
CREATE INDEX survey_requests_by_template ON survey_requests (tenant_id, template_id);

COMMENT ON TABLE survey_requests IS 'A request that puts a published survey template to one supplier. The state moves only along the matrix of the transition function; "returned" is a decision on a round and leaves the request in progress, in the next round. Not an input of an assessment.';

CREATE TABLE survey_request_subjects (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  request_id uuid NOT NULL,
  subject_id text NOT NULL CHECK (char_length(subject_id) BETWEEN 1 AND 128),
  PRIMARY KEY (tenant_id, request_id, subject_id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES survey_requests (tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE survey_request_subjects IS 'The packaging or components a request asks about (never for the scope "supplier"). Each belongs to the supplier of the request; written once, with the request in draft.';

CREATE TABLE survey_rounds (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  request_id uuid NOT NULL,
  round integer NOT NULL CHECK (round >= 1),
  submitted_by uuid NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  answers_sha256 text NOT NULL CHECK (answers_sha256 ~ '^[0-9a-f]{64}$'),
  decision text CHECK (decision IN ('accepted', 'returned')),
  decided_by uuid,
  decided_at timestamptz,
  return_reason text CHECK (return_reason IS NULL OR char_length(return_reason) BETWEEN 1 AND 1000),
  PRIMARY KEY (tenant_id, request_id, round),
  FOREIGN KEY (tenant_id, request_id) REFERENCES survey_requests (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT survey_rounds_decision_complete CHECK ((decision IS NULL) = (decided_by IS NULL AND decided_at IS NULL)),
  CONSTRAINT survey_rounds_reason_follows_decision CHECK ((decision IS NOT DISTINCT FROM 'returned') = (return_reason IS NOT NULL))
);

COMMENT ON TABLE survey_rounds IS 'One submission of the answers of a request, with the SHA-256 of their canonical form, and the decision on it (accepted or returned with a reason). The decision is written once.';

CREATE TABLE survey_answers (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  request_id uuid NOT NULL,
  round integer NOT NULL CHECK (round >= 1),
  question_code text NOT NULL,
  -- '' for the scope "supplier"
  subject_id text NOT NULL DEFAULT '' CHECK (char_length(subject_id) <= 128),
  value jsonb NOT NULL CHECK (jsonb_typeof(value) <> 'null' AND octet_length(value::text) <= 20000),
  evidence_id uuid,
  answered_by uuid NOT NULL,
  answered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, request_id, round, question_code, subject_id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES survey_requests (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id),
  CONSTRAINT survey_answers_evidence_is_the_value CHECK (evidence_id IS NULL OR value = to_jsonb(evidence_id::text))
);

CREATE INDEX survey_answers_by_request ON survey_answers (tenant_id, request_id, round);

COMMENT ON TABLE survey_answers IS 'The answer of a supplier to a question, per round and subject. Written while the round is open; immutable once the round is submitted. The only change after that is the file reference becoming empty when the stored file is deleted. Never read by an assessment.';

-- ---------------------------------------------------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------------------------------------------------

-- The state matrix. `returned` is a decision, so the pair that stores it is submitted -> in_progress with the next round.
CREATE FUNCTION survey_requests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_kind text;
  v_decision text;
  v_template_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'a survey request cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  v_kind := openppwr_survey_actor_kind(NEW.tenant_id);
  IF v_kind = 'unknown' THEN
    RAISE EXCEPTION 'the acting identity is not an identity of this tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_kind = 'supplier' THEN
      RAISE EXCEPTION 'a supplier account does not create a survey request' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status <> 'draft' OR NEW.round <> 1 OR NEW.sent_at IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'a survey request starts as a draft in round 1' USING ERRCODE = 'check_violation';
    END IF;
    SELECT t.status INTO v_template_status FROM survey_templates t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.template_id;
    IF v_template_status IS DISTINCT FROM 'published' THEN
      RAISE EXCEPTION 'a survey request names a published template' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.tenant_id, NEW.id, NEW.template_id, NEW.supplier_id, NEW.scope_kind, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.template_id, OLD.supplier_id, OLD.scope_kind, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'the template, the supplier, the scope and the author of a survey request never change' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status = OLD.status THEN
    -- Only a draft is edited (due date, note); a request that has left draft does not change otherwise.
    IF OLD.status = 'draft' THEN
      IF v_kind = 'supplier' THEN
        RAISE EXCEPTION 'a supplier account does not edit a survey request' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NEW.round <> OLD.round OR NEW.sent_at IS DISTINCT FROM OLD.sent_at OR NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
        RAISE EXCEPTION 'a draft survey request keeps its round and its dates' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF (NEW.round, NEW.due_on, NEW.note_to_supplier, NEW.sent_at, NEW.closed_at) IS DISTINCT FROM (OLD.round, OLD.due_on, OLD.note_to_supplier, OLD.sent_at, OLD.closed_at) THEN
      RAISE EXCEPTION 'a survey request that has left draft does not change except by a transition' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- A transition. Who may make which one: staff the first, the fourth and the fifth kind; the supplier the others.
  IF (OLD.status, NEW.status) IN (('sent', 'in_progress'), ('sent', 'submitted'), ('in_progress', 'submitted')) THEN
    IF v_kind = 'staff' THEN
      RAISE EXCEPTION 'only the supplier answers a survey' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.round <> OLD.round OR NEW.sent_at IS DISTINCT FROM OLD.sent_at OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'this transition does not change the round or the dates' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF v_kind = 'supplier' THEN
    RAISE EXCEPTION 'this transition of a survey request is not made by a supplier account' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF (OLD.status, NEW.status) = ('draft', 'sent') THEN
    IF NEW.round <> OLD.round OR NEW.sent_at IS NULL THEN
      RAISE EXCEPTION 'sending a survey request sets its sent time and keeps round 1' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  ELSIF (OLD.status, NEW.status) = ('submitted', 'accepted') THEN
    SELECT r.decision INTO v_decision FROM survey_rounds r WHERE r.tenant_id = OLD.tenant_id AND r.request_id = OLD.id AND r.round = OLD.round;
    IF v_decision IS DISTINCT FROM 'accepted' OR NEW.round <> OLD.round OR NEW.closed_at IS NULL THEN
      RAISE EXCEPTION 'accepting a survey request needs the accepted decision on its round' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  ELSIF (OLD.status, NEW.status) = ('submitted', 'in_progress') THEN
    -- The stored form of "returned": the next round, after a returned decision on this one.
    SELECT r.decision INTO v_decision FROM survey_rounds r WHERE r.tenant_id = OLD.tenant_id AND r.request_id = OLD.id AND r.round = OLD.round;
    IF v_decision IS DISTINCT FROM 'returned' OR NEW.round <> OLD.round + 1 OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'returning a survey request needs the returned decision on its round and opens the next round' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  ELSIF OLD.status IN ('draft', 'sent', 'in_progress') AND NEW.status = 'cancelled' THEN
    IF NEW.round <> OLD.round OR NEW.closed_at IS NULL THEN
      RAISE EXCEPTION 'cancelling a survey request sets its closing time' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a survey request does not move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER survey_requests_guard BEFORE INSERT OR UPDATE OR DELETE ON survey_requests
  FOR EACH ROW EXECUTE FUNCTION survey_requests_guard();

-- A subject is written with the request in draft and belongs to the supplier of the request.
CREATE FUNCTION survey_request_subjects_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_request survey_requests%ROWTYPE;
  v_belongs boolean;
BEGIN
  IF TG_OP = 'UPDATE' OR (TG_OP = 'DELETE' AND pg_trigger_depth() <= 1) THEN
    RAISE EXCEPTION 'the subjects of a survey request never change' USING ERRCODE = 'check_violation';
  ELSIF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  SELECT * INTO v_request FROM survey_requests r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.request_id;
  IF NOT FOUND OR v_request.status <> 'draft' THEN
    RAISE EXCEPTION 'a subject is added to a survey request that is a draft' USING ERRCODE = 'check_violation';
  END IF;
  IF v_request.scope_kind = 'supplier' THEN
    RAISE EXCEPTION 'a survey request about the supplier has no subjects' USING ERRCODE = 'check_violation';
  ELSIF v_request.scope_kind = 'packaging' THEN
    SELECT EXISTS (SELECT 1 FROM packaging p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.subject_id AND p.supplier_id = v_request.supplier_id) INTO v_belongs;
  ELSE
    SELECT EXISTS (SELECT 1 FROM components c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.subject_id AND c.supplier_id = v_request.supplier_id) INTO v_belongs;
  END IF;
  IF NOT v_belongs THEN
    RAISE EXCEPTION 'the subject does not belong to the supplier of the request' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER survey_request_subjects_guard BEFORE INSERT OR UPDATE OR DELETE ON survey_request_subjects
  FOR EACH ROW EXECUTE FUNCTION survey_request_subjects_guard();

-- A round is opened by the submission and decided once, by a role that is not a supplier account.
CREATE FUNCTION survey_rounds_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_request survey_requests%ROWTYPE;
  v_kind text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'a survey round cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  v_kind := openppwr_survey_actor_kind(NEW.tenant_id);
  SELECT * INTO v_request FROM survey_requests r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.request_id;
  IF NOT FOUND OR v_request.status <> 'submitted' OR v_request.round <> NEW.round THEN
    RAISE EXCEPTION 'a round is written for a survey request that is submitted, in that round' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF v_kind IN ('staff', 'unknown') OR NEW.decision IS NOT NULL THEN
      RAISE EXCEPTION 'a round is opened by the supplier submitting it, without a decision' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF v_kind IN ('supplier', 'unknown') THEN
    RAISE EXCEPTION 'a supplier account does not decide on a round' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.decision IS NOT NULL THEN
    RAISE EXCEPTION 'the decision on a round is written once' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.tenant_id, NEW.request_id, NEW.round, NEW.submitted_by, NEW.submitted_at, NEW.answers_sha256)
     IS DISTINCT FROM (OLD.tenant_id, OLD.request_id, OLD.round, OLD.submitted_by, OLD.submitted_at, OLD.answers_sha256) THEN
    RAISE EXCEPTION 'the submission of a round never changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER survey_rounds_guard BEFORE INSERT OR UPDATE OR DELETE ON survey_rounds
  FOR EACH ROW EXECUTE FUNCTION survey_rounds_guard();

-- An answer is written in the open round, to a question of the template, for a subject of the request.
-- Staff do not answer; the one thing they do is carry the answers of a returned round into the next, which the transition
-- function marks with the setting `openppwr.survey_internal`.
CREATE FUNCTION survey_answers_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_request survey_requests%ROWTYPE;
  v_kind text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'a survey answer cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 AND NEW.evidence_id IS NULL AND OLD.evidence_id IS NOT NULL
     AND (NEW.tenant_id, NEW.request_id, NEW.round, NEW.question_code, NEW.subject_id, NEW.value, NEW.answered_by, NEW.answered_at)
         IS NOT DISTINCT FROM (OLD.tenant_id, OLD.request_id, OLD.round, OLD.question_code, OLD.subject_id, OLD.value, OLD.answered_by, OLD.answered_at) THEN
    -- The stored file was deleted (the reference action of the foreign key): the only change allowed to a submitted answer.
    RETURN NEW;
  END IF;

  v_kind := openppwr_survey_actor_kind(NEW.tenant_id);
  IF v_kind = 'unknown' OR (v_kind = 'staff' AND coalesce(current_setting('openppwr.survey_internal', true), '') <> 'copy') THEN
    RAISE EXCEPTION 'only the supplier writes the answers of a survey' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_request FROM survey_requests r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.request_id;
  IF NOT FOUND OR v_request.status <> 'in_progress' OR v_request.round <> NEW.round
     OR EXISTS (SELECT 1 FROM survey_rounds s WHERE s.tenant_id = NEW.tenant_id AND s.request_id = NEW.request_id AND s.round = NEW.round) THEN
    RAISE EXCEPTION 'an answer is written in the open round of a survey request that is in progress' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.request_id, NEW.round, NEW.question_code, NEW.subject_id)
                          IS DISTINCT FROM (OLD.tenant_id, OLD.request_id, OLD.round, OLD.question_code, OLD.subject_id) THEN
    RAISE EXCEPTION 'the place of an answer never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM survey_questions q WHERE q.tenant_id = NEW.tenant_id AND q.template_id = v_request.template_id AND q.code = NEW.question_code) THEN
    RAISE EXCEPTION 'the question is not a question of the template of this request' USING ERRCODE = 'check_violation';
  END IF;
  IF v_request.scope_kind = 'supplier' THEN
    IF NEW.subject_id <> '' THEN
      RAISE EXCEPTION 'an answer about the supplier has no subject' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM survey_request_subjects s WHERE s.tenant_id = NEW.tenant_id AND s.request_id = NEW.request_id AND s.subject_id = NEW.subject_id) THEN
    RAISE EXCEPTION 'the subject is not a subject of this request' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER survey_answers_guard BEFORE INSERT OR UPDATE OR DELETE ON survey_answers
  FOR EACH ROW EXECUTE FUNCTION survey_answers_guard();

REVOKE ALL ON FUNCTION survey_requests_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION survey_request_subjects_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION survey_rounds_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION survey_answers_guard() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------------------------------
-- Row-level security: the tenant, and for a supplier account its own requests only
-- ---------------------------------------------------------------------------------------------------------------------

DO $rls$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['survey_requests', 'survey_request_subjects', 'survey_rounds', 'survey_answers']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
  END LOOP;
END
$rls$;

-- The request itself: a supplier account sees the requests of the supplier it is assigned to now, never a draft or a cancelled one.
CREATE POLICY supplier_scope ON survey_requests AS RESTRICTIVE
  USING (
    openppwr_survey_actor_kind(tenant_id) IN ('none', 'staff')
    OR (openppwr_survey_actor_kind(tenant_id) = 'supplier'
        AND supplier_id = openppwr_survey_actor_supplier(tenant_id)
        AND status NOT IN ('draft', 'cancelled')))
  WITH CHECK (
    openppwr_survey_actor_kind(tenant_id) IN ('none', 'staff')
    OR (openppwr_survey_actor_kind(tenant_id) = 'supplier'
        AND supplier_id = openppwr_survey_actor_supplier(tenant_id)
        AND status NOT IN ('draft', 'cancelled')));

-- Everything that hangs off a request is visible exactly when the request is (the subquery is itself subject to the policy above).
DO $scope$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['survey_request_subjects', 'survey_rounds', 'survey_answers']
  LOOP
    EXECUTE format($policy$CREATE POLICY supplier_scope ON %I AS RESTRICTIVE
      USING (openppwr_survey_actor_kind(tenant_id) IN ('none', 'staff')
             OR EXISTS (SELECT 1 FROM survey_requests r WHERE r.tenant_id = %I.tenant_id AND r.id = %I.request_id))
      WITH CHECK (openppwr_survey_actor_kind(tenant_id) IN ('none', 'staff')
             OR EXISTS (SELECT 1 FROM survey_requests r WHERE r.tenant_id = %I.tenant_id AND r.id = %I.request_id))$policy$,
      v_table, v_table, v_table, v_table, v_table);
  END LOOP;
END
$scope$;

-- The template and its questions: a supplier account sees those of the requests it can see.
CREATE POLICY supplier_scope ON survey_templates AS RESTRICTIVE
  USING (
    openppwr_survey_actor_kind(tenant_id) IN ('none', 'staff')
    OR EXISTS (SELECT 1 FROM survey_requests r WHERE r.tenant_id = survey_templates.tenant_id AND r.template_id = survey_templates.id))
  WITH CHECK (openppwr_survey_actor_kind(tenant_id) IN ('none', 'staff'));

CREATE POLICY supplier_scope ON survey_questions AS RESTRICTIVE
  USING (
    openppwr_survey_actor_kind(tenant_id) IN ('none', 'staff')
    OR EXISTS (SELECT 1 FROM survey_requests r WHERE r.tenant_id = survey_questions.tenant_id AND r.template_id = survey_questions.template_id))
  WITH CHECK (openppwr_survey_actor_kind(tenant_id) IN ('none', 'staff'));

DO $assert$
DECLARE
  v_table text;
  v_flags record;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['survey_requests', 'survey_request_subjects', 'survey_rounds', 'survey_answers']
  LOOP
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = v_table::regclass;
    IF NOT v_flags.enabled OR NOT v_flags.forced THEN
      RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = v_table AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'no tenant_isolation policy on %', v_table;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = v_table::regclass AND t.tgname = 'track_assessment_input_change' AND NOT t.tgisinternal) THEN
      RAISE EXCEPTION '% is an input of an assessment; a survey is not', v_table;
    END IF;
  END LOOP;
  FOREACH v_table IN ARRAY ARRAY['survey_templates', 'survey_questions', 'survey_requests', 'survey_request_subjects', 'survey_rounds', 'survey_answers']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = v_table AND policyname = 'supplier_scope' AND permissive = 'RESTRICTIVE') THEN
      RAISE EXCEPTION 'no restrictive supplier_scope policy on %', v_table;
    END IF;
  END LOOP;
END
$assert$;

COMMIT;
