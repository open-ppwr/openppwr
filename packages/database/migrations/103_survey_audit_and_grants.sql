-- SPDX-License-Identifier: Apache-2.0
-- 103 - supplier surveys, part 3: audit actions, grants and the transition function
--
-- Grants: the request-serving role `openppwr_app` and no other. The records are append-only where they can be: no DELETE on
-- the requests, the subjects, the rounds and the answers; the rounds and the answers are updatable only in the columns that
-- a decision or a draft answer writes, and the guards of migration 102 refuse the rest. Questions can be deleted (and only
-- while the template is a draft), because a draft is edited by replacing its list of questions.
--
-- Audit: nine actions, one event per fact, carrying identifiers, the round, counts and the SHA-256 of the answers; never the
-- text of a question, an answer, a reason or a note (the chain is immutable, and free text a supplier typed does not belong in
-- it). Saving a draft answer writes no event: the submission does, and the hash in it proves the content, because a submitted
-- answer cannot change.
--
-- The transition function is the one place a request changes state. It is a plain function (no elevated rights): it runs as
-- the caller, so the row-level policies and the guards of 102 apply to every statement it makes. A transition that the matrix
-- does not allow, or a request that is not visible, returns no row, and the route answers 409 or 404.

BEGIN;

-- ---------------------------------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------------------------------

REVOKE ALL ON survey_templates, survey_questions, survey_requests, survey_request_subjects, survey_rounds, survey_answers FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE ON survey_templates TO openppwr_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON survey_questions TO openppwr_app;
GRANT SELECT, INSERT, UPDATE ON survey_requests TO openppwr_app;
GRANT SELECT, INSERT ON survey_request_subjects TO openppwr_app;
GRANT SELECT, INSERT ON survey_rounds TO openppwr_app;
GRANT UPDATE (decision, decided_by, decided_at, return_reason) ON survey_rounds TO openppwr_app;
GRANT SELECT, INSERT ON survey_answers TO openppwr_app;
GRANT UPDATE (value, evidence_id, answered_by, answered_at) ON survey_answers TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Audit actions
-- ---------------------------------------------------------------------------------------------------------------------

INSERT INTO audit_action_registry (action_pattern, allowed_principal)
VALUES
  ('survey_template.created', 'openppwr_app'),
  ('survey_template.published', 'openppwr_app'),
  ('survey_template.retired', 'openppwr_app'),
  ('survey_request.created', 'openppwr_app'),
  ('survey_request.sent', 'openppwr_app'),
  ('survey_request.cancelled', 'openppwr_app'),
  ('survey_request.submitted', 'openppwr_app'),
  ('survey_request.accepted', 'openppwr_app'),
  ('survey_request.returned', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------------------
-- The transition function
-- ---------------------------------------------------------------------------------------------------------------------
--
--   p_to_status      draft -> sent | cancelled
--                    sent -> in_progress | submitted | cancelled
--                    in_progress -> submitted | cancelled
--                    submitted -> accepted | returned
--                    "returned" is a decision: it is written on the round, opens the next round with the answers of the
--                    previous one copied in as a draft, and leaves the request in_progress
--   p_return_reason  required for returned, 1 to 1000 characters
--   p_answers_sha256 required for submitted: SHA-256 of the canonical form of the answers of the round, computed by the caller
--                    from the rows it read after locking the request
--
-- Returns one row when the transition was made, none when the request is not visible or the matrix does not allow it.
-- A submission with a required answer missing is refused (check_violation); the route has already named the questions.

CREATE FUNCTION transition_openppwr_survey_request(
  p_request_id uuid, p_to_status text, p_return_reason text DEFAULT NULL, p_answers_sha256 text DEFAULT NULL)
RETURNS TABLE (out_request_id uuid, out_previous_status text, out_previous_round integer, out_new_status text, out_new_round integer)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := openppwr_current_tenant();
  v_actor uuid := nullif(current_setting('openppwr.actor_id', true), '')::uuid;
  v_request survey_requests%ROWTYPE;
  v_status text;
  v_round integer;
  v_reason text := btrim(coalesce(p_return_reason, ''));
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'no tenant context' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_request FROM survey_requests r WHERE r.tenant_id = v_tenant AND r.id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT ((v_request.status, p_to_status) IN (
       ('draft', 'sent'), ('sent', 'in_progress'), ('sent', 'submitted'), ('in_progress', 'submitted'),
       ('submitted', 'accepted'), ('submitted', 'returned'),
       ('draft', 'cancelled'), ('sent', 'cancelled'), ('in_progress', 'cancelled'))) THEN
    RETURN;
  END IF;
  v_status := p_to_status;
  v_round := v_request.round;

  IF p_to_status = 'sent' THEN
    IF v_request.scope_kind <> 'supplier'
       AND NOT EXISTS (SELECT 1 FROM survey_request_subjects s WHERE s.tenant_id = v_tenant AND s.request_id = v_request.id) THEN
      RAISE EXCEPTION 'a survey request about packaging or components needs subjects before it is sent' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE survey_requests r SET status = 'sent', sent_at = clock_timestamp() WHERE r.tenant_id = v_tenant AND r.id = v_request.id;

  ELSIF p_to_status = 'in_progress' THEN
    UPDATE survey_requests r SET status = 'in_progress' WHERE r.tenant_id = v_tenant AND r.id = v_request.id;

  ELSIF p_to_status = 'submitted' THEN
    IF p_answers_sha256 IS NULL OR p_answers_sha256 !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'a submission carries the SHA-256 of the answers' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
         SELECT 1
           FROM survey_questions q
           CROSS JOIN LATERAL (
             SELECT s.subject_id FROM survey_request_subjects s WHERE s.tenant_id = v_tenant AND s.request_id = v_request.id
             UNION ALL
             SELECT ''::text WHERE v_request.scope_kind = 'supplier'
           ) AS subj
          WHERE q.tenant_id = v_tenant AND q.template_id = v_request.template_id AND q.required
            AND NOT EXISTS (
              SELECT 1 FROM survey_answers a
               WHERE a.tenant_id = v_tenant AND a.request_id = v_request.id AND a.round = v_request.round
                 AND a.question_code = q.code AND a.subject_id = subj.subject_id)) THEN
      RAISE EXCEPTION 'a required answer is missing' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE survey_requests r SET status = 'submitted' WHERE r.tenant_id = v_tenant AND r.id = v_request.id;
    INSERT INTO survey_rounds (tenant_id, request_id, round, submitted_by, answers_sha256)
    VALUES (v_tenant, v_request.id, v_request.round, v_actor, p_answers_sha256);

  ELSIF p_to_status = 'accepted' THEN
    UPDATE survey_rounds s SET decision = 'accepted', decided_by = v_actor, decided_at = clock_timestamp()
     WHERE s.tenant_id = v_tenant AND s.request_id = v_request.id AND s.round = v_request.round;
    UPDATE survey_requests r SET status = 'accepted', closed_at = clock_timestamp() WHERE r.tenant_id = v_tenant AND r.id = v_request.id;

  ELSIF p_to_status = 'returned' THEN
    IF char_length(v_reason) NOT BETWEEN 1 AND 1000 THEN
      RAISE EXCEPTION 'a return needs a reason of 1 to 1000 characters' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE survey_rounds s SET decision = 'returned', decided_by = v_actor, decided_at = clock_timestamp(), return_reason = v_reason
     WHERE s.tenant_id = v_tenant AND s.request_id = v_request.id AND s.round = v_request.round;
    v_status := 'in_progress';
    v_round := v_request.round + 1;
    UPDATE survey_requests r SET status = 'in_progress', round = v_round WHERE r.tenant_id = v_tenant AND r.id = v_request.id;
    -- The next round starts as a copy of the answers of the one that was returned, so the supplier corrects, not retypes.
    PERFORM set_config('openppwr.survey_internal', 'copy', true);
    INSERT INTO survey_answers (tenant_id, request_id, round, question_code, subject_id, value, evidence_id, answered_by, answered_at)
    SELECT a.tenant_id, a.request_id, v_round, a.question_code, a.subject_id, a.value, a.evidence_id, a.answered_by, a.answered_at
      FROM survey_answers a
     WHERE a.tenant_id = v_tenant AND a.request_id = v_request.id AND a.round = v_request.round;
    PERFORM set_config('openppwr.survey_internal', '', true);

  ELSE
    -- cancelled
    UPDATE survey_requests r SET status = 'cancelled', closed_at = clock_timestamp() WHERE r.tenant_id = v_tenant AND r.id = v_request.id;
  END IF;

  out_request_id := v_request.id;
  out_previous_status := v_request.status;
  out_previous_round := v_request.round;
  out_new_status := v_status;
  out_new_round := v_round;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION transition_openppwr_survey_request(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transition_openppwr_survey_request(uuid, text, text, text) TO openppwr_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- Assertions
-- ---------------------------------------------------------------------------------------------------------------------

DO $assert$
DECLARE
  v_table text;
  v_role text;
  v_count integer;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['survey_templates', 'survey_questions', 'survey_requests', 'survey_request_subjects', 'survey_rounds', 'survey_answers']
  LOOP
    IF NOT has_table_privilege('openppwr_app', v_table, 'SELECT') OR NOT has_table_privilege('openppwr_app', v_table, 'INSERT') THEN
      RAISE EXCEPTION 'openppwr_app cannot read and insert %', v_table;
    END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_table;
    END IF;
    IF has_table_privilege('openppwr_app', v_table, 'TRUNCATE') THEN
      RAISE EXCEPTION 'openppwr_app must not truncate %', v_table;
    END IF;
    IF v_table <> 'survey_questions' AND has_table_privilege('openppwr_app', v_table, 'DELETE') THEN
      RAISE EXCEPTION 'openppwr_app must not delete from %', v_table;
    END IF;
    IF v_table IN ('survey_request_subjects', 'survey_rounds', 'survey_answers') AND has_table_privilege('openppwr_app', v_table, 'UPDATE') THEN
      RAISE EXCEPTION 'openppwr_app holds table-wide UPDATE on %: only named columns may be updated', v_table;
    END IF;
    IF v_table = 'survey_request_subjects' AND has_any_column_privilege('openppwr_app', v_table, 'UPDATE') THEN
      RAISE EXCEPTION 'the subjects of a request are written once';
    END IF;
    FOR v_role IN SELECT rolname FROM pg_roles
                   WHERE rolname IN ('openppwr_worker', 'openppwr_assessor', 'openppwr_auth', 'openppwr_maintenance', 'openppwr_rotation', 'openppwr_staff_access', 'openppwr_supplier_access')
    LOOP
      IF has_any_column_privilege(v_role, v_table, 'SELECT, INSERT, UPDATE, REFERENCES') OR has_table_privilege(v_role, v_table, 'DELETE') THEN
        RAISE EXCEPTION '% holds a privilege on %: only the request-serving role works with surveys', v_role, v_table;
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = v_table::regclass AND t.tgname = 'track_assessment_input_change' AND NOT t.tgisinternal) THEN
      RAISE EXCEPTION '% records its changes as assessment inputs; a survey is not one', v_table;
    END IF;
  END LOOP;
  IF NOT has_column_privilege('openppwr_app', 'survey_rounds', 'decision', 'UPDATE') OR has_column_privilege('openppwr_app', 'survey_rounds', 'answers_sha256', 'UPDATE') THEN
    RAISE EXCEPTION 'the columns openppwr_app may update on survey_rounds are not as specified';
  END IF;
  IF NOT has_column_privilege('openppwr_app', 'survey_answers', 'value', 'UPDATE') OR has_column_privilege('openppwr_app', 'survey_answers', 'question_code', 'UPDATE') THEN
    RAISE EXCEPTION 'the columns openppwr_app may update on survey_answers are not as specified';
  END IF;
  SELECT count(*) INTO v_count FROM audit_action_registry WHERE allowed_principal = 'openppwr_app' AND (action_pattern LIKE 'survey\_template.%' OR action_pattern LIKE 'survey\_request.%');
  IF v_count <> 9 THEN
    RAISE EXCEPTION 'expected 9 survey audit actions, found %', v_count;
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE proname = 'transition_openppwr_survey_request') THEN
    RAISE EXCEPTION 'the survey transition function must not be SECURITY DEFINER: the policies of the caller apply to it';
  END IF;
  IF NOT has_function_privilege('openppwr_app', 'transition_openppwr_survey_request(uuid, text, text, text)', 'EXECUTE')
     OR has_function_privilege('public', 'transition_openppwr_survey_request(uuid, text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'EXECUTE on the survey transition function is not as specified';
  END IF;
END
$assert$;

COMMIT;
